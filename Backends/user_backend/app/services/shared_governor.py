"""
app/services/shared_governor.py
===============================
C3b — cross-backend Gemini rate governor (Redis-backed, distributed).

THE PROBLEM
-----------
The admin backend and the user backend are SEPARATE processes. Each already has
(or, for the user side, needs) an in-process RPM/TPM token bucket. But Gemini's
rate limit is per-API-KEY, and both backends call Gemini with the SAME key. Two
independent in-process governors each think they own the whole budget, so
together they can burst to ~2× the real limit and trip 429s exactly when both
sides are busy (admin committing a phone while users hammer the reco funnel).

THE FIX
-------
Move the token-bucket STATE into Redis (the same Upstash instance both backends
already share for C1/C2/C3). One bucket per resource, keyed under a common
'gov:' prefix, mutated by an atomic Lua script so RPM/TPM checks are race-free
across processes. Now admin + user draw from ONE budget.

    reserved = await gemini_governor.acquire_call()   # waits on shared RPM+TPM
    ... make the Gemini call ...
    await gemini_governor.reconcile(reserved, actual_tokens)

FAIL OPEN
---------
If Redis is unavailable, acquire_call()/reconcile() fall back to a LOCAL
in-process token bucket (same math as the admin rate_governor). So a Redis
outage degrades the governor to per-process pacing — never to "unlimited" (the
local bucket still caps this process) and never to a hard failure. The local
bucket is sized to the SAME limits, so a single process under Redis-down is
paced correctly; only the cross-process sharing is lost until Redis returns.

LUA — atomic token bucket
-------------------------
Continuous-refill token bucket held as two Redis keys per bucket:
    {key}:tokens  — current token count (float)
    {key}:ts      — last refill timestamp (ms)
The script refills based on elapsed time, then either removes `want` tokens
(returning wait=0) or reports how long to wait. The caller sleeps and retries.
This mirrors the admin TokenBucket semantics so behaviour is identical whether
the state is local or shared.

CONFIG
------
Limits come from the SAME env var names the admin governor uses, so setting
GEMINI_RPM_LIMIT / GEMINI_TPM_LIMIT once (identically in both .env files) makes
the two sides agree on the shared budget. Defaults match the admin governor.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time

logger = logging.getLogger("user.shared_governor")


def _env_int(name: str, default: int) -> int:
    try:
        v = os.environ.get(name)
        return int(v) if v is not None and v.strip() else default
    except (TypeError, ValueError):
        return default


# Same names + defaults as admin app/services/rate_governor.py so both backends
# agree on the shared budget when the .env values match.
GEMINI_RPM_LIMIT: int = _env_int("GEMINI_RPM_LIMIT", 120)
GEMINI_TPM_LIMIT: int = _env_int("GEMINI_TPM_LIMIT", 600_000)
GEMINI_TPM_ESTIMATE_PER_CALL: int = _env_int("GEMINI_TPM_ESTIMATE_PER_CALL", 20_000)

# Shared key namespace — the admin backend uses the SAME prefix so both draw from
# one bucket. Bump the version suffix only if the bucket semantics change.
_GOV_PREFIX = "gov:gemini:v1"

# Atomic refill-and-take. KEYS[1]={key}:tokens KEYS[2]={key}:ts
# ARGV: capacity, refill_per_sec, now_ms, want
# Returns: {granted(0/1), wait_ms}
_LUA_TAKE = """
local cap   = tonumber(ARGV[1])
local rate  = tonumber(ARGV[2])
local now   = tonumber(ARGV[3])
local want  = tonumber(ARGV[4])
local tokens = tonumber(redis.call('GET', KEYS[1]))
local ts     = tonumber(redis.call('GET', KEYS[2]))
if tokens == nil then tokens = cap end
if ts == nil then ts = now end
local elapsed = (now - ts) / 1000.0
if elapsed > 0 then
  tokens = math.min(cap, tokens + elapsed * rate)
  ts = now
end
if want > cap then want = cap end
local granted = 0
local wait_ms = 0
if tokens >= want then
  tokens = tokens - want
  granted = 1
else
  local deficit = want - tokens
  wait_ms = math.floor((deficit / rate) * 1000)
end
redis.call('SET', KEYS[1], tokens)
redis.call('SET', KEYS[2], ts)
-- expire idle buckets after 5 min so a quiet period resets cleanly
redis.call('PEXPIRE', KEYS[1], 300000)
redis.call('PEXPIRE', KEYS[2], 300000)
return {granted, wait_ms}
"""

# Atomic refund (used for TPM reconciliation when actual < reserved).
# KEYS[1]={key}:tokens  ARGV: capacity, n
_LUA_REFUND = """
local cap = tonumber(ARGV[1])
local n   = tonumber(ARGV[2])
local tokens = tonumber(redis.call('GET', KEYS[1]))
if tokens == nil then tokens = cap end
tokens = math.min(cap, tokens + n)
redis.call('SET', KEYS[1], tokens)
redis.call('PEXPIRE', KEYS[1], 300000)
return 1
"""


class _LocalBucket:
    """In-process fallback token bucket (same math as admin TokenBucket)."""

    def __init__(self, capacity: int, name: str):
        self._capacity = float(max(1, capacity))
        self._tokens = float(capacity)
        self._refill_per_sec = self._capacity / 60.0
        self._last = time.monotonic()
        self._lock = asyncio.Lock()
        self._name = name

    def _replenish(self) -> None:
        now = time.monotonic()
        elapsed = now - self._last
        if elapsed > 0:
            self._tokens = min(self._capacity, self._tokens + elapsed * self._refill_per_sec)
            self._last = now

    async def acquire(self, n: int) -> None:
        want = min(float(n), self._capacity)
        while True:
            async with self._lock:
                self._replenish()
                if self._tokens >= want:
                    self._tokens -= want
                    return
                deficit = want - self._tokens
                wait_s = deficit / self._refill_per_sec
            await asyncio.sleep(min(wait_s, 0.5))

    async def refund(self, n: int) -> None:
        if n <= 0:
            return
        async with self._lock:
            self._replenish()
            self._tokens = min(self._capacity, self._tokens + float(n))


class SharedGeminiGovernor:
    """
    Distributed RPM+TPM governor. Prefers Redis (shared across backends); falls
    back to local in-process buckets when Redis is unavailable.
    """

    def __init__(
        self,
        rpm_limit: int = GEMINI_RPM_LIMIT,
        tpm_limit: int = GEMINI_TPM_LIMIT,
        tpm_estimate: int = GEMINI_TPM_ESTIMATE_PER_CALL,
    ):
        self._rpm_cap = rpm_limit
        self._tpm_cap = tpm_limit
        self._tpm_estimate = max(1, tpm_estimate)
        self._rpm_rate = rpm_limit / 60.0
        self._tpm_rate = tpm_limit / 60.0
        # Local fallbacks (used only when Redis is down).
        self._local_rpm = _LocalBucket(rpm_limit, "gemini-rpm-local")
        self._local_tpm = _LocalBucket(tpm_limit, "gemini-tpm-local")
        self._warned_local = False

    def _get_redis(self):
        # Imported lazily so this module has no import-time dependency on the
        # Redis client being connected yet.
        try:
            from app.core.redis_client import get_redis
            return get_redis()
        except Exception:  # noqa: BLE001
            return None

    async def _take_redis(self, r, bucket: str, cap: int, rate: float, want: int) -> bool:
        """One atomic take attempt. Returns True if granted, else sleeps the
        advised wait and returns False (caller loops)."""
        now_ms = int(time.time() * 1000)
        try:
            granted, wait_ms = await r.eval(
                _LUA_TAKE, 2,
                f"{_GOV_PREFIX}:{bucket}:tokens", f"{_GOV_PREFIX}:{bucket}:ts",
                cap, rate, now_ms, want,
            )
        except Exception as exc:  # noqa: BLE001 — Redis blip mid-acquire → caller falls back
            raise _RedisGovUnavailable(str(exc)) from exc
        if int(granted) == 1:
            return True
        await asyncio.sleep(min(int(wait_ms) / 1000.0, 0.5))
        return False

    async def acquire_call(self) -> int:
        """
        Wait for one RPM slot and the per-call TPM estimate against the SHARED
        budget (or local fallback). Returns the reserved TPM token count.
        """
        r = self._get_redis()
        if r is None:
            await self._local_rpm.acquire(1)
            await self._local_tpm.acquire(self._tpm_estimate)
            return self._tpm_estimate

        try:
            # RPM first (cheap), then TPM (estimate).
            while not await self._take_redis(r, "rpm", self._rpm_cap, self._rpm_rate, 1):
                pass
            while not await self._take_redis(r, "tpm", self._tpm_cap, self._tpm_rate, self._tpm_estimate):
                pass
            return self._tpm_estimate
        except _RedisGovUnavailable as exc:
            if not self._warned_local:
                logger.warning("shared_governor: Redis unavailable, using local buckets: %s", exc)
                self._warned_local = True
            await self._local_rpm.acquire(1)
            await self._local_tpm.acquire(self._tpm_estimate)
            return self._tpm_estimate

    async def reconcile(self, reserved: int, actual_tokens: int | None) -> None:
        """True up the shared TPM bucket after a call (drain extra / refund surplus)."""
        if actual_tokens is None:
            return
        actual = max(0, int(actual_tokens))
        r = self._get_redis()

        if r is None:
            if actual > reserved:
                await self._local_tpm.acquire(actual - reserved)
            elif actual < reserved:
                await self._local_tpm.refund(reserved - actual)
            return

        try:
            if actual > reserved:
                while not await self._take_redis(r, "tpm", self._tpm_cap, self._tpm_rate, actual - reserved):
                    pass
            elif actual < reserved:
                await r.eval(
                    _LUA_REFUND, 1,
                    f"{_GOV_PREFIX}:tpm:tokens", self._tpm_cap, reserved - actual,
                )
        except (_RedisGovUnavailable, Exception) as exc:  # noqa: BLE001
            # Reconciliation is best-effort; a failure here just means the TPM
            # bucket is slightly off until the next refill. Never block the call.
            logger.debug("shared_governor: reconcile skipped (%s)", exc)

    async def snapshot(self) -> dict:
        """Current shared bucket levels, for the D3 health/diagnostics page."""
        r = self._get_redis()
        if r is None:
            return {"backend": "local", "rpm_cap": self._rpm_cap, "tpm_cap": self._tpm_cap}
        try:
            rpm_tokens = await r.get(f"{_GOV_PREFIX}:rpm:tokens")
            tpm_tokens = await r.get(f"{_GOV_PREFIX}:tpm:tokens")
            return {
                "backend": "redis",
                "rpm": {"available": round(float(rpm_tokens), 1) if rpm_tokens else self._rpm_cap, "capacity": self._rpm_cap},
                "tpm": {"available": round(float(tpm_tokens), 1) if tpm_tokens else self._tpm_cap, "capacity": self._tpm_cap},
            }
        except Exception as exc:  # noqa: BLE001
            return {"backend": "redis", "error": str(exc)}


class _RedisGovUnavailable(Exception):
    """Internal: signals a Redis error during a governor op so we fall back local."""


# Module-level singleton — the ONE shared governor for this process.
gemini_governor = SharedGeminiGovernor()
