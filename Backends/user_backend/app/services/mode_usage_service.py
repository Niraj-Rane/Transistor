"""
Mode Usage Service — gate + record usage for Standard/Thinking modes.

Fast mode is always allowed (unlimited, no login) and is not logged here.
Standard/Thinking are gated according to the product rules:

  Standard:
    - anonymous:  STANDARD_ANON_LIFETIME_CAP uses EVER (until they sign in)
    - logged in:  STANDARD_LOGGED_DAILY_CAP uses per rolling 24h

  Thinking:
    - anonymous:  never allowed (must sign in)
    - logged in:  BOTH STANDARD... no — THINKING_WEEKLY_CAP per rolling 7 days
                  AND THINKING_MONTHLY_CAP per rolling 30 days; either cap
                  blocks.

On any block, the caller downgrades the conversation to 'fast' for that query
(never a hard dead-end) and shows the returned message.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass

from app.core.config import (
    STANDARD_ANON_LIFETIME_CAP,
    STANDARD_LOGGED_DAILY_CAP,
    THINKING_MONTHLY_CAP,
    THINKING_WEEKLY_CAP,
)
from app.repositories import mode_usage_repository

logger = logging.getLogger(__name__)


@dataclass
class ModeGateResult:
    requested_mode: str
    effective_mode: str          # what the conversation should actually use
    downgraded: bool
    blocked_reason: str | None   # None | 'signin_required' | 'daily_cap' | 'weekly_cap' | 'monthly_cap'
    message: str | None         # user-facing explanation, only set when downgraded


async def check_mode_gate(
    requested_mode: str,
    user: dict | None,
    owner_user_id: str | None,
) -> ModeGateResult:
    """
    Decide whether `requested_mode` is allowed for this caller right now.

    user: the resolved authenticated app_users row, or None if anonymous.
    owner_user_id: the app_users.user_id that will own the new conversation
                   (== user['user_id'] if logged in, else the resolved anon
                   identity). Used as the usage-log key either way, so an
                   anonymous identity's lifetime cap survives across sessions
                   on the same device/browser.
    """
    if requested_mode == "fast":
        return ModeGateResult("fast", "fast", False, None, None)

    if requested_mode == "standard":
        if user is None:
            used = await asyncio.to_thread(
                mode_usage_repository.count_lifetime, owner_user_id, "standard"
            )
            if used >= STANDARD_ANON_LIFETIME_CAP:
                return ModeGateResult(
                    "standard", "fast", True, "signin_required",
                    "You've used your free Standard searches. Sign in for unlimited "
                    "Standard mode — continuing in Fast mode for now.",
                )
            return ModeGateResult("standard", "standard", False, None, None)
        else:
            used = await asyncio.to_thread(
                mode_usage_repository.count_rolling_days, owner_user_id, "standard", 1.0
            )
            if used >= STANDARD_LOGGED_DAILY_CAP:
                return ModeGateResult(
                    "standard", "fast", True, "daily_cap",
                    "You've used today's Standard searches — come back tomorrow for "
                    "more. Continuing in Fast mode for now.",
                )
            return ModeGateResult("standard", "standard", False, None, None)

    if requested_mode == "thinking":
        if user is None:
            return ModeGateResult(
                "thinking", "fast", True, "signin_required",
                "Sign in to use Thinking mode — continuing in Fast mode for now.",
            )
        weekly, monthly = await asyncio.gather(
            asyncio.to_thread(mode_usage_repository.count_rolling_days, owner_user_id, "thinking", 7.0),
            asyncio.to_thread(mode_usage_repository.count_rolling_days, owner_user_id, "thinking", 30.0),
        )
        if weekly >= THINKING_WEEKLY_CAP:
            return ModeGateResult(
                "thinking", "fast", True, "weekly_cap",
                "You've used your Thinking searches for this week — come back next "
                "week for another deep search. Continuing in Fast mode for now.",
            )
        if monthly >= THINKING_MONTHLY_CAP:
            return ModeGateResult(
                "thinking", "fast", True, "monthly_cap",
                "You've used your Thinking searches for this month — come back next "
                "month for more. Continuing in Fast mode for now.",
            )
        return ModeGateResult("thinking", "thinking", False, None, None)

    # Unknown mode string — fail safe to fast rather than error.
    logger.warning("check_mode_gate: unknown requested_mode=%r, defaulting to fast", requested_mode)
    return ModeGateResult(requested_mode, "fast", True, None, None)


async def record_usage_if_applicable(owner_user_id: str | None, effective_mode: str) -> None:
    """Log this conversation start toward future cap checks. Fast is never
    logged (unlimited); a missing owner_user_id is defensive (shouldn't happen)
    and is simply skipped rather than erroring the request."""
    if effective_mode == "fast" or not owner_user_id:
        return
    try:
        await asyncio.to_thread(mode_usage_repository.log_usage, owner_user_id, effective_mode)
    except Exception as exc:
        logger.warning("record_usage_if_applicable: failed to log usage (%s)", exc)
