"""
monitoring_repository.py — read/write layer for the admin monitoring dashboards.

Two dashboards are served from here:

  1. Phone Status dashboard  — one row per phone from pipeline.phone_lifecycle,
     enriched with the live pipeline_runs stage and the last admin who touched it.
  2. Admin Action History    — the append-only admin.admin_activity_log timeline,
     plus an online-admins view derived from admin.admin_sessions.

Plus the single writer log_admin_action(), called fire-and-forget from the API
layer whenever an admin does something worth recording.

Conventions (match pipeline_jobs_repository / phone_lifecycle_repository):
  * sync Supabase client; async callers wrap in asyncio.to_thread.
  * from __future__ import annotations.
  * get_client().schema(...).table(...) access.
  * heavy docstrings; never raise on the fire-and-forget writer.
"""

from __future__ import annotations

import logging
from typing import Any

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)

_ADMIN_SCHEMA = "admin"
_PIPE_SCHEMA = "pipeline"
_ACTIVITY_TABLE = "admin_activity_log"
_LIFECYCLE_TABLE = "phone_lifecycle"


# ===========================================================================
# WRITER — log_admin_action (fire-and-forget)
# ===========================================================================

def log_admin_action(
    *,
    action_type: str,
    admin_id: str | None = None,
    admin_username: str | None = None,
    target_kind: str | None = None,
    target_id: str | int | None = None,
    target_label: str | None = None,
    phone_id: int | None = None,
    metadata: dict[str, Any] | None = None,
    ip_address: str | None = None,
) -> int | None:
    """
    Append one row to admin.admin_activity_log. Returns the new activity_id, or
    None if the insert failed (never raises — this is a fire-and-forget audit
    writer and must never break the action it records).

    action_type must be one of the CHECK-constrained verbs in migration 087;
    an unknown verb will fail the insert and be swallowed (logged at debug).
    Callers should wrap in asyncio.to_thread and not await the result if they
    want true fire-and-forget.
    """
    try:
        payload: dict[str, Any] = {
            "action_type":    action_type,
            "admin_id":       admin_id,
            "admin_username": admin_username,
            "target_kind":    target_kind,
            "target_id":      None if target_id is None else str(target_id),
            "target_label":   target_label,
            "phone_id":       phone_id,
            "metadata":       metadata or {},
            "ip_address":     ip_address,
        }
        result = (
            get_client()
            .schema(_ADMIN_SCHEMA)
            .table(_ACTIVITY_TABLE)
            .insert(payload)
            .execute()
        )
        if result.data:
            return result.data[0].get("activity_id")
        return None
    except Exception as exc:  # noqa: BLE001 — never propagate from an audit writer
        logger.debug("log_admin_action failed silently (action=%s): %s", action_type, exc)
        return None


# ===========================================================================
# DASHBOARD 1 — Phone Status
# ===========================================================================

# The ten authoritative + derived tracks, in pipeline order, so the frontend can
# render columns without hardcoding the list twice.
LIFECYCLE_TRACKS: list[str] = [
    "scrape_status",
    "youtube_status",
    "run_a_status",
    "run_b_status",
    "normalization_status",
    "enrichment_status",
    "review_status",
    "commit_status",
    "embedding_status",
    "images_status",
    "price_status",
]


def fetch_phone_status_rows(
    *,
    brand: str | None = None,
    search: str | None = None,
    limit: int = 500,
    offset: int = 0,
) -> list[dict]:
    """
    One row per phone from phone_lifecycle, newest-activity first.

    Returns the full track set plus identity + timing columns. Filtering:
      brand  — exact brand match (case-insensitive via brand_key)
      search — substring match on model_name (case-insensitive)
    The live pipeline stage and last-admin enrichment are added by the API layer
    (separate queries) to keep this read simple and index-friendly.
    """
    q = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_LIFECYCLE_TABLE)
        .select(
            "phone_id, brand, model_name, model_id, working_admin_id, "
            "pipeline_started_at, committed_at, created_at, updated_at, "
            + ", ".join(LIFECYCLE_TRACKS)
        )
        .order("updated_at", desc=True)
        .range(offset, offset + limit - 1)
    )
    if brand:
        q = q.eq("brand_key", brand.strip().lower())
    if search:
        q = q.ilike("model_name", f"%{search.strip()}%")
    result = q.execute()
    return result.data or []


def fetch_phone_status_counts() -> dict[str, dict[str, int]]:
    """
    Aggregate counts per track value across all phones, for the dashboard's
    summary strip (e.g. review_status: {approved: 12, ready: 3, ...}).

    Implemented as one full-column select + in-Python tally. phone_lifecycle is
    small (low thousands) so this is cheap; if it ever grows, replace with a
    single GROUP BY RPC.
    """
    result = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_LIFECYCLE_TABLE)
        .select(", ".join(LIFECYCLE_TRACKS))
        .execute()
    )
    rows = result.data or []
    counts: dict[str, dict[str, int]] = {t: {} for t in LIFECYCLE_TRACKS}
    for row in rows:
        for t in LIFECYCLE_TRACKS:
            v = row.get(t) or "unknown"
            counts[t][v] = counts[t].get(v, 0) + 1
    counts["_total"] = {"phones": len(rows)}
    return counts


def fetch_live_stages_for_phones(phone_ids: list[int]) -> dict[int, dict]:
    """
    For the given phone_ids, return the most recent NON-terminal pipeline_runs
    row (if any) so the dashboard can show "currently: Gemini extraction 3/10".

    Returns {phone_id: {run_type, current_stage, current_step, status,
                        processed_items, total_items}}. Phones with no active run
    are simply absent from the dict.
    """
    if not phone_ids:
        return {}
    result = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table("pipeline_runs")
        .select(
            "phone_id, run_type, current_stage, current_step, status, "
            "processed_items, total_items, updated_at"
        )
        .in_("phone_id", phone_ids)
        .in_("status", ["running", "pending"])
        .order("updated_at", desc=True)
        .execute()
    )
    out: dict[int, dict] = {}
    for row in (result.data or []):
        pid = row.get("phone_id")
        if pid is None or pid in out:
            continue  # first (most recent) wins
        out[pid] = {
            "run_type":        row.get("run_type"),
            "current_stage":   row.get("current_stage"),
            "current_step":    row.get("current_step"),
            "status":          row.get("status"),
            "processed_items": row.get("processed_items"),
            "total_items":     row.get("total_items"),
        }
    return out


def fetch_last_action_for_phones(phone_ids: list[int]) -> dict[int, dict]:
    """
    For each phone_id, the most recent admin_activity_log row, so the dashboard
    can show "last touched by <admin> — <action> — <time>".

    Returns {phone_id: {admin_username, action_type, created_at}}.
    """
    if not phone_ids:
        return {}
    result = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ACTIVITY_TABLE)
        .select("phone_id, admin_username, action_type, created_at")
        .in_("phone_id", phone_ids)
        .order("created_at", desc=True)
        .execute()
    )
    out: dict[int, dict] = {}
    for row in (result.data or []):
        pid = row.get("phone_id")
        if pid is None or pid in out:
            continue
        out[pid] = {
            "admin_username": row.get("admin_username"),
            "action_type":    row.get("action_type"),
            "created_at":     row.get("created_at"),
        }
    return out


def fetch_distinct_brands() -> list[str]:
    """Distinct brand names present in phone_lifecycle, for the filter dropdown."""
    result = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_LIFECYCLE_TABLE)
        .select("brand")
        .execute()
    )
    seen: dict[str, None] = {}
    for row in (result.data or []):
        b = (row.get("brand") or "").strip()
        if b:
            seen.setdefault(b, None)
    return sorted(seen.keys())


# ===========================================================================
# DASHBOARD 2 — Admin Action History
# ===========================================================================

def fetch_activity_log(
    *,
    admin_id: str | None = None,
    action_type: str | None = None,
    phone_id: int | None = None,
    before: str | None = None,   # ISO timestamp for cursor pagination
    limit: int = 100,
) -> list[dict]:
    """
    The admin action timeline, newest first. Filterable by admin, action type,
    and phone. `before` gives simple cursor pagination (pass the created_at of
    the last row from the previous page).
    """
    q = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ACTIVITY_TABLE)
        .select(
            "activity_id, admin_id, admin_username, action_type, "
            "target_kind, target_id, target_label, phone_id, metadata, "
            "ip_address, created_at"
        )
        .order("created_at", desc=True)
        .limit(limit)
    )
    if admin_id:
        q = q.eq("admin_id", admin_id)
    if action_type:
        q = q.eq("action_type", action_type)
    if phone_id is not None:
        q = q.eq("phone_id", phone_id)
    if before:
        q = q.lt("created_at", before)
    return q.execute().data or []


def fetch_activity_summary(*, since: str | None = None) -> dict[str, Any]:
    """
    Counts by action_type and by admin over an optional time window (since = ISO
    timestamp). Powers the dashboard's summary cards. In-Python tally over a
    bounded select (the timeline is capped at a few thousand recent rows for the
    summary window; a GROUP BY RPC can replace this if volume grows).
    """
    q = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ACTIVITY_TABLE)
        .select("action_type, admin_username, created_at")
        .order("created_at", desc=True)
        .limit(5000)
    )
    if since:
        q = q.gte("created_at", since)
    rows = q.execute().data or []

    by_action: dict[str, int] = {}
    by_admin: dict[str, int] = {}
    for row in rows:
        a = row.get("action_type") or "other"
        u = row.get("admin_username") or "system"
        by_action[a] = by_action.get(a, 0) + 1
        by_admin[u] = by_admin.get(u, 0) + 1
    return {
        "total":     len(rows),
        "by_action": by_action,
        "by_admin":  by_admin,
    }


def fetch_online_admins(*, stale_minutes: int = 10) -> list[dict]:
    """
    Admins considered "online": a non-revoked, non-expired session whose
    last_seen_at is within stale_minutes. Derived purely from admin.admin_sessions
    joined to admins — no extra heartbeat mechanism needed.

    Returns [{admin_id, username, display_name, last_seen_at, ip_address}], most
    recently active first.
    """
    from datetime import datetime, timezone, timedelta

    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=stale_minutes)).isoformat()

    sessions = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table("admin_sessions")
        .select("admin_id, last_seen_at, ip_address, expires_at, revoked_at")
        .gte("last_seen_at", cutoff)
        .is_("revoked_at", "null")
        .order("last_seen_at", desc=True)
        .execute()
        .data or []
    )
    # Collapse to the most recent live session per admin.
    now_iso = datetime.now(timezone.utc).isoformat()
    per_admin: dict[str, dict] = {}
    for s in sessions:
        if s.get("expires_at") and s["expires_at"] < now_iso:
            continue  # expired
        aid = s.get("admin_id")
        if aid is None or aid in per_admin:
            continue
        per_admin[aid] = s

    if not per_admin:
        return []

    admins = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table("admins")
        .select("admin_id, username, display_name")
        .in_("admin_id", list(per_admin.keys()))
        .execute()
        .data or []
    )
    admin_map = {a["admin_id"]: a for a in admins}

    out: list[dict] = []
    for aid, s in per_admin.items():
        a = admin_map.get(aid, {})
        out.append({
            "admin_id":     aid,
            "username":     a.get("username"),
            "display_name": a.get("display_name"),
            "last_seen_at": s.get("last_seen_at"),
            "ip_address":   s.get("ip_address"),
        })
    out.sort(key=lambda r: r.get("last_seen_at") or "", reverse=True)
    return out


# ===========================================================================
# DASHBOARD 3 - Gemini usage  (B2)  (Field Marshal only)
# ===========================================================================
# Reads pipeline.gemini_call_log (one row per Gemini API ATTEMPT, written fire-
# and-forget by gemini_client._retry_with_backoff). All INR figures are estimates
# from app.config.gemini_cost_model - indicative, not billing-grade.
#
# Aggregation is done in Python over bounded selects. The call log is one row per
# attempt; at pipeline scale (thousands/day) this is cheap. If volume grows,
# replace fetch_gemini_metrics / fetch_gemini_summary with a single time_bucket
# GROUP BY RPC - the API contract stays the same.

_GEMINI_TABLE = "gemini_call_log"

# Columns selected for the raw log + aggregations. Kept in one place so the log
# view and the metrics reader stay in sync.
_GEMINI_COLS = (
    "call_log_id, call_group_id, attempt_number, called_at, model, label, "
    "outcome, latency_ms, prompt_tokens, output_tokens, error_code, "
    "quota_metric, retry_delay_s"
)


def fetch_gemini_calls(
    *,
    outcome: str | None = None,
    model: str | None = None,
    label: str | None = None,
    before: str | None = None,   # ISO cursor on called_at
    limit: int = 100,
) -> list[dict]:
    """
    Paginated raw call log, newest first. Filterable by outcome / model / label.
    `before` is a simple cursor (pass the called_at of the last row seen). Each
    row is enriched with a computed est_cost_inr so the table can show INR per call.
    """
    from app.config.gemini_cost_model import cost_inr_for_call

    q = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_GEMINI_TABLE)
        .select(_GEMINI_COLS + ", raw_error")
        .order("called_at", desc=True)
        .limit(limit)
    )
    if outcome:
        q = q.eq("outcome", outcome)
    if model:
        q = q.eq("model", model)
    if label:
        q = q.eq("label", label)
    if before:
        q = q.lt("called_at", before)

    rows = q.execute().data or []
    for r in rows:
        r["est_cost_inr"] = cost_inr_for_call(
            model=r.get("model"),
            prompt_tokens=r.get("prompt_tokens"),
            output_tokens=r.get("output_tokens"),
            label=r.get("label"),
        )
    return rows


def _fetch_gemini_window(since_iso: str, cap: int = 20000) -> list[dict]:
    """
    Pull all call-log rows since `since_iso` (bounded by `cap`), newest first.
    Shared by the metrics + summary readers. cap guards against an unbounded
    select if the window is huge; at pipeline scale a 24h window is well under it.
    """
    return (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_GEMINI_TABLE)
        .select(_GEMINI_COLS)
        .gte("called_at", since_iso)
        .order("called_at", desc=True)
        .limit(cap)
        .execute()
        .data or []
    )


def _percentile(sorted_vals: list[int], pct: float) -> int | None:
    """Nearest-rank percentile over a pre-sorted ascending list. None if empty."""
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    k = max(0, min(len(sorted_vals) - 1, int(round((pct / 100.0) * (len(sorted_vals) - 1)))))
    return sorted_vals[k]


def fetch_gemini_metrics(*, since_iso: str, bucket_minutes: int = 60) -> dict:
    """
    Time-bucketed metrics over [since_iso, now): per-bucket call count, token
    totals, INR cost, and latency percentiles; plus outcome and per-model rollups
    over the whole window. Powers the dashboard's time-series charts.

    Buckets are aligned to bucket_minutes from since_iso. Empty buckets are still
    emitted (count 0) so the chart has a continuous x-axis.
    """
    from datetime import datetime, timezone, timedelta
    from app.config.gemini_cost_model import cost_inr_for_call

    rows = _fetch_gemini_window(since_iso)

    def _parse(ts: str) -> datetime:
        return datetime.fromisoformat(str(ts).replace("Z", "+00:00"))

    since_dt = _parse(since_iso)
    now_dt = datetime.now(timezone.utc)
    bucket = timedelta(minutes=bucket_minutes)

    # Pre-seed every bucket so gaps render as zeros.
    buckets: dict[str, dict] = {}
    cursor = since_dt
    while cursor < now_dt + bucket:
        key = cursor.isoformat()
        buckets[key] = {
            "bucket_start": key, "calls": 0, "prompt_tokens": 0,
            "output_tokens": 0, "cost_inr": 0.0, "_latencies": [],
            "success": 0, "rate_limit": 0, "transient": 0, "non_retryable": 0,
        }
        cursor += bucket

    by_outcome: dict[str, int] = {}
    by_model: dict[str, dict] = {}

    for r in rows:
        ts = _parse(r["called_at"])
        offset = int((ts - since_dt).total_seconds() // (bucket_minutes * 60))
        bkey = (since_dt + offset * bucket).isoformat()
        b = buckets.get(bkey)
        if b is None:
            continue

        outcome = r.get("outcome") or "unknown"
        pt = r.get("prompt_tokens") or 0
        ot = r.get("output_tokens") or 0
        cost = cost_inr_for_call(
            model=r.get("model"), prompt_tokens=pt, output_tokens=ot, label=r.get("label"),
        )

        b["calls"] += 1
        b["prompt_tokens"] += pt
        b["output_tokens"] += ot
        b["cost_inr"] = round(b["cost_inr"] + cost, 4)
        if r.get("latency_ms") is not None:
            b["_latencies"].append(r["latency_ms"])
        if outcome in b:
            b[outcome] += 1

        by_outcome[outcome] = by_outcome.get(outcome, 0) + 1

        m = r.get("model") or "unknown"
        mm = by_model.setdefault(m, {
            "model": m, "calls": 0, "prompt_tokens": 0, "output_tokens": 0, "cost_inr": 0.0,
        })
        mm["calls"] += 1
        mm["prompt_tokens"] += pt
        mm["output_tokens"] += ot
        mm["cost_inr"] = round(mm["cost_inr"] + cost, 4)

    series: list[dict] = []
    for key in sorted(buckets.keys()):
        b = buckets[key]
        lat = sorted(b.pop("_latencies"))
        b["latency_p50"] = _percentile(lat, 50)
        b["latency_p95"] = _percentile(lat, 95)
        b["latency_p99"] = _percentile(lat, 99)
        series.append(b)

    return {
        "since": since_iso,
        "bucket_minutes": bucket_minutes,
        "series": series,
        "by_outcome": by_outcome,
        "by_model": sorted(by_model.values(), key=lambda x: x["calls"], reverse=True),
        "total_calls": len(rows),
    }


def fetch_gemini_summary(*, since_iso: str) -> dict:
    """
    Headline totals since `since_iso` (typically start of today): total calls,
    token totals, estimated INR cost, retry rate, and outcome breakdown. Powers
    the dashboard's headline cards.

    retry_rate = fraction of calls that were a retry (attempt_number > 1). A high
    retry rate signals rate-limiting / overload.
    """
    from app.config.gemini_cost_model import cost_inr_for_call, rate_table_inr

    rows = _fetch_gemini_window(since_iso)

    total_calls = len(rows)
    prompt_tokens = 0
    output_tokens = 0
    cost_inr = 0.0
    retries = 0
    by_outcome: dict[str, int] = {}
    latencies: list[int] = []
    distinct_groups: set[str] = set()

    for r in rows:
        pt = r.get("prompt_tokens") or 0
        ot = r.get("output_tokens") or 0
        prompt_tokens += pt
        output_tokens += ot
        cost_inr += cost_inr_for_call(
            model=r.get("model"), prompt_tokens=pt, output_tokens=ot, label=r.get("label"),
        )
        if (r.get("attempt_number") or 1) > 1:
            retries += 1
        outcome = r.get("outcome") or "unknown"
        by_outcome[outcome] = by_outcome.get(outcome, 0) + 1
        if r.get("latency_ms") is not None:
            latencies.append(r["latency_ms"])
        if r.get("call_group_id"):
            distinct_groups.add(r["call_group_id"])

    latencies.sort()
    return {
        "since": since_iso,
        "total_calls": total_calls,
        "distinct_calls": len(distinct_groups),
        "prompt_tokens": prompt_tokens,
        "output_tokens": output_tokens,
        "total_tokens": prompt_tokens + output_tokens,
        "est_cost_inr": round(cost_inr, 2),
        "retry_count": retries,
        "retry_rate": round(retries / total_calls, 4) if total_calls else 0.0,
        "by_outcome": by_outcome,
        "latency_p50": _percentile(latencies, 50),
        "latency_p95": _percentile(latencies, 95),
        "latency_p99": _percentile(latencies, 99),
        "rate_table": rate_table_inr(),
    }


def fetch_gemini_models() -> list[str]:
    """Distinct model strings present in the call log, for the filter dropdown."""
    rows = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_GEMINI_TABLE)
        .select("model")
        .limit(5000)
        .execute()
        .data or []
    )
    seen: dict[str, None] = {}
    for r in rows:
        m = (r.get("model") or "").strip()
        if m:
            seen.setdefault(m, None)
    return sorted(seen.keys())


# ===========================================================================
# DASHBOARD 4 - YouTube Data API keys  (B3)  (Field Marshal only)
# ===========================================================================
# Live per-key rotation state comes from youtube_key_manager.status_snapshot()
# (the API layer passes it in). Historical spend is ESTIMATED from
# pipeline.youtube_search_log: search.list costs 100 units per channel queried,
# so estimated_units = 100 * channels_searched for each successful search row.
#
# IMPORTANT HONESTY NOTE: youtube_search_log does NOT record WHICH key served a
# search, and the key manager tracks only exhaustion (not units spent). So spend
# is POOL-WIDE and ESTIMATED, not per-key actuals. The dashboard labels it as
# such. True per-key attribution would require threading the key suffix into the
# search log at write time (a larger change, noted for a future item).

_YT_SEARCH_LOG = "youtube_search_log"
_YT_UNITS_PER_SEARCH_LIST = 100   # YouTube Data API v3: search.list = 100 units
_YT_DAILY_UNITS_PER_KEY = 10000   # default per-key daily quota


def fetch_youtube_spend(*, days: int = 7) -> dict:
    """
    Estimated pool-wide YouTube Data API unit spend over the last `days`, plus a
    per-day breakdown for a sparkline and a today total. Units are estimated as
    100 * channels_searched per search row (search.list pricing).

    Returns {
      today_units, window_units, per_day: [{date, units, searches, ...}],
      searches_total, est_note
    }
    """
    from datetime import datetime, timezone, timedelta

    since = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    rows = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_YT_SEARCH_LOG)
        .select("searched_at, videos_found, channels_searched, search_status")
        .gte("searched_at", since)
        .order("searched_at", desc=True)
        .limit(20000)
        .execute()
        .data or []
    )

    def _day(ts: str) -> str:
        return str(ts)[:10]

    today = datetime.now(timezone.utc).date().isoformat()
    per_day: dict[str, dict] = {}
    today_units = 0
    window_units = 0

    for r in rows:
        ch = r.get("channels_searched") or 0
        # A failed search still costs units if it hit the API; treat any non-zero
        # channels_searched as billable. success_zero also cost units.
        units = _YT_UNITS_PER_SEARCH_LIST * ch
        d = _day(r.get("searched_at") or "")
        pd = per_day.setdefault(d, {"date": d, "units": 0, "searches": 0,
                                    "videos_found": 0})
        pd["units"] += units
        pd["searches"] += 1
        pd["videos_found"] += r.get("videos_found") or 0
        window_units += units
        if d == today:
            today_units += units

    series = [per_day[k] for k in sorted(per_day.keys())]
    return {
        "today_units": today_units,
        "window_units": window_units,
        "searches_total": len(rows),
        "per_day": series,
        "days": days,
        "units_per_search_list": _YT_UNITS_PER_SEARCH_LIST,
        "daily_units_per_key": _YT_DAILY_UNITS_PER_KEY,
        "est_note": (
            "Pool-wide estimate: 100 units x channels_searched per search. "
            "youtube_search_log does not record which key served each search, "
            "so units cannot be attributed to a specific key."
        ),
    }


# ===========================================================================
# DASHBOARD 5 - Proxy usage  (B4)  (Field Marshal only)
# ===========================================================================
# Reads pipeline.proxy_usage_log (one row per transcript-fetch attempt, written
# fire-and-forget by youtube_transcript_client). Powers request counts,
# success/failure rates, and sticky-session reuse.

_PROXY_TABLE = "proxy_usage_log"


def fetch_proxy_summary(*, hours: int = 24) -> dict:
    """
    Proxy usage headline over the last `hours`: total attempts, success/failure
    split, success rate, distinct sticky sessions and reuse ratio, latency
    percentiles, and an outcome breakdown.
    """
    from datetime import datetime, timezone, timedelta

    since = (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()
    rows = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_PROXY_TABLE)
        .select("outcome, error_class, latency_ms, session_id, requested_at, proxy_enabled")
        .gte("requested_at", since)
        .order("requested_at", desc=True)
        .limit(20000)
        .execute()
        .data or []
    )

    total = len(rows)
    by_outcome: dict[str, int] = {}
    by_error: dict[str, int] = {}
    latencies: list[int] = []
    sessions: dict[str, int] = {}
    for r in rows:
        o = r.get("outcome") or "unknown"
        by_outcome[o] = by_outcome.get(o, 0) + 1
        ec = r.get("error_class")
        if ec:
            by_error[ec] = by_error.get(ec, 0) + 1
        if r.get("latency_ms") is not None:
            latencies.append(r["latency_ms"])
        sid = r.get("session_id")
        if sid:
            sessions[sid] = sessions.get(sid, 0) + 1

    success = by_outcome.get("success", 0)
    # Denominator for success rate excludes content_failure (not a proxy fault).
    proxy_attempts = total - by_outcome.get("content_failure", 0)
    latencies.sort()
    distinct_sessions = len(sessions)
    reuse_ratio = round(total / distinct_sessions, 2) if distinct_sessions else 0.0

    return {
        "hours": hours,
        "total_attempts": total,
        "success": success,
        "success_rate": round(success / proxy_attempts, 4) if proxy_attempts else 0.0,
        "by_outcome": by_outcome,
        "by_error": by_error,
        "distinct_sessions": distinct_sessions,
        "session_reuse_ratio": reuse_ratio,   # attempts per sticky session
        "latency_p50": _percentile(latencies, 50),
        "latency_p95": _percentile(latencies, 95),
        "latency_p99": _percentile(latencies, 99),
    }


def fetch_proxy_calls(
    *,
    outcome: str | None = None,
    before: str | None = None,
    limit: int = 100,
) -> list[dict]:
    """Paginated raw proxy-usage log, newest first. Cursor on requested_at."""
    q = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_PROXY_TABLE)
        .select("usage_id, requested_at, yt_video_id, proxy_host, session_id, "
                "attempt_number, outcome, error_class, latency_ms, language_code, "
                "is_auto, proxy_enabled")
        .order("requested_at", desc=True)
        .limit(limit)
    )
    if outcome:
        q = q.eq("outcome", outcome)
    if before:
        q = q.lt("requested_at", before)
    return q.execute().data or []


# ===========================================================================
# DASHBOARD 6 - Pipeline runs  (B5)  (any admin)
# ===========================================================================
# Run-centric view of pipeline_runs (distinct from A1's phone-centric grid).
# Each row is one phone moving through one run_type (scrape/run_a/.../embed),
# with its current stage, elapsed time, progress counts, and outcome. Enriched
# with brand/model from phone_lifecycle.

_RUNS_TABLE = "pipeline_runs"


def fetch_pipeline_runs(
    *,
    status: str | None = None,
    run_type: str | None = None,
    active_only: bool = False,
    before: str | None = None,   # ISO cursor on started_at
    limit: int = 100,
) -> list[dict]:
    """
    Recent pipeline runs, newest first. Filter by status / run_type, or
    active_only (running|pending). Each row is enriched with brand/model_name
    (resolved from phone_lifecycle) and an elapsed_seconds field.
    """
    from datetime import datetime, timezone

    q = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_RUNS_TABLE)
        .select(
            "run_id, url_registry_id, phone_id, run_type, status, current_stage, "
            "current_step, total_items, processed_items, failed_items, error_summary, "
            "started_at, updated_at, completed_at"
        )
        .order("started_at", desc=True)
        .limit(limit)
    )
    if active_only:
        q = q.in_("status", ["running", "pending"])
    elif status:
        q = q.eq("status", status)
    if run_type:
        q = q.eq("run_type", run_type)
    if before:
        q = q.lt("started_at", before)
    rows = q.execute().data or []

    # Resolve brand/model for the phones in this page (one batched query).
    phone_ids = sorted({r["phone_id"] for r in rows if r.get("phone_id") is not None})
    names: dict[int, dict] = {}
    if phone_ids:
        plrows = (
            get_client()
            .schema(_PIPE_SCHEMA)
            .table(_LIFECYCLE_TABLE)
            .select("phone_id, brand, model_name")
            .in_("phone_id", phone_ids)
            .execute()
            .data or []
        )
        names = {p["phone_id"]: p for p in plrows}

    def _parse(ts):
        try:
            return datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        except Exception:
            return None

    now = datetime.now(timezone.utc)
    for r in rows:
        p = names.get(r.get("phone_id"), {})
        r["brand"] = p.get("brand")
        r["model_name"] = p.get("model_name")
        start = _parse(r.get("started_at"))
        end = _parse(r.get("completed_at")) or (now if r.get("status") in ("running", "pending") else _parse(r.get("updated_at")))
        r["elapsed_seconds"] = int((end - start).total_seconds()) if (start and end) else None
    return rows


def fetch_pipeline_runs_summary(*, hours: int = 24) -> dict:
    """
    Counts of runs by status and by run_type over the last `hours`, plus the
    count currently active (running|pending) regardless of window. Powers the
    runs dashboard's summary strip.
    """
    from datetime import datetime, timezone, timedelta

    since = (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()
    rows = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_RUNS_TABLE)
        .select("status, run_type, started_at")
        .gte("started_at", since)
        .limit(20000)
        .execute()
        .data or []
    )
    by_status: dict[str, int] = {}
    by_type: dict[str, int] = {}
    for r in rows:
        s = r.get("status") or "unknown"
        t = r.get("run_type") or "unknown"
        by_status[s] = by_status.get(s, 0) + 1
        by_type[t] = by_type.get(t, 0) + 1

    active = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_RUNS_TABLE)
        .select("run_id", count="exact")
        .in_("status", ["running", "pending"])
        .execute()
    )
    active_count = active.count if active.count is not None else len(active.data or [])

    return {
        "hours": hours,
        "total": len(rows),
        "active": active_count,
        "by_status": by_status,
        "by_run_type": by_type,
    }


# ===========================================================================
# B6 - Per-phone stage timeline (drill-in)
# ===========================================================================
# Every per-stage run-audit table carries phone_id + status + started_at +
# finished_at + error_message, so the full timeline for a phone is the union of
# its rows across those tables plus pipeline_runs, ordered chronologically.

# (audit_table, stage_label, id_column, extra_cols) for the stage timeline union.
_STAGE_AUDIT_SOURCES = [
    ("spec_extraction_runs",       "run_a",     "extraction_run_id",  ["input_token_count", "output_token_count"]),
    ("experience_extraction_runs", "run_b",     "exp_run_id",         ["input_token_count", "output_token_count"]),
    ("normalization_runs",         "normalize", "normalization_run_id", []),
    ("enrichment_runs",            "enrich",    "enrichment_run_id",  []),
    ("db_commit_runs",             "commit",    "commit_run_id",      []),
]


def fetch_phone_timeline(phone_id: int) -> dict:
    """
    Full stage-by-stage timeline for one phone: every per-stage audit run
    (Run A/B, normalize, enrich, commit) plus the pipeline_runs rows, each with
    started_at, finished_at, a computed duration_seconds, status, and any error.
    Ordered oldest-first so the frontend can render a top-to-bottom timeline.

    Returns { phone: {...identity...}, events: [ {stage, source, status,
              started_at, finished_at, duration_seconds, error, tokens} ] }.
    """
    from datetime import datetime

    phone = get_phone_row(phone_id)

    def _parse(ts):
        try:
            return datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        except Exception:
            return None

    def _dur(a, b):
        pa, pb = _parse(a), _parse(b)
        return int((pb - pa).total_seconds()) if (pa and pb) else None

    events: list[dict] = []

    # Per-stage audit runs.
    for table, stage, id_col, extra in _STAGE_AUDIT_SOURCES:
        cols = [id_col, "status", "started_at", "finished_at", "error_message"] + extra
        try:
            rows = (
                get_client()
                .schema(_PIPE_SCHEMA)
                .table(table)
                .select(", ".join(cols))
                .eq("phone_id", phone_id)
                .order("started_at", desc=False)
                .execute()
                .data or []
            )
        except Exception as exc:  # noqa: BLE001 — one bad table must not sink the timeline
            logger.debug("fetch_phone_timeline: %s read failed: %s", table, exc)
            rows = []
        for r in rows:
            tok_in = r.get("input_token_count")
            tok_out = r.get("output_token_count")
            events.append({
                "stage": stage,
                "source": table,
                "run_id": r.get(id_col),
                "status": r.get("status"),
                "started_at": r.get("started_at"),
                "finished_at": r.get("finished_at"),
                "duration_seconds": _dur(r.get("started_at"), r.get("finished_at")),
                "error": r.get("error_message"),
                "tokens": ((tok_in or 0) + (tok_out or 0)) if (tok_in is not None or tok_out is not None) else None,
            })

    # pipeline_runs (covers youtube_fetch + coarse run rows the audit tables miss).
    try:
        pruns = (
            get_client()
            .schema(_PIPE_SCHEMA)
            .table(_RUNS_TABLE)
            .select("run_id, run_type, status, current_stage, started_at, "
                    "completed_at, error_summary, processed_items, total_items, failed_items")
            .eq("phone_id", phone_id)
            .order("started_at", desc=False)
            .execute()
            .data or []
        )
    except Exception:
        pruns = []
    for r in pruns:
        events.append({
            "stage": r.get("run_type"),
            "source": "pipeline_runs",
            "run_id": r.get("run_id"),
            "status": r.get("status"),
            "started_at": r.get("started_at"),
            "finished_at": r.get("completed_at"),
            "duration_seconds": _dur(r.get("started_at"), r.get("completed_at")),
            "error": r.get("error_summary"),
            "tokens": None,
            "progress": (
                f"{r.get('processed_items') or 0}/{r.get('total_items')}"
                if r.get("total_items") else None
            ),
        })

    # Chronological order; rows with no start sink to the end.
    events.sort(key=lambda e: (e.get("started_at") or "9999"))

    return {
        "phone": {
            "phone_id": phone_id,
            "brand": (phone or {}).get("brand"),
            "model_name": (phone or {}).get("model_name"),
        } if phone else {"phone_id": phone_id},
        "events": events,
        "count": len(events),
    }


def get_phone_row(phone_id: int) -> dict | None:
    """Minimal phone_lifecycle identity row for the timeline header."""
    rows = (
        get_client()
        .schema(_PIPE_SCHEMA)
        .table(_LIFECYCLE_TABLE)
        .select("phone_id, brand, model_name, model_id")
        .eq("phone_id", phone_id)
        .limit(1)
        .execute()
        .data or []
    )
    return rows[0] if rows else None


# ===========================================================================
# B7 - Presence map (reusable admin online status)
# ===========================================================================

def fetch_presence_map(*, stale_minutes: int = 10) -> dict:
    """
    A reusable {admin_id/username -> last_seen_at + online bool} map so a green
    presence dot can be shown anywhere an admin name appears. Reuses the same
    admin_sessions derivation as fetch_online_admins but returns a lookup keyed
    by both admin_id and username for convenience.
    """
    online = fetch_online_admins(stale_minutes=stale_minutes)
    by_id: dict[str, dict] = {}
    by_username: dict[str, dict] = {}
    for a in online:
        entry = {"online": True, "last_seen_at": a.get("last_seen_at")}
        if a.get("admin_id"):
            by_id[a["admin_id"]] = entry
        if a.get("username"):
            by_username[a["username"]] = entry
    return {
        "stale_minutes": stale_minutes,
        "by_id": by_id,
        "by_username": by_username,
        "online_count": len(online),
    }


# ===========================================================================
# B8 - Alerting: rules CRUD, evaluation, events
# ===========================================================================

_ALERT_RULES = "alert_rules"
_ALERT_EVENTS = "alert_events"

_ALERT_METRIC_LABELS = {
    "gemini_cost_inr_today":   "Gemini cost today (INR)",
    "gemini_retry_rate":       "Gemini retry rate",
    "youtube_units_today":     "YouTube units today (est.)",
    "youtube_keys_exhausted":  "YouTube keys exhausted",
    "proxy_failure_rate":      "Proxy failure rate",
    "runs_failed":             "Failed pipeline runs",
    "run_stuck_minutes":       "Run stuck (minutes)",
}


def fetch_alert_rules() -> list[dict]:
    return (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ALERT_RULES)
        .select("*")
        .order("rule_id", desc=False)
        .execute()
        .data or []
    )


def create_alert_rule(*, metric: str, comparator: str, threshold: float,
                      window_hours: int, severity: str, label: str | None,
                      created_by: str | None) -> dict | None:
    res = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ALERT_RULES)
        .insert({
            "metric": metric, "comparator": comparator, "threshold": threshold,
            "window_hours": window_hours, "severity": severity, "label": label,
            "created_by": created_by,
        })
        .execute()
    )
    return res.data[0] if res.data else None


def update_alert_rule(rule_id: int, patch: dict) -> dict | None:
    from datetime import datetime, timezone
    patch = {**patch, "updated_at": datetime.now(timezone.utc).isoformat()}
    res = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ALERT_RULES)
        .update(patch)
        .eq("rule_id", rule_id)
        .execute()
    )
    return res.data[0] if res.data else None


def delete_alert_rule(rule_id: int) -> bool:
    res = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ALERT_RULES)
        .delete()
        .eq("rule_id", rule_id)
        .execute()
    )
    return bool(res.data)


def fetch_alert_events(*, status: str | None = None, limit: int = 50) -> list[dict]:
    q = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ALERT_EVENTS)
        .select("*")
        .order("fired_at", desc=True)
        .limit(limit)
    )
    if status:
        q = q.eq("status", status)
    return q.execute().data or []


def acknowledge_alert_event(event_id: int, admin_id: str | None) -> dict | None:
    from datetime import datetime, timezone
    res = (
        get_client()
        .schema(_ADMIN_SCHEMA)
        .table(_ALERT_EVENTS)
        .update({
            "status": "acknowledged",
            "acknowledged_at": datetime.now(timezone.utc).isoformat(),
            "acknowledged_by": admin_id,
        })
        .eq("event_id", event_id)
        .execute()
    )
    return res.data[0] if res.data else None


def _compare(value: float, comparator: str, threshold: float) -> bool:
    if comparator == "gt":  return value > threshold
    if comparator == "gte": return value >= threshold
    if comparator == "lt":  return value < threshold
    if comparator == "lte": return value <= threshold
    return False


def _measure_metric(metric: str, window_hours: int, key_snapshot: list[dict] | None) -> float | None:
    """Compute the current value of an alert metric. Returns None if unmeasurable."""
    from datetime import datetime, timezone, timedelta

    if metric == "gemini_cost_inr_today":
        start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).isoformat()
        return float(fetch_gemini_summary(since_iso=start).get("est_cost_inr") or 0.0)

    if metric == "gemini_retry_rate":
        since = (datetime.now(timezone.utc) - timedelta(hours=window_hours)).isoformat()
        return float(fetch_gemini_summary(since_iso=since).get("retry_rate") or 0.0)

    if metric == "youtube_units_today":
        return float(fetch_youtube_spend(days=1).get("today_units") or 0)

    if metric == "youtube_keys_exhausted":
        if key_snapshot is None:
            return None
        return float(sum(1 for k in key_snapshot if not k.get("usable")))

    if metric == "proxy_failure_rate":
        s = fetch_proxy_summary(hours=window_hours)
        total = s.get("total_attempts") or 0
        if total == 0:
            return 0.0
        transient = (s.get("by_outcome") or {}).get("transient_error", 0)
        return round(transient / total, 4)

    if metric == "runs_failed":
        since = (datetime.now(timezone.utc) - timedelta(hours=window_hours)).isoformat()
        rows = (
            get_client().schema(_PIPE_SCHEMA).table(_RUNS_TABLE)
            .select("run_id", count="exact")
            .eq("status", "failed").gte("started_at", since).execute()
        )
        return float(rows.count if rows.count is not None else len(rows.data or []))

    if metric == "run_stuck_minutes":
        # Longest-running active run's elapsed minutes (max over running|pending).
        rows = (
            get_client().schema(_PIPE_SCHEMA).table(_RUNS_TABLE)
            .select("started_at, status")
            .in_("status", ["running", "pending"]).execute()
            .data or []
        )
        now = datetime.now(timezone.utc)
        worst = 0.0
        for r in rows:
            try:
                st = datetime.fromisoformat(str(r["started_at"]).replace("Z", "+00:00"))
                worst = max(worst, (now - st).total_seconds() / 60.0)
            except Exception:
                continue
        return round(worst, 1)

    return None


def evaluate_alert_rules(key_snapshot: list[dict] | None = None) -> dict:
    """
    On-read evaluator (v1). For each ENABLED rule, measure its metric and compare
    to the threshold. Breaching rules upsert an OPEN event (the partial unique
    index keeps it to one per rule); non-breaching rules auto-resolve any open
    event (delete it) so the bell clears when a condition recovers.

    key_snapshot: pass youtube_key_manager.status_snapshot() from the API layer
    so the youtube_keys_exhausted metric can be measured without importing the
    manager here.

    Returns { evaluated, breaching, open_events }.
    """
    from datetime import datetime, timezone

    rules = [r for r in fetch_alert_rules() if r.get("enabled")]
    breaching = 0
    client = get_client()

    for rule in rules:
        metric = rule["metric"]
        value = _measure_metric(metric, rule.get("window_hours") or 24, key_snapshot)
        if value is None:
            continue
        is_breach = _compare(value, rule.get("comparator") or "gt", float(rule["threshold"]))

        if is_breach:
            breaching += 1
            msg = (
                f"{_ALERT_METRIC_LABELS.get(metric, metric)} is {value} "
                f"({rule.get('comparator')} {rule['threshold']})"
            )
            # Upsert: if an open event exists for this rule, refresh it; else insert.
            existing = (
                client.schema(_ADMIN_SCHEMA).table(_ALERT_EVENTS)
                .select("event_id").eq("rule_id", rule["rule_id"]).eq("status", "open")
                .limit(1).execute().data or []
            )
            payload = {
                "rule_id": rule["rule_id"], "metric": metric, "severity": rule["severity"],
                "observed_value": value, "threshold": float(rule["threshold"]),
                "message": msg,
            }
            try:
                if existing:
                    client.schema(_ADMIN_SCHEMA).table(_ALERT_EVENTS).update(
                        {**payload, "fired_at": datetime.now(timezone.utc).isoformat()}
                    ).eq("event_id", existing[0]["event_id"]).execute()
                else:
                    client.schema(_ADMIN_SCHEMA).table(_ALERT_EVENTS).insert(payload).execute()
            except Exception as exc:  # noqa: BLE001
                logger.debug("evaluate_alert_rules: event upsert failed: %s", exc)
        else:
            # Auto-resolve: clear any open event for a recovered rule.
            try:
                client.schema(_ADMIN_SCHEMA).table(_ALERT_EVENTS).delete().eq(
                    "rule_id", rule["rule_id"]
                ).eq("status", "open").execute()
            except Exception:
                pass

    open_events = fetch_alert_events(status="open", limit=50)
    return {"evaluated": len(rules), "breaching": breaching, "open_events": open_events}


# ===========================================================================
# B9 - Historical trends (time-bucketed)
# ===========================================================================

def fetch_trends(*, days: int = 30) -> dict:
    """
    Daily historical trends over the last `days`:
      commits_per_day     - phones committed (from db_commit_runs status=completed)
      runs_per_day        - pipeline runs started, split completed/failed
      gemini_cost_per_day - estimated INR from gemini_call_log
      extraction_success  - Run A/B success rate per day

    Aggregated in Python over bounded selects, keyed by UTC date. Empty days are
    filled with zeros so the charts have a continuous axis.
    """
    from datetime import datetime, timezone, timedelta
    from app.config.gemini_cost_model import cost_inr_for_call

    now = datetime.now(timezone.utc)
    since = (now - timedelta(days=days)).isoformat()

    def _day(ts) -> str:
        return str(ts)[:10]

    # Pre-seed every day.
    day_keys: list[str] = []
    cur = (now - timedelta(days=days)).date()
    end = now.date()
    while cur <= end:
        day_keys.append(cur.isoformat())
        cur += timedelta(days=1)

    commits = {d: 0 for d in day_keys}
    runs = {d: {"completed": 0, "failed": 0, "other": 0} for d in day_keys}
    cost = {d: 0.0 for d in day_keys}
    extraction = {d: {"ok": 0, "fail": 0} for d in day_keys}

    # commits/day
    for r in (get_client().schema(_PIPE_SCHEMA).table("db_commit_runs")
              .select("finished_at, status").gte("finished_at", since)
              .limit(20000).execute().data or []):
        if r.get("status") == "completed":
            d = _day(r.get("finished_at"))
            if d in commits:
                commits[d] += 1

    # runs/day
    for r in (get_client().schema(_PIPE_SCHEMA).table(_RUNS_TABLE)
              .select("started_at, status").gte("started_at", since)
              .limit(20000).execute().data or []):
        d = _day(r.get("started_at"))
        if d in runs:
            st = r.get("status")
            if st == "completed":  runs[d]["completed"] += 1
            elif st == "failed":   runs[d]["failed"] += 1
            else:                  runs[d]["other"] += 1

    # gemini cost/day
    for r in (get_client().schema(_PIPE_SCHEMA).table(_GEMINI_TABLE)
              .select("called_at, model, prompt_tokens, output_tokens, label")
              .gte("called_at", since).limit(50000).execute().data or []):
        d = _day(r.get("called_at"))
        if d in cost:
            cost[d] = round(cost[d] + cost_inr_for_call(
                model=r.get("model"), prompt_tokens=r.get("prompt_tokens"),
                output_tokens=r.get("output_tokens"), label=r.get("label"),
            ), 4)

    # extraction success/day (Run A + Run B combined)
    for table in ("spec_extraction_runs", "experience_extraction_runs"):
        for r in (get_client().schema(_PIPE_SCHEMA).table(table)
                  .select("started_at, status").gte("started_at", since)
                  .limit(20000).execute().data or []):
            d = _day(r.get("started_at"))
            if d in extraction:
                if r.get("status") == "completed": extraction[d]["ok"] += 1
                elif r.get("status") == "failed":  extraction[d]["fail"] += 1

    series = []
    for d in day_keys:
        ex = extraction[d]
        ex_total = ex["ok"] + ex["fail"]
        series.append({
            "date": d,
            "commits": commits[d],
            "runs_completed": runs[d]["completed"],
            "runs_failed": runs[d]["failed"],
            "runs_other": runs[d]["other"],
            "gemini_cost_inr": cost[d],
            "extraction_ok": ex["ok"],
            "extraction_fail": ex["fail"],
            "extraction_success_rate": round(ex["ok"] / ex_total, 4) if ex_total else None,
        })

    return {
        "days": days,
        "series": series,
        "totals": {
            "commits": sum(commits.values()),
            "runs": sum(v["completed"] + v["failed"] + v["other"] for v in runs.values()),
            "gemini_cost_inr": round(sum(cost.values()), 2),
        },
    }
