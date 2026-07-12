"""
History Repository — read-only chat-history queries.

Everything here is scoped by user_id (the app_users.user_id resolved from the
owner_key). This is what enforces "no one else can access my chats": a caller can
only ever read conversations whose user_id matches the resolved owner.

No writes, no LLM calls. Past recommendations are re-rendered straight from the
persisted user.recommendation_results.shortlist blob — no model re-run.

Called by: api/history.py (endpoints wrap these in asyncio.to_thread).
"""

from __future__ import annotations

import logging

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def list_conversations_for_user(user_id: str, limit: int = 50) -> list[dict]:
    """
    Return this user's conversations, most-recently-active first, each with just
    enough for a side-panel list entry. Only conversations that have at least one
    message are returned (empty shells the user abandoned instantly are hidden).

    Shape per row:
      conversation_id, phase, status, last_active_at, created_at,
      has_recommendation (bool), title (derived), preview (first user words)
    """
    client = get_client()

    # 1. The user's conversations (cap generously; we trim to `limit` after we
    #    know which have content).
    convo_res = (
        client.schema("user").table("conversations").select(
            "conversation_id, phase, status, last_active_at, created_at"
        )
        .eq("user_id", user_id)
        .order("last_active_at", desc=True)
        .limit(limit * 2)
        .execute()
    )
    convos = convo_res.data or []
    if not convos:
        return []

    convo_ids = [c["conversation_id"] for c in convos]

    # 2. Titles/previews: prefer the buyer_profile's open_query_text (the user's
    #    own opening words). Falls back to the first user message, then a date.
    prof_res = (
        client.schema("user").table("buyer_profiles").select(
            "conversation_id, open_query_text, intent_summary"
        )
        .in_("conversation_id", convo_ids)
        .execute()
    )
    prof_by_convo = {p["conversation_id"]: p for p in (prof_res.data or [])}

    # 3. Which conversations actually have messages, and the earliest user line
    #    for a fallback title/preview. One query, ordered so first-seen wins.
    msg_res = (
        client.schema("user").table("messages").select(
            "conversation_id, role, content, turn_index"
        )
        .in_("conversation_id", convo_ids)
        .eq("role", "user")
        .order("turn_index", desc=False)
        .execute()
    )
    first_user_msg: dict[str, str] = {}
    for m in (msg_res.data or []):
        cid = m["conversation_id"]
        if cid not in first_user_msg and m.get("content"):
            first_user_msg[cid] = m["content"]

    # 4. Which conversations have a recommendation (for the "shows results" badge).
    reco_res = (
        client.schema("user").table("recommendation_results").select("conversation_id")
        .in_("conversation_id", convo_ids)
        .execute()
    )
    has_reco = {r["conversation_id"] for r in (reco_res.data or [])}

    out: list[dict] = []
    for c in convos:
        cid = c["conversation_id"]
        prof = prof_by_convo.get(cid, {})
        # A conversation is "real" if it has any user message OR an opening query.
        opening = (prof.get("open_query_text") or "").strip()
        first_msg = (first_user_msg.get(cid) or "").strip()
        if not opening and not first_msg:
            continue  # empty shell — skip

        title_source = opening or first_msg
        title = _derive_title(title_source, c.get("created_at"))
        out.append({
            "conversation_id": cid,
            "phase": c["phase"],
            "status": c["status"],
            "last_active_at": c["last_active_at"],
            "created_at": c["created_at"],
            "has_recommendation": cid in has_reco,
            "title": title,
            "preview": _truncate(first_msg or opening, 120),
        })
        if len(out) >= limit:
            break

    return out


def get_conversation_for_owner(conversation_id: str, user_id: str) -> dict | None:
    """
    Ownership-checked single-conversation fetch. Returns None if the conversation
    doesn't exist OR isn't owned by user_id — the caller turns that into a 404, so
    a user can never probe another user's conversation ids.
    """
    res = (
        get_client().schema("user").table("conversations").select("*")
        .eq("conversation_id", conversation_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def get_full_messages(conversation_id: str) -> list[dict]:
    """All messages for a conversation, oldest-first, for transcript re-render."""
    res = (
        get_client().schema("user").table("messages").select("*")
        .eq("conversation_id", conversation_id)
        .order("turn_index", desc=False)
        .execute()
    )
    return res.data or []


def get_all_recommendations(conversation_id: str) -> list[dict]:
    """
    Every recommendation this conversation produced, oldest-first. A conversation
    can hold more than one (the Q&A 'new_search' path creates additional rows), so
    the re-render can show each shortlist in order. Straight from the persisted
    shortlist blob — no model re-run.
    """
    res = (
        get_client().schema("user").table("recommendation_results").select("*")
        .eq("conversation_id", conversation_id)
        .order("created_at", desc=False)
        .execute()
    )
    return res.data or []


# ── helpers ──────────────────────────────────────────────────────────────────

def _truncate(text: str, limit: int) -> str:
    text = (text or "").strip()
    if len(text) <= limit:
        return text
    cut = text[:limit]
    sp = cut.rfind(" ")
    return (cut[:sp] if sp > 0 else cut).rstrip() + "…"


def _derive_title(source: str, created_at: str | None) -> str:
    """A short human title for the side-panel entry, from the user's own words."""
    source = (source or "").strip()
    if source:
        return _truncate(source, 60)
    # Nothing to go on — date-stamp it.
    if created_at:
        return f"Chat from {created_at[:10]}"
    return "Untitled chat"
