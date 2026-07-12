"""
bake_service.py — Bake the user-facing spec blob into catalog.phone_spec_blobs.

WHY
---
The user product page must read a single pre-assembled JSON in O(1), never run
the ~20-25s live assembly. This service produces that blob by calling the SAME
assembler the admin page uses (app.services.spec_assembler.assemble_spec_json),
guaranteeing the user page and admin page never drift.

WHAT GETS STORED (catalog.phone_spec_blobs, one row per phone)
--------------------------------------------------------------
    model_id, brand_name, model_name,
    blob  — full display-ready spec (flat display strings; Option A)
    card  — listing/filter-index subset; the 5 filterable fields carry
            {display, raw} so the browse page filters on raw client-side
    assembled_at, source_commit_run_id

PURE mobile_specs DISPLAY DATA ONLY. No Run C inferred data, no Run B experience
data — those never reach the user side.

WHEN IT RUNS
------------
  1. Commit hook: run_db_commit bakes synchronously right after the last
     mobile_specs write (Step 22) and before Run C is scheduled. By the time the
     commit response returns, the user blob already exists.
  2. Invalidation: rebake_phone(model_id) is the single entry point any code can
     call after mutating a committed phone's normalized rows.
  3. Backstop: rebake_all() can be run on a schedule to repair drift.

FAILURE POLICY
--------------
Baking must NEVER fail a commit — the phone is already committed when we bake.
bake_phone_safe() swallows and logs any error. The nightly backstop (or a manual
rebake) will repair a missed blob.
"""

from __future__ import annotations

import logging
from typing import Any

from app.core.supabase_client import get_client
from app.services.spec_assembler import assemble_blob_and_card

logger = logging.getLogger(__name__)

_CATALOG_SCHEMA = "catalog"
_CATALOG_TABLE = "phone_spec_blobs"


async def rebake_phone(
    model_id: int,
    *,
    source_commit_run_id: int | None = None,
    client: Any | None = None,
) -> bool:
    """
    Assemble and upsert one phone's catalog blob. Raises on failure.

    Use bake_phone_safe() from inside a commit (never crash the commit). Use this
    directly from a script/endpoint where you want the error to surface.

    Returns True if a row was written, False if the phone does not exist.
    """
    client = client or get_client()

    result = await assemble_blob_and_card(client, model_id)
    if result is None:
        logger.warning("rebake_phone: model_id=%d not found — nothing baked", model_id)
        return False
    blob, card = result

    row = {
        "model_id":             model_id,
        "brand_name":           blob.get("brand") or "Unknown",
        "model_name":           blob.get("model_name") or "",
        "blob":                 blob,
        "card":                 card,
        "source_commit_run_id": source_commit_run_id,
        # assembled_at uses the column default (now()) on insert; on update we
        # set it explicitly so the timestamp reflects the latest bake.
    }

    # Upsert on the primary key (model_id). on_conflict ensures a re-bake updates
    # in place rather than erroring. We set assembled_at on the update path via a
    # second call only if needed — supabase upsert sets all provided columns, and
    # we want assembled_at refreshed, so include it explicitly here.
    import datetime as _dt
    row["assembled_at"] = _dt.datetime.now(_dt.timezone.utc).isoformat()

    def _upsert():
        return (
            client.schema(_CATALOG_SCHEMA).table(_CATALOG_TABLE)
            .upsert(row, on_conflict="model_id")
            .execute()
        )

    import asyncio
    await asyncio.to_thread(_upsert)
    logger.info(
        "rebake_phone: baked catalog blob for model_id=%d (%s %s)",
        model_id, row["brand_name"], row["model_name"],
    )
    return True


async def bake_phone_safe(
    model_id: int,
    *,
    source_commit_run_id: int | None = None,
    client: Any | None = None,
) -> bool:
    """
    Commit-safe wrapper around rebake_phone. Never raises — logs and returns False
    on any error. The phone is already committed by the time this runs; a failed
    bake is repaired by the next rebake or the nightly backstop.
    """
    try:
        return await rebake_phone(
            model_id,
            source_commit_run_id=source_commit_run_id,
            client=client,
        )
    except Exception as exc:  # noqa: BLE001 — deliberately broad; must not crash commit
        logger.error(
            "bake_phone_safe: failed to bake catalog blob for model_id=%d: %s",
            model_id, exc, exc_info=True,
        )
        return False


async def delete_phone_blob(model_id: int, *, client: Any | None = None) -> None:
    """Remove a phone's catalog blob (e.g. when a phone is deleted/unpublished)."""
    client = client or get_client()
    import asyncio

    def _delete():
        return (
            client.schema(_CATALOG_SCHEMA).table(_CATALOG_TABLE)
            .delete().eq("model_id", model_id).execute()
        )

    await asyncio.to_thread(_delete)
    logger.info("delete_phone_blob: removed catalog blob for model_id=%d", model_id)


async def rebake_all(*, client: Any | None = None) -> dict:
    """
    Nightly backstop: rebake every committed phone. Returns a small summary.

    Iterates all phones in mobile_specs.phones and re-bakes each. Errors on
    individual phones are logged and counted, never fatal.
    """
    client = client or get_client()
    import asyncio

    def _all_model_ids() -> list[int]:
        res = (
            client.schema("mobile_specs").table("phones")
            .select("model_id").execute()
        )
        return [r["model_id"] for r in (res.data or [])]

    model_ids = await asyncio.to_thread(_all_model_ids)
    baked, failed = 0, 0
    for mid in model_ids:
        ok = await bake_phone_safe(mid, client=client)
        if ok:
            baked += 1
        else:
            failed += 1

    summary = {"total": len(model_ids), "baked": baked, "failed": failed}
    logger.info("rebake_all: %s", summary)
    return summary
