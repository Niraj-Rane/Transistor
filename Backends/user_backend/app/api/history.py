"""
api/history.py — Chat-history surface (read-only, ownership-scoped)

Endpoints:
  GET  /history/me                        — signed-in user's past chats (token-scoped)
  GET  /history/me/{conversation_id}      — signed-in reopen payload
  GET  /history/anon                      — anonymous list; session id in X-Anon-Session header
  GET  /history/anon/{conversation_id}    — anonymous reopen; session id in X-Anon-Session header

Ownership: every read is gated on the app_users.user_id resolved from the owner
key — the signed-in account for /me, or the anonymous session UUID for /anon.
A caller can only ever see and open conversations they own — a conversation_id
they don't own returns 404.

SECURITY (IDOR hardening): the anonymous session UUID is the *only* proof of
ownership for anonymous history, so it must NOT travel in the URL path where it
leaks through browser history, shared links, Referer headers, and proxy/CDN
access logs. It is therefore carried in the X-Anon-Session request header instead
(headers are not logged in URLs and are not sent as Referer). The legacy path
-param routes have been removed.

Past recommendations are re-rendered directly from the persisted shortlist blob;
no Gemini call is made when reopening a conversation.
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse

from app.core.auth_deps import require_user
from app.core.limiter import limiter
from app.core.models import BuyerProfile
from app.repositories import history_repository, profile_repository
from app.services import session_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/history", tags=["history"])


async def _build_list_response(user_id: str) -> JSONResponse:
    conversations = await asyncio.to_thread(
        history_repository.list_conversations_for_user, user_id
    )
    return JSONResponse({"conversations": conversations})


async def _build_reopen_response(user_id: str, conversation_id: str) -> JSONResponse:
    convo = await asyncio.to_thread(
        history_repository.get_conversation_for_owner, conversation_id, user_id
    )
    if not convo:
        # Either it doesn't exist or isn't owned by this user — same 404 so
        # ownership can't be probed.
        raise HTTPException(status_code=404, detail="Conversation not found.")

    messages, recommendations, profile_row = await asyncio.gather(
        asyncio.to_thread(history_repository.get_full_messages, conversation_id),
        asyncio.to_thread(history_repository.get_all_recommendations, conversation_id),
        asyncio.to_thread(profile_repository.get_profile, conversation_id),
    )

    profile = None
    if profile_row:
        profile_row["conversation_id"] = conversation_id
        profile = BuyerProfile.from_db_row(profile_row).model_dump()

    can_resume_qa = convo.get("status") == "active" and convo.get("phase") == "qa"

    return JSONResponse({
        "conversation": {
            "conversation_id": convo["conversation_id"],
            "phase": convo["phase"],
            "status": convo["status"],
            "mode": convo.get("mode", "standard"),
            "turn_count": convo.get("turn_count", 0),
            "post_reco_turns": convo.get("post_reco_turns", 0),
            "created_at": convo.get("created_at"),
            "last_active_at": convo.get("last_active_at"),
        },
        "profile": profile,
        "messages": [_shape_message(m) for m in messages],
        "recommendations": [_shape_recommendation(r) for r in recommendations],
        "can_resume_qa": can_resume_qa,
    })


# ── Token-scoped (authenticated) history ─────────────────────────────────────
# These resolve the owner from the signed-in user (not a path session_uuid), so a
# logged-in user sees ALL their history — including conversations merged in from
# their pre-login anonymous sessions. Declared BEFORE the {session_uuid} routes
# so 'me' is never captured as a session id.

@router.get("/me")
@limiter.limit("60/minute")
async def list_my_history(
    request: Request, user: dict = Depends(require_user)
) -> JSONResponse:
    """GET /history/me — the signed-in user's past conversations (account-scoped)."""
    return await _build_list_response(user["user_id"])


@router.get("/me/{conversation_id}")
@limiter.limit("60/minute")
async def reopen_my_conversation(
    request: Request, conversation_id: str, user: dict = Depends(require_user)
) -> JSONResponse:
    """GET /history/me/{conversation_id} — reopen one of the signed-in user's
    conversations. Ownership-checked against the account; 404 otherwise."""
    return await _build_reopen_response(user["user_id"], conversation_id)


@router.get("/anon")
@limiter.limit("60/minute")  # read-only; generous
async def list_anon_history(
    request: Request,
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> JSONResponse:
    """
    GET /history/anon      (session id in the X-Anon-Session header)

    Anonymous (session-scoped) history list for the pre-login case; the signed-in
    app uses /history/me instead. The session UUID is read from the
    X-Anon-Session header — NOT the URL path — so it can't leak via logs/Referer.

    Returns {"conversations": []} when the header is absent or the owner has no
    history — never 404s on an unknown/first-time session (a new visitor simply
    has an empty list).
    """
    if not x_anon_session:
        return JSONResponse({"conversations": []})
    user_id = await session_service.resolve_user_id(x_anon_session)
    if not user_id:
        return JSONResponse({"conversations": []})
    return await _build_list_response(user_id)


@router.get("/anon/{conversation_id}")
@limiter.limit("60/minute")
async def reopen_anon_conversation(
    request: Request,
    conversation_id: str,
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> JSONResponse:
    """
    GET /history/anon/{conversation_id}   (session id in the X-Anon-Session header)

    Full payload to REOPEN a past anonymous conversation in the UI:
      - conversation: id, phase, status, turn counts, timestamps
      - profile:      the BuyerProfile snapshot (from buyer_profiles)
      - messages:     full transcript, oldest-first, for chat re-render
      - recommendations: every past shortlist for this conversation (cards +
                         explanations + highlights), re-rendered from the stored
                         blob — NO model re-run
      - can_resume_qa: True if the conversation is active and in the 'qa' phase.

    Ownership-checked: the owner is resolved from the X-Anon-Session header (never
    the URL path). A missing header or a conversation_id not owned by this
    session returns the same 404, so ownership can't be probed.
    """
    if not x_anon_session:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    user_id = await session_service.resolve_user_id(x_anon_session)
    if not user_id:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return await _build_reopen_response(user_id, conversation_id)


# ── shaping helpers ──────────────────────────────────────────────────────────

def _shape_message(m: dict) -> dict:
    entry: dict = {
        "message_id": m["message_id"],
        "role": m["role"],
        "content": m["content"],
        "turn_index": m["turn_index"],
        "created_at": m.get("created_at"),
    }
    if m.get("question_id"):
        entry["question_id"] = m["question_id"]
    if m.get("answer_option"):
        entry["answer_option"] = m["answer_option"]
    if m.get("qa_intent"):
        entry["qa_intent"] = m["qa_intent"]
    if m.get("signal_score_after") is not None:
        entry["signal_score_after"] = m["signal_score_after"]
    return entry


def _shape_recommendation(r: dict) -> dict:
    """Re-render payload for one past recommendation. The shortlist blob already
    holds cards + explanations + requirement_highlights, so this is a passthrough
    of the persisted result — no recompute."""
    return {
        "recommendation_id": r["recommendation_id"],
        "created_at": r.get("created_at"),
        "mode": r.get("mode"),
        "query_string": r.get("query_string"),
        "candidate_count": r.get("candidate_count"),
        "shortlist": r.get("shortlist", []),
    }
