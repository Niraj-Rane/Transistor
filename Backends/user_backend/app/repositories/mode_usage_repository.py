"""
Mode Usage Repository — user.mode_usage_log reads/writes.

One row per standard/thinking conversation START (fast is unlimited, never
logged). Rolling-window caps are enforced by counting rows newer than a
timestamp, not by resetting fixed buckets, so daily/weekly/monthly windows are
all accurate without a cron job.

Called by: mode_usage_service.py (wraps these in asyncio.to_thread).
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def log_usage(user_id: str, mode: str) -> None:
    """Record one standard/thinking conversation start for this user."""
    get_client().schema("user").table("mode_usage_log").insert(
        {"user_id": user_id, "mode": mode}
    ).execute()


def count_since(user_id: str, mode: str, since: datetime | None) -> int:
    """
    Count this user's usage of `mode` since `since` (inclusive). since=None means
    all-time (lifetime cap). Uses Supabase's count='exact' to avoid pulling rows.
    """
    q = (
        get_client()
        .schema("user")
        .table("mode_usage_log")
        .select("id", count="exact")
        .eq("user_id", user_id)
        .eq("mode", mode)
    )
    if since is not None:
        q = q.gte("created_at", since.astimezone(timezone.utc).isoformat())
    result = q.execute()
    return result.count or 0


def count_lifetime(user_id: str, mode: str) -> int:
    return count_since(user_id, mode, since=None)


def count_rolling_days(user_id: str, mode: str, days: float) -> int:
    since = datetime.now(timezone.utc) - timedelta(days=days)
    return count_since(user_id, mode, since=since)
