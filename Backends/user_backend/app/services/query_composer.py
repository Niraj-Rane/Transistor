"""
Task U5.3 — Query Composer

compose_query: converts soft BuyerProfile fields into a natural-language
paragraph that is handed to the embedding model for semantic search.
"""

from __future__ import annotations

import logging

from app.core.config import GEMINI_RECO_MODEL, GEMINI_RECO_FALLBACK_MODEL
from app.core.models import BuyerProfile

logger = logging.getLogger(__name__)


# Embedding-channel label maps. These shape the KNN query text only — they never
# gate candidates (that's the hard filter) or rerank (that's the reranker).
_USE_LABELS: dict[str, str] = {
    "gaming": "gaming performance",
    "camera": "camera quality photography",
    "social": "social media everyday use",
    "work": "productivity work apps",
    "general": "all-round everyday use",
    "student": "student budget value",
}

_CAMERA_USAGE_LABELS: dict[str, str] = {
    "casual": "casual point-and-shoot photography",
    "heavy": "frequent enthusiast photography",
    "social_creator": "social-media content creation photos and video",
    "professional": "professional-grade photography and videography",
    # "none" intentionally omitted — adds no semantic signal.
}

_CAMERA_STYLE_LABELS: dict[str, str] = {
    "natural": "natural true-to-life colour science",
    "punchy": "vivid punchy saturated social-ready colours",
}

# Software-experience embedding label DERIVED from os_preference (the dedicated
# software_pref question was removed; os_preference is its strict superset). The
# 7-value skin taxonomy collapses to a clean vs feature-rich descriptor here.
_OS_PREF_EMBED_LABELS: dict[str, str] = {
    "stock_clean":        "clean stock bloat-free software experience",
    "clean_light":        "clean light software with minimal extra apps",
    "clean_feature_rich": "clean but feature-rich software",
    "rich_with_bloat":    "feature-packed software with extra built-in apps",
    "lean_with_bloat":    "feature-rich software",
    # "ios" handled by hard filter; "no_preference" omitted (no signal).
}

_DISPLAY_PREF_LABELS: dict[str, str] = {
    "large_media": "large immersive screen for media",
    "compact_onehand": "compact one-handed friendly size",
}

_AI_LABELS: dict[str, str] = {
    "important": "rich on-device AI features",
}


def _use_case_labels(profile: BuyerProfile) -> list[str]:
    """
    Return semantic labels for ALL of the user's use cases, in order.

    primary_use is the dominant use (typed column), but the LLM classifier also
    stores an ORDERED list at extra_preferences.use_cases (e.g.
    ["social", "gaming", "work"]). We fold every distinct use into the query so
    the embedding reflects multi-use buyers, not just their top use. Falls back
    to primary_use alone when use_cases is absent.
    """
    extra = profile.extra_preferences or {}
    uses: list[str] = []
    raw_uses = extra.get("use_cases")
    if isinstance(raw_uses, list) and raw_uses:
        uses = [u for u in raw_uses if isinstance(u, str)]
    elif profile.primary_use:
        uses = [profile.primary_use]
    # Ensure the dominant typed use is present and first, without duplicating.
    if profile.primary_use and profile.primary_use not in uses:
        uses = [profile.primary_use, *uses]
    seen: set[str] = set()
    labels: list[str] = []
    for u in uses:
        if u in seen:
            continue
        seen.add(u)
        labels.append(_USE_LABELS.get(u, u))
    return labels


def compose_query_static(profile: BuyerProfile) -> str:
    parts: list[str] = []
    extra = profile.extra_preferences or {}

    if profile.intent_summary:
        parts.append(profile.intent_summary)
    elif profile.open_query_text:
        parts.append(profile.open_query_text)

    # All use cases (multi-use aware), not just the dominant one.
    parts.extend(_use_case_labels(profile))

    if profile.performance_priority:
        # NOTE: performance_priority is a chipset/RAM POWER axis, not battery.
        # The legacy enum value "battery" means "modest performance need" — it
        # does NOT mean battery life (that lives in extra_preferences.battery_priority
        # and is a reranker signal, not an embedding one). Label it accordingly.
        label = {"performance": "fast processor sustained performance",
                 "battery": "modest everyday performance is enough",
                 "balanced": "balanced performance battery"}.get(profile.performance_priority, profile.performance_priority)
        parts.append(label)

    if profile.camera_importance == "critical":
        parts.append("excellent camera system versatile photography")
    elif profile.camera_importance == "important":
        parts.append("good camera quality")

    # Embedding-channel extra_preferences (soft, descriptive — not filters).
    if extra.get("camera_usage") in _CAMERA_USAGE_LABELS:
        parts.append(_CAMERA_USAGE_LABELS[extra["camera_usage"]])
    if extra.get("camera_style") in _CAMERA_STYLE_LABELS:
        parts.append(_CAMERA_STYLE_LABELS[extra["camera_style"]])
    if extra.get("os_preference") in _OS_PREF_EMBED_LABELS:
        parts.append(_OS_PREF_EMBED_LABELS[extra["os_preference"]])
    if extra.get("display_pref") in _DISPLAY_PREF_LABELS:
        parts.append(_DISPLAY_PREF_LABELS[extra["display_pref"]])
    if extra.get("ai_importance") in _AI_LABELS:
        parts.append(_AI_LABELS[extra["ai_importance"]])

    # Free-text closer — folded verbatim (already length-capped upstream).
    special = extra.get("special_requirements")
    if isinstance(special, str) and special.strip():
        parts.append(special.strip())

    if profile.budget_band:
        label = {"affordable": "budget-friendly value", "budget": "value for money",
                 "mid": "mid-range well-rounded", "flagship_killer": "premium features competitive price",
                 "flagship": "flagship top-of-the-line"}.get(profile.budget_band, profile.budget_band)
        parts.append(label)

    if profile.form_factor and profile.form_factor != "standard":
        parts.append(profile.form_factor)

    if profile.brand_include:
        parts.append(f"from {' or '.join(profile.brand_include)}")

    query = " | ".join(parts) if parts else "good smartphone"
    logger.debug("compose_query_static: %r", query)
    return query


async def compose_query(profile: BuyerProfile) -> tuple[str, int, int]:
    from app.services.gemini_client import (
        call_gemini_text,
        GeminiNonRetryableError,
        GeminiRateLimitError,
        GeminiTransientError,
    )

    _SYSTEM_PROMPT = """\
You are helping build a semantic search query for a phone recommendation engine.
Based on the user's preferences, write a concise natural-language paragraph (2-4 sentences)
describing what kind of phone they are looking for.

Rules:
- Write in third person ("A phone that...", "Ideal for...").
- Include: primary use case, performance needs, camera expectations, budget segment.
- Do NOT mention specific phone model names or prices.
- Do NOT include questions or comparisons.
- Output ONLY the paragraph. Nothing else."""

    prefs: list[str] = []
    extra = profile.extra_preferences or {}
    if profile.intent_summary: prefs.append(f"Summary: {profile.intent_summary}")
    # Multi-use aware: list every use case, dominant first.
    use_labels = _use_case_labels(profile)
    if use_labels: prefs.append(f"Use cases: {', '.join(use_labels)}")
    # performance_priority is a POWER axis; "battery" here = modest perf need,
    # NOT battery life. Phrase it so the LLM doesn't write "long battery life".
    if profile.performance_priority:
        perf_label = {"performance": "high performance needed",
                      "battery": "modest everyday performance is enough",
                      "balanced": "balanced performance"}.get(profile.performance_priority, profile.performance_priority)
        prefs.append(f"Performance need: {perf_label}")
    if profile.camera_importance: prefs.append(f"Camera importance: {profile.camera_importance}")
    if extra.get("camera_usage") in _CAMERA_USAGE_LABELS:
        prefs.append(f"Camera usage: {_CAMERA_USAGE_LABELS[extra['camera_usage']]}")
    if extra.get("camera_style") in _CAMERA_STYLE_LABELS:
        prefs.append(f"Photo style: {_CAMERA_STYLE_LABELS[extra['camera_style']]}")
    if extra.get("os_preference") in _OS_PREF_EMBED_LABELS:
        prefs.append(f"Software: {_OS_PREF_EMBED_LABELS[extra['os_preference']]}")
    if extra.get("display_pref") in _DISPLAY_PREF_LABELS:
        prefs.append(f"Display: {_DISPLAY_PREF_LABELS[extra['display_pref']]}")
    if extra.get("ai_importance") in _AI_LABELS:
        prefs.append(f"AI features: {_AI_LABELS[extra['ai_importance']]}")
    if profile.budget_band: prefs.append(f"Budget: {profile.budget_band}")
    if profile.form_factor: prefs.append(f"Form factor: {profile.form_factor}")
    if profile.brand_include: prefs.append(f"Brands: {', '.join(profile.brand_include)}")
    special = extra.get("special_requirements")
    if isinstance(special, str) and special.strip():
        prefs.append(f"Special requirements: {special.strip()}")

    user_content = "\n".join(prefs) if prefs else "General smartphone, no specific preferences."

    try:
        text, tokens_in, tokens_out = await call_gemini_text(
            system_prompt=_SYSTEM_PROMPT,
            user_content=user_content,
            temperature=0.2,
            model=GEMINI_RECO_MODEL,
            fallback_model=GEMINI_RECO_FALLBACK_MODEL,
        )
        query = text.strip()
        if query:
            logger.info("compose_query: LLM query generated (%d chars)", len(query))
            return query, tokens_in, tokens_out
    except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError) as exc:
        logger.warning("compose_query: Gemini error, using static fallback: %s", exc)
    except Exception as exc:
        logger.error("compose_query: unexpected error, using static fallback: %s", exc)

    return compose_query_static(profile), 0, 0
