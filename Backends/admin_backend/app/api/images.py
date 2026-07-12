"""
C8 — Image Ingestion API

PREFIX: /images

Human-in-the-loop phone image ingestion with an approve-then-upload flow:

    drop (file or URL)
      -> backend validates input (C8c#5)
      -> rembg (in-process) removes background + tight-crops, returns WebP bytes
      -> bytes saved to temp disk + a pipeline.image_staging row (status='ready')
      -> admin reviews before/after, sets brand/model/color/type
      -> APPROVE: upload WebP to Bunny, write mobile_specs.images row, delete temp

Nothing touches Bunny CDN or mobile_specs.images until approve.

Two modes, both supported:
    phone-first : model_id/color/image_type_id sent at /ingest time.
    map-later   : those omitted at /ingest, assigned later via /assign. Approve
                  is blocked until model_id + color + image_type_id are all set.

Endpoints:
    GET  /images/colors/{model_id}   -> colors for the color dropdown (body_features)
    POST /images/ingest              -> process a dropped file OR url (multipart)
    GET  /images/queue               -> ready-for-review staging rows
    POST /images/assign              -> set/edit mapping metadata on a staging row
    POST /images/approve             -> upload to Bunny + write images row
    POST /images/deny                -> discard a staging row (delete temp)

Auth: mounted under require_admin at the app level (see main.py).
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, field_validator

from app.core.auth_deps import get_current_admin
from app.core.activity_log import log_action
from app.core.rate_limiter import limiter
from app.repositories import image_repository as repo
from app.services.status_tracker import track_by_model_id
from app.services.image_ingest_client import (
    BunnyUploadError,
    ImageProcessingError,
    ProcessedRender,
    SourceValidationError,
    canonical_storage_path,
    delete_temp,
    fetch_and_validate_url,
    process_image,
    public_url,
    read_temp,
    read_temp_original,
    upload_to_bunny,
    validate_uploaded_bytes,
    write_temp,
    write_temp_original,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/images", tags=["images"])

_VALID_ANGLES = {"front", "back", "front_back", "other"}


# ===========================================================================
# GET /images/colors/{model_id}
# ===========================================================================

@router.get("/colors/{model_id}")
async def colors_for_model(model_id: int) -> dict:
    """Colors for the dropdown, parsed from mobile_specs.body_features.colors."""
    colors = await asyncio.to_thread(repo.fetch_colors_for_model, model_id)
    return {"model_id": model_id, "colors": colors}


# ===========================================================================
# POST /images/ingest   (multipart: file OR source_url)
# ===========================================================================

async def _stage_renders(
    *,
    renders: list[ProcessedRender],
    source_kind: str,
    source_url: str | None,
    source_filename: str | None,
    source_content_type: str | None,
    source_bytes: int,
    angle: str,
    model_id: int | None,
    color: str | None,
    alt_text: str | None,
    original_bytes: bytes,
) -> list[dict]:
    """Write each processed render to temp disk + a staging row. Returns previews.

    The ORIGINAL (pre-crop) bytes are written ONCE and shared by every render
    from this source (a front_back source yields 2 renders but 1 original), so
    the review UI can show a true before/after.
    """
    original_path = await asyncio.to_thread(
        write_temp_original, original_bytes, source_content_type,
    )
    staged: list[dict] = []
    for r in renders:
        temp_path = await asyncio.to_thread(write_temp, r.webp_bytes)
        staging_id = await asyncio.to_thread(
            repo.insert_staging_row,
            source_kind=source_kind,
            source_url=source_url,
            source_filename=source_filename,
            source_content_type=source_content_type,
            source_bytes=source_bytes,
            requested_angle=angle,
            processed_temp_path=temp_path,
            processed_bytes=r.size_bytes,
            width=r.width,
            height=r.height,
            short_hash=r.short_hash,
            image_type_id=r.image_type_id,
            model_id=model_id,
            color=color,
            alt_text=alt_text,
            enqueued_by=None,
            original_temp_path=original_path,
            original_content_type=source_content_type,
        )
        staged.append({
            "staging_id": staging_id,
            "angle_label": r.angle_label,
            "image_type_id": r.image_type_id,
            "preview_url": f"/images/preview/{staging_id}",
            "original_url": f"/images/original/{staging_id}",
            "width": r.width,
            "height": r.height,
            "size_bytes": r.size_bytes,
        })
    return staged


@router.post("/ingest")
@limiter.limit("20/minute")
async def ingest(
    request: Request,
    angle: str = Form(...),
    file: UploadFile | None = File(default=None),
    source_url: str | None = Form(default=None),
    model_id: int | None = Form(default=None),
    color: str | None = Form(default=None),
    alt_text: str | None = Form(default=None),
    admin: dict = Depends(get_current_admin),
) -> dict:
    """
    Tight-crop a dropped ALREADY background-removed image (file OR URL). Exactly
    one of `file` / `source_url` must be present. Stages the cropped result for
    review. Mapping fields are optional here (map-later).
    """
    if angle not in _VALID_ANGLES:
        raise HTTPException(status_code=422, detail=f"bad angle: {angle}")
    if bool(file) == bool(source_url):
        raise HTTPException(
            status_code=422,
            detail="provide exactly one of `file` or `source_url`",
        )

    # 1) Resolve + validate input bytes.
    try:
        if source_url:
            image_bytes, ctype = await fetch_and_validate_url(source_url.strip())
            source_kind, filename = "url", None
        else:
            assert file is not None
            image_bytes = await file.read()
            ctype = validate_uploaded_bytes(image_bytes, file.content_type)
            source_kind, filename = "file", file.filename
    except SourceValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    # 2) Tight-crop in-process (trusts the provided transparency). Light CPU work,
    #    but run in a thread so the event loop isn't blocked.
    try:
        renders = await asyncio.to_thread(
            process_image, image_bytes=image_bytes, angle=angle
        )
    except ImageProcessingError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    if not renders:
        raise HTTPException(status_code=422, detail="no renders produced")

    # 3) Stage each render (temp disk + DB row), keeping the original for a true
    #    before/after preview.
    staged = await _stage_renders(
        renders=renders,
        source_kind=source_kind,
        source_url=source_url.strip() if source_url else None,
        source_filename=filename,
        source_content_type=ctype,
        source_bytes=len(image_bytes),
        angle=angle,
        model_id=model_id,
        color=(color or None),
        alt_text=(alt_text or None),
        original_bytes=image_bytes,
    )
    logger.info("ingest: %s -> staged %d render(s)", source_kind, len(staged))

    log_action(
        action_type="image_ingest", admin=admin, request=request,
        target_kind="image", model_id=model_id,
        target_label=(f"model #{model_id}" if model_id is not None else "map-later"),
        metadata={"source_kind": source_kind, "angle": angle,
                  "renders": len(staged),
                  "staging_ids": [s["staging_id"] for s in staged]},
    )

    # phone_lifecycle: staged renders for a known phone are awaiting review.
    # In map-later mode model_id is None here; the /assign step sets in_review
    # once the phone is chosen.
    if model_id is not None:
        await track_by_model_id(model_id, "images_status", "in_review")

    return {"staged": staged}


# ===========================================================================
# GET /images/preview/{staging_id}   (serve the temp processed WebP)
# ===========================================================================

@router.get("/preview/{staging_id}")
async def preview(staging_id: int):
    """
    Serve the processed WebP from temp disk so the review UI can show the
    before/after. Only 'ready' rows have a live temp file.
    """
    from fastapi.responses import Response

    row = await asyncio.to_thread(repo.fetch_staging_row, staging_id)
    if not row:
        raise HTTPException(status_code=404, detail=f"staging_id {staging_id} not found")
    path = row.get("processed_temp_path")
    if not path or row["status"] != "ready":
        raise HTTPException(status_code=404, detail="no preview available for this row")
    try:
        data = await asyncio.to_thread(read_temp, path)
    except OSError:
        raise HTTPException(status_code=404, detail="temp file gone (expired or cleaned up)")
    return Response(content=data, media_type="image/webp")


# ===========================================================================
# GET /images/original/{staging_id}   (serve the stored ORIGINAL, pre-rembg)
# ===========================================================================

@router.get("/original/{staging_id}")
async def original(staging_id: int):
    """
    Serve the ORIGINAL (pre-rembg) image from temp disk so the review UI can show
    a true before/after even for file drops. Only 'ready' rows have a live file.
    """
    from fastapi.responses import Response

    row = await asyncio.to_thread(repo.fetch_staging_row, staging_id)
    if not row:
        raise HTTPException(status_code=404, detail=f"staging_id {staging_id} not found")
    path = row.get("original_temp_path")
    if not path or row["status"] != "ready":
        raise HTTPException(status_code=404, detail="no original available for this row")
    try:
        data = await asyncio.to_thread(read_temp_original, path)
    except OSError:
        raise HTTPException(status_code=404, detail="original temp file gone")
    media = row.get("original_content_type") or "application/octet-stream"
    return Response(content=data, media_type=media)


# ===========================================================================
# GET /images/queue
# ===========================================================================

@router.get("/queue")
async def queue(model_id: int | None = None, unmapped_only: bool = False) -> dict:
    """Ready-for-review staging rows, newest first. Filter by phone or unmapped."""
    rows = await asyncio.to_thread(
        repo.fetch_staging_queue, model_id=model_id, unmapped_only=unmapped_only,
    )
    return {"count": len(rows), "images": rows}


# ===========================================================================
# POST /images/assign   (map-later metadata)
# ===========================================================================

class AssignRequest(BaseModel):
    staging_id: int
    model_id: int | None = None
    color: str | None = None
    image_type_id: int | None = None
    alt_text: str | None = None


@router.post("/assign")
@limiter.limit("40/minute")
async def assign(
    req: AssignRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
) -> dict:
    """Set/edit mapping metadata on a staging row (map-later, or a correction)."""
    row = await asyncio.to_thread(repo.fetch_staging_row, req.staging_id)
    if not row:
        raise HTTPException(status_code=404, detail=f"staging_id {req.staging_id} not found")
    if row["status"] != "ready":
        raise HTTPException(status_code=409, detail=f"row is '{row['status']}', not 'ready'")

    updated = await asyncio.to_thread(
        repo.update_staging_mapping,
        req.staging_id,
        model_id=req.model_id,
        color=req.color,
        image_type_id=req.image_type_id,
        alt_text=req.alt_text,
    )

    # phone_lifecycle: once a phone is assigned to a staged image, that phone has
    # images awaiting review. Prefer the newly-assigned model_id, else whatever
    # the row already carried.
    _mid = req.model_id if req.model_id is not None else row.get("model_id")
    if _mid is not None:
        await track_by_model_id(_mid, "images_status", "in_review")

    log_action(
        action_type="image_assign", admin=admin, request=request,
        target_kind="image", target_id=req.staging_id, model_id=_mid,
        target_label=(f"model #{_mid}" if _mid is not None else None),
        metadata={"staging_id": req.staging_id, "model_id": req.model_id,
                  "color": req.color, "image_type_id": req.image_type_id},
    )

    return {"staging_id": req.staging_id, "row": updated}


# ===========================================================================
# POST /images/approve
# ===========================================================================

class ApproveRequest(BaseModel):
    staging_id: int
    make_primary: bool = False
    display_order: int | None = None


@router.post("/approve")
@limiter.limit("20/minute")
async def approve(
    req: ApproveRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
) -> dict:
    """
    Promote a staged image: upload the temp WebP to Bunny, write the permanent
    mobile_specs.images row, mark the staging row approved, delete the temp file.
    Blocked unless model_id + color + image_type_id are all set (mapping complete).
    """
    row = await asyncio.to_thread(repo.fetch_staging_row, req.staging_id)
    if not row:
        raise HTTPException(status_code=404, detail=f"staging_id {req.staging_id} not found")
    if row["status"] != "ready":
        raise HTTPException(status_code=409, detail=f"row is '{row['status']}', not 'ready'")

    # Mapping completeness gate.
    missing = [
        k for k in ("model_id", "color", "image_type_id")
        if row.get(k) in (None, "")
    ]
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"cannot approve — assign these first: {', '.join(missing)}",
        )

    model_id = row["model_id"]
    color = row["color"]
    image_type_id = row["image_type_id"]

    # Read the processed bytes off temp disk.
    try:
        webp = await asyncio.to_thread(read_temp, row["processed_temp_path"])
    except OSError:
        await asyncio.to_thread(
            repo.mark_staging_terminal, req.staging_id,
            status="failed", error="temp file gone before approve",
        )
        raise HTTPException(status_code=410, detail="temp file gone — re-ingest this image")

    # Upload to Bunny at the canonical path.
    storage_path = canonical_storage_path(
        model_id, color, row.get("requested_angle") or "front", row["short_hash"],
    )
    try:
        cdn_url = await asyncio.to_thread(upload_to_bunny, webp, storage_path)
    except BunnyUploadError as exc:
        raise HTTPException(status_code=502, detail=str(exc))

    # If making primary, clear any existing approved primary for (model, color).
    if req.make_primary:
        await asyncio.to_thread(repo.clear_primary_for, model_id, color)

    # Write the permanent images row.
    image_id = await asyncio.to_thread(
        repo.insert_approved_image,
        model_id=model_id,
        cdn_url=cdn_url,
        image_type_id=image_type_id,
        color=color,
        short_hash=row["short_hash"],
        source_url=row.get("source_url"),
        alt_text=row.get("alt_text"),
        is_primary=req.make_primary,
        display_order=req.display_order,
    )

    # Mark staging approved + delete temp (processed + original).
    await asyncio.to_thread(
        repo.mark_staging_terminal, req.staging_id,
        status="approved", committed_image_id=image_id,
    )
    await asyncio.to_thread(delete_temp, row["processed_temp_path"])
    await asyncio.to_thread(delete_temp, row.get("original_temp_path"))

    # phone_lifecycle: an image is now live on the CDN for this phone -> published.
    await track_by_model_id(model_id, "images_status", "published")

    log_action(
        action_type="image_approve", admin=admin, request=request,
        target_kind="image", target_id=image_id, model_id=model_id,
        target_label=f"model #{model_id} · {color}",
        metadata={"staging_id": req.staging_id, "image_id": image_id,
                  "color": color, "is_primary": req.make_primary},
    )

    return {
        "staging_id": req.staging_id,
        "image_id": image_id,
        "cdn_url": cdn_url,
        "status": "approved",
    }


# ===========================================================================
# POST /images/deny
# ===========================================================================

class DenyRequest(BaseModel):
    staging_id: int


@router.post("/deny")
@limiter.limit("40/minute")
async def deny(
    req: DenyRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
) -> dict:
    """Discard a staged image: mark denied and delete the temp files."""
    row = await asyncio.to_thread(repo.fetch_staging_row, req.staging_id)
    if not row:
        raise HTTPException(status_code=404, detail=f"staging_id {req.staging_id} not found")
    await asyncio.to_thread(delete_temp, row.get("processed_temp_path"))
    await asyncio.to_thread(delete_temp, row.get("original_temp_path"))
    await asyncio.to_thread(repo.mark_staging_terminal, req.staging_id, status="denied")
    log_action(
        action_type="image_deny", admin=admin, request=request,
        target_kind="image", target_id=req.staging_id,
        model_id=row.get("model_id"),
        metadata={"staging_id": req.staging_id},
    )
    return {"staging_id": req.staging_id, "status": "denied"}
