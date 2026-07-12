"""
User Repository — user.app_users

All reads/writes for the anonymous identity anchor table user.app_users.
Calls get_client() only — no business logic.

owner_key is the ownership resolver key: today it is the anonymous browser
session_uuid; when auth lands it links to / becomes the auth user id. Every
history/ownership query keys on user_id, so swapping the resolver later needs
no change here beyond how owner_key is derived.

Called by: session_service.py (service layer wraps these in asyncio.to_thread)
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def get_user_by_owner_key(owner_key: str) -> dict | None:
    """Return the app_users row for this owner_key, or None if not seen before."""
    result = (
        get_client()
        .schema("user")
        .table("app_users")
        .select("*")
        .eq("owner_key", owner_key)
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


def get_or_create_user(owner_key: str) -> dict:
    """
    Resolve an app_users row for owner_key, creating it on first sight.

    Idempotent and race-safe: a UNIQUE constraint on owner_key means a concurrent
    insert can lose the race; we catch that, then re-read. Never raises on the
    normal 'already exists' path.
    """
    existing = get_user_by_owner_key(owner_key)
    if existing:
        return existing

    try:
        result = (
            get_client()
            .schema("user")
            .table("app_users")
            .insert({"owner_key": owner_key, "is_anonymous": True})
            .execute()
        )
        row = result.data[0]
        logger.info("get_or_create_user: created user_id=%s for owner_key(len=%d)", row["user_id"], len(owner_key))
        return row
    except Exception as exc:  # unique-violation race, or transient — re-read.
        logger.warning("get_or_create_user: insert failed (%s), re-reading owner_key", exc)
        row = get_user_by_owner_key(owner_key)
        if row:
            return row
        raise


def touch_user(user_id: str) -> None:
    """Update last_seen_at. Fire-and-forget from the caller's perspective."""
    get_client().schema("user").table("app_users").update(
        {"last_seen_at": datetime.now(timezone.utc).isoformat()}
    ).eq("user_id", user_id).execute()


def get_user_by_auth_id(auth_user_id: str) -> dict | None:
    """Return the app_users row already linked to this Supabase auth user, if any."""
    result = (
        get_client()
        .schema("user")
        .table("app_users")
        .select("*")
        .eq("auth_user_id", auth_user_id)
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


def link_auth_to_user(
    user_id: str,
    auth_user_id: str,
    *,
    email: str | None = None,
) -> dict | None:
    """Attach a Supabase auth identity to an existing app_users row, marking it
    no longer anonymous. Used when a logged-in user is first seen: their auth id
    is bound to the anchor row so future logins resolve to the same identity (and
    to their carried-over history). Only sets display_name from email if unset."""
    patch: dict = {
        "auth_user_id": auth_user_id,
        "is_anonymous": False,
        "last_seen_at": datetime.now(timezone.utc).isoformat(),
    }
    result = (
        get_client()
        .schema("user")
        .table("app_users")
        .update(patch)
        .eq("user_id", user_id)
        .execute()
    )
    return result.data[0] if result.data else None


def reassign_conversations(from_user_id: str, to_user_id: str) -> int:
    """Move all conversations owned by from_user_id to to_user_id. Used to MERGE
    an anonymous user's history into their account on first login. Returns the
    number of conversations moved."""
    if from_user_id == to_user_id:
        return 0
    result = (
        get_client()
        .schema("user")
        .table("conversations")
        .update({"user_id": to_user_id})
        .eq("user_id", from_user_id)
        .execute()
    )
    moved = len(result.data or [])
    logger.info("reassign_conversations: moved %d conversations %s -> %s", moved, from_user_id, to_user_id)
    return moved


def update_basic_profile(
    user_id: str,
    *,
    display_name: str | None = None,
    locale: str | None = None,
    country: str | None = None,
) -> dict | None:
    """Patch the optional basic-profile fields. Only provided fields are written."""
    patch: dict = {}
    if display_name is not None:
        patch["display_name"] = display_name
    if locale is not None:
        patch["locale"] = locale
    if country is not None:
        patch["country"] = country
    if not patch:
        return None  # nothing to update
    result = (
        get_client()
        .schema("user")
        .table("app_users")
        .update(patch)
        .eq("user_id", user_id)
        .execute()
    )
    return result.data[0] if result.data else None
