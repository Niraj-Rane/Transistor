"""
D1 — Page Views Repository (self-hosted website traffic)

Append-only writes to user.page_views. Calls get_client() only — no business
logic. This is the self-hosted traffic tracker: one row per page load, sent by
the frontend beacon and written here fire-and-forget.

Mirrors analytics_repository.py exactly:
  * synchronous — ALWAYS call via asyncio.to_thread() so the event loop never
    blocks on the insert (m17).
  * never raises — a failed traffic write must not break the beacon response.

PRIVACY: the caller (api/analytics.py) is responsible for reducing inputs to
non-PII form BEFORE calling here — referrer already stripped to host, path
already stripped of query string, no raw IP passed. This layer just writes.

Called by: api/analytics.py (the /analytics/pageview beacon).
"""

from __future__ import annotations

import logging

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def log_page_view(
    *,
    path: str,
    visitor_id: str | None = None,
    session_uuid: str | None = None,
    user_id: str | None = None,
    referrer_host: str | None = None,
    device: str | None = None,
    country: str | None = None,
    is_bot: bool = False,
) -> None:
    """
    Append one page_views row. Fire-and-forget — errors are logged, never raised,
    so a traffic-tracking failure can never break the page it is tracking.

    NOTE: synchronous. Always call via asyncio.to_thread(); never await directly.

    Args:
        path:          Page path only (no PII query string). Required.
        visitor_id:    Anonymous stable browser id (localStorage-generated).
        session_uuid:  Funnel session uuid, when the beacon carries one.
        user_id:       Resolved app_users.user_id, only if the request was authed.
        referrer_host: Referrer DOMAIN only (never the full URL).
        device:        Coarse bucket — mobile | tablet | desktop | bot | unknown.
        country:       Best-effort 2-letter country code.
        is_bot:        True when the UA looked like a crawler.
    """
    row: dict = {"path": path, "is_bot": is_bot}
    if visitor_id:
        row["visitor_id"] = visitor_id
    if session_uuid:
        row["session_uuid"] = session_uuid
    if user_id:
        row["user_id"] = user_id
    if referrer_host:
        row["referrer_host"] = referrer_host
    if device:
        row["device"] = device
    if country:
        row["country"] = country

    try:
        get_client().schema("user").table("page_views").insert(row).execute()
        logger.debug("page_view: path=%s visitor=%s", path, (visitor_id or "")[:8])
    except Exception as exc:  # noqa: BLE001 — traffic writer must never surface
        logger.warning("page_view: failed to log path=%s: %s", path, exc)
