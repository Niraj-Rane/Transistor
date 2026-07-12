"""
Task U2.4 — Budget Utility

Band ↔ min/max mapping and custom free-text budget parser.

Band definitions (INR) — must stay in sync with constants.py BUDGET_BAND_RANGES:
  affordable        0 –  15,000
  budget       15,000 –  25,000
  mid          25,000 –  50,000
  flagship_killer  50,000 –  80,000
  flagship     80,000 –  (no ceiling)
"""

from __future__ import annotations

import re

# ── Band boundary table ────────────────────────────────────────────────────────
# (lower_inclusive, upper_exclusive_or_none)
_BANDS: list[tuple[str, int, int | None]] = [
    ("ultra_budget",     0,       7_000),
    ("budget",           7_000,   15_000),
    ("midrange",         15_000,  25_000),
    ("premium_midrange", 25_000,  45_000),
    ("flagship_killer",  45_000,  80_000),
    ("flagship",         80_000,  120_000),
    ("ultra_flagship",   120_000, None),
]

# Multipliers for shorthand suffixes
_SUFFIX: dict[str, int] = {
    "k":    1_000,
    "lakh": 1_00_000,
    "l":    1_00_000,
}


def band_from_amount(amount: int) -> str:
    """
    Map an INR amount to its budget band.
    Amounts at or above 80,000 → 'flagship'.
    Amounts exactly at a boundary belong to the higher band.

      band_from_amount(14999) → 'affordable'
      band_from_amount(15000) → 'budget'
      band_from_amount(50000) → 'flagship_killer'
      band_from_amount(90000) → 'flagship'
    """
    for band, lo, hi in _BANDS:
        if hi is None:
            return band           # flagship: no ceiling
        if lo <= amount < hi:
            return band
    return "flagship"             # safety fallback for values > 80k


def band_range(band: str) -> tuple[int, int | None]:
    """
    Return the (min, max) INR range for a band.
    max is None for 'flagship' (no ceiling).
    """
    for b, lo, hi in _BANDS:
        if b == band:
            return lo, hi
    raise ValueError(f"Unknown budget band: {band!r}")


# Fuzzy / range qualifiers. If ANY of these appear alongside a single number,
# the user is NOT giving a precise point figure ("around 30k", "under 40k"), so
# we keep band-snapping behaviour and leave budget_is_precise=false. A bare
# number with none of these is the only path to precise mode.
_FUZZY_TOKENS: tuple[str, ...] = (
    "around", "about", "approx", "approximately", "roughly", "near", "nearly",
    "ish", "~",
    "under", "below", "less than", "upto", "up to", "max", "at most",
    "over", "above", "more than", "at least", "min", "minimum",
    "starting", "from", "between", "to", "–",
)


def _has_fuzzy_token(text: str) -> bool:
    """True if the cleaned text contains any hedge/bound/range qualifier."""
    return any(tok in text for tok in _FUZZY_TOKENS)


def parse_custom_budget(text: str) -> dict:
    """
    Parse a free-text budget string into a structured budget dict.

    Two modes:
      PRECISE (point figure) — a lone number with no fuzzy/range qualifier:
        "35000", "35k" → the typed figure is the user's MAX.
        budget_max = typed figure (NOT snapped to a band ceiling),
        budget_min = round(budget_max * 0.6), budget_band = band of the figure
        (recorded for display/grouping only — scoring uses the precise path),
        budget_is_precise = True (stored in extra_preferences by the caller).

      BAND (fuzzy or range) — anything with a hedge/bound/range qualifier:
        "around 35k", "under 40k", "30k to 45k", "30,000–50,000" → snap to band
        min/max as before, budget_is_precise = False.

    When in doubt, default to BAND mode (safer, less surprising).

    Returns a dict with keys: budget_band, budget_min, budget_max,
    and budget_is_precise (bool). Empty dict means no number could be parsed
    — caller should treat as "not decided" and re-ask.
    """
    text_clean = text.strip().lower()
    text_clean = text_clean.replace(",", "")  # "1,00,000" → "100000"

    # Try range: "30k to 45k" / "30000-45000". A range is never precise.
    range_match = re.search(
        r"(\d+(?:\.\d+)?)\s*([kl]|lakh)?\s*(?:to|-)\s*(\d+(?:\.\d+)?)\s*([kl]|lakh)?",
        text_clean,
    )
    if range_match:
        lo_val = _parse_number(range_match.group(1), range_match.group(2))
        hi_val = _parse_number(range_match.group(3), range_match.group(4))
        if lo_val and hi_val:
            midpoint = (lo_val + hi_val) // 2
            b = band_from_amount(midpoint)
            blo, bhi = band_range(b)
            return {"budget_band": b, "budget_min": blo, "budget_max": bhi,
                    "budget_is_precise": False}

    # Single number with optional prefix/suffix.
    single_match = re.search(
        r"(\d+(?:\.\d+)?)\s*([kl]|lakh)?", text_clean
    )
    if single_match:
        amount = _parse_number(single_match.group(1), single_match.group(2))
        if amount:
            b = band_from_amount(amount)
            # PRECISE only when the figure stands alone (no hedge/bound/range).
            if not _has_fuzzy_token(text_clean):
                return {
                    "budget_band": b,                      # for display/grouping
                    "budget_min": round(amount * 0.6),     # sensible floor
                    "budget_max": amount,                  # the typed figure itself
                    "budget_is_precise": True,
                }
            # Fuzzy single number → band-snap.
            blo, bhi = band_range(b)
            return {"budget_band": b, "budget_min": blo, "budget_max": bhi,
                    "budget_is_precise": False}

    # Could not parse any number
    return {}


def _parse_number(digits: str, suffix: str | None) -> int | None:
    """Convert a digit string + optional suffix to an INR integer."""
    try:
        value = float(digits)
        multiplier = _SUFFIX.get((suffix or "").strip(), 1)
        return int(value * multiplier)
    except (ValueError, TypeError):
        return None
