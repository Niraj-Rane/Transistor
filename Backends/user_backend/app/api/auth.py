"""
api/auth.py — Auth lifecycle endpoints owned by THIS backend.

Login itself happens in the browser via supabase-js (the backend never sees a
password or issues a token). These endpoints cover what the backend owns:

  GET  /auth/me      — verify the caller's token, resolve their account, and (on
                       first login) link + merge anonymous history. The frontend
                       calls this right after a successful supabase-js login,
                       passing its anonymous session via X-Anon-Session so that
                       history carries over.
  POST /auth/profile — set basic profile fields (display_name / locale / country).

There is deliberately NO login/password endpoint here: credentials never touch
this backend.
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.auth_deps import require_user
from app.core.limiter import limiter
from app.repositories import user_repository

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])


@router.get("/me")
@limiter.limit("30/minute")
async def me(request: Request, user: dict = Depends(require_user)) -> JSONResponse:
    """
    GET /auth/me

    Returns the resolved account for a valid token. The heavy lifting (verify,
    link on first login, merge anonymous history via the X-Anon-Session header)
    happens inside require_user. The frontend calls this once after login to
    confirm the session and trigger the one-time merge.
    """
    return JSONResponse({
        "user_id": user["user_id"],
        "auth_user_id": user.get("auth_user_id"),
        "is_anonymous": user.get("is_anonymous", False),
        "display_name": user.get("display_name"),
        "locale": user.get("locale"),
        "country": user.get("country"),
    })


class ProfileUpdate(BaseModel):
    display_name: str | None = Field(default=None, max_length=120)
    locale: str | None = Field(default=None, max_length=16)
    country: str | None = Field(default=None, max_length=8)


@router.post("/profile")
@limiter.limit("20/minute")
async def update_profile(
    request: Request,
    body: ProfileUpdate,
    user: dict = Depends(require_user),
) -> JSONResponse:
    """Set basic (non-auth) profile fields for the signed-in user."""
    updated = await asyncio.to_thread(
        user_repository.update_basic_profile,
        user["user_id"],
        display_name=body.display_name,
        locale=body.locale,
        country=body.country,
    )
    row = updated or user
    return JSONResponse({
        "user_id": row["user_id"],
        "display_name": row.get("display_name"),
        "locale": row.get("locale"),
        "country": row.get("country"),
    })
