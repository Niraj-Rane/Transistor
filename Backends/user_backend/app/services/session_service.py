"""
Task U1 — Session Service

Conversation lifecycle management. All DB calls go through repositories,
all wrapped in asyncio.to_thread() so the FastAPI event loop is never blocked.
"""

from __future__ import annotations

import asyncio
import logging
import uuid

from app.core.models import BuyerProfile
from app.repositories import (
    conversation_repository,
    profile_repository,
    analytics_repository,
    user_repository,
)

logger = logging.getLogger(__name__)


def _resolve_owner_key(session_uuid: str, auth_user_id: str | None = None) -> str:
    """Single ownership-resolution point (pre-auth).

    Today the owner key is the anonymous browser session_uuid. When real auth is
    added later, pass auth_user_id and this returns it instead — every history /
    ownership query keys on the resulting app_users.user_id, so NOTHING downstream
    of this function changes. This is the one place the anonymous→account swap
    happens.
    """
    return auth_user_id or session_uuid


async def _load_conversation_row(conversation_id: str) -> dict | None:
    return await asyncio.to_thread(conversation_repository.get_conversation, conversation_id)


async def resolve_user_id(session_uuid: str, auth_user_id: str | None = None) -> str | None:
    """Resolve the app_users.user_id that owns this session (pre-auth).

    Returns the user_id for the resolved owner_key, creating the anchor row if it
    doesn't exist yet. Returns None only on a DB error (caller treats that as
    'no history'). This is the ownership gate the history endpoints use — they
    only ever read conversations whose user_id matches this.
    """
    try:
        owner_key = _resolve_owner_key(session_uuid, auth_user_id)
        user_row = await asyncio.to_thread(user_repository.get_or_create_user, owner_key)
        return user_row["user_id"]
    except Exception as exc:
        logger.warning("resolve_user_id: failed for session (%s)", exc)
        return None


async def start_new_conversation(
    session_uuid: str | None = None,
    ip: str | None = None,
    conversation_type: str = "preference",
    parent_conversation_id: str | None = None,
    owner_user_id: str | None = None,
    mode: str = "standard",
) -> tuple[str, str, dict, BuyerProfile]:
    if not session_uuid:
        session_uuid = str(uuid.uuid4())

    # Ownership: an explicit owner_user_id (the authenticated user) wins. Only
    # when none is given do we fall back to resolving the anonymous session
    # anchor. Failure must NOT block conversation creation — fall back to an
    # unowned conversation (user_id=None) so the funnel always works.
    user_id: str | None = owner_user_id
    if user_id is None:
        try:
            owner_key = _resolve_owner_key(session_uuid)
            user_row = await asyncio.to_thread(user_repository.get_or_create_user, owner_key)
            user_id = user_row["user_id"]
        except Exception as exc:
            logger.warning("start_new_conversation: owner resolve failed, proceeding unowned: %s", exc)

    convo_row = await asyncio.to_thread(
        conversation_repository.create_conversation,
        session_uuid, ip, conversation_type, parent_conversation_id, user_id, mode,
    )
    conversation_id = convo_row["conversation_id"]

    await asyncio.to_thread(profile_repository.create_profile, conversation_id)
    profile = BuyerProfile(conversation_id=conversation_id)

    await asyncio.to_thread(
        analytics_repository.log_event,
        "funnel_start",
        {"conversation_type": conversation_type},
        conversation_id=conversation_id,
        session_uuid=session_uuid,
    )

    logger.info("start_new_conversation: session=%s conversation=%s type=%s", session_uuid, conversation_id, conversation_type)
    return session_uuid, conversation_id, convo_row, profile


async def resolve_ownership_match(
    convo_user_id: str | None,
    user: dict | None,
    anon_session: str | None,
) -> bool:
    """
    Generalized ownership check used by /turn, /qa, /recommend(+stream): does the
    CALLER (authenticated user OR anonymous session) own this conversation?

    - convo_user_id is None (legacy/unowned row): allow (defensive; shouldn't
      occur post-migration, but never lock someone out of a row with no owner).
    - user present (authenticated): must match convo_user_id exactly.
    - user absent (anonymous, e.g. a Fast/Standard-anon conversation): resolve
      the anon_session header (X-Anon-Session) to its app_users.user_id and
      compare. No anon_session at all → deny (can't prove ownership).
    """
    if not convo_user_id:
        return True
    if user:
        return convo_user_id == user["user_id"]
    if anon_session:
        anon_uid = await resolve_user_id(anon_session)
        return anon_uid == convo_user_id
    return False


async def load_session(session_uuid: str) -> dict | None:
    convo_row = await asyncio.to_thread(conversation_repository.get_latest_conversation_for_session, session_uuid)
    if not convo_row:
        return None

    conversation_id = convo_row["conversation_id"]
    messages, profile_row = await asyncio.gather(
        asyncio.to_thread(conversation_repository.get_messages, conversation_id),
        asyncio.to_thread(profile_repository.get_profile, conversation_id),
    )

    profile: BuyerProfile | None = None
    if profile_row:
        profile_row["conversation_id"] = conversation_id
        profile = BuyerProfile.from_db_row(profile_row)

    return {
        "session_uuid": session_uuid,
        "conversation_id": conversation_id,
        "phase": convo_row["phase"],
        "status": convo_row["status"],
        "turn_count": convo_row["turn_count"],
        "post_reco_turns": convo_row["post_reco_turns"],
        "profile": profile.model_dump() if profile else None,
        "llm_messages": [{"role": m["role"], "content": m["content"]} for m in messages if m["content"] is not None],
        "ui_messages": _shape_ui_messages(messages),
    }


async def touch(conversation_id: str) -> None:
    await asyncio.to_thread(conversation_repository.touch_conversation, conversation_id)


async def advance_turn(conversation_id: str, post_reco: bool = False, by: int = 1) -> dict:
    return await asyncio.to_thread(conversation_repository.increment_turn, conversation_id, post_reco, by)


async def transition_phase(conversation_id: str, phase: str) -> None:
    await asyncio.to_thread(conversation_repository.set_phase, conversation_id, phase)


async def append_turn_messages(
    conversation_id: str,
    start_turn_index: int,
    *,
    user_content: str | None,
    assistant_content: str | None,
    question_id: str | None = None,
    answer_option: str | None = None,
    profile_delta: dict | None = None,
    signal_score_after: int | None = None,
    qa_intent: str | None = None,
    tokens_in: int | None = None,
    tokens_out: int | None = None,
    llm_model: str | None = None,
) -> int:
    """
    Persist user + assistant messages for one turn with sequential turn_index values.
    Returns the number of rows written (0, 1, or 2).
    """
    written = 0

    if user_content is not None:
        await asyncio.to_thread(
            conversation_repository.append_message,
            conversation_id, start_turn_index + written, "user", user_content,
            question_id=question_id, answer_option=answer_option,
            profile_delta=profile_delta, signal_score_after=signal_score_after,
            qa_intent=qa_intent,
        )
        written += 1

    if assistant_content is not None:
        await asyncio.to_thread(
            conversation_repository.append_message,
            conversation_id, start_turn_index + written, "assistant", assistant_content,
            qa_intent=qa_intent, tokens_in=tokens_in, tokens_out=tokens_out, llm_model=llm_model,
        )
        written += 1

    return written


def _shape_ui_messages(messages: list[dict]) -> list[dict]:
    shaped = []
    for m in messages:
        entry: dict = {
            "message_id": m["message_id"],
            "role": m["role"],
            "content": m["content"],
            "turn_index": m["turn_index"],
            "created_at": m["created_at"],
        }
        if m.get("question_id"): entry["question_id"] = m["question_id"]
        if m.get("answer_option"): entry["answer_option"] = m["answer_option"]
        if m.get("signal_score_after") is not None: entry["signal_score_after"] = m["signal_score_after"]
        if m.get("qa_intent"): entry["qa_intent"] = m["qa_intent"]
        shaped.append(entry)
    return shaped
