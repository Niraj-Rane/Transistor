"""
app/core/redis_client.py
========================
C1 — shared Redis foundation.

A single process-wide async Redis client, created once at startup and reused by
every caller (rate limiters in C2, the shared Gemini/YouTube governor and caches
in C3, and the monitoring health check). Import `get_redis()` anywhere you need
it; never construct your own client.

DESIGN — FAIL OPEN, NOT CLOSED
------------------------------
Redis is treated as OPTIONAL infrastructure at this stage. That is deliberate:
  * If REDIS_URL is unset, connect() logs and returns without a client. Every
    accessor then returns None, and callers (rate limiters, caches) must treat a
    None client as "skip the Redis step" — i.e. allow the request through rather
    than blocking it. A cache/limiter that can't reach Redis should degrade to
    "no caching / no limiting", never to "deny everything".
  * If REDIS_URL is set but the connection/ping fails at startup, we log loudly.
    Whether that's fatal depends on REDIS_REQUIRED (default false): during the
    current pre-C2/C3 phase a broken Redis must not stop the admin backend from
    booting. Flip REDIS_REQUIRED=true once real rate limiting depends on it.

The client uses a short socket + operation timeout (config.REDIS_TIMEOUT_SECONDS)
so a slow/unreachable Redis fails fast instead of stalling an endpoint, and
`decode_responses=True` so callers get str keys/values rather than bytes.

USAGE
-----
    from app.core.redis_client import get_redis

    async def some_handler():
        r = get_redis()
        if r is None:
            ...  # Redis unavailable — fall back / skip
            return
        await r.incr("some:counter")

Lifecycle (connect at startup, close at shutdown) is driven from the FastAPI
lifespan in app/main.py via connect_redis() / close_redis().
"""

from __future__ import annotations

import logging
from typing import Any

from app.core import config

logger = logging.getLogger(__name__)

# The process-wide client. None means "no Redis available" (unset URL or a failed
# connect). Accessors below never raise on a missing client — they return None so
# callers can fail open.
_redis: Any | None = None
_connect_attempted: bool = False


async def connect_redis() -> Any | None:
    """
    Create and verify the shared Redis client. Idempotent: safe to call once from
    the FastAPI lifespan startup. Returns the live client, or None if Redis is not
    configured / unreachable (and REDIS_REQUIRED is false).

    Raises RuntimeError ONLY when REDIS_REQUIRED=true and the connection can't be
    established — so production can opt into "no Redis, no boot" once C2/C3 depend
    on it. Under the default (REDIS_REQUIRED=false), all failures are swallowed to
    a warning and the app continues with Redis features disabled.
    """
    global _redis, _connect_attempted
    _connect_attempted = True

    if _redis is not None:
        return _redis  # already connected

    if not config.REDIS_URL:
        # No URL configured. Not an error under the current optional-infra policy.
        if config.REDIS_REQUIRED:
            raise RuntimeError(
                "REDIS_REQUIRED=true but REDIS_URL is empty — cannot start."
            )
        logger.info("Redis: REDIS_URL not set — Redis disabled (features no-op).")
        return None

    try:
        # Imported lazily so the package is only needed when Redis is actually used.
        import redis.asyncio as aioredis

        client = aioredis.from_url(
            config.REDIS_URL,
            decode_responses=True,                       # str in / str out
            socket_timeout=config.REDIS_TIMEOUT_SECONDS,  # per-op read timeout
            socket_connect_timeout=config.REDIS_TIMEOUT_SECONDS,
            health_check_interval=30,                     # ping idle conns periodically
            retry_on_timeout=True,
        )
        # Verify the connection actually works before we hand it out. A bad token
        # or unreachable host surfaces here, not on the first real command deep in
        # a request handler.
        await client.ping()
        _redis = client
        logger.info("Redis: connected and PING OK.")
        return _redis

    except Exception as exc:  # noqa: BLE001 — connection failures are handled by policy
        _redis = None
        if config.REDIS_REQUIRED:
            # Hard fail — the operator asked for Redis to be mandatory.
            raise RuntimeError(f"Redis connection failed and REDIS_REQUIRED=true: {exc}") from exc
        logger.warning(
            "Redis: connection failed — continuing WITHOUT Redis (features no-op). "
            "Set REDIS_REQUIRED=true to make this fatal. Error: %s",
            exc,
        )
        return None


async def close_redis() -> None:
    """Close the shared client on shutdown. Safe to call when nothing connected."""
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
    """
    Return the shared client, or None if Redis is unavailable.

    Callers MUST handle None by failing open (skip the cache/limiter step). This
    accessor never raises and never blocks — it just hands back whatever the
    startup connect produced.
    """
    return _redis


def is_available() -> bool:
    """True if a live Redis client exists. Cheap; does not perform I/O."""
    return _redis is not None


async def health_check() -> dict:
    """
    Best-effort health probe for the monitoring/diagnostics layer. Never raises.

    Returns one of:
      {"configured": False, "connected": False, "status": "disabled"}
        — REDIS_URL not set; Redis intentionally off.
      {"configured": True,  "connected": True,  "status": "ok", "latency_ms": N}
        — ping succeeded.
      {"configured": True,  "connected": False, "status": "error", "error": "..."}
        — configured but the ping failed right now.
    """
    if not config.REDIS_URL:
        return {"configured": False, "connected": False, "status": "disabled"}

    r = get_redis()
    if r is None:
        # Configured, but startup connect didn't produce a client (or not yet run).
        return {
            "configured": True,
            "connected": False,
            "status": "error",
            "error": "client not connected"
            if _connect_attempted
            else "connect not attempted yet",
        }

    try:
        import time
        t0 = time.monotonic()
        await r.ping()
        latency_ms = int((time.monotonic() - t0) * 1000)
        return {"configured": True, "connected": True, "status": "ok", "latency_ms": latency_ms}
    except Exception as exc:  # noqa: BLE001
        return {"configured": True, "connected": False, "status": "error", "error": str(exc)}
