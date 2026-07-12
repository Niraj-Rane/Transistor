"""
Tasks U2.2, U2.3, U3.1, U3.2, U3.3 — Conversation Engine (Deterministic Funnel + LLM Language Layer)

Phase U2: purely deterministic — no LLM calls.
Phase U3: LLM calls added (parse_open_query, make_acknowledgement, rephrase_question).

Invariant: the LLM never decides when to stop asking or which slot to fill next.
           That is next_question() and compute_signal_score() — plain Python.
"""

from __future__ import annotations

import asyncio
import contextvars
import logging
import re

from pydantic import BaseModel, ValidationError

from app.core.config import (
    FUNNEL_EXTRA_QUESTIONS_PER_ROUND,
    FUNNEL_FASTTRACK_MIN_QUESTIONS,
    FUNNEL_FASTTRACK_SCORE,
    FUNNEL_MAX_EXTRA_ROUNDS,
    FUNNEL_MAX_QUESTIONS,
    FUNNEL_MIN_QUESTIONS,
    GEMINI_REASONING_MODEL,
    REPHRASE_ENABLED,
    REPHRASE_PROBABILITY,
    REPHRASE_TIMEOUT_S,
    SIGNAL_THRESHOLD,
    STANDARD_MAX_QUESTIONS,
    STANDARD_MIN_QUESTIONS,
)
from app.core.models import BuyerProfile
from app.services import profile_service
from app.services.question_bank import (
    CLOSER_QUESTION,
    QUESTION_PRIORITY,
    build_question_order,
    get_group_option,
    get_option,
    get_question,
)
from app.utils.budget import band_from_amount, parse_custom_budget

logger = logging.getLogger(__name__)


# ── Mode system ──────────────────────────────────────────────────────
# The funnel's question floor/ceiling depend on which mode (fast/standard/
# thinking) the CONVERSATION was created with. Rather than threading a `mode`
# parameter through every call site of check_funnel_status/next_question (many,
# across api/conversation.py's branches), the caller sets it ONCE per request via
# a contextvar. asyncio gives each request its own Task-local context copy, so
# this is safe under concurrent requests without any extra parameters or locks.
_funnel_mode_ctx: contextvars.ContextVar[str] = contextvars.ContextVar(
    "transistor_funnel_mode", default="thinking"
)


def set_funnel_mode(mode: str) -> None:
    """Call ONCE near the top of a request handler, before any funnel-status
    logic runs. mode should be the conversation's stored `mode` column
    ('fast' | 'standard' | 'thinking'). Fast mode never reaches the funnel (the
    caller short-circuits it), but setting it here is harmless."""
    _funnel_mode_ctx.set(mode if mode in ("fast", "standard", "thinking") else "thinking")


# ── Task U2.2 — Gap analyzer ──────────────────────────────────────────────────

def _order_seed(profile: BuyerProfile) -> int:
    """Stable per-conversation seed so the shuffled soft/embedding order is the
    same across every turn of one conversation (order must not change mid-funnel)."""
    cid = profile.conversation_id or ""
    # Deterministic hash from the conversation id (Python's hash() is salted per
    # process, so use a stable digest instead).
    import hashlib
    return int(hashlib.md5(cid.encode()).hexdigest()[:8], 16)


def _granted_extra_questions(profile: BuyerProfile) -> int:
    """How many EXTRA questions the funnel may ask beyond FUNNEL_MAX_QUESTIONS,
    because the user explicitly asked to be asked more at the closer. Each granted
    round adds FUNNEL_EXTRA_QUESTIONS_PER_ROUND to the cap. Stored as
    extra_preferences.extra_q_rounds (an int, capped at FUNNEL_MAX_EXTRA_ROUNDS)."""
    rounds = (profile.extra_preferences or {}).get("extra_q_rounds", 0)
    if not isinstance(rounds, int) or rounds < 0:
        rounds = 0
    rounds = min(rounds, FUNNEL_MAX_EXTRA_ROUNDS)
    return rounds * FUNNEL_EXTRA_QUESTIONS_PER_ROUND


def _effective_max_questions(profile: BuyerProfile) -> int:
    """The question cap for THIS profile: the mode's base max plus any extra
    rounds the user was granted by asking for more questions at the closer."""
    mode = _funnel_mode_ctx.get()
    base = STANDARD_MAX_QUESTIONS if mode == "standard" else FUNNEL_MAX_QUESTIONS
    return base + _granted_extra_questions(profile)


def _effective_min_questions(profile: BuyerProfile) -> int:
    """The MINIMUM number of questions this profile must answer before the funnel
    may stop on signal score.

    Standard mode: a flat, short floor (STANDARD_MIN_QUESTIONS) — no fast-track
    shortcut needed, it's already short by design.

    Thinking mode: the full FUNNEL_MIN_QUESTIONS floor (a deep profile), with the
    existing fast-track courtesy — if a rich open query already pushed the signal
    score to FUNNEL_FASTTRACK_SCORE or above, the floor drops to
    FUNNEL_FASTTRACK_MIN_QUESTIONS so a well-specified user isn't dragged through
    a dozen cards. The user explicitly chose Thinking for a deep interview, so
    this is a courtesy for an already-complete profile, not a way to shortcut the
    mode they picked.
    """
    mode = _funnel_mode_ctx.get()
    if mode == "standard":
        return STANDARD_MIN_QUESTIONS
    if profile.signal_score >= FUNNEL_FASTTRACK_SCORE:
        return min(FUNNEL_FASTTRACK_MIN_QUESTIONS, FUNNEL_MIN_QUESTIONS)
    return FUNNEL_MIN_QUESTIONS


def next_question(profile: BuyerProfile) -> dict | None:
    asked = set(profile.questions_asked)
    if len(asked) >= _effective_max_questions(profile):
        return None
    order = build_question_order(seed=_order_seed(profile))
    for qid in order:
        if qid in asked:
            continue
        q = get_question(qid)
        if not q:
            continue
        if _is_question_needed(qid, profile):
            return q
    return None


def _is_question_needed(question_id: str, profile: BuyerProfile) -> bool:
    if question_id == "budget":
        return profile.budget_band is None
    if question_id == "primary_use":
        return profile.primary_use is None
    if question_id == "perf_battery":
        return profile.performance_priority is None
    if question_id == "camera":
        return profile.camera_importance is None
    if question_id == "brand":
        return not profile.brand_include and not profile.brand_exclude

    # New (Phase 2b) questions fill extra_preferences keys. A question is needed
    # iff its backing key isn't present yet. The map below ties each new
    # question id to the extra_preferences key it populates.
    extra_key = _EXTRA_PREF_KEY_FOR_QUESTION.get(question_id)
    if extra_key is not None:
        # Software-skin question: pointless when the buyer has narrowed to a
        # SINGLE brand. With one brand, the OS/skin is effectively fixed (iOS for
        # Apple, or that brand's one Android skin), so there's no meaningful
        # choice left to make — skip it. (Two+ brands still differ in skin, so we
        # keep asking.) Only applies when the user hasn't already answered it.
        if question_id == "os_pref" and extra_key not in (profile.extra_preferences or {}):
            distinct_brands = set(profile.brand_include or [])
            if len(distinct_brands) == 1:
                return False
        return extra_key not in (profile.extra_preferences or {})

    return False


# Maps each Phase-2b question id to the extra_preferences key it fills. Used by
# _is_question_needed for gap analysis. (storage_ram fills two keys; presence of
# either means it was answered, so we track its primary key min_ram.)
_EXTRA_PREF_KEY_FOR_QUESTION: dict[str, str] = {
    "storage_ram":          "min_storage",
    "longevity":            "min_update_years",
    "os_pref":              "os_preference",
    "camera_usage":         "camera_usage",
    "camera_style":         "camera_style",
    "battery":              "charger_required",  # grouped: charger pick is always set
    "durability":           "durability_priority",
    "display_pref":         "display_pref",
    "isp":                  "isp",
    "ai_features":          "ai_importance",
    "special_requirements": "special_requirements",
}


# Questions that the open-query parser is allowed to auto-answer (stamp into
# questions_asked) when the opener fills their backing field. This is the
# profile<->question binding for the funnel.
#
# DELIBERATE EXCLUSIONS:
#   - "battery": a grouped 3-part card (capacity + charging speed + charger). The
#     opener can only fill capacity, so we must NOT mark it answered — we still
#     show the card (with capacity pre-selected from min_battery_capacity) so the
#     user can set charging speed / charger-in-box and adjust the pre-fill.
#   - "perf_battery": performance_priority is intentionally only set by the opener
#     when the user explicitly talks about raw speed; a typed value still binds it
#     via the typed-column branch below, so it's included there, not here.
#   - "special_requirements": the free-text closer is always offered.
def _questions_satisfied_by_patch(patch: dict) -> list[str]:
    """Return the list of funnel question ids that the parsed opener patch fully
    answers, so they can be stamped into questions_asked and skipped by the
    funnel. Typed-column questions map off top-level patch keys; extra_preferences
    questions map off their backing key in _EXTRA_PREF_KEY_FOR_QUESTION. The
    battery card is never returned (see module note above)."""
    satisfied: list[str] = []
    extra = patch.get("extra_preferences") or {}

    # Typed-column questions.
    if patch.get("budget_band") is not None:
        satisfied.append("budget")
    if patch.get("primary_use") is not None:
        satisfied.append("primary_use")
    if patch.get("performance_priority") is not None:
        satisfied.append("perf_battery")
    if patch.get("camera_importance") is not None:
        satisfied.append("camera")
    if patch.get("brand_include") or patch.get("brand_exclude"):
        satisfied.append("brand")

    # extra_preferences questions — a question is satisfied iff its backing key is
    # present. battery is excluded on purpose (capacity-only pre-fill, see above).
    for qid, key in _EXTRA_PREF_KEY_FOR_QUESTION.items():
        if qid in ("battery", "special_requirements"):
            continue
        if key in extra:
            satisfied.append(qid)

    return satisfied


# ── Express search vs. full interview ────────────────────────────────────────
# Some users don't want the interview at all — they just want "the best phone
# under X", fast. We DETECT that intent from the opener but never act on it
# silently: the turn offers the user an explicit choice (express now vs. take the
# quick interview), so neither a chatty user is force-skipped nor an express user
# is force-interviewed. Detection is keyword-first (free); the bar to trigger is
# deliberately conservative — when unsure we DON'T offer, and the normal funnel
# runs (the user can still finish fast via the fast-track floor).

# Phrases that signal "skip the questions, just find me something good".
_EXPRESS_KEYWORDS: tuple[str, ...] = (
    "skip the interview", "skip interview", "skip the question", "skip question",
    "no interview", "no question", "without interview", "don't ask", "dont ask",
    "just find", "just show", "just recommend", "just suggest", "just give",
    "best phone", "best overall", "good phone", "great phone", "fast", "quick",
    "directly", "right away", "straight", "no fuss", "don't want to answer",
)

# Strong, unambiguous express phrases — if present, we offer express even if the
# opener is otherwise short. ("best phone under 50000" is the canonical case.)
_EXPRESS_STRONG: tuple[str, ...] = (
    "skip the interview", "skip interview", "no interview", "without interview",
    "just find", "just show me", "just recommend", "best phone under",
    "best phone in", "don't ask me", "dont ask me", "don't want to answer",
)


def detect_express_intent(text: str, parsed_patch: dict) -> bool:
    """Heuristically decide whether the opener is an "express search" request:
    the user wants a good in-budget phone fast, not the full interview.

    Rules (conservative — false negatives are fine, the funnel still runs):
      - A budget MUST be present (express search is fundamentally "best under X").
        Without a budget there's nothing to anchor a no-interview search on.
      - AND either a strong express phrase is present, OR a softer express phrase
        is present AND the opener is short/low-detail (the user didn't volunteer
        a rich spec — a sign they just want speed).
    The user is only ever OFFERED express; they still choose. So this can lean
    slightly generous without harm.
    """
    t = (text or "").strip().lower()
    if not t:
        return False
    # Budget is the anchor — no budget, no express offer.
    if parsed_patch.get("budget_band") is None and parsed_patch.get("budget_max") is None:
        return False

    if any(kw in t for kw in _EXPRESS_STRONG):
        return True

    # Softer signal: an express-ish keyword AND a low-detail opener (few of the
    # rich preference slots filled). If the user already gave a detailed spec
    # (camera + battery + storage + use...), they clearly WANT tailoring — don't
    # offer express on a soft keyword alone.
    soft_hit = any(kw in t for kw in _EXPRESS_KEYWORDS)
    if not soft_hit:
        return False
    rich_slots = sum(1 for k in (
        "primary_use", "camera_importance", "performance_priority",
    ) if parsed_patch.get(k) is not None)
    rich_slots += len((parsed_patch.get("extra_preferences") or {}))
    return rich_slots <= 1


def single_brand_in_patch(parsed_patch: dict) -> str | None:
    """If the opener captured EXACTLY one include-brand (and no excludes), return
    it; else None. Used to offer broadening the search beyond that one brand so
    the user isn't accidentally boxed into a single manufacturer."""
    inc = parsed_patch.get("brand_include") or []
    exc = parsed_patch.get("brand_exclude") or []
    if len(inc) == 1 and not exc:
        return inc[0]
    return None


# ── Mid-interview free-text router (always-open chat) ──────────────────────
# The chat bar stays open during the funnel so the user is never boxed into only
# tapping option chips. A free-text message they type WHILE a question card is
# showing can be one of three things — we classify which, so only a real stated
# requirement ever touches the profile:
#
#   "question"    — an informational aside ("what's LTPO vs LTPS?"). We ANSWER it
#                   and RE-SHOW the current card. The profile is untouched and the
#                   funnel does not advance. The user stays in control.
#   "requirement" — a newly stated preference ("I want an LTPO display", "actually
#                   make it Samsung"). We parse it into the profile via
#                   parse_open_query and CONTINUE the funnel from the new state.
#   "answer"      — they're answering the CURRENT card in prose ("the big-screen
#                   one", "around 30k"). We route it to that question's normal
#                   custom-answer path.
#
# Classification is a single cheap Flash-Lite call, biased so that anything
# ambiguous is treated as "question" (the safe choice: it never mutates the
# profile). The caller (api/conversation.py) acts on the label.

_ASIDE_LABELS = {"question", "requirement", "answer"}


async def route_midfunnel_message(message: str, current_question_id: str | None) -> str:
    """Classify a free-text message typed during the funnel as one of
    'question' | 'requirement' | 'answer'. Defaults to 'question' (the
    profile-safe choice) on any uncertainty or error."""
    text = (message or "").strip()
    if not text:
        return "question"
    from app.services.gemini_client import classify

    q_context = f'The user is currently being shown the question: "{current_question_id}".' if current_question_id else ""
    prompt = f"""\
During a phone-preference questionnaire, the user typed a free-text message
instead of (or alongside) tapping an option. {q_context}

Message: "{text}"

Classify the message into EXACTLY one of:
  question    = they are ASKING something / want information or an explanation
                (e.g. "what is LTPO?", "which is better, AMOLED or LCD?",
                "why does that matter?"). They are NOT stating a preference.
  requirement = they are STATING a new preference or requirement for their phone
                (e.g. "I want an LTPO display", "make it Samsung only",
                "actually my budget is 40k", "it must have a headphone jack").
  answer      = they are answering the CURRENT question in their own words
                (a value that fits the question being shown right now).

When unsure between question and requirement, choose question.
Reply with ONLY one word: question OR requirement OR answer"""
    try:
        label = (await classify(prompt)).strip().lower()
        # classify() returns the first token; normalise.
        for cand in _ASIDE_LABELS:
            if label.startswith(cand):
                return cand
        return "question"
    except Exception as exc:
        logger.warning("route_midfunnel_message: classify error, defaulting to question: %s", exc)
        return "question"


async def answer_midfunnel_aside(message: str) -> str:
    """Answer an informational aside asked DURING the funnel (e.g. "what's LTPO
    vs LTPS?"). Grounded general phone knowledge, short, and — critically — it
    does NOT reference a shortlist (none exists yet) and does NOT change the
    profile. Ends by gently handing control back to the user. Falls back to a
    safe generic line on any LLM error."""
    text = (message or "").strip()
    if not text:
        return "Sure — what would you like to know?"
    from app.services.gemini_client import (
        call_gemini_text,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    _SYSTEM_PROMPT = """\
You are a friendly phone-buying assistant helping someone mid-questionnaire. The
user paused to ask a general phone question. Answer it helpfully and accurately.

Strict rules:
- Only discuss phones, phone hardware/software, specs, and buying considerations.
  If the message is off-topic, say you can only help with phone topics.
- Be concise: 2-4 sentences. Plain language, explain jargon simply.
- Do NOT recommend or name specific phone models or brands (no shortlist exists
  yet — they're still telling you what they want).
- Do NOT invent precise numbers you're unsure of.
- End with ONE short, light sentence inviting them to continue — e.g. offering to
  note a preference if they want it, or to carry on with the questions. Make the
  user feel in control, not rushed.
- Output ONLY the answer. Nothing else."""

    try:
        answer, _tin, _tout = await call_gemini_text(
            system_prompt=_SYSTEM_PROMPT,
            user_content=text,
            temperature=0.3,
        )
        return answer.strip()
    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("answer_midfunnel_aside: Gemini error: %s", exc)
        return (
            "That's a good question — I'm having trouble looking it up right now. "
            "We can carry on with the questions, and just let me know if there's a "
            "specific feature you'd like me to note."
        )
    except Exception as exc:
        logger.error("answer_midfunnel_aside: unexpected error: %s", exc)
        return (
            "Let's keep going — and if there's a specific feature you want, just tell "
            "me and I'll add it."
        )


# ── Task U2.3 — Answer applier ────────────────────────────────────────────────

async def apply_answer(
    profile: BuyerProfile,
    question_id: str,
    answer_option: str | None,
    custom_value: str | None,
    answer_options: list[str] | None = None,
    group_answers: dict[str, str] | None = None,
) -> tuple[BuyerProfile, dict]:
    value_patch: dict = {}

    if group_answers:
        # GROUPED question (e.g. battery): one option id per group. Deep-merge
        # the value dicts of every chosen option. Each writes its own
        # extra_preferences field, so a simple recursive merge suffices.
        merged: dict = {}
        for grp_id, opt_id in group_answers.items():
            opt = get_group_option(question_id, grp_id, opt_id)
            if opt is None:
                raise ValueError(
                    f"apply_answer: unknown option {opt_id!r} in group {grp_id!r} "
                    f"for question {question_id!r}"
                )
            _deep_merge(merged, opt["value"])
        value_patch = merged
    elif answer_options:
        # Multi-select (e.g. brand): merge the value dicts of all chosen options.
        # List-valued fields (brand_include/exclude) accumulate; scalar fields
        # take the last non-empty value.
        merged: dict = {}
        for oid in answer_options:
            if oid == "custom":
                continue
            opt = get_option(question_id, oid)
            if opt is None:
                raise ValueError(f"apply_answer: unknown option {oid!r} for question {question_id!r}")
            for k, v in opt["value"].items():
                if isinstance(v, list):
                    merged.setdefault(k, [])
                    merged[k] = merged[k] + [x for x in v if x not in merged[k]]
                else:
                    merged[k] = v
        value_patch = merged
    elif answer_option and answer_option != "custom":
        opt = get_option(question_id, answer_option)
        if opt is None:
            raise ValueError(f"apply_answer: unknown option {answer_option!r} for question {question_id!r}")
        value_patch = opt["value"].copy()
    elif custom_value:
        value_patch = await _parse_custom(question_id, custom_value)
    else:
        value_patch = {}

    new_questions_asked = list(profile.questions_asked)
    if question_id not in new_questions_asked:
        new_questions_asked.append(question_id)

    patch = {**value_patch, "questions_asked": new_questions_asked}

    if "brand_include" in value_patch:
        existing = list(profile.brand_include)
        patch["brand_include"] = existing + [b for b in value_patch["brand_include"] if b not in existing]

    if "brand_exclude" in value_patch:
        existing = list(profile.brand_exclude)
        patch["brand_exclude"] = existing + [b for b in value_patch["brand_exclude"] if b not in existing]

    return profile_service.apply_profile_patch(profile, patch)


def _deep_merge(dst: dict, src: dict) -> None:
    """Recursively merge src into dst in place (used for grouped-answer value
    dicts, which each nest under extra_preferences)."""
    for k, v in src.items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            _deep_merge(dst[k], v)
        else:
            dst[k] = v


async def _parse_custom(question_id: str, text: str) -> dict:
    if question_id == "budget":
        result = parse_custom_budget(text)
        if not result:
            logger.warning("_parse_custom: could not parse budget from %r — skipping", text)
            return {}
        # parse_custom_budget returns budget_is_precise at the top level, but that
        # is NOT a typed BuyerProfile column — route it into extra_preferences
        # (deep-merged by apply_profile_patch). Keep only the real budget columns
        # (budget_band/min/max) at the top level. budget_is_precise is always set
        # explicitly (True for a point figure, False for band/range) so it
        # overwrites any stale value from an earlier budget answer.
        is_precise = bool(result.pop("budget_is_precise", False))
        result["extra_preferences"] = {"budget_is_precise": is_precise}
        return result
    if question_id == "brand":
        brand = text.strip().title()
        if brand:
            return {"brand_include": [brand]}
        return {}
    if question_id == "special_requirements":
        note = text.strip()
        if note:
            return {"extra_preferences": {"special_requirements": note}}
        return {}
    if question_id == "primary_use":
        return await _parse_primary_use(text)
    logger.warning("_parse_custom: question %r does not support custom input — ignoring %r", question_id, text)
    return {}


# Fallback keyword → primary_use mapping, used ONLY if the LLM classifier errors.
# primary_use is a typed enum (gaming|camera|social|work|general|student); the
# LLM is the primary path (it captures intent far better and handles multi-use),
# this is just a safety net so a custom answer is never silently dropped.
_PRIMARY_USE_KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    ("gaming",  ("gam", "pubg", "bgmi", "cod", "fps", "esport", "genshin")),
    ("camera",  ("camera", "photo", "photograph", "video", "vlog", "shoot", "film", "cinemat")),
    ("social",  ("social", "instagram", "insta", "reels", "snap", "tiktok", "facebook", "youtube", "scroll")),
    ("work",    ("work", "office", "product", "business", "email", "docs", "excel", "meeting", "professional", "multitask")),
    ("student", ("student", "study", "college", "school", "class", "exam", "note")),
    ("general", ("general", "daily", "everyday", "all-round", "all round", "basic", "normal", "casual", "regular", "calls", "whatsapp")),
]


def _primary_use_keyword_fallback(text: str) -> list[str]:
    """Keyword fallback that can return MULTIPLE matched uses (order preserved)."""
    t = text.strip().lower()
    matched: list[str] = []
    for use, keywords in _PRIMARY_USE_KEYWORDS:
        if any(kw in t for kw in keywords) and use not in matched:
            matched.append(use)
    return matched or (["general"] if t else [])


class _PrimaryUseParse(BaseModel):
    use_cases: list[str] | None = None

    class Config:
        extra = "ignore"


async def _parse_primary_use(text: str) -> dict:
    """Classify a free-text primary-use answer into one or more enum values using
    the LLM. Returns a patch that sets BOTH:
      - primary_use: the single DOMINANT use (first in the LLM's ordered list),
        keeping the typed column + embedding query working.
      - extra_preferences.use_cases: the FULL ordered list of uses, so multi-use
        buyers ("social, light gaming, productivity") aren't reduced to one.
    Falls back to keyword matching if the LLM errors. Empty text → {}.
    """
    if not text.strip():
        return {}

    uses = await _classify_primary_use_llm(text)
    if not uses:
        uses = _primary_use_keyword_fallback(text)
    if not uses:
        return {}

    patch: dict = {"primary_use": uses[0]}
    # Always record the full set (even a single use) so ranking can read it.
    patch["extra_preferences"] = {"use_cases": uses}
    logger.info("_parse_primary_use: %r → uses=%s (dominant=%s)", text, uses, uses[0])
    return patch


async def _classify_primary_use_llm(text: str) -> list[str]:
    """Ask the LLM to map free text to an ORDERED list of primary_use enum values
    (most important first). Returns [] on any error."""
    from app.services.gemini_client import (
        call_gemini_json,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    _SYSTEM_PROMPT = """\
You map a user's description of how they'll use a phone to a fixed set of use-case categories.

Allowed categories (use EXACTLY these strings):
  gaming   — playing games of any kind
  camera   — photography or videography
  social   — social media, messaging, browsing, streaming, entertainment
  work     — productivity, office work, business, heavy multitasking
  student  — studying, college/school use
  general  — everyday all-round use with no single dominant purpose

The user may mention SEVERAL uses. Return ALL that apply, ORDERED by how important
they seem (most emphasised first). If they describe no clear purpose or just
"daily use", return ["general"]. Map synonyms sensibly (e.g. "reels"→social,
"editing videos"→camera, "PUBG"→gaming, "office stuff"→work).

Return ONLY JSON: {"use_cases": ["...", "..."]}. No explanation."""

    try:
        parsed_dict, _tin, _tout = await asyncio.wait_for(
            call_gemini_json(
                system_prompt=_SYSTEM_PROMPT,
                user_content=text,
                output_schema=None,
                temperature=0.1,
                model=GEMINI_REASONING_MODEL,
            ),
            timeout=REPHRASE_TIMEOUT_S,
        )
        parsed = _PrimaryUseParse(**parsed_dict)
        if not parsed.use_cases:
            return []
        # Keep only valid enum values, preserve order, dedupe.
        seen: list[str] = []
        for u in parsed.use_cases:
            if isinstance(u, str) and u in _PRIMARY_USES and u not in seen:
                seen.append(u)
        return seen
    except asyncio.TimeoutError:
        logger.warning("_classify_primary_use_llm: timed out — using keyword fallback")
        return []
    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("_classify_primary_use_llm: Gemini error, keyword fallback: %s", exc)
        return []
    except Exception as exc:
        logger.error("_classify_primary_use_llm: unexpected error: %s", exc)
        return []


# ── Stopping condition ────────────────────────────────────────────────────────

def check_funnel_status(profile: BuyerProfile) -> tuple[bool, dict | None]:
    """
    Returns (ready_to_recommend, next_question_or_None) in ONE pass.
    Invariant: pure Python. The LLM never decides when the funnel ends.

    Stopping logic (Phase 1 retune):
      1. If there is a needed question AND we are still below the minimum
         question floor, keep asking — even if signal already >= threshold.
         This prevents an early exit when the LLM pre-fills many slots from a
         rich open query (the bug where one budget answer ended the funnel).
      2. Once the floor is met, stop as soon as signal >= SIGNAL_THRESHOLD.
      3. If there are no more needed questions, stop regardless (we've asked
         everything we can).
    """
    questions_answered = len(profile.questions_asked)
    nq = next_question(profile)
    asked = set(profile.questions_asked)
    min_questions = _effective_min_questions(profile)

    # 1. Below the floor — keep asking. next_question() already orders hard
    #    filters first, then the shuffled soft/embedding set (which includes
    #    primary_use), so the floor phase naturally surfaces most questions.
    if questions_answered < min_questions and nq is not None:
        return False, nq

    # 2. Floor met (or nothing left in normal flow). Before we're allowed to
    #    stop, force any MANDATORY question that's still unanswered. These must
    #    always be asked regardless of signal score:
    #      - primary_use: a core slot the recommender depends on.
    #      - special_requirements: the free-text closer (asked last).
    #    primary_use is forced first. The closer is forced ONLY once nothing else
    #    is pending: when the user has been granted extra question rounds (they
    #    asked "ask me more"), next_question() surfaces previously-skipped
    #    questions that should come BEFORE we re-ask the closer.
    if "primary_use" not in asked:
        mq = get_question("primary_use")
        if mq is not None and _is_question_needed("primary_use", profile):
            return False, mq

    # If a non-closer question is still available (e.g. granted extra rounds
    # re-opened the funnel), ask it before forcing the closer.
    if nq is not None and nq["id"] != CLOSER_QUESTION:
        return False, nq

    # Now force the closer if it hasn't been asked yet.
    if CLOSER_QUESTION not in asked:
        mq = get_question(CLOSER_QUESTION)
        if mq is not None and _is_question_needed(CLOSER_QUESTION, profile):
            return False, mq

    # 3. Nothing left to ask — done.
    if nq is None:
        return True, None

    # 4. Floor met and mandatory questions covered — stop on signal.
    if profile.signal_score >= SIGNAL_THRESHOLD:
        return True, None
    return False, nq


def is_ready_to_recommend(profile: BuyerProfile) -> bool:
    ready, _ = check_funnel_status(profile)
    return ready


# ── "Ask me more questions" handling (at the closer) ─────────────────────────
# When the funnel reaches the closer ("Anything else you'd like…?") a keen user
# may answer with "ask me some more questions" instead of a real requirement. We
# grant ONE extra round of previously-skipped questions, then politely decline a
# second request. Detection is keyword-first (fast, free) with an LLM fallback.

_MORE_QUESTIONS_KEYWORDS: tuple[str, ...] = (
    "ask more", "more question", "more questions", "another question",
    "few more", "some more", "ask me more", "keep asking", "more queries",
    "ask again", "more about", "additional question", "continue asking",
)


def _looks_like_more_request_keyword(text: str) -> bool:
    t = (text or "").strip().lower()
    if not t:
        return False
    return any(kw in t for kw in _MORE_QUESTIONS_KEYWORDS)


async def is_request_for_more_questions(text: str) -> bool:
    """True if the user's closer answer is a request to be asked MORE funnel
    questions (rather than an actual special requirement). Keyword match first;
    falls back to a cheap LLM classifier only when keywords don't decide."""
    t = (text or "").strip()
    if not t:
        return False
    if _looks_like_more_request_keyword(t):
        return True
    # Short ambiguous inputs are worth an LLM check; long, detailed text is
    # almost certainly a real requirement — skip the call.
    if len(t) > 120:
        return False
    from app.services.gemini_client import classify

    prompt = f"""\
The user is at the end of a phone-preference questionnaire and was asked
"Anything else you'd like in your phone?". Classify their reply:

Reply: "{t}"

Categories:
  more   = they are asking the assistant to ASK THEM more questions / continue the questionnaire
  detail = they stated an actual phone requirement, preference, or "nothing"

Reply with ONLY one word: more OR detail"""
    try:
        label = (await classify(prompt)).strip().lower()
        return label.startswith("more")
    except Exception as exc:
        logger.warning("is_request_for_more_questions: classify error, treating as detail: %s", exc)
        return False


def can_grant_more_questions(profile: BuyerProfile) -> bool:
    """True if the user has rounds left AND there are actually unasked non-closer
    questions to surface. (No point granting a round with nothing left to ask.)"""
    rounds = (profile.extra_preferences or {}).get("extra_q_rounds", 0)
    if not isinstance(rounds, int) or rounds < 0:
        rounds = 0
    if rounds >= FUNNEL_MAX_EXTRA_ROUNDS:
        return False
    # Are there unasked non-closer questions left in the bank at all?
    asked = set(profile.questions_asked)
    for qid in build_question_order(seed=_order_seed(profile)):
        if qid == CLOSER_QUESTION or qid in asked:
            continue
        if _is_question_needed(qid, profile):
            return True
    return False


def grant_extra_questions_round(profile: BuyerProfile) -> tuple[BuyerProfile, dict]:
    """Increment the granted extra-questions round counter (in extra_preferences)
    so next_question()/check_funnel_status() re-open the funnel for one more round
    of previously-skipped questions. Returns (new_profile, delta)."""
    rounds = (profile.extra_preferences or {}).get("extra_q_rounds", 0)
    if not isinstance(rounds, int) or rounds < 0:
        rounds = 0
    patch = {"extra_preferences": {"extra_q_rounds": rounds + 1}}
    return profile_service.apply_profile_patch(profile, patch)


# ── Phase U3 — LLM Language Layer ────────────────────────────────────────────

class _OpenQueryParse(BaseModel):
    intent_summary: str | None = None
    budget_band: str | None = None
    budget_min: int | None = None
    budget_max: int | None = None
    primary_use: str | None = None
    performance_priority: str | None = None
    camera_importance: str | None = None
    brand_include: list[str] | None = None
    brand_exclude: list[str] | None = None
    form_factor: str | None = None
    # Extended preferences (routed into extra_preferences, not typed columns).
    min_update_years: int | None = None
    min_storage: int | None = None
    isp: str | None = None
    durability_priority: str | None = None
    camera_style: str | None = None
    camera_usage: str | None = None
    os_preference: str | None = None
    ai_importance: str | None = None
    display_pref: str | None = None
    # Battery life stated in the opener ("good/decent/long battery life") maps to
    # a minimum capacity floor in mAh, matching the battery card's capacity tiers
    # (High>=6801 / Moderate>=4800 / Decent>=4000).
    min_battery_capacity: int | None = None

    class Config:
        extra = "ignore"


_BUDGET_BANDS      = {"ultra_budget", "budget", "midrange", "premium_midrange", "flagship_killer", "flagship", "ultra_flagship"}
_PRIMARY_USES      = {"gaming", "camera", "social", "work", "general", "student"}
_PERF_PRIORITIES   = {"performance", "battery", "balanced"}
_CAMERA_IMPORTANCE = {"critical", "important", "not_priority"}
_FORM_FACTORS      = {"standard", "fold", "flip"}
_ISPS              = {"jio", "airtel", "vi", "bsnl", "no_preference"}
_DURABILITY        = {"rugged", "balanced", "not_priority"}
_CAMERA_STYLES     = {"natural", "punchy", "no_preference"}
_CAMERA_USAGES     = {"none", "casual", "heavy", "social_creator", "professional"}
_OS_PREFERENCES    = {"ios", "stock_clean", "clean_light", "clean_feature_rich", "rich_with_bloat", "lean_with_bloat", "no_preference"}
_AI_IMPORTANCE     = {"important", "nice_to_have", "not_priority"}
_DISPLAY_PREFS     = {"large_media", "compact_onehand", "no_preference"}
# Valid capacity floors the battery card can pre-select (mAh tier thresholds).
_BATTERY_CAPACITY_TIERS = {4000, 4800, 6801}


# Shared parser prompt — the single source of truth for open-query slot
# extraction. Used by parse_open_query() and parse_and_acknowledge_open_query().
_OPEN_QUERY_PARSE_PROMPT = """\
You are a phone recommendation assistant. Extract structured buying intent from the user's message.

Return a JSON object with ONLY the fields you are confident about. Omit any field you are unsure of.
Do not invent information. All enum values must be EXACTLY as specified below.

IMPORTANT capture rule: if the user CLEARLY states a want — even casually — you
MUST capture it. "good camera" → camera_importance=important; "camera is the main
thing / I love photography" → critical. "good/decent battery life" → set
min_battery_capacity. "big screen" → display_pref=large_media; "compact/one-handed"
→ compact_onehand. Only omit a field when the user gave NO signal about it at all.
Do NOT leave a clearly-stated preference unfilled.

Fields and allowed values:
  intent_summary        — string: 1-2 sentence summary of what they want
  budget_band           — one of: ultra_budget | budget | midrange | premium_midrange | flagship_killer | flagship | ultra_flagship
                          ultra_budget=under 7k, budget=7-15k, midrange=15-25k,
                          premium_midrange=25-45k, flagship_killer=45-80k,
                          flagship=80k-1.2L, ultra_flagship=above 1.2L (INR)
  budget_min            — integer INR (set when band is set)
  budget_max            — integer INR or null for flagship (set when band is set)
                          RANGE interpretation: "30-40000", "30 to 40k", "between
                          30 and 40000" all mean ₹30,000–₹40,000 (NOT ₹30–₹40000).
                          A bare lower number like "30" next to a larger one is a
                          thousands figure: "30-40000" → budget_min=30000,
                          budget_max=40000. "under/below 50000" → budget_max=50000.
  primary_use           — one of: gaming | camera | social | work | general | student
  performance_priority  — one of: performance | battery | balanced
                          IMPORTANT: this field is about the CHIPSET/RAM power vs
                          power-efficiency TRADEOFF only. Set "performance" only
                          if they explicitly want raw speed/gaming power; set
                          "battery" ONLY if they explicitly prioritise efficiency
                          OVER speed. A plain wish for "good battery life" is NOT
                          this field — leave performance_priority UNSET for that
                          (battery life is captured elsewhere). Most users → omit
                          or "balanced".
  camera_importance     — one of: critical | important | not_priority
  brand_include         — list of brand names to include (exact names only)
  brand_exclude         — list of brand names to exclude
  form_factor           — one of: standard | fold | flip

Extended preferences (set ONLY if the user clearly states them; otherwise omit):
  min_update_years      — integer: minimum YEARS of software updates wanted
                          ("2-3 years" → 2; "future-proof / 5+" → 5)
  min_storage           — integer GB: minimum storage wanted (128 | 256 | 512 | 1024)
  isp                   — mobile carrier: jio | airtel | vi | bsnl
  durability_priority   — one of: rugged | balanced | not_priority
                          Set "rugged" for rough use, drops, water resistance.
  camera_style          — one of: natural | punchy
                          "punchy/vivid/saturated/social-ready" → punchy;
                          "natural/true-to-life/realistic" → natural.
  camera_usage          — one of: casual | heavy | social_creator | professional
  os_preference         — one of: ios | stock_clean | clean_light |
                          clean_feature_rich | rich_with_bloat | lean_with_bloat
                          (clean/minimal/no-bloatware → clean_light; stock → stock_clean)
  ai_importance         — one of: important | nice_to_have | not_priority
  display_pref          — one of: large_media | compact_onehand
                          "big/large screen, immersive, media/movies" → large_media;
                          "compact, small, one-handed, pocketable" → compact_onehand.
  min_battery_capacity  — integer mAh floor, set when the user mentions battery life.
                          Map the WORDING to a tier threshold:
                            "decent / all-day / gets through the day" → 4000
                            "good / solid / lasts a full day comfortably" → 4800
                            "excellent / huge / lasts well beyond a day / 2 days" → 6801
                          Use EXACTLY one of: 4000, 4800, 6801. If battery isn't
                          mentioned, omit this field.

Return ONLY the JSON object. No explanation."""
# Note: call_gemini_json already sets response_mime_type='application/json';
# the instruction above is belt-and-braces for model compliance. (m9)


async def parse_and_acknowledge_open_query(text: str) -> tuple[dict, str | None]:
    """
    LATENCY FIX (single round-trip opener): do the open-query slot extraction AND
    the warm one-line acknowledgement in ONE Gemini call, instead of calling
    parse_open_query() then make_acknowledgement() back-to-back (two sequential
    round-trips on the most latency-sensitive turn).

    Returns (patch, acknowledgement_or_None). The patch is validated exactly like
    parse_open_query()'s output (same _build_patch_from_parsed path, same funnel
    binding), so the caller treats it identically. acknowledgement is None when
    the model didn't return usable ack text — the caller then falls back to its
    normal ack path (feasibility warning or make_acknowledgement / static string).

    On ANY error returns ({}, None); the caller already handles an empty patch and
    a missing ack. parse_open_query() and make_acknowledgement() are kept intact
    for the follow_up / free_text paths and as the fallback here.
    """
    from app.services.gemini_client import (
        call_gemini_json,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    _SYSTEM_PROMPT = _OPEN_QUERY_PARSE_PROMPT + """

ADDITIONALLY include ONE more key in the same JSON object:
  acknowledgement  — a single warm, natural sentence (max ~20 words) acknowledging
                     what the user asked for. Do NOT include a question. Do NOT name
                     any phone model or brand. Do NOT repeat their words verbatim —
                     paraphrase. Vary phrasing (don't always open with "Got it").

Return ONLY the JSON object (the slot fields you're confident about, plus
acknowledgement). No explanation."""

    try:
        parsed_dict, _tin, _tout = await call_gemini_json(
            system_prompt=_SYSTEM_PROMPT,
            user_content=text,
            output_schema=None,
            temperature=0.2,
            model=GEMINI_REASONING_MODEL,
        )
    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("parse_and_acknowledge_open_query: Gemini error, empty fallback: %s", exc)
        return {}, None
    except Exception as exc:
        logger.error("parse_and_acknowledge_open_query: unexpected error: %s", exc)
        return {}, None

    ack_raw = parsed_dict.get("acknowledgement") if isinstance(parsed_dict, dict) else None
    ack: str | None = None
    if isinstance(ack_raw, str) and ack_raw.strip():
        sent_match = re.search(r'[.!?](?=\s|$)', ack_raw)
        ack = ack_raw[:sent_match.end()].strip() if sent_match else ack_raw[:120].strip()

    patch = _build_patch_from_parsed(parsed_dict, text)
    return patch, ack


async def parse_open_query(text: str) -> dict:
    from app.services.gemini_client import (
        call_gemini_json,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    try:
        parsed_dict, _tin, _tout = await call_gemini_json(
            system_prompt=_OPEN_QUERY_PARSE_PROMPT,
            user_content=text,
            output_schema=None,
            temperature=0.1,
            model=GEMINI_REASONING_MODEL,
        )
        return _build_patch_from_parsed(parsed_dict, text)
    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("parse_open_query: Gemini error, falling back to empty parse: %s", exc)
        return {}
    except Exception as exc:
        logger.error("parse_open_query: unexpected error: %s", exc)
        return {}


def _build_patch_from_parsed(parsed_dict: dict, text: str) -> dict:
    """Turn a raw parsed-JSON dict from the open-query model into a validated
    BuyerProfile patch. Shared by parse_open_query() and
    parse_and_acknowledge_open_query() so both apply IDENTICAL validation and
    funnel-binding. Any unknown keys in parsed_dict (e.g. 'acknowledgement') are
    ignored by _OpenQueryParse (Config.extra='ignore'). Returns {} on validation
    failure."""
    try:
        parsed = _OpenQueryParse(**parsed_dict)
    except ValidationError as exc:
        logger.warning("_build_patch_from_parsed: Pydantic validation failed: %s", exc)
        return {}

    patch: dict = {}

    if parsed.intent_summary:
        patch["intent_summary"] = parsed.intent_summary

    budget_min_raw = parsed.budget_min
    budget_max_raw = parsed.budget_max

    if budget_min_raw is not None:
        patch["budget_min"] = budget_min_raw
    if budget_max_raw is not None:
        patch["budget_max"] = budget_max_raw

    if parsed.budget_band and parsed.budget_band in _BUDGET_BANDS:
        patch["budget_band"] = parsed.budget_band
    elif budget_min_raw is not None or budget_max_raw is not None:
        if budget_min_raw is not None and budget_max_raw is not None:
            mid = (budget_min_raw + budget_max_raw) // 2
        elif budget_min_raw is not None:
            mid = budget_min_raw
        else:
            mid = budget_max_raw  # type: ignore[assignment]
        patch["budget_band"] = band_from_amount(mid)

    if parsed.primary_use and parsed.primary_use in _PRIMARY_USES:
        patch["primary_use"] = parsed.primary_use
    if parsed.performance_priority and parsed.performance_priority in _PERF_PRIORITIES:
        patch["performance_priority"] = parsed.performance_priority
    if parsed.camera_importance and parsed.camera_importance in _CAMERA_IMPORTANCE:
        patch["camera_importance"] = parsed.camera_importance
    if parsed.brand_include:
        patch["brand_include"] = [b for b in parsed.brand_include if isinstance(b, str)]
    if parsed.brand_exclude:
        patch["brand_exclude"] = [b for b in parsed.brand_exclude if isinstance(b, str)]
    if parsed.form_factor and parsed.form_factor in _FORM_FACTORS:
        patch["form_factor"] = parsed.form_factor

    # Extended preferences — routed into extra_preferences (deep-merged by
    # apply_profile_patch). Each validated value also marks its funnel
    # question answered, so the funnel won't re-ask what the opener covered.
    extra: dict = {}
    if isinstance(parsed.min_update_years, int) and parsed.min_update_years > 0:
        extra["min_update_years"] = parsed.min_update_years
    if isinstance(parsed.min_storage, int) and parsed.min_storage > 0:
        extra["min_storage"] = parsed.min_storage
    if parsed.isp and parsed.isp in _ISPS:
        extra["isp"] = parsed.isp
    if parsed.durability_priority and parsed.durability_priority in _DURABILITY:
        extra["durability_priority"] = parsed.durability_priority
    if parsed.camera_style and parsed.camera_style in _CAMERA_STYLES:
        extra["camera_style"] = parsed.camera_style
    if parsed.camera_usage and parsed.camera_usage in _CAMERA_USAGES:
        extra["camera_usage"] = parsed.camera_usage
    if parsed.os_preference and parsed.os_preference in _OS_PREFERENCES:
        extra["os_preference"] = parsed.os_preference
    if parsed.ai_importance and parsed.ai_importance in _AI_IMPORTANCE:
        extra["ai_importance"] = parsed.ai_importance
    if parsed.display_pref and parsed.display_pref in _DISPLAY_PREFS:
        extra["display_pref"] = parsed.display_pref
    if isinstance(parsed.min_battery_capacity, int) and parsed.min_battery_capacity in _BATTERY_CAPACITY_TIERS:
        extra["min_battery_capacity"] = parsed.min_battery_capacity
    if extra:
        patch["extra_preferences"] = extra

    # ── Bind the opener to the funnel ─────────────────────────────────────
    # For every funnel question whose backing field the opener just filled,
    # mark it answered so the funnel never re-asks what the user already told
    # us up front. This is the explicit profile<->question binding: gap
    # analysis (_is_question_needed) is presence-based, and this stamps the
    # questions_asked list to match what was filled. The battery card is the
    # one deliberate exception — see below.
    prefilled_questions = _questions_satisfied_by_patch(patch)
    if prefilled_questions:
        patch["questions_asked"] = prefilled_questions

    logger.info(
        "parse_open_query: pre-filled slots=%s | auto-answered questions=%s from %r",
        list(patch.keys()), prefilled_questions, text[:80],
    )
    return patch


async def make_acknowledgement(last_answer_label: str, original_query: str | None) -> str:
    from app.services.gemini_client import (
        call_gemini_text,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    _SYSTEM_PROMPT = """\
You are a friendly phone recommendation assistant. The user just answered a question.
Write ONE short, warm sentence acknowledging their answer.

Strict rules:
- Maximum ~20 words.
- Do NOT include a question.
- Do NOT mention any phone model or brand name.
- Do NOT repeat the answer word-for-word — paraphrase naturally.
- Vary your phrasing across turns (don't always start with "Got it" or "Great").
- Output ONLY the single sentence. Nothing else."""

    context_parts = [f"User answered: {last_answer_label}"]
    if original_query:
        context_parts.append(f"Their original query: {original_query}")
    user_content = "\n".join(context_parts)

    try:
        text, _tin, _tout = await call_gemini_text(
            system_prompt=_SYSTEM_PROMPT,
            user_content=user_content,
            temperature=0.7,
            model=GEMINI_REASONING_MODEL,
        )
        # Extract the first sentence at terminal punctuation (m10)
        sent_match = re.search(r'[.!?](?=\s|$)', text)
        if sent_match:
            return text[:sent_match.end()].strip()
        return text[:120]

    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("make_acknowledgement: Gemini error, using fallback: %s", exc)
        return f"Got it — {last_answer_label}."
    except Exception as exc:
        logger.error("make_acknowledgement: unexpected error: %s", exc)
        return f"Got it — {last_answer_label}."


async def make_acknowledgement_with_warning(
    last_answer_label: str,
    original_query: str | None,
    feasibility_grounding: str,
) -> str:
    """
    Like make_acknowledgement, but the user's latest choice is unrealistic for
    their budget. Writes a short, warm acknowledgement FOLLOWED BY an honest
    heads-up, GROUNDED in `feasibility_grounding` (a deterministic factual string
    from feasibility_service). The LLM only phrases — it never invents the
    feasibility facts. Inform-only: we do NOT tell the user to change anything;
    we keep their choice and just set expectations.

    Falls back to a deterministic ack + grounding sentence on any LLM error, so
    the warning is shown even if Gemini is unavailable.
    """
    from app.services.gemini_client import (
        call_gemini_text,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    _SYSTEM_PROMPT = """\
You are a friendly, honest phone recommendation assistant. The user just made a
choice that is unrealistic for the budget they gave. Acknowledge their choice
warmly, then gently warn them — in plain language — that it may not be available
at their budget, so they aren't disappointed by the results later.

You are GIVEN the factual feasibility note. Use ONLY those facts. Do NOT invent
numbers, specs, phone models, or brand names.

Strict rules:
- 2 short sentences maximum. First acknowledges, second is the honest heads-up.
- Keep their choice — do NOT ask them to change it and do NOT ask a question.
- Be kind and matter-of-fact, not discouraging. Make clear we'll still find the
  closest possible options.
- Do NOT mention any phone model or brand name.
- Output ONLY the two sentences. Nothing else."""

    context_parts = [
        f"User's latest choice: {last_answer_label}",
        f"Feasibility note (facts to ground the warning): {feasibility_grounding}",
    ]
    if original_query:
        context_parts.append(f"Their original query: {original_query}")
    user_content = "\n".join(context_parts)

    try:
        text, _tin, _tout = await asyncio.wait_for(
            call_gemini_text(
                system_prompt=_SYSTEM_PROMPT,
                user_content=user_content,
                temperature=0.5,
                model=GEMINI_REASONING_MODEL,
            ),
            timeout=REPHRASE_TIMEOUT_S + 1.5,
        )
        warned = text.strip()
        if warned:
            return warned
    except asyncio.TimeoutError:
        logger.warning("make_acknowledgement_with_warning: timed out — using deterministic fallback")
    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("make_acknowledgement_with_warning: Gemini error, deterministic fallback: %s", exc)
    except Exception as exc:
        logger.error("make_acknowledgement_with_warning: unexpected error: %s", exc)

    # Deterministic fallback: a plain ack + the grounding sentence verbatim, so
    # the user is still warned even when the LLM is unavailable.
    return f"Noted. Quick heads-up though: {feasibility_grounding} We'll still find you the closest matches."


async def rephrase_question(base_text: str, context: dict) -> str:
    if not REPHRASE_ENABLED:
        return base_text

    # Some questions carry an essential note in their base_text (e.g. the AI
    # question's "mostly found on premium phones" caveat, or grouped-card
    # instructions). Rephrasing could drop that note, so skip rephrase when the
    # caller marks the question as non-rephrasable.
    if context.get("no_rephrase"):
        return base_text

    # "Sometimes" rephrase: skip the LLM call (and its latency) on a fraction of
    # questions so the funnel stays fast while still feeling varied.
    import random
    if random.random() > REPHRASE_PROBABILITY:
        return base_text

    from app.services.gemini_client import (
        call_gemini_text,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    _SYSTEM_PROMPT = """\
You are a phone recommendation assistant. Rephrase the following question naturally.

Rules:
- Keep the same meaning and intent — just vary the wording.
- Keep it short and conversational (one sentence).
- Do NOT add extra questions or context.
- Do NOT mention phones or brands.
- Output ONLY the rephrased question. Nothing else."""

    profile_snippet = ""
    if context.get("profile"):
        p = context["profile"]
        parts = []
        if p.get("primary_use"): parts.append(f"use case: {p['primary_use']}")
        if p.get("budget_band"): parts.append(f"budget: {p['budget_band']}")
        if parts: profile_snippet = f" (user context: {', '.join(parts)})"

    user_content = f"Original question: {base_text}{profile_snippet}"

    try:
        # Cap the wait so a slow Gemini call can't stall the turn — fall back to
        # base_text on timeout.
        text, _tin, _tout = await asyncio.wait_for(
            call_gemini_text(
                system_prompt=_SYSTEM_PROMPT,
                user_content=user_content,
                temperature=0.6,
                model=GEMINI_REASONING_MODEL,
            ),
            timeout=REPHRASE_TIMEOUT_S,
        )
        rephrased = text.strip()
        if rephrased:
            logger.debug("rephrase_question: %r → %r", base_text, rephrased)
            return rephrased
        return base_text

    except asyncio.TimeoutError:
        logger.warning("rephrase_question: timed out after %.1fs — using base_text", REPHRASE_TIMEOUT_S)
        return base_text
    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("rephrase_question: Gemini error, using base_text: %s", exc)
        return base_text
    except Exception as exc:
        logger.error("rephrase_question: unexpected error: %s", exc)
        return base_text
