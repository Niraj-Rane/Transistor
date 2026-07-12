"""
app/core/cached_aggregate.py
============================
A tiny async helper for caching expensive read-model aggregations in Redis, with
graceful fallback to computing live when Redis is unavailable.

WHY
  The user-analytics dashboards (D1 traffic, D2 signups) scan thousands of rows
  and roll them up in Python. That work should NOT run on every dashboard poll.
  This helper runs the heavy sync compute function ONCE per TTL, stores the JSON
  result in Redis, and serves subsequent hits from cache — so the math happens
  in the background (a single refresh per TTL) instead of per request.

DESIGN — FAIL OPEN
  Redis is optional infra (see redis_client.py). If Redis is down or unset, this
  helper simply computes live every time — correctness is never sacrificed for
  the cache, only speed. A cache read/write error is swallowed to a debug log.

  The compute function is always run via asyncio.to_thread, so the sync Supabase
  client never blocks the event loop, cached or not.

USAGE
    from app.core.cached_aggregate import cached_aggregate

    data = await cached_aggregate(
        key="user_traffic:30",
        ttl_seconds=120,
        compute=lambda: user_analytics_repository.fetch_traffic_overview(days=30),
    )

  `compute` must be a zero-arg sync callable returning a JSON-serialisable dict.
  Pass a `force_refresh=True` to bypass the cached value and recompute (used by a
  "refresh now" button).
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Callable

from app.core.redis_client import get_redis

logger = logging.getLogger(__name__)

# All keys are namespaced so they never collide with rate-limit / governor keys.
_PREFIX = "agg:"


async def cached_aggregate(
    *,
    key: str,
    ttl_seconds: int,
    compute: Callable[[], dict],
    force_refresh: bool = False,
) -> dict:
    """
    Return the aggregation for `key`, from Redis if fresh, else computed live
    (in a worker thread) and cached for `ttl_seconds`.

    Never raises on a Redis problem — falls back to a live compute. The returned
    dict carries a "_cache" field describing how it was served
    ("hit" | "miss" | "bypass" | "no_redis"), useful for the dashboard footer.
    """
    r = get_redis()
    rkey = _PREFIX + key

    # 1. Try cache (unless bypassing).
    if r is not None and not force_refresh:
        try:
            raw = await r.get(rkey)
            if raw:
                data = json.loads(raw)
                if isinstance(data, dict):
                    data["_cache"] = "hit"
                    return data
        except Exception as exc:  # noqa: BLE001 — cache read must never break the endpoint
            logger.debug("cached_aggregate: read failed for %s: %s", key, exc)

    # 2. Compute live in a worker thread (never blocks the loop).
    data = await asyncio.to_thread(compute)

    # 3. Best-effort write-back.
    served = "bypass" if force_refresh else "miss"
    if r is not None:
        try:
            await r.set(rkey, json.dumps(data, default=str), ex=ttl_seconds)
        except Exception as exc:  # noqa: BLE001
            logger.debug("cached_aggregate: write failed for %s: %s", key, exc)
    else:
        served = "no_redis"

    if isinstance(data, dict):
        data["_cache"] = served
    return data
