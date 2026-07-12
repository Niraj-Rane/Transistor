"""
Task U7.4 — Q&A Endpoint

POST /conversation/qa

Phase 3 endpoint: post-recommendation free-text Q&A.
Enforces deterministic turn caps (QA_SOFT_CAP, QA_HARD_CAP from config).
Routes between follow-up answers and new-search re-runs.
"""

from __future__ import annotations

import asyncio
import logging
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from app.core.auth_deps import optional_user, user_for_chat
from app.core.config import MESSAGE_MAX_LEN, QA_HARD_CAP, QA_SOFT_CAP
from app.core.limiter import limiter
from app.core.models import BuyerProfile
from app.repositories import (
    analytics_repository,
    conversation_repository,
    recommendation_repository,
    user_activity_repository,
)
from app.services import (
    profile_service,
    qa_service,
    safety_service,
    session_service,
)

logger = logging.getLogger(__name__)


def _key_session_uuid(request: Request) -> str:
    """
    G4 — Per-session rate-limit key for /conversation/qa.
    Reads session_uuid from request.state (set by the endpoint just before
    the limiter checks it). Falls back to remote IP so the key is never empty.
    """
    return getattr(request.state, "session_uuid_for_limit", None) or request.client.host


router = APIRouter(tags=["qa"])


class QARequest(BaseModel):
    conversation_id: str
    message: str = Field(max_length=MESSAGE_MAX_LEN)

    @field_validator("conversation_id")
    @classmethod
    def validate_uuid(cls, v: str) -> str:
        """U8.4 — Reject non-UUID conversation_id at the boundary."""
        try:
            uuid.UUID(v, version=4)
        except ValueError:
            raise ValueError("conversation_id must be a valid UUID v4.")
        return v


@router.post("/conversation/qa")
@limiter.limit("20/minute;200/hour")  # U8.2 — per-IP rate limit
@limiter.limit("50/hour", key_func=_key_session_uuid)  # G4 — per-session cap
async def conversation_qa(
    request: Request,
    body: QARequest,
    user: dict | None = Depends(user_for_chat),
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> JSONResponse:  # request MUST be first — see limiter.py (m25)
    """
    POST /conversation/qa

    Handles post-recommendation Q&A. Enforces turn caps deterministically.

    Routing:
      followup  → answer from compact_grounding (+ on-demand depth fetch)
      new_search → re-run orchestrator with updated criteria, reset counter

    Turn cap responses:
      post_reco_turns >= QA_HARD_CAP → action='force_new_conversation'
      post_reco_turns >= QA_SOFT_CAP → notice attached to response

    Response:
      {
        answer: str,
        route: 'followup' | 'new_search',
        action?: 'force_new_conversation',
        notice?: str,
        shortlist?: [...],     # only on new_search
        post_reco_turns: int,
      }
    """
    # ── 1. Load and validate conversation ────────────────────────────────────
    convo_row = await session_service._load_conversation_row(body.conversation_id)
    if not convo_row:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if convo_row["status"] != "active":
        raise HTTPException(status_code=409, detail="Conversation is no longer active.")
    # Ownership: a signed-in user, or the anonymous owner via X-Anon-Session,
    # may act on this conversation.
    if not await session_service.resolve_ownership_match(convo_row.get("user_id"), user, x_anon_session):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if convo_row["phase"] != "qa":
        raise HTTPException(
            status_code=409,
            detail=(
                f"Conversation is in phase '{convo_row['phase']}', not 'qa'. "
                f"Run /recommend first."
            ),
        )

    # G4 — attach session_uuid to request.state so _key_session_uuid can
    # read it when slowapi evaluates the per-session limit decorator.
    request.state.session_uuid_for_limit = convo_row.get("session_uuid")

    # ── 2. Deterministic cap check ────────────────────────────────────────────
    post_reco_turns = convo_row.get("post_reco_turns", 0)

    if post_reco_turns >= QA_HARD_CAP:
        old_profile = await profile_service.load_profile(body.conversation_id)
        new_session, new_convo_id, _, _ = await session_service.start_new_conversation(
            session_uuid=convo_row.get("session_uuid"),
            parent_conversation_id=body.conversation_id,
        )

        if old_profile:
            carry = BuyerProfile(
                conversation_id=new_convo_id,
                budget_min=old_profile.budget_min,
                budget_max=old_profile.budget_max,
                budget_band=old_profile.budget_band,
                primary_use=old_profile.primary_use,
                performance_priority=old_profile.performance_priority,
                camera_importance=old_profile.camera_importance,
                brand_include=list(old_profile.brand_include),
                brand_exclude=list(old_profile.brand_exclude),
                form_factor=old_profile.form_factor,
            )
            await profile_service.persist_profile_update(new_convo_id, carry)

        logger.info(
            "conversation_qa: hard cap reached (%d turns) → new conversation=%s",
            post_reco_turns, new_convo_id,
        )
        return JSONResponse({
            "answer": (
                "We've covered a lot of ground! Let me start fresh with a clean slate "
                "— your preferences are saved."
            ),
            "route": "reset",
            "action": "force_new_conversation",
            "new_conversation_id": new_convo_id,
            "new_session_uuid": new_session,
            "post_reco_turns": post_reco_turns,
        })

    # ── 3. U8.3 — Domain pre-check (before any expensive call) ──────────────
    is_on_topic = await safety_service.domain_precheck(body.message)
    if not is_on_topic:
        await asyncio.to_thread(
            analytics_repository.log_event,
            "off_topic_refused",
            {"message_length": len(body.message)},   # G6/m14: no content in logs
            conversation_id=body.conversation_id,
        )
        return JSONResponse({
            "answer": safety_service.get_canned_refusal(),
            "route": "refused",
            "post_reco_turns": convo_row.get("post_reco_turns", 0),
        })

    # ── 4. Load profile and latest grounding ─────────────────────────────────
    profile = await profile_service.load_profile(body.conversation_id)
    if not profile:
        raise HTTPException(status_code=404, detail="Buyer profile not found.")

    reco_row = await asyncio.to_thread(
        recommendation_repository.get_latest_recommendation, body.conversation_id
    )
    grounding: dict | None = reco_row.get("compact_grounding") if reco_row else None

    # ── 5. Route message ──────────────────────────────────────────────────────
    route = await qa_service.route_message(body.message, profile)

    response_payload: dict = {"route": route}
    notice: str | None = None
    answer: str = ""
    rows_written: int = 0
    qa_tokens_in: int | None = None
    qa_tokens_out: int | None = None

    # ── 6. Execute route ──────────────────────────────────────────────────────
    try:
        if route == "followup":
            answer, tokens_in, tokens_out = await qa_service.answer_followup(
                message=body.message,
                conversation_id=body.conversation_id,
                grounding=grounding,
            )
            qa_tokens_in, qa_tokens_out = tokens_in, tokens_out
            rows_written = await session_service.append_turn_messages(
                body.conversation_id,
                start_turn_index=convo_row.get("turn_count", 0),
                user_content=body.message,
                assistant_content=answer,
                qa_intent="followup",
                tokens_in=tokens_in,
                tokens_out=tokens_out,
            )

        elif route == "new_search":
            new_result = await qa_service.handle_new_search(
                message=body.message,
                conversation_id=body.conversation_id,
                profile=profile,
            )
            answer = "Here's an updated shortlist based on what you just told me."
            new_shortlist = new_result.get("shortlist", [])
            response_payload["shortlist"] = new_shortlist
            response_payload["recommendation_id"] = new_result.get("recommendation_id")
            response_payload["mode"] = new_result.get("mode")
            rows_written = await session_service.append_turn_messages(
                body.conversation_id,
                start_turn_index=convo_row.get("turn_count", 0),
                user_content=body.message,
                assistant_content=answer,
                qa_intent="new_search",
            )

    except safety_service.SpendCapExceededError:
        return JSONResponse(
            status_code=503,
            content={
                "answer": "We're experiencing high demand right now. Please try again in a few hours.",
                "route": route,
                "post_reco_turns": convo_row.get("post_reco_turns", 0),
            },
        )

    # ── 7. Increment counters ─────────────────────────────────────────────────
    new_post_reco_turns = await asyncio.to_thread(
        conversation_repository.increment_post_reco_turns, body.conversation_id
    )
    if rows_written:
        await session_service.advance_turn(body.conversation_id, by=rows_written)
    await session_service.touch(body.conversation_id)

    # ── 8. Soft cap notice ────────────────────────────────────────────────────
    if new_post_reco_turns >= QA_SOFT_CAP:
        notice = (
            "We're nearing the end of this session. "
            "If you want to explore different phones, just say so!"
        )

    # ── 9. Log analytics ──────────────────────────────────────────────────────
    await asyncio.to_thread(
        analytics_repository.log_event,
        "qa_asked",   # G6 — canonical event name from system design §analytics
        {"route": route, "post_reco_turns": new_post_reco_turns},
        conversation_id=body.conversation_id,
    )

    response_payload.update({
        "answer": answer,
        "post_reco_turns": new_post_reco_turns,
    })
    if notice:
        response_payload["notice"] = notice

    # D5/D6 user activity log — a per-user 'qa_asked' row carrying the follow-up's
    # LLM token cost (new_search tokens are attributed by its own recommendation
    # path). Keyed by the conversation owner.
    await asyncio.to_thread(
        user_activity_repository.log_activity_tokens,
        "qa_asked",
        user_id=convo_row.get("user_id"),
        conversation_id=body.conversation_id,
        tokens_in=qa_tokens_in,
        tokens_out=qa_tokens_out,
        target_label=route,
        metadata={"route": route, "post_reco_turns": new_post_reco_turns},
    )

    return JSONResponse(response_payload)
