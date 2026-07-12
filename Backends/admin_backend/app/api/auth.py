"""
app/api/auth.py
===============
Admin authentication endpoints. Password-based only — NO Google OAuth by design,
because the admin surface is the sensitive area and a hijacked Google session
must never grant pipeline/commit access.

PREFIX: /auth

Endpoints:
    POST /auth/login            -> username + password -> session JWT (or reset-required)
    POST /auth/change-password  -> set a new password (required on first login)
    POST /auth/logout           -> revoke the current session
    GET  /auth/me               -> the current admin's identity

Flow highlights:
  - Login verifies argon2 hash, enforces account lockout after repeated failures,
    and issues a short-lived JWT bound to a server-side admin_sessions row.
  - If must_change_password is set (e.g. the seeded leader bootstrap), login
    returns 200 with {password_change_required: true} and a one-time, short
    "reset ticket" instead of a full session. The client must call
    /auth/change-password with that ticket before it can obtain a real session.
  - "Sign in every time": tokens are short-lived and the frontend holds them in
    memory only; there is no refresh token endpoint.

A future mobile-OTP second factor slots in between password success and token
issuance (the admins.mobile_number column already exists) — not enabled here.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, field_validator

from app.core.config import (
    ADMIN_MAX_FAILED_LOGINS,
    ADMIN_LOCKOUT_MINUTES,
    ADMIN_SESSION_TTL_MINUTES,
    JWT_SECRET_KEY,
)
from app.core.security import (
    create_session_token,
    hash_password,
    hash_token_jti,
    verify_password,
    needs_rehash,
    decode_session_token,
)
from app.core.auth_deps import get_current_admin
from app.core.activity_log import log_action
from app.core.rate_limiter import limiter
from app.core.supabase_client import get_client
from app.repositories.admin_repository import (
    get_admin_by_username,
    get_admin_by_id,
    insert_session,
    record_login_failure,
    record_login_success,
    revoke_session,
    set_password_hash,
    update_admin,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------

class LoginRequest(BaseModel):
    username: str
    password: str

    @field_validator("username")
    @classmethod
    def _norm_username(cls, v: str) -> str:
        # Trim only — do NOT force lowercase. Matching is case-insensitive at the
        # DB layer (ilike), so mixed-case usernames like The_TechGod_101 work.
        v = (v or "").strip()
        if not v:
            raise ValueError("username is required")
        return v


class ChangePasswordRequest(BaseModel):
    # Either an authenticated caller (Bearer) OR a reset_ticket from a
    # password_change_required login must be present. Enforced in the handler.
    reset_ticket: str | None = None
    current_password: str | None = None
    new_password: str
    # First-login profile setup (reset-ticket mode). On their first sign-in an
    # admin sets their own display name, may pick a new username to replace the
    # temporary one they were given, and sets their password. Both are optional
    # so authenticated password rotation (mode b) can omit them.
    display_name: str | None = None
    new_username: str | None = None

    @field_validator("new_password")
    @classmethod
    def _strong_enough(cls, v: str) -> str:
        if v is None or len(v) < 10:
            raise ValueError("New password must be at least 10 characters.")
        if v.lower() in {"changeme!transistor0", "password", "admin"}:
            raise ValueError("Choose a less predictable password.")
        return v

    @field_validator("new_username")
    @classmethod
    def _username_ok(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if v == "":
            return None
        if len(v) < 3:
            raise ValueError("Username must be at least 3 characters.")
        if any(c.isspace() for c in v):
            raise ValueError("Username cannot contain spaces.")
        return v

    @field_validator("display_name")
    @classmethod
    def _display_ok(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        return v or None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_RESET_TICKET_TTL_MIN = 10


def _client_ip(request: Request) -> str | None:
    if request.client and request.client.host:
        return request.client.host
    return None


def _update_session_token_hash(session_id: str, token_hash: str) -> None:
    (
        get_client()
        .schema("admin")
        .table("admin_sessions")
        .update({"token_hash": token_hash})
        .eq("session_id", session_id)
        .execute()
    )


def _issue_session_for(admin: dict, request: Request) -> dict:
    """Create a session row + JWT for a fully-authenticated admin.

    Two-step: insert the session row first (to obtain its id), mint the JWT
    carrying that id, then patch the row's token_hash so the token is bound to
    the session.
    """
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=ADMIN_SESSION_TTL_MINUTES)

    session_row = insert_session({
        "admin_id": admin["admin_id"],
        "token_hash": "pending",
        "issued_at": now.isoformat(),
        "expires_at": expires_at.isoformat(),
        "ip_address": _client_ip(request),
        "user_agent": request.headers.get("user-agent"),
    })
    session_id = session_row["session_id"]

    token, jti, _exp = create_session_token(
        admin_id=admin["admin_id"],
        session_id=session_id,
        permission_level=admin["permission_level"],
        username=admin["username"],
    )
    _update_session_token_hash(session_id, hash_token_jti(jti))
    record_login_success(admin["admin_id"])

    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_at": expires_at.isoformat(),
        "admin": {
            "admin_id": admin["admin_id"],
            "username": admin["username"],
            "permission_level": admin["permission_level"],
            "display_name": admin.get("display_name"),
        },
    }


def _make_reset_ticket(admin: dict) -> str:
    """
    A short-lived JWT that ONLY authorizes a password change for this admin.
    Distinct from a session token: it carries scope='pwd_reset' and no session id,
    so it can never be used as a Bearer session (get_current_admin requires sid).
    """
    import jwt
    now = datetime.now(timezone.utc)
    payload = {
        "sub": admin["admin_id"],
        "scope": "pwd_reset",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=_RESET_TICKET_TTL_MIN)).timestamp()),
    }
    return jwt.encode(payload, JWT_SECRET_KEY, algorithm="HS256")


# ---------------------------------------------------------------------------
# POST /auth/login
# ---------------------------------------------------------------------------

@router.post("/login")
@limiter.limit("10/minute")
async def login(req: LoginRequest, request: Request):
    """
    Authenticate an admin. Returns either:
      - a session (access_token + admin), or
      - {password_change_required: true, reset_ticket} when the account must
        set a new password first (e.g. the seeded bootstrap leader).

    Uniform failure: bad username and bad password both return the same 401 so
    the endpoint doesn't reveal which usernames exist.
    """
    admin = await asyncio.to_thread(get_admin_by_username, req.username)

    invalid = HTTPException(status_code=401, detail="Invalid username or password.")

    if not admin:
        raise invalid

    if not admin.get("is_active"):
        raise HTTPException(status_code=403, detail="This account is disabled.")

    # Lockout check.
    locked_until = admin.get("locked_until")
    if locked_until:
        try:
            lu_dt = datetime.fromisoformat(str(locked_until).replace("Z", "+00:00"))
            if lu_dt.tzinfo is None:
                lu_dt = lu_dt.replace(tzinfo=timezone.utc)
            if lu_dt > datetime.now(timezone.utc):
                raise HTTPException(
                    status_code=423,
                    detail="Account temporarily locked due to failed logins. Try again later.",
                )
        except HTTPException:
            raise
        except ValueError:
            pass

    if not verify_password(req.password, admin["password_hash"]):
        new_count = int(admin.get("failed_login_count") or 0) + 1
        lock_iso: str | None = None
        if ADMIN_MAX_FAILED_LOGINS and new_count >= ADMIN_MAX_FAILED_LOGINS:
            lock_iso = (
                datetime.now(timezone.utc) + timedelta(minutes=ADMIN_LOCKOUT_MINUTES)
            ).isoformat()
        await asyncio.to_thread(
            record_login_failure, admin["admin_id"], new_count, lock_iso
        )
        raise invalid

    # Password correct. Opportunistically upgrade the hash if params changed.
    if needs_rehash(admin["password_hash"]):
        try:
            await asyncio.to_thread(
                set_password_hash, admin["admin_id"], hash_password(req.password)
            )
        except Exception:  # noqa: BLE001
            pass

    # Forced password change (e.g. bootstrap leader): do NOT issue a session yet.
    if admin.get("must_change_password"):
        await asyncio.to_thread(record_login_success, admin["admin_id"])  # clear fail count
        ticket = _make_reset_ticket(admin)
        logger.info("login: password_change_required for username=%s", admin["username"])
        return {
            "password_change_required": True,
            "reset_ticket": ticket,
            "message": "You must set a new password before continuing.",
        }

    session = await asyncio.to_thread(_issue_session_for, admin, request)
    logger.info(
        "login: success username=%s level=%d",
        admin["username"], admin["permission_level"],
    )
    log_action(
        action_type="login", admin=admin, request=request,
        target_kind="admin", target_id=admin["admin_id"],
        target_label=admin.get("display_name") or admin["username"],
    )
    return session


# ---------------------------------------------------------------------------
# POST /auth/change-password
# ---------------------------------------------------------------------------

@router.post("/change-password")
@limiter.limit("10/minute")
async def change_password(req: ChangePasswordRequest, request: Request):
    """
    Set a new password. Two entry modes:

      (a) Reset-ticket mode: caller passes reset_ticket from a
          password_change_required login. No current_password needed. On success
          a full session is issued so the admin lands logged in.

      (b) Authenticated mode: an already-logged-in admin passes a valid Bearer
          token AND their current_password to rotate their own password.
    """
    admin: dict | None = None
    issue_session = False

    if req.reset_ticket:
        try:
            claims = decode_session_token(req.reset_ticket)
        except Exception:  # noqa: BLE001
            raise HTTPException(status_code=401, detail="Reset ticket is invalid or expired.")
        if claims.get("scope") != "pwd_reset" or not claims.get("sub"):
            raise HTTPException(status_code=401, detail="Reset ticket is invalid.")
        admin = await asyncio.to_thread(get_admin_by_id, claims["sub"])
        if not admin:
            raise HTTPException(status_code=401, detail="Reset ticket is invalid.")
        issue_session = True
    else:
        auth_header = request.headers.get("authorization", "")
        if not auth_header.lower().startswith("bearer "):
            raise HTTPException(
                status_code=401,
                detail="Provide either a reset_ticket or a valid session with current_password.",
            )
        token = auth_header.split(" ", 1)[1]
        try:
            claims = decode_session_token(token)
        except Exception:  # noqa: BLE001
            raise HTTPException(status_code=401, detail="Session invalid or expired.")
        admin = await asyncio.to_thread(get_admin_by_id, claims.get("sub", ""))
        if not admin:
            raise HTTPException(status_code=401, detail="Session invalid.")
        if not req.current_password or not verify_password(
            req.current_password, admin["password_hash"]
        ):
            raise HTTPException(status_code=401, detail="Current password is incorrect.")

    # Prevent reusing the same password.
    if verify_password(req.new_password, admin["password_hash"]):
        raise HTTPException(
            status_code=400, detail="New password must differ from the current one."
        )

    # First-login profile setup (reset-ticket mode only): apply the admin's
    # chosen display name and, optionally, a new username replacing the temporary
    # one. Username must be unique (case-insensitive). We do this BEFORE writing
    # the password so a username collision aborts without half-applying changes.
    if issue_session:
        profile_patch: dict = {}
        if req.display_name is not None:
            profile_patch["display_name"] = req.display_name
        if req.new_username and req.new_username.lower() != admin["username"].lower():
            clash = await asyncio.to_thread(get_admin_by_username, req.new_username)
            if clash and clash["admin_id"] != admin["admin_id"]:
                raise HTTPException(
                    status_code=409,
                    detail=f"The username {req.new_username!r} is already taken.",
                )
            profile_patch["username"] = req.new_username
        if profile_patch:
            await asyncio.to_thread(update_admin, admin["admin_id"], profile_patch)

    new_hash = hash_password(req.new_password)
    await asyncio.to_thread(set_password_hash, admin["admin_id"], new_hash)
    logger.info("change-password: updated for admin_id=%s", admin["admin_id"])

    log_action(
        action_type="password_change", admin=admin, request=request,
        target_kind="admin", target_id=admin["admin_id"],
        target_label=admin.get("display_name") or admin.get("username"),
        metadata={"first_login_reset": issue_session},
    )

    if issue_session:
        fresh = await asyncio.to_thread(get_admin_by_id, admin["admin_id"])
        session = await asyncio.to_thread(_issue_session_for, fresh, request)
        return {"password_changed": True, **session}

    return {"password_changed": True}


# ---------------------------------------------------------------------------
# POST /auth/logout
# ---------------------------------------------------------------------------

@router.post("/logout")
async def logout(admin: dict = Depends(get_current_admin)):
    """Revoke the current session. The token becomes unusable immediately."""
    await asyncio.to_thread(revoke_session, admin["session_id"])
    logger.info("logout: username=%s session=%s", admin["username"], admin["session_id"])
    log_action(
        action_type="logout", admin=admin,
        target_kind="admin", target_id=admin["admin_id"],
        target_label=admin.get("display_name") or admin["username"],
    )
    return {"logged_out": True}


# ---------------------------------------------------------------------------
# GET /auth/me
# ---------------------------------------------------------------------------

@router.get("/me")
async def me(admin: dict = Depends(get_current_admin)):
    """Return the authenticated admin's identity (for frontend hydration)."""
    return {
        "admin_id": admin["admin_id"],
        "username": admin["username"],
        "permission_level": admin["permission_level"],
        "display_name": admin.get("display_name"),
        "must_change_password": admin.get("must_change_password", False),
    }
