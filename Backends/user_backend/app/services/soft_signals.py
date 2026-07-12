"""
Phase 3 — Soft-Signal Nudge

The new Phase-2b preferences that are neither hard filters nor embedding text
(battery_priority, durability_priority, camera_importance, isp, and the Android
skin os_preference) enter ranking as a single BOUNDED nudge applied on top of
the 4-way blended score (semantic/budget/recency/support):

    final = blended * (1 + clamp(nudge, -CAP, +CAP))

`compute_soft_nudge` returns a value in [-1, 1] (the reranker clamps it to
±RERANK_SOFT_NUDGE_CAP). It is the MEAN of the individual signal alignments that
are BOTH (a) requested by the user and (b) answerable from the phone's inferred
specs. Each individual alignment is centred at 0:

    alignment = (tier_score - 0.5) * 2        →  [-1, +1]

so an "excellent" tier (1.0) pulls +1.0, a "neutral"/missing tier (0.5) pulls 0,
and a "poor" tier pulls negative. Crucially:

  - If the user expressed NO preference on a signal → that signal is skipped
    (contributes nothing), so we never reward/penalise on an unrequested axis.
  - If the phone's inferred data is missing for a requested signal → that signal
    is skipped (no data = no nudge), never a penalty for missing data.
  - If NO signals are active at all → nudge is exactly 0.0 (score unchanged).

The intensity of a preference scales its contribution (e.g. battery "critical"
weighs the battery alignment fully; "nice_to_have" at half strength).

Reads pipeline.inferred_specs rows (the `inferred` dict the reranker already
fetches). Tolerant of unknown tier strings (→ neutral 0.5) and missing columns.
"""

from __future__ import annotations

import logging

from app.core.constants import (
    FIVE_G_TIER_SCORE,
    ENDURANCE_TIER_SCORE,
    CHARGING_TIER_SCORE,
    CAMERA_HW_TIER_SCORE,
    ZOOM_TIER_SCORE,
    BUILD_TIER_SCORE,
    DISPLAY_DURABILITY_SCORE,
    IP_TIER_SCORE,
    SOFTWARE_CLEANLINESS_POSITION,
    OS_PREFERENCE_TARGET_POSITION,
)

logger = logging.getLogger(__name__)

# Carrier → the inferred_specs column carrying that carrier's 5G tier.
_ISP_TO_COLUMN: dict[str, str] = {
    "jio":    "jio_5g_tier",
    "airtel": "airtel_5g_tier",
    "vi":     "vi_5g_tier",
    "bsnl":   "bsnl_5g_tier",
}

# How strongly each preference INTENSITY weights its signal (multiplier on the
# centred alignment). "no preference" values are absent → signal skipped.
_CHARGING_INTENSITY: dict[str, float] = {
    "very_fast":       1.00,
    "moderately_fast": 0.50,
    # "slow_ok" → user is fine with slow charging → skip (no nudge).
    # (battery CAPACITY is a hard filter now, not a nudge; charging SPEED is the
    #  only battery-family reranker signal.)
}
_DURABILITY_INTENSITY: dict[str, float] = {
    "rugged":   1.00,
    "balanced": 0.40,
    # "not_priority" → skip.
}
_CAMERA_INTENSITY: dict[str, float] = {
    "critical":  1.00,
    "important": 0.55,
    # "not_priority" → skip.
}


def _centre(score: float) -> float:
    """Map a [0,1] tier score to a [-1,+1] alignment centred at neutral 0.5."""
    return (score - 0.5) * 2.0


def _tier(inferred: dict, column: str, score_map: dict[str, float]) -> float | None:
    """
    Look up a tier string in inferred[column] and map to its [0,1] score.
    Returns None when the column is missing/empty (→ signal skipped) and a
    neutral 0.5 when the tier string is present but unrecognised.
    """
    raw = inferred.get(column)
    if raw in (None, ""):
        return None
    return score_map.get(str(raw), 0.5)


def _charging_alignment(profile_extra: dict, inferred: dict) -> float | None:
    """Charging-SPEED preference (charging_pref) vs the phone's charging_speed_tier.
    Battery capacity is a hard filter, so the only battery-family reranker signal
    is charging speed."""
    pref = profile_extra.get("charging_pref")
    intensity = _CHARGING_INTENSITY.get(pref)
    if intensity is None:
        return None
    chg = _tier(inferred, "charging_speed_tier", CHARGING_TIER_SCORE)
    if chg is None:
        return None
    return _centre(chg) * intensity


def _durability_alignment(profile_extra: dict, inferred: dict) -> float | None:
    pref = profile_extra.get("durability_priority")
    intensity = _DURABILITY_INTENSITY.get(pref)
    if intensity is None:
        return None
    build = _tier(inferred, "build_material_tier", BUILD_TIER_SCORE)
    disp  = _tier(inferred, "display_durability", DISPLAY_DURABILITY_SCORE)
    ip_obj = inferred.get("ip_resistance")
    ip = None
    if isinstance(ip_obj, dict):
        ip_raw = ip_obj.get("ip_tier")
        if ip_raw not in (None, ""):
            ip = IP_TIER_SCORE.get(str(ip_raw), 0.5)
    parts = [p for p in (build, disp, ip) if p is not None]
    if not parts:
        return None
    combined = sum(parts) / len(parts)
    return _centre(combined) * intensity


def _camera_alignment(camera_importance: str | None, inferred: dict) -> float | None:
    intensity = _CAMERA_INTENSITY.get(camera_importance or "")
    if intensity is None:
        return None
    hw   = _tier(inferred, "main_camera_hw", CAMERA_HW_TIER_SCORE)
    zoom = _tier(inferred, "zoom_capability", ZOOM_TIER_SCORE)
    parts = [p for p in (hw, zoom) if p is not None]
    if not parts:
        return None
    # Hardware dominates; zoom is a smaller versatility bonus.
    if hw is not None and zoom is not None:
        combined = 0.75 * hw + 0.25 * zoom
    else:
        combined = parts[0]
    return _centre(combined) * intensity


def _isp_alignment(profile_extra: dict, inferred: dict) -> float | None:
    isp = profile_extra.get("isp")
    column = _ISP_TO_COLUMN.get(isp or "")
    if column is None:  # "no_preference" / None / unknown carrier → skip
        return None
    score = _tier(inferred, column, FIVE_G_TIER_SCORE)
    if score is None:
        return None
    return _centre(score)


def _skin_alignment(profile_extra: dict, inferred: dict) -> float | None:
    """
    Android skin match: distance between the user's desired cleanliness position
    and the phone's inferred software_cleanliness position. iOS is handled by the
    hard filter; no_preference / ios here → skip.
    """
    pref = profile_extra.get("os_preference")
    target = OS_PREFERENCE_TARGET_POSITION.get(pref or "")
    if target is None:  # ios, no_preference, or unset → skip
        return None
    raw = inferred.get("software_cleanliness")
    if raw in (None, ""):
        return None
    phone_pos = SOFTWARE_CLEANLINESS_POSITION.get(str(raw), 0.5)
    # Distance 0 → perfect (+1), distance 1 → opposite (-1).
    distance = abs(target - phone_pos)
    return 1.0 - 2.0 * distance


def compute_soft_nudge(
    profile_extra: dict | None,
    camera_importance: str | None,
    inferred: dict | None,
) -> float:
    """
    Mean of all ACTIVE, ANSWERABLE soft-signal alignments, each in [-1, +1].
    Returns 0.0 when nothing is active (score left unchanged by the reranker).

    Args:
        profile_extra:     BuyerProfile.extra_preferences (battery_priority,
                           durability_priority, isp, os_preference live here).
        camera_importance: the typed BuyerProfile.camera_importance column.
        inferred:          the phone's pipeline.inferred_specs row (or None).
    """
    extra = profile_extra or {}
    inf = inferred or {}

    alignments = [
        _charging_alignment(extra, inf),
        _durability_alignment(extra, inf),
        _camera_alignment(camera_importance, inf),
        _isp_alignment(extra, inf),
        _skin_alignment(extra, inf),
    ]
    active = [a for a in alignments if a is not None]
    if not active:
        return 0.0
    return sum(active) / len(active)
