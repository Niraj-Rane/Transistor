"""
catalog_repository.py — Read access to catalog.phone_spec_blobs (user side).

The user backend NEVER assembles specs live. It reads pre-baked blobs from
catalog.phone_spec_blobs (populated at commit time by the admin backend). The
user_backend_rw role has SELECT-only on this schema.

Three read shapes:
    list_filter_index()      → every phone's `card` (browse + client-side filter)
    get_blob(model_id)       → one phone's full `blob` (detail page)
    get_blobs(model_ids)     → many phones' full `blob` (comparison page)

All calls run the synchronous supabase-py client in a thread.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)

_SCHEMA = "catalog"
_TABLE = "phone_spec_blobs"


async def list_filter_index() -> list[dict]:
    """
    Return the lightweight `card` for every committed phone, newest first.

    This is the browse/filter index: the frontend loads it once and filters
    (brand, price, RAM, storage, battery) entirely client-side on the `raw`
    values inside each card. One network call for the whole catalog.
    """
    def _run():
        return (
            get_client().schema(_SCHEMA).table(_TABLE)
            .select("card")
            .order("assembled_at", desc=True)
            .execute()
        )

    res = await asyncio.to_thread(_run)
    return [r["card"] for r in (res.data or []) if r.get("card")]


async def filter_index_version() -> str:
    """Cheap cache validator for the filter index.

    The catalog only changes when a phone is (re)committed, which always bumps a
    row's `assembled_at`. So (row count, max assembled_at) uniquely identifies the
    current catalog state without reading every card. Used to build the ETag for
    GET /products/filter-index so unchanged catalogs return 304.
    """
    def _count():
        # head=True + count='exact' returns the row count without the rows.
        return (
            get_client().schema(_SCHEMA).table(_TABLE)
            .select("model_id", count="exact", head=True)
            .execute()
        )

    def _latest():
        return (
            get_client().schema(_SCHEMA).table(_TABLE)
            .select("assembled_at")
            .order("assembled_at", desc=True)
            .limit(1)
            .execute()
        )

    count_res, latest_res = await asyncio.gather(
        asyncio.to_thread(_count),
        asyncio.to_thread(_latest),
    )
    count = getattr(count_res, "count", None) or 0
    latest_rows = latest_res.data or []
    latest = latest_rows[0].get("assembled_at") if latest_rows else ""
    return f"{count}:{latest}"


async def get_blob(model_id: int) -> dict | None:
    """Return one phone's full display-ready blob, or None if not baked yet."""
    def _run():
        return (
            get_client().schema(_SCHEMA).table(_TABLE)
            .select("blob")
            .eq("model_id", model_id)
            .limit(1)
            .execute()
        )

    res = await asyncio.to_thread(_run)
    rows = res.data or []
    return rows[0]["blob"] if rows else None


async def get_blobs(model_ids: list[int]) -> list[dict]:
    """
    Return full blobs for several phones (comparison page). Order follows the
    requested model_ids (missing/un-baked ids are skipped).
    """
    if not model_ids:
        return []

    def _run():
        return (
            get_client().schema(_SCHEMA).table(_TABLE)
            .select("model_id, blob")
            .in_("model_id", model_ids)
            .execute()
        )

    res = await asyncio.to_thread(_run)
    by_id = {r["model_id"]: r["blob"] for r in (res.data or []) if r.get("blob")}
    # Preserve the caller's requested order.
    return [by_id[mid] for mid in model_ids if mid in by_id]


async def list_brands() -> list[dict]:
    """
    Return every brand name from public.brands, sorted. Counts are intentionally
    NOT computed here.

    Previously this also read the ENTIRE catalog.phone_spec_blobs table to tally a
    per-brand phone_count in Python — a second full-table scan on every browse
    load. The browse page already loads the full filter-index (one card per phone,
    each carrying brand_name), so it derives the per-brand counts client-side for
    free. This endpoint is now just the cheap brand-name list (one small indexed
    read on public.brands), and the browse UI greys out brands whose derived
    count is 0.

    Shape: [ {"brand_name": "Apple"}, ... ] sorted by name.
    """
    def _brands():
        return (
            get_client().schema("public").table("brands")
            .select("brand_name")
            .order("brand_name")
            .execute()
        )

    brands_res = await asyncio.to_thread(_brands)
    return [
        {"brand_name": r["brand_name"]}
        for r in (brands_res.data or [])
        if r.get("brand_name")
    ]
