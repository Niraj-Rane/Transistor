"""
Copilot pending-canonical session memory.

A per-phone, in-memory layer of canonicals the classifier has PROPOSED during a
review session but that are not yet committed to the DB. It exists so the
classifier does not propose the same new canonical twice before the phone is
committed (e.g. you classify "Astrophotography" → NEW canonical, then later
classify another low-light feature that should map to it — without this memory
the DB still lacks the row, so the model would duplicate it).

Design (per the agreed spec):
  - PERSISTENT layer = the live DB (always fetched fresh, never cached here).
  - SESSION layer    = this module: keyed by final_id, so it survives starting a
                       NEW chat for the SAME phone (it is per-phone, not per
                       conversation). Resets if the backend process restarts.
  - Two domains: 'camera' and 'ai', tracked separately.
  - On commit: the phone's entry is ARCHIVED to
    pipeline.copilot_pending_canonical_archive (accountability/maintenance) and
    then cleared from memory.

Thread-safety: a simple module-level lock guards the dict. Volumes are tiny
(a handful of pending canonicals per phone), so this is more than sufficient.
"""

from __future__ import annotations

import asyncio
import logging
import threading
from datetime import datetime, timezone
from typing import Any

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)

# { final_id: { domain: { canonical_lower: {"canonical":..., "payload":..., "proposed_at":...} } } }
_store: dict[int, dict[str, dict[str, dict[str, Any]]]] = {}
_lock = threading.Lock()

_VALID_DOMAINS = ("camera", "ai")


def add_pending(final_id: int | None, domain: str, canonical: str, payload: dict[str, Any]) -> None:
    """Remember a proposed-new canonical for this phone + domain. Idempotent:
    re-proposing the same canonical (case-insensitive) just refreshes payload."""
    if final_id is None or domain not in _VALID_DOMAINS or not canonical:
        return
    key = canonical.strip().lower()
    if not key:
        return
    with _lock:
        phone = _store.setdefault(final_id, {})
        dom = phone.setdefault(domain, {})
        if key not in dom:
            dom[key] = {
                "canonical": canonical.strip(),
                "payload": payload,
                "proposed_at": datetime.now(timezone.utc).isoformat(),
            }
        else:
            dom[key]["payload"] = payload


def get_pending(final_id: int | None, domain: str) -> list[dict[str, Any]]:
    """Return this phone+domain's pending canonicals as a list of payloads,
    shaped like DB canonical rows so the classifier can merge them in."""
    if final_id is None or domain not in _VALID_DOMAINS:
        return []
    with _lock:
        dom = _store.get(final_id, {}).get(domain, {})
        return [dict(v["payload"]) for v in dom.values()]


def get_pending_names(final_id: int | None, domain: str) -> set[str]:
    """Lowercased canonical names currently pending for this phone+domain."""
    if final_id is None or domain not in _VALID_DOMAINS:
        return set()
    with _lock:
        return set(_store.get(final_id, {}).get(domain, {}).keys())


def clear_phone(final_id: int | None) -> None:
    """Drop a phone's entire session memory (both domains) from memory only."""
    if final_id is None:
        return
    with _lock:
        _store.pop(final_id, None)


async def archive_and_clear(final_id: int | None, archived_by: str | None = None) -> int:
    """
    Archive a phone's pending canonicals (both domains) to
    pipeline.copilot_pending_canonical_archive, then clear them from memory.
    Called at commit time. Returns the number of rows archived.

    Archiving failures do NOT block the clear — accountability is best-effort and
    must never wedge a commit. (We log loudly if it fails.)
    """
    if final_id is None:
        return 0

    # Snapshot under lock, then do the slow DB write outside it.
    with _lock:
        phone = _store.get(final_id)
        snapshot: list[dict[str, Any]] = []
        if phone:
            for domain, entries in phone.items():
                for entry in entries.values():
                    snapshot.append({
                        "final_id": final_id,
                        "domain": domain,
                        "canonical": entry["canonical"],
                        "payload": entry["payload"],
                        "proposed_at": entry.get("proposed_at"),
                        "archived_by": archived_by,
                    })

    if not snapshot:
        with _lock:
            _store.pop(final_id, None)
        return 0

    try:
        await asyncio.to_thread(
            lambda: get_client()
            .schema("pipeline")
            .table("copilot_pending_canonical_archive")
            .insert(snapshot)
            .execute()
        )
        logger.info("copilot: archived %d pending canonical(s) for final_id=%s", len(snapshot), final_id)
    except Exception as exc:
        logger.error(
            "copilot: FAILED to archive pending canonicals for final_id=%s (clearing anyway): %s",
            final_id, exc,
        )

    with _lock:
        _store.pop(final_id, None)
    return len(snapshot)
