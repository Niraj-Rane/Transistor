"""
Scraper API Router.

Phase 9 (Task 9.1): POST /admin/scrape
Phase 9 (Task 9.2): GET  /admin/scrape/progress
GET /admin/scraped-sources  — list scraped files per phone (scraper page viewer)
DELETE /admin/scraped-source/{raw_id}  — delete stored files + reset site status
"""

import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from app.core.auth_deps import get_current_admin
from app.core.activity_log import log_action
from app.core.rate_limiter import limiter
from app.core.supabase_client import get_client
from app.services.scrape_orchestrator import get_current_step, run_scrape
from app.services.storage_service import delete_file
from app.repositories.url_registry_repository import set_status_not_scraped

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin", tags=["scraper"])


# ---------------------------------------------------------------------------
# Phase 9 — Task 9.1: POST /admin/scrape
# ---------------------------------------------------------------------------

class ScrapeRequest(BaseModel):
    model_config = {"protected_namespaces": ()}  # suppress false-positive on model_name field

    brand:      str
    model_name: str
    site_name:  str


@router.post("/scrape")
@limiter.limit("10/minute")
async def trigger_scrape(
    body: ScrapeRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    Triggers a full scrape for a single (brand, model_name, site_name) combination.

    Success (HTTP 200):
        { "success": true, "execution_id": 42, "message": "Scrape completed successfully" }

    Already in progress (HTTP 409):
        { "detail": "Scrape already in progress for this source." }

    Any other failure (HTTP 500):
        { "detail": "<error message>" }
    """
    try:
        result = await run_scrape(body.brand, body.model_name, body.site_name)

        # run_scrape() catches all non-409 errors and returns a dict with success=False.
        # It never re-raises to the caller — so the only way to return HTTP 500 on failure
        # is to check result["success"] here explicitly.
        if not result["success"]:
            raise HTTPException(status_code=500, detail=result["message"])

        log_action(
            action_type="scrape_trigger", admin=admin, request=request,
            target_kind="phone",
            target_label=f"{body.brand} {body.model_name} · {body.site_name}".strip(),
            metadata={"site_name": body.site_name,
                      "execution_id": result.get("execution_id")},
        )
        return result

    except HTTPException:
        raise  # 409 (and now 500 from above) pass through unchanged


# ---------------------------------------------------------------------------
# Phase 9 — Task 9.2: GET /admin/scrape/progress
# ---------------------------------------------------------------------------

@router.get("/scrape/progress")
async def get_scrape_progress(
    brand:      str = Query(...),
    model_name: str = Query(...),
    site_name:  str = Query(...),
):
    """
    Returns the live scraping progress for a given phone+site combination.
    Reads from an in-memory dict in scrape_orchestrator.py — zero DB cost.
    Polled by the frontend every 1.5s while scrapeState.kind === 'loading'.

    Returns:
        { "current_step": "calling_firecrawl" | "processing_response" |
                          "uploading_files" | "writing_to_database" | null }
    """
    return {"current_step": get_current_step(brand, model_name, site_name)}


# ---------------------------------------------------------------------------
# GET /admin/scraped-sources?brand=...&model=...
# ---------------------------------------------------------------------------

@router.get("/scraped-sources")
async def get_scraped_sources(
    brand: str = Query(..., description="Brand name"),
    model: str = Query(..., description="Model name"),
):
    """
    Returns EVERY registered source site for a phone (one row per url_registry
    entry), each annotated with whether it has actually been scraped.

    Scraped sites carry their raw_id + scraped_at + file_size so the row can be
    previewed and deleted. Unscraped sites (registered in url_registry but with
    no raw_scraped_data row) are still returned, with raw_id=null and
    scraped=false, so the UI can show them with a red-cross status instead of
    hiding them.

    Response:
        {
          "sources": [
            {
              "raw_id":        12,            # null if not scraped
              "url_registry_id": 2558,
              "site_name":     "gsmarena",
              "display_name":  "GSMArena",
              "status":        "scraped_raw", # url_registry.status
              "scraped":       true,
              "scraped_at":    "2026-06-19T07:00:00Z",  # null if not scraped
              "file_size_bytes": 44992        # null if not scraped
            },
            ...
          ]
        }
    """
    client = get_client()

    # Step 1: All url_registry rows for this phone (one per site_name).
    try:
        url_rows_result = await asyncio.to_thread(
            lambda: client
            .schema("pipeline")
            .table("url_registry")
            .select("url_id, site_name, status, lookup_source_registry(display_name)")
            .eq("brand", brand)
            .eq("model_name", model)
            .execute()
        )
    except Exception as e:
        logger.error(
            "get_scraped_sources url_registry error (brand=%s, model=%s): %s",
            brand, model, e,
        )
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    url_rows = url_rows_result.data or []
    if not url_rows:
        return {"sources": []}

    # Map url_id -> metadata for joining against raw_scraped_data.
    url_meta: dict[int, dict] = {}
    for r in url_rows:
        src = r.get("lookup_source_registry")
        url_meta[r["url_id"]] = {
            "site_name":    r["site_name"],
            "status":       r["status"],
            "display_name": (src["display_name"] if src else r["site_name"]),
        }

    # Step 2: raw_scraped_data rows across all of this phone's url_ids.
    #         Keyed by url_registry_id so we can mark which sites are scraped.
    try:
        scraped_result = await asyncio.to_thread(
            lambda: client
            .schema("pipeline")
            .table("raw_scraped_data")
            .select("raw_id, url_registry_id, file_size_bytes, scraped_at")
            .in_("url_registry_id", list(url_meta.keys()))
            .execute()
        )
    except Exception as e:
        logger.error(
            "get_scraped_sources raw_scraped_data error (brand=%s, model=%s): %s",
            brand, model, e,
        )
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    # If a site somehow has multiple raw rows, keep the newest.
    scraped_by_url: dict[int, dict] = {}
    for row in (scraped_result.data or []):
        uid = row["url_registry_id"]
        prev = scraped_by_url.get(uid)
        if prev is None or (row.get("scraped_at") or "") > (prev.get("scraped_at") or ""):
            scraped_by_url[uid] = row

    # Step 3: Emit one entry per registered site, scraped or not.
    sources = []
    for url_id, meta in url_meta.items():
        scraped_row = scraped_by_url.get(url_id)
        is_scraped = scraped_row is not None
        sources.append({
            "raw_id":          scraped_row["raw_id"] if is_scraped else None,
            "url_registry_id": url_id,
            "site_name":       meta["site_name"],
            "display_name":    meta["display_name"],
            "status":          meta["status"],
            "scraped":         is_scraped,
            "scraped_at":      scraped_row.get("scraped_at") if is_scraped else None,
            "file_size_bytes": scraped_row.get("file_size_bytes") if is_scraped else None,
        })

    # Fixed display order, independent of scrape status or date:
    #   Official site → GSMArena → Smartprix → DeviceSpecifications → (others).
    # The "official" source is brand-specific (samsung_direct_scrape,
    # motorola_official, samsung_specs_*, etc.), so it's matched by pattern rather
    # than a single site_name. Anything unrecognised sorts last, alphabetically.
    def _order_key(s: dict) -> tuple[int, str]:
        sn = (s["site_name"] or "").lower()
        if sn == "gsmarena":
            rank = 1
        elif sn == "smartprix":
            rank = 2
        elif sn == "devicespecifications":
            rank = 3
        elif (
            sn.endswith("_official")
            or sn.endswith("_direct_scrape")
            or sn.endswith("_one_click")
            or sn.startswith("samsung_specs_")
        ):
            rank = 0  # official site always first
        else:
            rank = 4  # unknown sources after the canonical four
        return (rank, s["display_name"].lower())

    sources.sort(key=_order_key)
    return {"sources": sources}


# ---------------------------------------------------------------------------
# DELETE /admin/scraped-source/{raw_id}
# ---------------------------------------------------------------------------

@router.delete("/scraped-source/{raw_id}")
@limiter.limit("20/minute")
async def delete_scraped_source(raw_id: int, request: Request):
    """
    Deletes a single scraped source's stored files (markdown + screenshots) from
    Storage, removes its raw_scraped_data row, and resets the owning url_registry
    row's status to 'not_scraped' so the site can be re-scraped cleanly.

    This is the one-click equivalent of manually deleting the Storage objects and
    re-running the status-reset SQL by hand.

    Order of operations (storage first, DB last) mirrors the orphan-cleanup path
    in run_scrape: delete_file is best-effort and never raises, so a missing or
    already-deleted object does not block the row delete or status reset.

    Returns:
        {
          "deleted": true,
          "raw_id": 8,
          "files_deleted": ["...md", "...before.webp", "...after.webp"],
          "status_reset_url_id": 4042
        }

    Raises:
        HTTPException(404): raw_id not found.
    """
    client = get_client()

    # 1. Fetch the row — need the storage paths and the owning url_registry_id.
    try:
        row_result = await asyncio.to_thread(
            lambda: client
            .schema("pipeline")
            .table("raw_scraped_data")
            .select("raw_id, url_registry_id, markdown_path, "
                    "screenshot_before_path, screenshot_after_path")
            .eq("raw_id", raw_id)
            .execute()
        )
    except Exception as e:
        logger.error("delete_scraped_source fetch error (raw_id=%s): %s", raw_id, e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    if not row_result.data:
        raise HTTPException(status_code=404, detail=f"raw_id={raw_id} not found.")

    row = row_result.data[0]
    url_registry_id = row["url_registry_id"]

    # 2. Delete each stored file. delete_file is best-effort (never raises), so a
    #    path that is null or already gone is silently skipped.
    candidate_paths = [
        row.get("markdown_path"),
        row.get("screenshot_before_path"),
        row.get("screenshot_after_path"),
    ]
    files_deleted: list[str] = []
    for path in candidate_paths:
        if path:
            await delete_file(path)
            files_deleted.append(path)

    # 3. Delete the DB row. Done AFTER storage so a failure here doesn't strand
    #    deleted files with a live row pointing at them.
    try:
        await asyncio.to_thread(
            lambda: client
            .schema("pipeline")
            .table("raw_scraped_data")
            .delete()
            .eq("raw_id", raw_id)
            .execute()
        )
    except Exception as e:
        logger.error("delete_scraped_source row-delete error (raw_id=%s): %s", raw_id, e)
        raise HTTPException(
            status_code=500,
            detail=f"Files were deleted but the DB row delete failed: {e}",
        )

    # 4. Reset the owning url_registry row so the site reads as not_scraped again.
    #    Guarded: a failure here is non-fatal to the delete; surface it but don't
    #    pretend the whole op failed (files + row are already gone).
    status_reset_ok = True
    try:
        await set_status_not_scraped(url_registry_id)
    except Exception as e:
        status_reset_ok = False
        logger.error(
            "delete_scraped_source: files + row deleted but status reset failed "
            "for url_registry_id=%s (raw_id=%s): %s",
            url_registry_id, raw_id, e,
        )

    logger.info(
        "delete_scraped_source: raw_id=%s deleted (%d files), url_registry_id=%s "
        "status reset=%s",
        raw_id, len(files_deleted), url_registry_id, status_reset_ok,
    )

    return {
        "deleted":             True,
        "raw_id":              raw_id,
        "files_deleted":       files_deleted,
        "status_reset_url_id": url_registry_id,
        "status_reset_ok":     status_reset_ok,
    }
