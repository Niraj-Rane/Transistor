"""
Monitoring API — admin dashboards.

PREFIX: /admin/monitoring

Serves the two admin monitoring dashboards:

  Phone Status
    GET /admin/monitoring/phones          — per-phone lifecycle grid (+ live stage, last action)
    GET /admin/monitoring/phones/counts   — per-track value tallies (summary strip)
    GET /admin/monitoring/phones/brands   — distinct brands for the filter dropdown

  Admin Action History
    GET /admin/monitoring/activity         — the admin action timeline (filter + paginate)
    GET /admin/monitoring/activity/summary — counts by action / by admin over a window
    GET /admin/monitoring/online           — admins currently online (from sessions)

Auth:
  Phone Status is available to any admin (level 0 or 1) — it's operational.
  Admin Action History + online view are Field-Marshal-only (level 0): who did
  what, and who is currently logged in, is sensitive oversight data.

The router is mounted under require_admin at the app level (see main.py); the
leader-only routes add require_leader as an extra per-route dependency.
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, Query, HTTPException
from pydantic import BaseModel

from app.core.auth_deps import require_leader, get_current_admin
from app.core.cached_aggregate import cached_aggregate
from app.repositories import monitoring_repository as repo
from app.repositories import user_analytics_repository as user_repo

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/monitoring", tags=["monitoring"])


# ===========================================================================
# DASHBOARD 1 — Phone Status  (any admin)
# ===========================================================================

@router.get("/phones")
async def get_phone_status(
    brand:  str | None = Query(None, description="Exact brand filter"),
    search: str | None = Query(None, description="Substring match on model_name"),
    limit:  int = Query(500, ge=1, le=1000),
    offset: int = Query(0, ge=0),
):
    """
    Per-phone lifecycle grid. Each row carries all ten+one tracks, plus two
    enrichments computed here:
      live_stage  — the current non-terminal pipeline_runs stage, if the phone
                    is mid-pipeline right now.
      last_action — the most recent admin action on this phone.
    """
    rows = await asyncio.to_thread(
        repo.fetch_phone_status_rows,
        brand=brand, search=search, limit=limit, offset=offset,
    )

    phone_ids = [r["phone_id"] for r in rows if r.get("phone_id") is not None]

    live_stages, last_actions = await asyncio.gather(
        asyncio.to_thread(repo.fetch_live_stages_for_phones, phone_ids),
        asyncio.to_thread(repo.fetch_last_action_for_phones, phone_ids),
    )

    for r in rows:
        pid = r.get("phone_id")
        r["live_stage"]  = live_stages.get(pid)
        r["last_action"] = last_actions.get(pid)

    return {
        "phones": rows,
        "count":  len(rows),
        "offset": offset,
        "tracks": repo.LIFECYCLE_TRACKS,
    }


@router.get("/phones/counts")
async def get_phone_status_counts():
    """Per-track value tallies across all phones (dashboard summary strip)."""
    counts = await asyncio.to_thread(repo.fetch_phone_status_counts)
    return {"counts": counts, "tracks": repo.LIFECYCLE_TRACKS}


@router.get("/phones/brands")
async def get_phone_brands():
    """Distinct brand names present in phone_lifecycle, for the filter dropdown."""
    brands = await asyncio.to_thread(repo.fetch_distinct_brands)
    return {"brands": brands}


# ===========================================================================
# DASHBOARD 2 — Admin Action History  (Field Marshal only)
# ===========================================================================

@router.get("/activity", dependencies=[Depends(require_leader)])
async def get_activity_log(
    admin_id:    str | None = Query(None),
    action_type: str | None = Query(None),
    phone_id:    int | None = Query(None),
    before:      str | None = Query(None, description="ISO timestamp cursor (created_at of last row)"),
    limit:       int = Query(100, ge=1, le=500),
):
    """
    The admin action timeline, newest first. Filter by admin, action type, or
    phone; paginate with `before` (the created_at of the last row you saw).
    """
    rows = await asyncio.to_thread(
        repo.fetch_activity_log,
        admin_id=admin_id, action_type=action_type,
        phone_id=phone_id, before=before, limit=limit,
    )
    next_cursor = rows[-1]["created_at"] if len(rows) == limit else None
    return {"activity": rows, "count": len(rows), "next_cursor": next_cursor}


@router.get("/activity/summary", dependencies=[Depends(require_leader)])
async def get_activity_summary(
    since: str | None = Query(None, description="ISO timestamp lower bound (e.g. last 24h)"),
):
    """Counts by action_type and by admin over an optional time window."""
    summary = await asyncio.to_thread(repo.fetch_activity_summary, since=since)
    return summary


@router.get("/online", dependencies=[Depends(require_leader)])
async def get_online_admins(
    stale_minutes: int = Query(10, ge=1, le=120),
):
    """
    Admins currently online — a live, non-revoked, non-expired session with
    last_seen_at within `stale_minutes`. Derived from admin_sessions.
    """
    admins = await asyncio.to_thread(repo.fetch_online_admins, stale_minutes=stale_minutes)
    return {"online": admins, "count": len(admins), "stale_minutes": stale_minutes}


# ===========================================================================
# DASHBOARD 3 - Gemini usage  (B2)  (Field Marshal only)
# ===========================================================================
# Cost + token + rate-limit oversight of every Gemini API attempt the pipeline
# makes. Sensitive (spend + abuse signal) -> leader-only, like the activity log.
# All INR figures are estimates from app.config.gemini_cost_model.


def _start_of_today_utc_iso() -> str:
    """Midnight UTC today, as an ISO string - default lower bound for summaries."""
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)
    return now.replace(hour=0, minute=0, second=0, microsecond=0).isoformat()


def _since_hours_ago_iso(hours: int) -> str:
    from datetime import datetime, timezone, timedelta
    return (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()


@router.get("/gemini/summary", dependencies=[Depends(require_leader)])
async def get_gemini_summary(
    since: str | None = Query(None, description="ISO lower bound; defaults to start of today UTC"),
):
    """
    Headline Gemini usage since `since` (default: midnight UTC today): total
    calls, tokens, estimated INR spend, retry rate, outcome breakdown, latency
    percentiles, and the editable rate table used for the INR estimates.
    """
    since_iso = since or _start_of_today_utc_iso()
    summary = await asyncio.to_thread(repo.fetch_gemini_summary, since_iso=since_iso)
    return summary


@router.get("/gemini/metrics", dependencies=[Depends(require_leader)])
async def get_gemini_metrics(
    hours:          int = Query(24, ge=1, le=720, description="Look-back window in hours"),
    bucket_minutes: int = Query(60, ge=5, le=1440, description="Time-bucket width"),
):
    """
    Time-bucketed Gemini metrics over the last `hours`: per-bucket calls, tokens,
    INR cost, latency percentiles, and outcome split; plus per-model and per-
    outcome rollups. Powers the dashboard's time-series charts.
    """
    since_iso = _since_hours_ago_iso(hours)
    metrics = await asyncio.to_thread(
        repo.fetch_gemini_metrics, since_iso=since_iso, bucket_minutes=bucket_minutes,
    )
    metrics["hours"] = hours
    return metrics


@router.get("/gemini/calls", dependencies=[Depends(require_leader)])
async def get_gemini_calls(
    outcome: str | None = Query(None, description="success|rate_limit|transient|non_retryable"),
    model:   str | None = Query(None),
    label:   str | None = Query(None),
    before:  str | None = Query(None, description="ISO cursor (called_at of last row seen)"),
    limit:   int = Query(100, ge=1, le=500),
):
    """
    Raw Gemini call log, newest first, filterable + paginated. Each row includes
    a computed est_cost_inr. Paginate with `before` = called_at of the last row.
    """
    rows = await asyncio.to_thread(
        repo.fetch_gemini_calls,
        outcome=outcome, model=model, label=label, before=before, limit=limit,
    )
    next_cursor = rows[-1]["called_at"] if len(rows) == limit else None
    return {"calls": rows, "count": len(rows), "next_cursor": next_cursor}


@router.get("/gemini/models", dependencies=[Depends(require_leader)])
async def get_gemini_models():
    """Distinct model strings in the call log, for the filter dropdown."""
    models = await asyncio.to_thread(repo.fetch_gemini_models)
    return {"models": models}


# ===========================================================================
# DASHBOARD 4 - YouTube Data API keys  (B3)  (Field Marshal only)
# ===========================================================================

@router.get("/youtube-keys", dependencies=[Depends(require_leader)])
async def get_youtube_keys(days: int = Query(7, ge=1, le=90)):
    """
    Live YouTube Data API key-pool state + estimated pool-wide unit spend.

    Live per-key rotation state (slot, last-4 suffix, usable, exhausted_until)
    comes from the in-memory key manager - no secrets exposed. Historical spend
    is an ESTIMATE from youtube_search_log (100 units x channels_searched); it is
    pool-wide, not per-key, because the search log does not record which key
    served each search. The `spend.est_note` field states this in the payload.
    """
    from app.services.youtube_key_manager import youtube_key_manager

    snapshot = youtube_key_manager.status_snapshot()
    spend = await asyncio.to_thread(repo.fetch_youtube_spend, days=days)

    usable = sum(1 for k in snapshot if k["usable"])
    return {
        "total_keys": youtube_key_manager.total_keys,
        "usable_keys": usable,
        "keys": snapshot,
        "pool_daily_units": usable * repo._YT_DAILY_UNITS_PER_KEY,
        "spend": spend,
    }


# ===========================================================================
# DASHBOARD 5 - Proxy usage  (B4)  (Field Marshal only)
# ===========================================================================

@router.get("/proxy/summary", dependencies=[Depends(require_leader)])
async def get_proxy_summary(hours: int = Query(24, ge=1, le=720)):
    """Proxy usage headline over the last `hours`: attempts, success rate,
    sticky-session reuse, latency percentiles, outcome + error breakdown."""
    return await asyncio.to_thread(repo.fetch_proxy_summary, hours=hours)


@router.get("/proxy/calls", dependencies=[Depends(require_leader)])
async def get_proxy_calls(
    outcome: str | None = Query(None, description="success|transient_error|content_failure|disabled"),
    before:  str | None = Query(None, description="ISO cursor (requested_at of last row)"),
    limit:   int = Query(100, ge=1, le=500),
):
    """Raw proxy-usage log, newest first, filterable + paginated."""
    rows = await asyncio.to_thread(
        repo.fetch_proxy_calls, outcome=outcome, before=before, limit=limit,
    )
    next_cursor = rows[-1]["requested_at"] if len(rows) == limit else None
    return {"calls": rows, "count": len(rows), "next_cursor": next_cursor}


# ===========================================================================
# DASHBOARD 6 - Pipeline runs  (B5)  (any admin)
# ===========================================================================

@router.get("/runs")
async def get_pipeline_runs(
    status:      str | None = Query(None, description="completed|failed|partial|running|pending"),
    run_type:    str | None = Query(None, description="scrape|run_a|run_b|youtube_fetch|..."),
    active_only: bool = Query(False, description="Only running|pending runs"),
    before:      str | None = Query(None, description="ISO cursor (started_at of last row)"),
    limit:       int = Query(100, ge=1, le=500),
):
    """
    Run-centric view of the pipeline: each row is one phone moving through one
    run_type, with current stage, elapsed time, progress counts, and outcome.
    Distinct from A1's phone-centric grid. Any admin.
    """
    rows = await asyncio.to_thread(
        repo.fetch_pipeline_runs,
        status=status, run_type=run_type, active_only=active_only,
        before=before, limit=limit,
    )
    next_cursor = rows[-1]["started_at"] if len(rows) == limit else None
    return {"runs": rows, "count": len(rows), "next_cursor": next_cursor}


@router.get("/runs/summary")
async def get_pipeline_runs_summary(hours: int = Query(24, ge=1, le=720)):
    """Counts by status and run_type over the last `hours`, plus active count."""
    return await asyncio.to_thread(repo.fetch_pipeline_runs_summary, hours=hours)


# ===========================================================================
# B6 - Per-phone stage timeline (drill-in)  (any admin)
# ===========================================================================

@router.get("/phones/{phone_id}/timeline")
async def get_phone_timeline(phone_id: int):
    """
    Full stage-by-stage timeline for one phone: every per-stage audit run plus
    pipeline_runs rows, each with start/finish/duration/status/error, oldest
    first. Powers the phone drill-in view.
    """
    return await asyncio.to_thread(repo.fetch_phone_timeline, phone_id)


# ===========================================================================
# B7 - Presence map (reusable admin online status)  (any admin)
# ===========================================================================

@router.get("/presence")
async def get_presence(stale_minutes: int = Query(10, ge=1, le=120)):
    """
    Reusable presence lookup keyed by admin_id AND username, so a green dot can
    be shown next to admin names anywhere they appear (activity feed, runs, etc.).
    """
    return await asyncio.to_thread(repo.fetch_presence_map, stale_minutes=stale_minutes)


# ===========================================================================
# B8 - Alerting: rules CRUD + events + on-read evaluation
# ===========================================================================
# Rules config is leader-only. Events read + the evaluate trigger are any-admin
# (so the navbar bell works for everyone) but only leaders can edit thresholds.

class AlertRuleIn(BaseModel):
    metric: str
    comparator: str = "gt"
    threshold: float
    window_hours: int = 24
    severity: str = "warning"
    label: str | None = None
    enabled: bool = True


class AlertRulePatch(BaseModel):
    metric: str | None = None
    comparator: str | None = None
    threshold: float | None = None
    window_hours: int | None = None
    severity: str | None = None
    label: str | None = None
    enabled: bool | None = None


_ALERT_METRICS = {
    "gemini_cost_inr_today", "gemini_retry_rate", "youtube_units_today",
    "youtube_keys_exhausted", "proxy_failure_rate", "runs_failed", "run_stuck_minutes",
}
_ALERT_COMPARATORS = {"gt", "gte", "lt", "lte"}
_ALERT_SEVERITIES = {"info", "warning", "critical"}


@router.get("/alerts/rules", dependencies=[Depends(require_leader)])
async def list_alert_rules():
    """All alert rules (leader-only config view)."""
    rules = await asyncio.to_thread(repo.fetch_alert_rules)
    return {"rules": rules, "metrics": sorted(_ALERT_METRICS)}


@router.post("/alerts/rules", dependencies=[Depends(require_leader)])
async def create_alert_rule(body: AlertRuleIn, admin: dict = Depends(get_current_admin)):
    """Create a new alert rule."""
    if body.metric not in _ALERT_METRICS:
        raise HTTPException(400, f"Unknown metric. Valid: {sorted(_ALERT_METRICS)}")
    if body.comparator not in _ALERT_COMPARATORS:
        raise HTTPException(400, f"Unknown comparator. Valid: {sorted(_ALERT_COMPARATORS)}")
    if body.severity not in _ALERT_SEVERITIES:
        raise HTTPException(400, f"Unknown severity. Valid: {sorted(_ALERT_SEVERITIES)}")
    rule = await asyncio.to_thread(
        repo.create_alert_rule,
        metric=body.metric, comparator=body.comparator, threshold=body.threshold,
        window_hours=body.window_hours, severity=body.severity, label=body.label,
        created_by=admin["admin_id"],
    )
    # enabled defaults true in DB; honor an explicit false on create.
    if rule and body.enabled is False:
        rule = await asyncio.to_thread(repo.update_alert_rule, rule["rule_id"], {"enabled": False})
    return {"rule": rule}


@router.patch("/alerts/rules/{rule_id}", dependencies=[Depends(require_leader)])
async def patch_alert_rule(rule_id: int, body: AlertRulePatch):
    """Update fields on an alert rule."""
    patch = {k: v for k, v in body.model_dump().items() if v is not None}
    if not patch:
        raise HTTPException(400, "No fields to update.")
    if "metric" in patch and patch["metric"] not in _ALERT_METRICS:
        raise HTTPException(400, "Unknown metric.")
    if "comparator" in patch and patch["comparator"] not in _ALERT_COMPARATORS:
        raise HTTPException(400, "Unknown comparator.")
    if "severity" in patch and patch["severity"] not in _ALERT_SEVERITIES:
        raise HTTPException(400, "Unknown severity.")
    rule = await asyncio.to_thread(repo.update_alert_rule, rule_id, patch)
    if not rule:
        raise HTTPException(404, f"Rule {rule_id} not found.")
    return {"rule": rule}


@router.delete("/alerts/rules/{rule_id}", dependencies=[Depends(require_leader)])
async def delete_alert_rule(rule_id: int):
    """Delete an alert rule (its open events cascade-delete)."""
    ok = await asyncio.to_thread(repo.delete_alert_rule, rule_id)
    if not ok:
        raise HTTPException(404, f"Rule {rule_id} not found.")
    return {"deleted": True, "rule_id": rule_id}


@router.get("/alerts/events")
async def list_alert_events(
    status: str | None = Query(None, description="open|acknowledged"),
    limit: int = Query(50, ge=1, le=200),
):
    """Fired alert events, newest first. Any admin (drives the navbar bell)."""
    events = await asyncio.to_thread(repo.fetch_alert_events, status=status, limit=limit)
    return {"events": events, "count": len(events)}


@router.post("/alerts/evaluate")
async def evaluate_alerts():
    """
    Run the on-read evaluator: measure every enabled rule against live metrics,
    open/refresh events for breaches, auto-clear recovered ones. Returns the
    current open events. Any admin may trigger (e.g. the navbar polls this).
    The YouTube key snapshot is read here (in-memory) and passed in so the repo
    can measure youtube_keys_exhausted without importing the manager.
    """
    from app.services.youtube_key_manager import youtube_key_manager
    snapshot = youtube_key_manager.status_snapshot()
    return await asyncio.to_thread(repo.evaluate_alert_rules, snapshot)


@router.post("/alerts/events/{event_id}/ack")
async def acknowledge_alert(event_id: int, admin: dict = Depends(get_current_admin)):
    """Acknowledge an open alert event (clears it from the active bell count)."""
    ev = await asyncio.to_thread(repo.acknowledge_alert_event, event_id, admin["admin_id"])
    if not ev:
        raise HTTPException(404, f"Event {event_id} not found.")
    return {"event": ev}


# ===========================================================================
# B9 - Historical trends  (any admin)
# ===========================================================================

@router.get("/trends")
async def get_trends(days: int = Query(30, ge=1, le=90)):
    """
    Daily historical trends over the last `days`: commits/day, runs/day
    (completed vs failed), Gemini cost/day, and extraction success rate/day.
    """
    return await asyncio.to_thread(repo.fetch_trends, days=days)


# ===========================================================================
# SECTION D - User-side monitoring
# ===========================================================================
# These read the "user" schema (cross-schema, via the admin service_role client)
# and are cached in Redis via cached_aggregate: the heavy row-scan + rollup runs
# at most once per TTL, so repeated dashboard polls are served from cache and the
# math effectively happens in the background. force=true bypasses the cache for a
# manual "refresh now".
#
# Auth: user-side traffic/signup aggregates are privacy-sensitive oversight data
# (they describe the whole userbase), so both are Field-Marshal-only, consistent
# with the activity log and Gemini dashboards.

# Short TTLs — long enough to absorb dashboard polling, short enough that the
# numbers feel live. Traffic churns faster than signups.
_TRAFFIC_TTL_SECONDS = 90
_SIGNUPS_TTL_SECONDS = 120


# --- D1: Website traffic -----------------------------------------------------

@router.get("/traffic", dependencies=[Depends(require_leader)])
async def get_traffic(
    days:  int = Query(30, ge=1, le=90),
    force: bool = Query(False, description="Bypass the Redis cache and recompute now"),
):
    """
    D1 - self-hosted website traffic over the last `days`: page views, unique
    visitors, sessions, top pages, referrers, device split, and a per-day
    timeseries. Reads user.page_views (written by the frontend beacon). Bot hits
    are counted separately and excluded from the human headline metrics.

    Cached in Redis for a short TTL; pass force=true to recompute immediately.
    """
    return await cached_aggregate(
        key=f"user_traffic:{days}",
        ttl_seconds=_TRAFFIC_TTL_SECONDS,
        compute=lambda: user_repo.fetch_traffic_overview(days=days),
        force_refresh=force,
    )


# --- D2: Daily signups + activation funnel -----------------------------------

@router.get("/signups", dependencies=[Depends(require_leader)])
async def get_signups(
    days:  int = Query(30, ge=1, le=90),
    force: bool = Query(False, description="Bypass the Redis cache and recompute now"),
):
    """
    D2 - daily signups over the last `days` plus an activation funnel
    (signed up -> first query -> returning). Registrations come from
    user.app_users (is_anonymous=false); the funnel approximates activation from
    last_seen_at vs created_at. Cached in Redis for a short TTL; force=true
    recomputes now.
    """
    return await cached_aggregate(
        key=f"user_signups:{days}",
        ttl_seconds=_SIGNUPS_TTL_SECONDS,
        compute=lambda: user_repo.fetch_signups_overview(days=days),
        force_refresh=force,
    )


# --- D3: System health -------------------------------------------------------

@router.get("/health")
async def get_system_health():
    """
    D3 - unified system health across both backends. Returns a green/red status
    per subsystem (admin backend + DB, Redis, embedding worker, alert evaluator,
    user backend + its DB) plus request error-rate and latency percentiles from
    the in-process metrics window.

    Any admin may view this (operational, not privacy-sensitive). Never fails as
    a whole: an unreachable subsystem is reported 'down', not raised. Not cached
    — a health page must be live, and the probes are already fast + concurrent.
    """
    from app.services.system_health import collect_system_health
    return await collect_system_health()


# --- D4: Per-user monitoring (leader-only) -----------------------------------

@router.get("/users/search", dependencies=[Depends(require_leader)])
async def search_users(
    q:     str | None = Query(None, description="display_name substring or user_id prefix"),
    limit: int = Query(25, ge=1, le=100),
):
    """
    D4 - find users for the per-user drill-in. Empty query lists the most
    recently-active users. Leader-only (privacy-sensitive).
    """
    rows = await asyncio.to_thread(user_repo.search_users, q=q, limit=limit)
    return {"users": rows, "count": len(rows)}


@router.get("/users/{user_id}", dependencies=[Depends(require_leader)])
async def get_user_detail(user_id: str):
    """
    D4 - full activity summary for one user: conversations, queries, tokens (the
    per-user D6 figure), recommendations served, page views, and recent activity.
    Leader-only. Returns 404 if the user_id is unknown.
    """
    detail = await asyncio.to_thread(user_repo.fetch_user_detail, user_id)
    if not detail.get("found"):
        raise HTTPException(404, f"User {user_id} not found.")
    return detail


# --- D6: Per-user token usage — heavy-user ranking (leader-only) --------------

@router.get("/token-users", dependencies=[Depends(require_leader)])
async def get_top_token_users(
    days:  int = Query(30, ge=1, le=90),
    limit: int = Query(20, ge=1, le=100),
    force: bool = Query(False, description="Bypass the Redis cache and recompute now"),
):
    """
    D6 - rank users by Gemini token consumption over the last `days`, from the
    token-bearing rows of user.user_activity_log. Surfaces heavy users for cost
    attribution and abuse detection. Leader-only; cached in Redis for a short TTL.
    """
    return await cached_aggregate(
        key=f"user_token_ranking:{days}:{limit}",
        ttl_seconds=_SIGNUPS_TTL_SECONDS,
        compute=lambda: user_repo.fetch_top_token_users(days=days, limit=limit),
        force_refresh=force,
    )
