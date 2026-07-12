"""
C8 — Image Repository

Supabase-py wrappers for the C8 image ingestion flow.

Two tables in play:
  - pipeline.image_staging   — the processing/review QUEUE (migration 082). Holds
                               processed-but-unapproved images (temp WebP on the
                               admin backend's disk). Both phone-first and
                               map-later modes live here.
  - mobile_specs.images      — the PERMANENT catalog table (migration 081). A row
                               is written here only on APPROVE, after the WebP is
                               uploaded to Bunny.

Plus a colors lookup from mobile_specs.body_features.colors (comma-separated text)
to populate the color dropdown for a phone.

Each function is a pure synchronous Supabase-py wrapper (get_client(), .schema(),
return PK/rows). Call from async routes via asyncio.to_thread.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


# ===========================================================================
# SECTION 1 — color lookup (body_features.colors, comma-separated text)
# ===========================================================================

def fetch_colors_for_model(model_id: int) -> list[str]:
    """
    Parse mobile_specs.body_features.colors (a comma-separated string like
    "Forest Blue, Hot Pink, Marshmallow Blue") into a clean list for the color
    dropdown. Returns [] if the phone has no body row or no colors.
    """
    client = get_client()
    result = (
        client
        .schema("mobile_specs")
        .table("body_features")
        .select("colors")
        .eq("model_id", model_id)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    if not rows or not rows[0].get("colors"):
        return []
    raw = rows[0]["colors"]
    colors = [c.strip() for c in raw.split(",") if c.strip()]
    # De-duplicate preserving order.
    seen: set[str] = set()
    out: list[str] = []
    for c in colors:
        key = c.lower()
        if key not in seen:
            seen.add(key)
            out.append(c)
    return out


# ===========================================================================
# SECTION 2 — pipeline.image_staging (the queue)
# ===========================================================================

def insert_staging_row(
    *,
    source_kind: str,               # 'url' | 'file'
    source_url: str | None,
    source_filename: str | None,
    source_content_type: str | None,
    source_bytes: int | None,
    requested_angle: str,
    processed_temp_path: str,
    processed_bytes: int,
    width: int,
    height: int,
    short_hash: str,
    image_type_id: int | None,
    model_id: int | None,
    color: str | None,
    alt_text: str | None,
    enqueued_by: str | None,
    original_temp_path: str | None = None,
    original_content_type: str | None = None,
    rembg_model: str | None = None,
) -> int:
    """
    Insert one 'ready' staging row for a processed render. model_id/color/
    image_type_id may be NULL (map-later mode). Returns staging_id.
    """
    client = get_client()
    payload: dict[str, Any] = {
        "source_kind": source_kind,
        "source_url": source_url,
        "source_filename": source_filename,
        "source_content_type": source_content_type,
        "source_bytes": source_bytes,
        "requested_angle": requested_angle,
        "processed_temp_path": processed_temp_path,
        "processed_bytes": processed_bytes,
        "width": width,
        "height": height,
        "short_hash": short_hash,
        "image_type_id": image_type_id,
        "model_id": model_id,
        "color": color,
        "alt_text": alt_text,
        "status": "ready",
        "enqueued_by": enqueued_by,
        "original_temp_path": original_temp_path,
        "original_content_type": original_content_type,
        "rembg_model": rembg_model,
    }
    result = (
        client
        .schema("pipeline")
        .table("image_staging")
        .insert(payload)
        .execute()
    )
    rows = result.data or []
    if not rows:
        raise RuntimeError("insert_staging_row: no row returned")
    staging_id = rows[0]["staging_id"]
    logger.info(
        "insert_staging_row: staging_id=%d angle=%s model_id=%s type=%s",
        staging_id, requested_angle, model_id, image_type_id,
    )
    return staging_id


def fetch_staging_row(staging_id: int) -> dict[str, Any] | None:
    """Fetch one staging row by PK, or None."""
    client = get_client()
    result = (
        client
        .schema("pipeline")
        .table("image_staging")
        .select("*")
        .eq("staging_id", staging_id)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    return rows[0] if rows else None


def fetch_staging_queue(
    *,
    model_id: int | None = None,
    unmapped_only: bool = False,
) -> list[dict[str, Any]]:
    """
    Return 'ready' staging rows, newest first. Optionally filter to one phone,
    or to unmapped rows (map-later items awaiting assignment).
    """
    client = get_client()
    q = (
        client
        .schema("pipeline")
        .table("image_staging")
        .select("*")
        .eq("status", "ready")
    )
    if model_id is not None:
        q = q.eq("model_id", model_id)
    if unmapped_only:
        q = q.is_("model_id", "null")
    result = q.order("created_at", desc=True).execute()
    return result.data or []


def update_staging_mapping(
    staging_id: int,
    *,
    model_id: int | None = None,
    color: str | None = None,
    image_type_id: int | None = None,
    alt_text: str | None = None,
) -> dict[str, Any]:
    """
    Assign / edit the mapping metadata on a staging row (map-later mode, or a
    correction before approve). Only provided fields are patched. Returns the
    updated row.
    """
    client = get_client()
    patch: dict[str, Any] = {}
    if model_id is not None:
        patch["model_id"] = model_id
    if color is not None:
        patch["color"] = color
    if image_type_id is not None:
        patch["image_type_id"] = image_type_id
    if alt_text is not None:
        patch["alt_text"] = alt_text
    if not patch:
        row = fetch_staging_row(staging_id)
        if not row:
            raise RuntimeError(f"update_staging_mapping: staging_id {staging_id} not found")
        return row

    result = (
        client
        .schema("pipeline")
        .table("image_staging")
        .update(patch)
        .eq("staging_id", staging_id)
        .execute()
    )
    rows = result.data or []
    if not rows:
        raise RuntimeError(f"update_staging_mapping: no row updated for staging_id={staging_id}")
    return rows[0]


def mark_staging_terminal(
    staging_id: int,
    *,
    status: str,                       # 'approved' | 'denied' | 'failed'
    committed_image_id: int | None = None,
    error: str | None = None,
) -> None:
    """Flip a staging row to a terminal state with reviewed_at stamped."""
    client = get_client()
    patch: dict[str, Any] = {
        "status": status,
        "reviewed_at": datetime.now(timezone.utc).isoformat(),
    }
    if committed_image_id is not None:
        patch["committed_image_id"] = committed_image_id
    if error is not None:
        patch["error"] = error[:2000]
    (
        client
        .schema("pipeline")
        .table("image_staging")
        .update(patch)
        .eq("staging_id", staging_id)
        .execute()
    )
    logger.info("mark_staging_terminal: staging_id=%d -> %s", staging_id, status)


# ===========================================================================
# SECTION 3 — mobile_specs.images (permanent catalog, written on approve)
# ===========================================================================

def clear_primary_for(model_id: int, color: str | None) -> int:
    """
    Unset is_primary on any APPROVED image for this (model, color) so a new
    primary can be set without tripping the approved-only unique_primary_per_color
    index. color=None targets rows where color IS NULL. Returns rows cleared.
    """
    client = get_client()
    q = (
        client
        .schema("mobile_specs")
        .table("images")
        .update({"is_primary": False})
        .eq("model_id", model_id)
        .eq("status", "approved")
        .eq("is_primary", True)
    )
    q = q.is_("color", "null") if color is None else q.eq("color", color)
    result = q.execute()
    return len(result.data or [])


def insert_approved_image(
    *,
    model_id: int,
    cdn_url: str,
    image_type_id: int | None,
    color: str | None,
    short_hash: str,
    source_url: str | None,
    alt_text: str | None,
    is_primary: bool,
    display_order: int | None,
) -> int:
    """
    Insert the permanent mobile_specs.images row on approve. status='approved',
    cdn_url is the Bunny public URL. Returns image_id.
    """
    client = get_client()
    payload: dict[str, Any] = {
        "model_id": model_id,
        "cdn_url": cdn_url,
        "image_type_id": image_type_id,
        "color": color,
        "short_hash": short_hash,
        "source_url": source_url,
        "alt_text": alt_text,
        "is_primary": is_primary,
        "status": "approved",
        "reviewed_at": datetime.now(timezone.utc).isoformat(),
    }
    if display_order is not None:
        payload["display_order"] = display_order

    result = (
        client
        .schema("mobile_specs")
        .table("images")
        .insert(payload)
        .execute()
    )
    rows = result.data or []
    if not rows:
        raise RuntimeError(f"insert_approved_image: no row returned. model_id={model_id}")
    image_id = rows[0]["image_id"]
    logger.info(
        "insert_approved_image: image_id=%d model_id=%d type=%s primary=%s",
        image_id, model_id, image_type_id, is_primary,
    )
    return image_id
