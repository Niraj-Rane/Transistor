"""
app/services/rate_governor.py
=============================
A3 — in-process async rate governors.

ONE GeminiGovernor (RPM + TPM token buckets) and ONE YouTubeGovernor (daily unit
budget), shared process-wide. Every Gemini call funnels through _retry_with_backoff
in gemini_client.py — the single choke point — so placing the governor's acquire()
there makes it see 100% of Gemini traffic. Because there is exactly one worker
process (A2), one in-process governor sees the whole budget, and no Redis is needed
until we run more than one process (A5).

WHAT THIS REPLACES
------------------
The scattered ad-hoc limiters that each guessed at a safe concurrency:
  - _RUN_B_SEMAPHORE            (extraction_run_b.py, Semaphore(3))
  - _RUN_B_STORAGE_SEMAPHORE    (kept — that's a Supabase pool guard, not a rate limit)
  - _TRANSCRIPT_CONCURRENCY     (youtube.py transcript fan-out)
Those cap *concurrency*. The governor caps the *real API rate* (requests/min and
tokens/min for Gemini; units/day for YouTube), which is what the providers
actually enforce. The A2 queue caps how MUCH runs; the governor paces how FAST it
hits the APIs.

DESIGN
------
Token bucket with continuous (rolling-window) refill for Gemini:
  - capacity   = burst ceiling
  - refill_rate = capacity / 60  (per-minute limit spread over seconds)
  - acquire(n) waits until n tokens are available, then removes them.

Gemini needs TWO buckets — a call must pass BOTH:
  - RPM bucket: cost is always 1 per call.
  - TPM bucket: cost is the token count. But tokens are only known AFTER the call
    (usage_metadata). So the flow is:
        1. reserve an ESTIMATE before the call (acquire est tokens),
        2. after the call, reconcile: if actual > est, drain the extra; if actual
           < est, refund the difference.
    This keeps the TPM bucket honest without blocking on a number we can't know
    in advance.

YouTube is a DAILY bucket, not rolling: a fixed unit budget that resets at
midnight America/Los_Angeles (YouTube Data API quota reset). No continuous refill.

All limits come from config with conservative Tier-1 defaults, set to ~80% of the
real AI Studio ceiling for headroom. Change a value → change the pace, no redeploy
of logic. (When the per-key tier registry lands, these become per-key buckets.)
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import datetime, timedelta, timezone

logger = logging.getLogger("pipeline.rate_governor")


# =====================================================================
# Config — limits (env-overridable), set to ~80% of Tier-1 ceilings.
# =====================================================================
# Tier-1 Flash-class defaults (approx, Jul 2026): ~1000 RPM, ~1-4M TPM. We keep
# conservative values at ~80% headroom. Admins on higher tiers can raise these
# via env without touching code. When the per-key tier registry lands (A3.5),
# these module defaults become the fallback for keys with no explicit tier.

def _env_int(name: str, default: int) -> int:
    try:
        v = os.environ.get(name)
        return int(v) if v is not None and v.strip() else default
    except (TypeError, ValueError):
        return default


# Gemini — requests per minute (burst ceiling = the per-minute number).
GEMINI_RPM_LIMIT: int = _env_int("GEMINI_RPM_LIMIT", 120)
# Gemini — tokens per minute (prompt + output combined).
GEMINI_TPM_LIMIT: int = _env_int("GEMINI_TPM_LIMIT", 600_000)
# Per-call TPM reservation made BEFORE the real token count is known. Reconciled
# after the call. Should approximate a typical large call so the reservation is
# neither wildly over (starving throughput) nor under (bursting past the limit).
GEMINI_TPM_ESTIMATE_PER_CALL: int = _env_int("GEMINI_TPM_ESTIMATE_PER_CALL", 20_000)

# YouTube — daily unit budget. search.list bills to its own ~100-call/day bucket
# (≈10_000 units at 100/call); other reads draw from the 10_000/day pool. We model
# the shared pool here as a single daily unit budget; the ~80% headroom leaves room
# for the search bucket's separate accounting. Raise if you run multiple keys.
YOUTUBE_DAILY_UNITS_LIMIT: int = _env_int("YOUTUBE_DAILY_UNITS_LIMIT", 8_000)


# =====================================================================
# Rolling token bucket (Gemini RPM / TPM)
# =====================================================================

class TokenBucket:
    """
    Async token bucket with continuous refill.

    capacity tokens max; refills at capacity/refill_seconds tokens per second.
    acquire(n) waits (yielding the loop) until n tokens are available, then
    removes them. refund(n) returns tokens (capped at capacity) — used for TPM
    reconciliation when the actual token count is below the pre-call estimate.
    """

    def __init__(self, capacity: int, refill_seconds: float = 60.0, name: str = "bucket"):
        self._capacity = float(max(1, capacity))
        self._tokens = float(capacity)
        self._refill_per_sec = self._capacity / refill_seconds
        self._name = name
        self._last = time.monotonic()
        self._lock = asyncio.Lock()

    def _replenish(self) -> None:
        now = time.monotonic()
        elapsed = now - self._last
        if elapsed > 0:
            self._tokens = min(self._capacity, self._tokens + elapsed * self._refill_per_sec)
            self._last = now

    async def acquire(self, n: int) -> float:
        """
        Acquire n tokens, waiting as needed. Returns the total seconds waited
        (0.0 if satisfied immediately) — useful for observability.

        n is clamped to capacity: a single call larger than the whole bucket
        would otherwise wait forever. When clamped, it waits for a full bucket
        rather than deadlocking, and logs the clamp so limits can be tuned.
        """
        want = float(n)
        if want > self._capacity:
            logger.warning(
                "TokenBucket[%s]: single acquire n=%d exceeds capacity=%d — "
                "clamping to capacity (raise the limit if this recurs).",
                self._name, n, int(self._capacity),
            )
            want = self._capacity

        waited_total = 0.0
        while True:
            async with self._lock:
                self._replenish()
                if self._tokens >= want:
                    self._tokens -= want
                    return waited_total
                deficit = want - self._tokens
                wait_s = deficit / self._refill_per_sec
            # Sleep OUTSIDE the lock so other coroutines can make progress /
            # refund while we wait. Cap each sleep so refunds are seen promptly.
            sleep_s = min(wait_s, 0.5)
            await asyncio.sleep(sleep_s)
            waited_total += sleep_s

    async def refund(self, n: int) -> None:
        """Return up to n tokens to the bucket (capped at capacity)."""
        if n <= 0:
            return
        async with self._lock:
            self._replenish()
            self._tokens = min(self._capacity, self._tokens + float(n))

    async def snapshot(self) -> dict:
        """Current level, for diagnostics."""
        async with self._lock:
            self._replenish()
            return {
                "name": self._name,
                "available": round(self._tokens, 1),
                "capacity": int(self._capacity),
            }


# =====================================================================
# Gemini governor — RPM + TPM
# =====================================================================

class GeminiGovernor:
    """
    Paces all Gemini calls against RPM and TPM simultaneously.

    Usage (inside _retry_with_backoff, per ATTEMPT):
        reserved = await governor.acquire_call()      # waits on RPM + TPM(estimate)
        ... make the call ...
        await governor.reconcile(reserved, actual_tokens)   # true up TPM

    acquire_call() blocks until BOTH a request slot and the estimated token
    budget are available. reconcile() adjusts the TPM bucket to the real usage.
    """

    def __init__(
        self,
        rpm_limit: int = GEMINI_RPM_LIMIT,
        tpm_limit: int = GEMINI_TPM_LIMIT,
        tpm_estimate: int = GEMINI_TPM_ESTIMATE_PER_CALL,
    ):
        self._rpm = TokenBucket(rpm_limit, 60.0, name="gemini-rpm")
        self._tpm = TokenBucket(tpm_limit, 60.0, name="gemini-tpm")
        self._tpm_estimate = max(1, tpm_estimate)

    async def acquire_call(self) -> int:
        """
        Wait for one request slot (RPM) and the per-call token estimate (TPM).
        Returns the number of TPM tokens reserved, to pass to reconcile().
        """
        await self._rpm.acquire(1)
        await self._tpm.acquire(self._tpm_estimate)
        return self._tpm_estimate

    async def reconcile(self, reserved: int, actual_tokens: int | None) -> None:
        """
        True up the TPM bucket after a call.

        reserved: what acquire_call() reserved (the estimate).
        actual_tokens: real prompt+output tokens from usage_metadata, or None if
                       unavailable (then we keep the estimate — no adjustment).
          - actual > reserved  → drain the extra (acquire the difference; may wait,
                                 which correctly slows the NEXT call after a big one).
          - actual < reserved  → refund the difference.
        """
        if actual_tokens is None:
            return
        actual = max(0, int(actual_tokens))
        if actual > reserved:
            # We under-reserved — remove the extra. This can wait, which is the
            # correct back-pressure: a call that turned out huge pays for it now.
            await self._tpm.acquire(actual - reserved)
        elif actual < reserved:
            await self._tpm.refund(reserved - actual)

    async def snapshot(self) -> dict:
        return {
            "rpm": await self._rpm.snapshot(),
            "tpm": await self._tpm.snapshot(),
        }


# =====================================================================
# YouTube governor — daily unit budget (resets midnight Pacific)
# =====================================================================

_PACIFIC = timezone(timedelta(hours=-8))  # PST; YouTube quota resets midnight PT.
# Note: this is a fixed-offset approximation (ignores PDT). The reset is a coarse
# daily boundary for budgeting, not a billing-exact clock — an hour of DST drift
# does not matter for staying under an 8000-unit self-imposed cap.


class YouTubeGovernor:
    """
    Tracks YouTube Data API unit spend against a daily budget that resets at
    (approx) midnight Pacific. Unlike Gemini this is NOT a rolling refill — it is
    a hard daily allowance. spend(units) records consumption; try_spend() checks
    first and returns False if the call would exceed the budget, so callers can
    skip rather than get a 403 quotaExceeded.
    """

    def __init__(self, daily_limit: int = YOUTUBE_DAILY_UNITS_LIMIT):
        self._limit = max(1, daily_limit)
        self._used = 0
        self._day = self._current_day()
        self._lock = asyncio.Lock()

    @staticmethod
    def _current_day() -> str:
        return datetime.now(_PACIFIC).strftime("%Y-%m-%d")

    def _roll_if_new_day(self) -> None:
        today = self._current_day()
        if today != self._day:
            logger.info(
                "YouTubeGovernor: daily reset %s → %s (used %d/%d last day).",
                self._day, today, self._used, self._limit,
            )
            self._day = today
            self._used = 0

    async def try_spend(self, units: int) -> bool:
        """
        Reserve `units` if the daily budget allows. Returns True and records the
        spend, or False if it would exceed the budget (caller should skip/defer).
        """
        async with self._lock:
            self._roll_if_new_day()
            if self._used + units > self._limit:
                logger.warning(
                    "YouTubeGovernor: budget guard — %d units would exceed daily "
                    "limit (used %d/%d). Refusing.",
                    units, self._used, self._limit,
                )
                return False
            self._used += units
            return True

    async def spend(self, units: int) -> None:
        """
        Record `units` unconditionally (use when the call already happened and you
        are just accounting for it). Still rolls the day over first.
        """
        async with self._lock:
            self._roll_if_new_day()
            self._used += units

    async def refund_units(self, units: int) -> None:
        """
        Return previously-reserved units to the daily budget. Used when a caller
        reserved a worst-case estimate via try_spend() up front and part of that
        work did not actually bill (e.g. some channel search.list calls failed).
        Never drives used below 0, and does not cross a day boundary (a refund for
        spend recorded before midnight is simply dropped after the reset, which is
        safe — the new day starts at 0 regardless).
        """
        if units <= 0:
            return
        async with self._lock:
            self._roll_if_new_day()
            self._used = max(0, self._used - units)

    async def snapshot(self) -> dict:
        async with self._lock:
            self._roll_if_new_day()
            return {
                "day": self._day,
                "used": self._used,
                "limit": self._limit,
                "remaining": max(0, self._limit - self._used),
            }


# =====================================================================
# Module-level singletons — the ONE governor of each kind for this process.
# =====================================================================

gemini_governor = GeminiGovernor()
youtube_governor = YouTubeGovernor()
