"""
Task U1.3 — Profile Repository

All reads/writes for user.buyer_profiles.
Calls get_client() only — no business logic, no signal scoring.

Called by: profile_service.py (service layer wraps these in asyncio.to_thread)
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def create_profile(conversation_id: str) -> dict:
    result = get_client().schema("user").table("buyer_profiles").insert({"conversation_id": conversation_id}).execute()
    row = result.data[0]
    logger.info("create_profile: conversation_id=%s profile_id=%s", conversation_id, row["profile_id"])
    return row


def get_profile(conversation_id: str) -> dict | None:
    result = get_client().schema("user").table("buyer_profiles").select("*").eq("conversation_id", conversation_id).limit(1).execute()
    return result.data[0] if result.data else None


def update_profile(conversation_id: str, patch: dict) -> dict:
    """
    Partial update of a buyer_profile row. Always bumps updated_at to now().
    Returns the full updated row.
    """
    patch["updated_at"] = datetime.now(timezone.utc).isoformat()
    result = get_client().schema("user").table("buyer_profiles").update(patch).eq("conversation_id", conversation_id).execute()
    if not result.data:
        raise ValueError(
            f"update_profile: no buyer_profile row found for conversation_id={conversation_id!r}. "
            f"Was create_profile() called at conversation start?"
        )
    return result.data[0]
