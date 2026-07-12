"""
app/core/redis_client.py
========================
C3 — shared Redis foundation for the USER backend.

Mirror of the admin backend's app/core/redis_client.py (C1), same fail-open
policy and lifecycle. A single process-wide async client, created once at
startup, reused by:
  * the Redis-backed rate limiter (C3a, app/core/limiter.py),
  * the shared cross-backend Gemini governor (C3b, app/services/shared_governor.py),
  * the recommendation result cache + soft-lock (C3c/C3d,
    app/services/reco_cache.py).

FAIL OPEN, NOT CLOSED
---------------------
Redis is OPTIONAL infrastructure. If REDIS_URL is unset or the connection fails:
  * get_redis() returns None and every caller degrades gracefully — the rate
    limiter falls back to in-memory, the governor falls back to the in-process
    token bucket, the cache/soft-lock simply skips (every query computes itself).
  * The backend still boots. A missing cache must never deny a user a result.

Unlike the admin backend there is no REDIS_REQUIRED hard-fail switch here: the
user-facing path must stay available even with Redis down, so it is always
fail-open. (The safety-critical daily spend cap in safety_service is DB-backed
and independent of Redis, so cost control does not depend on this client.)

The user backend and the admin backend point REDIS_URL at the SAME Upstash
instance, which is what makes the shared governor (C3b) actually shared. Key
prefixes keep the two backends' other keys from colliding (rate-limit keys are
prefixed by slowapi; cache keys are prefixed here; only the governor keys are
deliberately shared, under a common 'gov:' prefix).
"""

from __future__ import annotations

import logging
from typing import Any

from app.core import config

logger = logging.getLogger(__name__)

_redis: Any | None = None
_connect_attempted: bool = False


async def connect_redis() -> Any | None:
    """
    Create and verify the shared Redis client. Idempotent; call once from the
    FastAPI lifespan startup. Returns the live client, or None if Redis is not
    configured / unreachable (always fail-open on the user side).
    """
    global _redis, _connect_attempted
    _connect_attempted = True

    if _redis is not None:
        return _redis

    if not config.REDIS_URL:
        logger.info("Redis: REDIS_URL not set — Redis features disabled (fail-open).")
        return None

    try:
        import redis.asyncio as aioredis

        client = aioredis.from_url(
            config.REDIS_URL,
            decode_responses=True,
            socket_timeout=config.REDIS_TIMEOUT_SECONDS,
            socket_connect_timeout=config.REDIS_TIMEOUT_SECONDS,
            health_check_interval=30,
            retry_on_timeout=True,
        )
        await client.ping()
        _redis = client
        logger.info("Redis: connected and PING OK.")
        return _redis
    except Exception as exc:  # noqa: BLE001 — fail-open by policy
        _redis = None
        logger.warning(
            "Redis: connection failed — continuing WITHOUT Redis (rate limiting "
            "falls back to in-memory, governor to in-process, caches skip). Error: %s",
            exc,
        )
        return None


async def close_redis() -> None:
    """Close the shared client on shutdown. Safe when nothing is connected."""
    global _redis
    if _redis is not None:
        try:
            await _redis.aclose()
            logger.info("Redis: connection closed.")
        except Exception as exc:  # noqa: BLE001
            logger.debug("Redis: error during close (ignored): %s", exc)
        finally:
            _redis = None


def get_redis() -> Any | None:
    """Return the shared client, or None if Redis is unavailable. Never raises."""
    return _redis


def is_available() -> bool:
    """True if a live client exists. Cheap; no I/O."""
    return _redis is not None


async def health_check() -> dict:
    """
    Best-effort health probe for the D3 system-health page. Never raises.
    Shapes match the admin backend's /diagnostics/redis for a uniform status UI.
    """
    if not config.REDIS_URL:
        return {"configured": False, "connected": False, "status": "disabled"}

    r = get_redis()
    if r is None:
        return {
            "configured": True,
            "connected": False,
            "status": "error",
            "error": "client not connected" if _connect_attempted else "connect not attempted yet",
        }

    try:
        import time
        t0 = time.monotonic()
        await r.ping()
        latency_ms = int((time.monotonic() - t0) * 1000)
        return {"configured": True, "connected": True, "status": "ok", "latency_ms": latency_ms}
    except Exception as exc:  # noqa: BLE001
        return {"configured": True, "connected": False, "status": "error", "error": str(exc)}
