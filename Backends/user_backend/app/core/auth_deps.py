"""
core/auth_deps.py — FastAPI auth dependencies.

Bridges a verified Supabase JWT to an app_users identity, and exposes two
dependencies endpoints use:

  require_user   — 401 if no valid token. Use on chat/recommendation routes.
  optional_user  — returns the resolved user or None. Use where login is optional
                   (so a signed-in user is recognised but anonymous still works).

First-login MERGE: when a logged-in user is seen for the first time, we bind their
auth id to an app_users row AND carry over any anonymous history. The frontend
passes its anonymous session_uuid via the `X-Anon-Session` header on the first
authenticated call; if that anonymous identity has conversations, they're
reassigned to the account. This is the one place the anonymous→account handoff
happens; it's idempotent (a returning user just resolves to their existing row).
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import Depends, Header, HTTPException, Request

from app.core.config import AUTH_REQUIRED_FOR_CHAT
from app.repositories import user_repository
from app.services import auth_service, session_service

logger = logging.getLogger(__name__)


def _bearer_token(request: Request) -> str | None:
    auth = request.headers.get("Authorization") or request.headers.get("authorization")
    if not auth:
        return None
    parts = auth.split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return None


async def _resolve_authenticated_user(
    request: Request,
    token: str,
    anon_session: str | None,
) -> dict:
    """Verify the token, resolve/link the app_users row, merge anon history on
    first login. Returns the app_users row. Raises AuthError on a bad token.

    Verification goes through verify_token_cached(request, ...) so it reuses the
    result the rate-limiter key function already computed for this request (and
    vice-versa) instead of doing a second signature check."""
    claims = auth_service.verify_token_cached(request, token)  # raises AuthError if invalid
    identity = auth_service.extract_identity(claims)
    auth_user_id = identity["auth_user_id"]
    if not auth_user_id:
        raise auth_service.AuthError("Token missing subject (sub).")

    # 1. Already linked? Return the existing account row.
    existing = await asyncio.to_thread(user_repository.get_user_by_auth_id, auth_user_id)
    if existing:
        await asyncio.to_thread(user_repository.touch_user, existing["user_id"])
        return existing

    # 2. First login for this auth id. Resolve/create the account anchor keyed by
    #    the auth id, link it, then merge any anonymous history.
    account = await asyncio.to_thread(user_repository.get_or_create_user, auth_user_id)
    linked = await asyncio.to_thread(
        user_repository.link_auth_to_user,
        account["user_id"], auth_user_id, email=identity.get("email"),
    )
    account = linked or account

    # 3. MERGE: if the browser handed us its anonymous session, move that
    #    anonymous identity's conversations into this account.
    if anon_session:
        try:
            anon_user_id = await session_service.resolve_user_id(anon_session)
            if anon_user_id and anon_user_id != account["user_id"]:
                # Only merge a genuinely anonymous source (never steal another
                # account's history).
                anon_row = await asyncio.to_thread(
                    user_repository.get_user_by_owner_key, anon_session
                )
                if anon_row and anon_row.get("is_anonymous", True) and not anon_row.get("auth_user_id"):
                    moved = await asyncio.to_thread(
                        user_repository.reassign_conversations,
                        anon_user_id, account["user_id"],
                    )
                    logger.info("first-login merge: %d conversations carried into account %s", moved, account["user_id"])
        except Exception as exc:
            # Merge failure must never block login — the account still works, the
            # anonymous history just isn't carried (recoverable later).
            logger.warning("first-login merge skipped (%s)", exc)

    return account


async def optional_user(
    request: Request,
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> dict | None:
    """Resolve the signed-in user if a valid token is present; else None.
    Never raises on a missing token (anonymous is allowed). A PRESENT but INVALID
    token is treated as anonymous rather than an error, so a stale token doesn't
    hard-fail an otherwise-anonymous-capable endpoint."""
    token = _bearer_token(request)
    if not token:
        return None
    try:
        return await _resolve_authenticated_user(request, token, x_anon_session)
    except auth_service.AuthError as exc:
        logger.info("optional_user: invalid token treated as anonymous: %s", exc)
        return None


async def require_user(
    request: Request,
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> dict:
    """Require a valid signed-in user; 401 otherwise. Use on chat/recommendation
    routes (login-gated per product decision)."""
    token = _bearer_token(request)
    if not token:
        raise HTTPException(
            status_code=401,
            detail="Sign in to use the phone-finder chat.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        return await _resolve_authenticated_user(request, token, x_anon_session)
    except auth_service.AuthError as exc:
        raise HTTPException(
            status_code=401,
            detail="Your session has expired or is invalid. Please sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc


async def user_for_chat(
    request: Request,
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> dict | None:
    """Auth dependency for chat / recommend / Q&A entry points.

    Honours the AUTH_REQUIRED_FOR_CHAT config switch, which until now was dead:
      - AUTH_REQUIRED_FOR_CHAT is True  → behaves like require_user (401 without a
        valid signed-in user). This is the global login wall for the funnel.
      - AUTH_REQUIRED_FOR_CHAT is False → behaves like optional_user (a signed-in
        user is recognised; anonymous callers are allowed through, bounded only by
        per-mode usage gates + rate limits).

    Browse/search/compare routes never use this dependency — they stay open to
    anonymous users regardless of the flag, matching the config docstring.
    """
    if AUTH_REQUIRED_FOR_CHAT:
        return await require_user(request, x_anon_session)
    return await optional_user(request, x_anon_session)
