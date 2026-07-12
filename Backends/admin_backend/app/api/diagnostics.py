"""
app/api/diagnostics.py
======================
A0 instrumentation — usage diagnostics endpoint.

One admin-facing, read-only endpoint that turns "learn your usage shape" into
something you look at instead of grep:

  GET /admin/diagnostics/usage?window_minutes=60

Aggregates pipeline.gemini_call_log (per-model calls, outcomes, retry pressure,
latency percentiles, token sums over the window) and pipeline.youtube_search_log
(today's estimated unit spend). Purely observational — no mutation, no governor.
All reads go through diagnostics_repository (sync) via asyncio.to_thread.
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, HTTPException, Query

from app.repositories.diagnostics_repository import (
    gemini_usage_rollup,
    youtube_units_today,
)
from app.services.rate_governor import gemini_governor, youtube_governor

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/diagnostics", tags=["diagnostics"])


@router.get("/usage")
async def get_usage(
    window_minutes: int = Query(
        60, ge=1, le=1440,
        description="Look-back window for the Gemini rollup, in minutes (1–1440).",
    ),
):
    """
    GET /admin/diagnostics/usage

    Returns:
        {
          "gemini":  { window_minutes, models: [...], totals: {...} },
          "youtube": { searches_today, estimated_units_today, ... }
        }

    Gemini `models[]` fields per model:
      logical_calls, success, rate_limit, transient, non_retryable,
      total_attempts, retried_attempts, avg_attempts_per_call,
      p50_latency_ms, p95_latency_ms, prompt_tokens, output_tokens.

    `avg_attempts_per_call` and `retried_attempts` are the retry-pressure signal
    that the semaphore/backoff/timeout values were previously guessed against;
    token sums count only each call's final successful attempt (no double-count).
    """
    try:
        gemini, youtube = await asyncio.gather(
            asyncio.to_thread(gemini_usage_rollup, window_minutes),
            asyncio.to_thread(youtube_units_today),
        )
    except Exception as exc:  # noqa: BLE001
        logger.exception("get_usage: diagnostics aggregation failed: %s", exc)
        raise HTTPException(
            status_code=500,
            detail=f"Diagnostics aggregation failed: {exc}",
        )

    # A3: live governor levels. Unlike the historical rollups above (what already
    # happened, from the DB logs), this is the CURRENT in-process bucket state:
    # how much RPM/TPM headroom remains right now, and today's YouTube unit spend
    # against the self-imposed daily cap. Best-effort — a snapshot failure must
    # not blank out the historical data, so it degrades to None.
    governor: dict | None = None
    try:
        gem_snap, yt_snap = await asyncio.gather(
            gemini_governor.snapshot(),
            youtube_governor.snapshot(),
        )
        governor = {"gemini": gem_snap, "youtube": yt_snap}
    except Exception as exc:  # noqa: BLE001
        logger.warning("get_usage: governor snapshot failed (non-fatal): %s", exc)
        governor = None

    return {"gemini": gemini, "youtube": youtube, "governor": governor}


@router.get("/redis")
async def get_redis_health():
    """
    C1 — Redis connectivity health.

    Returns the shared Redis client's current state so the monitoring layer (and
    an operator) can see at a glance whether the cache/rate-limit substrate is up:

      {"configured": false, "connected": false, "status": "disabled"}
        — REDIS_URL not set; Redis is intentionally off (features no-op).
      {"configured": true, "connected": true, "status": "ok", "latency_ms": N}
        — connected and responding to PING.
      {"configured": true, "connected": false, "status": "error", "error": "..."}
        — configured but unreachable right now.

    Never raises — a Redis problem surfaces as a status field, not a 500, so this
    endpoint stays usable precisely when Redis is the thing that's broken.
    """
    from app.core.redis_client import health_check
    return await health_check()
