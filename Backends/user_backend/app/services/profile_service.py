"""
Task U1.4 — Profile Service

compute_signal_score: pure function, no DB, no LLM.
Profile merge helpers used by the conversation engine.

The score is recomputed deterministically after every funnel turn from the
current profile state — it is NEVER taken from LLM output.
"""

from __future__ import annotations

import asyncio
import logging

from app.core.constants import SIGNAL_WEIGHTS, SIGNAL_EXTRA_PREF_KEYS
from app.core.models import BuyerProfile
from app.repositories import profile_repository

logger = logging.getLogger(__name__)


def compute_signal_score(profile: BuyerProfile) -> int:
    """
    Deterministic signal score from the current profile state.
    Returns an int in [0, 100].

    Invariant: this function is the ONLY place that produces signal_score.
    Never store a score that came from the LLM.
    """
    score = 0
    # NOTE: open_query_text intentionally does NOT contribute to the score
    # (Phase 1 retune). Its value is realized through the slots it pre-fills.
    if profile.budget_band:
        score += SIGNAL_WEIGHTS["budget_band"]
    if profile.primary_use:
        score += SIGNAL_WEIGHTS["primary_use"]
    if profile.performance_priority:
        score += SIGNAL_WEIGHTS["performance_priority"]
    if profile.camera_importance:
        score += SIGNAL_WEIGHTS["camera_importance"]
    if profile.brand_include or profile.brand_exclude:
        score += SIGNAL_WEIGHTS["brand_include_or_exclude"]
    # Phase 2b: credit each filled extra_preferences key that carries weight.
    extra = profile.extra_preferences or {}
    for key in SIGNAL_EXTRA_PREF_KEYS:
        if extra.get(key) is not None:
            score += SIGNAL_WEIGHTS.get(key, 0)
    return min(score, 100)


def apply_profile_patch(profile: BuyerProfile, patch: dict) -> tuple[BuyerProfile, dict]:
    """
    Merge a validated patch dict into the current profile.
    Returns (new_profile, profile_delta) where profile_delta contains only
    the fields that actually changed value.
    """
    old_data = profile.model_dump()
    new_data = old_data.copy()

    # extra_preferences must be DEEP-merged, not replaced. A patch carries only
    # the newly-answered keys (e.g. {"extra_preferences": {"min_ram": 8}}); a
    # plain dict.update() would clobber all previously-stored preferences. Merge
    # the incoming sub-dict into the existing one before the top-level update.
    incoming_extra = patch.get("extra_preferences")
    if isinstance(incoming_extra, dict):
        merged_extra = {**(old_data.get("extra_preferences") or {}), **incoming_extra}
        patch = {**patch, "extra_preferences": merged_extra}

    new_data.update(patch)

    new_profile = BuyerProfile(**new_data)
    new_score = compute_signal_score(new_profile)
    new_profile = new_profile.model_copy(update={"signal_score": new_score})

    delta = {k: new_data[k] for k in patch if old_data.get(k) != new_data.get(k)}
    if old_data.get("signal_score") != new_score:
        delta["signal_score"] = new_score

    return new_profile, delta


async def persist_profile_update(conversation_id: str, profile: BuyerProfile) -> dict:
    patch = profile.to_db_patch()
    return await asyncio.to_thread(profile_repository.update_profile, conversation_id, patch)


async def load_profile(conversation_id: str) -> BuyerProfile | None:
    row = await asyncio.to_thread(profile_repository.get_profile, conversation_id)
    if not row:
        return None
    row["conversation_id"] = conversation_id
    return BuyerProfile.from_db_row(row)
