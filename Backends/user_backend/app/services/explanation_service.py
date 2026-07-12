"""
Tasks U6.3, U6.4 — Explanation Service

Grounding sources (fetched concurrently per phone):
  - pipeline.inference_entries (Run C)        — structured technical signals
  - pipeline.phone_experiences (Run B)        — real-world experience text
  - catalog.phone_spec_blobs (pre-assembled)  — the SAME spec facts the user
                                                sees on the spec page, filtered
                                                to the user's stated priorities

Invariant: The LLM reads grounding data and writes prose. It does NOT rank,
           score, or select phones. That was done by the reranker.

The explanation is a PERSONALISED, per-phone summary: it connects what THIS user
said they want (their conversation + full buyer profile, including the richer
extra_preferences signals) to what THIS phone actually offers, grounded in specs,
inferred signals, and real-world experience notes.
"""

from __future__ import annotations

import asyncio
import logging

from app.core.config import GEMINI_RECO_MODEL, GEMINI_RECO_FALLBACK_MODEL
from app.core.models import BuyerProfile
from app.repositories import recommendation_repository
from app.services import relevance_selectors

logger = logging.getLogger(__name__)


def _truncate_at_word(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    truncated = text[:limit]
    last_space = truncated.rfind(" ")
    cut = truncated[:last_space] if last_space > 0 else truncated
    return cut.rstrip() + "…"


# Human-readable labels for the blob sections we surface in the prompt.
_SECTION_LABELS: dict[str, str] = {
    "battery_and_charging":       "Battery & charging",
    "os_and_security":            "Software & updates",
    "processor_details":          "Processor",
    "cameras":                    "Cameras",
    "photo":                      "Photo",
    "video":                      "Video",
    "camera_features":            "Camera features",
    "body":                       "Build & body",
    "certifications":             "Certifications (IP rating, audio, etc.)",
    "network":                    "Network & 5G bands",
    "connectivity":               "Connectivity",
    "performance_and_benchmarks": "Performance & benchmarks",
    "display":                    "Display",
    "ai_and_smart_features":      "AI & smart features",
    "audio":                      "Audio",
}


def _flatten_section(value, depth: int = 0) -> list[str]:
    """Flatten one blob section (nested dict / list / multi-line string) into
    short 'key: value' lines for the prompt. Newlines inside values become
    comma-separated so each fact stays on one readable line."""
    lines: list[str] = []
    indent = "  " * (depth + 1)
    if isinstance(value, dict):
        for k, v in value.items():
            if v in (None, "", [], {}):
                continue
            if isinstance(v, (dict, list)):
                nested = _flatten_section(v, depth + 1)
                if nested:
                    lines.append(f"{indent}{k}:")
                    lines.extend(nested)
            else:
                flat = str(v).replace("\n", ", ")
                lines.append(f"{indent}{k}: {flat}")
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, (dict, list)):
                lines.extend(_flatten_section(item, depth))
            elif item not in (None, ""):
                flat = str(item).replace("\n", ", ")
                lines.append(f"{indent}- {flat}")
    else:
        flat = str(value).replace("\n", ", ")
        lines.append(f"{indent}{flat}")
    return lines


def _format_spec_blob(blob_sections: dict) -> list[str]:
    """Render the selected blob sections into labelled prompt lines."""
    if not blob_sections:
        return []
    out: list[str] = ["Specifications (from the phone's spec sheet):"]
    for name, value in blob_sections.items():
        label = _SECTION_LABELS.get(name, name.replace("_", " ").title())
        section_lines = _flatten_section(value)
        if section_lines:
            out.append(f"  [{label}]")
            out.extend(section_lines)
    return out


def _profile_priority_lines(profile: BuyerProfile) -> list[str]:
    """Human-readable phrasing for the user's priorities, including the richer
    extra_preferences signals (camera style, ISP, durability, updates, etc.) —
    not just the four typed columns. This is what lets the summary personalise."""
    parts: list[str] = []
    e = profile.extra_preferences or {}

    # Typed columns
    if profile.primary_use:          parts.append(f"main use: {profile.primary_use}")
    if profile.performance_priority: parts.append(f"performance priority: {profile.performance_priority}")
    if profile.camera_importance:    parts.append(f"camera importance: {profile.camera_importance}")
    if profile.budget_band:          parts.append(f"budget band: {profile.budget_band.replace('_', ' ')}")
    if profile.brand_include:        parts.append(f"prefers brands: {', '.join(profile.brand_include)}")
    if profile.brand_exclude:        parts.append(f"avoids brands: {', '.join(profile.brand_exclude)}")
    if profile.form_factor and profile.form_factor != "standard":
        parts.append(f"form factor: {profile.form_factor}")

    # extra_preferences (the richer funnel + open-query signals)
    _LABELS = {
        "camera_style":         lambda v: f"photo style wanted: {v}",
        "camera_usage":         lambda v: f"camera usage: {v}",
        "isp":                  lambda v: f"mobile network: {v}",
        "durability_priority":  lambda v: f"durability: {v}",
        "min_update_years":     lambda v: f"wants ~{v}+ years of updates",
        "min_storage":          lambda v: f"wants >= {v} GB storage",
        "os_preference":        lambda v: f"software feel: {str(v).replace('_', ' ')}",
        "ai_importance":        lambda v: f"AI features: {str(v).replace('_', ' ')}",
        "min_battery_capacity": lambda v: f"battery size target: {v} mAh",
        "charging_pref":        lambda v: f"charging: {str(v).replace('_', ' ')}",
        "charger_required":     lambda v: f"charger-in-box: {str(v).replace('_', ' ')}",
        "display_pref":         lambda v: f"display preference: {str(v).replace('_', ' ')}",
    }
    for key, fmt in _LABELS.items():
        val = e.get(key)
        if val not in (None, "", "no_preference", "not_priority"):
            parts.append(fmt(val))
    return parts


# Shared system prompt for both the streaming and non-streaming explanation paths.
_EXPLANATION_SYSTEM_PROMPT = """\
You are a phone recommendation assistant writing a PERSONALISED summary of ONE
phone for ONE specific user, in the second person ("you").

Your goal: connect what THIS user said they want to what THIS phone actually
offers, using ONLY the provided grounding data. Every claim must trace to a fact
in the context (a spec, an inferred signal, or a real-world experience note).

How to write it:
- Write 4 to 6 flowing sentences. No bullet points, no headings.
- Lead with what matters MOST to this user (their priorities are listed first).
- Tie each of their stated wants to a concrete, grounded detail. For example: if
  they wanted vivid, social-ready photos and an experience note says the camera
  produces punchy, upload-ready shots, say so. If they're on a particular mobile
  network and an inferred signal rates that network's band coverage, mention it.
  If they handle their phone roughly, cite the IP rating, glass, and build.
- Be honest and balanced: if the data shows a relevant weakness or trade-off,
  weave it in QUIETLY in a single clause — don't dwell on it, don't make a list
  of cons, and never invent a positive to paper over a gap.
- Refer to the phone by name at most once.
- Do NOT invent specs, numbers, brands, or features not present in the context.
- Output ONLY the summary prose. Nothing else."""


def _build_explanation_prompt(
    phone: dict,
    profile: BuyerProfile,
    inferred: dict | None,
    inference_entries: list[dict],
    experience_entries: list[dict],
    blob_sections: dict | None,
) -> str:
    """Assemble the grounding context string fed to the LLM for one phone.
    Shared by both compose_explanation (non-stream) and stream_explanation."""
    ctx_lines: list[str] = []
    ctx_lines.append(f"Phone: {phone.get('model_name')} by {phone.get('brand_name')}")
    _price = phone.get("launch_price")
    ctx_lines.append(f"Price: ₹{_price:,}" if isinstance(_price, (int, float)) else "Price: N/A")

    # Conversation context: the user's own words, then their structured priorities.
    if profile.open_query_text:
        ctx_lines.append(f'User said (their own words): "{_truncate_at_word(profile.open_query_text, 400)}"')
    intent = getattr(profile, "intent_summary", None)
    if intent:
        ctx_lines.append(f"Intent summary: {intent}")

    priorities = _profile_priority_lines(profile)
    if priorities:
        ctx_lines.append("User priorities (most important first): " + "; ".join(priorities))

    if inferred:
        inf_parts = []
        for field in ["chipset_tier", "gaming_tier_in_segment", "endurance_tier_in_segment",
                      "main_camera_hw", "panel_class", "charging_speed_tier",
                      "os_update_years", "price_performance", "value_verdict"]:
            val = inferred.get(field)
            if val is not None: inf_parts.append(f"{field}={val}")
        if inferred.get("strengths"): inf_parts.append(f"strengths={inferred['strengths']}")
        if inferred.get("compromises"): inf_parts.append(f"compromises={inferred['compromises']}")
        if inf_parts: ctx_lines.append("Inferred signals: " + " | ".join(inf_parts))

    # Pre-assembled spec blob sections (catalog) — same facts shown on the spec
    # page, filtered to the user's priorities.
    ctx_lines.extend(_format_spec_blob(blob_sections or {}))

    if inference_entries:
        ctx_lines.append("Technical signals (inferred):")
        for entry in inference_entries[:6]:
            ctx_lines.append(f"  [{entry.get('sentiment', '')}] {entry.get('inference_text', '')}")

    if experience_entries:
        ctx_lines.append("Real-world experiences (from reviews):")
        for exp in experience_entries[:4]:
            line = f"  [{exp.get('sentiment', '')}] {exp.get('experience_text', '')}"
            quote = exp.get("evidence_quote", "")
            if quote:
                line += f' (evidence: "{_truncate_at_word(quote, 120)}")'
            ctx_lines.append(line)

    return "\n".join(ctx_lines)


async def compose_explanation(
    phone: dict,
    profile: BuyerProfile,
    inferred: dict | None,
    inference_entries: list[dict],
    experience_entries: list[dict],
    blob_sections: dict | None = None,
) -> str:
    from app.services.gemini_client import (
        call_gemini_text,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    user_content = _build_explanation_prompt(
        phone, profile, inferred, inference_entries, experience_entries, blob_sections,
    )

    try:
        text, _tin, _tout = await call_gemini_text(
            system_prompt=_EXPLANATION_SYSTEM_PROMPT,
            user_content=user_content,
            temperature=0.4,
            model=GEMINI_RECO_MODEL,
            fallback_model=GEMINI_RECO_FALLBACK_MODEL,
        )
        explanation = text.strip()
        if explanation:
            logger.debug("compose_explanation: model_id=%s | %d chars", phone.get("model_id"), len(explanation))
            return explanation

    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("compose_explanation: Gemini error for model_id=%s: %s", phone.get("model_id"), exc)
    except Exception as exc:
        logger.error("compose_explanation: unexpected error for model_id=%s: %s", phone.get("model_id"), exc)

    return _static_explanation(phone, inferred)


async def stream_explanation(
    phone: dict,
    profile: BuyerProfile,
    inferred: dict | None,
    inference_entries: list[dict],
    experience_entries: list[dict],
    blob_sections: dict | None = None,
):
    """
    Async-generate the per-phone personalised explanation token-by-token.
    Yields text deltas (str). On any streaming error, falls back to a single
    non-streamed generation and yields it as ONE final delta, so the caller
    always receives a complete explanation either way.
    """
    from app.services.gemini_client import (
        stream_gemini_text,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    user_content = _build_explanation_prompt(
        phone, profile, inferred, inference_entries, experience_entries, blob_sections,
    )

    produced_any = False
    try:
        async for delta in stream_gemini_text(
            system_prompt=_EXPLANATION_SYSTEM_PROMPT,
            user_content=user_content,
            temperature=0.4,
            model=GEMINI_RECO_MODEL,
            fallback_model=GEMINI_RECO_FALLBACK_MODEL,
        ):
            produced_any = True
            yield delta
        if produced_any:
            return
    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("stream_explanation: stream error for model_id=%s, falling back: %s", phone.get("model_id"), exc)
    except Exception as exc:
        logger.error("stream_explanation: unexpected error for model_id=%s: %s", phone.get("model_id"), exc)

    # Fallback: non-streamed generation (or static), yielded as one delta.
    if not produced_any:
        text = await compose_explanation(
            phone, profile, inferred, inference_entries, experience_entries, blob_sections,
        )
        yield text


def _static_explanation(phone: dict, inferred: dict | None) -> str:
    name = phone.get("model_name", "This phone")
    parts: list[str] = []

    if inferred:
        if inferred.get("chipset_tier"): parts.append(f"powered by a {inferred['chipset_tier']} chipset")
        if inferred.get("endurance_tier_in_segment"): parts.append(f"{inferred['endurance_tier_in_segment']} battery life in its segment")
        if inferred.get("main_camera_hw"): parts.append(f"featuring {inferred['main_camera_hw']} main camera")
        if inferred.get("value_verdict"): parts.append(inferred["value_verdict"])

    if parts:
        return f"{name} — {', '.join(parts[:3])}."

    brand = phone.get("brand_name", "")
    price = phone.get("launch_price")
    details: list[str] = []
    if brand: details.append(f"from {brand}")
    if isinstance(price, (int, float)): details.append(f"₹{price:,}")
    detail_str = f" ({', '.join(details)})" if details else ""
    return f"{name}{detail_str} is a strong contender in its segment."


async def explain_shortlist(
    shortlist: list[dict],
    profile: BuyerProfile,
    inferred_map: dict[int, dict],
    recommendation_id: str,
) -> list[dict]:
    category_ids = relevance_selectors.map_priorities_to_categories(profile)

    # If the hard filter had to relax aspirational constraints (e.g. 7 years of
    # updates at a midrange budget), surface that honestly in each explanation so
    # the user understands what their budget could and couldn't support. The
    # relaxation record is stamped on every shortlist item by the reranker.
    relaxation_note = _relaxation_note(shortlist, profile)

    # Grounding is fetched in BATCH for the whole shortlist (one query per source
    # for all model_ids, grouped in memory) instead of per-phone. The three batch
    # calls run concurrently off the event loop.
    shortlist_ids = [p["model_id"] for p in shortlist]
    inf_map, exp_map, blob_map = await asyncio.gather(
        asyncio.to_thread(relevance_selectors.fetch_inference_entries_batch, shortlist_ids, 6),
        asyncio.to_thread(relevance_selectors.fetch_experience_entries_batch, shortlist_ids, category_ids, 4),
        asyncio.to_thread(relevance_selectors.fetch_spec_blob_sections_batch, shortlist_ids, profile),
    )

    async def _explain_one(phone: dict) -> dict:
        model_id = phone["model_id"]
        inferred = inferred_map.get(model_id)
        inference_entries = inf_map.get(model_id, [])
        experience_entries = exp_map.get(model_id, [])
        blob_sections = blob_map.get(model_id, {})
        highlights = relevance_selectors.build_requirement_highlights(blob_sections, profile)

        explanation = await compose_explanation(
            phone=phone, profile=profile, inferred=inferred,
            inference_entries=inference_entries, experience_entries=experience_entries,
            blob_sections=blob_sections,
        )
        return {**phone, "explanation": explanation, "requirement_highlights": highlights}

    updated_phones = await asyncio.gather(*[_explain_one(p) for p in shortlist])
    updated_shortlist = list(updated_phones)

    # Attach the (shared) relaxation note to the result so the UI can show one
    # honest banner above the cards. Stored per-item for the persisted blob too.
    if relaxation_note:
        for item in updated_shortlist:
            item["relaxation_note"] = relaxation_note

    if recommendation_id:
        await asyncio.to_thread(
            recommendation_repository.update_shortlist_with_explanations,
            recommendation_id, updated_shortlist,
        )
        logger.info("explain_shortlist: %d explanations written to recommendation_id=%s", len(updated_shortlist), recommendation_id)

    return updated_shortlist


def _relaxation_note(shortlist: list[dict], profile: BuyerProfile) -> str | None:
    """
    Build one honest, user-facing sentence describing what the system had to relax
    to find matches, or None if nothing was relaxed. Deterministic (no LLM) — the
    facts come straight from the reranker's relaxation record.
    """
    relax = None
    for item in shortlist:
        if item.get("relaxations"):
            relax = item["relaxations"]
            break
    if not relax:
        return None

    band = (profile.budget_band or "this budget").replace("_", " ")
    parts: list[str] = []
    if "min_update_years" in relax:
        r = relax["min_update_years"]
        parts.append(
            f"you asked for {r['requested']}+ years of software updates, but phones in "
            f"the {band} range realistically offer around {r['granted']} — these are the "
            f"closest matches with the longest support available"
        )
    if "min_storage" in relax:
        r = relax["min_storage"]
        parts.append(
            f"{r['requested']} GB storage isn't common at {band} prices, so these include "
            f"options from {r['granted']} GB"
        )
    if "min_battery_capacity" in relax:
        r = relax["min_battery_capacity"]
        # Translate the granted mAh floor back to the size word the user picked.
        def _battery_word(mah: int | None) -> str:
            if mah is None:
                return "any battery size"
            if mah >= 6801:
                return "a high-capacity battery"
            if mah >= 4800:
                return "a moderate battery"
            return "a decent battery"
        granted_word = _battery_word(r.get("granted"))
        parts.append(
            f"a bigger battery was hard to find at {band} prices, so these include phones with "
            f"{granted_word}"
        )
    if "charger_required" in relax:
        parts.append(
            "few phones at this budget include a charger in the box, so I kept options that "
            "don't (each one is flagged below)"
        )
    if "brand" in relax:
        parts.append(
            "no phone in your chosen brands fit the rest of your needs at this budget, "
            "so I widened the brand list"
        )
    if not parts:
        return None
    note = "A quick heads-up: " + "; ".join(parts) + "."
    return note[0].upper() + note[1:]


# Public alias — the streaming endpoint computes the relaxation note up front
# (before explanations) so it can include it in the early `cards` frame.
relaxation_note_for = _relaxation_note
