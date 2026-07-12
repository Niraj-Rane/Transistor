"""
api/conversation.py — Conversation endpoints

Phase U1:  GET  /conversation/session  — session reconstruction (session id in X-Anon-Session header)
Phase U2:  POST /conversation/start                    — begin a new conversation (full impl)
           POST /conversation/turn                     — deterministic funnel turn (full impl)
Phase U3:  POST /conversation/turn extended with LLM parse/ack/rephrase
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from app.core.auth_deps import optional_user, require_user, user_for_chat
from app.core.config import MESSAGE_MAX_LEN
from app.core.limiter import limiter
from app.core.models import BuyerProfile
from app.repositories import analytics_repository, conversation_repository
from app.repositories import user_activity_repository
from app.services import (
    conversation_engine,
    feasibility_service,
    mode_usage_service,
    profile_service,
    question_bank,
    safety_service,
    session_service,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/conversation", tags=["conversation"])


# ── Task U1.5 — Session reconstruction ───────────────────────────────────────

@router.get("/session")
async def get_session(
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> JSONResponse:
    """
    GET /conversation/session   (session id in the X-Anon-Session header)

    Returns the latest active conversation for this anonymous session UUID:
      - conversation metadata (id, phase, status, turn counts)
      - profile (current BuyerProfile slot-fill)
      - llm_messages: minimal [{role, content}] for Gemini context reconstruction
      - ui_messages:  richer array for frontend rendering

    Returns 404 if the header is absent or no active conversation exists for this
    session.

    SECURITY (IDOR hardening): the session UUID is the only proof of ownership for
    an anonymous session, so it is carried in the X-Anon-Session header rather
    than the URL path — a path-borne UUID leaks through browser history, shared
    links, Referer headers, and proxy/CDN access logs.
    """
    if not x_anon_session:
        raise HTTPException(status_code=404, detail="No active conversation found.")
    session = await session_service.load_session(x_anon_session)
    if not session:
        raise HTTPException(
            status_code=404,
            detail="No active conversation found for this session.",
        )
    return JSONResponse(session)


# ── Task U2.5 — Start endpoint ────────────────────────────────────────────────

class StartRequest(BaseModel):
    session_uuid: str | None = Field(
        default=None,
        description="Existing session UUID from cookie. If absent, a new one is generated.",
    )
    mode: str = Field(
        default="standard",
        description="'fast' | 'standard' | 'thinking'. Chosen by the user before starting; "
                     "locked for the whole conversation once created.",
    )

    @field_validator("mode")
    @classmethod
    def validate_mode(cls, v: str) -> str:
        if v not in ("fast", "standard", "thinking"):
            raise ValueError("mode must be 'fast', 'standard', or 'thinking'")
        return v


@router.post("/start")
@limiter.limit("5/minute")  # G3 — per-IP: prevents session-flood / Gemini-parse abuse
async def start_conversation(
    request: Request,
    body: StartRequest,
    user: dict | None = Depends(user_for_chat),  # Fast needs no login; per-mode gating below. AUTH_REQUIRED_FOR_CHAT can globally require login.
) -> JSONResponse:  # request MUST be first — see limiter.py (m25)
    """
    POST /conversation/start

    Creates a new conversation + empty buyer_profile in the requested mode
    (fast/standard/thinking), subject to that mode's usage gate:
      - fast:      always allowed, no login required, unlimited.
      - standard:  anonymous gets a lifetime cap; logged-in gets a daily cap.
      - thinking:  login required; weekly + monthly caps.
    If the gate blocks the requested mode, the conversation is created in Fast
    mode instead (never a hard dead-end) and the response carries a `mode`,
    `requested_mode`, `downgraded`, and `mode_message` explaining why.

    Returns session_uuid, conversation_id, and the open-query prompt text
    that the frontend should display as the first assistant message.
    """
    client_ip = request.client.host if request.client else None

    if not body.session_uuid:
        import uuid as _uuid
        body.session_uuid = str(_uuid.uuid4())

    # Resolve the owner identity BEFORE the gate check: logged-in users are
    # keyed by their account; anonymous users are keyed by their (persisted)
    # session_uuid, which the gate uses for the anonymous lifetime cap.
    owner_user_id = (
        user["user_id"] if user
        else await session_service.resolve_user_id(body.session_uuid)
    )

    gate = await mode_usage_service.check_mode_gate(body.mode, user, owner_user_id)

    session_uuid, conversation_id, _convo_row, _profile = (
        await session_service.start_new_conversation(
            session_uuid=body.session_uuid,
            ip=client_ip,
            owner_user_id=owner_user_id,
            mode=gate.effective_mode,
        )
    )

    await mode_usage_service.record_usage_if_applicable(owner_user_id, gate.effective_mode)

    # Log analytics (sync call — run in thread)
    await asyncio.to_thread(
        analytics_repository.log_event,
        "question_shown",
        {"question_id": "open_query", "mode": gate.effective_mode},
        conversation_id=conversation_id,
        session_uuid=session_uuid,
    )

    # D5 user activity log — a per-user 'funnel_start' row (also records which mode
    # was actually used, for D6/abuse context). Keyed by the resolved owner.
    await asyncio.to_thread(
        user_activity_repository.log_activity,
        "funnel_start",
        user_id=owner_user_id,
        conversation_id=conversation_id,
        target_label=gate.effective_mode,
        metadata={"requested_mode": gate.requested_mode,
                  "effective_mode": gate.effective_mode,
                  "downgraded": gate.downgraded},
    )

    return JSONResponse({
        "session_uuid": session_uuid,
        "conversation_id": conversation_id,
        "first_question": _pick_open_query_prompt(),
        "mode": gate.effective_mode,
        "requested_mode": gate.requested_mode,
        "downgraded": gate.downgraded,
        "mode_message": gate.message,
    })


# Open-query prompt variants. Same structure/intent (ask the user to describe
# what they want freely), varied wording so the opener doesn't feel canned.
_OPEN_QUERY_PROMPTS = (
    "What kind of phone are you looking for? You can describe it in your own words — budget, use case, anything.",
    "So, what are you after in a phone? Describe it however you like — budget, what you'll use it for, anything at all.",
    "Tell me what you're looking for in a phone — in your own words. Budget, main use, a vibe, whatever comes to mind.",
    "What sort of phone do you have in mind? Feel free to just describe it — your budget, how you'll use it, anything.",
    "Describe the phone you want in your own words — budget, what it's mainly for, or anything else on your mind.",
)


def _pick_open_query_prompt() -> str:
    import random
    return random.choice(_OPEN_QUERY_PROMPTS)


# ── Task U2.6 — Turn endpoint (deterministic) ────────────────────────────────

class TurnRequest(BaseModel):
    conversation_id: str
    turn_type: str = Field(
        description=(
            "'open_query' — free-text opener (first user turn). "
            "'follow_up'  — structured answer to a question card. "
            "'free_text'  — a free-text message typed mid-funnel into the "
            "always-open chat bar (routed: question / requirement / answer)."
        ),
    )
    question_id: str | None = None
    answer_option: str | None = None
    answer_options: list[str] | None = Field(
        default=None,
        description="Multiple selected option ids for a multi_select question (e.g. brand).",
    )
    group_answers: dict[str, str] | None = Field(
        default=None,
        description=(
            "For a GROUPED question (e.g. battery): a map of group_id -> chosen "
            "option_id, one pick per group."
        ),
    )
    custom_text: str | None = Field(
        default=None,
        max_length=MESSAGE_MAX_LEN,
        description="Free-text custom answer (budget amount, brand name, open query).",
    )

    @field_validator("turn_type")
    @classmethod
    def validate_turn_type(cls, v: str) -> str:
        if v not in ("open_query", "follow_up", "free_text"):
            raise ValueError("turn_type must be 'open_query', 'follow_up', or 'free_text'")
        return v


@router.post("/turn")
@limiter.limit("30/minute")  # G3 — per-IP: rate-limit funnel turns
async def conversation_turn(
    request: Request,
    body: TurnRequest,
    user: dict | None = Depends(user_for_chat),
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> JSONResponse:  # request MUST be first — see limiter.py (m25)
    """
    POST /conversation/turn

    Processes one funnel turn and returns the next state.

    turn_type='open_query':
      - Stores the free text as open_query_text verbatim.
      - Phase U3 will pre-fill profile slots from it via Gemini parse.
      - Phase U2: slots are NOT pre-filled, funnel starts from q1.

    turn_type='follow_up':
      - Applies the answer to the profile (structured or custom).
      - Recomputes signal score.
      - Returns the next question card or ready_to_recommend=True.

    Response shape:
      {
        acknowledgement: str,              # static in U2; Gemini-generated in U3
        question_card: { ... } | null,    # next question to show, or null if done
        profile: { ... },                  # current BuyerProfile state
        ready_to_recommend: bool,
        signal_score: int,
      }
    """
    # ── 1. Load conversation + profile ────────────────────────────────────────
    convo_row = await session_service._load_conversation_row(body.conversation_id)
    if not convo_row:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if convo_row["status"] != "active":
        raise HTTPException(status_code=409, detail="Conversation is no longer active.")

    profile = await profile_service.load_profile(body.conversation_id)
    if not profile:
        raise HTTPException(status_code=404, detail="Profile not found for this conversation.")

    # Ownership: works for authenticated OR anonymous callers (Fast/Standard-anon
    # conversations have no logged-in user, so ownership is proven via the
    # X-Anon-Session header instead). Same 404 as not-found either way.
    if not await session_service.resolve_ownership_match(convo_row.get("user_id"), user, x_anon_session):
        raise HTTPException(status_code=404, detail="Conversation not found.")

    # The funnel's question floor/ceiling depend on this conversation's mode
    # (fast/standard/thinking), set once at /start and immutable since. This
    # sets the contextvar conversation_engine reads internally — see
    # set_funnel_mode's docstring for why no call-site plumbing is needed.
    mode = convo_row.get("mode") or "standard"
    conversation_engine.set_funnel_mode(mode)

    turn_index = convo_row["turn_count"]

    # ── 2. Process the turn ───────────────────────────────────────────────────
    acknowledgement: str
    profile_delta: dict = {}
    answer_label: str = ""
    rows_written: int = 0   # how many message rows this turn produces — used to advance turn_count

    if body.turn_type == "open_query":
        # Store verbatim; then call U3 parser to pre-fill slots from the text
        text = (body.custom_text or "").strip()
        if not text:
            raise HTTPException(status_code=422, detail="open_query requires custom_text.")

        # D5 user activity log — the clearest "query run" signal: the user's
        # opening free-text query. Keyed by the conversation owner (anon or not).
        await asyncio.to_thread(
            user_activity_repository.log_activity,
            "open_query",
            user_id=convo_row.get("user_id"),
            conversation_id=body.conversation_id,
            target_label=text[:120],
            metadata={"length": len(text), "mode": mode},
        )

        # G2 — Domain pre-check on free-text entry (same rule as /conversation/qa).
        # LATENCY FIX: run the domain pre-check CONCURRENTLY with a COMBINED
        # parse+acknowledge call (one Gemini round-trip that returns both the
        # extracted slots AND the warm one-line acknowledgement). This collapses
        # the opener from three sequential Gemini calls (precheck → parse → ack)
        # to effectively one round-trip's latency. If the message is off-topic we
        # simply discard the (already-running) parse result.
        is_on_topic, (extracted, ack_text) = await asyncio.gather(
            safety_service.domain_precheck(text),
            conversation_engine.parse_and_acknowledge_open_query(text),
        )
        if not is_on_topic:
            await asyncio.to_thread(
                analytics_repository.log_event,
                "off_topic_refused",
                {"source": "open_query", "length": len(text)},
                conversation_id=body.conversation_id,
            )
            return JSONResponse({
                "acknowledgement": safety_service.get_canned_refusal(),
                "question_card": None,
                "profile": profile.model_dump(),
                "ready_to_recommend": False,
                "signal_score": profile.signal_score,
                "refused": True,
            })

        # Detect, BEFORE merging, two opener-driven offers we may present to the
        # user as explicit choices (never auto-applied):
        #   1. express search — user wants a good in-budget phone fast, no interview.
        #   2. brand broaden — user named exactly one brand; offer to widen scope.
        express_intent = conversation_engine.detect_express_intent(text, extracted)
        single_brand = conversation_engine.single_brand_in_patch(extracted)

        # Merge: open_query_text + any extracted slots in one atomic patch
        patch = {"open_query_text": text, **extracted}
        profile, profile_delta = profile_service.apply_profile_patch(profile, patch)

        # Feasibility check on the opener: if the user stated both a budget and an
        # unrealistic-for-it choice up front (e.g. a foldable on a budget), warn
        # honestly right away. Only axes the opener can fill (budget, form_factor)
        # are reachable here; the funnel cards cover the rest later.
        findings = feasibility_service.recheck_all_on_budget(profile)
        if findings:
            grounding = feasibility_service.summarize_findings(findings)
            acknowledgement = await conversation_engine.make_acknowledgement_with_warning(
                text, None, grounding,
            )
        elif ack_text:
            # Use the acknowledgement produced by the combined parse+ack call —
            # no extra Gemini round-trip needed.
            acknowledgement = ack_text
        else:
            # Combined call didn't return usable ack text (rare) — fall back to a
            # dedicated ack call, matching the original behaviour.
            acknowledgement = await conversation_engine.make_acknowledgement(text, None)
        answer_label = text

        # Persist user + assistant pair (two rows, sequential turn_index values)
        rows_written = await session_service.append_turn_messages(
            body.conversation_id,
            start_turn_index=turn_index,
            user_content=text,
            assistant_content=acknowledgement,
            profile_delta=profile_delta,
            signal_score_after=profile.signal_score,
        )

        # Fast mode: no interview, ever. The single opener IS the whole
        # interaction: skip express/brand offers, skip the funnel entirely, go
        # straight to recommendation with whatever slots the opener gave us
        # (however sparse). This is what makes Fast mode fast — the user chose
        # it precisely to avoid any follow-up.
        if mode == "fast":
            await profile_service.persist_profile_update(body.conversation_id, profile)
            if rows_written:
                await session_service.advance_turn(body.conversation_id, by=rows_written)
            await session_service.touch(body.conversation_id)
            await session_service.transition_phase(body.conversation_id, "recommendation")
            await asyncio.to_thread(
                analytics_repository.log_event,
                "fast_mode_single_query", {}, conversation_id=body.conversation_id,
            )
            return JSONResponse({
                "acknowledgement": acknowledgement,
                "question_card": None,
                "profile": profile.model_dump(),
                "ready_to_recommend": True,
                "signal_score": profile.signal_score,
            })

        # ── Opener-driven offers ──────────────────────────────────────────────
        # If the opener triggered an express-search or single-brand offer, present
        # it as an explicit choice INSTEAD of the next question. The user taps a
        # choice (sent back as a follow_up with question_id '__express__' or
        # '__brand_scope__'), so nothing is auto-skipped or auto-broadened. Express
        # takes priority (it short-circuits the whole interview); the brand offer
        # is shown when there's no express offer but a single brand was named.
        offer_card = None
        if express_intent:
            offer_card = {
                "question_id": "__express__",
                "text": (
                    "I can find you a great phone in that budget right now — recent, "
                    "well-reviewed, strong all-rounders — or ask a few quick questions "
                    "to tailor it. What would you prefer?"
                ),
                "grouped": False,
                "multi_select": False,
                "allow_custom": False,
                "options": [
                    {"id": "express", "label": "⚡ Just find my best match now"},
                    {"id": "interview", "label": "Ask me a few quick questions"},
                ],
            }
        elif single_brand:
            offer_card = {
                "question_id": "__brand_scope__",
                "text": (
                    f"Got it — you mentioned {single_brand}. Should I look only at "
                    f"{single_brand} phones, or are you open to other brands too if "
                    f"they're a better fit?"
                ),
                "grouped": False,
                "multi_select": False,
                "allow_custom": False,
                "options": [
                    {"id": "only", "label": f"Only {single_brand}"},
                    {"id": "open", "label": "Open to other brands too"},
                ],
            }

        if offer_card is not None:
            await profile_service.persist_profile_update(body.conversation_id, profile)
            if rows_written:
                await session_service.advance_turn(body.conversation_id, by=rows_written)
            await session_service.touch(body.conversation_id)
            await asyncio.to_thread(
                analytics_repository.log_event,
                "question_shown",
                {"question_id": offer_card["question_id"]},
                conversation_id=body.conversation_id,
            )
            return JSONResponse({
                "acknowledgement": acknowledgement,
                "question_card": offer_card,
                "profile": profile.model_dump(),
                "ready_to_recommend": False,
                "signal_score": profile.signal_score,
            })

    elif body.turn_type == "free_text":
        # Always-open chat DURING the funnel. The user typed a free-text message
        # while a question card was showing. Route it so only a real requirement
        # touches the profile; questions are answered without derailing anything.
        text = (body.custom_text or "").strip()
        if not text:
            raise HTTPException(status_code=422, detail="free_text requires custom_text.")

        # Domain guard first (same as the opener). LATENCY FIX: run the domain
        # pre-check CONCURRENTLY with the mid-funnel router — both are independent
        # cheap Flash-Lite calls, and the router result is simply discarded if the
        # message turns out off-topic. Saves one round-trip on every typed message.
        is_on_topic, route = await asyncio.gather(
            safety_service.domain_precheck(text),
            conversation_engine.route_midfunnel_message(text, body.question_id),
        )
        if not is_on_topic:
            await asyncio.to_thread(
                analytics_repository.log_event,
                "off_topic_refused",
                {"source": "free_text", "length": len(text)},
                conversation_id=body.conversation_id,
            )
            # Re-show the current question so the user isn't stranded.
            ready, next_q = conversation_engine.check_funnel_status(profile)
            question_card = None
            if next_q:
                display_text = await conversation_engine.rephrase_question(
                    next_q["base_text"],
                    {"profile": profile.model_dump(), "no_rephrase": True},
                )
                question_card = question_bank.question_card(next_q, display_text, profile=profile)
            return JSONResponse({
                "acknowledgement": safety_service.get_canned_refusal(),
                "question_card": question_card,
                "profile": profile.model_dump(),
                "ready_to_recommend": False,
                "signal_score": profile.signal_score,
                "refused": True,
            })

        # ── question: answer the aside, DON'T touch the profile, re-show card ──
        if route == "question":
            acknowledgement = await conversation_engine.answer_midfunnel_aside(text)
            rows_written = await session_service.append_turn_messages(
                body.conversation_id,
                start_turn_index=turn_index,
                user_content=text,
                assistant_content=acknowledgement,
                qa_intent="midfunnel_question",
                signal_score_after=profile.signal_score,
            )
            if rows_written:
                await session_service.advance_turn(body.conversation_id, by=rows_written)
            await session_service.touch(body.conversation_id)

            # Re-show the SAME current question (profile unchanged → same gap).
            ready, next_q = conversation_engine.check_funnel_status(profile)
            question_card = None
            if next_q:
                display_text = await conversation_engine.rephrase_question(
                    next_q["base_text"],
                    {"profile": profile.model_dump(), "no_rephrase": True},
                )
                question_card = question_bank.question_card(next_q, display_text, profile=profile)
            await asyncio.to_thread(
                analytics_repository.log_event,
                "midfunnel_question", {"question_id": body.question_id},
                conversation_id=body.conversation_id,
            )
            return JSONResponse({
                "acknowledgement": acknowledgement,
                "question_card": question_card,
                "profile": profile.model_dump(),
                "ready_to_recommend": ready,
                "signal_score": profile.signal_score,
            })

        # ── requirement: parse into the profile, then continue the funnel ─────
        if route == "requirement":
            extracted = await conversation_engine.parse_open_query(text)
            if extracted:
                # parse_open_query stamps questions_asked for what it filled; merge
                # that with the already-answered set so we don't lose prior progress.
                merged_qa = list(profile.questions_asked)
                for qid in extracted.get("questions_asked", []):
                    if qid not in merged_qa:
                        merged_qa.append(qid)
                if "questions_asked" in extracted:
                    extracted = {**extracted, "questions_asked": merged_qa}
                # brand from a mid-funnel requirement REPLACES (don't merge stale).
                profile, profile_delta = profile_service.apply_profile_patch(profile, extracted)
                acknowledgement = await conversation_engine.make_acknowledgement(text, profile.open_query_text)
            else:
                # Router said 'requirement' but nothing parseable — treat as aside.
                acknowledgement = await conversation_engine.answer_midfunnel_aside(text)

            rows_written = await session_service.append_turn_messages(
                body.conversation_id,
                start_turn_index=turn_index,
                user_content=text,
                assistant_content=acknowledgement,
                profile_delta=profile_delta,
                qa_intent="midfunnel_requirement",
                signal_score_after=profile.signal_score,
            )
            await profile_service.persist_profile_update(body.conversation_id, profile)
            if rows_written:
                await session_service.advance_turn(body.conversation_id, by=rows_written)
            await session_service.touch(body.conversation_id)

            ready, next_q = conversation_engine.check_funnel_status(profile)
            if ready:
                await session_service.transition_phase(body.conversation_id, "recommendation")
            question_card = None
            if next_q:
                display_text = await conversation_engine.rephrase_question(
                    next_q["base_text"],
                    {"profile": profile.model_dump(), "no_rephrase": next_q.get("no_rephrase", False)},
                )
                question_card = question_bank.question_card(next_q, display_text, profile=profile)
                await asyncio.to_thread(
                    analytics_repository.log_event,
                    "question_shown", {"question_id": next_q["id"]},
                    conversation_id=body.conversation_id,
                )
            return JSONResponse({
                "acknowledgement": acknowledgement,
                "question_card": question_card,
                "profile": profile.model_dump(),
                "ready_to_recommend": ready,
                "signal_score": profile.signal_score,
            })

        # ── answer: they answered the CURRENT card in prose — route to its
        #    normal custom-answer path by falling through with question_id set.
        if route == "answer" and body.question_id:
            profile, profile_delta = await conversation_engine.apply_answer(
                profile,
                question_id=body.question_id,
                answer_option=None,
                custom_value=text,
            )
            acknowledgement = await conversation_engine.make_acknowledgement(text, profile.open_query_text)
            rows_written = await session_service.append_turn_messages(
                body.conversation_id,
                start_turn_index=turn_index,
                user_content=text,
                assistant_content=acknowledgement,
                question_id=body.question_id,
                answer_option="custom",
                profile_delta=profile_delta,
                signal_score_after=profile.signal_score,
            )
            await profile_service.persist_profile_update(body.conversation_id, profile)
            if rows_written:
                await session_service.advance_turn(body.conversation_id, by=rows_written)
            await session_service.touch(body.conversation_id)

            ready, next_q = conversation_engine.check_funnel_status(profile)
            if ready:
                await session_service.transition_phase(body.conversation_id, "recommendation")
            question_card = None
            if next_q:
                display_text = await conversation_engine.rephrase_question(
                    next_q["base_text"],
                    {"profile": profile.model_dump(), "no_rephrase": next_q.get("no_rephrase", False)},
                )
                question_card = question_bank.question_card(next_q, display_text, profile=profile)
            return JSONResponse({
                "acknowledgement": acknowledgement,
                "question_card": question_card,
                "profile": profile.model_dump(),
                "ready_to_recommend": ready,
                "signal_score": profile.signal_score,
            })

        # Fallback: 'answer' with no question_id — treat as an aside so we never
        # silently drop the message.
        acknowledgement = await conversation_engine.answer_midfunnel_aside(text)
        rows_written = await session_service.append_turn_messages(
            body.conversation_id,
            start_turn_index=turn_index,
            user_content=text,
            assistant_content=acknowledgement,
            qa_intent="midfunnel_question",
            signal_score_after=profile.signal_score,
        )
        if rows_written:
            await session_service.advance_turn(body.conversation_id, by=rows_written)
        await session_service.touch(body.conversation_id)
        ready, next_q = conversation_engine.check_funnel_status(profile)
        question_card = None
        if next_q:
            display_text = await conversation_engine.rephrase_question(
                next_q["base_text"],
                {"profile": profile.model_dump(), "no_rephrase": True},
            )
            question_card = question_bank.question_card(next_q, display_text, profile=profile)
        return JSONResponse({
            "acknowledgement": acknowledgement,
            "question_card": question_card,
            "profile": profile.model_dump(),
            "ready_to_recommend": ready,
            "signal_score": profile.signal_score,
        })

    elif body.turn_type == "follow_up":
        if not body.question_id:
            raise HTTPException(status_code=422, detail="follow_up requires question_id.")

        from app.services.question_bank import CLOSER_QUESTION, get_option

        # ── Opener-offer responses (express / brand scope) ────────────────────
        # These are answers to the synthetic offer cards returned right after the
        # open query. They are NOT real question-bank questions, so they're
        # handled here before the normal answer flow.
        if body.question_id in ("__express__", "__brand_scope__"):
            choice = (body.answer_option or "").strip().lower()

            if body.question_id == "__express__" and choice == "express":
                # Express path: skip the interview entirely. The profile already
                # has the opener's budget (+ any stated slots); that's enough for
                # a 'best overall, recent, in-budget' search. Mark ready and
                # transition straight to recommendation. No default values are
                # injected — the reranker's recency + experience grounding handles
                # 'recent and great overall' on its own.
                acknowledgement = "On it — finding your best matches now."
                rows_written = await session_service.append_turn_messages(
                    body.conversation_id,
                    start_turn_index=turn_index,
                    user_content="Just find my best match now",
                    assistant_content=acknowledgement,
                    question_id=body.question_id,
                    answer_option="express",
                    signal_score_after=profile.signal_score,
                )
                await profile_service.persist_profile_update(body.conversation_id, profile)
                if rows_written:
                    await session_service.advance_turn(body.conversation_id, by=rows_written)
                await session_service.touch(body.conversation_id)
                await session_service.transition_phase(body.conversation_id, "recommendation")
                await asyncio.to_thread(
                    analytics_repository.log_event,
                    "express_search_chosen", {}, conversation_id=body.conversation_id,
                )
                return JSONResponse({
                    "acknowledgement": acknowledgement,
                    "question_card": None,
                    "profile": profile.model_dump(),
                    "ready_to_recommend": True,
                    "signal_score": profile.signal_score,
                })

            if body.question_id == "__brand_scope__" and choice == "open":
                # User wants to explore beyond the single brand they named: clear
                # the brand_include so the search isn't gated to one maker. (The
                # opener's other slots stay intact.)
                profile, profile_delta = profile_service.apply_profile_patch(
                    profile, {"brand_include": []},
                )
                acknowledgement = "Great — I'll look across all brands for the best fit."
            elif body.question_id == "__brand_scope__":
                acknowledgement = "Sticking with that brand, then."
            else:
                # __express__ + 'interview' (or any non-express choice): just
                # proceed into the normal funnel; no profile change.
                acknowledgement = "Sure — a few quick questions then."

            rows_written = await session_service.append_turn_messages(
                body.conversation_id,
                start_turn_index=turn_index,
                user_content=answer_label or (body.answer_option or ""),
                assistant_content=acknowledgement,
                question_id=body.question_id,
                answer_option=body.answer_option,
                profile_delta=profile_delta,
                signal_score_after=profile.signal_score,
            )
            await profile_service.persist_profile_update(body.conversation_id, profile)
            if rows_written:
                await session_service.advance_turn(body.conversation_id, by=rows_written)
            await session_service.touch(body.conversation_id)

            ready, next_q = conversation_engine.check_funnel_status(profile)
            if ready:
                await session_service.transition_phase(body.conversation_id, "recommendation")
            question_card = None
            if next_q:
                display_text = await conversation_engine.rephrase_question(
                    next_q["base_text"],
                    {"profile": profile.model_dump(), "no_rephrase": next_q.get("no_rephrase", False)},
                )
                question_card = question_bank.question_card(next_q, display_text, profile=profile)
                await asyncio.to_thread(
                    analytics_repository.log_event,
                    "question_shown",
                    {"question_id": next_q["id"]},
                    conversation_id=body.conversation_id,
                )
            return JSONResponse({
                "acknowledgement": acknowledgement,
                "question_card": question_card,
                "profile": profile.model_dump(),
                "ready_to_recommend": ready,
                "signal_score": profile.signal_score,
            })

        # ── Special case: "ask me more questions" at the closer ───────────────
        # If the user answers the final free-text question by asking to be asked
        # MORE questions (instead of giving a real requirement), grant one extra
        # round of previously-skipped questions; politely decline a second time.
        # NOTE: the frontend sends a free-text closer answer as
        # answer_option="custom" + custom_text, so "custom" must be treated as
        # "no real option selected" here — otherwise this branch is skipped and
        # the "ask me more" request silently falls through to apply_answer.
        closer_more_request = (
            body.question_id == CLOSER_QUESTION
            and body.answer_option in (None, "custom")
            and not body.answer_options
            and not body.group_answers
            and bool((body.custom_text or "").strip())
            and await conversation_engine.is_request_for_more_questions(body.custom_text or "")
        )
        if closer_more_request:
            user_text = (body.custom_text or "").strip()
            if conversation_engine.can_grant_more_questions(profile):
                # Grant: bump the extra-round counter, DON'T mark the closer
                # answered, and let gap-analysis surface the next skipped question.
                profile, profile_delta = conversation_engine.grant_extra_questions_round(profile)
                acknowledgement = "Sure — let's go a bit deeper. A couple more quick questions."
            else:
                # Decline: no rounds left (or nothing left to ask). Treat the
                # closer as answered-with-nothing so the funnel can finish, and
                # tell the user gently that this is the last of the questions.
                profile, profile_delta = await conversation_engine.apply_answer(
                    profile, question_id=CLOSER_QUESTION,
                    answer_option=None, custom_value=None,
                )
                acknowledgement = (
                    "That's all the questions I have for now — I've got a good picture "
                    "of what you're after. Let's look at your matches."
                )
            answer_label = user_text
            rows_written = await session_service.append_turn_messages(
                body.conversation_id,
                start_turn_index=turn_index,
                user_content=answer_label,
                assistant_content=acknowledgement,
                question_id=body.question_id,
                answer_option="more_questions_request",
                profile_delta=profile_delta,
                signal_score_after=profile.signal_score,
            )
            await profile_service.persist_profile_update(body.conversation_id, profile)
            if rows_written:
                await session_service.advance_turn(body.conversation_id, by=rows_written)
            await session_service.touch(body.conversation_id)

            ready, next_q = conversation_engine.check_funnel_status(profile)
            if ready:
                await session_service.transition_phase(body.conversation_id, "recommendation")
            question_card = None
            if next_q:
                display_text = await conversation_engine.rephrase_question(
                    next_q["base_text"],
                    {"profile": profile.model_dump(), "no_rephrase": next_q.get("no_rephrase", False)},
                )
                question_card = question_bank.question_card(next_q, display_text, profile=profile)
                await asyncio.to_thread(
                    analytics_repository.log_event,
                    "question_shown",
                    {"question_id": next_q["id"]},
                    conversation_id=body.conversation_id,
                )
            return JSONResponse({
                "acknowledgement": acknowledgement,
                "question_card": question_card,
                "profile": profile.model_dump(),
                "ready_to_recommend": ready,
                "signal_score": profile.signal_score,
            })

        # Resolve label for acknowledgement
        if body.group_answers:
            # Grouped: join the chosen option labels across all groups.
            from app.services.question_bank import get_group_option
            glabels = []
            for gid, oid in body.group_answers.items():
                opt = get_group_option(body.question_id, gid, oid)
                if opt:
                    glabels.append(opt["label"])
            answer_label = "; ".join(glabels) if glabels else ""
        elif body.answer_options:
            # Multi-select: join the chosen option labels.
            labels = []
            for oid in body.answer_options:
                opt = get_option(body.question_id, oid)
                if opt:
                    labels.append(opt["label"])
            answer_label = ", ".join(labels) if labels else ""
        elif body.answer_option and body.answer_option != "custom":
            opt = get_option(body.question_id, body.answer_option)
            answer_label = opt["label"] if opt else body.answer_option
        else:
            answer_label = body.custom_text or ""

        # Apply answer
        profile, profile_delta = await conversation_engine.apply_answer(
            profile,
            question_id=body.question_id,
            answer_option=body.answer_option,
            custom_value=body.custom_text,
            answer_options=body.answer_options,
            group_answers=body.group_answers,
        )

        # Feasibility check (deterministic): is this choice realistic for the
        # stated budget? If budget was JUST set, re-check every prior answer; for
        # any other answer, check only that axis. Findings drive an honest inline
        # warning that keeps the user's choice (inform-only).
        if body.question_id == "budget":
            findings = feasibility_service.recheck_all_on_budget(profile)
        else:
            findings = feasibility_service.check_answer_feasibility(profile, body.question_id)

        if findings:
            grounding = feasibility_service.summarize_findings(findings)
            acknowledgement = await conversation_engine.make_acknowledgement_with_warning(
                answer_label, profile.open_query_text, grounding,
            )
        else:
            # Acknowledgement (U2: static placeholder; U3: Gemini)
            acknowledgement = await conversation_engine.make_acknowledgement(
                answer_label, profile.open_query_text
            )

        # Persist both messages for this turn (two rows, sequential turn_index values)
        rows_written = await session_service.append_turn_messages(
            body.conversation_id,
            start_turn_index=turn_index,
            user_content=answer_label,
            assistant_content=acknowledgement,
            question_id=body.question_id,
            answer_option=body.answer_option or (
                ",".join(f"{g}:{o}" for g, o in body.group_answers.items()) if body.group_answers
                else (",".join(body.answer_options) if body.answer_options else "custom")
            ),
            profile_delta=profile_delta,
            signal_score_after=profile.signal_score,
        )

    # ── 3. Persist profile update ─────────────────────────────────────────────
    await profile_service.persist_profile_update(body.conversation_id, profile)

    # ── 4. Advance turn counter + touch ───────────────────────────────────────
    # by=rows_written keeps conversations.turn_count in lockstep with messages
    # rows. UNIQUE (conversation_id, turn_index) requires this.
    if rows_written:
        await session_service.advance_turn(body.conversation_id, by=rows_written)
    await session_service.touch(body.conversation_id)

    # ── 5. Gap analysis — what's next? ────────────────────────────────────────
    # check_funnel_status returns (ready, next_q) in one pass — next_question() is
    # called at most once per turn instead of twice (M3 fix).
    ready, next_q = conversation_engine.check_funnel_status(profile)

    # ── 6. If moving to recommendation, transition phase ──────────────────────
    if ready:
        await session_service.transition_phase(body.conversation_id, "recommendation")

    # ── 7. Shape next question card ───────────────────────────────────────────
    question_card = None
    if next_q:
        # U3 will optionally rephrase base_text; U2 returns it unchanged
        display_text = await conversation_engine.rephrase_question(
            next_q["base_text"],
            {"profile": profile.model_dump(), "no_rephrase": next_q.get("no_rephrase", False)},
        )
        question_card = question_bank.question_card(next_q, display_text, profile=profile)

        # Analytics (sync call — run in thread)
        await asyncio.to_thread(
            analytics_repository.log_event,
            "question_shown",
            {"question_id": next_q["id"]},
            conversation_id=body.conversation_id,
        )

    return JSONResponse({
        "acknowledgement": acknowledgement,
        "question_card": question_card,
        "profile": profile.model_dump(),
        "ready_to_recommend": ready,
        "signal_score": profile.signal_score,
    })
