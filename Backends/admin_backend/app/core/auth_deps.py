"""
app/core/auth_deps.py
======================
FastAPI dependencies that turn an incoming Bearer token into a verified admin
identity, and gate routes by permission level.

Verification is TWO-layered on every request:
  1. JWT signature + expiry (stateless, fast) via decode_session_token.
  2. Server-side session row: must exist, not be revoked, not be expired, and
     the token's jti hash must match the stored token_hash. The admin row must
     still be active. This is what makes force-logout and de-provisioning take
     effect immediately, and stops a stolen token once the session is revoked.

Dependencies exported:
  - get_current_admin        -> the authenticated admin dict (raises 401).
  - require_level(n)         -> factory; admin's level must be <= n (0 = highest
                               privilege). require_level(0) means leader-only.
  - require_leader           -> convenience alias for require_level(0).
  - require_admin            -> any authenticated admin (level 0 or 1).
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any, Callable

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.security import decode_session_token, hash_token_jti
from app.repositories.admin_repository import (
    get_admin_by_id,
    get_session,
    touch_session,
)

logger = logging.getLogger(__name__)

# auto_error=False so we can return a clean 401 with our own message rather than
# FastAPI's default, and so OPTIONS/preflight isn't rejected before CORS runs.
_bearer = HTTPBearer(auto_error=False)

_UNAUTHORIZED = HTTPException(status_code=401, detail="Not authenticated.")


def _parse_dt(value: Any) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        s = str(value).replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


async def get_current_admin(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict[str, Any]:
    """
    Resolve and fully validate the caller. Returns a dict:
        {
          "admin_id": str, "username": str, "permission_level": int,
          "session_id": str, "display_name": str | None,
          "must_change_password": bool,
        }
    Raises HTTP 401 on any failure. Never leaks which check failed in detail.
    """
    if creds is None or not creds.credentials:
        raise _UNAUTHORIZED

    token = creds.credentials

    # 1) Stateless JWT check.
    try:
        claims = decode_session_token(token)
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
    except jwt.InvalidTokenError:
        raise _UNAUTHORIZED

    session_id = claims.get("sid")
    admin_id = claims.get("sub")
    jti = claims.get("jti")
    if not session_id or not admin_id or not jti:
        raise _UNAUTHORIZED

    # 2) Server-side session validation.
    session = await asyncio.to_thread(get_session, session_id)
    if not session:
        raise _UNAUTHORIZED
    if session.get("revoked_at") is not None:
        raise HTTPException(status_code=401, detail="Session has been revoked. Please sign in again.")
    exp = _parse_dt(session.get("expires_at"))
    if exp is None or exp <= datetime.now(timezone.utc):
        raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
    # Pin the token to the session: the stored hash must match this token's jti.
    if session.get("token_hash") != hash_token_jti(jti):
        raise _UNAUTHORIZED

    # 3) Admin must still exist and be active.
    admin = await asyncio.to_thread(get_admin_by_id, admin_id)
    if not admin or not admin.get("is_active"):
        raise HTTPException(status_code=401, detail="Account is not active.")

    # Best-effort last-seen touch; never block the request on it.
    try:
        await asyncio.to_thread(touch_session, session_id)
    except Exception:  # noqa: BLE001
        pass

    return {
        "admin_id": admin["admin_id"],
        "username": admin["username"],
        "permission_level": admin["permission_level"],
        "display_name": admin.get("display_name"),
        "must_change_password": admin.get("must_change_password", False),
        "session_id": session_id,
    }


def require_level(max_level: int) -> Callable:
    """
    Dependency factory. The caller's permission_level must be <= max_level
    (lower number = more privilege). require_level(0) = leader only.
    require_level(1) = any admin (level 0 or 1).
    """
    async def _dep(admin: dict[str, Any] = Depends(get_current_admin)) -> dict[str, Any]:
        if admin["permission_level"] > max_level:
            raise HTTPException(
                status_code=403,
                detail="You do not have permission to perform this action.",
            )
        return admin

    return _dep


# Leader-only (level 0) convenience dependency.
require_leader = require_level(0)

# Any authenticated admin (level 0 or 1). Use this as the default gate on
# pipeline routers that every admin may operate.
require_admin = require_level(1)
