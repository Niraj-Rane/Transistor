"""
app/services/reco_cache.py
==========================
C3c + C3d — recommendation result cache with soft-lock (dedupe concurrent work).

WHAT THIS SOLVES
----------------
The recommendation pipeline's expensive part is upstream of persistence:
  * query_composer.compose_query()   → a Gemini call
  * vector_search_service.semantic_search() → a Gemini EMBEDDING call + KNN
  * rerank                            → CPU
Two users with the SAME buyer profile (or one user re-running an identical
search, or a burst of duplicate submits) would each pay those Gemini calls and
recompute the identical shortlist. At alpha/beta scale a viral link or a retry
storm turns into N identical Gemini calls.

This module gives the orchestrator two primitives:
  (C3d) a SEMANTIC RESULT CACHE keyed by a hash of the profile's shortlist-
        determining fields — so an identical profile reuses the computed
        shortlist + query_string instead of recomputing.
  (C3c) a SOFT-LOCK so that when many identical profiles arrive at once, exactly
        ONE computes while the others briefly wait for its result (dedupe), then
        read the cache — collapsing a burst to a single pipeline run.

WHAT IS AND ISN'T CACHED
------------------------
Cached: the pure COMPUTATION output (shortlist, mode, query_string,
candidate_count, relaxations, compact_grounding, total_tokens). This is a
function of the profile + the current catalog, not of who asked.
NOT cached / still per-call: the user.recommendation_results ROW. Each
conversation still gets its own persisted recommendation row (its own
recommendation_id) written from the cached computation — so history, ownership,
and the Q&A phase are unaffected. The cache only skips the Gemini/embedding work.

FAIL OPEN
---------
Every function degrades to "no cache" when Redis is unavailable: get returns
None (compute normally), the soft-lock is a no-op (everyone computes), set is a
no-op. A cache outage can only cost extra compute, never a wrong or missing
result. TTL is short (default 10 min) because the catalog and inferred tiers can
change under an admin commit; a stale shortlist self-heals quickly.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from typing import Any

from app.core.models import BuyerProfile

logger = logging.getLogger(__name__)

# Key namespace in the shared Redis instance.
_CACHE_PREFIX = "reco:cache:v1"
_LOCK_PREFIX = "reco:lock:v1"

# How long a computed shortlist stays warm. Short: an admin commit can change
# inferred tiers / add phones, and we'd rather recompute than serve stale ranking.
_CACHE_TTL_SECONDS = 600

# Soft-lock: how long the compute lock is held (must exceed worst-case pipeline
# latency so the lock doesn't expire mid-compute and let a second runner in), and
# how long a waiter polls for the winner's result before giving up and computing
# itself (bounded so a user never hangs).
_LOCK_TTL_SECONDS = 30
_WAIT_TOTAL_SECONDS = 6.0
_WAIT_POLL_SECONDS = 0.25


def _get_redis():
    try:
        from app.core.redis_client import get_redis
        return get_redis()
    except Exception:  # noqa: BLE001
        return None


def profile_cache_key(profile: BuyerProfile) -> str:
    """
    Build a stable cache key from ONLY the profile fields that determine the
    shortlist. Two profiles that would produce the same recommendation must hash
    to the same key; conversation id / user id / timestamps are deliberately
    excluded so different users with identical needs share the computation.

    The field set mirrors what _run_pipeline actually reads: budget bounds, the
    hard-filter inputs, use cases, and the soft/embedding preference channel.
    extra_preferences is canonicalised (sorted keys) so dict ordering can't split
    the key. If BuyerProfile grows a shortlist-affecting field, add it here.
    """
    try:
        p = profile.model_dump()
    except Exception:  # noqa: BLE001 — never let key building crash a request
        return ""

    def _norm(v: Any) -> Any:
        if isinstance(v, dict):
            return {k: _norm(v[k]) for k in sorted(v)}
        if isinstance(v, (list, tuple)):
            # Order-insensitive for list-valued preferences (use_cases, brands…):
            # sort by JSON repr so ["a","b"] and ["b","a"] share a key.
            try:
                return sorted((_norm(x) for x in v), key=lambda x: json.dumps(x, sort_keys=True))
            except TypeError:
                return [_norm(x) for x in v]
        return v

    # Whitelist the shortlist-determining fields. Unknown/extra fields are ignored
    # so incidental profile metadata can't fragment the cache. These names match
    # BuyerProfile exactly (core/models.py); the expanded question answers all live
    # inside extra_preferences, which is canonicalised whole.
    keyed = {
        "budget_min": p.get("budget_min"),
        "budget_max": p.get("budget_max"),
        "budget_band": p.get("budget_band"),
        "primary_use": p.get("primary_use"),
        "performance_priority": p.get("performance_priority"),
        "camera_importance": p.get("camera_importance"),
        "brand_include": _norm(p.get("brand_include")),
        "brand_exclude": _norm(p.get("brand_exclude")),
        "form_factor": p.get("form_factor"),
        "extra_preferences": _norm(p.get("extra_preferences")),
    }
    blob = json.dumps(keyed, sort_keys=True, separators=(",", ":"), default=str)
    digest = hashlib.sha256(blob.encode("utf-8")).hexdigest()[:32]
    return f"{_CACHE_PREFIX}:{digest}"


async def get_cached(cache_key: str) -> dict | None:
    """Return the cached computation for this profile key, or None (compute)."""
    if not cache_key:
        return None
    r = _get_redis()
    if r is None:
        return None
    try:
        raw = await r.get(cache_key)
        if not raw:
            return None
        data = json.loads(raw)
        logger.info("reco_cache: HIT %s", cache_key)
        return data
    except Exception as exc:  # noqa: BLE001
        logger.debug("reco_cache: get failed (%s)", exc)
        return None


async def set_cached(cache_key: str, computation: dict) -> None:
    """Store the computation with a short TTL. Best-effort."""
    if not cache_key:
        return
    r = _get_redis()
    if r is None:
        return
    try:
        await r.set(cache_key, json.dumps(computation, default=str), ex=_CACHE_TTL_SECONDS)
    except Exception as exc:  # noqa: BLE001
        logger.debug("reco_cache: set failed (%s)", exc)


async def acquire_soft_lock(cache_key: str, holder_id: str) -> bool:
    """
    Try to become the single computing runner for this profile key.

    Returns True if THIS caller acquired the lock (it should compute + set_cached
    + release). Returns False if someone else holds it (this caller should wait
    for their result via wait_for_result, then fall back to computing if the wait
    times out). No-op → returns True when Redis is unavailable (everyone computes;
    correctness is preserved, only dedupe is lost).
    """
    if not cache_key:
        return True
    r = _get_redis()
    if r is None:
        return True
    try:
        got = await r.set(f"{_LOCK_PREFIX}:{cache_key}", holder_id, nx=True, ex=_LOCK_TTL_SECONDS)
        return bool(got)
    except Exception as exc:  # noqa: BLE001
        logger.debug("reco_cache: lock acquire failed, proceeding to compute (%s)", exc)
        return True


async def release_soft_lock(cache_key: str, holder_id: str) -> None:
    """Release the lock IFF we still hold it (compare-and-delete, so we never
    delete a lock a later runner acquired after ours expired). Best-effort."""
    if not cache_key:
        return
    r = _get_redis()
    if r is None:
        return
    try:
        # Atomic compare-and-delete via Lua so we only delete our own lock.
        await r.eval(
            "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
            1, f"{_LOCK_PREFIX}:{cache_key}", holder_id,
        )
    except Exception as exc:  # noqa: BLE001
        logger.debug("reco_cache: lock release failed (%s)", exc)


async def wait_for_result(cache_key: str) -> dict | None:
    """
    A non-winning caller waits up to _WAIT_TOTAL_SECONDS for the winner to publish
    the result to the cache, polling every _WAIT_POLL_SECONDS. Returns the cached
    computation as soon as it appears, or None if the wait elapses (caller then
    computes itself — the winner may have crashed or been slow; never hang a user).
    """
    if not cache_key:
        return None
    r = _get_redis()
    if r is None:
        return None
    waited = 0.0
    while waited < _WAIT_TOTAL_SECONDS:
        await asyncio.sleep(_WAIT_POLL_SECONDS)
        waited += _WAIT_POLL_SECONDS
        cached = await get_cached(cache_key)
        if cached is not None:
            logger.info("reco_cache: waiter got winner's result after %.2fs (%s)", waited, cache_key)
            return cached
    logger.info("reco_cache: waiter timed out after %.1fs, will compute (%s)", waited, cache_key)
    return None
