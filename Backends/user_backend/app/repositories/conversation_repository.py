"""
Task U1.2 — Conversation Repository

All reads/writes for user.conversations and user.messages.
Calls get_client() only — no business logic, no signal scoring, no LLM calls.

Called by: session_service.py (service layer wraps these in asyncio.to_thread)
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def create_conversation(
    session_uuid: str,
    ip: str | None = None,
    conversation_type: str = "preference",
    parent_conversation_id: str | None = None,
    user_id: str | None = None,
    mode: str = "standard",
) -> dict:
    payload: dict = {
        "session_uuid": session_uuid,
        "conversation_type": conversation_type,
        "mode": mode,
    }
    if ip:
        payload["created_from_ip"] = ip
    if parent_conversation_id:
        payload["parent_conversation_id"] = parent_conversation_id
    if user_id:
        payload["user_id"] = user_id
    result = get_client().schema("user").table("conversations").insert(payload).execute()
    row = result.data[0]
    logger.info("create_conversation: id=%s session=%s type=%s mode=%s", row["conversation_id"], session_uuid, conversation_type, mode)
    return row


def get_conversation(conversation_id: str) -> dict | None:
    result = get_client().schema("user").table("conversations").select("*").eq("conversation_id", conversation_id).limit(1).execute()
    return result.data[0] if result.data else None


def get_latest_conversation_for_session(session_uuid: str) -> dict | None:
    result = (
        get_client().schema("user").table("conversations").select("*")
        .eq("session_uuid", session_uuid).eq("status", "active")
        .order("last_active_at", desc=True).limit(1).execute()
    )
    return result.data[0] if result.data else None


def touch_conversation(conversation_id: str) -> None:
    get_client().schema("user").table("conversations").update(
        {"last_active_at": datetime.now(timezone.utc).isoformat()}
    ).eq("conversation_id", conversation_id).execute()


def increment_turn(conversation_id: str, post_reco: bool = False, by: int = 1) -> dict:
    """
    Increment turn_count (always) and post_reco_turns (when post_reco=True).
    Returns the updated row. Read-modify-write — acceptable for single-session
    single-threaded clients in v1.
    """
    row = get_conversation(conversation_id)
    if not row:
        raise ValueError(f"increment_turn: conversation {conversation_id!r} not found")
    patch: dict = {"turn_count": row["turn_count"] + by}
    if post_reco:
        patch["post_reco_turns"] = row["post_reco_turns"] + by
    result = get_client().schema("user").table("conversations").update(patch).eq("conversation_id", conversation_id).execute()
    return result.data[0]


def set_phase(conversation_id: str, phase: str) -> None:
    get_client().schema("user").table("conversations").update({"phase": phase}).eq("conversation_id", conversation_id).execute()


def set_status(conversation_id: str, status: str) -> None:
    get_client().schema("user").table("conversations").update({"status": status}).eq("conversation_id", conversation_id).execute()


def update_snapshot(conversation_id: str, conversation_json: dict) -> None:
    get_client().schema("user").table("conversations").update({"conversation_json": conversation_json}).eq("conversation_id", conversation_id).execute()


def append_message(
    conversation_id: str,
    turn_index: int,
    role: str,
    content: str | None,
    *,
    question_id: str | None = None,
    answer_option: str | None = None,
    profile_delta: dict | None = None,
    signal_score_after: int | None = None,
    qa_intent: str | None = None,
    tokens_in: int | None = None,
    tokens_out: int | None = None,
    llm_model: str | None = None,
) -> dict:
    # Client-side guard — DB also enforces via messages_role_check CHECK constraint. (m24)
    if role not in ("user", "assistant", "system"):
        raise ValueError(f"append_message: invalid role {role!r}. Must be one of: 'user', 'assistant', 'system'.")
    payload: dict = {"conversation_id": conversation_id, "turn_index": turn_index, "role": role, "content": content}
    if question_id is not None: payload["question_id"] = question_id
    if answer_option is not None: payload["answer_option"] = answer_option
    if profile_delta is not None: payload["profile_delta"] = profile_delta
    if signal_score_after is not None: payload["signal_score_after"] = signal_score_after
    if qa_intent is not None: payload["qa_intent"] = qa_intent
    if tokens_in is not None: payload["tokens_in"] = tokens_in
    if tokens_out is not None: payload["tokens_out"] = tokens_out
    if llm_model is not None: payload["llm_model"] = llm_model
    result = get_client().schema("user").table("messages").insert(payload).execute()
    return result.data[0]


def get_messages(conversation_id: str) -> list[dict]:
    result = get_client().schema("user").table("messages").select("*").eq("conversation_id", conversation_id).order("turn_index", desc=False).execute()
    return result.data


def increment_post_reco_turns(conversation_id: str) -> int:
    row = get_conversation(conversation_id)
    if not row:
        raise ValueError(f"increment_post_reco_turns: conversation {conversation_id!r} not found")
    new_count = (row.get("post_reco_turns") or 0) + 1
    get_client().schema("user").table("conversations").update({"post_reco_turns": new_count}).eq("conversation_id", conversation_id).execute()
    return new_count


def reset_post_reco_turns(conversation_id: str) -> None:
    get_client().schema("user").table("conversations").update({"post_reco_turns": 0}).eq("conversation_id", conversation_id).execute()
    logger.debug("reset_post_reco_turns: conversation=%s", conversation_id)
