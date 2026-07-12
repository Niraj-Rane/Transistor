"""
Copilot conversation store — Supabase persistence for chat history.

Tables (pipeline schema, created in migration 'copilot_conversations'):
  - copilot_conversations(conversation_id, title, admin_user, message_count,
                          created_at, updated_at)
  - copilot_messages(message_id, conversation_id, role, content, proposal,
                     created_at)

All access goes through the service-role Supabase client (no RLS). A trigger on
copilot_messages keeps conversation.updated_at + message_count current, so this
module never has to touch those columns on insert.

Auto-title: after the first user/assistant exchange, generate_title() asks Gemini
for a short (<= 6 word) summary so the history list reads like a real chat app.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from app.core.supabase_client import get_client
from app.services.gemini_client import get_gemini_client, EXTRACTION_MODEL
from google.genai import types

logger = logging.getLogger(__name__)

_CONV_TABLE = "copilot_conversations"
_MSG_TABLE = "copilot_messages"


# ── Conversations ────────────────────────────────────────────────────────────

async def create_conversation(admin_user: str | None, title: str = "New conversation") -> dict[str, Any]:
    """Create an empty conversation and return its row."""
    payload = {"title": title, "admin_user": admin_user}
    result = await asyncio.to_thread(
        lambda: get_client()
        .schema("pipeline")
        .table(_CONV_TABLE)
        .insert(payload)
        .execute()
    )
    if not result.data:
        raise RuntimeError("Failed to create conversation")
    return result.data[0]


async def list_conversations(limit: int = 50, offset: int = 0) -> list[dict[str, Any]]:
    """List conversations newest-first (by updated_at). Empty ones are included
    so a freshly created chat shows immediately; the frontend can choose to hide
    zero-message rows if desired."""
    result = await asyncio.to_thread(
        lambda: get_client()
        .schema("pipeline")
        .table(_CONV_TABLE)
        .select("conversation_id, title, message_count, created_at, updated_at")
        .order("updated_at", desc=True)
        .range(offset, offset + limit - 1)
        .execute()
    )
    return result.data or []


async def get_conversation(conversation_id: int) -> dict[str, Any] | None:
    """Fetch one conversation row (without messages)."""
    result = await asyncio.to_thread(
        lambda: get_client()
        .schema("pipeline")
        .table(_CONV_TABLE)
        .select("*")
        .eq("conversation_id", conversation_id)
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


async def get_messages(conversation_id: int) -> list[dict[str, Any]]:
    """Fetch all messages for a conversation, oldest-first."""
    result = await asyncio.to_thread(
        lambda: get_client()
        .schema("pipeline")
        .table(_MSG_TABLE)
        .select("message_id, role, content, proposal, created_at")
        .eq("conversation_id", conversation_id)
        .order("message_id", desc=False)
        .execute()
    )
    return result.data or []


async def add_message(
    conversation_id: int,
    role: str,
    content: str,
    proposal: Any | None = None,
) -> dict[str, Any]:
    """Append one message. The DB trigger bumps the parent's updated_at +
    message_count automatically."""
    payload: dict[str, Any] = {
        "conversation_id": conversation_id,
        "role": role,
        "content": content,
    }
    if proposal is not None:
        payload["proposal"] = proposal
    result = await asyncio.to_thread(
        lambda: get_client()
        .schema("pipeline")
        .table(_MSG_TABLE)
        .insert(payload)
        .execute()
    )
    if not result.data:
        raise RuntimeError("Failed to add message")
    return result.data[0]


async def rename_conversation(conversation_id: int, title: str) -> None:
    """Set a conversation's title."""
    await asyncio.to_thread(
        lambda: get_client()
        .schema("pipeline")
        .table(_CONV_TABLE)
        .update({"title": title})
        .eq("conversation_id", conversation_id)
        .execute()
    )


async def delete_conversation(conversation_id: int) -> None:
    """Delete a conversation (messages cascade)."""
    await asyncio.to_thread(
        lambda: get_client()
        .schema("pipeline")
        .table(_CONV_TABLE)
        .delete()
        .eq("conversation_id", conversation_id)
        .execute()
    )


# ── Auto-title ───────────────────────────────────────────────────────────────

async def generate_title(first_user_message: str, first_assistant_reply: str) -> str:
    """Summarize the opening exchange into a short (<= 6 word) chat title.
    Falls back to a trimmed slice of the user's message if Gemini fails."""
    fallback = first_user_message.strip().split("\n")[0][:48] or "New conversation"
    try:
        prompt = (
            "Summarize this conversation opening into a SHORT title of at most 6 words. "
            "No quotes, no trailing punctuation, just the title text.\n\n"
            f"User: {first_user_message[:500]}\n"
            f"Assistant: {first_assistant_reply[:500]}"
        )
        response = await get_gemini_client().aio.models.generate_content(
            model=EXTRACTION_MODEL,
            contents=[types.Content(role="user", parts=[types.Part(text=prompt)])],
            config=types.GenerateContentConfig(temperature=0.3),
        )
        title = (response.text or "").strip().strip('"').strip()
        # Guard against the model returning something huge or empty.
        if not title or len(title) > 80:
            return fallback
        return title
    except Exception as exc:
        logger.warning("copilot: generate_title failed, using fallback: %s", exc)
        return fallback
