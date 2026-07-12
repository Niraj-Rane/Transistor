"""
app/repositories/admin_repository.py
=====================================
Database access for admin auth: accounts, sessions, API keys.

All functions are SYNCHRONOUS (supabase-py is sync). Call them from async
endpoints via asyncio.to_thread, matching the pattern used everywhere else in
this backend (see approval.py). No business logic here — just DB reads/writes.
The service-role client bypasses RLS, so authorization is enforced in the API
layer (auth_deps.py + auth.py), never assumed from the DB.

The tables live in the dedicated `admin` schema (which must be added to
Supabase's exposed-schemas list for the REST API to serve it):
    admin.admins          (accounts)
    admin.admin_sessions  (server-side sessions)
    admin.admin_api_keys  (per-admin encrypted keys)
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.core.supabase_client import get_client

# Auth tables live in the dedicated `admin` schema. This schema must be added to
# Supabase's exposed-schemas list (Dashboard -> Settings -> API) for the REST
# client to reach it. Kept separate from `pipeline` (which is pipeline data only).
_SCHEMA = "admin"
_ACCOUNTS = "admins"
_SESSIONS = "admin_sessions"
_API_KEYS = "admin_api_keys"


# ---------------------------------------------------------------------------
# admin_accounts
# ---------------------------------------------------------------------------

def get_admin_by_username(username: str) -> dict[str, Any] | None:
    # Case-insensitive EXACT match so usernames aren't case-sensitive at login
    # while the stored casing (e.g. The_TechGod_101) is preserved for display.
    # ilike treats _ and % as wildcards, so escape them first — otherwise
    # The_TechGod_101 would also match TheXTechGodX101.
    escaped = username.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_ACCOUNTS)
        .select("*")
        .ilike("username", escaped)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def get_admin_by_id(admin_id: str) -> dict[str, Any] | None:
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_ACCOUNTS)
        .select("*")
        .eq("admin_id", admin_id)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def list_admins() -> list[dict[str, Any]]:
    """All admins, without password_hash. Leader-only view."""
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_ACCOUNTS)
        .select(
            "admin_id, username, email, permission_level, display_name, "
            "mobile_number, must_change_password, is_active, failed_login_count, "
            "locked_until, last_login_at, created_at, updated_at"
        )
        .order("permission_level")
        .order("created_at")
        .execute()
    )
    return res.data or []


def insert_admin(payload: dict[str, Any]) -> dict[str, Any]:
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_ACCOUNTS)
        .insert(payload)
        .execute()
    )
    return res.data[0]


def update_admin(admin_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_ACCOUNTS)
        .update(patch)
        .eq("admin_id", admin_id)
        .execute()
    )
    return res.data[0] if res.data else None


def set_password_hash(admin_id: str, new_hash: str) -> None:
    (
        get_client()
        .schema(_SCHEMA)
        .table(_ACCOUNTS)
        .update({"password_hash": new_hash, "must_change_password": False})
        .eq("admin_id", admin_id)
        .execute()
    )


def record_login_success(admin_id: str) -> None:
    (
        get_client()
        .schema(_SCHEMA)
        .table(_ACCOUNTS)
        .update({
            "failed_login_count": 0,
            "locked_until": None,
            "last_login_at": datetime.now(timezone.utc).isoformat(),
        })
        .eq("admin_id", admin_id)
        .execute()
    )


def record_login_failure(admin_id: str, new_count: int, locked_until: str | None) -> None:
    patch: dict[str, Any] = {"failed_login_count": new_count}
    if locked_until is not None:
        patch["locked_until"] = locked_until
    (
        get_client()
        .schema(_SCHEMA)
        .table(_ACCOUNTS)
        .update(patch)
        .eq("admin_id", admin_id)
        .execute()
    )


# ---------------------------------------------------------------------------
# admin_sessions
# ---------------------------------------------------------------------------

def insert_session(payload: dict[str, Any]) -> dict[str, Any]:
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_SESSIONS)
        .insert(payload)
        .execute()
    )
    return res.data[0]


def get_session(session_id: str) -> dict[str, Any] | None:
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_SESSIONS)
        .select("*")
        .eq("session_id", session_id)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def touch_session(session_id: str) -> None:
    (
        get_client()
        .schema(_SCHEMA)
        .table(_SESSIONS)
        .update({"last_seen_at": datetime.now(timezone.utc).isoformat()})
        .eq("session_id", session_id)
        .execute()
    )


def revoke_session(session_id: str) -> None:
    (
        get_client()
        .schema(_SCHEMA)
        .table(_SESSIONS)
        .update({"revoked_at": datetime.now(timezone.utc).isoformat()})
        .eq("session_id", session_id)
        .execute()
    )


def revoke_all_sessions_for_admin(admin_id: str) -> int:
    """Revoke every currently-active session for an admin. Returns count revoked."""
    now = datetime.now(timezone.utc).isoformat()
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_SESSIONS)
        .update({"revoked_at": now})
        .eq("admin_id", admin_id)
        .is_("revoked_at", "null")
        .execute()
    )
    return len(res.data or [])


# ---------------------------------------------------------------------------
# admin_api_keys
# ---------------------------------------------------------------------------

def insert_api_key(payload: dict[str, Any]) -> dict[str, Any]:
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_API_KEYS)
        .insert(payload)
        .execute()
    )
    return res.data[0]


def list_api_keys_for_admin(admin_id: str) -> list[dict[str, Any]]:
    """Metadata only (no ciphertext) for one admin's keys."""
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_API_KEYS)
        .select("key_id, admin_id, provider, key_label, key_last4, is_active, created_at, updated_at")
        .eq("admin_id", admin_id)
        .order("created_at")
        .execute()
    )
    return res.data or []


def list_all_api_keys() -> list[dict[str, Any]]:
    """Metadata only (no ciphertext) for ALL admins' keys. Leader-only."""
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_API_KEYS)
        .select("key_id, admin_id, provider, key_label, key_last4, is_active, created_at, updated_at")
        .order("admin_id")
        .order("created_at")
        .execute()
    )
    return res.data or []


def get_api_key_row(key_id: str) -> dict[str, Any] | None:
    """Full row INCLUDING encrypted_key. Callers must enforce access control."""
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_API_KEYS)
        .select("*")
        .eq("key_id", key_id)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def get_active_key_ciphertext(admin_id: str, provider: str = "gemini") -> dict[str, Any] | None:
    """
    The most recent ACTIVE key row (incl. ciphertext) for an admin+provider.
    Used by the pipeline key resolver to fetch the raw key for a given admin.
    """
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_API_KEYS)
        .select("*")
        .eq("admin_id", admin_id)
        .eq("provider", provider)
        .eq("is_active", True)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def update_api_key(key_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_API_KEYS)
        .update(patch)
        .eq("key_id", key_id)
        .execute()
    )
    return res.data[0] if res.data else None


def delete_api_key(key_id: str) -> bool:
    res = (
        get_client()
        .schema(_SCHEMA)
        .table(_API_KEYS)
        .delete()
        .eq("key_id", key_id)
        .execute()
    )
    return bool(res.data)
