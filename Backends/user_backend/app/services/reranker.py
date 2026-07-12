"""
Task U5.6 + Phase 3 — Reranker

Blends semantic similarity (from KNN) with structured signals, then applies a
bounded soft-signal nudge.

  base   = w_sem*similarity + w_bud*budget_fit + w_rec*recency + w_sup*support
  final  = base * (1 + clamp(soft_nudge, -CAP, +CAP))

Weights come from RERANK_WEIGHTS (set C: 0.65/0.15/0.15/0.05). The soft nudge
(battery, durability, camera, ISP-5G, Android skin) is computed in
soft_signals.compute_soft_nudge and is exactly 0 when the user expressed no such
preference or the phone's inferred data is missing — so it never distorts the
headline blend in the absence of signal.

Non-embedded phones use 0.5 (neutral) in the semantic slot — NOT cold_score,
which would double-count recency and budget_fit (M6 fix).

budget_is_precise (from profile.extra_preferences) switches budget_fit_score
between band mode and precise-point mode.
"""

from __future__ import annotations

import logging

from app.core.config import RERANK_WEIGHTS, RERANK_SOFT_NUDGE_CAP
from app.core.models import BuyerProfile
from app.services import soft_signals
from app.services.cold_start_ranker import budget_fit_score, recency_with_modifiers

logger = logging.getLogger(__name__)

_MAX_SUPPORT_YEARS = 7


def _clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def _support_runway_score(inferred: dict | None) -> float:
    if not inferred:
        return 0.5
    os_years = inferred.get("os_update_years") or 0
    sec_years = inferred.get("security_update_years") or 0
    total = (os_years + sec_years) / 2.0
    return min(total / _MAX_SUPPORT_YEARS, 1.0)


def rerank(
    ranked_embedded: list[tuple[int, float]],
    cold_ranked: list[tuple[int, float]],
    profile: BuyerProfile,
    phone_cards: dict[int, dict],
    inferred: dict[int, dict],
    top_n: int = 4,
    *,
    variant_blocks: dict[int, dict] | None = None,
    relaxations: dict | None = None,
) -> list[dict]:
    w = RERANK_WEIGHTS
    budget_max = profile.budget_max
    precise = bool((profile.extra_preferences or {}).get("budget_is_precise", False))
    profile_extra = profile.extra_preferences or {}
    cam_imp = profile.camera_importance
    vblocks = variant_blocks or {}
    relax = relaxations or None
    # Charger disclosure: only when the user cares (must / good_to_have).
    charger_pref = (profile.extra_preferences or {}).get("charger_required")
    disclose_charger = charger_pref in ("must", "good_to_have")
    scored: list[dict] = []

    def _score_one(model_id: int, semantic_slot: float, similarity_display: float, is_cold: bool) -> dict:
        card = phone_cards.get(model_id, {})
        inf  = inferred.get(model_id)
        vblock = vblocks.get(model_id) or {}
        # Budget-fit ranks on the CHEAPEST QUALIFYING VARIANT's price (display_price),
        # falling back to the card's base price when no variant block is supplied.
        price = vblock.get("display_price")
        if price is None:
            price = card.get("launch_price")
        bfit = budget_fit_score(price, budget_max, precise=precise)
        # Full v2 recency: two-peak base × support multiplier × sale-season boost.
        support_years = (inf or {}).get("os_update_years")
        rec = recency_with_modifiers(card.get("launch_date"), support_years)
        support = _support_runway_score(inf)
        base = (
            w["semantic"] * semantic_slot
            + w["budget"] * bfit
            + w["recency"] * rec
            + w["support"] * support
        )
        nudge_raw = soft_signals.compute_soft_nudge(profile_extra, cam_imp, inf)
        nudge = _clamp(nudge_raw, -RERANK_SOFT_NUDGE_CAP, RERANK_SOFT_NUDGE_CAP)
        final = base * (1.0 + nudge)
        # Charger disclosure note: only when the user wanted a charger and this
        # phone ships without one. charger_in_box is False (no charger), True
        # (included), or None (unknown — don't claim either way).
        charger_note = None
        if disclose_charger and card.get("charger_in_box") is False:
            charger_note = "No charger included in the box."
        return {
            "model_id": model_id,
            "model_name": card.get("model_name"),
            "brand_name": card.get("brand_name"),
            "launch_price": price,                    # the price actually ranked on
            "base_price": card.get("launch_price"),   # cheapest-overall (base) for reference
            "image_url": card.get("image_url"),
            "variants": vblock.get("variants", []),   # all qualifying variants
            "variant_note": vblock.get("variant_note"),
            "primary_variant": vblock.get("primary_variant"),
            "charger_in_box": card.get("charger_in_box"),
            "charger_note": charger_note,
            "similarity": round(similarity_display, 4),
            "budget_fit": round(bfit, 4),
            "recency": round(rec, 4),
            "support_runway": round(support, 4),
            "soft_nudge": round(nudge, 4),
            "base_score": round(base, 4),
            "blended_score": round(final, 4),
            "is_cold_start": is_cold,
            "relaxations": relax,                     # same record on every item (or None)
        }

    # Embedded phones — real similarity in the semantic slot.
    for model_id, similarity in ranked_embedded:
        scored.append(_score_one(model_id, similarity, similarity, is_cold=False))

    # Non-embedded phones (M6 fix: 0.5 in the semantic slot, not cold_score).
    for model_id, cold_score in cold_ranked:
        scored.append(_score_one(model_id, 0.5, cold_score, is_cold=True))

    # Tie-break: when two phones score within a hair of each other, prefer the
    # one whose primary is a HIGHER variant (per the UX call). The sort is stable,
    # so we apply the higher-variant nudge as a secondary key only on near-ties.
    def _sort_key(x: dict):
        primary = x.get("primary_variant") or {}
        higher_bias = 0 if primary.get("is_base", True) else 1
        return (round(x["blended_score"], 3), higher_bias)
    scored.sort(key=_sort_key, reverse=True)
    shortlist = scored[:top_n]
    logger.info(
        "rerank: %d embedded + %d cold → top %d | precise_budget=%s | relaxed=%s | scores=%s",
        len(ranked_embedded), len(cold_ranked), len(shortlist), precise,
        bool(relax),
        [f"{r['model_id']}:{r['blended_score']}(n={r['soft_nudge']})" for r in shortlist],
    )
    return shortlist
