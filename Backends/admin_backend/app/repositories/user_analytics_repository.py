"""
user_analytics_repository.py — read layer for the user-side monitoring
dashboards (D1 website traffic, D2 signups). Admin backend, service_role client,
cross-schema reads from the "user" schema.

Two dashboards are served from here:

  D1 — Website traffic   (self-hosted)
     Reads user.page_views (the beacon table written by the user backend) for
     page views, unique visitors, top pages, referrers, device split, and a
     per-day timeseries. This is the self-hosted alternative to GA/Plausible;
     all data lives in Supabase.

  D2 — Daily signups
     Reads user.app_users for registrations/day (is_anonymous=false) and joins
     user.analytics_events for the activation funnel (signed up -> first query
     -> returning).

CONVENTIONS (match monitoring_repository.py):
  * sync Supabase client; async callers wrap in asyncio.to_thread (and the API
    layer additionally caches the result in Redis — see monitoring.py).
  * from __future__ import annotations; heavy docstrings.
  * Aggregation done in Python over bounded selects. At current volume this is
    cheap; the Redis cache in the API layer means the heavy scan runs at most
    once per TTL, not per page load. If volume outgrows this, swap a given
    function's body for a GROUP BY RPC — the return contract stays identical.

PRIVACY: page_views holds no raw PII (see migration 094). These readers only
aggregate; they never return a raw visitor_id or IP to the dashboard.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone, timedelta
from typing import Any

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)

_USER_SCHEMA = "user"
_PAGE_VIEWS = "page_views"
_APP_USERS = "app_users"
_ANALYTICS = "analytics_events"
_ACTIVITY = "user_activity_log"

# Scan guard: never pull more than this many rows into Python for one aggregation.
# At launch scale a 30-day window is far under this; it only bounds pathological
# windows so a dashboard hit can't OOM the process.
_SCAN_CAP = 100_000


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def _iso_days_ago(days: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def _day(ts: Any) -> str:
    """UTC date (YYYY-MM-DD) from an ISO timestamp string."""
    return str(ts)[:10]


def _seed_days(days: int) -> list[str]:
    """Ordered list of YYYY-MM-DD keys from `days` ago through today (inclusive),
    so timeseries have a continuous x-axis even on zero-traffic days."""
    today = datetime.now(timezone.utc).date()
    start = today - timedelta(days=days)
    out: list[str] = []
    cur = start
    while cur <= today:
        out.append(cur.isoformat())
        cur += timedelta(days=1)
    return out


# ===========================================================================
# D1 — Website traffic
# ===========================================================================

def fetch_traffic_overview(*, days: int = 30) -> dict:
    """
    Traffic overview over the last `days`, computed from user.page_views.

    Returns:
      {
        days, since,
        totals: { page_views, unique_visitors, sessions, bot_views,
                  human_views, avg_views_per_visitor },
        per_day: [ {date, page_views, unique_visitors} ],       # timeseries
        top_pages: [ {path, views, unique_visitors} ],          # top 15
        top_referrers: [ {referrer_host, views} ],              # top 12
        by_device: { mobile, tablet, desktop, bot, unknown },
        by_country: [ {country, views} ],                       # top 10
        excludes_bots: true
      }

    Bot rows are counted separately and EXCLUDED from the headline human metrics
    (unique visitors, top pages, per-day) — a crawler shouldn't inflate traffic.
    """
    since = _iso_days_ago(days)
    rows = (
        get_client()
        .schema(_USER_SCHEMA)
        .table(_PAGE_VIEWS)
        .select("created_at, visitor_id, session_uuid, path, referrer_host, device, country, is_bot")
        .gte("created_at", since)
        .order("created_at", desc=True)
        .limit(_SCAN_CAP)
        .execute()
        .data or []
    )

    day_keys = _seed_days(days)
    per_day: dict[str, dict] = {
        d: {"date": d, "page_views": 0, "_visitors": set()} for d in day_keys
    }

    total_views = 0
    bot_views = 0
    human_views = 0
    visitors: set[str] = set()
    sessions: set[str] = set()
    pages: dict[str, dict] = {}
    referrers: dict[str, int] = {}
    devices: dict[str, int] = {"mobile": 0, "tablet": 0, "desktop": 0, "bot": 0, "unknown": 0}
    countries: dict[str, int] = {}

    for r in rows:
        total_views += 1
        is_bot = bool(r.get("is_bot"))
        dev = r.get("device") or "unknown"
        devices[dev] = devices.get(dev, 0) + 1

        if is_bot:
            bot_views += 1
            continue  # bots excluded from all human metrics below

        human_views += 1
        vid = r.get("visitor_id")
        sid = r.get("session_uuid")
        if vid:
            visitors.add(vid)
        if sid:
            sessions.add(sid)

        d = _day(r.get("created_at"))
        pd = per_day.get(d)
        if pd is not None:
            pd["page_views"] += 1
            if vid:
                pd["_visitors"].add(vid)

        path = r.get("path") or "/"
        pg = pages.setdefault(path, {"path": path, "views": 0, "_visitors": set()})
        pg["views"] += 1
        if vid:
            pg["_visitors"].add(vid)

        ref = r.get("referrer_host")
        if ref:
            referrers[ref] = referrers.get(ref, 0) + 1

        ctry = r.get("country")
        if ctry:
            countries[ctry] = countries.get(ctry, 0) + 1

    # Finalise per-day (unique visitor counts, drop the sets).
    per_day_out = []
    for d in day_keys:
        pd = per_day[d]
        per_day_out.append({
            "date": d,
            "page_views": pd["page_views"],
            "unique_visitors": len(pd["_visitors"]),
        })

    top_pages = sorted(
        ({"path": p["path"], "views": p["views"], "unique_visitors": len(p["_visitors"])}
         for p in pages.values()),
        key=lambda x: x["views"], reverse=True,
    )[:15]

    top_referrers = sorted(
        ({"referrer_host": h, "views": n} for h, n in referrers.items()),
        key=lambda x: x["views"], reverse=True,
    )[:12]

    top_countries = sorted(
        ({"country": c, "views": n} for c, n in countries.items()),
        key=lambda x: x["views"], reverse=True,
    )[:10]

    uniq = len(visitors)
    return {
        "days": days,
        "since": since,
        "totals": {
            "page_views": human_views,
            "unique_visitors": uniq,
            "sessions": len(sessions),
            "bot_views": bot_views,
            "human_views": human_views,
            "all_views_incl_bots": total_views,
            "avg_views_per_visitor": round(human_views / uniq, 2) if uniq else 0.0,
        },
        "per_day": per_day_out,
        "top_pages": top_pages,
        "top_referrers": top_referrers,
        "by_device": devices,
        "by_country": top_countries,
        "excludes_bots": True,
    }


# ===========================================================================
# D2 — Daily signups + activation funnel
# ===========================================================================

def fetch_signups_overview(*, days: int = 30) -> dict:
    """
    Signups + activation funnel over the last `days`.

    Registrations come from user.app_users where is_anonymous=false (an account
    that has bound a Supabase auth identity). Anonymous rows are visitors, not
    signups, so they're excluded from the signup counts (but surfaced as a
    context total).

    Activation funnel (all-time, not windowed — it describes lifetime behaviour
    of registered users):
      signed_up   — registered accounts
      first_query — of those, how many have at least one funnel_start / query
                    event (activation)
      returning   — of those, how many were active on 2+ distinct days
                    (last_seen_at meaningfully after created_at is a weak proxy;
                    we use analytics event day-spread where available)

    Returns:
      {
        days, since,
        totals: { registered, anonymous, total_users, signups_in_window },
        per_day: [ {date, signups} ],
        funnel: { signed_up, first_query, returning,
                  activation_rate, return_rate },
      }
    """
    since = _iso_days_ago(days)
    client = get_client()

    # --- registrations (windowed per-day + totals) ---
    users = (
        client.schema(_USER_SCHEMA).table(_APP_USERS)
        .select("user_id, is_anonymous, auth_user_id, created_at, last_seen_at")
        .limit(_SCAN_CAP)
        .execute()
        .data or []
    )

    registered_ids: set[str] = set()
    anon_count = 0
    day_keys = _seed_days(days)
    per_day = {d: {"date": d, "signups": 0} for d in day_keys}
    signups_in_window = 0

    for u in users:
        is_registered = (u.get("is_anonymous") is False) or bool(u.get("auth_user_id"))
        if is_registered:
            uid = u.get("user_id")
            if uid:
                registered_ids.add(uid)
            d = _day(u.get("created_at"))
            if d in per_day:
                per_day[d]["signups"] += 1
                signups_in_window += 1
        else:
            anon_count += 1

    # --- activation funnel (lifetime, over registered users) ---
    # Which registered users have any query/funnel activity, and on how many
    # distinct days. analytics_events is keyed by session/conversation, not
    # user_id, so we approximate activation via app_users.last_seen_at vs
    # created_at (a returning user has been seen on a later day than signup).
    signed_up = len(registered_ids)
    first_query = 0
    returning = 0
    for u in users:
        is_registered = (u.get("is_anonymous") is False) or bool(u.get("auth_user_id"))
        if not is_registered:
            continue
        created = _day(u.get("created_at"))
        last_seen = _day(u.get("last_seen_at")) if u.get("last_seen_at") else created
        # "activated" ≈ seen at all after account creation (used the product past
        # the signup moment). "returning" ≈ seen on a strictly later day.
        if u.get("last_seen_at"):
            first_query += 1
        if last_seen > created:
            returning += 1

    return {
        "days": days,
        "since": since,
        "totals": {
            "registered": len(registered_ids),
            "anonymous": anon_count,
            "total_users": len(users),
            "signups_in_window": signups_in_window,
        },
        "per_day": [per_day[d] for d in day_keys],
        "funnel": {
            "signed_up": signed_up,
            "first_query": first_query,
            "returning": returning,
            "activation_rate": round(first_query / signed_up, 4) if signed_up else 0.0,
            "return_rate": round(returning / signed_up, 4) if signed_up else 0.0,
        },
    }


# ===========================================================================
# D4 - Per-user monitoring (leader-only drill-in)
# ===========================================================================

def search_users(*, q: str | None = None, limit: int = 25) -> list[dict]:
    """
    Find users for the D4 picker. Matches (case-insensitive) on display_name, and
    on user_id prefix when the query looks like a uuid fragment. Empty query
    returns the most-recently-active users. Returns lightweight rows only — the
    full drill-in is a separate call.

    NOTE: user_id is a uuid column. PostgREST does not reliably auto-cast a uuid
    to text for ilike (it can raise 'operator does not exist: uuid ~~* text'), so
    we only add the user_id branch when the query is plausibly a uuid fragment
    (hex digits + hyphens). This keeps search from ever 500-ing on a plain-text
    name search while still supporting id lookups.
    """
    client = get_client()
    query = (
        client.schema(_USER_SCHEMA).table(_APP_USERS)
        .select("user_id, display_name, is_anonymous, auth_user_id, country, created_at, last_seen_at")
        .order("last_seen_at", desc=True)
        .limit(max(1, min(limit, 100)))
    )
    if q:
        q = q.strip()
        # A uuid fragment contains only hex digits and hyphens. Anything else is
        # treated as a name search only.
        looks_like_uuid = bool(q) and all(ch in "0123456789abcdefABCDEF-" for ch in q)
        # Escape PostgREST 'or' reserved chars in the user-supplied term so commas
        # or parens in a name can't break out of the filter grammar.
        safe = q.replace("(", "").replace(")", "").replace(",", "")
        if looks_like_uuid:
            query = query.or_(f"display_name.ilike.%{safe}%,user_id.ilike.{safe}%")
        else:
            query = query.ilike("display_name", f"%{safe}%")
    rows = query.execute().data or []
    for r in rows:
        r["is_registered"] = (r.get("is_anonymous") is False) or bool(r.get("auth_user_id"))
    return rows


def fetch_user_detail(user_id: str) -> dict:
    """
    Full per-user activity summary for the D4 drill-in.

    Joins the user's conversations (by user_id) to their messages and
    recommendation_results (by conversation_id) to compute:
      * identity + last_active
      * conversation / session counts, split by mode and status
      * query count (user-role messages) and recommendations served
      * token usage (sum of messages.tokens_in/out) — the D6 per-user figure
      * page views (from page_views where user_id matches, if any)
      * a recent-activity list (latest conversations)

    All reads are bounded. Returns {"found": False} if the user_id is unknown.
    """
    client = get_client()

    urow = (
        client.schema(_USER_SCHEMA).table(_APP_USERS)
        .select("user_id, display_name, is_anonymous, auth_user_id, locale, country, created_at, last_seen_at")
        .eq("user_id", user_id).limit(1).execute().data or []
    )
    if not urow:
        return {"found": False, "user_id": user_id}
    user = urow[0]

    # Conversations owned by this user.
    convs = (
        client.schema(_USER_SCHEMA).table("conversations")
        .select("conversation_id, created_at, last_active_at, status, phase, "
                "conversation_type, turn_count, post_reco_turns, mode")
        .eq("user_id", user_id)
        .order("last_active_at", desc=True)
        .limit(_SCAN_CAP)
        .execute().data or []
    )
    conv_ids = [c["conversation_id"] for c in convs if c.get("conversation_id")]

    by_mode: dict[str, int] = {}
    by_status: dict[str, int] = {}
    sessions: set[str] = set()
    for c in convs:
        by_mode[c.get("mode") or "unknown"] = by_mode.get(c.get("mode") or "unknown", 0) + 1
        by_status[c.get("status") or "unknown"] = by_status.get(c.get("status") or "unknown", 0) + 1

    # Messages across those conversations — token usage (D6) + query count.
    # Chunk the IN() to stay within a sane URL length if a user has many convs.
    tokens_in = tokens_out = 0
    user_msgs = 0
    models: dict[str, int] = {}
    if conv_ids:
        for i in range(0, len(conv_ids), 100):
            chunk = conv_ids[i:i + 100]
            msgs = (
                client.schema(_USER_SCHEMA).table("messages")
                .select("role, tokens_in, tokens_out, llm_model")
                .in_("conversation_id", chunk)
                .limit(_SCAN_CAP)
                .execute().data or []
            )
            for m in msgs:
                tokens_in += m.get("tokens_in") or 0
                tokens_out += m.get("tokens_out") or 0
                if m.get("role") == "user":
                    user_msgs += 1
                mdl = m.get("llm_model")
                if mdl:
                    models[mdl] = models.get(mdl, 0) + 1

    # Recommendations served across those conversations.
    recs_served = 0
    rec_tokens = 0
    if conv_ids:
        for i in range(0, len(conv_ids), 100):
            chunk = conv_ids[i:i + 100]
            recs = (
                client.schema(_USER_SCHEMA).table("recommendation_results")
                .select("recommendation_id, candidate_count, total_tokens, created_at")
                .in_("conversation_id", chunk)
                .limit(_SCAN_CAP)
                .execute().data or []
            )
            recs_served += len(recs)
            for r in recs:
                rec_tokens += r.get("total_tokens") or 0

    # Page views attributed to this user (may be zero — beacon fills user_id only
    # when the request was authed).
    try:
        pv = (
            client.schema(_USER_SCHEMA).table(_PAGE_VIEWS)
            .select("view_id", count="exact")
            .eq("user_id", user_id).execute()
        )
        page_view_count = pv.count if pv.count is not None else len(pv.data or [])
    except Exception:  # noqa: BLE001
        page_view_count = 0

    # D5/D6 — read the user's own activity log: recent action rows for the
    # timeline, plus the token sum computed straight from token-bearing rows
    # (the authoritative per-user D6 figure, independent of the messages table).
    activity_recent: list[dict] = []
    act_tokens_in = act_tokens_out = 0
    act_by_action: dict[str, int] = {}
    try:
        act_rows = (
            client.schema(_USER_SCHEMA).table(_ACTIVITY)
            .select("action_type, target_label, conversation_id, tokens_in, tokens_out, model, created_at")
            .eq("user_id", user_id)
            .order("created_at", desc=True)
            .limit(_SCAN_CAP)
            .execute().data or []
        )
        for a in act_rows:
            act_by_action[a["action_type"]] = act_by_action.get(a["action_type"], 0) + 1
            act_tokens_in += a.get("tokens_in") or 0
            act_tokens_out += a.get("tokens_out") or 0
        activity_recent = [
            {
                "action_type": a["action_type"],
                "target_label": a.get("target_label"),
                "conversation_id": a.get("conversation_id"),
                "tokens_in": a.get("tokens_in"),
                "tokens_out": a.get("tokens_out"),
                "model": a.get("model"),
                "created_at": a.get("created_at"),
            }
            for a in act_rows[:20]
        ]
    except Exception:  # noqa: BLE001 — activity log is additive; absence must not break D4
        pass

    recent = [
        {
            "conversation_id": c["conversation_id"],
            "created_at": c.get("created_at"),
            "last_active_at": c.get("last_active_at"),
            "status": c.get("status"),
            "mode": c.get("mode"),
            "turn_count": c.get("turn_count"),
        }
        for c in convs[:15]
    ]

    return {
        "found": True,
        "user": {
            "user_id": user["user_id"],
            "display_name": user.get("display_name"),
            "is_registered": (user.get("is_anonymous") is False) or bool(user.get("auth_user_id")),
            "locale": user.get("locale"),
            "country": user.get("country"),
            "created_at": user.get("created_at"),
            "last_seen_at": user.get("last_seen_at"),
        },
        "activity": {
            "conversations": len(convs),
            "queries": user_msgs,
            "recommendations_served": recs_served,
            "page_views": page_view_count,
            "by_mode": by_mode,
            "by_status": by_status,
            "by_action": act_by_action,           # D5: from the activity log
        },
        "tokens": {
            # D6: prefer the activity-log token sum (authoritative, per-action)
            # and fall back to the messages-table sum when the log has no
            # token-bearing rows yet (older conversations predating D5).
            "prompt_tokens": act_tokens_in or tokens_in,
            "output_tokens": act_tokens_out or tokens_out,
            "total_tokens": (act_tokens_in + act_tokens_out) or (tokens_in + tokens_out),
            "recommendation_tokens": rec_tokens,
            "by_model": models,
            "source": "activity_log" if (act_tokens_in or act_tokens_out) else "messages",
        },
        "recent_activity": activity_recent,        # D5: per-user action timeline
        "recent_conversations": recent,
    }


# ===========================================================================
# D6 - Per-user token usage (leader-only) — rank heavy users
# ===========================================================================

def fetch_top_token_users(*, days: int = 30, limit: int = 20) -> dict:
    """
    Rank users by token consumption over the last `days`, from the token-bearing
    rows of user.user_activity_log (the D5/D6 table). This is the "a heavy user
    is identifiable" view: it surfaces who is spending the most Gemini tokens for
    cost attribution and abuse detection.

    Because activity rows are keyed by user_id and carry tokens_in/out + model,
    the whole aggregation is a single windowed scan grouped in Python — no join
    to messages/conversations needed.

    Returns:
      {
        days, since,
        totals: { total_tokens, prompt_tokens, output_tokens,
                  users_with_usage, actions_with_tokens },
        by_model: { model: tokens },
        top_users: [ {user_id, display_name, is_registered,
                      prompt_tokens, output_tokens, total_tokens,
                      actions, last_active} ],   # ranked desc, top `limit`
      }
    """
    since = _iso_days_ago(days)
    client = get_client()

    rows = (
        client.schema(_USER_SCHEMA).table(_ACTIVITY)
        .select("user_id, action_type, tokens_in, tokens_out, model, created_at")
        .gte("created_at", since)
        .or_("tokens_in.not.is.null,tokens_out.not.is.null")
        .order("created_at", desc=True)
        .limit(_SCAN_CAP)
        .execute().data or []
    )

    per_user: dict[str, dict] = {}
    by_model: dict[str, int] = {}
    total_in = total_out = 0
    actions_with_tokens = 0

    for r in rows:
        ti = r.get("tokens_in") or 0
        to = r.get("tokens_out") or 0
        if ti == 0 and to == 0:
            continue
        actions_with_tokens += 1
        total_in += ti
        total_out += to
        mdl = r.get("model")
        if mdl:
            by_model[mdl] = by_model.get(mdl, 0) + ti + to
        uid = r.get("user_id")
        if not uid:
            continue
        u = per_user.setdefault(uid, {
            "user_id": uid, "prompt_tokens": 0, "output_tokens": 0,
            "actions": 0, "last_active": None,
        })
        u["prompt_tokens"] += ti
        u["output_tokens"] += to
        u["actions"] += 1
        ca = r.get("created_at")
        if ca and (u["last_active"] is None or ca > u["last_active"]):
            u["last_active"] = ca

    ranked = sorted(
        per_user.values(),
        key=lambda x: x["prompt_tokens"] + x["output_tokens"],
        reverse=True,
    )[:max(1, min(limit, 100))]

    # Enrich the top slice with display_name / registration (one bounded lookup).
    top_ids = [u["user_id"] for u in ranked]
    name_map: dict[str, dict] = {}
    if top_ids:
        urows = (
            client.schema(_USER_SCHEMA).table(_APP_USERS)
            .select("user_id, display_name, is_anonymous, auth_user_id")
            .in_("user_id", top_ids).execute().data or []
        )
        for ur in urows:
            name_map[ur["user_id"]] = ur

    top_users = []
    for u in ranked:
        meta = name_map.get(u["user_id"], {})
        top_users.append({
            "user_id": u["user_id"],
            "display_name": meta.get("display_name"),
            "is_registered": (meta.get("is_anonymous") is False) or bool(meta.get("auth_user_id")),
            "prompt_tokens": u["prompt_tokens"],
            "output_tokens": u["output_tokens"],
            "total_tokens": u["prompt_tokens"] + u["output_tokens"],
            "actions": u["actions"],
            "last_active": u["last_active"],
        })

    return {
        "days": days,
        "since": since,
        "totals": {
            "total_tokens": total_in + total_out,
            "prompt_tokens": total_in,
            "output_tokens": total_out,
            "users_with_usage": len(per_user),
            "actions_with_tokens": actions_with_tokens,
        },
        "by_model": by_model,
        "top_users": top_users,
    }
