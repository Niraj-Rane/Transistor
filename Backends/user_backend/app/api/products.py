"""
products.py — User-facing product catalog endpoints.

All reads are O(1) lookups against catalog.phone_spec_blobs (pre-baked at commit
time). No live assembly, no joins — the page renders near-instantly.

    GET  /products/filter-index   → all cards (browse grid + client-side filter)
    GET  /products/{model_id}     → one full blob (single phone detail page)
    POST /products/compare        → many full blobs (comparison page)

The browse page loads /products/filter-index ONCE and filters client-side on the
`raw` values (brand, price, RAM, storage, battery). It fetches a full blob only
when the user opens a phone.
"""

from __future__ import annotations

import hashlib
import logging

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.repositories.catalog_repository import (
    filter_index_version,
    get_blob,
    get_blobs,
    list_brands,
    list_filter_index,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/products", tags=["products"])

# The catalog only changes at admin commit, so browse reads can be cached by the
# browser/CDN for a while and revalidated cheaply via ETag. A moderate max-age
# keeps it fresh enough after a commit; stale-while-revalidate lets a client show
# the cached catalog instantly while it revalidates in the background.
_FILTER_INDEX_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=86400"
_BRANDS_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=86400"


@router.get("/filter-index")
async def get_filter_index(request: Request) -> Response:
    """
    Return every phone's lightweight card. The frontend caches this and runs all
    generic filters (brand / price / RAM / storage / battery) client-side on the
    `raw` values, so slider drags and toggles are instant with zero round-trips.

    Cacheable: the catalog changes only at admin commit. We compute a strong-ish
    ETag from a cheap (row count, max assembled_at) validator and honour
    If-None-Match with a 304, so an unchanged catalog costs one tiny HEAD-style
    query and no card transfer. Cache-Control lets the browser/CDN skip the
    request entirely within max-age.
    """
    version = await filter_index_version()
    etag = 'W/"fi-' + hashlib.sha1(version.encode("utf-8")).hexdigest()[:16] + '"'

    # Conditional request: if the client's cached copy is current, skip the body.
    inm = request.headers.get("if-none-match")
    if inm and etag in [t.strip() for t in inm.split(",")]:
        return Response(
            status_code=304,
            headers={"ETag": etag, "Cache-Control": _FILTER_INDEX_CACHE_CONTROL},
        )

    cards = await list_filter_index()
    return JSONResponse(
        {"count": len(cards), "phones": cards},
        headers={"ETag": etag, "Cache-Control": _FILTER_INDEX_CACHE_CONTROL},
    )


@router.get("/brands")
async def get_brands() -> Response:
    """
    Return all brand names (sorted). Per-brand phone counts are derived on the
    client from the already-loaded filter-index, so this endpoint no longer scans
    the whole catalog. Cacheable (brands change rarely, only at admin commit).

    NOTE: declared BEFORE /{model_id} so the literal path "brands" is matched
    here and not captured by the int model_id route.
    """
    brands = await list_brands()
    return JSONResponse(
        {"count": len(brands), "brands": brands},
        headers={"Cache-Control": _BRANDS_CACHE_CONTROL},
    )


@router.get("/{model_id}")
async def get_product(model_id: int) -> dict:
    """Full display-ready spec for one phone (detail page). 404 if not baked."""
    blob = await get_blob(model_id)
    if blob is None:
        raise HTTPException(
            status_code=404,
            detail=f"No catalog blob for model_id={model_id}. "
                   "It may not be committed yet, or the blob has not been baked.",
        )
    return blob


class CompareRequest(BaseModel):
    model_ids: list[int] = Field(..., min_length=2, max_length=4)


@router.post("/compare")
async def compare_products(req: CompareRequest) -> dict:
    """
    Return full blobs for 2–4 phones for the comparison page, in the requested
    order. Un-baked / unknown ids are silently skipped; the response reports
    which ids were found so the frontend can flag any that are missing.
    """
    blobs = await get_blobs(req.model_ids)
    found_ids = [b.get("model_id") for b in blobs]
    missing = [mid for mid in req.model_ids if mid not in found_ids]
    return {
        "requested": req.model_ids,
        "found": found_ids,
        "missing": missing,
        "phones": blobs,
    }
