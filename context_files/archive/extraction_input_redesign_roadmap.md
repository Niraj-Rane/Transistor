# Extraction Input Redesign — Implementation Roadmap
## For: Antigravity (AI Coding Agent)
## Phase: L8 — API Contract Refactor + Auto Pre-Extraction Validation

---

## Overview

This document specifies **all changes required** to implement:

1. Unified `brand + model_name` input for both Auto and Manual extraction modes
2. Removal of `canonical_url_id` from the public API contract
3. Manual mode ID ownership validation (cross-phone contamination guard)
4. Automatic pre-extraction validation on every run trigger
5. Structured error responses across all extraction endpoints

**Files to modify:** 2 files only.
- `app/api/extraction.py`
- `app/repositories/extraction_repository.py`

**Files that must NOT be touched:**
- `app/services/langextract_run_a.py`
- `app/services/langextract_run_b.py`
- `app/services/validation_service.py`
- `app/services/commit_orchestrator.py`
- `app/api/approval.py`
- `app/api/admin_lookup.py`
- All other repositories
- All DB schema / migrations

---

## Architecture Context

```
BEFORE (current):
  Manual mode: { canonical_url_id, raw_source_ids, raw_transcript_ids }
  Auto mode:   { brand, model_name, auto_resolve: true }

AFTER (new):
  Manual mode: { brand, model_name, auto_resolve: false, raw_source_ids, raw_transcript_ids }
  Auto mode:   { brand, model_name, auto_resolve: true }

Internal flow (unchanged by callers, handled by backend):
  brand + model_name
    ↓
  fetch_canonical_id_by_brand_model()  ← always runs, both modes
    ↓
  canonical_url_id  ← internal variable, never returned to caller in error paths
    ↓
  AUTO: fetch_sources_for_run_phone()  ← resolves all IDs from DB
  MANUAL: validate_source_ids_belong_to_phone()  ← validates caller-supplied IDs
    ↓
  run_pre_extraction_validation()  ← always runs, both modes, fresh check
    ↓
  run_spec_extraction_lx() / run_experience_extraction_batch()  ← unchanged
```

---

## IMPORTANT: Do Not Change

The service-layer gate check inside `run_spec_extraction_lx()` at Step 0:

```python
validation = await asyncio.to_thread(fetch_latest_validation, url_registry_id)
if not validation or not validation.get("can_proceed"):
    raise ValueError(f"{_GATE_ERROR_PREFIX} ...")
```

**Leave this completely untouched.** It acts as defence-in-depth. Since
`run_pre_extraction_validation()` in the API layer writes a fresh record before
calling the service, this check will always read the fresh record and pass under
normal conditions. Do not remove or modify it.

---

## File 1: `app/repositories/extraction_repository.py`

### Change 1.1 — Add new function `validate_source_ids_belong_to_phone`

Add this function at the bottom of the **Phase L6 section** (after
`fetch_sources_for_run_phone`, before `fetch_run_jsonl_path`).

```python
def validate_source_ids_belong_to_phone(
    canonical_url_id: int,
    raw_source_ids: list[int],
    raw_transcript_ids: list[int],
) -> dict:
    """
    Validates that all provided IDs belong to the phone identified by canonical_url_id.

    SECURITY INVARIANT: In manual mode the admin selects IDs from a UI checklist.
    This function ensures no ID from a different phone has been passed — either
    by mistake or by a direct API call bypassing the UI.

    For raw_source_ids:
        Checks raw_scraped_data.url_registry_id == canonical_url_id for every ID.

    For raw_transcript_ids:
        Resolves youtube_raw_transcript_data → video_registry_id →
        youtube_video_url_registry.url_registry_id and checks it equals
        canonical_url_id for every transcript ID.

    Returns:
        {
            "valid":                  bool,
            "foreign_source_ids":     list[int],  — raw_ids from wrong phone
            "foreign_transcript_ids": list[int],  — transcript_ids from wrong phone
        }
        "valid" is True only when BOTH foreign lists are empty.

    Raises:
        Nothing. All DB errors are swallowed and treated as invalid (safe default).
    """
    client = get_client()
    foreign_source_ids: list[int] = []
    foreign_transcript_ids: list[int] = []

    # ── Check raw_source_ids ownership ──────────────────────────────────────
    if raw_source_ids:
        try:
            result = (
                client
                .schema("pipeline")
                .table("raw_scraped_data")
                .select("raw_id, url_registry_id")
                .in_("raw_id", raw_source_ids)
                .execute()
            )
            for row in (result.data or []):
                if row["url_registry_id"] != canonical_url_id:
                    foreign_source_ids.append(row["raw_id"])
        except Exception:
            # On any DB error treat ALL supplied IDs as unverified — safe default.
            foreign_source_ids = list(raw_source_ids)

    # ── Check raw_transcript_ids ownership ──────────────────────────────────
    if raw_transcript_ids:
        try:
            # Step 1: raw_transcript_id → video_registry_id
            transcript_result = (
                client
                .schema("pipeline")
                .table("youtube_raw_transcript_data")
                .select("raw_transcript_id, video_registry_id")
                .in_("raw_transcript_id", raw_transcript_ids)
                .execute()
            )
            transcript_rows = transcript_result.data or []

            # Map: raw_transcript_id → video_registry_id
            tid_to_vid: dict[int, int] = {
                r["raw_transcript_id"]: r["video_registry_id"]
                for r in transcript_rows
            }

            if tid_to_vid:
                # Step 2: video_registry_id → url_registry_id
                vr_result = (
                    client
                    .schema("pipeline")
                    .table("youtube_video_url_registry")
                    .select("video_registry_id, url_registry_id")
                    .in_("video_registry_id", list(tid_to_vid.values()))
                    .execute()
                )
                # Map: video_registry_id → url_registry_id
                vid_to_owner: dict[int, int] = {
                    r["video_registry_id"]: r["url_registry_id"]
                    for r in (vr_result.data or [])
                }

                for transcript_id, video_id in tid_to_vid.items():
                    owner = vid_to_owner.get(video_id)
                    if owner != canonical_url_id:
                        foreign_transcript_ids.append(transcript_id)

            # Transcripts whose raw_transcript_id was not found in DB at all
            missing_in_db = set(raw_transcript_ids) - set(tid_to_vid.keys())
            foreign_transcript_ids.extend(sorted(missing_in_db))

        except Exception:
            # On any DB error treat ALL supplied transcript IDs as unverified.
            foreign_transcript_ids = list(raw_transcript_ids)

    return {
        "valid":                  not foreign_source_ids and not foreign_transcript_ids,
        "foreign_source_ids":     foreign_source_ids,
        "foreign_transcript_ids": foreign_transcript_ids,
    }
```

---

## File 2: `app/api/extraction.py`

All changes are in this file. Apply them in order.

---

### Change 2.1 — Add new import

Add `validate_source_ids_belong_to_phone` to the repository imports at the top of
`trigger_run_a`, `trigger_run_b`, and `trigger_run_all`. Since these currently use
local inline imports, the cleanest approach is to add it to the top-of-file imports
alongside the other repository imports, or keep the inline import pattern — either
works. The inline pattern is already used; keep it consistent.

No top-of-file import change needed if using the inline pattern (see handler changes
below).

---

### Change 2.2 — Replace `ValidateRequest` model

**Find and replace this entire class:**

```python
# BEFORE:
class ValidateRequest(BaseModel):
    canonical_url_id: int
```

```python
# AFTER:
class ValidateRequest(BaseModel):
    """
    Request model for POST /extraction/validate.

    Accepts brand + model_name instead of canonical_url_id.
    The backend resolves canonical_url_id internally via the GSMArena anchor.
    Both fields are stripped of whitespace before use.
    """
    brand:      str
    model_name: str
```

---

### Change 2.3 — Replace `ExtractionRequest` model

**Find and replace this entire class:**

```python
# BEFORE:
class ExtractionRequest(BaseModel):
    """
    Unified request model for all three extraction endpoints.

    MODES — exactly one must be active:

    MANUAL mode (auto_resolve=False):
        Required: canonical_url_id, raw_source_ids (for run-a and run-all)
        Optional: raw_transcript_ids (for run-b and run-all)
        Validation: canonical_url_id must be present; raw_source_ids must be non-empty
                    for run-a; raw_transcript_ids must be non-empty for run-b.

    AUTO mode (auto_resolve=True):
        Required: brand, model_name
        Forbidden: canonical_url_id, raw_source_ids, raw_transcript_ids
        Validation: brand and model_name must both be present.
                    auto-resolve must find exactly one phone; 0 results → 404.

    STRICT RULES (enforced in _validate_extraction_request helper):
        - auto_resolve=True + any manual ID field present → HTTP 400
        - auto_resolve=False + canonical_url_id missing → HTTP 400
        - auto_resolve=True + brand or model_name missing → HTTP 400
        - auto_resolve=True + resolver finds 0 phones → HTTP 404
    """
    model_config = {"protected_namespaces": ()}

    # Mode toggle — required, no default to force explicit caller decision
    auto_resolve: bool

    # Manual mode fields
    canonical_url_id: int | None = None
    raw_source_ids: list[int] = []
    raw_transcript_ids: list[int] = []

    # Auto mode fields
    brand: str | None = None
    model_name: str | None = None

    # Shared
    schema_version: str = "v2"
```

```python
# AFTER:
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
```

---

### Change 2.4 — Add `_normalize_brand_model` helper

Add this new helper function immediately **before** `_validate_extraction_request`:

```python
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
```

---

### Change 2.5 — Replace `_validate_extraction_request` function

**Find and replace this entire function:**

```python
# BEFORE:
def _validate_extraction_request(
    body: ExtractionRequest,
    requires_sources: bool = True,
    requires_transcripts: bool = False,
) -> None:
    ...
    if body.auto_resolve:
        manual_fields_present = any([
            body.canonical_url_id is not None,
            len(body.raw_source_ids) > 0,
            len(body.raw_transcript_ids) > 0,
        ])
        if manual_fields_present:
            raise HTTPException(...)
        if not body.brand or not body.model_name:
            raise HTTPException(...)
    else:
        if body.canonical_url_id is None:
            raise HTTPException(...)
        if requires_sources and not body.raw_source_ids:
            raise HTTPException(...)
        if requires_transcripts and not body.raw_transcript_ids:
            raise HTTPException(...)
```

```python
# AFTER:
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
```

---

### Change 2.6 — Replace `validate_phone` handler

**Find and replace this entire endpoint handler:**

```python
# BEFORE:
@router.post("/validate", response_model=ValidationStatusResponse)
async def validate_phone(body: ValidateRequest):
    try:
        record = await run_pre_extraction_validation(
            canonical_url_id=body.canonical_url_id,
            validated_by="admin_manual",
        )
        return record
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception(
            "validate_phone: unexpected error for canonical_url_id=%d",
            body.canonical_url_id,
        )
        raise HTTPException(status_code=500, detail=str(exc))
```

```python
# AFTER:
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
```

---

### Change 2.7 — Replace `trigger_run_a` handler

**Find and replace the entire `trigger_run_a` handler** (from `@router.post("/run-a"...`
to the end of the function). Replace with:

```python
@router.post("/run-a", response_model=RunAResponse)
@limiter.limit("10/minute")
async def trigger_run_a(request: Request, body: ExtractionRequest):
    """
    POST /extraction/run-a — Spec extraction (Run A) for one phone.

    MODES:
      Auto   (auto_resolve=true):  Requires brand + model_name only.
                                   Backend resolves ALL source IDs from DB.
                                   Uses best_transcript_id (largest file_size_bytes).
      Manual (auto_resolve=false): Requires brand + model_name + raw_source_ids.
                                   Optional: raw_transcript_ids (first is used for Run A).
                                   Backend validates all IDs belong to this phone.

    Both modes:
      - Resolve canonical_url_id from brand + model_name (GSMArena anchor).
      - Run pre-extraction validation automatically (fresh check, writes new record).
      - Enforce the Phase 1 validation gate (can_proceed=true).

    Raises:
        HTTP 400: Mode validation failure or cross-phone IDs detected.
        HTTP 404: Phone not found in DB.
        HTTP 422: Pre-extraction validation failed (blocking reasons returned).
        HTTP 429: Rate limit exceeded (10/minute).
        HTTP 500: Extraction or storage error.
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

        raw_source_ids    = resolved["raw_source_ids"]
        best_transcript_id = resolved["best_transcript_id"]

        if not raw_source_ids:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "NO_SOURCES_AVAILABLE",
                    "message": (
                        f"No scraped sources found for {brand!r} {model_name!r}. "
                        "Run the scraper before triggering extraction."
                    ),
                },
            )

        logger.info(
            "trigger_run_a [auto]: canonical_url_id=%d brand=%r model=%r "
            "sources=%s best_transcript=%s",
            canonical_url_id, brand, model_name, raw_source_ids, best_transcript_id,
        )

    else:
        # Manual mode — use caller-supplied IDs after ownership validation
        raw_source_ids     = body.raw_source_ids
        raw_transcript_ids = body.raw_transcript_ids
        best_transcript_id = raw_transcript_ids[0] if raw_transcript_ids else None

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
                        "One or more provided IDs do not belong to the selected phone "
                        f"({brand!r} {model_name!r}). Cross-phone extraction is not allowed."
                    ),
                    "foreign_source_ids":     ownership["foreign_source_ids"],
                    "foreign_transcript_ids": ownership["foreign_transcript_ids"],
                },
            )

        logger.info(
            "trigger_run_a [manual]: canonical_url_id=%d brand=%r model=%r "
            "sources=%s transcript=%s",
            canonical_url_id, brand, model_name, raw_source_ids, best_transcript_id,
        )

    # ── Step 3: Auto pre-extraction validation (both modes) ─────────────────
    # Runs a fresh full validation check and writes a new pre_extraction_validation row.
    # The service-layer gate inside run_spec_extraction_lx will read this fresh record.
    try:
        val = await run_pre_extraction_validation(
            canonical_url_id=canonical_url_id,
            validated_by="auto_pre_run",
        )
    except Exception as exc:
        logger.exception(
            "trigger_run_a: pre-validation error for canonical_url_id=%d: %s",
            canonical_url_id, exc,
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "INTERNAL_ERROR", "message": f"Pre-validation failed: {exc}"},
        )

    if not val["can_proceed"]:
        raise HTTPException(
            status_code=422,
            detail={
                "error":            "PRE_VALIDATION_FAILED",
                "message":          "Pre-extraction validation did not pass. See blocking_reasons.",
                "blocking_reasons": val["blocking_reasons"],
                "warnings":         val["warnings"],
            },
        )

    # ── Step 4: Run A ────────────────────────────────────────────────────────
    try:
        result = await run_spec_extraction_lx(
            url_registry_id=canonical_url_id,
            raw_source_ids=raw_source_ids,
            raw_transcript_id=best_transcript_id,
            brand=brand,
            model_name=model_name,
            schema_version=body.schema_version,
        )
        return RunAResponse(**result)
    except ValueError as exc:
        if str(exc).startswith(_GATE_ERROR_PREFIX):
            raise HTTPException(
                status_code=422,
                detail={"error": "EXTRACTION_GATE_FAILED", "message": str(exc)},
            )
        raise HTTPException(
            status_code=404,
            detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
        )
    except Exception as exc:
        logger.exception(
            "trigger_run_a: unexpected error for canonical_url_id=%d", canonical_url_id
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "INTERNAL_ERROR", "message": str(exc)},
        )
```

---

### Change 2.8 — Replace `trigger_run_b` handler

**Find and replace the entire `trigger_run_b` handler.** Replace with:

```python
@router.post("/run-b", response_model=RunBResult)
@limiter.limit("10/minute")
async def trigger_run_b(request: Request, body: ExtractionRequest):
    """
    POST /extraction/run-b — Experience extraction (Run B) for one phone.

    Fires one LangExtract call per transcript, parallel, semaphore-capped at 5.

    MODES:
      Auto   (auto_resolve=true):  Requires brand + model_name only.
                                   Backend resolves ALL fetched transcripts from DB.
      Manual (auto_resolve=false): Requires brand + model_name + raw_transcript_ids.
                                   Backend validates all transcript IDs belong to phone.

    Both modes:
      - Resolve canonical_url_id from brand + model_name.
      - Run pre-extraction validation automatically.

    Raises:
        HTTP 400: Mode validation failure, no transcripts available, or cross-phone IDs.
        HTTP 404: Phone not found in DB.
        HTTP 422: Pre-extraction validation failed.
        HTTP 429: Rate limit exceeded (10/minute).
        HTTP 500: Extraction error.
    """
    from app.repositories.extraction_repository import (
        fetch_canonical_id_by_brand_model,
        fetch_sources_for_run_phone,
        validate_source_ids_belong_to_phone,
    )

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

    # ── Step 2: Resolve / validate transcript IDs (mode-specific) ───────────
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
                        f"No fetched transcripts found for {brand!r} {model_name!r} "
                        f"(canonical_url_id={canonical_url_id}, status='fetched_raw'). "
                        "Fetch YouTube transcripts before running Run B."
                    ),
                },
            )

        logger.info(
            "trigger_run_b [auto]: canonical_url_id=%d brand=%r model=%r transcripts=%s",
            canonical_url_id, brand, model_name, raw_transcript_ids,
        )

    else:
        # Manual mode — use caller-supplied transcript IDs after ownership validation
        raw_transcript_ids = body.raw_transcript_ids

        ownership = await asyncio.to_thread(
            validate_source_ids_belong_to_phone,
            canonical_url_id,
            [],               # no raw_source_ids to check for run-b
            raw_transcript_ids,
        )
        if not ownership["valid"]:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "FOREIGN_IDS_DETECTED",
                    "message": (
                        "One or more provided transcript IDs do not belong to the "
                        f"selected phone ({brand!r} {model_name!r}). "
                        "Cross-phone extraction is not allowed."
                    ),
                    "foreign_source_ids":     ownership["foreign_source_ids"],
                    "foreign_transcript_ids": ownership["foreign_transcript_ids"],
                },
            )

        logger.info(
            "trigger_run_b [manual]: canonical_url_id=%d brand=%r model=%r transcripts=%s",
            canonical_url_id, brand, model_name, raw_transcript_ids,
        )

    # ── Step 3: Auto pre-extraction validation (both modes) ─────────────────
    try:
        val = await run_pre_extraction_validation(
            canonical_url_id=canonical_url_id,
            validated_by="auto_pre_run",
        )
    except Exception as exc:
        logger.exception(
            "trigger_run_b: pre-validation error for canonical_url_id=%d: %s",
            canonical_url_id, exc,
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "INTERNAL_ERROR", "message": f"Pre-validation failed: {exc}"},
        )

    if not val["can_proceed"]:
        raise HTTPException(
            status_code=422,
            detail={
                "error":            "PRE_VALIDATION_FAILED",
                "message":          "Pre-extraction validation did not pass. See blocking_reasons.",
                "blocking_reasons": val["blocking_reasons"],
                "warnings":         val["warnings"],
            },
        )

    # ── Step 4: Run B ────────────────────────────────────────────────────────
    try:
        run_b_raw = await run_experience_extraction_batch(
            url_registry_id=canonical_url_id,
            raw_transcript_ids=raw_transcript_ids,
            brand=brand,
            model_name=model_name,
            schema_version=body.schema_version,
        )
    except ValueError as exc:
        if str(exc).startswith(_GATE_ERROR_PREFIX):
            raise HTTPException(
                status_code=422,
                detail={"error": "EXTRACTION_GATE_FAILED", "message": str(exc)},
            )
        raise HTTPException(
            status_code=404,
            detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
        )
    except Exception as exc:
        logger.exception(
            "trigger_run_b: unexpected error for canonical_url_id=%d", canonical_url_id
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "INTERNAL_ERROR", "message": str(exc)},
        )

    # Process batch results (logic unchanged from original)
    successes = [r for r in run_b_raw if isinstance(r, dict) and r.get("success")]
    failures  = [r for r in run_b_raw if isinstance(r, Exception)]
    total_extracted = sum(r.get("experiences_extracted", 0) for r in successes)
    total_filtered  = sum(r.get("experiences_filtered",  0) for r in successes)
    best_exp_run_id = successes[0].get("exp_run_id") if successes else None

    return RunBResult(
        success=len(failures) == 0,
        exp_run_id=best_exp_run_id,
        experiences_extracted=total_extracted,
        experiences_filtered=total_filtered,
        transcripts_processed=len(successes),
        transcripts_failed=len(failures),
        message=(
            f"Run B (LX) complete. {len(successes)}/{len(run_b_raw)} transcripts "
            f"succeeded. {total_extracted} experiences extracted, "
            f"{total_filtered} below confidence threshold."
        ),
        error=str(failures[0]) if failures else None,
    )
```

---

### Change 2.9 — Replace `trigger_run_all` handler

**Find and replace the entire `trigger_run_all` handler.** Replace with:

```python
@router.post("/run-all", response_model=RunAllResponse)
@limiter.limit("5/minute")
async def trigger_run_all(request: Request, body: ExtractionRequest):
    """
    POST /extraction/run-all — Run A + Run B in parallel for one phone.

    MODES:
      Auto   (auto_resolve=true):  Requires brand + model_name only.
                                   Run A uses best_transcript_id.
                                   Run B uses ALL fetched transcripts.
      Manual (auto_resolve=false): Requires brand + model_name + raw_source_ids.
                                   raw_transcript_ids is optional (Run B skipped if empty).
                                   Backend validates all IDs belong to this phone.

    Gate check:
      Pre-extraction validation is run ONCE before asyncio.gather.
      If it fails, a single HTTP 422 is returned — no run records are created.

    Run A and Run B are parallel (asyncio.gather). Failure of one does NOT block
    the other. Both results are returned independently in RunAllResponse.

    Raises:
        HTTP 400: Mode validation failure or cross-phone IDs.
        HTTP 404: Phone not found.
        HTTP 422: Pre-extraction validation failed (single check, before both runs).
        HTTP 429: Rate limit exceeded (5/minute).
        HTTP 500: Unexpected orchestration error.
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

    # ── Step 2: Resolve / validate source + transcript IDs (mode-specific) ──
    if body.auto_resolve:
        try:
            resolved = await asyncio.to_thread(fetch_sources_for_run_phone, canonical_url_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=404,
                detail={"error": "PHONE_NOT_FOUND", "message": str(exc)},
            )

        raw_source_ids     = resolved["raw_source_ids"]
        raw_transcript_ids = resolved["raw_transcript_ids"]
        best_transcript_id = resolved["best_transcript_id"]

        if not raw_source_ids:
            raise HTTPException(
                status_code=400,
                detail={
                    "error":   "NO_SOURCES_AVAILABLE",
                    "message": (
                        f"No scraped sources found for {brand!r} {model_name!r}. "
                        "Run the scraper before triggering extraction."
                    ),
                },
            )

        logger.info(
            "trigger_run_all [auto]: canonical_url_id=%d brand=%r model=%r "
            "sources=%s transcripts=%s best_transcript=%s",
            canonical_url_id, brand, model_name,
            raw_source_ids, raw_transcript_ids, best_transcript_id,
        )

    else:
        # Manual mode — use caller-supplied IDs after ownership validation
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
                        "One or more provided IDs do not belong to the selected phone "
                        f"({brand!r} {model_name!r}). Cross-phone extraction is not allowed."
                    ),
                    "foreign_source_ids":     ownership["foreign_source_ids"],
                    "foreign_transcript_ids": ownership["foreign_transcript_ids"],
                },
            )

        # Determine best transcript for Run A from caller's list.
        # Use the first ID in the list — caller is responsible for ordering
        # (the UI should present transcripts sorted by relevance/size).
        best_transcript_id = raw_transcript_ids[0] if raw_transcript_ids else None

        logger.info(
            "trigger_run_all [manual]: canonical_url_id=%d brand=%r model=%r "
            "sources=%s transcripts=%s best_transcript=%s",
            canonical_url_id, brand, model_name,
            raw_source_ids, raw_transcript_ids, best_transcript_id,
        )

    # ── Step 3: Single pre-extraction validation BEFORE asyncio.gather ───────
    # This is the single gate check for both Run A and Run B.
    # Replacing the old get_validation_status() call (FIX BUG-7) with a full
    # re-run so the record is always fresh at run time.
    try:
        val = await run_pre_extraction_validation(
            canonical_url_id=canonical_url_id,
            validated_by="auto_pre_run",
        )
    except Exception as exc:
        logger.exception(
            "trigger_run_all: pre-validation error for canonical_url_id=%d: %s",
            canonical_url_id, exc,
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "INTERNAL_ERROR", "message": f"Pre-validation failed: {exc}"},
        )

    if not val["can_proceed"]:
        raise HTTPException(
            status_code=422,
            detail={
                "error":            "PRE_VALIDATION_FAILED",
                "message":          "Pre-extraction validation did not pass. See blocking_reasons.",
                "blocking_reasons": val["blocking_reasons"],
                "warnings":         val["warnings"],
            },
        )

    # ── Step 4: Launch Run A + Run B in parallel ─────────────────────────────
    run_a_coro = run_spec_extraction_lx(
        url_registry_id=canonical_url_id,
        raw_source_ids=raw_source_ids,
        raw_transcript_id=best_transcript_id,
        brand=brand,
        model_name=model_name,
        schema_version=body.schema_version,
    )

    if raw_transcript_ids:
        run_b_coro = run_experience_extraction_batch(
            url_registry_id=canonical_url_id,
            raw_transcript_ids=raw_transcript_ids,
            brand=brand,
            model_name=model_name,
            schema_version=body.schema_version,
        )
    else:
        async def _no_transcripts():
            return []
        run_b_coro = _no_transcripts()

    results = await asyncio.gather(run_a_coro, run_b_coro, return_exceptions=True)
    run_a_result, run_b_raw = results

    # ── Process Run A result ─────────────────────────────────────────────────
    if isinstance(run_a_result, Exception):
        exc = run_a_result
        logger.exception(
            "trigger_run_all: Run A failed for canonical_url_id=%d: %s",
            canonical_url_id, exc,
        )
        run_a_response = RunAResponse(
            success=False, output_id=None, run_id=None,
            message=f"Run A failed: {exc}", failed_source_ids=[],
        )
    else:
        run_a_response = RunAResponse(**run_a_result)

    # ── Process Run B result ─────────────────────────────────────────────────
    if isinstance(run_b_raw, Exception):
        exc = run_b_raw
        run_b_response = RunBResult(
            success=False,
            message=f"Run B batch failed: {exc}",
            error=str(exc),
        )
    elif not run_b_raw:
        run_b_response = RunBResult(
            success=True,
            message="No transcripts provided — Run B skipped.",
        )
    else:
        successes = [r for r in run_b_raw if isinstance(r, dict) and r.get("success")]
        failures  = [r for r in run_b_raw if isinstance(r, Exception)]
        total_extracted = sum(r.get("experiences_extracted", 0) for r in successes)
        total_filtered  = sum(r.get("experiences_filtered",  0) for r in successes)
        run_b_response = RunBResult(
            success=len(failures) == 0,
            exp_run_id=successes[0].get("exp_run_id") if successes else None,
            experiences_extracted=total_extracted,
            experiences_filtered=total_filtered,
            transcripts_processed=len(successes),
            transcripts_failed=len(failures),
            message=(
                f"Run B (LX) complete. {len(successes)}/{len(run_b_raw)} transcripts "
                f"succeeded. {total_extracted} extracted, {total_filtered} filtered."
            ),
            error=str(failures[0]) if failures else None,
        )

    return RunAllResponse(
        run_a=run_a_response,
        run_b=run_b_response,
        both_succeeded=run_a_response.success and run_b_response.success,
    )
```

---

## Error Code Reference

All structured errors from extraction endpoints follow this envelope:

```json
{
  "error":   "ERROR_CODE",
  "message": "Human-readable explanation.",
  "...":     "additional fields where applicable"
}
```

| Code | HTTP | When |
|---|---|---|
| `PHONE_NOT_FOUND` | 404 | brand+model_name has no GSMArena row in url_registry |
| `INVALID_REQUEST` | 400 | Mode violation, empty brand/model, missing required IDs |
| `NO_SOURCES_AVAILABLE` | 400 | Auto mode, zero scraped sources found in DB |
| `NO_TRANSCRIPTS_AVAILABLE` | 400 | Auto mode, zero fetched transcripts found in DB |
| `FOREIGN_IDS_DETECTED` | 400 | Manual mode, provided IDs belong to a different phone |
| `PRE_VALIDATION_FAILED` | 422 | Pre-extraction validation `can_proceed=False` |
| `EXTRACTION_GATE_FAILED` | 422 | Service-layer gate (defence-in-depth) |
| `INTERNAL_ERROR` | 500 | Unexpected exception |

For `FOREIGN_IDS_DETECTED`, the detail also includes:
```json
{
  "error": "FOREIGN_IDS_DETECTED",
  "message": "...",
  "foreign_source_ids": [list of offending raw_ids],
  "foreign_transcript_ids": [list of offending transcript_ids]
}
```

For `PRE_VALIDATION_FAILED`, the detail also includes:
```json
{
  "error": "PRE_VALIDATION_FAILED",
  "message": "...",
  "blocking_reasons": [{ "code": "...", "message": "..." }, ...],
  "warnings": [{ "code": "...", "message": "..." }, ...]
}
```

---

## Breaking Changes

This is a breaking API contract change. Any existing caller must be updated.

| Old field | New equivalent |
|---|---|
| `canonical_url_id` in request body | Removed entirely. Provide `brand` + `model_name`. |
| `brand` + `model_name` in auto mode | Same, now also required in manual mode. |
| Unstructured string error details | Structured `{"error": "CODE", "message": "..."}` |

**Update before deploying:**
- Test harness / Postman collections
- The 28-endpoint test widget (if it calls run-a, run-b, run-all, or validate)
- Any scripts that pass `canonical_url_id` to extraction endpoints

---

## What Does NOT Change

| Component | Reason |
|---|---|
| `langextract_run_a.run_spec_extraction_lx()` | Signature unchanged |
| `langextract_run_b.run_experience_extraction_batch()` | Signature unchanged |
| Service-layer gate check inside `run_spec_extraction_lx` | Left intact as defence-in-depth |
| `validation_service.run_pre_extraction_validation()` | No changes |
| `extraction_repository.fetch_canonical_id_by_brand_model()` | No changes |
| `extraction_repository.fetch_sources_for_run_phone()` | No changes |
| `approval.py` | No changes |
| `commit_orchestrator.py` | No changes |
| `admin_lookup.py` | No changes |
| All DB tables and schema | No schema migrations required |

---

## Verification Checklist (for Antigravity after implementation)

- [ ] `POST /extraction/validate` accepts `{brand, model_name}` and rejects `{canonical_url_id}`
- [ ] `POST /extraction/run-a` auto mode: `{brand, model_name, auto_resolve: true}` works
- [ ] `POST /extraction/run-a` manual mode: `{brand, model_name, auto_resolve: false, raw_source_ids: [...]}` works
- [ ] Manual mode with `raw_source_ids` from wrong phone returns `FOREIGN_IDS_DETECTED` 400
- [ ] Auto mode with `raw_source_ids` present returns `INVALID_REQUEST` 400
- [ ] Phone not found returns `PHONE_NOT_FOUND` 404
- [ ] Pre-validation failure returns `PRE_VALIDATION_FAILED` 422 with `blocking_reasons`
- [ ] All error responses are structured dicts, not plain strings
- [ ] `run-all` gate check runs only once, before `asyncio.gather`
- [ ] Service-layer gate in `run_spec_extraction_lx` is untouched
- [ ] No changes to any service file or any other repository file
