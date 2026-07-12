"""
Extraction Pipeline API Router (app/api/extraction.py)

Phase 1 — Pre-Extraction Validation:
    POST /extraction/validate
    GET  /extraction/validation-status/{canonical_url_id}

Phase 2 — Extraction:
    POST /extraction/run-a    — Spec extraction. Manual or auto mode.
    POST /extraction/run-b    — Experience extraction. Manual or auto mode.
    POST /extraction/run-all  — Both pipelines in parallel. Manual or auto mode.

Phase 4 — Normalisation:
    POST /extraction/normalise
    POST /extraction/cache/refresh
    schema_version

Phase 5 — Gap Analysis:
    POST /extraction/gaps

Phase 6 — Enrichment:
    POST /extraction/enrich

Phase 7 — Conflict Resolution:
    POST /extraction/resolve-conflicts

Phase 7.5 — Pre-UI Validation:
    POST /extraction/validate-pre-ui
    GET  /extraction/validation-status-pre-ui/{final_id}
"""

import asyncio
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from app.core.auth_deps import get_current_admin
from app.core.activity_log import log_action
from app.core.rate_limiter import limiter

from app.core.constants import GATE_ERROR_PREFIX as _GATE_ERROR_PREFIX
from app.services.validation_service import (
    run_pre_extraction_validation,
    get_validation_status,
    run_pre_ui_validation,
    get_pre_ui_validation_status,
)
from app.services.normalizer import run_normalisation
from app.services.gap_analyzer import detect_missing_fields
from app.services.enrichment_orchestrator import run_enrichment
from app.services.conflict_resolver import (
    detect_and_resolve_conflicts,
    build_final_merged_json,
    promote_normalized_to_final,
)
from app.repositories.pipeline_run_repository import (
    create_pipeline_run,
    fetch_pipeline_run,
    fetch_recent_pipeline_runs,
)
from app.repositories.pipeline_jobs_repository import (
    enqueue_job,
    count_active_jobs,
    fetch_jobs_for_phone,
    fetch_job,
)
from app.repositories.extraction_repository import (
    fetch_latest_run_a_output_for_phone,
    fetch_run_b_full_output,
    reset_run_a_for_phone,
    reset_run_b_for_phone,
    delete_run_all_tracking_rows,
    fetch_normalization_status_for_outputs,
    fetch_normalized_diff_bundle,
    delete_normalized_for_output,
    update_run_a_partial_json,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/extraction", tags=["extraction"])

# C2: limiter is now the shared, Redis-backed instance from app.core.rate_limiter
# (imported above). Previously instantiated here with an in-memory-only,
# IP-keyed Limiter — main.py used to import THIS module's `limiter` object;
# it now imports the shared one directly, but the name `limiter` stays importable
# here too so nothing else that referenced app.api.extraction.limiter breaks.


# ---------------------------------------------------------------------------
# Request / Response models
# ---------------------------------------------------------------------------

class ValidateRequest(BaseModel):
    """
    Request model for POST /extraction/validate.

    Accepts brand + model_name instead of canonical_url_id.
    The backend resolves canonical_url_id internally via the GSMArena anchor.
    Both fields are stripped of whitespace before use.
    """
    brand:      str
    model_name: str


class ValidationStatusResponse(BaseModel):
    validation_id: int
    canonical_url_id: int
    validated_at: str
    validated_by: str
    total_urls_registered: int
    urls_not_attempted: int
    urls_scraped_success: int
    official_url_scraped: bool | None
    gsmarena_scraped: bool | None
    youtube_search_done: bool
    transcript_available: bool
    can_proceed: bool
    blocking_reasons: list[dict]
    warnings: list[dict]
    unscraped_url_ids: list[int] = []


# ---------------------------------------------------------------------------
# Task 1.1 — POST /extraction/validate
# ---------------------------------------------------------------------------

@router.post("/validate", response_model=ValidationStatusResponse)
async def validate_phone(body: ValidateRequest):
    """
    Runs pre-extraction validation for the phone identified by brand + model_name.

    Resolves canonical_url_id (GSMArena anchor) internally, then runs the full
    validation check and writes a new pre_extraction_validation row.

    Checks:
    - All registered URLs have been attempted (no unattempted scrapes)
    - At least one source file was scraped successfully
    - A YouTube search has been run (success_zero or success_with_results)

    Blockers (any one prevents can_proceed):
      - urls_not_attempted > 0
      - urls_scraped_success == 0
      - youtube_search_done == False

    Warnings (surfaced, not blocking):
      - OEM official URL registered but scrape failed
      - No transcript fetched

    Returns the validation record. Multiple runs are allowed — latest is
    authoritative. Check can_proceed before triggering Run A.

    Raises:
        HTTP 400: If brand or model_name is empty.
        HTTP 404: If phone not found in url_registry (no GSMArena row).
        HTTP 500: On unexpected DB or service error.
    """
    from app.repositories.extraction_repository import fetch_canonical_id_by_brand_model

    brand, model_name = _normalize_brand_model(body.brand, body.model_name)

    # Resolve canonical_url_id from brand + model_name
    try:
        canonical_url_id = await asyncio.to_thread(
            fetch_canonical_id_by_brand_model, brand, model_name
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=404,
            detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
        )

    try:
        record = await run_pre_extraction_validation(
            canonical_url_id=canonical_url_id,
            validated_by="admin_manual",
        )
        return record
    except ValueError as exc:
        raise HTTPException(
            status_code=404,
            detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
        )
    except Exception as exc:
        logger.exception(
            "validate_phone: unexpected error for brand=%r model_name=%r",
            brand, model_name,
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "INTERNAL_ERROR", "message": str(exc)},
        )


# ---------------------------------------------------------------------------
# Task 1.1 — GET /extraction/validation-status/{canonical_url_id}
# ---------------------------------------------------------------------------

@router.get(
    "/validation-status/{canonical_url_id}",
    response_model=ValidationStatusResponse,
)
async def get_phone_validation_status(canonical_url_id: int):
    """
    Returns the most recent validation record for this phone.

    Use this to check the current validation state without re-running
    the full validation logic.

    Raises:
        HTTP 404: If no validation has been run yet for this phone.
        HTTP 500: On unexpected DB error.
    """
    try:
        record = await get_validation_status(canonical_url_id)
    except Exception as exc:
        logger.exception(
            "get_phone_validation_status: error for canonical_url_id=%d",
            canonical_url_id,
        )
        raise HTTPException(status_code=500, detail=str(exc))

    if record is None:
        raise HTTPException(
            status_code=404,
            detail=(
                f"No validation record found for canonical_url_id={canonical_url_id}. "
                "Run POST /extraction/validate first."
            ),
        )
    return record


# ---------------------------------------------------------------------------
# FIX-10: Unified extraction request / response models
# ---------------------------------------------------------------------------

class ExtractionRequest(BaseModel):
    """
    Unified request model for all three extraction endpoints.

    MODES — controlled by auto_resolve flag:

    AUTO mode (auto_resolve=True):
        Required:  brand, model_name
        Forbidden: raw_source_ids, raw_transcript_ids
        Behaviour: Backend resolves canonical_url_id and ALL available source IDs
                   automatically from the DB.

    MANUAL mode (auto_resolve=False):
        Required:  brand, model_name, raw_source_ids (for run-a and run-all),
                   raw_transcript_ids (for run-b)
        Behaviour: Backend resolves canonical_url_id from brand+model_name, then
                   validates that all provided IDs belong to that phone.

    NOTE: canonical_url_id is NEVER accepted from the caller. It is always resolved
    internally. This removes ambiguity and prevents callers from referencing the
    wrong anchor row.

    STRICT RULES (enforced in _validate_extraction_request helper):
        - auto_resolve=True  + raw_source_ids or raw_transcript_ids present → HTTP 400
        - auto_resolve=False + raw_source_ids empty (run-a, run-all)        → HTTP 400
        - auto_resolve=False + raw_transcript_ids empty (run-b)             → HTTP 400
        - brand or model_name missing or empty string                       → HTTP 400
        - brand/model_name pair not found in DB (no GSMArena row)           → HTTP 404
    """
    model_config = {"protected_namespaces": ()}

    # Mode toggle — required, no default to force explicit caller decision
    auto_resolve: bool

    # Both modes — always required
    brand:      str
    model_name: str

    # Manual mode only — must be empty/absent in auto mode
    raw_source_ids:    list[int] = []
    raw_transcript_ids: list[int] = []

    # Shared
    schema_version: str = "v2"


class RunAResponse(BaseModel):
    success: bool
    output_id: int | None
    run_id: int | None = None    # B6: None for failure path — -1 is not a valid DB ID
    pipeline_run_id: str | None = None  # Global tracking UUID (pipeline.pipeline_runs)
    message: str
    failed_source_ids: list[int] = []


class RunBResult(BaseModel):
    success: bool
    aggregation_run_id: int | None = None       # Stage 2 run ID (two-stage system)
    exp_run_id: int | None = None               # Legacy field — kept for compat, now unused
    pipeline_run_id: str | None = None
    experiences_extracted: int = 0              # Final Stage 2 output count
    new_transcripts: int = 0                    # Transcripts that ran Stage 1 fresh
    reused_transcripts: int = 0                 # Transcripts whose candidates were reused
    transcripts_processed: int = 0              # new_transcripts + reused_transcripts
    transcripts_failed: int = 0
    message: str
    error: str | None = None


class RunAllResponse(BaseModel):
    run_a: RunAResponse
    run_b: RunBResult
    both_succeeded: bool


# ── A2: async-accepted response models ──────────────────────────────────────
# With the job queue, the extraction endpoints no longer run the pipeline inline.
# They resolve + gate-validate (so the admin still gets instant 400/404/422),
# enqueue a job, and return immediately with the ids the UI needs to poll.
# The frontend polls /run-status/{pipeline_run_id} exactly as before -- the
# service function still writes to pipeline_runs, so the polling contract is
# unchanged. job_id is returned too for the queue/job views.

class EnqueuedRunResponse(BaseModel):
    status: str = "queued"            # always 'queued' on accept
    job_id: int
    pipeline_run_id: str | None = None
    run_type: str                    # 'run_a' | 'run_b'
    message: str


class EnqueuedRunAllResponse(BaseModel):
    status: str = "queued"
    run_a: EnqueuedRunResponse
    run_b: EnqueuedRunResponse | None = None   # None when no transcripts (Run B skipped)
    message: str


def _normalize_brand_model(brand: str, model_name: str) -> tuple[str, str]:
    """
    Strips leading/trailing whitespace from brand and model_name.

    Does NOT change case. The DB stores brand/model_name in their canonical
    casing (e.g. "Samsung", "Galaxy S25 Ultra"). The admin UI populates dropdowns
    directly from the DB so casing will always match in normal use. Stripping
    whitespace guards against copy-paste or direct API calls with accidental spaces.

    Called at the top of every handler before any DB interaction.
    """
    return brand.strip(), model_name.strip()


def _validate_extraction_request(
    body: ExtractionRequest,
    requires_sources: bool = True,
    requires_transcripts: bool = False,
) -> None:
    """
    Validates ExtractionRequest for mode consistency. Raises HTTPException on failure.

    brand and model_name are always required — enforced here explicitly so the
    error message is clear even though Pydantic would also reject empty strings.

    Args:
        requires_sources:     True for run-a and run-all (scraped markdown needed).
        requires_transcripts: True for run-b only (transcript data needed).
    """
    # ── Both modes: brand + model_name must be non-empty strings ────────────
    if not body.brand or not body.brand.strip():
        raise HTTPException(
            status_code=400,
            detail={
                "error":   "INVALID_REQUEST",
                "message": "'brand' is required and must be a non-empty string.",
            },
        )
    if not body.model_name or not body.model_name.strip():
        raise HTTPException(
            status_code=400,
            detail={
                "error":   "INVALID_REQUEST",
                "message": "'model_name' is required and must be a non-empty string.",
            },
        )

    if body.auto_resolve:
        # ── AUTO MODE: raw ID lists must be absent ───────────────────────────
        if body.raw_source_ids or body.raw_transcript_ids:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "INVALID_REQUEST",
                    "message": (
                        "auto_resolve=true is mutually exclusive with raw_source_ids "
                        "and raw_transcript_ids. Remove those fields or set "
                        "auto_resolve=false to provide IDs manually."
                    ),
                },
            )
    else:
        # ── MANUAL MODE: required ID lists must be provided ─────────────────
        if requires_sources and not body.raw_source_ids:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "INVALID_REQUEST",
                    "message": (
                        "Manual mode requires 'raw_source_ids' for this endpoint. "
                        "Provide at least one raw_scraped_data.raw_id."
                    ),
                },
            )
        if requires_transcripts and not body.raw_transcript_ids:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "INVALID_REQUEST",
                    "message": (
                        "Manual mode requires 'raw_transcript_ids' for /run-b. "
                        "Provide at least one youtube_raw_transcript_data.raw_transcript_id."
                    ),
                },
            )


# ---------------------------------------------------------------------------
# FIX-12 — POST /extraction/run-a  (unified manual + auto)
# ---------------------------------------------------------------------------

@router.post("/run-a", response_model=EnqueuedRunResponse)
@limiter.limit("10/minute")
async def trigger_run_a(
    request: Request,
    body: ExtractionRequest,
    admin: dict = Depends(get_current_admin),
):
    """
    POST /extraction/run-a — Spec extraction (Run A) for one phone.

    A2: this endpoint now ENQUEUES the run and returns immediately. Resolution,
    ownership validation, and the pre-extraction gate all still run synchronously
    here, so the admin gets instant 400/404/422 feedback for a bad request. Only
    the extraction work itself is deferred to the worker.

    MODES:
      Auto   (auto_resolve=true):  Requires brand + model_name only.
                                   Backend resolves ALL source IDs from DB.
                                   Uses top3_transcript_ids (top 3 by channel_reliability_score DESC, file_size_bytes DESC).
      Manual (auto_resolve=false): Requires brand + model_name + raw_source_ids.
                                   Optional: raw_transcript_ids (first is used for Run A).
                                   Backend validates all IDs belong to this phone.

    Both modes:
      - Resolve canonical_url_id from brand + model_name (GSMArena anchor).
      - Run pre-extraction validation automatically (fresh check, writes new record).
      - Enforce the Phase 1 validation gate (can_proceed=true).

    Returns 202-style body {status:'queued', job_id, pipeline_run_id}. Poll
    /extraction/run-status/{pipeline_run_id} for progress (unchanged contract).

    Raises:
        HTTP 400: Mode validation failure or cross-phone IDs detected.
        HTTP 404: Phone not found in DB.
        HTTP 422: Pre-extraction validation failed (blocking reasons returned).
        HTTP 429: Rate limit exceeded (10/minute).
        HTTP 500: Enqueue error.
    """
    from app.repositories.extraction_repository import (
        fetch_canonical_id_by_brand_model,
        fetch_sources_for_run_phone,
        validate_source_ids_belong_to_phone,
    )

    _validate_extraction_request(body, requires_sources=True, requires_transcripts=False)

    brand, model_name = _normalize_brand_model(body.brand, body.model_name)

    # ── Step 1: Resolve canonical_url_id (both modes) ───────────────────────
    try:
        canonical_url_id = await asyncio.to_thread(
            fetch_canonical_id_by_brand_model, brand, model_name
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=404,
            detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
        )

    # ── Step 2: Resolve / validate source IDs (mode-specific) ───────────────
    if body.auto_resolve:
        try:
            resolved = await asyncio.to_thread(fetch_sources_for_run_phone, canonical_url_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=404,
                detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
            )

        raw_source_ids      = resolved["raw_source_ids"]
        top3_transcript_ids = resolved["top3_transcript_ids"]


        logger.info(
            "trigger_run_a [auto]: url_id=%d brand=%r model=%r sources=%s top3_transcripts=%s",
            canonical_url_id, brand, model_name, raw_source_ids, top3_transcript_ids,
        )
    else:
        # Manual mode: validate that all provided IDs belong to this phone
        raw_source_ids      = body.raw_source_ids
        top3_transcript_ids = body.raw_transcript_ids

        ownership = await asyncio.to_thread(
            validate_source_ids_belong_to_phone,
            canonical_url_id,
            raw_source_ids,
            body.raw_transcript_ids,
        )
        if not ownership["valid"]:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "FOREIGN_IDS_DETECTED",
                    "message": (
                        "One or more provided IDs do not belong to the resolved phone. "
                        "This request has been blocked to prevent data contamination."
                    ),
                    "foreign_source_ids":     ownership["foreign_source_ids"],
                    "foreign_transcript_ids": ownership["foreign_transcript_ids"],
                },
            )

        logger.info(
            "trigger_run_a [manual]: url_id=%d brand=%r model=%r sources=%s transcripts=%s",
            canonical_url_id, brand, model_name, raw_source_ids, top3_transcript_ids,
        )

    # ── Step 3: Fresh pre-extraction validation (auto-runs before every trigger) ──
    validation_record = await run_pre_extraction_validation(
        canonical_url_id=canonical_url_id,
        validated_by="auto_pre_run",
    )
    if not validation_record.get("can_proceed"):
        raise HTTPException(
            status_code=422,
            detail={
                "error":            "PRE_VALIDATION_FAILED",
                "message":          "Pre-extraction validation did not pass. See blocking_reasons.",
                "blocking_reasons": validation_record.get("blocking_reasons", []),
                "warnings":         validation_record.get("warnings", []),
            },
        )

    # ── Step 4: Enqueue the run (A2) ────────────────────────────────────────
    # Create the pipeline_runs row first so the UI has a stable run_id to poll,
    # then enqueue a job carrying the already-resolved, already-gate-validated
    # inputs. The worker calls run_spec_extraction with these exact args.
    pipeline_run_id: str | None = None
    try:
        pipeline_run_id = await asyncio.to_thread(
            create_pipeline_run, canonical_url_id, "run_a"
        )
    except Exception as _pr_exc:
        logger.warning("trigger_run_a: could not create pipeline_runs row: %s", _pr_exc)

    try:
        job_id = await asyncio.to_thread(
            enqueue_job,
            job_type="run_a",
            payload={
                "url_registry_id":    canonical_url_id,
                "raw_source_ids":     raw_source_ids,
                "raw_transcript_ids": top3_transcript_ids,
                "brand":              brand,
                "model_name":         model_name,
                "schema_version":     body.schema_version,
            },
            url_registry_id=canonical_url_id,
            pipeline_run_id=pipeline_run_id,
        )
    except Exception as exc:
        logger.exception(
            "trigger_run_a: enqueue failed for canonical_url_id=%s", canonical_url_id
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "ENQUEUE_FAILED", "message": str(exc)},
        )

    logger.info(
        "trigger_run_a: enqueued job_id=%d pipeline_run_id=%s url_id=%d",
        job_id, pipeline_run_id, canonical_url_id,
    )
    log_action(
        action_type="run_a_trigger", admin=admin, request=request,
        target_kind="phone", target_id=canonical_url_id,
        target_label=f"{brand} {model_name}".strip(),
        url_registry_id=canonical_url_id,
        metadata={"job_id": job_id, "pipeline_run_id": pipeline_run_id,
                  "mode": "auto" if body.auto_resolve else "manual"},
    )
    return EnqueuedRunResponse(
        job_id=job_id,
        pipeline_run_id=pipeline_run_id,
        run_type="run_a",
        message="Run A queued. Poll /extraction/run-status for progress.",
    )


# ---------------------------------------------------------------------------
# FIX-13 — POST /extraction/run-b  (NEW endpoint, manual + auto)
# ---------------------------------------------------------------------------

@router.post("/run-b", response_model=EnqueuedRunResponse)
@limiter.limit("10/minute")
async def trigger_run_b(
    request: Request,
    body: ExtractionRequest,
    admin: dict = Depends(get_current_admin),
):
    """
    POST /extraction/run-b — Experience extraction (Run B) for one phone.

    A2: this endpoint now ENQUEUES the run and returns immediately. Resolution,
    ownership validation, and the pre-extraction gate all still run synchronously
    here (instant 400/404/422). Only the extraction work is deferred to the worker.

    MODES:
      Auto   (auto_resolve=true):  Requires brand + model_name. Resolves ALL available
                                   transcripts for this phone (status='fetched_raw').
      Manual (auto_resolve=false): Requires brand + model_name + raw_transcript_ids.
                                   Backend validates all transcript IDs belong to this phone.

    Both modes:
      - Resolve canonical_url_id from brand + model_name (GSMArena anchor).
      - Run pre-extraction validation automatically (fresh check, writes new record).
      - Enforce the Phase 1 validation gate.

    Experience extraction supersedes all existing active phone_experiences rows
    (is_superseded=FALSE → TRUE) before inserting new ones. Gate check must pass first.

    Raises:
        HTTP 400: Mode validation failure, cross-phone IDs, or no transcripts available.
        HTTP 404: Phone not found in DB.
        HTTP 422: Pre-extraction validation failed (blocking reasons returned).
        HTTP 429: Rate limit exceeded (10/minute).
        HTTP 500: Extraction error.
    """
    from app.repositories.extraction_repository import (
        fetch_canonical_id_by_brand_model,
        fetch_sources_for_run_phone,
        validate_source_ids_belong_to_phone,
    )
    from app.repositories.pipeline_run_repository import create_pipeline_run

    _validate_extraction_request(body, requires_sources=False, requires_transcripts=True)

    brand, model_name = _normalize_brand_model(body.brand, body.model_name)

    # ── Step 1: Resolve canonical_url_id (both modes) ───────────────────────
    try:
        canonical_url_id = await asyncio.to_thread(
            fetch_canonical_id_by_brand_model, brand, model_name
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=404,
            detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
        )

    # ── Step 2: Resolve / validate transcript IDs (mode-specific) ─────────────
    if body.auto_resolve:
        try:
            resolved = await asyncio.to_thread(fetch_sources_for_run_phone, canonical_url_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=404,
                detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
            )

        raw_transcript_ids = resolved["raw_transcript_ids"]

        if not raw_transcript_ids:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "NO_TRANSCRIPTS_AVAILABLE",
                    "message": (
                        f"No transcripts found for {brand!r} {model_name!r} "
                        "(status='fetched_raw'). Fetch transcripts before running Run B."
                    ),
                },
            )

        logger.info(
            "trigger_run_b [auto]: url_id=%d brand=%r model=%r transcripts=%s",
            canonical_url_id, brand, model_name, raw_transcript_ids,
        )
    else:
        # Manual mode: validate that all provided transcript IDs belong to this phone
        raw_transcript_ids = body.raw_transcript_ids

        ownership = await asyncio.to_thread(
            validate_source_ids_belong_to_phone,
            canonical_url_id,
            [],  # no source IDs for run-b
            raw_transcript_ids,
        )
        if not ownership["valid"]:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "FOREIGN_IDS_DETECTED",
                    "message": (
                        "One or more transcript IDs do not belong to the resolved phone. "
                        "This request has been blocked to prevent data contamination."
                    ),
                    "foreign_source_ids":     ownership["foreign_source_ids"],
                    "foreign_transcript_ids": ownership["foreign_transcript_ids"],
                },
            )

        logger.info(
            "trigger_run_b [manual]: url_id=%d brand=%r model=%r transcripts=%s",
            canonical_url_id, brand, model_name, raw_transcript_ids,
        )

    # ── Step 3: Fresh pre-extraction validation (auto-runs before every trigger) ──
    validation_record = await run_pre_extraction_validation(
        canonical_url_id=canonical_url_id,
        validated_by="auto_pre_run",
    )
    if not validation_record.get("can_proceed"):
        raise HTTPException(
            status_code=422,
            detail={
                "error":            "PRE_VALIDATION_FAILED",
                "message":          "Pre-extraction validation did not pass. See blocking_reasons.",
                "blocking_reasons": validation_record.get("blocking_reasons", []),
                "warnings":         validation_record.get("warnings", []),
            },
        )

    # ── Step 4: Enqueue the run (A2) ────────────────────────────────────────
    pipeline_run_id: str | None = None
    try:
        pipeline_run_id = await asyncio.to_thread(
            create_pipeline_run, canonical_url_id, "run_b",
            len(raw_transcript_ids),
        )
    except Exception as _pr_exc:
        logger.warning("trigger_run_b: could not create pipeline_runs row: %s", _pr_exc)

    try:
        job_id = await asyncio.to_thread(
            enqueue_job,
            job_type="run_b",
            payload={
                "url_registry_id":    canonical_url_id,
                "raw_transcript_ids": raw_transcript_ids,
                "brand":              brand,
                "model_name":         model_name,
                "schema_version":     body.schema_version,
            },
            url_registry_id=canonical_url_id,
            pipeline_run_id=pipeline_run_id,
        )
    except Exception as exc:
        logger.exception(
            "trigger_run_b: enqueue failed for canonical_url_id=%s", canonical_url_id
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "ENQUEUE_FAILED", "message": str(exc)},
        )

    logger.info(
        "trigger_run_b: enqueued job_id=%d pipeline_run_id=%s url_id=%d transcripts=%d",
        job_id, pipeline_run_id, canonical_url_id, len(raw_transcript_ids),
    )
    log_action(
        action_type="run_b_trigger", admin=admin, request=request,
        target_kind="phone", target_id=canonical_url_id,
        target_label=f"{brand} {model_name}".strip(),
        url_registry_id=canonical_url_id,
        metadata={"job_id": job_id, "pipeline_run_id": pipeline_run_id,
                  "transcripts": len(raw_transcript_ids),
                  "mode": "auto" if body.auto_resolve else "manual"},
    )
    return EnqueuedRunResponse(
        job_id=job_id,
        pipeline_run_id=pipeline_run_id,
        run_type="run_b",
        message="Run B queued. Poll /extraction/run-status for progress.",
    )


# ---------------------------------------------------------------------------
# FIX-14 — POST /extraction/run-all  (unified manual + auto, single gate check)
# ---------------------------------------------------------------------------

@router.post("/run-all", response_model=EnqueuedRunAllResponse)
@limiter.limit("5/minute")
async def trigger_run_all(
    request: Request,
    body: ExtractionRequest,
    admin: dict = Depends(get_current_admin),
):
    """
    POST /extraction/run-all — Run A + Run B for one phone.

    A2: enqueues TWO independent jobs (run_a and run_b) and returns immediately.
    "one job = one unit of work": each runs on its own worker turn and is tracked
    on its own pipeline_runs row, so the two are visible and resettable
    independently. Resolution + ownership validation + a single pre-extraction
    gate check still run synchronously here (instant 400/404/422). Run B is only
    enqueued when transcripts exist.

    Both modes:
      - Resolve canonical_url_id from brand + model_name (GSMArena anchor).
      - Run pre-extraction validation ONCE before enqueueing either run.
      - If the gate fails, a single HTTP 422 is returned before any job is enqueued.

    Run A and Run B are enqueued as two independent jobs; the worker runs them on
    its own schedule. Each is tracked on its own pipeline_runs row.

    Raises:
        HTTP 400: Mode validation failure or cross-phone IDs detected.
        HTTP 404: Phone not found in DB.
        HTTP 422: Pre-extraction validation failed (checked once, before any launch).
        HTTP 429: Rate limit exceeded (5/minute).
        HTTP 500: Unexpected orchestration error.
    """
    from app.repositories.extraction_repository import (
        fetch_canonical_id_by_brand_model,
        fetch_sources_for_run_phone,
        validate_source_ids_belong_to_phone,
    )
    from app.repositories.pipeline_run_repository import create_pipeline_run

    _validate_extraction_request(body, requires_sources=True, requires_transcripts=False)

    brand, model_name = _normalize_brand_model(body.brand, body.model_name)

    # ── Step 1: Resolve canonical_url_id (both modes) ───────────────────────
    try:
        canonical_url_id = await asyncio.to_thread(
            fetch_canonical_id_by_brand_model, brand, model_name
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=404,
            detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
        )

    # ── Step 2: Resolve / validate IDs (mode-specific) ───────────────────────
    if body.auto_resolve:
        try:
            resolved = await asyncio.to_thread(fetch_sources_for_run_phone, canonical_url_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=404,
                detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
            )

        raw_source_ids      = resolved["raw_source_ids"]
        raw_transcript_ids  = resolved["raw_transcript_ids"]
        top3_transcript_ids = resolved["top3_transcript_ids"]


        logger.info(
            "trigger_run_all [auto]: url_id=%d brand=%r model=%r "
            "sources=%s transcripts=%s top3_transcripts=%s",
            canonical_url_id, brand, model_name,
            raw_source_ids, raw_transcript_ids, top3_transcript_ids,
        )
    else:
        # Manual mode: validate all provided IDs belong to this phone
        raw_source_ids     = body.raw_source_ids
        raw_transcript_ids = body.raw_transcript_ids

        ownership = await asyncio.to_thread(
            validate_source_ids_belong_to_phone,
            canonical_url_id,
            raw_source_ids,
            raw_transcript_ids,
        )
        if not ownership["valid"]:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "FOREIGN_IDS_DETECTED",
                    "message": (
                        "One or more provided IDs do not belong to the resolved phone. "
                        "This request has been blocked to prevent data contamination."
                    ),
                    "foreign_source_ids":     ownership["foreign_source_ids"],
                    "foreign_transcript_ids": ownership["foreign_transcript_ids"],
                },
            )

        top3_transcript_ids = raw_transcript_ids[:3]

        if len(raw_transcript_ids) > 3:
            logger.warning(
                "trigger_run_all [manual]: %d transcript IDs provided — "
                "Run A uses top 3 only (IDs: %s). Run B uses all %d.",
                len(raw_transcript_ids),
                raw_transcript_ids[:3],
                len(raw_transcript_ids),
            )

        logger.info(
            "trigger_run_all [manual]: url_id=%d brand=%r model=%r "
            "sources=%s transcripts=%s top3_transcripts=%s",
            canonical_url_id, brand, model_name,
            raw_source_ids, raw_transcript_ids, top3_transcript_ids,
        )

    # ── Step 3: Single fresh pre-extraction validation BEFORE launching both runs ──
    validation_record = await run_pre_extraction_validation(
        canonical_url_id=canonical_url_id,
        validated_by="auto_pre_run",
    )
    if not validation_record.get("can_proceed"):
        raise HTTPException(
            status_code=422,
            detail={
                "error":            "PRE_VALIDATION_FAILED",
                "message":          "Pre-extraction validation did not pass. See blocking_reasons.",
                "blocking_reasons": validation_record.get("blocking_reasons", []),
                "warnings":         validation_record.get("warnings", []),
            },
        )

    # ── Step 4: Enqueue Run A + Run B as two independent jobs (A2) ───────────
    # Create one pipeline_runs row per run so each is polled/reset independently,
    # then enqueue one job each. Run B is enqueued only when transcripts exist.
    pipeline_run_id_a: str | None = None
    pipeline_run_id_b: str | None = None
    try:
        pipeline_run_id_a = await asyncio.to_thread(
            create_pipeline_run, canonical_url_id, "run_a"
        )
    except Exception as _pr_exc:
        logger.warning("trigger_run_all: could not create run_a pipeline_runs row: %s", _pr_exc)
    if raw_transcript_ids:
        try:
            pipeline_run_id_b = await asyncio.to_thread(
                create_pipeline_run, canonical_url_id, "run_b",
                len(raw_transcript_ids),
            )
        except Exception as _pr_exc:
            logger.warning("trigger_run_all: could not create run_b pipeline_runs row: %s", _pr_exc)

    try:
        job_id_a = await asyncio.to_thread(
            enqueue_job,
            job_type="run_a",
            payload={
                "url_registry_id":    canonical_url_id,
                "raw_source_ids":     raw_source_ids,
                "raw_transcript_ids": top3_transcript_ids,
                "brand":              brand,
                "model_name":         model_name,
                "schema_version":     body.schema_version,
            },
            url_registry_id=canonical_url_id,
            pipeline_run_id=pipeline_run_id_a,
        )
    except Exception as exc:
        logger.exception(
            "trigger_run_all: run_a enqueue failed for canonical_url_id=%s", canonical_url_id
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "ENQUEUE_FAILED", "message": str(exc)},
        )

    run_a_enq = EnqueuedRunResponse(
        job_id=job_id_a,
        pipeline_run_id=pipeline_run_id_a,
        run_type="run_a",
        message="Run A queued.",
    )

    run_b_enq: EnqueuedRunResponse | None = None
    if raw_transcript_ids:
        try:
            job_id_b = await asyncio.to_thread(
                enqueue_job,
                job_type="run_b",
                payload={
                    "url_registry_id":    canonical_url_id,
                    "raw_transcript_ids": raw_transcript_ids,
                    "brand":              brand,
                    "model_name":         model_name,
                    "schema_version":     body.schema_version,
                },
                url_registry_id=canonical_url_id,
                pipeline_run_id=pipeline_run_id_b,
            )
        except Exception as exc:
            # Run A is already queued; surface the Run B enqueue failure but don't
            # unwind Run A. The admin can re-trigger Run B alone if needed.
            logger.exception(
                "trigger_run_all: run_b enqueue failed (run_a already queued as "
                "job_id=%d) for canonical_url_id=%s", job_id_a, canonical_url_id
            )
            raise HTTPException(
                status_code=500,
                detail={
                    "error": "PARTIAL_ENQUEUE",
                    "message": (
                        f"Run A queued (job_id={job_id_a}) but Run B enqueue failed: "
                        f"{exc}. Re-trigger Run B alone."
                    ),
                },
            )
        run_b_enq = EnqueuedRunResponse(
            job_id=job_id_b,
            pipeline_run_id=pipeline_run_id_b,
            run_type="run_b",
            message="Run B queued.",
        )

    logger.info(
        "trigger_run_all: enqueued run_a job_id=%d%s url_id=%d",
        job_id_a,
        (f" + run_b job_id={run_b_enq.job_id}" if run_b_enq else " (no transcripts, Run B skipped)"),
        canonical_url_id,
    )
    _label = f"{brand} {model_name}".strip()
    log_action(
        action_type="run_a_trigger", admin=admin, request=request,
        target_kind="phone", target_id=canonical_url_id, target_label=_label,
        url_registry_id=canonical_url_id,
        metadata={"job_id": job_id_a, "pipeline_run_id": pipeline_run_id_a,
                  "via": "run_all"},
    )
    if run_b_enq:
        log_action(
            action_type="run_b_trigger", admin=admin, request=request,
            target_kind="phone", target_id=canonical_url_id, target_label=_label,
            url_registry_id=canonical_url_id,
            metadata={"job_id": run_b_enq.job_id, "pipeline_run_id": pipeline_run_id_b,
                      "transcripts": len(raw_transcript_ids), "via": "run_all"},
        )
    return EnqueuedRunAllResponse(
        run_a=run_a_enq,
        run_b=run_b_enq,
        message=(
            "Run A and Run B queued."
            if run_b_enq else
            "Run A queued. No transcripts — Run B skipped."
        ),
    )


# ---------------------------------------------------------------------------
# GET /extraction/run-status/{run_id}  — Poll a pipeline run's live status
# ---------------------------------------------------------------------------

@router.get("/run-status/{run_id}")
async def get_run_status(run_id: str):
    """
    Returns the current status of a pipeline run by its UUID.

    Designed for Admin UI polling (1.5s interval while status='running').
    The UI should stop polling when status is 'completed', 'partial', or 'failed'.

    Computed fields:
        elapsed_seconds  — integer seconds since started_at (computed server-side)
        processed        — alias for processed_items
        total            — alias for total_items
        failed           — alias for failed_items

    Raises:
        HTTP 404: If run_id is not found in pipeline.pipeline_runs.
        HTTP 500: On unexpected DB error.
    """
    try:
        row = await asyncio.to_thread(fetch_pipeline_run, run_id)
    except Exception as exc:
        logger.exception("get_run_status: DB error for run_id=%s", run_id)
        raise HTTPException(status_code=500, detail=str(exc))

    if row is None:
        raise HTTPException(
            status_code=404,
            detail=f"run_id={run_id!r} not found in pipeline.pipeline_runs.",
        )

    started_at = row.get("started_at")
    elapsed = 0
    if started_at:
        start = datetime.fromisoformat(str(started_at).replace("Z", "+00:00"))
        elapsed = int((datetime.now(timezone.utc) - start).total_seconds())

    return {
        "run_id":          row["run_id"],
        "run_type":        row["run_type"],
        "status":          row["status"],
        "current_stage":   row.get("current_stage"),
        "current_step":    row.get("current_step"),
        "processed":       row.get("processed_items", 0),
        "total":           row.get("total_items"),
        "failed":          row.get("failed_items", 0),
        "elapsed_seconds": elapsed,
        "started_at":      row.get("started_at"),
        "completed_at":    row.get("completed_at"),
        "updated_at":      row.get("updated_at"),
        "error_summary":   row.get("error_summary") or [],
    }


# ---------------------------------------------------------------------------
# A2 — Queue visibility endpoints
# ---------------------------------------------------------------------------

@router.get("/queue/status")
async def get_queue_status():
    """
    Returns queue depth: how many jobs are queued / claimed / running right now.

    Cheap health check for the worker + queue. If 'queued' keeps climbing while
    'running' stays 0, the worker process is probably down. Intended for an admin
    queue-depth badge or a diagnostics poll.
    """
    try:
        counts = await asyncio.to_thread(count_active_jobs)
    except Exception as exc:
        logger.exception("get_queue_status: DB error")
        raise HTTPException(status_code=500, detail=str(exc))
    counts["active_total"] = counts.get("queued", 0) + counts.get("claimed", 0) + counts.get("running", 0)
    return counts


@router.get("/queue/jobs")
async def get_queue_jobs_for_phone(
    url_registry_id: int = Query(..., description="pipeline.url_registry.url_id"),
    limit: int = Query(default=20, ge=1, le=50),
):
    """
    Returns the recent jobs for one phone (newest first), for an admin queue view.
    Each row carries status, attempts, progress, error, and the linked
    pipeline_run_id so the UI can jump to /run-status for live detail.
    """
    try:
        jobs = await asyncio.to_thread(fetch_jobs_for_phone, url_registry_id, limit)
    except Exception as exc:
        logger.exception(
            "get_queue_jobs_for_phone: DB error for url_registry_id=%d", url_registry_id
        )
        raise HTTPException(status_code=500, detail=str(exc))
    return {"url_registry_id": url_registry_id, "jobs": jobs}


@router.get("/queue/job/{job_id}")
async def get_queue_job(job_id: int):
    """
    Returns a single job row by job_id (full detail incl. payload, progress,
    result, error). 404 if the job does not exist.
    """
    try:
        job = await asyncio.to_thread(fetch_job, job_id)
    except Exception as exc:
        logger.exception("get_queue_job: DB error for job_id=%d", job_id)
        raise HTTPException(status_code=500, detail=str(exc))
    if job is None:
        raise HTTPException(status_code=404, detail=f"job_id={job_id} not found.")
    return job


# ---------------------------------------------------------------------------
# GET /extraction/output/{output_id}  — Raw JSON viewer
# ---------------------------------------------------------------------------

@router.get("/output/{output_id}")
async def get_extraction_output(output_id: int):
    """
    Returns the partial_json for a spec_extraction_output row.
    Used by the Normalizer UI raw JSON viewer.
    """
    from app.repositories.extraction_repository import fetch_spec_extraction_output
    try:
        row = await asyncio.to_thread(fetch_spec_extraction_output, output_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception("get_extraction_output: error for output_id=%d", output_id)
        raise HTTPException(status_code=500, detail=str(exc))
    return {
        "output_id":          row["output_id"],
        "partial_json":       row["partial_json"],
        "null_field_count":   row["null_field_count"],
        "filled_field_count": row["filled_field_count"],
    }


# ---------------------------------------------------------------------------
# PUT /extraction/output/{output_id}  — Edit Run A raw partial_json (upstream)
# ---------------------------------------------------------------------------

class UpdateRunAOutputRequest(BaseModel):
    partial_json: dict


@router.put("/output/{output_id}")
@limiter.limit("20/minute")
async def update_extraction_output(
    request: Request, output_id: int, body: UpdateRunAOutputRequest,
):
    """
    Overwrites the raw Run A partial_json for an output (admin upstream edit),
    recomputing filled/null field counts. Lets the admin fix extraction errors
    (e.g. a hallucinated extra variant) at the source so every downstream stage
    starts from correct data and re-normalisation does less work.

    Body:
        { "partial_json": { ... } }   — must be a JSON object.

    Guarded: blocked with HTTP 409 if the output is already normalized — once a
    normalized result exists, the raw extraction is upstream of stored data and
    editing it would desync the two. Fix normalized phones in the review stage,
    or delete the normalized result first.

    Structural JSON validity is enforced client-side (the editor blocks save on
    parse errors) and again here: FastAPI/Pydantic rejects a malformed body, and
    we additionally require partial_json to be a JSON object (not a list/scalar).

    Raises:
        HTTP 400: partial_json is not a JSON object.
        HTTP 404: output_id not found.
        HTTP 409: blocked because the output is already normalized.
        HTTP 500: unexpected DB error.
    """
    if not isinstance(body.partial_json, dict):
        raise HTTPException(
            status_code=400,
            detail={
                "error": "INVALID_JSON",
                "message": "partial_json must be a JSON object.",
            },
        )
    try:
        result = await asyncio.to_thread(
            update_run_a_partial_json, output_id, body.partial_json
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(
            status_code=409,
            detail={"error": "EDIT_BLOCKED", "message": str(exc)},
        )
    except Exception as exc:
        logger.exception(
            "update_extraction_output: DB error for output_id=%d", output_id
        )
        raise HTTPException(status_code=500, detail=str(exc))
    return result


# ---------------------------------------------------------------------------
# GET /extraction/run-a-outputs  — OutputSelector data source
# ---------------------------------------------------------------------------

@router.get("/run-a-outputs")
async def get_run_a_outputs(
    brand: str = Query(..., description="Phone brand, e.g. 'Motorola'"),
    model_name: str = Query(..., description="Phone model name, e.g. 'Edge 50 Fusion 5G'"),
    limit: int = Query(default=20, ge=1, le=50),
):
    """
    Returns recent spec_extraction_output rows for a phone, newest first.
    Used by the Normalizer UI OutputSelector.

    Accepts brand + model_name and resolves the canonical url_registry_id
    (GSMArena anchor) internally — same pattern as all extraction endpoints.
    This avoids the mismatch where /admin/models returns a non-GSMArena
    url_id as the first row, which never matches spec_extraction_output.

    Unlike /recent-runs (which queries pipeline_runs and never stores output_id),
    this endpoint queries spec_extraction_output directly so output_ids are
    always present.

    Response:
        { "outputs": [ { output_id, extraction_run_id, null_field_count,
                          filled_field_count, run_status, finished_at,
                          schema_version }, ... ] }
    """
    from app.repositories.extraction_repository import (
        fetch_canonical_id_by_brand_model,
        fetch_run_a_outputs_for_phone,
    )
    brand, model_name = _normalize_brand_model(brand, model_name)
    try:
        canonical_url_id = await asyncio.to_thread(
            fetch_canonical_id_by_brand_model, brand, model_name
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=404,
            detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
        )
    try:
        rows = await asyncio.to_thread(
            fetch_run_a_outputs_for_phone, canonical_url_id, limit
        )
    except Exception as exc:
        logger.exception(
            "get_run_a_outputs: DB error for brand=%r model_name=%r", brand, model_name
        )
        raise HTTPException(status_code=500, detail=str(exc))

    # Attach normalized status per output so the Normalizer OutputSelector can
    # badge each row (extracted vs normalized) without a second round-trip.
    try:
        output_ids = [r["output_id"] for r in rows]
        status_map = await asyncio.to_thread(
            fetch_normalization_status_for_outputs, output_ids
        )
        for r in rows:
            info = status_map.get(r["output_id"], {})
            r["is_normalized"] = bool(info.get("is_normalized"))
            r["normalized_id"] = info.get("normalized_id")
    except Exception as exc:
        # Non-fatal: fall back to not-normalized badges if the status join fails.
        logger.warning(
            "get_run_a_outputs: normalized-status join failed (non-fatal): %s", exc
        )
        for r in rows:
            r.setdefault("is_normalized", False)
            r.setdefault("normalized_id", None)

    return {"outputs": rows}


# ---------------------------------------------------------------------------
# GET /extraction/normalized-output/{output_id}  — Normalizer diff bundle
# ---------------------------------------------------------------------------

@router.get("/normalized-output/{output_id}")
async def get_normalized_output(output_id: int):
    """
    Returns the diff bundle for the Normalizer output viewer:
      - raw_partial_json   (left side, always present)
      - normalized_json    (right side, None until normalised)
      - is_normalized, stage (derived pipeline stage)
      - staged[] markers    (field_path → original value + status) so the UI can
        render resolved values as FK numbers and pending values as the original
        string with a yellow indicator

    Raises:
        HTTP 404: output_id not found.
        HTTP 500: unexpected DB error.
    """
    try:
        bundle = await asyncio.to_thread(fetch_normalized_diff_bundle, output_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception(
            "get_normalized_output: DB error for output_id=%d", output_id
        )
        raise HTTPException(status_code=500, detail=str(exc))
    return bundle


# ---------------------------------------------------------------------------
# DELETE /extraction/normalized/{output_id}  — delete normalized result
# ---------------------------------------------------------------------------

@router.delete("/normalized/{output_id}")
@limiter.limit("10/minute")
async def delete_normalized_output(request: Request, output_id: int):
    """
    Deletes the normalization result for an extraction output so the admin can
    re-run the normalizer. Scoped to normalization artifacts only
    (normalized_spec_json + normalization_runs + this phone's normalization
    staging rows).

    Guarded: blocked with HTTP 409 if the phone is already committed to the main
    DB or has been promoted to final_merged_json (in review / enrichment) — the
    derived-stage guard prevents orphaning downstream rows.

    Raises:
        HTTP 404: output_id not found.
        HTTP 409: delete blocked (phone committed / in review).
        HTTP 500: unexpected DB error.
    """
    try:
        deleted = await asyncio.to_thread(delete_normalized_for_output, output_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(
            status_code=409,
            detail={"error": "DELETE_BLOCKED", "message": str(exc)},
        )
    except Exception as exc:
        logger.exception(
            "delete_normalized_output: DB error for output_id=%d", output_id
        )
        raise HTTPException(status_code=500, detail=str(exc))
    return {"output_id": output_id, "deleted": deleted}


# ---------------------------------------------------------------------------
# GET /extraction/recent-runs  — Run history for a phone
# ---------------------------------------------------------------------------

@router.get("/recent-runs")
async def get_recent_runs(
    url_registry_id: int = Query(..., description="pipeline.url_registry.url_id"),
    limit: int = Query(default=10, ge=1, le=50, description="Max rows to return"),
):
    """
    Returns the N most recent pipeline runs for the given phone, ordered
    by started_at DESC.

    Used by the Admin UI to show run history and let the admin re-attach
    to an in-progress run after a page refresh.

    Raises:
        HTTP 500: On unexpected DB error.
    """
    try:
        rows = await asyncio.to_thread(
            fetch_recent_pipeline_runs, url_registry_id, limit
        )
    except Exception as exc:
        logger.exception(
            "get_recent_runs: DB error for url_registry_id=%d", url_registry_id
        )
        raise HTTPException(status_code=500, detail=str(exc))

    return {"url_registry_id": url_registry_id, "runs": rows}


# ---------------------------------------------------------------------------
# GET /extraction/run-a-output  — Run A raw partial_json viewer (Recent Runs)
# ---------------------------------------------------------------------------

@router.get("/run-a-output")
async def get_run_a_output(
    url_registry_id: int = Query(..., description="pipeline.url_registry.url_id"),
):
    """
    Returns the latest Run A spec_extraction_output for a phone, for the Admin
    Extraction UI output viewer (shown when an admin clicks a Run A row).

    pipeline_runs rows carry no output_id, so this resolves by phone + recency
    (newest output_id). Returns {"output": null} when Run A has produced nothing
    yet, so the UI can render an empty state instead of erroring.
    """
    try:
        row = await asyncio.to_thread(
            fetch_latest_run_a_output_for_phone, url_registry_id
        )
    except Exception as exc:
        logger.exception(
            "get_run_a_output: DB error for url_registry_id=%d", url_registry_id
        )
        raise HTTPException(status_code=500, detail=str(exc))
    return {"url_registry_id": url_registry_id, "output": row}


# ---------------------------------------------------------------------------
# GET /extraction/run-b-output  — Run B split view (Stage 1 + Stage 2)
# ---------------------------------------------------------------------------

@router.get("/run-b-output")
async def get_run_b_output(
    url_registry_id: int = Query(..., description="pipeline.url_registry.url_id"),
):
    """
    Returns the full Run B output for a phone, for the Admin UI split view:
      left  = Stage 1 raw candidates grouped per transcript,
      right = final Stage 2 experiences.

    Either side may be empty (Stage 1 ran but not Stage 2, or phone was reset);
    the endpoint returns empty lists rather than erroring so the UI renders
    clean empty states.
    """
    try:
        data = await asyncio.to_thread(fetch_run_b_full_output, url_registry_id)
    except Exception as exc:
        logger.exception(
            "get_run_b_output: DB error for url_registry_id=%d", url_registry_id
        )
        raise HTTPException(status_code=500, detail=str(exc))
    return data


# ---------------------------------------------------------------------------
# DELETE /extraction/reset-run  — Scoped Run A / Run B reset from the UI
# ---------------------------------------------------------------------------

@router.delete("/reset-run")
@limiter.limit("10/minute")
async def reset_extraction_run(
    request: Request,
    url_registry_id: int = Query(..., description="pipeline.url_registry.url_id"),
    run_type: str = Query(..., description="'run_a' or 'run_b'"),
):
    """
    Deletes one run-type's data for a phone and clears its tracking rows, so the
    admin can reset and re-run from the UI.

    Scope is strictly per run-type:
      run_type='run_a' -> spec_extraction_output + spec_extraction_runs +
                          pipeline_runs(run_a). Run B data is untouched.
      run_type='run_b' -> phone_experiences (+ overrides) + candidates +
                          aggregation/extraction runs + pipeline_runs(run_b).
                          Run A data is untouched.

    The shared run_all tracking row is deleted only when NO runs of the other
    type remain visible.

    Destructive and irreversible. The UI requires inline confirm before calling.

    Raises:
        HTTP 400: invalid run_type.
        HTTP 409: Run A reset blocked by a downstream normalization_run.
        HTTP 500: unexpected DB error.
    """
    run_type = (run_type or "").strip().lower()
    if run_type not in ("run_a", "run_b"):
        raise HTTPException(
            status_code=400,
            detail={
                "error": "INVALID_RUN_TYPE",
                "message": "run_type must be 'run_a' or 'run_b'.",
            },
        )

    try:
        if run_type == "run_a":
            deleted = await asyncio.to_thread(reset_run_a_for_phone, url_registry_id)
        else:
            deleted = await asyncio.to_thread(reset_run_b_for_phone, url_registry_id)
    except RuntimeError as exc:
        # Run A normalization guard raises RuntimeError with a clear message.
        raise HTTPException(
            status_code=409,
            detail={"error": "RESET_BLOCKED", "message": str(exc)},
        )
    except Exception as exc:
        logger.exception(
            "reset_extraction_run: DB error url_registry_id=%d run_type=%s",
            url_registry_id, run_type,
        )
        raise HTTPException(status_code=500, detail=str(exc))

    # Clear the shared run_all tile only if the OTHER run-type has no rows left.
    run_all_deleted = 0
    try:
        recent = await asyncio.to_thread(
            fetch_recent_pipeline_runs, url_registry_id, 50
        )
        other = "run_b" if run_type == "run_a" else "run_a"
        other_remaining = any(r.get("run_type") == other for r in recent)
        if not other_remaining:
            run_all_deleted = await asyncio.to_thread(
                delete_run_all_tracking_rows, url_registry_id
            )
    except Exception as exc:
        # Non-fatal: the scoped delete already succeeded.
        logger.warning(
            "reset_extraction_run: run_all cleanup check failed (non-fatal): %s", exc
        )

    logger.info(
        "reset_extraction_run: url_registry_id=%d run_type=%s deleted=%s run_all_deleted=%d",
        url_registry_id, run_type, deleted, run_all_deleted,
    )
    return {
        "url_registry_id": url_registry_id,
        "run_type":        run_type,
        "deleted":         deleted,
        "run_all_deleted": run_all_deleted,
    }


# ---------------------------------------------------------------------------
# Phase 4 - POST /extraction/normalise
# ---------------------------------------------------------------------------

class NormaliseRequest(BaseModel):
    output_id: int


class NormaliseResponse(BaseModel):
    success: bool
    normalized_id: int | None = None
    issue_count: int = 0
    staging_count: int = 0
    resolved_count: int = 0
    remaining_nulls: int = 0
    ready_for_enrichment: bool = False
    message: str


@router.post("/normalise", response_model=NormaliseResponse)
@limiter.limit("20/minute")
async def trigger_normalise(
    request: Request,
    body: NormaliseRequest,
    admin: dict = Depends(get_current_admin),
):
    """
    Triggers Phase 4 normalisation for a completed Run A output.

    Normalisation flow:
      1. Fetches partial_json from spec_extraction_output
      2. Resolves FK strings to lookup PKs via in-memory LOOKUP_CACHE
         (built at startup - zero DB queries per field during resolution)
      3. Strips unit suffixes: "5000mAh"->5000, "8GB"->8, "f/1.8"->1.8
      4. Coerces booleans: "true"/"yes"->True, "false"/"no"->False
      5. Validates numeric ranges - out-of-range values nulled + logged
      6. Discards RUN_C_CALCULATED_FIELDS if LLM included them
      7. Sends unresolvable values to lookup_value_staging for human review
      8. Writes normalized_spec_json to pipeline.normalized_spec

    Raises:
        HTTP 404: If output_id not found in spec_extraction_output.
        HTTP 500: On normalisation error.
    """
    try:
        result = await run_normalisation(output_id=body.output_id)
        log_action(
            action_type="normalize_trigger", admin=admin, request=request,
            target_kind="output", target_id=body.output_id,
            metadata={"normalized_id": result.get("normalized_id"),
                      "staging_count": result.get("staging_count")},
        )
        return NormaliseResponse(**result)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception(
            "trigger_normalise: unexpected error for output_id=%d", body.output_id
        )
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/cache/refresh", status_code=200)
async def refresh_lookup_cache():
    """
    Forces a full rebuild of the in-memory LOOKUP_CACHE from all lookup tables.
    Use after seeding new lookup values so they are immediately available
    to the normaliser without a server restart.

    Returns:
        {"message": "LOOKUP_CACHE refreshed. N tables loaded."}
    """
    from app.services.normalizer import build_lookup_cache, LOOKUP_CACHE
    from app.api.admin_lookup import _SCHEMA_CACHE
    _SCHEMA_CACHE.clear()
    logger.info("cache/refresh: _SCHEMA_CACHE cleared.")
    await build_lookup_cache()
    return {"message": f"LOOKUP_CACHE refreshed. {len(LOOKUP_CACHE)} tables loaded."}

# ---------------------------------------------------------------------------
# Phase 5 — POST /extraction/gaps
# ---------------------------------------------------------------------------

class GapAnalysisRequest(BaseModel):
    normalized_id: int


class GapAnalysisResponse(BaseModel):
    success: bool
    normalized_id: int
    gaps_found: int
    missing_field_ids: list[int]
    message: str


@router.post("/gaps", response_model=GapAnalysisResponse)
@limiter.limit("20/minute")
async def trigger_gap_analysis(request: Request, body: GapAnalysisRequest):
    """
    Triggers Phase 5 gap analysis on a completed normalisation output.

    Gap analysis flow:
      1. Fetches normalized_json from normalized_spec_json
      2. Walks the JSON for every null scalar or empty array
      3. For each gap, creates a pipeline.missing_fields_log row with:
           - field_type:  type_a (scalar) | type_b (junction table array)
           - priority:    high | medium (from FIELD_PRIORITY_MAP)
           - site_hint:   domain to target for enrichment search
      4. For type_b gaps on phones already committed to mainDB:
           Creates type_b_gap_candidates rows (what already exists vs what is missing)
      5. Returns the list of missing_field_id values created

    Prerequisites:
      - Phase 4 normalisation must have completed (normalized_id must exist)
      - url_registry row must exist for the phone

    Args:
        normalized_id: pipeline.normalized_spec_json.normalized_id to analyse.

    Returns:
        gaps_found (count), missing_field_ids (list of created log row IDs).

    Raises:
        HTTP 404: If normalized_id not found.
        HTTP 500: On analysis error.
    """
    try:
        missing_field_ids = await detect_missing_fields(
            normalized_id=body.normalized_id
        )
        return GapAnalysisResponse(
            success=True,
            normalized_id=body.normalized_id,
            gaps_found=len(missing_field_ids),
            missing_field_ids=missing_field_ids,
            message=(
                f"Gap analysis complete. {len(missing_field_ids)} missing fields logged."
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception(
            "trigger_gap_analysis: unexpected error for normalized_id=%d",
            body.normalized_id,
        )
        raise HTTPException(status_code=500, detail=str(exc))


# ---------------------------------------------------------------------------
# Phase 6 — Enrichment
# ---------------------------------------------------------------------------

class ResolveConflictsResponse(BaseModel):
    success:             bool
    final_id:            int
    flagged_count:       int
    auto_resolved_count: int
    fill_count:          int
    concordant_count:    int
    message:             str


class PromoteNormalizedRequest(BaseModel):
    normalized_id: int


class EnrichRequest(BaseModel):
    normalized_id: int
    brand: str
    model_name: str


class EnrichResponse(BaseModel):
    success: bool
    enrichment_run_id: int
    fields_targeted: int = 0       # E10 fix
    fields_resolved: int
    total_api_cost_inr: float = 0.0  # E10 fix
    message: str


@router.post("/enrich", response_model=EnrichResponse)
@limiter.limit("20/minute")
async def trigger_enrichment(
    request: Request,
    body: EnrichRequest,
    admin: dict = Depends(get_current_admin),
) -> EnrichResponse:
    """
    Phase 6 — Enrichment.

    Fires one Gemini grounded search query per pending missing field for the
    given phone. Stores candidates in enrichment_field_candidates with both
    raw and adjusted confidence, and auto-selects where rules allow.

    Body:
        normalized_id  int  — pipeline.normalized_spec_json.normalized_id
        brand          str  — phone brand, e.g. "Samsung"
        model          str  — phone model, e.g. "Galaxy S25 Ultra"

    Returns:
        success (bool), enrichment_run_id, fields_resolved.

    Raises:
        HTTP 404: If normalized_id not found.
        HTTP 500: On unexpected error.
    """
    try:
        result = await run_enrichment(
            normalized_id=body.normalized_id,
            brand=body.brand,
            model=body.model_name,
        )
        log_action(
            action_type="enrich_trigger", admin=admin, request=request,
            target_kind="phone", target_id=body.normalized_id,
            target_label=f"{body.brand} {body.model_name}".strip(),
            metadata={"normalized_id": body.normalized_id,
                      "enrichment_run_id": result.get("enrichment_run_id"),
                      "fields_resolved": result.get("fields_resolved"),
                      "cost_inr": result.get("total_api_cost_inr")},
        )
        return EnrichResponse(
            success=result["success"],
            enrichment_run_id=result["enrichment_run_id"],
            fields_targeted=result.get("fields_targeted", 0),     # E10 fix
            fields_resolved=result["fields_resolved"],
            total_api_cost_inr=result.get("total_api_cost_inr", 0.0),  # E10 fix
            message=(
                f"Enrichment complete. "
                f"{result['fields_resolved']}/{result.get('fields_targeted', '?')} "
                f"field(s) resolved — ₹{result.get('total_api_cost_inr', 0.0):.2f} "
                f"(run_id={result['enrichment_run_id']})."
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception(
            "trigger_enrichment: unexpected error for normalized_id=%d",
            body.normalized_id,
        )
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/promote-normalized", response_model=ResolveConflictsResponse)
@limiter.limit("20/minute")
async def trigger_promote_normalized(request: Request, body: PromoteNormalizedRequest):
    """
    Skip-enrichment fast-path.

    Promotes normalized_spec_json directly to final_merged_json without
    running gap analysis, enrichment, or conflict resolution.

    Use when you want to review and fill null fields manually in the Admin UI
    rather than running the enrichment pipeline.

    Body:
        normalized_id: pipeline.normalized_spec_json.normalized_id

    Returns:
        final_id, all conflict counts as zero.

    Raises:
        HTTP 404: If normalized_id not found.
        HTTP 500: On unexpected error.
    """
    logger.info(
        "trigger_promote_normalized: normalized_id=%d",
        body.normalized_id,
    )
    try:
        result = await promote_normalized_to_final(body.normalized_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception(
            "trigger_promote_normalized: unexpected error normalized_id=%d",
            body.normalized_id,
        )
        raise HTTPException(status_code=500, detail=str(exc))

    return ResolveConflictsResponse(
        success=True,
        final_id=result["final_id"],
        flagged_count=0,
        auto_resolved_count=0,
        fill_count=0,
        concordant_count=0,
        message=(
            f"Normalized spec promoted directly to final_merged_json "
            f"(final_id={result['final_id']}). No enrichment was run."
        ),
    )


# ===========================================================================
# Phase 7 — Conflict Resolution
# ===========================================================================

class ResolveConflictsRequest(BaseModel):
    normalized_id:     int
    enrichment_run_id: int


@router.post("/resolve-conflicts", response_model=ResolveConflictsResponse)
@limiter.limit("20/minute")
async def trigger_conflict_resolution(request: Request, body: ResolveConflictsRequest):
    """
    Phase 7 — Conflict Resolution.

    1. Detects genuine conflicts between Run A normalized values and selected
       enrichment candidates.
    2. Auto-resolves conflicts where source tier or confidence is decisive.
    3. Flags ambiguous conflicts for admin review.
    4. Builds (or updates) the final_merged_json artifact.

    Body:
        normalized_id:     Normalized spec JSON row to process.
        enrichment_run_id: The enrichment run to compare against.

    Returns:
        final_id, flagged_count, auto_resolved_count, fill_count, concordant_count
    """
    logger.info(
        "trigger_conflict_resolution: normalized_id=%d enrichment_run_id=%d",
        body.normalized_id, body.enrichment_run_id,
    )
    try:
        conflict_result = await detect_and_resolve_conflicts(body.normalized_id,  body.enrichment_run_id)
    except Exception as exc:
        logger.exception(
            "trigger_conflict_resolution: conflict detection failed normalized_id=%d",
            body.normalized_id,
        )
        raise HTTPException(status_code=500, detail=str(exc))

    try:
        final_id = await build_final_merged_json(body.normalized_id, body.enrichment_run_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception(
            "trigger_conflict_resolution: build_final_merged_json failed after "
            "successful conflict detection. normalized_id=%d",
            body.normalized_id,
        )
        raise HTTPException(
            status_code=500,
            detail={
                "error": "PARTIAL_FAILURE",
                "message": (
                    "Conflict detection succeeded but final merge failed. "
                    "Re-run /resolve-conflicts — detection is idempotent. "
                    f"Error: {exc}"
                ),
            },
        )

    return ResolveConflictsResponse(
        success=True,
        final_id=final_id,
        flagged_count=conflict_result["flagged_count"],
        auto_resolved_count=conflict_result["auto_resolved_count"],
        fill_count=conflict_result["fill_count"],
        concordant_count=conflict_result["concordant_count"],
        message=(
            f"Conflict resolution complete. "
            f"auto_resolved={conflict_result['auto_resolved_count']} "
            f"fills={conflict_result['fill_count']} "
            f"flagged={conflict_result['flagged_count']} "
            f"concordant={conflict_result['concordant_count']} "
            f"(final_id={final_id})."
        ),
    )


# ===========================================================================
# Phase 7.5 — Pre-UI System Validation
# ===========================================================================

class PreUIValidationRequest(BaseModel):
    final_id:        int
    url_registry_id: int
    normalized_id:   int


class PreUIValidationResponse(BaseModel):
    passed:         bool
    pre_ui_val_id:  int
    error_count:    int
    warning_count:  int
    errors:         list[dict]
    warnings:       list[dict]
    message:        str


@router.post("/validate-pre-ui", response_model=PreUIValidationResponse)
async def trigger_pre_ui_validation(body: PreUIValidationRequest):
    """
    Phase 7.5 — Layer 1 Pre-UI System Validation.

    Runs structural and integrity checks on the final_merged_json before
    surfacing it to the admin gate. Uses Pydantic/Python only — zero API cost.

    Hard blocks (errors): schema violations, missing required fields, type errors.
    Non-blocking (warnings): missing evidence, low confidence, no Run B entries.

    Body:
        final_id:        The final_merged_json row to validate.
        url_registry_id: For evidence and experience checks.
        normalized_id:   For persisting pre_ui_validation_runs.
    """
    logger.info(
        "trigger_pre_ui_validation: final_id=%d normalized_id=%d",
        body.final_id, body.normalized_id,
    )
    try:
        result = await run_pre_ui_validation(
            final_id=body.final_id,
            url_registry_id=body.url_registry_id,
            normalized_id=body.normalized_id,
        )
        return PreUIValidationResponse(
            passed=result["passed"],
            pre_ui_val_id=result["pre_ui_val_id"],
            error_count=len(result["errors"]),
            warning_count=len(result["warnings"]),
            errors=result["errors"],
            warnings=result["warnings"],
            message=(
                "Validation passed — admin gate may open."
                if result["passed"]
                else (
                    f"Validation FAILED — {len(result['errors'])} hard error(s). "
                    f"Admin gate is blocked."
                )
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception(
            "trigger_pre_ui_validation: unexpected error final_id=%d",
            body.final_id,
        )
        raise HTTPException(status_code=500, detail=str(exc))


@router.get(
    "/validation-status-pre-ui/{final_id}",
    response_model=dict,
)
async def get_pre_ui_validation_status_endpoint(final_id: int):
    """
    Phase 7.5 — Returns the latest pre_ui_validation_runs result for a final_id.

    Looks up the normalized_id via final_merged_json, then queries
    pre_ui_validation_runs for the most recent result.

    Returns 404 if the final_id does not exist.
    Returns {"status": "not_run"} if validation has not been run yet.
    """
    from app.repositories.extraction_repository import fetch_final_merged_json
    try:
        final_row = await asyncio.to_thread(fetch_final_merged_json, final_id)
        if final_row is None:
            raise HTTPException(
                status_code=404,
                detail=f"final_id={final_id} not found in final_merged_json.",
            )
        normalized_id = final_row["normalized_id"]
        result = await get_pre_ui_validation_status(normalized_id)
        if result is None:
            return {"status": "not_run", "final_id": final_id, "normalized_id": normalized_id}
        return result
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception(
            "get_pre_ui_validation_status_endpoint: error for final_id=%d", final_id
        )
        raise HTTPException(status_code=500, detail=str(exc))
