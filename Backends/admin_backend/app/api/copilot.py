"""
Copilot API Router.

PREFIX: /approval/copilot
(Mounted under the same auth umbrella as the rest of the approval surface — the
Copilot only ever reads/reasons over a phone the admin is already reviewing.)

Endpoints:
    POST /approval/copilot/chat
        Page-aware free-form chat. Body: { message, context, history }.
        Returns { reply, proposal }.

    POST /approval/copilot/propose-camera-features
        Stage-1 camera-feature classifier. Body: { brand, features }.
        Returns the structured CameraProposal (review table as JSON).

Auth: protected by the same JWT admin-session dependency as approval.py
(require_admin). This router NEVER writes to the database — it proposes; the
existing /approval staging mutations apply. Keeping it write-free is a
deliberate safety property (mirrors anti-pattern 11.10 in the camera-features
master reference: no mass-insert without human review).
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

# Real admin auth (JWT session) + the audit-username helper from approval.py.
# _admin_user reads the optional X-Admin-User header purely for log attribution;
# require_admin is what actually enforces authentication on every route here.
from app.core.auth_deps import require_admin
from app.core.rate_limiter import limiter
from app.api.approval import _admin_user
from app.services import copilot_service
from app.services import copilot_conversation_store as conv_store

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/approval/copilot",
    tags=["copilot"],
    dependencies=[Depends(require_admin)],
)


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------

class CopilotChatMessage(BaseModel):
    role:    str
    content: str

    @field_validator("role")
    @classmethod
    def _valid_role(cls, v: str) -> str:
        if v not in ("user", "assistant", "system"):
            raise ValueError("role must be 'user', 'assistant', or 'system'")
        return v


class CopilotChatRequest(BaseModel):
    message: str
    # The CopilotPageContext snapshot from the frontend. Kept as a loose dict so
    # the backend doesn't have to track every context_version bump in lockstep —
    # the prompt embeds it as ground-truth text.
    context: dict[str, Any] = Field(default_factory=dict)
    history: list[CopilotChatMessage] = Field(default_factory=list)

    @field_validator("message")
    @classmethod
    def _not_empty(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("message must not be empty")
        return v.strip()


class ProposeCameraFeaturesRequest(BaseModel):
    brand:    str | None = None
    features: list[str] = Field(default_factory=list)
    # The phone being reviewed, for per-phone session memory of pending canonicals.
    final_id: int | None = None

    @field_validator("features")
    @classmethod
    def _non_empty_list(cls, v: list[str]) -> list[str]:
        cleaned = [f.strip() for f in v if f and f.strip()]
        if not cleaned:
            raise ValueError("features must contain at least one non-empty value")
        return cleaned


class ProposeFillsRequest(BaseModel):
    """Body for the form-fill planner. `fields` is the serialized registered-field
    list from the frontend action registry; `message` is the admin's request."""
    message:   str
    fields:    list[dict[str, Any]] = Field(default_factory=list)
    page_name: str = ""
    page_text: str = ""

    @field_validator("message")
    @classmethod
    def _msg_not_empty(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("message must not be empty")
        return v.strip()


# ---------------------------------------------------------------------------
# POST /approval/copilot/chat
# ---------------------------------------------------------------------------

@router.post("/chat")
@limiter.limit("20/minute")
async def copilot_chat(
    req: CopilotChatRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    Page-aware chat turn. The frontend ships the live page-context snapshot with
    every message; the assistant treats it as ground truth about what the admin
    is currently viewing.
    """
    admin = _admin_user(x_admin_user)

    history = [{"role": m.role, "content": m.content} for m in req.history]

    try:
        result = await copilot_service.chat(
            message=req.message,
            page_context=req.context,
            history=history,
        )
    except Exception as exc:
        logger.error("copilot/chat failed (admin=%s): %s", admin, exc)
        raise HTTPException(status_code=500, detail=f"Copilot chat failed: {exc}")

    logger.info(
        "copilot/chat: admin=%s final_id=%s route=%s msg_len=%d",
        admin,
        (req.context.get("identity") or {}).get("final_id"),
        req.context.get("route"),
        len(req.message),
    )
    return result


# ---------------------------------------------------------------------------
# POST /approval/copilot/propose-camera-features
# ---------------------------------------------------------------------------

@router.post("/propose-camera-features")
@limiter.limit("20/minute")
async def propose_camera_features(
    req: ProposeCameraFeaturesRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    Stage-1 camera-feature classification. Returns a structured proposal (review
    table as JSON) that the admin reviews before anything is staged. The dedicated
    classifier prompt enforces the 5-layer ontology, locked enums, the mandatory
    alias rule, and the anti-patterns. No DB writes occur here.
    """
    admin = _admin_user(x_admin_user)

    try:
        proposal = await copilot_service.propose_camera_features(
            brand=req.brand,
            features=req.features,
            final_id=req.final_id,
        )
    except Exception as exc:
        logger.error(
            "copilot/propose-camera-features failed (admin=%s brand=%s): %s",
            admin, req.brand, exc,
        )
        raise HTTPException(
            status_code=500,
            detail=f"Camera-feature proposal failed: {exc}",
        )

    logger.info(
        "copilot/propose-camera-features: admin=%s brand=%s features=%d rows=%d",
        admin, req.brand, len(req.features), len(proposal.get("rows", [])),
    )
    return proposal


# ---------------------------------------------------------------------------
# POST /approval/copilot/propose-ai-features
# ---------------------------------------------------------------------------

@router.post("/propose-ai-features")
@limiter.limit("20/minute")
async def propose_ai_features(
    req: ProposeCameraFeaturesRequest,  # same shape: brand + features
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    Stage-1 AI-feature classification. Returns the review-table proposal using the
    AI ontology (8 categories + requires_internet). No DB writes occur here.
    """
    admin = _admin_user(x_admin_user)
    try:
        proposal = await copilot_service.propose_ai_features(
            brand=req.brand,
            features=req.features,
            final_id=req.final_id,
        )
    except Exception as exc:
        logger.error(
            "copilot/propose-ai-features failed (admin=%s brand=%s): %s",
            admin, req.brand, exc,
        )
        raise HTTPException(
            status_code=500,
            detail=f"AI-feature proposal failed: {exc}",
        )

    logger.info(
        "copilot/propose-ai-features: admin=%s brand=%s features=%d rows=%d",
        admin, req.brand, len(req.features), len(proposal.get("rows", [])),
    )
    return proposal


# ---------------------------------------------------------------------------
# POST /approval/copilot/propose-fills
# ---------------------------------------------------------------------------

@router.post("/propose-fills")
@limiter.limit("20/minute")
async def propose_fills(
    req: ProposeFillsRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    Form-fill planner. Given the admin's request + the page's registered fillable
    fields, returns a FieldFillProposal the admin previews and confirms. NEVER
    triggers actions — only the data-entry fields the page exposed can be set,
    and the service filters out any field id / option the model invents.
    """
    admin = _admin_user(x_admin_user)
    try:
        proposal = await copilot_service.propose_field_fills(
            message=req.message,
            fields=req.fields,
            page_name=req.page_name,
            page_text=req.page_text,
        )
    except Exception as exc:
        logger.error("copilot/propose-fills failed (admin=%s page=%s): %s", admin, req.page_name, exc)
        raise HTTPException(status_code=500, detail=f"Fill proposal failed: {exc}")

    logger.info(
        "copilot/propose-fills: admin=%s page=%s fields_in=%d fills_out=%d",
        admin, req.page_name, len(req.fields), len(proposal.get("fills", [])),
    )
    return proposal


# ===========================================================================
# Conversation history — multiple saved chats, auto-titled, persisted in
# pipeline.copilot_conversations / copilot_messages.
# ===========================================================================

class CreateConversationRequest(BaseModel):
    title: str = "New conversation"


class AddMessageRequest(BaseModel):
    role:     str
    content:  str = ""
    proposal: Any | None = None

    @field_validator("role")
    @classmethod
    def _valid_role(cls, v: str) -> str:
        if v not in ("user", "assistant", "system"):
            raise ValueError("role must be 'user', 'assistant', or 'system'")
        return v


class RenameConversationRequest(BaseModel):
    title: str

    @field_validator("title")
    @classmethod
    def _not_empty(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("title must not be empty")
        return v.strip()[:80]


class AutoTitleRequest(BaseModel):
    first_user_message:    str
    first_assistant_reply: str = ""


@router.post("/conversations")
async def create_conversation(
    req: CreateConversationRequest,
    x_admin_user: str | None = Header(default=None),
):
    """Create a new (empty) conversation and return its row."""
    admin = _admin_user(x_admin_user)
    try:
        conv = await conv_store.create_conversation(admin, req.title)
    except Exception as exc:
        logger.error("copilot/conversations create failed (admin=%s): %s", admin, exc)
        raise HTTPException(status_code=500, detail=f"Create conversation failed: {exc}")
    return conv


@router.get("/conversations")
async def list_conversations(limit: int = 50, offset: int = 0):
    """List conversations newest-first."""
    try:
        rows = await conv_store.list_conversations(limit=limit, offset=offset)
    except Exception as exc:
        logger.error("copilot/conversations list failed: %s", exc)
        raise HTTPException(status_code=500, detail=f"List conversations failed: {exc}")
    return {"conversations": rows, "count": len(rows)}


@router.get("/conversations/{conversation_id}")
async def get_conversation(conversation_id: int):
    """Fetch one conversation with all its messages (for resuming)."""
    conv = await conv_store.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail=f"conversation_id={conversation_id} not found.")
    messages = await conv_store.get_messages(conversation_id)
    return {"conversation": conv, "messages": messages}


@router.post("/conversations/{conversation_id}/messages")
async def add_message(
    conversation_id: int,
    req: AddMessageRequest,
):
    """Append one message to a conversation. The DB trigger updates the parent's
    updated_at + message_count."""
    # Confirm the conversation exists so we return 404 rather than a FK error.
    conv = await conv_store.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail=f"conversation_id={conversation_id} not found.")
    try:
        msg = await conv_store.add_message(
            conversation_id, req.role, req.content, req.proposal,
        )
    except Exception as exc:
        logger.error("copilot/messages add failed (conv=%d): %s", conversation_id, exc)
        raise HTTPException(status_code=500, detail=f"Add message failed: {exc}")
    return msg


@router.patch("/conversations/{conversation_id}")
async def rename_conversation(
    conversation_id: int,
    req: RenameConversationRequest,
):
    """Rename a conversation."""
    conv = await conv_store.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail=f"conversation_id={conversation_id} not found.")
    await conv_store.rename_conversation(conversation_id, req.title)
    return {"conversation_id": conversation_id, "title": req.title}


@router.post("/conversations/{conversation_id}/auto-title")
async def auto_title_conversation(
    conversation_id: int,
    req: AutoTitleRequest,
):
    """Generate and persist a short summary title from the opening exchange.
    Called by the frontend after the first assistant reply lands."""
    conv = await conv_store.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail=f"conversation_id={conversation_id} not found.")
    title = await conv_store.generate_title(req.first_user_message, req.first_assistant_reply)
    await conv_store.rename_conversation(conversation_id, title)
    return {"conversation_id": conversation_id, "title": title}


@router.delete("/conversations/{conversation_id}")
async def delete_conversation(conversation_id: int):
    """Delete a conversation and its messages (cascade)."""
    await conv_store.delete_conversation(conversation_id)
    return {"deleted": True, "conversation_id": conversation_id}
