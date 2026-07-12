"""
Task U5.7 — Recommendation Repository

Reads and writes user.recommendation_results.
Calls get_client() only — no business logic.
"""

from __future__ import annotations

import logging

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def create_recommendation(
    *,
    conversation_id: str,
    profile_snapshot: dict,
    mode: str,
    query_string: str | None,
    candidate_count: int,
    shortlist: list[dict],
    compact_grounding: dict | None,
    total_tokens: int | None,
) -> dict:
    payload: dict = {
        "conversation_id":  conversation_id,
        "profile_snapshot": profile_snapshot,
        "mode":             mode,
        "candidate_count":  candidate_count,
        "shortlist":        shortlist,
    }
    if query_string is not None: payload["query_string"] = query_string
    if compact_grounding is not None: payload["compact_grounding"] = compact_grounding
    if total_tokens is not None: payload["total_tokens"] = total_tokens

    result = get_client().schema("user").table("recommendation_results").insert(payload).execute()
    row = result.data[0]
    logger.info("create_recommendation: id=%s conversation=%s mode=%s phones=%d",
                row["recommendation_id"], conversation_id, mode, len(shortlist))
    return row


def get_latest_recommendation(conversation_id: str) -> dict | None:
    result = (
        get_client().schema("user").table("recommendation_results").select("*")
        .eq("conversation_id", conversation_id).order("created_at", desc=True).limit(1).execute()
    )
    return result.data[0] if result.data else None


def update_shortlist_with_explanations(recommendation_id: str, shortlist: list[dict]) -> None:
    get_client().schema("user").table("recommendation_results").update(
        {"shortlist": shortlist}
    ).eq("recommendation_id", recommendation_id).execute()
