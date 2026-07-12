"""
Gemini cost model (B2 - Gemini usage dashboard).

Per-model INR rates for input (prompt) and output (candidate) tokens, plus the
flat per-query grounded-search cost. Kept in one editable place so the operator
can update pricing without touching dashboard logic.

WHY A LOOKUP (not hardcoded in SQL/JS):
  * Input vs output tokens are billed at different rates.
  * Each model has its own rate; the pipeline uses several (Run A on
    gemini-3.1-flash-lite, Run B + enrichment on gemini-2.5-flash-lite,
    embeddings on gemini-embedding-001).
  * Grounded enrichment queries carry a FLAT per-query cost (INR 2.94, already
    used in enrichment_orchestrator) that is not token-metered.

RATES
  Values below are per 1,000,000 tokens, matching how Google publishes Gemini
  pricing (USD per 1M tokens), converted to INR. These are ESTIMATES for internal
  cost-attribution and abuse-detection, not billing-grade figures - treat the
  dashboard's INR as indicative. Update USD_PER_INR and the per-1M rates when
  Google's pricing or the FX rate moves.

  If a model string seen in gemini_call_log is not in _USD_RATES_PER_1M, the cost
  functions fall back to _DEFAULT_USD_RATE so an unknown/new model still yields a
  non-zero, clearly-flagged estimate rather than 0.
"""

from __future__ import annotations

# Approximate USD->INR used to convert Google's USD pricing. Editable.
USD_PER_INR: float = 88.0

# Google Gemini published pricing (USD per 1M tokens), converted to INR per 1M
# below. Source figures are the flash-lite tier rates; adjust as pricing changes.
#   gemini-2.5-flash-lite : $0.10 in / $0.40 out per 1M
#   gemini-3.1-flash-lite : $0.10 in / $0.40 out per 1M (treated same tier)
#   gemini-embedding-001  : $0.15 in / $0 out  per 1M (output not billed)
_USD_RATES_PER_1M: dict[str, dict[str, float]] = {
    "gemini-2.5-flash-lite": {"input": 0.10, "output": 0.40},
    "gemini-3.1-flash-lite": {"input": 0.10, "output": 0.40},
    "gemini-embedding-001":  {"input": 0.15, "output": 0.0},
}

# Fallback for any model string not listed above (new/unknown model).
_DEFAULT_USD_RATE = {"input": 0.10, "output": 0.40}

# Flat INR cost per grounded enrichment query (matches enrichment_orchestrator's
# INR 2.94/query accounting). Grounded queries are NOT token-metered for the
# search component; this flat cost is added ON TOP of any token cost for the call.
GROUNDED_QUERY_FLAT_INR: float = 2.94

# The call-log `label` values that indicate a grounded enrichment query, so the
# metrics layer knows when to add GROUNDED_QUERY_FLAT_INR.
GROUNDED_LABELS: frozenset[str] = frozenset({"call_gemini_grounded"})


def _rate_inr_per_1m(model: str | None) -> dict[str, float]:
    """Return {input, output} INR-per-1M rates for a model, USD converted to INR."""
    usd = _USD_RATES_PER_1M.get((model or "").strip(), _DEFAULT_USD_RATE)
    return {
        "input":  usd["input"] * USD_PER_INR,
        "output": usd["output"] * USD_PER_INR,
    }


def cost_inr_for_call(
    *,
    model: str | None,
    prompt_tokens: int | None,
    output_tokens: int | None,
    label: str | None = None,
    is_grounded: bool | None = None,
) -> float:
    """
    Estimated INR cost for a single Gemini call (one gemini_call_log row).

    Token cost = prompt_tokens * input_rate + output_tokens * output_rate, where
    rates are INR per token (per-1M rate / 1e6). Grounded queries add the flat
    per-query cost on top. Missing token counts are treated as 0 (a 429/transient
    attempt with no usage_metadata contributes only its grounded flat cost, if any).

    is_grounded overrides label-based detection when provided; otherwise a call is
    considered grounded if its label is in GROUNDED_LABELS.
    """
    rate = _rate_inr_per_1m(model)
    p = prompt_tokens or 0
    o = output_tokens or 0
    token_cost = (p * rate["input"] + o * rate["output"]) / 1_000_000.0

    grounded = is_grounded if is_grounded is not None else (label in GROUNDED_LABELS)
    flat = GROUNDED_QUERY_FLAT_INR if grounded else 0.0
    return round(token_cost + flat, 4)


def rate_table_inr() -> list[dict]:
    """
    The full editable rate table, for display on the dashboard so the operator can
    see exactly what pricing produced the INR figures. One row per known model plus
    the flat grounded-query line.
    """
    rows: list[dict] = []
    for model, usd in _USD_RATES_PER_1M.items():
        rows.append({
            "model": model,
            "input_inr_per_1m":  round(usd["input"] * USD_PER_INR, 2),
            "output_inr_per_1m": round(usd["output"] * USD_PER_INR, 2),
        })
    rows.append({
        "model": "(grounded search, flat per query)",
        "input_inr_per_1m": None,
        "output_inr_per_1m": None,
        "flat_inr_per_query": GROUNDED_QUERY_FLAT_INR,
    })
    return rows
