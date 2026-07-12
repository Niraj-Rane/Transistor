"""
Task U1 — Analytics Repository

Append-only writes to user.analytics_events.
Calls get_client() only — no business logic.

Event types (from schema comment):
  'funnel_start', 'question_shown', 'option_tapped', 'custom_entered',
  'recommend_shown', 'qa_asked', 'new_search', 'forced_reset', 'off_topic_refused'

Called by: session_service.py and conversation_engine.py (via asyncio.to_thread)
"""

from __future__ import annotations

import logging

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def log_event(
    event_type: str,
    event_payload: dict | None = None,
    *,
    conversation_id: str | None = None,
    session_uuid: str | None = None,
) -> None:
    """
    Append one analytics event. Fire-and-forget — errors are logged but not
    raised so analytics failures never break the main request path.

    NOTE: This function is synchronous. Always call it via asyncio.to_thread()
    to avoid blocking the event loop — never await it directly. (m17)

    Args:
        event_type:      One of the documented event type strings.
        event_payload:   Arbitrary JSON context for this event.
        conversation_id: Optional — null for pre-conversation events.
        session_uuid:    Optional — included for funnel_start and off-topic refusals.
    """
    payload: dict = {"event_type": event_type}
    if conversation_id:
        payload["conversation_id"] = conversation_id
    if session_uuid:
        payload["session_uuid"] = session_uuid
    if event_payload:
        payload["event_payload"] = event_payload

    try:
        get_client().schema("user").table("analytics_events").insert(payload).execute()
        logger.debug("analytics: event_type=%s conversation=%s", event_type, conversation_id)
    except Exception as exc:
        logger.warning("analytics: failed to log event_type=%s: %s", event_type, exc)
