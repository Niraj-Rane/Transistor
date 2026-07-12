"""
phone_lifecycle status tracker — fire-and-forget helper (migration 084).

Every pipeline stage (scrape, youtube, run_a/b, normalize, enrich, commit, run_c,
embedding, images) reports its progress onto pipeline.phone_lifecycle via ONE
call to track_by_url_id(...). This module wraps that write so it:

  * NEVER raises into the calling stage (a status write must not fail extraction),
  * NEVER blocks the event loop (sync Supabase call run in a thread),
  * NEVER needs the caller to hold a phone_id (resolves it from the canonical
    url_registry_id every stage already has).

Usage inside an async orchestrator:

    from app.services.status_tracker import track_by_url_id
    await track_by_url_id(url_registry_id, "run_a_status", "running")

Fire-and-forget (don't even await) when you don't want to add a checkpoint:

    import asyncio
    asyncio.create_task(track_by_url_id(url_registry_id, "run_a_status", "done"))

The DERIVED tracks (scrape_status, review_status) must NOT be written here -- they
are maintained by DB triggers. set_track_status rejects them with ValueError, and
this helper swallows that, so an accidental call is a silent no-op (logged at debug).
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from app.repositories import phone_lifecycle_repository as pl_repo

logger = logging.getLogger(__name__)


async def track_by_url_id(
    url_registry_id: int,
    track: str,
    value: str,
    extra: dict[str, Any] | None = None,
) -> None:
    """
    Set an AUTHORITATIVE track status on the phone owning url_registry_id.
    Swallows every error (unresolved phone, bad value, DB blip) — observation
    must never break the observed stage.
    """
    try:
        ok = await asyncio.to_thread(
            pl_repo.set_track_status_by_url_id, url_registry_id, track, value, extra
        )
        if not ok:
            logger.debug(
                "status_tracker: no phone_id for url_registry_id=%s (track=%s=%s) — skipped",
                url_registry_id, track, value,
            )
    except Exception as exc:  # noqa: BLE001 — deliberate: never propagate
        logger.debug(
            "status_tracker: track_by_url_id failed silently url_registry_id=%s "
            "track=%s value=%s: %s",
            url_registry_id, track, value, exc,
        )


async def track_by_phone_id(
    phone_id: int,
    track: str,
    value: str,
    extra: dict[str, Any] | None = None,
) -> None:
    """Same as track_by_url_id but when the caller already holds a phone_id."""
    try:
        await asyncio.to_thread(pl_repo.set_track_status, phone_id, track, value, extra)
    except Exception as exc:  # noqa: BLE001
        logger.debug(
            "status_tracker: track_by_phone_id failed silently phone_id=%s "
            "track=%s value=%s: %s",
            phone_id, track, value, exc,
        )


async def track_by_model_id(
    model_id: int,
    track: str,
    value: str,
    extra: dict[str, Any] | None = None,
) -> None:
    """
    Set an AUTHORITATIVE track status on the phone owning a committed model_id.
    Used by the embedding pipeline, which works in model_id and may not hold a
    url_registry_id. Swallows every error -- observation must never break the
    observed stage.
    """
    try:
        ok = await asyncio.to_thread(
            pl_repo.set_track_status_by_model_id, model_id, track, value, extra
        )
        if not ok:
            logger.debug(
                "status_tracker: no phone_id for model_id=%s (track=%s=%s) — skipped",
                model_id, track, value,
            )
    except Exception as exc:  # noqa: BLE001
        logger.debug(
            "status_tracker: track_by_model_id failed silently model_id=%s "
            "track=%s value=%s: %s",
            model_id, track, value, exc,
        )
