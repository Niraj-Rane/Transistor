"""
Task U4.3 — Cold-Start Ranker (non-embedded phones)

cold_start_rank: ranks phones that have no embedding using deterministic signals.

Used when:
  a) A phone was committed but skipped by the embedding pipeline (no signal).
  b) The embedding pipeline hasn't run yet for a recently committed phone.
  c) The entire candidate set is non-embedded (full cold-start mode).

Ranking formula (deterministic, no LLM):
  score = recency_score * 0.6 + budget_fit_score * 0.4

  recency_score:    1.0 for phones launched in the last 12 months, decays
                    linearly to 0.0 over 36 months (3 years).
  budget_fit_score: see budget_fit() — 1.0 at midpoint, 0 outside the band.

The result list is padded to `limit` and handed to the reranker (Phase U5)
alongside the semantic results as a unified candidate pool.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timezone

logger = logging.getLogger(__name__)

# Two-peak India recency model (v2 design §9.3). Ages are in days; the 30-day
# month convention matches the doc's reference implementation. No score reaches
# 1.0 by design — leaves headroom for the other scoring dimensions.
_MONTH = 30

# Hard age cutoff (v2 §9.2): phones older than this are excluded upstream. Kept
# here as a constant so callers can reference one source of truth.
MAX_AGE_MONTHS = 48

# India sale windows (v2 §9.5): (start_month, start_day, end_month, end_day).
# The Dec–Jan entry wraps the year boundary and is handled specially.
_INDIA_SALE_WINDOWS: list[tuple[int, int, int, int]] = [
    (10, 1, 10, 31),   # Diwali / Big Billion Days (October)
    (12, 20, 1, 10),   # Christmas / New Year (Dec 20 – Jan 10, year-wrap)
    (1, 20, 1, 31),    # Republic Day (late January)
    (8, 10, 8, 20),    # Independence Day (mid-August)
]


def _age_days(launch_date: str | None) -> int | None:
    """Parse a YYYY-MM-DD launch_date to age in days. None if unparseable."""
    if not launch_date:
        return None
    try:
        dt = datetime.strptime(str(launch_date)[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        return None
    return (datetime.now(timezone.utc) - dt).days


def _two_peak_recency(age_days: int) -> float:
    """
    v2 §9.3 two-peak India buying model. Higher = more desirable timing.
      >36mo 0.35 | >24mo 0.50 | >15mo 0.70 | >9mo 0.90 (PEAK 2) |
      >3mo 0.75 (silent valley) | >42d 0.85 (PEAK 1) | else 0.65 (too new)
    """
    if age_days > 36 * _MONTH:
        return 0.35
    if age_days > 24 * _MONTH:
        return 0.50
    if age_days > 15 * _MONTH:
        return 0.70
    if age_days > 9 * _MONTH:
        return 0.90   # PEAK 2 — India mass-market price-drop window
    if age_days > 3 * _MONTH:
        return 0.75   # silent valley
    if age_days > 42:
        return 0.85   # PEAK 1 — early-adopter window
    return 0.65       # < 6 weeks — launch price, few mature reviews


def _is_sale_season(today: date | None = None) -> bool:
    """True if today's date falls in any India sale window (v2 §9.5)."""
    d = today or date.today()
    m, day = d.month, d.day
    for sm, sd, em, ed in _INDIA_SALE_WINDOWS:
        if sm <= em:
            # Same-year window.
            if (m > sm or (m == sm and day >= sd)) and (m < em or (m == em and day <= ed)):
                return True
        else:
            # Year-wrapping window (e.g. Dec 20 – Jan 10).
            if (m > sm or (m == sm and day >= sd)) or (m < em or (m == em and day <= ed)):
                return True
    return False


def support_modifier(
    launch_date: str | None,
    software_support_years: int | None,
    today: date | None = None,
) -> float:
    """
    v2 §9.4 software-support multiplier on the recency score.
    Returns a multiplier in {0.50, 0.75, 1.0, 1.15} based on how many years of
    software support remain. Unknown support or unparseable date → 1.0 (neutral).

      < 1 yr remaining  → 0.50 (near EOL)
      < 2 yr            → 0.75
      < 3 yr            → 1.00
      >= 3 yr           → 1.15
    """
    if software_support_years is None:
        return 1.0
    age = _age_days(launch_date)
    if age is None:
        return 1.0
    d = today or date.today()
    # years_remaining = (launch + support_years) - today, in years.
    support_end_days_from_launch = software_support_years * 365
    years_remaining = (support_end_days_from_launch - age) / 365.0
    if years_remaining < 1:
        return 0.50
    if years_remaining < 2:
        return 0.75
    if years_remaining < 3:
        return 1.0
    return 1.15


def _recency_score(launch_date: str | None) -> float:
    """
    Base two-peak recency score in [0, 1] from a launch_date string.
    Returns 0.5 (neutral) when launch_date is missing/unparseable.

    This is the BASE score only — the support multiplier (support_modifier) and
    sale-season boost (recency_with_modifiers) are applied on top by the caller
    that has access to support-years data.
    """
    age = _age_days(launch_date)
    if age is None:
        return 0.5
    return _two_peak_recency(age)


def recency_with_modifiers(
    launch_date: str | None,
    software_support_years: int | None = None,
    today: date | None = None,
) -> float:
    """
    Full v2 recency score: two-peak base × support multiplier, then ×1.15 in a
    sale window, capped at 1.0. Used by the reranker so support longevity and
    Indian sale seasons influence ranking exactly as the v2 design specifies.

    Missing launch_date → neutral 0.5 (no modifiers applied to the neutral base).
    """
    age = _age_days(launch_date)
    if age is None:
        return 0.5
    score = _two_peak_recency(age)
    score *= support_modifier(launch_date, software_support_years, today)
    if _is_sale_season(today):
        score *= 1.15
    return min(score, 1.0)


def budget_fit_score(
    price: int | None,
    budget_max: int | None,
    *,
    precise: bool = False,
) -> float:
    """
    Score how well a phone's price fits the user's budget. Shared by the
    cold-start ranker and the reranker.

    Two modes (decided by `precise`, which the caller reads from
    extra_preferences.budget_is_precise):

    BAND mode (precise=False) — budget_max is a band's upper bound, a range the
    user already accepts:
      price is None              → 0.5  (unknown price, neutral)
      budget_max is None         → 1.0  (open-ended top band, no ceiling)
      price <= budget_max        → 1.0  (anywhere in-band is fully fine — NO
                                          bottom penalty; a cheaper in-band phone
                                          is not "worse fit")
      budget_max < price <= 1.15× → linear decay 1.0 → 0.0 in the headroom zone
      price > 1.15 × budget_max  → 0.0  (beyond headroom)

    PRECISE mode (precise=True) — budget_max is the user's typed point figure;
    they want value near it, not necessarily right at the ceiling:
      price is None              → 0.5
      budget_max is None         → 1.0  (shouldn't happen in precise mode, but safe)
      ideal = budget_max × 0.85; score peaks (1.0) at ideal and decays LINEARLY
      in BOTH directions:
        • above ideal : reaches 0.0 at the hard ceiling (budget_max × 1.15)
        • below ideal : reaches 0.0 at ideal × (0.85/0.30)… i.e. we use a
          symmetric-ish downward slope that hits ~0 well below budget — a phone
          far cheaper than a precisely-stated budget is a weaker "fit" for what
          they asked for, but never penalised as hard as going over.
    """
    if price is None:
        return 0.5
    if budget_max is None:
        return 1.0

    if not precise:
        # ── BAND mode ──
        if price <= budget_max:
            return 1.0
        headroom_ceiling = budget_max * 1.15
        if price >= headroom_ceiling:
            return 0.0
        return 1.0 - (price - budget_max) / (headroom_ceiling - budget_max)

    # ── PRECISE mode ──
    ideal = budget_max * 0.85
    ceiling = budget_max * 1.15
    if price == ideal:
        return 1.0
    if price > ideal:
        # Decay upward to 0 at the hard ceiling.
        if price >= ceiling:
            return 0.0
        return 1.0 - (price - ideal) / (ceiling - ideal)
    # price < ideal: decay downward. Use a gentler slope than the upward side
    # (being under budget is less bad than being over). Reach 0 at price = 0.3×
    # budget_max, i.e. a phone less than ~30% of the stated budget is a poor fit
    # for what they asked for.
    floor = budget_max * 0.30
    if price <= floor:
        return 0.0
    return (price - floor) / (ideal - floor)


async def cold_start_rank(
    model_ids: list[int],
    budget_max: int | None,
    phone_rows: dict[int, dict],
    limit: int = 20,
    *,
    budget_is_precise: bool = False,
) -> list[tuple[int, float]]:
    """
    Rank non-embedded phones deterministically using recency + budget fit.

    Args:
        model_ids:   Subset of candidates with no embedding.
        budget_max:  Effective budget ceiling (with headroom already applied).
        phone_rows:  Dict {model_id: phone_row} pre-fetched by orchestrator
                     (contains launch_date, launch_price or price_min).
        limit:       Max results to return.

    Returns:
        [(model_id, cold_score)] sorted by score descending.
        cold_score is in [0, 1] — blended with semantic scores in reranker.
    """
    if not model_ids:
        return []

    scored: list[tuple[int, float]] = []
    for mid in model_ids:
        row = phone_rows.get(mid, {})
        price = row.get("launch_price") or row.get("price_min")
        launch_date = row.get("launch_date")

        rec  = _recency_score(launch_date)
        bfit = budget_fit_score(price, budget_max, precise=budget_is_precise)
        score = rec * 0.6 + bfit * 0.4

        scored.append((mid, round(score, 4)))

    scored.sort(key=lambda x: x[1], reverse=True)
    result = scored[:limit]

    logger.debug(
        "cold_start_rank: %d phones → top score=%.4f",
        len(result), result[0][1] if result else 0.0,
    )
    return result
