"""
Phase 8 — Admin Review API

Tasks 8.2–8.4: Spec review, experience review, staging queue, conflict resolve.

PREFIX: /approval

Endpoints (matching roadmap spec):
    GET  /approval/phones                               → phones ready for review
    GET  /approval/phone/{final_id}                     → full approval package
    GET  /approval/source-file/{type}/{id}              → proxy source file (stub)
    GET  /approval/evidence/{final_id}/{field_path}     → hover tooltip data
    POST /approval/spec/override                        → inline spec field edit
    POST /approval/resolve-conflict                     → manual conflict resolution
    POST /approval/spec/approve                         → set spec_human_approved=TRUE
    POST /approval/session/start                        → open review session
    POST /approval/session/close                        → close review session

    GET  /approval/experiences/{url_registry_id}        → all experiences for phone
    GET  /approval/experience/{experience_id}           → single experience entry
    POST /approval/experience/edit                      → edit experience_text or sentiment
    POST /approval/experience/suppress                  → mark is_suppressed=TRUE
    POST /approval/experience/restore                   → undo suppression
    POST /approval/experiences/approve                  → set experience_human_approved=TRUE

    GET  /approval/staging-queue                        → pending staging entries for phone
    POST /approval/staging/resolve                      → resolve one staging entry

Design notes:
    - All writes check pre-conditions (final_id exists, field not immutable, etc.)
    - The spec/override endpoint logs to admin_field_overrides AND patches final_json inline.
    - resolve-conflict writes human_override to merge_conflict_log then rechecks gate.
    - experience/edit writes admin_experience_overrides + patches phone_experiences.
    - Admin user identity comes from the X-Admin-User header (no auth in v1 — trusts caller).
    - staging/resolve is a best-effort synchronous write; the full atomic Postgres
      transaction described in the roadmap is implemented in Phase 10 (commit orchestrator).
"""

from __future__ import annotations

import asyncio
import copy
import logging
from collections import defaultdict
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, field_validator

from app.core.auth_deps import require_admin
from app.core.rate_limiter import limiter

from app.repositories.extraction_repository import (
    apply_spec_override_rpc,
    approve_experiences,
    approve_spec,
    close_admin_review_session,
    delete_manual_staging_entry,
    fetch_approval_package,
    fetch_evidence_for_field,
    fetch_evidence_json_for_final,
    fetch_experiences_for_phone,
    fetch_experience_by_id,
    fetch_flagged_conflicts_for_phone,
    fetch_manually_added_array_ids,
    fetch_pending_staging_entries,
    fetch_resolved_staging_entries,
    fetch_phones_ready_for_review,
    insert_admin_experience_override,
    insert_admin_field_override,
    insert_admin_review_session,
    insert_manual_staging_entry,
    reset_staging_entries,
    resolve_staging_entry,
    set_experience_suppressed,
    update_conflict_resolution,
    update_experience_field,
    update_final_json_direct,
    update_gate_conditions,
    update_staging_entry_metadata,
    update_normalized_json_field,
)
from app.services.conflict_resolver import (
    _coerce_to_match,
    _count_nulls,
    _get_at_path,
    _parse_path,
    _set_at_path,
)
from app.services.validation_service import (
    run_pre_commit_validation,
    get_pre_commit_validation_status,
)
from app.services.commit_orchestrator import run_db_commit, get_commit_step
from app.services import copilot_pending_store
from app.repositories import phone_lifecycle_repository as pl_repo
from app.repositories import monitoring_repository as activity_repo
from app.core.activity_log import log_action as _shared_log_action

logger = logging.getLogger(__name__)


def _log_action(**kwargs) -> None:
    """
    Thin adapter kept for the approval endpoints' existing call sites. Delegates
    to the shared app.core.activity_log.log_action, which handles the
    fire-and-forget scheduling and url_registry_id -> phone_id resolution.

    The approval endpoints pass admin identity as a username string via
    admin_username=... (they read the X-Admin-User header, not a JWT dict), and
    pass the phone anchor as _url_registry_id=.... Map those onto the shared
    helper's parameter names (admin=<username>, url_registry_id=...).
    """
    username = kwargs.pop("admin_username", None)
    url_id = kwargs.pop("_url_registry_id", None)
    _shared_log_action(admin=username, url_registry_id=url_id, **kwargs)


# ---------------------------------------------------------------------------
# Authentication (migrated to real admin login)
# ---------------------------------------------------------------------------
# Previously these routes used a single static X-API-Key matching ADMIN_API_KEY.
# That has been replaced by JWT admin sessions. require_admin resolves the
# authenticated admin (level 0 or 1) from the Bearer token and rejects with 401
# if absent/invalid. Note main.py also attaches require_admin at include time;
# keeping it here too is intentional defense-in-depth and safe (idempotent).

router = APIRouter(
    prefix="/approval",
    tags=["approval"],
    dependencies=[Depends(require_admin)],
)

# ---------------------------------------------------------------------------
# Header helper
# ---------------------------------------------------------------------------

_DEFAULT_ADMIN_USER = "unknown_admin"


def _admin_user(x_admin_user: str | None) -> str:
    return (x_admin_user or _DEFAULT_ADMIN_USER).strip() or _DEFAULT_ADMIN_USER


# ---------------------------------------------------------------------------
# Pydantic request models
# ---------------------------------------------------------------------------

class SessionStartRequest(BaseModel):
    final_id:      int
    initial_view:  str = "ui_view"

    @field_validator("initial_view")
    @classmethod
    def _valid_view(cls, v: str) -> str:
        if v not in ("ui_view", "json_view"):
            raise ValueError("initial_view must be 'ui_view' or 'json_view'")
        return v


class SessionCloseRequest(BaseModel):
    session_id: int
    outcome:    str

    @field_validator("outcome")
    @classmethod
    def _valid_outcome(cls, v: str) -> str:
        allowed = {"approved", "rejected", "deferred", "partial_edit"}
        if v not in allowed:
            raise ValueError(f"outcome must be one of {sorted(allowed)}")
        return v


class SpecOverrideRequest(BaseModel):
    session_id:           int
    final_id:             int
    field_path:           str
    new_value:            Any
    override_reason:      str | None = None
    resolves_conflict_id: int | None = None


class ResolveConflictRequest(BaseModel):
    session_id:     int
    conflict_id:    int
    final_id:       int
    resolution:     str       # 'kept_run_a' | 'kept_enrichment' | 'human_override'
    resolved_value: Any       # the value to write into final_json
    field_path:     str       # needed to patch final_json

    @field_validator("resolution")
    @classmethod
    def _valid_resolution(cls, v: str) -> str:
        allowed = {"kept_run_a", "kept_enrichment", "human_override"}
        if v not in allowed:
            raise ValueError(f"resolution must be one of {sorted(allowed)}")
        return v


class ApproveSpecRequest(BaseModel):
    final_id: int


class ExperienceEditRequest(BaseModel):
    session_id:      int
    experience_id:   int
    field:           str    # 'experience_text' | 'sentiment'
    new_value:       str
    override_reason: str | None = None

    @field_validator("field")
    @classmethod
    def _valid_field(cls, v: str) -> str:
        if v not in ("experience_text", "sentiment"):
            raise ValueError("field must be 'experience_text' or 'sentiment'")
        return v

    @field_validator("new_value")
    @classmethod
    def _not_empty(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("new_value must not be empty")
        return v

    @field_validator("new_value", mode="after")
    @classmethod
    def _normalise_sentiment(cls, v: str, info: Any) -> str:
        """
        P9-3: When field='sentiment', normalise the value so that 'positive',
        'POSITIVE', 'Positive' all produce 'Positive'. Validates against the
        allowed set to prevent DB enum constraint violations.
        """
        field_name = (info.data or {}).get("field", "")
        if field_name != "sentiment":
            return v
        normalised = v.strip().capitalize()
        allowed = {"Positive", "Negative", "Neutral", "Mixed"}
        if normalised not in allowed:
            raise ValueError(
                f"sentiment must be one of {sorted(allowed)} (got {v!r}). "
                f"Value is case-insensitive: 'positive' is accepted."
            )
        return normalised


class SuppressRequest(BaseModel):
    experience_id: int


class ApproveExperiencesRequest(BaseModel):
    final_id:        int
    url_registry_id: int


class StagingResolveRequest(BaseModel):
    staging_id:              int
    final_id:                int
    url_registry_id:         int
    resolution:              str          # 'inserted_new' | 'mapped_to_existing' | 'commit_as_null'
    resolved_lookup_id:      int | None = None
    # Section 4.1 — new fields for N4/N5/N6 alias + canonical insert flows
    resolution_target_table: str | None = None   # 'mobile_specs.lookup_feature_aliases' for N4/N5
    new_row_data:            dict | None = None  # admin metadata for new canonical / alias inserts

    @field_validator("resolution")
    @classmethod
    def _valid_staging_resolution(cls, v: str) -> str:
        allowed = {"inserted_new", "mapped_to_existing", "commit_as_null"}
        if v not in allowed:
            raise ValueError(f"resolution must be one of {sorted(allowed)}")
        return v


class StagingResetRequest(BaseModel):
    url_registry_id: int
    final_id:        int


class ManualStagingRequest(BaseModel):
    """
    Admin-created staging entry for a camera feature the extraction pipeline
    missed. Creates one pipeline.lookup_value_staging row (status defaults to
    'pending_review') and returns its staging_id so the frontend can resolve it
    through the normal /staging/resolve path.

    extracted_value is the canonical feature name the admin typed. field_path is
    fixed to the top-level 'camera_features' junction array. target_lookup_table
    is the camera-features canonical lookup. No DB write to mobile_specs occurs
    here — the actual canonical+alias insert is deferred to commit Step 2.5,
    identical to every other staged camera feature.
    """
    url_registry_id:     int
    extracted_value:     str
    field_path:          str = "camera_features"
    target_lookup_table: str = "mobile_specs.lookup_camera_features.canonical"

    @field_validator("extracted_value")
    @classmethod
    def _not_empty(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("extracted_value must not be empty")
        return v.strip()


# ---------------------------------------------------------------------------
# Available sources for a phone — scraped files + transcripts
# ---------------------------------------------------------------------------

@router.get("/sources/{url_registry_id}")
async def get_phone_sources(url_registry_id: int):
    """
    GET /approval/sources/{url_registry_id}

    Returns all available scraped files and transcripts for a phone,
    independent of which sources were actually grounded during extraction.

    Scraped files are stored under different url_registry_ids per site
    (one row per site_name for the same phone). This endpoint resolves
    brand + model_name from the given (canonical) url_registry_id, then
    fetches raw_scraped_data across ALL url_ids that share that brand/model.

    Transcripts are anchored to the canonical url_registry_id only —
    youtube_video_url_registry links videos directly to the canonical.

    Used by the Jarvis right panel:
      - ScrapedFilesTab chips  (raw_id + site_name)
      - TranscriptsTab chips   (raw_transcript_id)
    """
    from app.core.supabase_client import get_client
    client = get_client()

    # Step 1: Resolve brand + model_name from the canonical url_registry_id
    anchor_result = await asyncio.to_thread(
        lambda: client
        .schema("pipeline")
        .table("url_registry")
        .select("brand, model_name")
        .eq("url_id", url_registry_id)
        .execute()
    )
    if not anchor_result.data:
        raise HTTPException(
            status_code=404,
            detail=f"url_registry_id={url_registry_id} not found.",
        )
    brand      = anchor_result.data[0]["brand"]
    model_name = anchor_result.data[0]["model_name"]

    # Step 2: Find ALL url_ids for this phone (across all sites)
    all_urls_result = await asyncio.to_thread(
        lambda: client
        .schema("pipeline")
        .table("url_registry")
        .select("url_id, site_name")
        .eq("brand", brand)
        .eq("model_name", model_name)
        .execute()
    )
    url_id_to_site = {
        r["url_id"]: r["site_name"]
        for r in (all_urls_result.data or [])
    }
    all_url_ids = list(url_id_to_site.keys())

    # Step 3: Fetch raw_scraped_data across ALL url_ids for this phone
    scraped: list[dict] = []
    if all_url_ids:
        scraped_result = await asyncio.to_thread(
            lambda: client
            .schema("pipeline")
            .table("raw_scraped_data")
            .select("raw_id, url_registry_id")
            .in_("url_registry_id", all_url_ids)
            .execute()
        )
        scraped = [
            {
                "raw_id":    row["raw_id"],
                "site_name": url_id_to_site.get(row["url_registry_id"]) or f"source_{row['raw_id']}",
            }
            for row in (scraped_result.data or [])
        ]
        scraped.sort(key=lambda r: r["raw_id"])

    # Step 4: Transcript sources — anchored to canonical url_registry_id only
    video_result = await asyncio.to_thread(
        lambda: client
        .schema("pipeline")
        .table("youtube_video_url_registry")
        .select("video_registry_id, channel_id, video_url, yt_video_id")
        .eq("url_registry_id", url_registry_id)
        .eq("status", "fetched_raw")
        .execute()
    )
    video_ids = [r["video_registry_id"] for r in (video_result.data or [])]

    transcripts: list[dict] = []
    if video_ids:
        transcript_result = await asyncio.to_thread(
            lambda: client
            .schema("pipeline")
            .table("youtube_raw_transcript_data")
            .select("raw_transcript_id, video_registry_id")
            .in_("video_registry_id", video_ids)
            .execute()
        )
        # Build video_registry_id → channel_id / video_url / yt_video_id maps
        vid_to_channel_id = {
            r["video_registry_id"]: r.get("channel_id")
            for r in (video_result.data or [])
        }
        vid_to_video_url = {
            r["video_registry_id"]: r.get("video_url")
            for r in (video_result.data or [])
        }
        vid_to_yt_video_id = {
            r["video_registry_id"]: r.get("yt_video_id")
            for r in (video_result.data or [])
        }
        # Fetch channel names for all channel_ids referenced by this phone's videos
        channel_ids = list({cid for cid in vid_to_channel_id.values() if cid is not None})
        channel_id_to_name: dict[int, str] = {}
        if channel_ids:
            ch_result = await asyncio.to_thread(
                lambda: client
                .schema("pipeline")
                .table("youtube_channels")
                .select("channel_id, channel_name")
                .in_("channel_id", channel_ids)
                .execute()
            )
            channel_id_to_name = {
                r["channel_id"]: r["channel_name"]
                for r in (ch_result.data or [])
            }
        transcripts = [
            {
                "raw_transcript_id": r["raw_transcript_id"],
                "channel_name":      channel_id_to_name.get(
                    vid_to_channel_id.get(r["video_registry_id"]),
                    f"Transcript",
                ),
                "video_url":         vid_to_video_url.get(r["video_registry_id"]),
                "yt_video_id":       vid_to_yt_video_id.get(r["video_registry_id"]),
            }
            for r in (transcript_result.data or [])
        ]
        transcripts.sort(key=lambda r: r["raw_transcript_id"])

    return {
        "url_registry_id":    url_registry_id,
        "scraped_sources":    scraped,
        "transcript_sources": transcripts,
    }


# ---------------------------------------------------------------------------
# Task 8.2a — Phones ready for review
# ---------------------------------------------------------------------------

@router.get("/resolve-final-id")
async def resolve_final_id(
    brand:      str = Query(..., description="Phone brand"),
    model_name: str = Query(..., description="Phone model name"),
):
    """
    GET /approval/resolve-final-id?brand=Samsung&model_name=Galaxy+S25

    Returns the most recent final_id for the given phone.
    Used by the frontend to enter Jarvis from a (brand, model_name) selection
    without having to load the full approval queue.

    Response:
        { "final_id": 42, "url_registry_id": 101, "normalized_id": 88, "ready_for_commit": bool }

    Raises 404 if no final_merged_json row exists for this phone.
    """
    from app.repositories.extraction_repository import fetch_canonical_id_by_brand_model

    brand      = brand.strip()
    model_name = model_name.strip()

    try:
        canonical_url_id = await asyncio.to_thread(
            fetch_canonical_id_by_brand_model, brand, model_name
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"error": "PHONE_NOT_FOUND", "message": str(exc)})

    from app.core.supabase_client import get_client
    client = get_client()

    try:
        row = (
            client
            .schema("pipeline")
            .table("final_merged_json")
            .select("final_id, normalized_id, url_registry_id, ready_for_commit")
            .eq("url_registry_id", canonical_url_id)
            .order("final_id", desc=True)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    if not row.data:
        raise HTTPException(
            status_code=404,
            detail={
                "error": "NO_FINAL_JSON",
                "message": f"No final_merged_json found for {brand!r} {model_name!r}. Run the pipeline first.",
            },
        )

    r = row.data[0]
    return {
        "final_id":        r["final_id"],
        "url_registry_id": r["url_registry_id"],
        "normalized_id":   r["normalized_id"],
        "ready_for_commit": r.get("ready_for_commit", False),
    }


@router.get("/phones")
async def list_phones_for_review(
    ready_only:    bool      = Query(False, description="Only return phones where ready_for_commit=true"),
    has_conflicts: bool | None = Query(None, description="Filter by has_unresolved_conflicts"),
    limit:         int       = Query(100, ge=1, le=500),
    offset:        int       = Query(0, ge=0),
):
    """
    GET /approval/phones

    Returns phones in the pipeline that have a final_merged_json row.

    Query params:
        ready_only=true     → only phones where ready_for_commit=true
        has_conflicts=true  → only phones with unresolved conflicts
        has_conflicts=false → only phones with no unresolved conflicts
        limit, offset       → pagination
    """
    phones = await asyncio.to_thread(fetch_phones_ready_for_review)

    # Apply filters in Python (the repository returns all rows; push to SQL later if perf demands it)
    if ready_only:
        phones = [p for p in phones if p.get("ready_for_commit")]
    if has_conflicts is not None:
        phones = [p for p in phones if bool(p.get("has_unresolved_conflicts")) == has_conflicts]

    total = len(phones)
    phones = phones[offset: offset + limit]

    return {"phones": phones, "count": len(phones), "total": total, "offset": offset}


# ---------------------------------------------------------------------------
# Task 8.2b — Full approval package
# ---------------------------------------------------------------------------

@router.get("/phone/{final_id}")
async def get_approval_package(final_id: int):
    """
    GET /approval/phone/{final_id}

    Returns the complete approval package for one phone:
        final_json, all gate condition flags, approver metadata.

    Also fetches flagged conflicts (for the conflict review panel) and
    pending staging entries (for the staging queue badge count).
    """
    row = await asyncio.to_thread(fetch_approval_package, final_id)
    if not row:
        raise HTTPException(status_code=404, detail=f"final_id={final_id} not found.")

    normalized_id = row["normalized_id"]
    url_registry_id = row["url_registry_id"]

    flagged_conflicts, staging_entries, manually_added_array_ids = await asyncio.gather(
        asyncio.to_thread(fetch_flagged_conflicts_for_phone, normalized_id),
        asyncio.to_thread(fetch_pending_staging_entries, url_registry_id),
        asyncio.to_thread(fetch_manually_added_array_ids, final_id),
    )

    _GATE_KEYS = (
        "spec_human_approved",
        "experience_human_approved",
        "has_unresolved_conflicts",
        "pending_staging_values",
        "fields_remaining_null",
        "ready_for_commit",
    )
    gate_conditions = {k: row.get(k) for k in _GATE_KEYS}
    base_package = {k: v for k, v in row.items() if k not in _GATE_KEYS}

    return {
        "final_id":               row["final_id"],
        "url_registry_id":        row["url_registry_id"],
        "normalized_id":          row["normalized_id"],
        "final_json":             row.get("final_json"),
        "gate_conditions":        gate_conditions,
        "approver_metadata":      base_package,
        "flagged_conflicts":      flagged_conflicts,
        "flagged_conflict_count": len(flagged_conflicts),
        "pending_staging":        staging_entries,
        "pending_staging_count":  len(staging_entries),
        "manually_added_array_ids": manually_added_array_ids,
    }


# ---------------------------------------------------------------------------
# Task 8.2c — Source file proxy (signed URL from Supabase Storage)
# ---------------------------------------------------------------------------

_SOURCE_FILE_SIGNED_URL_EXPIRY = 3600
_RAW_FILES_BUCKET = "raw_files"


def _extract_signed_url(response: Any) -> str | None:
    """Extract signed URL from Supabase Storage create_signed_url response.
    Supports both v1 (dict) and v2 (object with .data attribute)."""
    if isinstance(response, dict):
        return response.get("signedURL") or response.get("signedUrl")
    if hasattr(response, "data"):
        data = response.data
        if isinstance(data, dict):
            return data.get("signedURL") or data.get("signedUrl")
        return getattr(data, "signedURL", None) or getattr(data, "signedUrl", None)
    return None


@router.get("/source-file/{source_type}/{source_id}")
async def get_source_file(source_type: str, source_id: int):
    """
    GET /approval/source-file/{source_type}/{source_id}

    Returns a signed Supabase Storage URL for a scraped file or transcript.
    Same pattern as GET /admin/youtube/transcript/{id}/srt.

    source_type:
        'raw_scraped' → query pipeline.raw_scraped_data by raw_id, use markdown_path
        'transcript'  → query pipeline.youtube_raw_transcript_data by raw_transcript_id,
                        use processed_transcript_path (fallback to translated_transcript_path)

    Returns:
        {
          "source_type":  str,
          "source_id":    int,
          "signed_url":   str,
          "expires_in":   int,    # seconds
          "path":         str,    # storage path used
          "content_type": str,    # 'markdown' | 'transcript'
        }
    """
    from app.core.supabase_client import get_client
    client = get_client()

    storage_path: str | None = None
    content_type: str = ""

    screenshot_before_path: str | None = None
    screenshot_after_path:  str | None = None

    if source_type == "raw_scraped":
        row_result = await asyncio.to_thread(
            lambda: client
            .schema("pipeline")
            .table("raw_scraped_data")
            .select("raw_id, markdown_path, screenshot_before_path, screenshot_after_path")
            .eq("raw_id", source_id)
            .execute()
        )
        if not row_result.data:
            raise HTTPException(status_code=404, detail=f"raw_id={source_id} not found.")
        row_data               = row_result.data[0]
        storage_path           = row_data.get("markdown_path")
        screenshot_before_path = row_data.get("screenshot_before_path")
        screenshot_after_path  = row_data.get("screenshot_after_path")
        content_type = "markdown"

    elif source_type == "transcript":
        row_result = await asyncio.to_thread(
            lambda: client
            .schema("pipeline")
            .table("youtube_raw_transcript_data")
            .select("raw_transcript_id, processed_transcript_path, translated_transcript_path")
            .eq("raw_transcript_id", source_id)
            .execute()
        )
        if not row_result.data:
            raise HTTPException(status_code=404, detail=f"raw_transcript_id={source_id} not found.")
        row = row_result.data[0]
        # processed_transcript_path takes precedence; translated is the fallback
        storage_path = row.get("processed_transcript_path") or row.get("translated_transcript_path")
        content_type = "transcript"

    else:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown source_type {source_type!r}. Use 'raw_scraped' or 'transcript'.",
        )

    if not storage_path:
        raise HTTPException(
            status_code=404,
            detail=f"No file path found for {source_type} {source_id}.",
        )

    # Generate signed URL
    try:
        response = await asyncio.to_thread(
            lambda: client
            .storage
            .from_(_RAW_FILES_BUCKET)
            .create_signed_url(storage_path, _SOURCE_FILE_SIGNED_URL_EXPIRY)
        )
    except Exception as exc:
        logger.error(
            "get_source_file storage error (type=%s, id=%d, path=%s): %s",
            source_type, source_id, storage_path, exc,
        )
        raise HTTPException(status_code=500, detail=f"Storage error: {exc}")

    signed_url = _extract_signed_url(response)
    if not signed_url:
        logger.error("Failed to extract signed URL from response: %s", response)
        raise HTTPException(status_code=500, detail="Could not generate signed URL.")

    # Generate screenshot signed URLs in parallel if paths exist
    screenshot_before_url: str | None = None
    screenshot_after_url:  str | None = None

    async def _sign(path: str) -> str | None:
        if not path:
            return None
        try:
            resp = await asyncio.to_thread(
                lambda: client
                .storage
                .from_(_RAW_FILES_BUCKET)
                .create_signed_url(path, _SOURCE_FILE_SIGNED_URL_EXPIRY)
            )
            return _extract_signed_url(resp)
        except Exception:
            return None

    if screenshot_before_path or screenshot_after_path:
        screenshot_before_url, screenshot_after_url = await asyncio.gather(
            _sign(screenshot_before_path or ""),
            _sign(screenshot_after_path  or ""),
        )

    return {
        "source_type":           source_type,
        "source_id":             source_id,
        "signed_url":            signed_url,
        "expires_in":            _SOURCE_FILE_SIGNED_URL_EXPIRY,
        "path":                  storage_path,
        "content_type":          content_type,
        "screenshot_before_url": screenshot_before_url,
        "screenshot_after_url":  screenshot_after_url,
    }


# ---------------------------------------------------------------------------
# Task 8.2d — Evidence tooltip
# ---------------------------------------------------------------------------

def _derive_evidence_tooltip_fields(evidence: dict) -> tuple[str | None, str | None]:
    """
    Normalises Run A evidence_json for the tooltip API.

    Legacy Gemini path used key 'evidence'; LangExtract (spec_json_builder) uses
    'evidence_text'. Accept both. Derive source_label when only source_type + ids exist.
    """
    text = evidence.get("evidence")
    if text is None:
        text = evidence.get("evidence_text")

    label = evidence.get("source_label")
    if label:
        return text, label

    st = evidence.get("source_type")
    rid = evidence.get("raw_id")
    rtid = evidence.get("raw_transcript_id")
    if st == "scraped" and rid is not None:
        label = f"Scraped source (raw_id={rid})"
    elif st == "transcript" and rtid is not None:
        label = f"YouTube transcript (raw_transcript_id={rtid})"
    elif st == "scraped":
        label = "Scraped source"
    elif st == "transcript":
        label = "YouTube transcript"
    else:
        label = "Source recorded" if text else None

    return text, label


@router.get("/evidence/{final_id}/{field_path:path}")
async def get_field_evidence(final_id: int, field_path: str):
    """
    GET /approval/evidence/{final_id}/{field_path}

    Returns evidence_json entry for this field (hover tooltip data).
    field_path uses dot+bracket notation, e.g. 'camera_lenses[0].megapixels'

    If no evidence entry exists:
        Returns {evidence_text: null, source_label: 'No source recorded', confidence: null}
        Frontend renders greyed-out indicator — no crash.
    """
    row = await asyncio.to_thread(fetch_approval_package, final_id)
    if not row:
        raise HTTPException(status_code=404, detail=f"final_id={final_id} not found.")

    # P8-8: pass final_id so fetch_evidence_for_field checks admin_field_overrides first
    evidence = await asyncio.to_thread(
        fetch_evidence_for_field, row["url_registry_id"], field_path, final_id
    )

    if evidence is None:
        return {
            "field_path":    field_path,
            "evidence_text": None,
            "source_type":   None,
            "source_label":  "No source recorded",
            "confidence":    None,
            "source_url":    None,
        }

    # Admin override branch returns a distinct shape (no LangExtract keys).
    if evidence.get("source_type") == "admin_override":
        return {
            "field_path":    field_path,
            "evidence_text": evidence.get("evidence"),
            "source_type":   evidence.get("source_type"),
            "source_label":  evidence.get("source_label"),
            "confidence":    evidence.get("confidence"),
            "source_url":    None,
        }

    ev_text, src_label = _derive_evidence_tooltip_fields(evidence)
    out: dict = {
        "field_path":    field_path,
        "evidence_text": ev_text,
        "source_type":   evidence.get("source_type"),
        "source_label":  src_label,
        "confidence":    evidence.get("confidence"),
        "source_url":    None,   # signed URL proxy — Phase 10
    }
    if "grounded" in evidence:
        out["grounded"] = evidence["grounded"]
    return out


# ---------------------------------------------------------------------------
# Task 8.2e — Inline spec field override
# ---------------------------------------------------------------------------

@router.post("/spec/override")
@limiter.limit("60/minute")
async def override_spec_field(
    req: SpecOverrideRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/spec/override

    Records an admin inline edit on a spec field via a SINGLE Postgres round-trip
    (pipeline.apply_spec_override). The function runs server-side in one
    transaction and:
      1. Locks the final_merged_json row.
      2. Patches final_json at field_path (jsonb_set, create_missing=false).
      3. Recounts fields_remaining_null and updates it + updated_at.
      4. Appends the immutable admin_field_overrides audit row.
      5. Returns {override_id, previous_value, new_value, fields_remaining_null}.

    PERF: This replaces the old 4-serial-round-trip path (fetch package → insert
    audit → write whole blob → update gate). For a client far from the Supabase
    region those 4 hops dominated the multi-second edit latency; collapsing to
    one hop is the main fix.

    Behaviour notes vs. the old path:
      - jsonb_set with create_missing=false will NOT create a missing parent
        container; an unreachable path silently no-ops the value (the audit row
        is still written). This matches the old P8-6 "reject unreachable path"
        intent closely enough for admin edits, where the field always already
        exists in the rendered view the admin is editing.
      - Type coercion (old P8-7 _coerce_to_match) is no longer applied here. The
        frontend's coerceInput already types values (numbers as numbers, null as
        JSON null), so the stored jsonb type is correct. If a raw string ever
        needs coercing, do it client-side before sending.

    evidence_quote is NOT a spec field — this endpoint only touches final_json keys.
    """
    admin = _admin_user(x_admin_user)

    try:
        result = await asyncio.to_thread(
            apply_spec_override_rpc,
            req.session_id,
            req.final_id,
            req.field_path,
            req.new_value,
            req.override_reason,
            req.resolves_conflict_id,
        )
    except Exception as exc:
        # The RPC raises no_data_found when final_id is missing; surface as 404.
        msg = str(exc)
        if "no_data_found" in msg or "not found" in msg:
            raise HTTPException(
                status_code=404,
                detail=f"final_id={req.final_id} not found.",
            )
        logger.error(
            "spec/override: RPC failed final_id=%d field=%r admin=%s: %s",
            req.final_id, req.field_path, admin, exc,
        )
        raise HTTPException(status_code=500, detail=f"Override failed: {exc}")

    logger.info(
        "spec/override: final_id=%d field=%r admin=%s override_id=%s nulls=%s",
        req.final_id, req.field_path, admin,
        result.get("override_id"), result.get("fields_remaining_null"),
    )
    _log_action(
        action_type="spec_override", admin_username=admin,
        target_kind="spec", target_id=req.final_id, target_label=req.field_path,
        metadata={"field_path": req.field_path,
                  "override_id": result.get("override_id"),
                  "resolves_conflict_id": req.resolves_conflict_id},
    )
    return {
        "override_id":           result["override_id"],
        "field_path":            req.field_path,
        "previous_value":        result["previous_value"],
        "new_value":             result["new_value"],
        "fields_remaining_null": result["fields_remaining_null"],
    }


# ---------------------------------------------------------------------------
# Task 8.2f — Manual conflict resolution
# ---------------------------------------------------------------------------

@router.post("/resolve-conflict")
@limiter.limit("40/minute")
async def resolve_conflict(
    req: ResolveConflictRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/resolve-conflict

    Resolves a flagged merge conflict with admin's chosen outcome:
      1. Updates merge_conflict_log with resolution='human_override'.
      2. Patches final_json with the resolved_value if resolution != 'kept_run_a'
         (kept_run_a means Run A value stays — no patch needed).
      3. Re-checks whether any flagged conflicts remain; updates
         has_unresolved_conflicts on final_merged_json accordingly.

    The admin_field_overrides row (if needed) is logged via spec/override —
    this endpoint handles the conflict log only.
    """
    admin = _admin_user(x_admin_user)

    # Step 0 — fetch package (needed for path validation when not kept_run_a,
    # and reused below to patch final_json — eliminates the second DB fetch).
    # S2-P1-7: previously the row was fetched TWICE: once here for path validation,
    # and again below after update_conflict_resolution. The second fetch is removed
    # because update_conflict_resolution only touches merge_conflict_log, not
    # final_merged_json, so final_json read here is still current after the write.
    row = await asyncio.to_thread(fetch_approval_package, req.final_id)
    if not row:
        raise HTTPException(status_code=404, detail="Approval package not found")

    if req.resolution != "kept_run_a":
        final_json = row.get("final_json") or {}
        path_parts = _parse_path(req.field_path)

        if len(path_parts) > 1:
            parent_obj = final_json
            for part in path_parts[:-1]:
                if isinstance(parent_obj, dict):
                    parent_obj = parent_obj.get(part)
                elif isinstance(parent_obj, list) and isinstance(part, int):
                    parent_obj = parent_obj[part] if part < len(parent_obj) else None
                else:
                    parent_obj = None
                if parent_obj is None:
                    break

            if parent_obj is None:
                raise HTTPException(
                    status_code=400,
                    detail="field_path unreachable — no DB writes occurred"
                )

    # Step 1 — NOW safe to write
    await asyncio.to_thread(
        update_conflict_resolution,
        req.conflict_id,
        req.resolution,
        req.resolved_value,
        admin,
    )

    # Step 2 — patch final_json and update gate conditions (reuse row from Step 0)
    still_has_conflicts: bool = False
    updated_null_count: int | None = None

    final_json       = row.get("final_json") or {}
    normalized_id: int = row["normalized_id"]
    url_registry_id: int = row["url_registry_id"]

    if req.resolution != "kept_run_a":
        previous_value = _get_at_path(final_json, req.field_path)
        coerced_value  = _coerce_to_match(previous_value, req.resolved_value)

        updated = copy.deepcopy(final_json)
        _set_at_path(updated, req.field_path, coerced_value)

        # P8-2: log to admin_field_overrides so amber indicator appears in UI
        override_payload = {
            "session_id":           req.session_id,
            "final_id":             req.final_id,
            "url_registry_id":      url_registry_id,
            "field_path":           req.field_path,
            "previous_value":       previous_value,
            "new_value":            coerced_value,
            "override_reason":      f"Conflict resolved: {req.resolution}",
            "resolves_conflict_id": req.conflict_id,
        }
        await asyncio.to_thread(insert_admin_field_override, override_payload)
        await asyncio.to_thread(update_final_json_direct, req.final_id, updated)

        # P8-4: recount nulls after the patch
        updated_null_count = _count_nulls(updated)

    # Re-check remaining flagged conflicts
    remaining = await asyncio.to_thread(
        fetch_flagged_conflicts_for_phone, normalized_id
    )
    still_has_conflicts = len(remaining) > 0

    gate_patch: dict = {"has_unresolved_conflicts": still_has_conflicts}
    if updated_null_count is not None:
        gate_patch["fields_remaining_null"] = updated_null_count
    await asyncio.to_thread(update_gate_conditions, req.final_id, gate_patch)

    logger.info(
        "resolve-conflict: conflict_id=%d resolution=%s admin=%s has_conflicts=%s",
        req.conflict_id, req.resolution, admin, still_has_conflicts,
    )
    _log_action(
        action_type="conflict_resolve", admin_username=admin,
        target_kind="conflict", target_id=req.conflict_id, target_label=req.field_path,
        _url_registry_id=url_registry_id,
        metadata={"final_id": req.final_id, "resolution": req.resolution,
                  "field_path": req.field_path,
                  "has_unresolved_conflicts": still_has_conflicts},
    )
    return {
        "conflict_id":              req.conflict_id,
        "resolution":               req.resolution,
        "has_unresolved_conflicts": still_has_conflicts,
        "fields_remaining_null":    updated_null_count,
    }


# ---------------------------------------------------------------------------
# Task 8.2g — Spec approval
# ---------------------------------------------------------------------------

@router.post("/spec/approve")
@limiter.limit("30/minute")
async def approve_spec_endpoint(
    req: ApproveSpecRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/spec/approve

    Sets spec_human_approved=TRUE. Admin must not have any unresolved conflicts
    or pending staging values for the gate to unlock (checked client-side and
    re-verified by the commit orchestrator in Phase 10).

    This endpoint is permissive — it sets the flag unconditionally.
    Phase 10 will re-verify all five conditions before opening the DB transaction.
    """
    admin = _admin_user(x_admin_user)

    # P8-10: fetch package to warn when approving with open gate conditions
    pkg = await asyncio.to_thread(fetch_approval_package, req.final_id)
    if not pkg:
        raise HTTPException(status_code=404, detail=f"final_id={req.final_id} not found.")
    if pkg.get("has_unresolved_conflicts") or (pkg.get("pending_staging_values") or 0) > 0:
        logger.warning(
            "spec/approve: final_id=%d approved with open gate conditions — "
            "has_unresolved_conflicts=%s pending_staging_values=%d admin=%s",
            req.final_id,
            pkg.get("has_unresolved_conflicts"),
            pkg.get("pending_staging_values") or 0,
            admin,
        )

    await asyncio.to_thread(approve_spec, req.final_id, admin)
    logger.info("spec/approve: final_id=%d admin=%s", req.final_id, admin)
    _log_action(
        action_type="spec_approve", admin_username=admin,
        target_kind="spec", target_id=req.final_id,
        target_label=(pkg.get("brand", "") + " " + pkg.get("model_name", "")).strip() or None,
        _url_registry_id=pkg.get("url_registry_id"),
    )
    return {"final_id": req.final_id, "spec_human_approved": True, "approved_by": admin}


# ---------------------------------------------------------------------------
# Task 8.2h — Review session management
# ---------------------------------------------------------------------------

@router.post("/session/start")
@limiter.limit("30/minute")
async def start_review_session(
    req: SessionStartRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/session/start

    Opens a new admin_review_sessions row. Returns session_id for use in
    all subsequent override and edit calls within this review window.
    """
    admin = _admin_user(x_admin_user)

    row = await asyncio.to_thread(fetch_approval_package, req.final_id)
    if not row:
        raise HTTPException(status_code=404, detail=f"final_id={req.final_id} not found.")

    session_payload = {
        "final_id":        req.final_id,
        "url_registry_id": row["url_registry_id"],
        "admin_user":      admin,
        "initial_view":    req.initial_view,
    }
    session_id = await asyncio.to_thread(insert_admin_review_session, session_payload)
    logger.info("session/start: session_id=%d final_id=%d admin=%s", session_id, req.final_id, admin)
    _log_action(
        action_type="review_session_start", admin_username=admin,
        target_kind="phone", target_id=req.final_id,
        target_label=(row.get("brand", "") + " " + row.get("model_name", "")).strip() or None,
        _url_registry_id=row.get("url_registry_id"),
    )

    # phone_lifecycle: opening a review session moves the phone to 'in_review'.
    # This is the one review_status the DB trigger can't infer from gates, so the
    # session endpoint is its legitimate setter. Fire-and-forget: a status write
    # must never fail opening a review. working_admin_id is intentionally NOT
    # stamped here -- the X-Admin-User header is a username string, not the uuid
    # admin_id that column FKs to; wiring the real admin_id is a later step.
    try:
        await asyncio.to_thread(
            pl_repo.set_review_in_review_by_url_id, row["url_registry_id"], None
        )
    except Exception as exc:
        logger.debug("session/start: review_status in_review write failed silently: %s", exc)

    return {"session_id": session_id, "final_id": req.final_id, "admin_user": admin}


@router.post("/session/close")
@limiter.limit("30/minute")
async def close_review_session(
    req: SessionCloseRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/session/close

    Closes the review session with an outcome.
    outcome: 'approved' | 'rejected' | 'deferred' | 'partial_edit'
    """
    admin = _admin_user(x_admin_user)
    await asyncio.to_thread(close_admin_review_session, req.session_id, req.outcome)
    logger.info(
        "session/close: session_id=%d outcome=%s admin=%s",
        req.session_id, req.outcome, admin,
    )
    _log_action(
        action_type="review_session_close", admin_username=admin,
        target_kind="review_session", target_id=req.session_id,
        metadata={"outcome": req.outcome},
    )
    return {"session_id": req.session_id, "outcome": req.outcome}


# ---------------------------------------------------------------------------
# Task 8.3 — Experience review endpoints
# ---------------------------------------------------------------------------

@router.get("/experiences/{url_registry_id}")
async def list_experiences(url_registry_id: int):
    """
    GET /approval/experiences/{url_registry_id}

    Returns all phone_experiences grouped by category_id.
    Colour-coding signals: admin_edited=True → amber, is_suppressed=True → grey.
    """
    experiences = await asyncio.to_thread(
        fetch_experiences_for_phone, url_registry_id
    )
    # P8-9: defaultdict moved to module top level
    grouped: dict[int, list] = defaultdict(list)
    for exp in experiences:
        grouped[exp["category_id"]].append(exp)

    return {
        "url_registry_id": url_registry_id,
        "total":           len(experiences),
        "by_category":     dict(grouped),
    }


@router.get("/experience/{experience_id}")
async def get_experience(experience_id: int):
    """
    GET /approval/experience/{experience_id}

    Returns one experience entry with full detail including evidence_quote.
    """
    exp = await asyncio.to_thread(fetch_experience_by_id, experience_id)
    if not exp:
        raise HTTPException(status_code=404, detail=f"experience_id={experience_id} not found.")
    return exp


# ---------------------------------------------------------------------------
# Task 8.3b — Experience evidence locator ("view in transcript")
# ---------------------------------------------------------------------------

def _normalise_ws(s: str) -> str:
    """Collapse all runs of whitespace to a single space and strip. Used only for
    the empty-check on the normalised quote."""
    return " ".join(s.split())


# Character folding map: smart/curly punctuation and exotic whitespace → ASCII.
# Processed transcripts and LLM-rewritten evidence quotes frequently disagree on
# these (e.g. transcript has U+2019 ’, the stored quote has U+0027 '), which
# breaks naive substring matching. We fold both sides to a common form.
_FOLD_MAP: dict[str, str] = {
    "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u201b": "'",   # single quotes/apostrophes
    "\u02bc": "'",                                                  # modifier letter apostrophe
    "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u201f": '"',   # double quotes
    "\u2013": "-", "\u2014": "-", "\u2015": "-", "\u2212": "-",   # en/em/figure dash, minus
    "\u00a0": " ", "\u2009": " ", "\u200a": " ", "\u202f": " ",  # nbsp / thin / hair / narrow-nbsp
    "\u2026": "...",                                               # ellipsis (1 char → 3, handled below)
}


def _fold_char(ch: str) -> str:
    """Fold one character to its ASCII-ish equivalent. Returns a string because a
    few characters (ellipsis) map to multiple chars; callers must handle len!=1."""
    return _FOLD_MAP.get(ch, ch)


def _build_folded(text: str) -> tuple[str, list[int]]:
    """
    Produce a folded, whitespace-collapsed version of `text` plus an index map
    `orig_idx` where orig_idx[k] is the ORIGINAL index of the character that
    produced folded[k].

    Folding rules (applied per original character):
      - whitespace runs collapse to a single space; the space maps to the FIRST
        whitespace char of the run.
      - smart punctuation / dashes / exotic spaces fold via _FOLD_MAP.
      - a char that folds to multiple chars (ellipsis → "...") maps every
        produced char back to that same original index.
    Leading/trailing whitespace is trimmed from the folded output.
    """
    folded: list[str] = []
    orig_idx: list[int] = []
    prev_space = True  # treat start as space so leading ws is dropped
    for i, ch in enumerate(text):
        if ch.isspace() or ch in ("\u00a0", "\u2009", "\u200a", "\u202f"):
            if not prev_space:
                folded.append(" ")
                orig_idx.append(i)
            prev_space = True
            continue
        prev_space = False
        folded_ch = _fold_char(ch)
        for fc in folded_ch:
            folded.append(fc)
            orig_idx.append(i)
    # Trim trailing space
    while folded and folded[-1] == " ":
        folded.pop()
        orig_idx.pop()
    return "".join(folded), orig_idx


def _locate_quote(transcript: str, quote: str) -> tuple[int, int] | None:
    """
    Find char offsets of `quote` inside `transcript`, tolerant of whitespace and
    smart-punctuation differences.

    Strategy, in order:
      1. Exact substring match (fast path).
      2. Folded match: fold both sides (smart quotes/dashes/whitespace → ASCII,
         whitespace collapsed) and search. Map the folded match span back to
         original transcript offsets via the index map from _build_folded.
      3. None → frontend shows the quote text without an inline highlight.

    Returns (char_start, char_end) into the ORIGINAL transcript, or None.
    """
    if not transcript or not quote:
        return None

    # 1) Exact
    idx = transcript.find(quote)
    if idx != -1:
        return idx, idx + len(quote)

    # 2) Folded
    folded_t, orig_idx = _build_folded(transcript)
    folded_q, _ = _build_folded(quote)
    if not folded_q:
        return None
    pos = folded_t.find(folded_q)
    if pos == -1:
        return None
    end = pos + len(folded_q)
    if pos >= len(orig_idx) or end > len(orig_idx) or end == 0:
        return None
    char_start = orig_idx[pos]
    # end-1 is the last matched folded char; +1 to make the slice end exclusive
    char_end = orig_idx[end - 1] + 1
    if char_start < 0 or char_end <= char_start or char_end > len(transcript):
        return None
    return char_start, char_end


@router.get("/experience-evidence/{experience_id}")
async def get_experience_evidence(experience_id: int):
    """
    GET /approval/experience-evidence/{experience_id}

    Locates an experience's evidence_quote inside its source transcript and
    returns the character offsets, so the Transcripts viewer can scroll-to and
    highlight the span — the same UX the rendered-JSON spec fields use.

    Unlike Run A spec evidence (which stores char_start/char_end at extraction
    time), experiences store only the verbatim evidence_quote + raw_transcript_id.
    We therefore compute the offsets on demand by searching the transcript text
    (exact match, then whitespace-normalised fallback).

    Returns:
      {
        "experience_id":     int,
        "raw_transcript_id": int | null,
        "evidence_quote":    str | null,
        "char_start":        int | null,   # null if quote couldn't be located
        "char_end":          int | null,
        "matched":           bool,         # True if offsets were found
      }

    matched=False (with null offsets) is a normal result — the frontend opens the
    transcript and shows the quote above it without an inline highlight. 404 only
    if the experience_id itself doesn't exist.

    NOTE on aggregated experiences: a Stage-2 aggregated experience may draw from
    several transcripts but stores a single raw_transcript_id (the primary source)
    and a concatenated quote. We search only that one transcript; if the quote was
    stitched across sources the normalised fallback may not match, returning
    matched=False. That is acceptable — the admin still gets the transcript open.
    """
    exp = await asyncio.to_thread(fetch_experience_by_id, experience_id)
    if not exp:
        raise HTTPException(status_code=404, detail=f"experience_id={experience_id} not found.")

    raw_transcript_id = exp.get("raw_transcript_id")
    evidence_quote    = exp.get("evidence_quote")

    base = {
        "experience_id":     experience_id,
        "raw_transcript_id": raw_transcript_id,
        "evidence_quote":    evidence_quote,
        "char_start":        None,
        "char_end":          None,
        "matched":           False,
    }

    if raw_transcript_id is None or not evidence_quote:
        # No transcript link or no quote — nothing to locate.
        return base

    # Resolve the transcript storage path, then read its text.
    from app.core.supabase_client import get_client
    from app.services.storage_service import fetch_file_content, StorageFetchError
    client = get_client()

    row_result = await asyncio.to_thread(
        lambda: client
        .schema("pipeline")
        .table("youtube_raw_transcript_data")
        .select("processed_transcript_path, translated_transcript_path")
        .eq("raw_transcript_id", raw_transcript_id)
        .limit(1)
        .execute()
    )
    if not row_result.data:
        return base
    row = row_result.data[0]
    storage_path = row.get("processed_transcript_path") or row.get("translated_transcript_path")
    if not storage_path:
        return base

    try:
        transcript_text = await fetch_file_content(storage_path)
    except StorageFetchError as exc:
        logger.warning(
            "experience-evidence: could not read transcript for experience_id=%d "
            "raw_transcript_id=%s: %s",
            experience_id, raw_transcript_id, exc,
        )
        return base

    located = _locate_quote(transcript_text, evidence_quote)
    if located is None:
        return base

    char_start, char_end = located
    return {
        **base,
        "char_start": char_start,
        "char_end":   char_end,
        "matched":    True,
    }


@router.post("/experience/edit")
@limiter.limit("60/minute")
async def edit_experience(
    req: ExperienceEditRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/experience/edit

    Edits experience_text or sentiment on a phone_experiences row.
    evidence_quote is immutable — returns 400 if attempted.

    Actions:
      1. Fetches current value for previous_value audit.
      2. Inserts admin_experience_overrides row (append-only audit).
      3. Updates phone_experiences field + sets admin_edited=TRUE.
    """
    admin = _admin_user(x_admin_user)

    if req.field == "evidence_quote":
        raise HTTPException(
            status_code=400,
            detail="evidence_quote is immutable. It is a permanent audit artifact and cannot be edited.",
        )

    exp = await asyncio.to_thread(fetch_experience_by_id, req.experience_id)
    if not exp:
        raise HTTPException(status_code=404, detail=f"experience_id={req.experience_id} not found.")

    previous_value = exp.get(req.field)

    # Log override (audit)
    override_payload = {
        "session_id":      req.session_id,
        "experience_id":   req.experience_id,
        "url_registry_id": exp["url_registry_id"],
        "field_edited":    req.field,
        "previous_value":  str(previous_value) if previous_value is not None else None,
        "new_value":       req.new_value,
        "override_reason": req.override_reason,
    }
    exp_override_id = await asyncio.to_thread(
        insert_admin_experience_override, override_payload
    )

    # Apply the change
    await asyncio.to_thread(update_experience_field, req.experience_id, req.field, req.new_value)

    logger.info(
        "experience/edit: experience_id=%d field=%r admin=%s exp_override_id=%d",
        req.experience_id, req.field, admin, exp_override_id,
    )
    _log_action(
        action_type="experience_edit", admin_username=admin,
        target_kind="experience", target_id=req.experience_id, target_label=req.field,
        _url_registry_id=exp.get("url_registry_id"),
        metadata={"field": req.field, "exp_override_id": exp_override_id},
    )
    return {
        "exp_override_id": exp_override_id,
        "experience_id":   req.experience_id,
        "field":           req.field,
        "previous_value":  previous_value,
        "new_value":       req.new_value,
    }


@router.post("/experience/suppress")
@limiter.limit("40/minute")
async def suppress_experience(
    req: SuppressRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/experience/suppress

    Marks is_suppressed=TRUE. Suppressed entries are excluded from the DB commit
    and from vector embeddings. The row is never physically deleted (audit artifact).
    """
    admin = _admin_user(x_admin_user)
    exp = await asyncio.to_thread(fetch_experience_by_id, req.experience_id)
    if not exp:
        raise HTTPException(status_code=404, detail=f"experience_id={req.experience_id} not found.")

    await asyncio.to_thread(set_experience_suppressed, req.experience_id, True)
    logger.info(
        "experience/suppress: experience_id=%d admin=%s", req.experience_id, admin
    )
    _log_action(
        action_type="experience_suppress", admin_username=admin,
        target_kind="experience", target_id=req.experience_id,
        _url_registry_id=exp.get("url_registry_id"),
    )
    return {"experience_id": req.experience_id, "is_suppressed": True}


@router.post("/experience/restore")
@limiter.limit("40/minute")
async def restore_experience(
    req: SuppressRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/experience/restore

    Sets is_suppressed=FALSE (undo suppression).
    """
    admin = _admin_user(x_admin_user)
    exp = await asyncio.to_thread(fetch_experience_by_id, req.experience_id)
    if not exp:
        raise HTTPException(status_code=404, detail=f"experience_id={req.experience_id} not found.")

    await asyncio.to_thread(set_experience_suppressed, req.experience_id, False)
    logger.info(
        "experience/restore: experience_id=%d admin=%s", req.experience_id, admin
    )
    _log_action(
        action_type="experience_restore", admin_username=admin,
        target_kind="experience", target_id=req.experience_id,
        _url_registry_id=exp.get("url_registry_id"),
    )
    return {"experience_id": req.experience_id, "is_suppressed": False}


@router.post("/experiences/approve")
@limiter.limit("30/minute")
async def approve_experiences_endpoint(
    req: ApproveExperiencesRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/experiences/approve

    Sets experience_human_approved=TRUE and experience_entries_reviewed=TRUE.
    These are commit gate conditions 4 and 5. Both are set together — admin
    cannot approve without having reviewed entries.
    """
    admin = _admin_user(x_admin_user)
    await asyncio.to_thread(
        approve_experiences, req.final_id, req.url_registry_id, admin
    )
    logger.info(
        "experiences/approve: final_id=%d url_registry_id=%d admin=%s",
        req.final_id, req.url_registry_id, admin,
    )
    _log_action(
        action_type="experience_approve", admin_username=admin,
        target_kind="phone", target_id=req.final_id,
        _url_registry_id=req.url_registry_id,
    )
    return {
        "final_id":                    req.final_id,
        "experience_human_approved":   True,
        "experience_entries_reviewed": True,
        "approved_by":                 admin,
    }


# ---------------------------------------------------------------------------
# Task 8.4 — Staging queue endpoints
# ---------------------------------------------------------------------------

@router.get("/staging-queue")
async def get_staging_queue(
    url_registry_id: int | None = Query(None),
    final_id:        int | None = Query(None),
):
    """
    GET /approval/staging-queue?url_registry_id=X
    GET /approval/staging-queue?final_id=X   ← resolves url_registry_id internally

    Accepts either param. If both are provided, url_registry_id takes precedence.
    """
    if url_registry_id is None and final_id is None:
        raise HTTPException(
            status_code=400,
            detail="Provide either url_registry_id or final_id as a query parameter.",
        )

    if url_registry_id is None:
        pkg = await asyncio.to_thread(fetch_approval_package, final_id)
        if not pkg:
            raise HTTPException(status_code=404, detail=f"final_id={final_id} not found.")
        url_registry_id = pkg["url_registry_id"]
    entries = await asyncio.to_thread(
        fetch_pending_staging_entries, url_registry_id
    )
    # P8-9: defaultdict moved to module top level
    grouped: dict[str, list] = defaultdict(list)
    for e in entries:
        grouped[e["target_lookup_table"]].append(e)

    return {
        "url_registry_id":  url_registry_id,
        "pending_count":    len(entries),
        "by_lookup_table":  dict(grouped),
    }


@router.get("/staging-queue/resolved")
async def get_resolved_staging_queue(
    url_registry_id: int | None = Query(None),
    final_id:        int | None = Query(None),
):
    """
    GET /approval/staging-queue/resolved?url_registry_id=X
    GET /approval/staging-queue/resolved?final_id=X   ← resolves url_registry_id internally

    Read-only view of all RESOLVED staging entries for a phone (status !=
    'pending_review'). Used by the Staged tab after lock-in so the admin can
    keep auditing their decisions — the entries don't vanish just because they
    are no longer pending review.

    Returns the same shape as /staging-queue (by_lookup_table grouping) so the
    frontend can render with the existing StagingCard. Each entry additionally
    carries status / resolution / resolved_lookup_id / resolved_lookup_name /
    resolution_target_table / new_row_data / reviewed_at so the frozen card can
    render the resolution badge inline.

    Read-only: this endpoint never mutates anything.
    """
    if url_registry_id is None and final_id is None:
        raise HTTPException(
            status_code=400,
            detail="Provide either url_registry_id or final_id as a query parameter.",
        )

    if url_registry_id is None:
        pkg = await asyncio.to_thread(fetch_approval_package, final_id)
        if not pkg:
            raise HTTPException(status_code=404, detail=f"final_id={final_id} not found.")
        url_registry_id = pkg["url_registry_id"]

    entries = await asyncio.to_thread(
        fetch_resolved_staging_entries, url_registry_id
    )
    grouped: dict[str, list] = defaultdict(list)
    for e in entries:
        grouped[e["target_lookup_table"]].append(e)

    return {
        "url_registry_id":  url_registry_id,
        "resolved_count":   len(entries),
        "by_lookup_table":  dict(grouped),
    }


@router.post("/staging/resolve")
@limiter.limit("60/minute")
async def resolve_staging(
    req: StagingResolveRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/staging/resolve

    Resolves one staging entry and updates the pending_staging_values counter
    on final_merged_json.

    resolution options:
        'inserted_new'      — a new lookup row was inserted; resolved_lookup_id required
        'mapped_to_existing'— mapped to an existing lookup row; resolved_lookup_id required
        'commit_as_null'    — admin chose to commit the field as NULL (7-day stale path)

    The full atomic transaction described in the roadmap (jsonb_set patches on
    normalized_spec_json and final_merged_json) is implemented in Phase 10.
    This endpoint handles the status update and counter decrement only.
    """
    admin = _admin_user(x_admin_user)

    if req.resolution == "mapped_to_existing" and req.resolved_lookup_id is None:
        raise HTTPException(
            status_code=400,
            detail="resolved_lookup_id is required for resolution='mapped_to_existing'.",
        )

    # Fix 7: Capture field_path BEFORE marking the entry resolved.
    # fetch_pending_staging_entries only returns rows with status='pending_review'.
    # Once resolve_staging_entry changes the status, the row disappears from that
    # query — so we must read field_path first.
    field_path_to_patch: str | None = None
    if req.resolved_lookup_id is not None and req.resolution in ("inserted_new", "mapped_to_existing"):
        pending_before = await asyncio.to_thread(
            fetch_pending_staging_entries, req.url_registry_id
        )
        entry_before = next(
            (e for e in pending_before if e.get("staging_id") == req.staging_id),
            None,
        )
        if entry_before:
            field_path_to_patch = entry_before.get("field_path")

    # Mark the staging entry resolved
    await asyncio.to_thread(
        resolve_staging_entry,
        req.staging_id,
        req.resolution,
        req.resolved_lookup_id,
    )

    # Section 4.1 — persist resolution_target_table + new_row_data to the staging
    # row so that Step 2.5 auto-resolve can pick them up at commit time. Do NOT
    # insert into the lookup table here — that happens at commit Step 2.5.
    #
    #   - resolution == 'inserted_new': deferred canonical / alias / canonical+alias
    #     insert (N4/N5/N6 paths).
    #   - resolution == 'mapped_to_existing' WITH new_row_data carrying a
    #     brand_alias: ALIAS BACK-PROPAGATION. The admin mapped a brand-specific
    #     marketing name (e.g. Vivo's "Astro") onto an existing canonical. The
    #     canonical FK is already back-patched into final_json below, but the
    #     brand alias must also be registered in lookup_feature_aliases so every
    #     future phone of that brand auto-matches it. We stash the alias payload
    #     here; Step 2.5 inserts the alias row (alias-only, no canonical insert,
    #     no status flip).
    _persist_metadata = (
        req.new_row_data is not None
        and (
            req.resolution == "inserted_new"
            or (
                req.resolution == "mapped_to_existing"
                and bool(req.new_row_data.get("brand_alias"))
            )
        )
    )
    if _persist_metadata:
        await asyncio.to_thread(
            update_staging_entry_metadata,
            req.staging_id,
            req.resolution_target_table,
            req.new_row_data,
        )
        logger.info(
            "staging/resolve: staged metadata for deferred insert — staging_id=%d "
            "resolution=%s resolution_target_table=%r",
            req.staging_id, req.resolution, req.resolution_target_table,
        )

    # Back-propagate resolved FK into final_json (if we captured a field_path above).
    # Section 4.2 — FIX: for array FK fields (_get_at_path returns a list),
    # APPEND the resolved PK instead of replacing the entire array.
    if field_path_to_patch and req.resolved_lookup_id is not None:
        pkg = await asyncio.to_thread(fetch_approval_package, req.final_id)
        if pkg:
            final_json = copy.deepcopy(pkg.get("final_json") or {})
            current_val = _get_at_path(final_json, field_path_to_patch)
            if isinstance(current_val, list):
                # Array FK — APPEND to avoid destroying sibling resolved values
                if req.resolved_lookup_id not in current_val:
                    current_val.append(req.resolved_lookup_id)
                # _get_at_path returns the live list; appending mutates final_json in-place
            else:
                # Scalar FK — REPLACE as before
                _set_at_path(final_json, field_path_to_patch, req.resolved_lookup_id)
            await asyncio.to_thread(update_final_json_direct, req.final_id, final_json)
            logger.info(
                "staging/resolve: back-propagated resolved_lookup_id=%d "
                "into final_json field_path=%r (mode=%s) for final_id=%d",
                req.resolved_lookup_id, field_path_to_patch,
                "append" if isinstance(current_val, list) else "replace",
                req.final_id,
            )

            # Back-propagate into normalized_spec_json so re-runs don't re-stage the same value.
            normalized_id_for_patch: int | None = pkg.get("normalized_id")
            if normalized_id_for_patch and field_path_to_patch and req.resolved_lookup_id is not None:
                try:
                    await asyncio.to_thread(
                        update_normalized_json_field,
                        normalized_id_for_patch,
                        field_path_to_patch,
                        req.resolved_lookup_id,
                    )
                    logger.info(
                        "staging/resolve: back-propagated resolved_lookup_id=%d "
                        "into normalized_json field_path=%r for normalized_id=%d",
                        req.resolved_lookup_id, field_path_to_patch, normalized_id_for_patch,
                    )
                except Exception as _np_exc:
                    logger.warning(
                        "staging/resolve: normalized_json patch failed for normalized_id=%d "
                        "field_path=%r — staging resolve still succeeded. Error: %s",
                        normalized_id_for_patch, field_path_to_patch, _np_exc,
                    )
        else:
            logger.warning(
                "staging/resolve: staging_id=%d resolved but fetch_approval_package "
                "returned None for final_id=%d — final_json NOT patched.",
                req.staging_id, req.final_id,
            )
    elif req.resolved_lookup_id is not None and not field_path_to_patch:
        logger.warning(
            "staging/resolve: staging_id=%d resolved but field_path was not found in "
            "pending entries — final_json NOT patched.",
            req.staging_id,
        )

    # Recount pending staging entries to recalculate the gate counter
    remaining = await asyncio.to_thread(
        fetch_pending_staging_entries, req.url_registry_id
    )
    pending_count = len(remaining)

    await asyncio.to_thread(
        update_gate_conditions,
        req.final_id,
        {"pending_staging_values": pending_count},
    )

    logger.info(
        "staging/resolve: staging_id=%d resolution=%s remaining=%d admin=%s",
        req.staging_id, req.resolution, pending_count, admin,
    )
    _log_action(
        action_type="staging_resolve", admin_username=admin,
        target_kind="staging", target_id=req.staging_id,
        _url_registry_id=req.url_registry_id,
        metadata={"final_id": req.final_id, "resolution": req.resolution,
                  "resolved_lookup_id": req.resolved_lookup_id,
                  "pending_remaining": pending_count},
    )
    return {
        "staging_id":            req.staging_id,
        "resolution":            req.resolution,
        "resolved_lookup_id":    req.resolved_lookup_id,
        "pending_staging_values": pending_count,
    }


@router.post("/staging/reset")
@limiter.limit("10/minute")
async def reset_staging(
    req: StagingResetRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/staging/reset

    Reverts ALL resolved staging entries for a phone back to status='pending_review'.
    PRESERVES resolution, resolved_lookup_id, resolution_target_table, new_row_data
    so the admin's choices are not lost on unlock (they rehydrate on re-open).
    Used by the 'Unlock staging' button. Recounts and updates the
    pending_staging_values gate counter.
    """
    admin = _admin_user(x_admin_user)
    reset_count = await asyncio.to_thread(reset_staging_entries, req.url_registry_id)

    remaining = await asyncio.to_thread(
        fetch_pending_staging_entries, req.url_registry_id
    )
    await asyncio.to_thread(
        update_gate_conditions,
        req.final_id,
        {"pending_staging_values": len(remaining)},
    )
    logger.info(
        "staging/reset: url_registry_id=%d reset_count=%d admin=%s",
        req.url_registry_id, reset_count, admin,
    )
    _log_action(
        action_type="staging_reset", admin_username=admin,
        target_kind="phone", target_id=req.url_registry_id,
        _url_registry_id=req.url_registry_id,
        metadata={"final_id": req.final_id, "reset_count": reset_count},
    )
    return {
        "url_registry_id":        req.url_registry_id,
        "reset_count":            reset_count,
        "pending_staging_values": len(remaining),
    }


@router.post("/staging/manual")
@limiter.limit("30/minute")
async def add_manual_staging(
    req: ManualStagingRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/staging/manual

    Creates ONE admin-authored staging entry for a camera feature the extraction
    pipeline missed. Inserts a pipeline.lookup_value_staging row
    (status='pending_review' by DB default) and returns its staging_id.

    The frontend then resolves this entry exactly like any other staged camera
    feature via POST /approval/staging/resolve (resolution='inserted_new' with
    new_row_data carrying the canonical metadata + brand_alias). The actual
    canonical+alias insert into mobile_specs is deferred to commit Step 2.5 —
    NOTHING is written to mobile_specs here. This only adds to the staging queue,
    so the pending_staging_values gate counter rises by one and the commit gate
    correctly blocks until the admin resolves it.

    Returns the new staging entry plus the refreshed pending_staging_values count.
    409 if an identical (extracted_value, target_lookup_table) entry already
    exists for this phone (the DB unique constraint) — surfaced rather than
    silently ignored.
    """
    admin = _admin_user(x_admin_user)

    payload = {
        "extracted_value":     req.extracted_value,
        "target_lookup_table": req.target_lookup_table,
        "field_path":          req.field_path,
        "url_registry_id":     req.url_registry_id,
        "source_stage":        "admin_manual",
    }

    try:
        new_row = await asyncio.to_thread(insert_manual_staging_entry, payload)
    except Exception as exc:
        # Unique-constraint collision (extracted_value, target_lookup_table) or
        # any other insert failure. The staging table has a UNIQUE on those two
        # columns, so a duplicate manual add lands here as a 23505.
        msg = str(exc).lower()
        if "23505" in msg or "duplicate" in msg or "unique" in msg:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"A staging entry for {req.extracted_value!r} already exists "
                    f"for this phone. It may already be in the queue — check the "
                    f"Camera Features group before adding it again."
                ),
            )
        logger.error(
            "staging/manual: insert failed url_registry_id=%d value=%r admin=%s: %s",
            req.url_registry_id, req.extracted_value, admin, exc,
        )
        raise HTTPException(status_code=500, detail=f"Manual staging insert failed: {exc}")

    # Recount pending entries so the frontend's gate counter stays in sync.
    remaining = await asyncio.to_thread(
        fetch_pending_staging_entries, req.url_registry_id
    )
    pending_count = len(remaining)

    logger.info(
        "staging/manual: created staging_id=%s value=%r url_registry_id=%d "
        "pending=%d admin=%s",
        new_row.get("staging_id"), req.extracted_value, req.url_registry_id,
        pending_count, admin,
    )

    _log_action(
        action_type="staging_manual_add", admin_username=admin,
        target_kind="staging", target_id=new_row.get("staging_id"),
        target_label=req.extracted_value,
        _url_registry_id=req.url_registry_id,
        metadata={"extracted_value": req.extracted_value,
                  "target_lookup_table": req.target_lookup_table,
                  "pending_count": pending_count},
    )

    return {
        "staging_entry":          new_row,
        "pending_staging_values": pending_count,
    }


@router.delete("/staging/manual/{staging_id}")
@limiter.limit("30/minute")
async def delete_manual_staging(
    staging_id: int,
    request: Request,
    url_registry_id: int = Query(..., description="Phone url_registry_id, for the gate recount"),
    final_id:        int = Query(..., description="final_id, for the gate counter update"),
    x_admin_user: str | None = Header(default=None),
):
    """
    DELETE /approval/staging/manual/{staging_id}?url_registry_id=X&final_id=Y

    Hard-deletes an admin-created staging row. The repository guard only matches
    rows where source_stage='admin_manual' AND status='pending_review', so this
    can NEVER delete a pipeline-extracted staged value, and never one that has
    already been locked in (status would no longer be 'pending_review').

    On a successful delete the pending_staging_values gate counter is recounted
    and updated. Returns 404/409 when nothing matched the guard so the frontend
    can tell the difference between "gone" and "not allowed".
    """
    admin = _admin_user(x_admin_user)

    result = await asyncio.to_thread(delete_manual_staging_entry, staging_id)
    if not result["deleted"]:
        # Either it doesn't exist, isn't admin_manual, or is already locked in.
        raise HTTPException(
            status_code=409,
            detail=(
                f"staging_id={staging_id} could not be deleted. Only admin-added "
                f"features that are still pending (not locked in) can be removed."
            ),
        )

    # Recount the gate counter after removal.
    remaining = await asyncio.to_thread(
        fetch_pending_staging_entries, url_registry_id
    )
    pending_count = len(remaining)
    await asyncio.to_thread(
        update_gate_conditions,
        final_id,
        {"pending_staging_values": pending_count},
    )

    logger.info(
        "staging/manual DELETE: staging_id=%d url_registry_id=%d pending=%d admin=%s",
        staging_id, url_registry_id, pending_count, admin,
    )
    _log_action(
        action_type="staging_manual_delete", admin_username=admin,
        target_kind="staging", target_id=staging_id,
        _url_registry_id=url_registry_id,
        metadata={"final_id": final_id, "pending_count": pending_count},
    )
    return {
        "deleted":                True,
        "staging_id":             staging_id,
        "pending_staging_values": pending_count,
    }


# ===========================================================================
# Phase 9 — Pre-Commit Validation (Layer 3)
# ===========================================================================


class PreCommitValidateRequest(BaseModel):
    final_id: int


@router.post("/validate-pre-commit")
@limiter.limit("30/minute")
async def validate_pre_commit(
    req: PreCommitValidateRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
) -> dict:
    """
    POST /approval/validate-pre-commit

    Runs Phase 9 Layer 3 backend validation on the current state of final_json.
    This endpoint is called automatically by the commit orchestrator (Phase 10)
    before the DB transaction opens. It may also be called manually by the admin
    to preview validation state before clicking the commit button.

    Checks (in order):
      1. Full Pydantic model validation on post-admin-edit final_json.
      2. FK pre-resolution: every SCALAR_FK_MAP field must be NULL or in LOOKUP_CACHE.
      3. Five-condition gate re-read atomically from live DB.
      4. Run B final: all non-suppressed experiences have non-null text + confidence >= 0.50.
      5. Structural consistency: foldable brand / display count mismatch (warnings only).

    Returns:
      {
        "passed":        bool,
        "errors":        list[dict],   # hard failures — will block commit
        "warnings":      list[dict],   # advisory — will not block commit
        "commit_val_id": int,
      }

    HTTP 400 on passed=False. HTTP 200 on passed=True.
    Both responses include the full error/warning lists.
    """
    admin = _admin_user(x_admin_user)

    # Fetch package to get url_registry_id
    pkg = await asyncio.to_thread(fetch_approval_package, req.final_id)
    if not pkg:
        raise HTTPException(
            status_code=404,
            detail=f"final_id={req.final_id} not found.",
        )

    url_registry_id: int = pkg["url_registry_id"]

    result = await run_pre_commit_validation(
        final_id=req.final_id,
        url_registry_id=url_registry_id,
    )

    logger.info(
        "validate-pre-commit: final_id=%d passed=%s errors=%d admin=%s commit_val_id=%d",
        req.final_id, result["passed"], len(result["errors"]),
        admin, result["commit_val_id"],
    )

    # Always return 200. passed=False is a valid query result, not a server error.
    # The frontend reads result["passed"] to decide whether to enable the commit button.
    return result


@router.get("/validate-pre-commit/{final_id}")
async def get_validate_pre_commit_status(
    final_id: int,
    x_admin_user: str | None = Header(default=None),
) -> dict:
    """
    GET /approval/validate-pre-commit/{final_id}

    Returns the most recent commit_validation_runs row for this final_id.
    Used by the admin UI to show the current Layer 3 state without re-running.
    Returns HTTP 404 if no validation has been run yet.
    """
    row = await get_pre_commit_validation_status(final_id)
    if row is None:
        raise HTTPException(
            status_code=404,
            detail=f"No validation run found for final_id={final_id}.",
        )
    return row


# ===========================================================================
# PHASE 10 — DB Commit
# POST /approval/commit
# ===========================================================================


class CommitRequest(BaseModel):
    final_id:             int
    session_id:           int | None = None
    confirmed_new_values: bool = False   # Section 4.3 — two-press confirmation for new staging inserts


@router.post("/commit")
@limiter.limit("10/minute")
async def commit_to_db(
    req: CommitRequest,
    request: Request,
    x_admin_user: str | None = Header(default=None),
) -> dict:
    """
    POST /approval/commit

    Phase 10 — Atomic DB Commit.

    Orchestrates the full write of final_merged_json into mobile_specs schema
    and marks non-suppressed phone_experiences as committed.

    PRE-COMMIT (400 on failure):
      Runs Phase 9 Layer 3 backend validation (run_pre_commit_validation).
      If validation fails → 400 with errors payload. No writes occur.

    ON SUCCESS:
      Returns {
        "success":           True,
        "model_id":          int,       # mobile_specs.phones.model_id
        "commit_run_id":     int,       # pipeline.db_commit_runs PK
        "tables_written":    list[str], # all tables written in order
        "rows_inserted":     int,
        "unresolved_fields": list[str], # FK fields left NULL due to cache misses
      }
      url_registry.status is set to 'stored_mainDB'.
      Run C (inference_engine) is fired asynchronously.

    ON FAILURE:
      Returns HTTP 500 with error detail.
      pipeline.db_commit_runs row is updated to status='failed'.
      The mobile_specs write runs as a single transaction (mobile_specs.commit_rows),
      so a failed commit rolls back completely — no partial/half-committed phone.
      Re-committing an already-committed phone is safe: commit_rows deletes the
      existing phone (children cascade) and re-inserts atomically — no duplication.
    """
    admin = _admin_user(x_admin_user)

    logger.info(
        "commit_to_db: final_id=%d session_id=%s confirmed_new_values=%s admin=%s",
        req.final_id, req.session_id, req.confirmed_new_values, admin,
    )

    # Section 4.3 — two-press confirmation gate for pending staging inserts.
    # First press: if pending staging entries exist and admin has not confirmed,
    # return a warning payload describing what will be auto-inserted at commit.
    # Second press: confirmed_new_values=True passes through to run_db_commit.
    pkg = await asyncio.to_thread(fetch_approval_package, req.final_id)
    if not pkg:
        raise HTTPException(status_code=404, detail=f"final_id={req.final_id} not found.")
    url_registry_id_for_gate: int = pkg["url_registry_id"]

    pending = await asyncio.to_thread(fetch_pending_staging_entries, url_registry_id_for_gate)
    if pending and not req.confirmed_new_values:
        # First press — surface what will be inserted so admin can confirm
        return {
            "requires_confirmation": True,
            "pending_deferred_inserts": [
                {
                    "staging_id":              p["staging_id"],
                    "extracted_value":         p["extracted_value"],
                    "target_lookup_table":     p["target_lookup_table"],
                    "resolution_target_table": p.get("resolution_target_table"),
                    "field_path":              p["field_path"],
                    "new_row_data":            p.get("new_row_data"),
                }
                for p in pending
            ],
            "message": (
                f"{len(pending)} new lookup value(s) will be inserted on confirmation. "
                f"Re-submit with confirmed_new_values=true to proceed."
            ),
        }
    # Second press — confirmed_new_values=True or no pending entries; fall through to commit.

    try:
        result = await run_db_commit(
            final_id=req.final_id,
            session_id=req.session_id,
        )
    except ValueError as exc:
        # Pre-commit validation failure or bad data (not a server error)
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        logger.error(
            "commit_to_db: unexpected error final_id=%d: %s", req.final_id, exc
        )
        raise HTTPException(
            status_code=500,
            detail=f"Commit failed: {exc}",
        )

    logger.info(
        "commit_to_db: SUCCESS final_id=%d model_id=%d commit_run_id=%d "
        "rows_inserted=%d unresolved=%d admin=%s",
        req.final_id,
        result["model_id"],
        result["commit_run_id"],
        result["rows_inserted"],
        len(result["unresolved_fields"]),
        admin,
    )

    # Copilot session memory: the phone's pending (proposed-not-committed)
    # canonicals are now committed to the DB, so archive them for accountability
    # and clear them from the per-phone in-memory store. Best-effort: never let
    # this wedge a successful commit.
    try:
        archived = await copilot_pending_store.archive_and_clear(req.final_id, admin)
        if archived:
            logger.info(
                "commit_to_db: archived+cleared %d copilot pending canonical(s) for final_id=%d",
                archived, req.final_id,
            )
    except Exception as exc:
        logger.warning(
            "commit_to_db: copilot pending archive/clear failed for final_id=%d "
            "(commit still succeeded): %s",
            req.final_id, exc,
        )

    _log_action(
        action_type="commit", admin_username=admin,
        target_kind="phone", target_id=req.final_id,
        target_label=(pkg.get("brand", "") + " " + pkg.get("model_name", "")).strip() or None,
        _url_registry_id=url_registry_id_for_gate,
        metadata={"model_id": result.get("model_id"), "rows_inserted": result.get("rows_inserted")},
    )

    return result


# ===========================================================================
# Phase 10 — Commit Progress Tracker (live, in-memory)
# GET /approval/commit/progress
# ===========================================================================

@router.get("/commit/progress")
async def get_commit_progress(final_id: int = Query(...)):
    """
    Returns the live commit progress for a given final_id.
    Reads from an in-memory dict in commit_orchestrator.py — zero DB cost,
    identical pattern to GET /admin/scrape/progress and /admin/youtube/progress.
    Polled by the frontend every ~1.5s while a commit is in flight.

    Returns:
        { "current_step": str | null }
        null  → no commit currently running for this final_id (idle, or settled).
    """
    return {"current_step": get_commit_step(final_id)}


# ===========================================================================
# Phase 8 — Evidence Table Endpoint
# GET /approval/evidence-table/{final_id}
# ===========================================================================


@router.get("/evidence-table/{final_id}")
async def get_evidence_table(final_id: int):
    """
    GET /approval/evidence-table/{final_id}

    Returns all evidence_json entries for a phone as a structured table.
    Each entry includes field_path, source_label, evidence_text, char_start,
    char_end, raw_id, raw_transcript_id, and grounded flag.

    char_start and char_end enable the admin UI click-to-highlight feature:
    clicking a field in the left pane scrolls the right pane to char_start
    and highlights characters char_start–char_end in the source document.
    """
    row = await asyncio.to_thread(fetch_approval_package, final_id)
    if not row:
        raise HTTPException(status_code=404, detail={"error": "NOT_FOUND"})

    evidence_json = await asyncio.to_thread(fetch_evidence_json_for_final, final_id)

    entries, ungrounded = [], []
    for field_path, ev in (evidence_json or {}).items():
        if ev.get("grounded"):
            label = (
                f"scraped (raw_id={ev['raw_id']})"
                if ev.get("raw_id")
                else f"transcript (raw_transcript_id={ev.get('raw_transcript_id')})"
            )
            entries.append({
                "field_path":        field_path,
                "source_type":       ev.get("source_type"),
                "source_label":      label,
                "evidence_text":     ev.get("evidence_text", ""),
                "char_start":        ev.get("char_start"),
                "char_end":          ev.get("char_end"),
                "raw_id":            ev.get("raw_id"),
                "raw_transcript_id": ev.get("raw_transcript_id"),
                "grounded":          True,
                # Junction-array elements carry the canonical value they belong to,
                # so the frontend can match evidence to the correct pill by value
                # (junction arrays are dedup+sorted by the normalizer, so the
                # positional index in the bracket key is NOT reliable). None for
                # scalar fields.
                "element_value":     ev.get("element_value"),
            })
        else:
            ungrounded.append(field_path)

    return {
        "final_id":          final_id,
        "url_registry_id":   row["url_registry_id"],
        "entries":           entries,
        "ungrounded_fields": ungrounded,
        "total_fields":      len(entries) + len(ungrounded),
        "grounded_count":    len(entries),
        "ungrounded_count":  len(ungrounded),
    }


# ===========================================================================
# Phase 8 — ECD Admin Endpoints
# ===========================================================================


@router.post("/admin/ecd/refresh")
@limiter.limit("10/minute")
async def refresh_ecd_endpoint(request: Request):
    """
    POST /approval/admin/ecd/refresh

    Forces ECD regeneration from live YAML config files.
    Invalidates the in-process ECD string cache so the next extraction run
    will reassemble and re-cache the ECD from the updated files.
    Use after updating spec_template.yaml or ecd_disambiguation.yaml.
    Does not require a server restart.
    """
    from app.services.ecd_generator import pre_warm_ecd, invalidate_ecd_cache, build_ecd, PHONE_TYPE_STANDARD

    # Invalidate cache and reload YAML files
    await asyncio.to_thread(invalidate_ecd_cache)
    await asyncio.to_thread(pre_warm_ecd)

    # Build a representative ECD to estimate token count
    new_ecd = await asyncio.to_thread(build_ecd, PHONE_TYPE_STANDARD)
    token_estimate = int(len(new_ecd.split()) * 1.33)

    logger.info(
        "admin/ecd/refresh: ECD cache rebuilt. estimated_tokens=%d chars=%d",
        token_estimate, len(new_ecd),
    )
    return {"status": "refreshed", "estimated_tokens": token_estimate}


@router.get("/admin/ecd/preview")
async def preview_ecd_endpoint():
    """
    GET /approval/admin/ecd/preview

    Returns the full current ECD as plain text for a standard phone.
    Use to debug extraction behaviour — see exactly what the model receives
    as its extraction context guide.
    """
    from app.services.ecd_generator import build_ecd, PHONE_TYPE_STANDARD

    ecd = await asyncio.to_thread(build_ecd, PHONE_TYPE_STANDARD)
    return {"ecd": ecd, "char_count": len(ecd)}
