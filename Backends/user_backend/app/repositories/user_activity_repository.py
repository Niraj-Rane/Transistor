"""
user_activity_repository.py — D5 user activity log writer.

Append-only writes to user.user_activity_log, the user-side analogue of the
admin activity log (A0). One row per meaningful user action, keyed by the
resolved app_users.user_id (anonymous or registered).

Mirrors analytics_repository / mode_usage_repository:
  * synchronous — ALWAYS call via asyncio.to_thread() (m17); never await directly.
  * never raises — a failed activity write must not break the request path.

Two entry points:
  log_activity(...)        — a normal action row (no token cost).
  log_activity_tokens(...) — an action row that also carries D6 token usage
                             (query embedding / LLM call). tokens_in/out/model
                             are stamped so per-user token totals can be summed
                             straight from this table.

Called by: session_service, conversation_engine, recommend.py, qa.py, and the
embedding/LLM call sites (all via asyncio.to_thread).
"""

from __future__ import annotations

import logging

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)

_TABLE = "user_activity_log"

# Kept in sync with the migration-095 CHECK constraint. A value outside this set
# would fail the insert; we clamp unknowns to 'other' defensively so a typo at a
# call site can never drop a row on the floor with a constraint error.
_ALLOWED = {
    "funnel_start", "query_run", "open_query", "recommendation_served",
    "qa_asked", "new_search", "profile_updated", "mode_used",
    "embedding_generated", "llm_call", "other",
}


def _coerce_action(action_type: str) -> str:
    return action_type if action_type in _ALLOWED else "other"


def log_activity(
    action_type: str,
    *,
    user_id: str | None,
    conversation_id: str | None = None,
    target_kind: str | None = None,
    target_id: str | None = None,
    target_label: str | None = None,
    metadata: dict | None = None,
) -> None:
    """
    Append one user activity row (no token cost). Fire-and-forget.

    user_id is required by the table; if it is missing (e.g. an action we could
    not attribute to an owner) we skip the write rather than error — an
    unattributable row has no value to D4/D6 and the table forbids null user_id.
    """
    if not user_id:
        logger.debug("user_activity: skipped %s — no user_id", action_type)
        return

    row: dict = {"action_type": _coerce_action(action_type), "user_id": user_id}
    if conversation_id:
        row["conversation_id"] = conversation_id
    if target_kind:
        row["target_kind"] = target_kind
    if target_id:
        row["target_id"] = target_id
    if target_label:
        row["target_label"] = target_label
    if metadata:
        row["metadata"] = metadata

    try:
        get_client().schema("user").table(_TABLE).insert(row).execute()
        logger.debug("user_activity: %s user=%s conv=%s", action_type, user_id[:8], conversation_id)
    except Exception as exc:  # noqa: BLE001 — writer must never surface
        logger.warning("user_activity: failed to log %s: %s", action_type, exc)


def log_activity_tokens(
    action_type: str,
    *,
    user_id: str | None,
    tokens_in: int | None = None,
    tokens_out: int | None = None,
    model: str | None = None,
    conversation_id: str | None = None,
    target_label: str | None = None,
    metadata: dict | None = None,
) -> None:
    """
    Append one user activity row that ALSO carries D6 token usage. Same
    fire-and-forget contract as log_activity. Use for embedding / LLM call sites
    so per-user token consumption is attributable and a heavy user is identifiable.
    """
    if not user_id:
        logger.debug("user_activity: skipped %s (tokens) — no user_id", action_type)
        return

    row: dict = {"action_type": _coerce_action(action_type), "user_id": user_id}
    if tokens_in is not None:
        row["tokens_in"] = int(tokens_in)
    if tokens_out is not None:
        row["tokens_out"] = int(tokens_out)
    if model:
        row["model"] = model
    if conversation_id:
        row["conversation_id"] = conversation_id
    if target_label:
        row["target_label"] = target_label
    if metadata:
        row["metadata"] = metadata

    try:
        get_client().schema("user").table(_TABLE).insert(row).execute()
        logger.debug(
            "user_activity: %s user=%s tokens=%s/%s model=%s",
            action_type, user_id[:8], tokens_in, tokens_out, model,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("user_activity: failed to log %s (tokens): %s", action_type, exc)
