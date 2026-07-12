"""
app/api/admins.py
=================
Admin management + per-admin API-key management.

PREFIX: /admins

Two concerns:

  A) Admin accounts (leader-only, permission_level 0):
       GET    /admins                      -> list all admins
       POST   /admins                      -> create a new admin (level 1 by default)
       PATCH  /admins/{admin_id}           -> update display_name / is_active / level / mobile
       POST   /admins/{admin_id}/reset-password -> force a password reset
       POST   /admins/{admin_id}/revoke-sessions -> force-logout an admin

  B) API keys (self-service for every admin, with a leader override):
       GET    /admins/api-keys             -> list MY keys (leader: pass ?all=true for everyone's)
       POST   /admins/api-keys             -> add a key for ME (leader may target another admin)
       PATCH  /admins/api-keys/{key_id}    -> activate/deactivate/relabel
       DELETE /admins/api-keys/{key_id}    -> remove a key

Access model (enforced here, not by RLS, because the backend uses service-role):
  - Level 0 (leader): full access to all admins and all API keys.
  - Level 1 (admin) : may manage only THEIR OWN API keys; cannot touch accounts.
Raw key values are Fernet-encrypted before storage and NEVER returned by any
endpoint — responses only ever expose provider/label/last4/is_active.
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, field_validator

from app.core.auth_deps import get_current_admin, require_leader
from app.core.activity_log import log_action
from app.core.rate_limiter import limiter
from app.core.security import encrypt_api_key, hash_password, last4
from app.repositories.admin_repository import (
    delete_api_key,
    get_api_key_row,
    insert_admin,
    insert_api_key,
    list_admins,
    list_all_api_keys,
    list_api_keys_for_admin,
    get_admin_by_id,
    get_admin_by_username,
    revoke_all_sessions_for_admin,
    update_admin,
    update_api_key,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admins", tags=["admins"])


# ===========================================================================
# A) Admin accounts — leader only
# ===========================================================================

class CreateAdminRequest(BaseModel):
    username: str
    password: str
    display_name: str | None = None
    email: str | None = None
    mobile_number: str | None = None
    permission_level: int = 1  # new admins default to level 1

    @field_validator("username")
    @classmethod
    def _norm_username(cls, v: str) -> str:
        # Trim only — preserve the chosen casing. Duplicate detection is
        # case-insensitive (get_admin_by_username uses ilike), so this won't
        # allow Niraj + niraj to coexist.
        v = (v or "").strip()
        if len(v) < 3:
            raise ValueError("username must be at least 3 characters")
        return v

    @field_validator("password")
    @classmethod
    def _pw_len(cls, v: str) -> str:
        if not v or len(v) < 10:
            raise ValueError("password must be at least 10 characters")
        return v

    @field_validator("permission_level")
    @classmethod
    def _level_range(cls, v: int) -> int:
        if v not in (0, 1):
            raise ValueError("permission_level must be 0 (leader) or 1 (admin)")
        return v


class UpdateAdminRequest(BaseModel):
    display_name: str | None = None
    email: str | None = None
    mobile_number: str | None = None
    is_active: bool | None = None
    permission_level: int | None = None

    @field_validator("permission_level")
    @classmethod
    def _level_range(cls, v: int | None) -> int | None:
        if v is not None and v not in (0, 1):
            raise ValueError("permission_level must be 0 (leader) or 1 (admin)")
        return v


@router.get("")
async def get_admins(leader: dict = Depends(require_leader)):
    """List all admin accounts (leader only). No password hashes returned."""
    admins = await asyncio.to_thread(list_admins)
    return {"admins": admins, "count": len(admins)}


# ===========================================================================
# Infrastructure keys (God-only, read-only) — last4 view of shared env secrets
# ===========================================================================
# These are the backend's OWN shared secrets, held in environment variables
# (host env vars in production, .env locally), NOT in the DB vault. This endpoint
# returns ONLY the last 4 characters of each — the full value never leaves the
# server. The Supabase URL is not secret (it ships in every frontend request),
# so it is returned in full. JWT secret, encryption master key, and session
# config are DELIBERATELY excluded: exposing even their last4 gives an attacker
# a foothold, and they're operator-only anyway.

def _last4(v: str | None) -> str | None:
    if not v:
        return None
    return v[-4:] if len(v) >= 4 else v


@router.get("/infrastructure-keys")
async def get_infrastructure_keys(leader: dict = Depends(require_leader)):
    """God-only. Masked (last4) view of the shared/infrastructure secrets that
    live in environment variables. Never returns a full secret value (except the
    Supabase URL and proxy host/port/scheme, which are not secrets).

    Order is fixed to match the operator's mental model:
      Supabase URL, Supabase service-role, Firecrawl, Proxy (expandable),
      Gemini, then each YouTube Data key.
    """
    from app.core import config as cfg

    items: list[dict] = [
        {
            "name": "Supabase URL",
            "provider": "supabase_url",
            "present": bool(cfg.SUPABASE_URL),
            "full": cfg.SUPABASE_URL or None,   # public, shown in full
            "last4": None,
            "note": "public",
        },
        {
            "name": "Supabase Service Role Key",
            "provider": "supabase",
            "present": bool(cfg.SUPABASE_SERVICE_ROLE_KEY),
            "last4": _last4(cfg.SUPABASE_SERVICE_ROLE_KEY),
            "note": None,
        },
        {
            "name": "Firecrawl API",
            "provider": "firecrawl",
            "present": bool(cfg.FIRECRAWL_API_KEY),
            "last4": _last4(cfg.FIRECRAWL_API_KEY),
            "note": None,
        },
        {
            "name": "Residential Proxy",
            "provider": "proxy",
            "present": bool(cfg.PROXY_ENABLED and cfg.PROXY_HOST),
            "last4": None,
            "note": "enabled" if cfg.PROXY_ENABLED else "disabled",
            # Expandable sub-fields. Host/port/scheme/enabled are not secrets and
            # are shown in full; username/password are masked to last4.
            "children": [
                {"name": "Proxy Enabled",  "full": str(cfg.PROXY_ENABLED).lower()},
                {"name": "Proxy Schema",   "full": cfg.PROXY_SCHEME or None},
                {"name": "Proxy Host",     "full": cfg.PROXY_HOST or None},
                {"name": "Proxy Port",     "full": cfg.PROXY_PORT or None},
                {"name": "Proxy Username", "last4": _last4(cfg.PROXY_USERNAME)},
                {"name": "Proxy Password", "last4": _last4(cfg.PROXY_PASSWORD)},
            ],
        },
        {
            "name": "Gemini API key",
            "provider": "gemini",
            "present": bool(cfg.GEMINI_API_KEY),
            "last4": _last4(cfg.GEMINI_API_KEY),
            "note": None,
        },
    ]

    # Each YouTube Data key listed individually. The first is the primary; any
    # additional ones are numbered (2, 3, …) matching the .env convention.
    yt_keys = cfg.YOUTUBE_DATA_API_KEYS
    for i, k in enumerate(yt_keys):
        items.append({
            "name": "Youtube Data API Key" if i == 0 else f"Youtube Data API key {i + 1}",
            "provider": "youtube",
            "present": bool(k),
            "last4": _last4(k),
            "note": None,
        })
    if not yt_keys:
        items.append({
            "name": "Youtube Data API Key",
            "provider": "youtube",
            "present": False,
            "last4": None,
            "note": None,
        })

    return {"infrastructure_keys": items}


@router.post("")
@limiter.limit("20/minute")
async def create_admin(req: CreateAdminRequest, request: Request, leader: dict = Depends(require_leader)):
    """
    Create a new admin (leader only). The new admin is created with
    must_change_password=true so the leader-chosen password is a one-time
    bootstrap the new admin must replace on first login.
    """
    existing = await asyncio.to_thread(get_admin_by_username, req.username)
    if existing:
        raise HTTPException(status_code=409, detail=f"Username {req.username!r} already exists.")

    payload = {
        "username": req.username,
        "password_hash": hash_password(req.password),
        "display_name": req.display_name,
        "email": req.email,
        "mobile_number": req.mobile_number,
        "permission_level": req.permission_level,
        "must_change_password": True,
        "is_active": True,
    }
    row = await asyncio.to_thread(insert_admin, payload)
    logger.info(
        "create_admin: username=%s level=%d by leader=%s",
        req.username, req.permission_level, leader["username"],
    )
    log_action(
        action_type="admin_create", admin=leader,
        target_kind="admin", target_id=row["admin_id"], target_label=row["username"],
        metadata={"permission_level": row["permission_level"]},
    )
    return {
        "admin_id": row["admin_id"],
        "username": row["username"],
        "permission_level": row["permission_level"],
        "must_change_password": True,
    }


@router.patch("/{admin_id}")
async def patch_admin(
    admin_id: str,
    req: UpdateAdminRequest,
    leader: dict = Depends(require_leader),
):
    """Update an admin's mutable fields (leader only)."""
    target = await asyncio.to_thread(get_admin_by_id, admin_id)
    if not target:
        raise HTTPException(status_code=404, detail="Admin not found.")

    # Guard: don't let the leader accidentally demote or disable themselves and
    # lock everyone out. A leader must remain to manage the system.
    if target["permission_level"] == 0 and admin_id == leader["admin_id"]:
        if req.permission_level == 1 or req.is_active is False:
            raise HTTPException(
                status_code=400,
                detail="You cannot demote or disable your own leader account.",
            )

    patch = {k: v for k, v in req.model_dump().items() if v is not None}
    if not patch:
        raise HTTPException(status_code=400, detail="No fields to update.")

    row = await asyncio.to_thread(update_admin, admin_id, patch)
    logger.info("patch_admin: admin_id=%s fields=%s by leader=%s",
                admin_id, list(patch.keys()), leader["username"])
    # Distinguish a deactivation from an ordinary field update so the timeline
    # can surface account-disable events prominently.
    _verb = "admin_deactivate" if patch.get("is_active") is False else "admin_update"
    log_action(
        action_type=_verb, admin=leader,
        target_kind="admin", target_id=admin_id,
        target_label=target.get("display_name") or target.get("username"),
        metadata={"fields": list(patch.keys())},
    )
    return {"admin_id": admin_id, "updated": list(patch.keys())}


@router.post("/{admin_id}/reset-password")
async def reset_admin_password(
    admin_id: str,
    leader: dict = Depends(require_leader),
):
    """
    Force a password reset for an admin: sets must_change_password=true and
    revokes all their sessions, so they must re-login and pick a new password.
    The leader does NOT set the new password here — the admin sets it themselves
    via the forced-reset login flow. (A leader can also just create a temporary
    password through PATCH if a hand-off password is needed.)
    """
    target = await asyncio.to_thread(get_admin_by_id, admin_id)
    if not target:
        raise HTTPException(status_code=404, detail="Admin not found.")

    await asyncio.to_thread(update_admin, admin_id, {"must_change_password": True})
    revoked = await asyncio.to_thread(revoke_all_sessions_for_admin, admin_id)
    logger.info("reset-password: admin_id=%s revoked=%d by leader=%s",
                admin_id, revoked, leader["username"])
    return {"admin_id": admin_id, "must_change_password": True, "sessions_revoked": revoked}


@router.post("/{admin_id}/revoke-sessions")
async def revoke_admin_sessions(
    admin_id: str,
    leader: dict = Depends(require_leader),
):
    """Force-logout an admin by revoking all their active sessions."""
    target = await asyncio.to_thread(get_admin_by_id, admin_id)
    if not target:
        raise HTTPException(status_code=404, detail="Admin not found.")
    revoked = await asyncio.to_thread(revoke_all_sessions_for_admin, admin_id)
    logger.info("revoke-sessions: admin_id=%s revoked=%d by leader=%s",
                admin_id, revoked, leader["username"])
    return {"admin_id": admin_id, "sessions_revoked": revoked}


# ===========================================================================
# B) API keys — self-service, with leader override
# ===========================================================================

class CreateApiKeyRequest(BaseModel):
    api_key: str
    provider: str = "gemini"
    key_label: str | None = None
    # Leader-only: target another admin's key vault. Ignored for level-1 callers.
    target_admin_id: str | None = None

    @field_validator("provider")
    @classmethod
    def _provider_ok(cls, v: str) -> str:
        # Admins may only add per-admin metered keys: Gemini and YouTube. Firecrawl,
        # Supabase, and the proxy are shared infrastructure the operator manages via
        # env vars — not addable through the vault.
        if v not in ("gemini", "youtube"):
            raise ValueError("provider must be 'gemini' or 'youtube'")
        return v

    @field_validator("api_key")
    @classmethod
    def _key_nonempty(cls, v: str) -> str:
        v = (v or "").strip()
        if len(v) < 8:
            raise ValueError("api_key looks too short to be valid")
        return v


class UpdateApiKeyRequest(BaseModel):
    is_active: bool | None = None
    key_label: str | None = None


def _is_leader(admin: dict) -> bool:
    return admin["permission_level"] == 0


@router.get("/api-keys")
async def get_api_keys(
    all: bool = Query(False, description="Leader only: list every admin's keys."),
    admin: dict = Depends(get_current_admin),
):
    """
    List API keys.
      - Level 1: always only your own keys.
      - Level 0: your own by default; pass ?all=true for everyone's.
    Ciphertext is never returned — only provider/label/last4/is_active.
    """
    if all:
        if not _is_leader(admin):
            raise HTTPException(status_code=403, detail="Only the leader can list all keys.")
        keys = await asyncio.to_thread(list_all_api_keys)
    else:
        keys = await asyncio.to_thread(list_api_keys_for_admin, admin["admin_id"])
    return {"api_keys": keys, "count": len(keys)}


@router.post("/api-keys")
@limiter.limit("20/minute")
async def create_api_key(req: CreateApiKeyRequest, request: Request, admin: dict = Depends(get_current_admin)):
    """
    Store a new API key for the calling admin (encrypted at rest).
    A leader may set target_admin_id to store a key into another admin's vault;
    a level-1 admin can only add keys to their own vault.
    """
    owner_id = admin["admin_id"]
    if req.target_admin_id and req.target_admin_id != admin["admin_id"]:
        if not _is_leader(admin):
            raise HTTPException(
                status_code=403,
                detail="Only the leader can add keys for another admin.",
            )
        target = await asyncio.to_thread(get_admin_by_id, req.target_admin_id)
        if not target:
            raise HTTPException(status_code=404, detail="Target admin not found.")
        owner_id = req.target_admin_id

    payload = {
        "admin_id": owner_id,
        "provider": req.provider,
        "key_label": req.key_label,
        "encrypted_key": encrypt_api_key(req.api_key),
        "key_last4": last4(req.api_key),
        "is_active": True,
    }
    try:
        row = await asyncio.to_thread(insert_api_key, payload)
    except Exception as exc:  # noqa: BLE001
        msg = str(exc).lower()
        if "23505" in msg or "duplicate" in msg or "unique" in msg:
            raise HTTPException(
                status_code=409,
                detail="A key with this provider and label already exists for this admin.",
            )
        logger.error("create_api_key failed for admin=%s: %s", owner_id, exc)
        raise HTTPException(status_code=500, detail="Could not store API key.")

    logger.info(
        "create_api_key: key_id=%s provider=%s owner=%s by=%s",
        row["key_id"], req.provider, owner_id, admin["username"],
    )
    log_action(
        action_type="api_key_set", admin=admin,
        target_kind="api_key", target_id=row["key_id"],
        target_label=f"{req.provider} ·…{row.get('key_last4') or ''}",
        metadata={"provider": req.provider, "owner_admin_id": owner_id,
                  "for_other_admin": owner_id != admin["admin_id"]},
    )
    return {
        "key_id": row["key_id"],
        "admin_id": owner_id,
        "provider": row["provider"],
        "key_label": row.get("key_label"),
        "key_last4": row.get("key_last4"),
        "is_active": row["is_active"],
    }


def _can_touch_key(admin: dict, key_row: dict) -> bool:
    """Leader may touch any key; a level-1 admin only their own."""
    return _is_leader(admin) or key_row["admin_id"] == admin["admin_id"]


@router.patch("/api-keys/{key_id}")
async def patch_api_key(
    key_id: str,
    req: UpdateApiKeyRequest,
    admin: dict = Depends(get_current_admin),
):
    """Activate/deactivate or relabel a key. Owner or leader only."""
    row = await asyncio.to_thread(get_api_key_row, key_id)
    if not row:
        raise HTTPException(status_code=404, detail="API key not found.")
    if not _can_touch_key(admin, row):
        raise HTTPException(status_code=403, detail="You can only manage your own API keys.")

    patch = {k: v for k, v in req.model_dump().items() if v is not None}
    if not patch:
        raise HTTPException(status_code=400, detail="No fields to update.")
    await asyncio.to_thread(update_api_key, key_id, patch)
    logger.info("patch_api_key: key_id=%s fields=%s by=%s",
                key_id, list(patch.keys()), admin["username"])
    return {"key_id": key_id, "updated": list(patch.keys())}


@router.delete("/api-keys/{key_id}")
async def remove_api_key(key_id: str, admin: dict = Depends(get_current_admin)):
    """Delete a key. Owner or leader only."""
    row = await asyncio.to_thread(get_api_key_row, key_id)
    if not row:
        raise HTTPException(status_code=404, detail="API key not found.")
    if not _can_touch_key(admin, row):
        raise HTTPException(status_code=403, detail="You can only manage your own API keys.")
    ok = await asyncio.to_thread(delete_api_key, key_id)
    logger.info("remove_api_key: key_id=%s deleted=%s by=%s", key_id, ok, admin["username"])
    log_action(
        action_type="api_key_delete", admin=admin,
        target_kind="api_key", target_id=key_id,
        target_label=f"{row.get('provider') or 'key'} ·…{row.get('key_last4') or ''}",
        metadata={"provider": row.get("provider"), "owner_admin_id": row.get("admin_id")},
    )
    return {"key_id": key_id, "deleted": ok}
