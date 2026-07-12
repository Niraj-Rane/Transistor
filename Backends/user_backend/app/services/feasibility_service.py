"""
Feasibility Service — honest in-conversation over-ask warnings.

When a user makes a choice that their stated budget realistically cannot deliver
(e.g. 7+ years of updates at a ₹10k budget, 1 TB storage on a budget phone, a
foldable below flagship-killer prices), the funnel should warn them RIGHT THEN —
inline, at the conflicting turn — so they aren't disappointed when the results
come back. This is purely informational: it NEVER changes the profile, never
blocks the choice, and is independent of the relaxation engine (which fixes the
*result*; this fixes the *expectation*).

Design invariants:
  - DETERMINISTIC detection. Whether a conflict exists, and what the realistic
    ceiling is, is decided by plain Python against the band-realistic ladders in
    constants.py — never by the LLM. The LLM only PHRASES the warning, grounded
    in the finding produced here. This mirrors the funnel's core rule: the LLM
    never decides feasibility or which slot to fill.
  - Only HARD-capability axes are checked (update years, storage, battery, rich
    AI features, exotic form factors). Reasonable-at-any-budget axes — camera,
    performance, ISP, usage — are NEVER flagged: wanting a great camera on a
    budget is a normal, satisfiable wish, not an over-ask.
  - Budget-unknown → no warning (we can't judge feasibility without a band).

A "finding" is a small dict the acknowledgement layer turns into one warm,
honest sentence:
    {
      "axis": "min_update_years",
      "requested_label": "5+ years of updates",
      "realistic_label": "around 2 years",
      "band_label": "budget (₹7–15k)",
    }
"""

from __future__ import annotations

import logging

from app.core.constants import (
    AI_FEATURES_MIN_BAND,
    BAND_ORDER,
    BAND_REALISTIC_BATTERY_MAH,
    BAND_REALISTIC_OS_UPDATE_YEARS,
    BAND_REALISTIC_STORAGE_GB,
    FOLDABLE_MIN_BAND,
)
from app.core.models import BuyerProfile

logger = logging.getLogger(__name__)


# Human-readable band labels for the warning text.
_BAND_LABELS: dict[str, str] = {
    "ultra_budget":     "ultra-budget (under ₹7k)",
    "budget":           "budget (₹7–15k)",
    "midrange":         "midrange (₹15–25k)",
    "premium_midrange": "premium-midrange (₹25–45k)",
    "flagship_killer":  "flagship-killer (₹45–80k)",
    "flagship":         "flagship (₹80k–1.2L)",
    "ultra_flagship":   "ultra-flagship (above ₹1.2L)",
}


def _band_index(band: str | None) -> int | None:
    if band is None:
        return None
    try:
        return BAND_ORDER.index(band)
    except ValueError:
        return None


def _band_at_least(band: str | None, floor_band: str) -> bool:
    """True if `band` is at or above `floor_band` in the price ranking."""
    bi = _band_index(band)
    fi = _band_index(floor_band)
    if bi is None or fi is None:
        return True  # unknown band → don't flag (fail open, no false warning)
    return bi >= fi


def _battery_word(mah: int | None) -> str:
    if mah is None:
        return "any battery size"
    if mah >= 6801:
        return "a very large battery (6800 mAh+)"
    if mah >= 4800:
        return "a moderate battery (around 4800 mAh)"
    return "a smaller battery"


def check_answer_feasibility(profile: BuyerProfile, question_id: str) -> list[dict]:
    """
    Inspect the profile AFTER an answer to `question_id` has been applied, and
    return any feasibility findings the user should be warned about (given their
    budget band). Returns [] when budget is unknown, the question isn't a
    hard-capability axis, or the choice is realistic for the band.

    Only the axis just answered is checked here (inline warnings fire on the
    conflicting turn). `recheck_all_on_budget` handles the case where budget is
    set AFTER an over-ask was already recorded.
    """
    band = profile.budget_band
    if band is None:
        return []  # can't judge feasibility without a budget band
    return _findings_for(profile, band, only_question=question_id)


def recheck_all_on_budget(profile: BuyerProfile) -> list[dict]:
    """
    Called when the BUDGET question was just answered: re-evaluate every already
    answered hard-capability axis against the new band, so an over-ask made
    before the budget was stated still gets a warning. Returns all findings.
    """
    band = profile.budget_band
    if band is None:
        return []
    return _findings_for(profile, band, only_question=None)


def _findings_for(profile: BuyerProfile, band: str, only_question: str | None) -> list[dict]:
    extra = profile.extra_preferences or {}
    band_label = _BAND_LABELS.get(band, band.replace("_", " "))
    findings: list[dict] = []

    def _wants(qid: str) -> bool:
        return only_question is None or only_question == qid

    # ── Update years (longevity) ──────────────────────────────────────────────
    if _wants("longevity"):
        req = extra.get("min_update_years")
        realistic = BAND_REALISTIC_OS_UPDATE_YEARS.get(band)
        if isinstance(req, int) and isinstance(realistic, int) and req > realistic:
            findings.append({
                "axis": "min_update_years",
                "requested_label": f"{req}+ years of software updates",
                "realistic_label": f"around {realistic} year{'s' if realistic != 1 else ''}",
                "band_label": band_label,
            })

    # ── Storage ───────────────────────────────────────────────────────────────
    if _wants("storage_ram"):
        req = extra.get("min_storage")
        realistic = BAND_REALISTIC_STORAGE_GB.get(band)
        if isinstance(req, int) and isinstance(realistic, int) and req > realistic:
            findings.append({
                "axis": "min_storage",
                "requested_label": f"{req} GB storage",
                "realistic_label": f"up to about {realistic} GB",
                "band_label": band_label,
            })

    # ── Battery capacity ──────────────────────────────────────────────────────
    if _wants("battery"):
        req = extra.get("min_battery_capacity")
        realistic = BAND_REALISTIC_BATTERY_MAH.get(band)
        if isinstance(req, int) and isinstance(realistic, int) and req > realistic:
            findings.append({
                "axis": "min_battery_capacity",
                "requested_label": _battery_word(req),
                "realistic_label": _battery_word(realistic),
                "band_label": band_label,
            })

    # ── Rich AI features ──────────────────────────────────────────────────────
    if _wants("ai_features"):
        if extra.get("ai_importance") == "important" and not _band_at_least(band, AI_FEATURES_MIN_BAND):
            findings.append({
                "axis": "ai_importance",
                "requested_label": "a phone rich in AI features",
                "realistic_label": f"more common from {_BAND_LABELS.get(AI_FEATURES_MIN_BAND, AI_FEATURES_MIN_BAND)} upward",
                "band_label": band_label,
            })

    # ── Exotic form factor (fold / flip) ──────────────────────────────────────
    # form_factor is set from the open query (not a funnel card), so this is
    # mainly exercised by recheck_all_on_budget, but kept axis-agnostic so an
    # inline call with only_question set never wrongly suppresses it.
    if only_question in (None, "form_factor", "budget"):
        ff = profile.form_factor
        if ff in ("fold", "flip") and not _band_at_least(band, FOLDABLE_MIN_BAND):
            kind = "a foldable" if ff == "fold" else "a flip"
            findings.append({
                "axis": "form_factor",
                "requested_label": f"{kind} phone",
                "realistic_label": f"available from {_BAND_LABELS.get(FOLDABLE_MIN_BAND, FOLDABLE_MIN_BAND)} upward",
                "band_label": band_label,
            })

    if findings:
        logger.info(
            "feasibility: band=%s only_q=%s → %d warning(s): %s",
            band, only_question, len(findings), [f["axis"] for f in findings],
        )
    return findings


def summarize_findings(findings: list[dict]) -> str:
    """
    Build a compact, factual one-liner from findings, used to GROUND the LLM's
    warning sentence (passed to the acknowledgement layer). Deterministic — no
    LLM. Example:
      "At a budget (₹7–15k) budget, 5+ years of software updates is optimistic —
       realistically around 2 years; 1024 GB storage is optimistic — realistically
       up to about 256 GB."
    """
    if not findings:
        return ""
    band_label = findings[0]["band_label"]
    clauses = [
        f"{f['requested_label']} is optimistic — realistically {f['realistic_label']}"
        for f in findings
    ]
    return f"At a {band_label} budget, " + "; ".join(clauses) + "."
