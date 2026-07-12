"""
A0 instrumentation — diagnostics repository.

Read-only aggregate queries over pipeline.gemini_call_log and
pipeline.youtube_search_log for GET /admin/diagnostics/usage. Sync (called via
asyncio.to_thread from the router), raw SQL through the service-role client's
RPC-less .rpc? No — these are plain SELECTs, so we use the PostgREST query
builder where simple and a single SQL string via an RPC-free path where the
aggregation is non-trivial.

Because PostgREST cannot express the window/percentile aggregation cleanly, the
Gemini rollup is executed as a raw SQL statement through a tiny helper RPC-free
approach: we call the Postgres REST `rpc` is unavailable for ad-hoc SQL, so we
use the supabase client's underlying postgrest `.execute()` on a database view.
To avoid adding a view, the aggregation is done in Python over a bounded fetch
of recent rows — the window is short (default 60 min) so the row count is small.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from app.core.supabase_client import get_client

# search.list costs 100 units; each returned video page adds ~1. ~101 is the
# per-channel-search heuristic used across the pipeline (channels_searched is the
# denormalised count of channels actually queried in a search run).
_YT_UNITS_PER_CHANNEL_SEARCH = 101


# ---------------------------------------------------------------------------
# Gemini rollup
# ---------------------------------------------------------------------------

def _percentile(sorted_vals: list[int], q: float) -> int | None:
    """Linear-interpolation percentile over a pre-sorted list. None if empty."""
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    pos = q * (len(sorted_vals) - 1)
    lo = int(pos)
    hi = min(lo + 1, len(sorted_vals) - 1)
    frac = pos - lo
    return round(sorted_vals[lo] * (1 - frac) + sorted_vals[hi] * frac)


def gemini_usage_rollup(window_minutes: int = 60) -> dict[str, Any]:
    """
    Per-model rollup of Gemini calls over the last `window_minutes`.

    Fetches the recent rows and aggregates in Python (the window is short, so the
    row count is bounded). Two levels of aggregation:
      - LOGICAL CALL level: one call = all rows sharing a call_group_id. Its
        outcome and token counts come from the FINAL attempt (max attempt_number),
        so retries never double-count tokens.
      - ATTEMPT level: retry pressure and latency percentiles use ALL attempt
        rows, which is exactly the 503-spike signal the semaphore/backoff values
        were guessed against.

    Returns:
        {
          "window_minutes": int,
          "models": [
            {
              "model", "logical_calls",
              "success", "rate_limit", "transient", "non_retryable",
              "total_attempts", "retried_attempts", "avg_attempts_per_call",
              "p50_latency_ms", "p95_latency_ms",
              "prompt_tokens", "output_tokens"
            }, ...
          ],
          "totals": { ...same keys summed across models... }
        }
    """
    since = (datetime.now(timezone.utc) - timedelta(minutes=window_minutes)).isoformat()

    rows = (
        get_client()
        .schema("pipeline")
        .table("gemini_call_log")
        .select(
            "call_group_id, attempt_number, model, outcome, latency_ms, "
            "prompt_tokens, output_tokens"
        )
        .gte("called_at", since)
        .order("call_group_id")
        .order("attempt_number")
        .limit(10000)
        .execute()
        .data
    ) or []

    # attempt-level accumulators, keyed by model
    attempts_latencies: dict[str, list[int]] = defaultdict(list)
    total_attempts: dict[str, int] = defaultdict(int)
    retried_attempts: dict[str, int] = defaultdict(int)

    # final-attempt selection per call_group_id
    final_by_group: dict[str, dict] = {}

    for r in rows:
        model = r.get("model") or "unknown"
        total_attempts[model] += 1
        lat = r.get("latency_ms")
        if isinstance(lat, int):
            attempts_latencies[model].append(lat)
        if r.get("outcome") in ("rate_limit", "transient"):
            retried_attempts[model] += 1

        grp = r.get("call_group_id")
        prev = final_by_group.get(grp)
        # rows are ordered by attempt_number asc, so the last one wins as final
        if prev is None or (r.get("attempt_number") or 0) >= (prev.get("attempt_number") or 0):
            final_by_group[grp] = r

    # logical-call accumulators, keyed by model
    per_model: dict[str, dict[str, Any]] = defaultdict(lambda: {
        "logical_calls": 0, "success": 0, "rate_limit": 0,
        "transient": 0, "non_retryable": 0,
        "prompt_tokens": 0, "output_tokens": 0,
    })

    for r in final_by_group.values():
        model = r.get("model") or "unknown"
        m = per_model[model]
        m["logical_calls"] += 1
        outcome = r.get("outcome")
        if outcome in m:
            m[outcome] += 1
        m["prompt_tokens"] += r.get("prompt_tokens") or 0
        m["output_tokens"] += r.get("output_tokens") or 0

    models_out: list[dict[str, Any]] = []
    for model, m in per_model.items():
        lats = sorted(attempts_latencies[model])
        calls = m["logical_calls"]
        ta = total_attempts[model]
        models_out.append({
            "model":                 model,
            "logical_calls":         calls,
            "success":               m["success"],
            "rate_limit":            m["rate_limit"],
            "transient":             m["transient"],
            "non_retryable":         m["non_retryable"],
            "total_attempts":        ta,
            "retried_attempts":      retried_attempts[model],
            "avg_attempts_per_call": round(ta / calls, 2) if calls else None,
            "p50_latency_ms":        _percentile(lats, 0.50),
            "p95_latency_ms":        _percentile(lats, 0.95),
            "prompt_tokens":         m["prompt_tokens"],
            "output_tokens":         m["output_tokens"],
        })

    models_out.sort(key=lambda x: x["logical_calls"], reverse=True)

    totals = {
        "logical_calls":    sum(x["logical_calls"] for x in models_out),
        "success":          sum(x["success"] for x in models_out),
        "rate_limit":       sum(x["rate_limit"] for x in models_out),
        "transient":        sum(x["transient"] for x in models_out),
        "non_retryable":    sum(x["non_retryable"] for x in models_out),
        "total_attempts":   sum(x["total_attempts"] for x in models_out),
        "retried_attempts": sum(x["retried_attempts"] for x in models_out),
        "prompt_tokens":    sum(x["prompt_tokens"] for x in models_out),
        "output_tokens":    sum(x["output_tokens"] for x in models_out),
    }

    return {
        "window_minutes": window_minutes,
        "models":         models_out,
        "totals":         totals,
    }


# ---------------------------------------------------------------------------
# YouTube unit estimate (today)
# ---------------------------------------------------------------------------

def youtube_units_today() -> dict[str, Any]:
    """
    Estimated YouTube Data API unit spend since local-UTC midnight.

    Reuses pipeline.youtube_search_log.channels_searched — the same column the
    A1 freshness guard will key on — so this query is not throwaway work.
    Units are estimated as sum(channels_searched) * ~101.
    """
    since = datetime.now(timezone.utc).replace(
        hour=0, minute=0, second=0, microsecond=0
    ).isoformat()

    rows = (
        get_client()
        .schema("pipeline")
        .table("youtube_search_log")
        .select("channels_searched, search_status")
        .gte("searched_at", since)
        .limit(10000)
        .execute()
        .data
    ) or []

    channels = sum((r.get("channels_searched") or 0) for r in rows)
    failed = sum(1 for r in rows if r.get("search_status") == "failed")

    return {
        "searches_today":         len(rows),
        "failed_searches":        failed,
        "channels_searched_today": channels,
        "estimated_units_today":  channels * _YT_UNITS_PER_CHANNEL_SEARCH,
        "daily_unit_quota":       10000,  # default project ceiling (informational)
        "units_per_channel_search": _YT_UNITS_PER_CHANNEL_SEARCH,
    }
