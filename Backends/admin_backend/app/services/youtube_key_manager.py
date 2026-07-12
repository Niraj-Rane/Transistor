"""YouTube Data API key rotation manager.

WHY THIS EXISTS
Each YouTube Data API key has an independent 10,000-unit/day quota. search.list
costs 100 units, so one key allows ~100 searches/day. With several keys (your
account + your friend's + any future ones), the effective daily budget multiplies
— but only if the client rotates OFF an exhausted key onto a fresh one instead of
hammering the dead one. That rotation is this module's job.

WHAT IT DOES
  - Holds the ordered key pool discovered from .env (config.YOUTUBE_DATA_API_KEYS).
    You add keys to .env; this reads however many are there. No code change to add
    a 3rd, 4th, … key.
  - Hands out the current usable key (get_key()).
  - When a key returns DAILY-QUOTA exhaustion, mark_exhausted() parks it until the
    next midnight Pacific reset and advances to the next key.
  - Per-second BURST 429s are NOT a key's fault — those are handled by backoff in
    the api client and must NOT exhaust a key.

CONCURRENCY
The orchestrator fans out search.list across channels with asyncio.gather, so many
coroutines read/advance the pointer at once. All mutation goes through an
asyncio.Lock so two coroutines can't skip a key or double-advance.

QUOTA RESET
YouTube quotas reset at midnight America/Los_Angeles. An exhausted key is
automatically considered usable again once that reset time has passed, so a
long-running server doesn't need a restart to pick a key back up the next day.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from app.core.config import YOUTUBE_DATA_API_KEYS

logger = logging.getLogger(__name__)

# YouTube Data API quotas reset at midnight Pacific. Pacific is UTC-8 (PST) or
# UTC-7 (PDT). We don't depend on zoneinfo/tz database being present; we use a
# fixed -8 offset, which is safe because it only makes the reset estimate at most
# one hour LATE during PDT — i.e. we never treat a key as reset too early, we just
# might wait up to an hour longer than strictly necessary. That's the correct
# direction to err (never burn calls against a still-exhausted quota).
_PACIFIC = timezone(timedelta(hours=-8))


def _next_pacific_midnight(now_utc: datetime) -> datetime:
    """Return the next midnight in Pacific time, expressed as a UTC datetime."""
    now_pacific = now_utc.astimezone(_PACIFIC)
    tomorrow = (now_pacific + timedelta(days=1)).date()
    next_midnight_pacific = datetime(
        tomorrow.year, tomorrow.month, tomorrow.day, 0, 0, 0, tzinfo=_PACIFIC
    )
    return next_midnight_pacific.astimezone(timezone.utc)


class _KeyState:
    """Tracks one key's index and, if exhausted, when it becomes usable again."""

    __slots__ = ("index", "exhausted_until")

    def __init__(self, index: int) -> None:
        self.index = index
        # UTC datetime after which the key is usable again; None = currently usable.
        self.exhausted_until: datetime | None = None

    def is_usable(self, now_utc: datetime) -> bool:
        if self.exhausted_until is None:
            return True
        if now_utc >= self.exhausted_until:
            # Reset window passed — the key's quota has refreshed.
            self.exhausted_until = None
            return True
        return False


class YouTubeKeyManager:
    """Rotates across the discovered YouTube Data API keys, skipping exhausted ones."""

    def __init__(self, keys: list[str]) -> None:
        # Defensive copy; order is significant (we prefer earlier keys first).
        self._keys: list[str] = list(keys)
        self._states: list[_KeyState] = [_KeyState(i) for i in range(len(self._keys))]
        self._cursor: int = 0
        self._lock = asyncio.Lock()

    @property
    def total_keys(self) -> int:
        return len(self._keys)

    def _masked(self, key: str) -> str:
        """A non-secret identifier for logs: last 4 chars only."""
        return f"...{key[-4:]}" if len(key) >= 4 else "...(short)"

    async def get_key(self) -> str:
        """Return the current usable API key.

        Scans from the cursor forward, wrapping once, for the first key not
        currently parked as exhausted. If EVERY key is exhausted, raises a
        ValueError whose message tells the operator when the earliest key resets.
        """
        async with self._lock:
            if not self._keys:
                raise ValueError(
                    "No YouTube Data API keys are configured. Set YOUTUBE_DATA_API_KEY "
                    "(and optionally YOUTUBE_DATA_API_KEY_2, _3, …) in your .env."
                )

            now = datetime.now(timezone.utc)
            n = len(self._keys)
            for offset in range(n):
                idx = (self._cursor + offset) % n
                if self._states[idx].is_usable(now):
                    self._cursor = idx  # remember where we are
                    return self._keys[idx]

            # All keys exhausted — compute the soonest reset for a helpful message.
            soonest = min(
                (s.exhausted_until for s in self._states if s.exhausted_until is not None),
                default=None,
            )
            when = soonest.isoformat() if soonest else "the next midnight Pacific"
            raise ValueError(
                f"All {n} YouTube Data API key(s) have hit their daily quota. "
                f"They reset at midnight Pacific; the earliest becomes usable around "
                f"{when}. Add another key to .env (YOUTUBE_DATA_API_KEY_{n + 1}) to "
                f"extend today's budget, or wait for the reset."
            )

    async def mark_exhausted(self, key: str) -> str | None:
        """Park the given key as daily-quota-exhausted and advance to the next key.

        Call this ONLY on confirmed daily-quota exhaustion (reason=quotaExceeded or
        a 429 that survived all burst retries), never on a transient burst 429.

        Returns the next usable key if one exists, else None (all exhausted).
        Safe to call repeatedly for the same key.
        """
        async with self._lock:
            now = datetime.now(timezone.utc)
            reset_at = _next_pacific_midnight(now)

            # Locate this key's slot. It may already be parked (a concurrent
            # channel using the same key marked it a moment ago); track that so we
            # don't double-advance the cursor and skip a still-usable key.
            key_index: int | None = None
            newly_marked = False
            for state in self._states:
                if self._keys[state.index] == key:
                    key_index = state.index
                    if state.exhausted_until is None:
                        state.exhausted_until = reset_at
                        newly_marked = True
                    break

            if newly_marked:
                logger.warning(
                    "YouTube key %s exhausted (daily quota). Parked until %s. "
                    "Rotating to next key.",
                    self._masked(key), reset_at.isoformat(),
                )

            # Advance the cursor to the next usable key. Anchor the scan on the
            # exhausted key's own index (not self._cursor), so that a repeat call
            # for an already-parked key still resolves to the correct next key
            # rather than skipping one. If we couldn't find the key at all (unknown
            # value), fall back to scanning from the current cursor.
            anchor = key_index if key_index is not None else self._cursor
            n = len(self._keys)
            for offset in range(1, n + 1):
                idx = (anchor + offset) % n
                if self._states[idx].is_usable(now):
                    self._cursor = idx
                    logger.info(
                        "YouTube rotation: now using key %s (%d of %d).",
                        self._masked(self._keys[idx]), idx + 1, n,
                    )
                    return self._keys[idx]

            logger.error(
                "YouTube rotation: ALL %d key(s) are now exhausted. Searches will fail "
                "until the midnight-Pacific reset (or until another key is added to .env).",
                n,
            )
            return None

    def status_snapshot(self) -> list[dict]:
        """Non-secret view of the pool for diagnostics/health endpoints.

        Returns a list of {slot, key_suffix, usable, exhausted_until} — never the
        key values themselves.
        """
        now = datetime.now(timezone.utc)
        out: list[dict] = []
        for state in self._states:
            exhausted_until = state.exhausted_until
            usable = exhausted_until is None or now >= exhausted_until
            out.append({
                "slot": state.index + 1,
                "key_suffix": self._masked(self._keys[state.index]),
                "usable": usable,
                "exhausted_until": exhausted_until.isoformat() if exhausted_until else None,
            })
        return out


# Module-level singleton, built from the discovered pool. Import this everywhere
# the YouTube Data API is called.
youtube_key_manager = YouTubeKeyManager(YOUTUBE_DATA_API_KEYS)
