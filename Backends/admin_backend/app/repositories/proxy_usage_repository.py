"""
B4 instrumentation — proxy_usage_log repository.

Durable per-attempt log of every residential-proxy transcript fetch funnelled
through youtube_transcript_client.fetch_transcript_srt. One row per ATTEMPT.

Mirrors the fire-and-forget contract of gemini_call_log_repository:
  1. insert_proxy_usage(...)  — sync insert, standard repository style.
  2. log_proxy_usage(...)     — async fire-and-forget wrapper that runs the sync
                                insert in a thread and swallows ALL exceptions, so
                                a logging failure can never crash or slow a fetch.

No credential material is ever written — only proxy_host, the sticky session id
(not a secret), the outcome, and timing/latency.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

logger = logging.getLogger(__name__)

_SCHEMA = "pipeline"
_TABLE = "proxy_usage_log"

_VALID_OUTCOMES = {"success", "transient_error", "content_failure", "disabled"}


def insert_proxy_usage(
    *,
    outcome: str,
    yt_video_id: str | None = None,
    proxy_host: str | None = None,
    session_id: str | None = None,
    attempt_number: int = 1,
    error_class: str | None = None,
    latency_ms: int | None = None,
    language_code: str | None = None,
    is_auto: bool | None = None,
    proxy_enabled: bool = True,
) -> None:
    """
    Insert one attempt row into pipeline.proxy_usage_log. Synchronous (uses the
    sync supabase client like every other repository). Callers should invoke via
    log_proxy_usage() so it runs off the event loop and never surfaces an error.
    """
    from app.core.supabase_client import get_client

    # Defensive: an unknown outcome would fail the CHECK; coerce to a safe bucket.
    safe_outcome = outcome if outcome in _VALID_OUTCOMES else "transient_error"

    row: dict[str, Any] = {
        "outcome":        safe_outcome,
        "attempt_number": attempt_number,
        "proxy_enabled":  proxy_enabled,
    }
    if yt_video_id   is not None: row["yt_video_id"]   = yt_video_id
    if proxy_host    is not None: row["proxy_host"]    = proxy_host
    if session_id    is not None: row["session_id"]    = session_id
    if error_class   is not None: row["error_class"]   = error_class[:200]
    if latency_ms    is not None: row["latency_ms"]    = latency_ms
    if language_code is not None: row["language_code"] = language_code
    if is_auto       is not None: row["is_auto"]       = is_auto

    (
        get_client()
        .schema(_SCHEMA)
        .table(_TABLE)
        .insert(row)
        .execute()
    )


async def log_proxy_usage(**fields) -> None:
    """
    Fire-and-forget insert of one attempt row. Spawns a background task that runs
    the sync insert in a thread and swallows ALL exceptions — identical contract
    to log_gemini_call. Returns immediately; never blocks or raises into the
    transcript fetch path.
    """
    async def _do() -> None:
        try:
            await asyncio.to_thread(insert_proxy_usage, **fields)
        except Exception as exc:  # noqa: BLE001 — logging must never crash the pipeline
            logger.debug("log_proxy_usage: insert failed silently: %s", exc)

    try:
        asyncio.create_task(_do())
    except RuntimeError:
        # No running loop (called from a sync context) — skip rather than raise.
        logger.debug("log_proxy_usage: no running event loop; skipping usage row.")
