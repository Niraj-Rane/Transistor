"""
Task U5.2 + Phase 3 — Hard Filter Service

Derives the full hard-filter set from a BuyerProfile:
  - effective_max  : budget ceiling with headroom (band-aware vs precise)
  - build_filters  : the dict of active hard filters passed to the repository

Hard filters GATE candidates (drop non-matching phones entirely). Soft signals
(battery, durability, camera, ISP, Android skin) do NOT live here — they are
reranker nudges. The only software gate here is iOS (binary, reliable); Android
skin preferences are deliberately excluded from hard filtering.
"""

from __future__ import annotations

import logging

from app.core.config import BUDGET_HEADROOM
from app.core.constants import (
    BAND_REALISTIC_OS_UPDATE_YEARS,
    BAND_REALISTIC_STORAGE_GB,
    BAND_REALISTIC_BATTERY_MAH,
    STORAGE_TIERS_GB,
    BATTERY_TIERS_MAH,
    RELAX_MIN_UPDATE_YEARS_FLOOR,
    RELAX_MIN_STORAGE_FLOOR_GB,
)
from app.core.models import BuyerProfile
from app.repositories import phone_read_repository

logger = logging.getLogger(__name__)


def effective_max(profile: BuyerProfile) -> int | None:
    """
    Compute the effective price ceiling for hard filtering.

    Both band mode and precise mode apply the SAME 15% headroom on top of
    budget_max. The difference between the two modes lives in SCORING
    (budget_fit_score), not in the ceiling:
      - Band mode    : budget_max is the band's upper bound → ceiling = bound × 1.15.
      - Precise mode : budget_max is the user's typed figure → ceiling = figure × 1.15.
        e.g. typed ₹35,000 → ceiling ₹40,250 (tighter than the band's ₹45k bound,
        which is correct: "35000" means 35k, not "anything in the 25–45k band").

    Returns:
        int : round(budget_max * (1 + BUDGET_HEADROOM)).
        None: if budget_max is None (open-ended top band — no ceiling).
    """
    if profile.budget_max is None:
        return None
    return round(profile.budget_max * (1 + BUDGET_HEADROOM))


def _ios_in_scope(profile: BuyerProfile) -> bool:
    """
    True only when the user wants iOS AND Apple is actually in their brand scope.

    os_preference == 'ios' alone is not enough: if the user picked specific
    non-Apple brands, an iOS gate would empty the funnel, so we ignore the
    contradiction. 'All / No preference' fills brand_include with every brand
    (incl. Apple), so that case correctly counts as Apple-in-scope. An empty
    brand_include means no brand preference — we treat Apple as in scope then too
    (don't assume the user excluded it).
    """
    extra = profile.extra_preferences or {}
    if extra.get("os_preference") != "ios":
        return False
    brand_include = profile.brand_include or []
    if not brand_include:
        return True  # no brand preference — don't assume Apple is excluded
    return any(b.lower() == "apple" for b in brand_include)


def build_filters(profile: BuyerProfile) -> dict:
    """
    Translate a BuyerProfile into the keyword filter set for
    phone_read_repository.filter_candidates(). Only ACTIVE filters are included
    (None / falsey values are omitted so the repository skips them).

    min_storage / min_update_years come from extra_preferences (the funnel writes
    them there). RAM is NOT a hard filter (driven by performance_priority).
    """
    extra = profile.extra_preferences or {}

    min_storage = extra.get("min_storage")
    if not isinstance(min_storage, int):
        min_storage = None

    min_update_years = extra.get("min_update_years")
    if not isinstance(min_update_years, int):
        min_update_years = None

    min_battery_capacity = extra.get("min_battery_capacity")
    if not isinstance(min_battery_capacity, int):
        min_battery_capacity = None

    # charger_required: 'must' is a hard gate (relaxed last, like brand);
    # 'good_to_have'/'dont_care' are NOT filters (disclosure / ignore).
    charger_must = extra.get("charger_required") == "must"

    return {
        "budget_max_effective": effective_max(profile),
        "brand_include": list(profile.brand_include),
        "brand_exclude": list(profile.brand_exclude),
        "min_storage": min_storage,
        "min_update_years": min_update_years,
        "min_battery_capacity": min_battery_capacity,
        "charger_required": charger_must,
        "ios_only": _ios_in_scope(profile),
    }


# ── Constraint relaxation engine ───────────────────────────────────────
# The funnel is a shrinking pipeline: hard filter → KNN → rerank. The hard filter
# must hand the embedding stage a HEALTHY POOL (not 1 phone), because KNN caps to
# top_n*5 and rerank trims to top_n. When the user's request is aspirational for
# their budget (e.g. 7 years of updates at a midrange price, or 512 GB at ultra
# budget), the strict filter can return 0. Rather than fail, we RELAX the most
# over-spec'd price-coupled constraint one notch at a time until the pool reaches
# the floor OR the constraints are exhausted. Budget + iOS are never relaxed;
# brand relaxes only as the very last resort. Every relaxation is recorded so the
# explanation LLM can tell the user honestly what their budget couldn't support.


def _storage_notches_above(requested: int, band_realistic: int) -> int:
    """How many storage tiers `requested` sits above the band's realistic max."""
    tiers = STORAGE_TIERS_GB
    def idx(v: int) -> int:
        # nearest tier index at or above v
        for i, t in enumerate(tiers):
            if v <= t:
                return i
        return len(tiers) - 1
    return max(0, idx(requested) - idx(band_realistic))


def _relax_storage_one_notch(current: int) -> int:
    """Step storage DOWN one tier on the ladder (never below the floor)."""
    tiers = [t for t in STORAGE_TIERS_GB if t >= RELAX_MIN_STORAGE_FLOOR_GB]
    below = [t for t in tiers if t < current]
    return below[-1] if below else RELAX_MIN_STORAGE_FLOOR_GB


def _battery_notches_above(requested: int, band_realistic: int) -> int:
    """How many battery tiers `requested` sits above the band's realistic max."""
    tiers = BATTERY_TIERS_MAH
    def idx(v: int) -> int:
        for i, t in enumerate(tiers):
            if v <= t:
                return i
        return len(tiers) - 1
    return max(0, idx(requested) - idx(band_realistic))


def _relax_battery_one_notch(current: int) -> int | None:
    """Step battery DOWN one tier; None = drop the battery filter entirely (below
    the smallest tier there's no meaningful floor to keep)."""
    below = [t for t in BATTERY_TIERS_MAH if t < current]
    return below[-1] if below else None


def resolve_candidates(profile: BuyerProfile, pool_floor: int) -> tuple[dict[int, list[dict]], dict]:
    """
    Run the variant-aware hard filter with graceful constraint relaxation.

    Returns:
      (by_phone, relaxations)
        by_phone     : {model_id: [qualifying variant rows]} — the candidate pool.
        relaxations  : record of what was relaxed and to what, e.g.
                       {"min_update_years": {"requested": 7, "granted": 2},
                        "min_storage":      {"requested": 512, "granted": 128},
                        "brand":            {"relaxed": True}}
                       Empty dict means the original request was satisfiable as-is.

    Algorithm:
      0. Try the strict filter. If pool >= floor (or no relaxable headroom), stop.
      1. While pool < floor and a relaxable constraint remains:
           - compute how many notches min_update_years and min_storage each sit
             ABOVE the band's realistic ceiling;
           - relax whichever is MORE over-spec'd by one notch (ties → updates
             first, the more aspirational pick); re-run; record it.
      2. When updates and storage hit their floors and pool is still < floor,
         relax BRAND (drop include/exclude) as the last resort; record it.
      3. Stop as soon as pool >= floor, or nothing further can relax. Return
         whatever pool exists (may be < floor, even 0, on a tiny catalog).
    """
    base = build_filters(profile)
    band = profile.budget_band or "midrange"
    realistic_years = BAND_REALISTIC_OS_UPDATE_YEARS.get(band, 3)
    realistic_storage = BAND_REALISTIC_STORAGE_GB.get(band, 256)
    realistic_battery = BAND_REALISTIC_BATTERY_MAH.get(band, 4800)

    # Mutable working copy of the relaxable constraints.
    cur_updates = base["min_update_years"]
    cur_storage = base["min_storage"]
    cur_battery = base["min_battery_capacity"]
    brand_include = base["brand_include"]
    charger_must = base["charger_required"]
    relaxations: dict = {}
    orig_updates = cur_updates
    orig_storage = cur_storage
    orig_battery = cur_battery

    def run(updates, storage, battery, binc, charger) -> dict[int, list[dict]]:
        return phone_read_repository.filter_candidate_variants(
            base["budget_max_effective"], binc, base["brand_exclude"],
            min_storage=storage, min_update_years=updates,
            min_battery_capacity=battery, charger_required=charger,
            ios_only=base["ios_only"],
        )

    by_phone = run(cur_updates, cur_storage, cur_battery, brand_include, charger_must)
    if len(by_phone) >= pool_floor:
        return by_phone, relaxations

    # Relax price-coupled constraints (updates / storage / battery), most
    # over-spec'd first. Stop rules: pool reached floor, OR pool non-empty and a
    # step stops growing it (diminishing returns). While pool is EMPTY we keep
    # relaxing regardless (the first viable phone may need several notches).
    while len(by_phone) < pool_floor:
        updates_excess = (cur_updates - realistic_years) if cur_updates else 0
        storage_excess = _storage_notches_above(cur_storage, realistic_storage) if cur_storage else 0
        battery_excess = _battery_notches_above(cur_battery, realistic_battery) if cur_battery else 0
        can_relax_updates = bool(cur_updates) and cur_updates > RELAX_MIN_UPDATE_YEARS_FLOOR
        can_relax_storage = bool(cur_storage) and cur_storage > RELAX_MIN_STORAGE_FLOOR_GB
        can_relax_battery = bool(cur_battery)  # battery can relax all the way off

        if not (can_relax_updates or can_relax_storage or can_relax_battery):
            break  # price-coupled constraints exhausted

        prev = (cur_updates, cur_storage, cur_battery)
        prev_count = len(by_phone)

        # Choose the most over-spec'd relaxable axis. Ties broken updates →
        # storage → battery (battery last because big batteries are common/cheap).
        candidates = []
        if can_relax_updates: candidates.append((updates_excess, "updates"))
        if can_relax_storage: candidates.append((storage_excess, "storage"))
        if can_relax_battery: candidates.append((battery_excess, "battery"))
        # Sort by excess desc, with the tie order above as a stable secondary key.
        order_rank = {"updates": 0, "storage": 1, "battery": 2}
        candidates.sort(key=lambda c: (-c[0], order_rank[c[1]]))
        axis = candidates[0][1]

        if axis == "updates":
            cur_updates -= 1
        elif axis == "storage":
            cur_storage = _relax_storage_one_notch(cur_storage)
        else:
            cur_battery = _relax_battery_one_notch(cur_battery)

        new_pool = run(cur_updates, cur_storage, cur_battery, brand_include, charger_must)
        if len(new_pool) <= prev_count:
            if prev_count > 0:
                cur_updates, cur_storage, cur_battery = prev
                break
            by_phone = new_pool
            continue
        by_phone = new_pool

    # Record relaxations that actually changed.
    if orig_updates and cur_updates != orig_updates:
        relaxations["min_update_years"] = {"requested": orig_updates, "granted": cur_updates}
    if orig_storage and cur_storage != orig_storage:
        relaxations["min_storage"] = {"requested": orig_storage, "granted": cur_storage}
    if orig_battery and cur_battery != orig_battery:
        relaxations["min_battery_capacity"] = {"requested": orig_battery, "granted": cur_battery}

    # Last resort 1: relax brand if still below floor and a brand filter was active.
    if len(by_phone) < pool_floor and brand_include:
        relaxed = run(cur_updates, cur_storage, cur_battery, [], charger_must)
        if len(relaxed) > len(by_phone):
            by_phone = relaxed
            brand_include = []  # so a subsequent charger relax keeps brand dropped
            relaxations["brand"] = {"relaxed": True, "requested": base["brand_include"]}

    # Last resort 2: relax the 'must have charger' gate (after brand). Disclosure
    # in the result will still flag any recommended phone that ships without one.
    if len(by_phone) < pool_floor and charger_must:
        relaxed = run(cur_updates, cur_storage, cur_battery, brand_include, False)
        if len(relaxed) > len(by_phone):
            by_phone = relaxed
            relaxations["charger_required"] = {"relaxed": True}

    logger.info(
        "resolve_candidates: band=%s floor=%d → %d phones | relaxations=%s",
        band, pool_floor, len(by_phone), relaxations,
    )
    return by_phone, relaxations


# ── Variant selection (cheapest-qualifying + note) ──────────────────────────
def _variant_label(v: dict) -> str:
    ram = v.get("ram_capacity")
    sto = v.get("storage_capacity")
    price = v.get("launch_price")
    parts = []
    if ram and sto:
        parts.append(f"{ram}+{sto} GB")
    elif sto:
        parts.append(f"{sto} GB")
    if price is not None:
        try:
            parts.append(f"₹{int(float(price)):,}")
        except (ValueError, TypeError):
            pass
    return " · ".join(parts) if parts else "variant"


def select_qualifying_variants(qualifying: list[dict]) -> dict:
    """
    Given a phone's qualifying variant rows (already cheapest-first), produce the
    card's variant block:
      - primary_variant : the one to rank/display by (see rule below)
      - display_price   : the primary variant's price (drives budget-fit)
      - variants        : all qualifying variants, labelled, cheapest-first
      - variant_note    : honest note about which variant fits

    Rule (per the agreed UX):
      - only the BASE variant qualifies            → primary=base,   note "base variant"
      - only a HIGHER variant qualifies            → primary=higher, note "higher variant"
      - BOTH base and a higher variant qualify     → primary=HIGHER, note "base also fits"
    The primary price always reflects what the user must actually pay for the
    shown configuration. (Budget-fit then naturally ranks an in-band primary above
    an over-ceiling one.)
    """
    if not qualifying:
        return {"primary_variant": None, "display_price": None, "variants": [], "variant_note": None}

    labelled = [
        {
            "variant_id": v.get("variant_id"),
            "ram": v.get("ram_capacity"),
            "storage": v.get("storage_capacity"),
            "price": v.get("launch_price"),
            "is_base": bool(v.get("is_base_variant")),
            "label": _variant_label(v),
        }
        for v in qualifying
    ]
    base_qual = next((v for v in labelled if v["is_base"]), None)
    higher_qual = next((v for v in labelled if not v["is_base"]), None)

    if base_qual and higher_qual:
        primary = higher_qual
        note = "The base variant also fits your needs."
    elif higher_qual and not base_qual:
        primary = higher_qual
        note = "This is a higher variant — the base model didn't meet your storage need."
    else:  # only base qualifies
        primary = base_qual or labelled[0]
        note = "This is the base variant."

    return {
        "primary_variant": primary,
        "display_price": primary["price"],
        "variants": labelled,
        "variant_note": note,
    }
