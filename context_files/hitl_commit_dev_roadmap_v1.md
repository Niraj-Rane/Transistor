# TechAdvisor — HITL, Commit & Inference Pipeline
## Development Roadmap
**Version:** 1.0
**Module:** Admin Backend — Phases 7.5–11
**Type:** AI Agent Implementation Roadmap
**Depends on:**
- `hitl_commit_system_design_v1.md` — read before starting
- `enrichment_normalization_system_design_v1.md` — upstream context
- `enrichment_normalization_dev_roadmap_v1.md` — Phases 4–7 (prerequisite)
- `Pipeline_schema_SQL_queries.md` — pipeline schema reference
- `Mobile_schema_SQL_queries.md` — mobile_specs schema (critical for Phase 10)
**Last updated:** May 2026

---

## HOW TO USE THIS DOCUMENT

This roadmap covers Phases 7.5–11. All DB migrations for this pipeline are already present in the Enrichment & Normalisation Dev Roadmap (Migrations 22–31). Do NOT re-apply them. Before starting any phase, verify the relevant tables already exist.

**Reading order:**
1. `hitl_commit_system_design_v1.md` (required — decisions and architecture)
2. `enrichment_normalization_dev_roadmap_v1.md` (required — confirms what is already built)
3. `Mobile_schema_SQL_queries.md` (required — read in full before Phase 10)
4. `Pipeline_schema_SQL_queries.md` (required — confirm all pipeline tables exist)
5. This document

**Table existence check before starting:**
```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'pipeline'
  AND table_name IN (
    'pre_ui_validation_runs', 'admin_review_sessions', 'admin_field_overrides',
    'admin_experience_overrides', 'commit_validation_runs', 'db_commit_runs',
    'phone_spec_inferences', 'inference_runs', 'lookup_inference_rules'
  );
-- Must return 9 rows before starting. If any are missing, apply migrations from
-- enrichment_normalization_dev_roadmap_v1.md first.
```

---

## Global Implementation Rules

Same as the Enrichment & Normalisation Roadmap, plus:

1. **All `/approval` endpoints require `_require_admin_auth`** using `APIKeyHeader(name="X-API-Key")`.
2. **`final_json` is always replaced as a full blob.** Never use SQL `jsonb_set()` patches. Always `copy.deepcopy(final_json)`, mutate, then `update_final_json_direct(final_id, updated_json)`.
3. **`admin_field_overrides` and `admin_experience_overrides` are append-only.** Never UPDATE or DELETE these rows.
4. **`evidence_quote` is immutable.** `POST /approval/experience/edit` must return HTTP 400 if `field == 'evidence_quote'`.
5. **Staging back-propagation Fix 7:** Read `field_path` from pending entries BEFORE calling `resolve_staging_entry()`. The row disappears from pending after status change.
6. **Run C handlers must register in `_RULE_HANDLERS`.** Unknown rule_names are silently skipped — never crash.
7. **Inverse metrics:** `aperture_low_light` uses `MIN(aperture)`. Check the system design Section 9.2 table before writing any new handler.
8. **`video_capabilities` key is present in `final_json` and must not be treated as an error** anywhere in this pipeline. It is discarded by `final_json.pop("video_capabilities", None)` at the start of `run_db_commit()`.
9. **Column names in `mobile_specs` do not match field names in `final_json`.** Read `Mobile_schema_SQL_queries.md` before writing any upsert function.
10. **`_copy_if_present()` never copies None values.** A None in source is silently skipped.

---

## Prerequisite: Confirm Upstream Outputs

Before implementing any phase in this roadmap, confirm the upstream pipeline has produced valid data:

```sql
-- Confirm final_merged_json exists for test phone
SELECT final_id, fields_remaining_null, has_unresolved_conflicts,
       pending_staging_values, spec_human_approved
FROM pipeline.final_merged_json
LIMIT 1;

-- Confirm phone_experiences exist (Run B output)
SELECT COUNT(*) FROM pipeline.phone_experiences
WHERE is_superseded = FALSE;
```

If no rows exist, build the upstream pipeline first (Phases 1–7).

---

## PHASE 7.5 — Pre-UI Validation (Layer 1)

**Purpose:** Automated structural gate. Runs before admin access. Blocks on hard errors, warns on advisory issues.

**Files modified:**
- `app/services/validation_service.py` (extend — add Layer 1 function)
- `app/repositories/extraction_repository.py` (extend — add validation repo functions)
- `app/api/extraction.py` (extend — add Layer 1 endpoints)

---

### Task 7.5.1 — Add validation repository functions

Read `extraction_repository.py`. Add:

```python
def insert_pre_ui_validation(payload: dict) -> int:
    """
    Inserts pipeline.pre_ui_validation_runs row. Returns validation_run_id.
    payload: final_id, url_registry_id, status, error_count, warning_count,
             errors (list → JSONB), warnings (list → JSONB)
    """

def fetch_latest_pre_ui_validation(final_id: int) -> dict | None:
    """
    Returns most recent pre_ui_validation_runs row for this final_id
    ordered by validated_at DESC.
    Returns None if none found.
    """
```

---

### Task 7.5.2 — Implement `run_pre_ui_validation()` in `validation_service.py`

Read `validation_service.py` in full. Add after any existing validation functions:

```python
async def run_pre_ui_validation(
    final_id: int,
    url_registry_id: int,
    normalized_id: int,
) -> dict:
    """
    Returns:
    {
        "passed":           bool,
        "errors":           list[dict],   # hard blocks
        "warnings":         list[dict],   # advisory
        "validation_run_id": int,
    }
    """
```

**Implementation sequence:**
1. Fetch `final_json` from `final_merged_json` via `fetch_final_merged_json(final_id)`
2. Import `KNOWN_SPEC_TOP_LEVEL_KEYS`, `REQUIRED_FIELDS`, `NUMERIC_FIELD_PATTERNS`, `BOOLEAN_FIELD_PATTERNS` from `conflict_resolver`
3. Import `_get_at_path`, `_path_has_secondary_index` from `conflict_resolver`
4. Run all hard-block checks (see below)
5. Run advisory warning checks
6. `passed = len(errors) == 0`
7. Persist via `insert_pre_ui_validation({final_id, url_registry_id, status='passed'|'failed', ...})`
8. Return result dict

**Hard-block check implementations:**

```python
# Check 1 — Unknown top-level keys
for key in final_json.keys():
    if key != "video_capabilities" and key not in KNOWN_SPEC_TOP_LEVEL_KEYS:
        errors.append({"type": "unknown_top_level_key", "key": key,
                       "message": f"Key '{key}' is not in KNOWN_SPEC_TOP_LEVEL_KEYS"})

# Check 2 — Required fields
for field_path, label in REQUIRED_FIELDS:
    val = _get_at_path(final_json, field_path)
    if val is None:
        errors.append({"type": "required_field_null", "field_path": field_path,
                       "message": f"Required field '{label}' is null"})

# Check 3 — Array minimums
for array_key, min_len in [("variants", 1), ("displays", 1), ("camera_lenses", 1)]:
    arr = final_json.get(array_key) or []
    if len(arr) < min_len:
        errors.append({"type": "array_too_short", "field": array_key,
                       "length": len(arr), "minimum": min_len})

# Check 4 — Numeric field types (C8: secondary indices → warning)
for pattern in NUMERIC_FIELD_PATTERNS:
    concrete_paths = _expand_wildcard_path(final_json, pattern)
    for path in concrete_paths:
        val = _get_at_path(final_json, path)
        if val is not None and not isinstance(val, (int, float)):
            entry = {"type": "wrong_type", "field_path": path,
                     "expected": "int|float", "got": type(val).__name__, "value": val}
            if _path_has_secondary_index(path):
                warnings.append(entry)
            else:
                errors.append(entry)

# Check 5 — Boolean field types (C8: secondary indices → warning)
for pattern in BOOLEAN_FIELD_PATTERNS:
    concrete_paths = _expand_wildcard_path(final_json, pattern)
    for path in concrete_paths:
        val = _get_at_path(final_json, path)
        if val is not None and not isinstance(val, bool):
            entry = {"type": "wrong_type", "field_path": path,
                     "expected": "bool", "got": type(val).__name__, "value": val}
            if _path_has_secondary_index(path):
                warnings.append(entry)
            else:
                errors.append(entry)
```

Note: `_expand_wildcard_path` is imported from `normalizer`. It takes `(data_dict, field_path_with_wildcards)` and returns all concrete paths.

**Advisory warning checks:**
```python
# Warning 1 — ungrounded rate > 20%
evidence_json = await asyncio.to_thread(fetch_evidence_json_for_final, final_id)
if evidence_json:
    # count filled scalar fields vs fields with evidence entries
    # warn if >20% of filled fields lack evidence

# Warning 2 — zero experiences with confidence >= 0.50
exp_count = await asyncio.to_thread(count_valid_experiences, url_registry_id)
if exp_count == 0:
    warnings.append({"type": "no_valid_experiences",
                     "message": "No phone_experiences with confidence >= 0.50"})
```

**Verification:**
```python
result = await run_pre_ui_validation(final_id=1, url_registry_id=1, normalized_id=1)
assert "passed" in result
assert "errors" in result and isinstance(result["errors"], list)
assert "validation_run_id" in result
print(f"Layer 1: passed={result['passed']} errors={len(result['errors'])} "
      f"warnings={len(result['warnings'])}")
```

---

### Task 7.5.3 — Add Layer 1 endpoints to `extraction.py`

Read `extraction.py`. Add:

```python
class PreUIValidateRequest(BaseModel):
    final_id: int
    url_registry_id: int
    normalized_id: int

@router.post("/validate-pre-ui")
async def validate_pre_ui_endpoint(req: PreUIValidateRequest):
    result = await run_pre_ui_validation(
        req.final_id, req.url_registry_id, req.normalized_id
    )
    if not result["passed"]:
        raise HTTPException(status_code=422, detail=result)
    return result

@router.get("/validation-status-pre-ui/{final_id}")
async def get_pre_ui_validation_status_endpoint(final_id: int):
    row = await asyncio.to_thread(fetch_latest_pre_ui_validation, final_id)
    if not row:
        raise HTTPException(status_code=404,
                            detail="No Layer 1 validation run found for this final_id")
    return row
```

**Verification:**
- `POST /extraction/validate-pre-ui` with valid `final_id` returns `{"passed": true, ...}` (HTTP 200)
- `POST /extraction/validate-pre-ui` with a `final_json` missing `phone_identity.model_name` returns HTTP 422

---

## PHASE 8 — Admin HITL Gate

**Purpose:** Full human review interface. Spec edits, staging resolution, conflict resolution, experience review, and approval.

**Files created:**
- `app/api/approval.py` (new)

**Files modified:**
- `app/repositories/extraction_repository.py` (extend — all approval repo functions)
- `app/main.py` (register approval router)

---

### Task 8.1 — Add all approval repository functions

Read `extraction_repository.py` in full. Add all functions required by `approval.py`. Group them by workflow:

**Package and session:**
```python
def fetch_phones_ready_for_review() -> list[dict]:
    """
    Returns all final_merged_json rows with their gate condition flags.
    Includes: final_id, url_registry_id, brand, model_name, fields_remaining_null,
              has_unresolved_conflicts, pending_staging_values, spec_human_approved,
              experience_human_approved, experience_entries_reviewed, ready_for_commit.
    Join: final_merged_json → normalized_spec_json → url_registry
    """

def fetch_approval_package(final_id: int) -> dict | None:
    """
    Returns the full approval package for this final_id.
    Includes all columns from final_merged_json plus url_registry.brand,
    url_registry.model_name, normalized_id.
    Returns None if not found.
    """

def insert_admin_review_session(payload: dict) -> int:
    """Inserts admin_review_sessions row. Returns session_id."""

def close_admin_review_session(session_id: int, outcome: str) -> None:
    """Sets closed_at=NOW() and outcome on admin_review_sessions row."""
```

**Spec overrides and conflict:**
```python
def insert_admin_field_override(payload: dict) -> int:
    """Inserts admin_field_overrides row. Returns override_id. APPEND-ONLY."""

def update_final_json_direct(final_id: int, final_json: dict) -> None:
    """
    Replaces final_merged_json.final_json with the provided dict.
    FULL BLOB REPLACE — never partial update.
    Also sets updated_at=NOW().
    """

def update_gate_conditions(final_id: int, patch: dict) -> None:
    """
    Partial update on final_merged_json gate condition columns only.
    patch may contain: fields_remaining_null, has_unresolved_conflicts,
    pending_staging_values, spec_human_approved, experience_human_approved,
    experience_entries_reviewed, ready_for_commit.
    """

def update_conflict_resolution(
    conflict_id: int,
    resolution: str,
    resolved_value: Any,
    admin: str,
) -> None:
    """
    Updates merge_conflict_log:
      resolution=resolution, resolved_at=NOW(), resolved_by='human_override',
      human_override_value=resolved_value (if resolution='human_override')
    """

def fetch_flagged_conflicts_for_phone(normalized_id: int) -> list[dict]:
    """
    Returns all merge_conflict_log rows where resolution='flagged'
    for this normalized_id.
    """

def approve_spec(final_id: int, admin: str) -> None:
    """Sets final_merged_json.spec_human_approved=TRUE."""
```

**Evidence:**
```python
def fetch_evidence_for_field(
    url_registry_id: int,
    field_path: str,
    final_id: int,
) -> dict | None:
    """
    Returns the evidence_json entry for this field.
    Priority: check admin_field_overrides first (most recent override for this
    final_id and field_path). If found, return admin_override shape.
    Otherwise, fetch from spec_extraction_output.evidence_json[field_path].
    Returns None if no evidence found.
    """

def fetch_evidence_json_for_final(final_id: int) -> dict | None:
    """
    Returns the full evidence_json dict from spec_extraction_output for
    the phone associated with this final_id.
    Join: final_merged_json → normalized_spec_json → spec_extraction_output
    Returns None if not found.
    """
```

**Experiences:**
```python
def fetch_experiences_for_phone(url_registry_id: int) -> list[dict]:
    """
    Returns all phone_experiences where is_superseded=FALSE,
    ordered by category_id, confidence DESC.
    """

def fetch_experience_by_id(experience_id: int) -> dict | None:
    """Returns single phone_experiences row. None if not found."""

def update_experience_field(experience_id: int, field: str, value: str) -> None:
    """
    Updates one field on phone_experiences row and sets admin_edited=TRUE.
    Only 'experience_text' and 'sentiment' are permitted field names.
    """

def set_experience_suppressed(experience_id: int, suppressed: bool) -> None:
    """Sets is_suppressed=suppressed on phone_experiences row."""

def approve_experiences(final_id: int, url_registry_id: int, admin: str) -> None:
    """
    Sets BOTH experience_human_approved=TRUE AND experience_entries_reviewed=TRUE
    on final_merged_json. Always both — never one without the other.
    """

def insert_admin_experience_override(payload: dict) -> int:
    """Inserts admin_experience_overrides row. Returns exp_override_id. APPEND-ONLY."""

def fetch_non_suppressed_experiences_for_commit(url_registry_id: int) -> list[dict]:
    """
    Returns all phone_experiences where is_suppressed=FALSE AND is_superseded=FALSE.
    Used by commit_orchestrator to determine which rows to mark is_verified=TRUE.
    """
```

**Staging queue:**
```python
def fetch_pending_staging_entries(url_registry_id: int) -> list[dict]:
    """
    Returns all lookup_value_staging rows where status='pending_review'
    for this url_registry_id.
    Includes: staging_id, extracted_value, target_lookup_table, field_path,
              source_stage, created_at.
    """

def resolve_staging_entry(
    staging_id: int,
    resolution: str,
    resolved_lookup_id: int | None,
) -> None:
    """
    Updates lookup_value_staging:
      status = 'resolved' | 'committed_as_null'
      resolved_lookup_id = resolved_lookup_id (if provided)
      resolved_at = NOW()
    """
```

---

### Task 8.2 — Implement `approval.py`

Read `hitl_commit_system_design_v1.md` Section 6 and all sub-sections before writing.

**Router setup:**
```python
from fastapi.security import APIKeyHeader

_api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

def _require_admin_auth(api_key: str | None = Security(_api_key_header)) -> None:
    from app.core.config import ADMIN_API_KEY
    if not api_key or api_key != ADMIN_API_KEY:
        raise HTTPException(status_code=401,
                            detail="Unauthorized: valid X-API-Key header required.")

router = APIRouter(
    prefix="/approval",
    tags=["approval"],
    dependencies=[Depends(_require_admin_auth)],
)
```

**Pydantic request models (all must be defined):**
- `SessionStartRequest` — `{final_id, initial_view: 'ui_view'|'json_view'}`
- `SessionCloseRequest` — `{session_id, outcome: 'approved'|'rejected'|'deferred'|'partial_edit'}`
- `SpecOverrideRequest` — `{session_id, final_id, field_path, new_value, override_reason?, resolves_conflict_id?}`
- `ResolveConflictRequest` — `{session_id, conflict_id, final_id, resolution, resolved_value, field_path}` with validator on `resolution`
- `ApproveSpecRequest` — `{final_id}`
- `ExperienceEditRequest` — `{session_id, experience_id, field, new_value, override_reason?}` with validator rejecting `evidence_quote` and normalising `sentiment` case
- `SuppressRequest` — `{experience_id}`
- `ApproveExperiencesRequest` — `{final_id, url_registry_id}`
- `StagingResolveRequest` — `{staging_id, final_id, url_registry_id, resolution, resolved_lookup_id?}` with validator requiring `resolved_lookup_id` for non-`commit_as_null` resolutions
- `PreCommitValidateRequest` — `{final_id}`
- `CommitRequest` — `{final_id, session_id?}`

**Critical endpoint implementations:**

**`POST /approval/spec/override`** — must implement the 9-step sequence from system design Section 6.3 in exact order: fetch → read previous → validate parent exists (P8-6) → coerce type (P8-7) → insert override row → deepcopy → patch → recount nulls → update_final_json_direct → update_gate_conditions.

**`POST /approval/resolve-conflict`** — single package fetch (S2-P1-7 fix — not fetched twice). Check path reachable before writing. Then: update_conflict_resolution → patch final_json if needed → insert admin_field_override → recount flagged → update gate condition 1.

**`POST /approval/staging/resolve`** — Fix 7 pattern: fetch pending entries → find entry with `staging_id` → capture `field_path` → resolve_staging_entry → back-propagate FK into `final_json` → recount pending → update_gate_conditions.

```python
# Fix 7 in staging/resolve — read field_path BEFORE status change
field_path_to_patch: str | None = None
if req.resolved_lookup_id is not None and req.resolution in ("inserted_new", "mapped_to_existing"):
    pending_before = await asyncio.to_thread(
        fetch_pending_staging_entries, req.url_registry_id
    )
    entry_before = next(
        (e for e in pending_before if e.get("staging_id") == req.staging_id), None
    )
    if entry_before:
        field_path_to_patch = entry_before.get("field_path")

# NOW mark resolved (row disappears from pending after this)
await asyncio.to_thread(resolve_staging_entry, req.staging_id, req.resolution, req.resolved_lookup_id)

# Back-propagate if we captured a field_path
if field_path_to_patch and req.resolved_lookup_id is not None:
    pkg = await asyncio.to_thread(fetch_approval_package, req.final_id)
    if pkg:
        updated = copy.deepcopy(pkg.get("final_json") or {})
        _set_at_path(updated, field_path_to_patch, req.resolved_lookup_id)
        await asyncio.to_thread(update_final_json_direct, req.final_id, updated)
```

**`GET /approval/evidence/{final_id}/{field_path}`** — must return graceful null response (never 404) when no evidence exists:
```python
if evidence is None:
    return {
        "field_path": field_path,
        "evidence_text": None,
        "source_type": None,
        "source_label": "No source recorded",
        "confidence": None,
        "source_url": None,
    }
```

**`POST /approval/experience/edit`** — return HTTP 400 for `field='evidence_quote'`:
```python
if req.field == "evidence_quote":
    raise HTTPException(
        status_code=400,
        detail="evidence_quote is immutable. It is a permanent audit artifact."
    )
```

**`POST /approval/experiences/approve`** — ALWAYS set both flags:
```python
await asyncio.to_thread(approve_experiences, req.final_id, req.url_registry_id, admin)
return {
    "final_id": req.final_id,
    "experience_human_approved": True,
    "experience_entries_reviewed": True,
    "approved_by": admin,
}
```

---

### Task 8.3 — Register approval router in `main.py`

Read `main.py` in full. Add:

```python
from app.api.approval import router as approval_router

app.include_router(approval_router)
```

**Verification:**
1. `POST /approval/session/start` with valid `X-API-Key` and `final_id` → returns `{session_id, final_id, admin_user}`
2. `POST /approval/session/start` with no `X-API-Key` → HTTP 401
3. `POST /approval/spec/override` → `final_json` patched, `admin_field_overrides` row created
4. `POST /approval/staging/resolve` with `resolution='mapped_to_existing'` → staging entry resolved + `final_json` patched at `field_path` with integer PK
5. `GET /approval/evidence/{final_id}/nonexistent.field` → `{"evidence_text": null, "source_label": "No source recorded"}` (not 404)
6. `POST /approval/experience/edit` with `field='evidence_quote'` → HTTP 400
7. `POST /approval/experiences/approve` → both `experience_human_approved` and `experience_entries_reviewed` TRUE in DB
8. `POST /approval/spec/approve` then `POST /approval/experiences/approve` → five gate conditions: 3/5 set (conditions 3, 4, 5)

---

## PHASE 9 — Pre-Commit Validation (Layer 3)

**Purpose:** Final automated gate. Re-reads all gate conditions from live DB. Required for commit.

**Files modified:**
- `app/services/validation_service.py` (extend — add Layer 3 function)
- `app/repositories/extraction_repository.py` (extend)
- `app/api/approval.py` (add validation endpoints)

---

### Task 9.1 — Add Layer 3 repository functions

```python
def insert_commit_validation(payload: dict) -> int:
    """
    Inserts pipeline.commit_validation_runs row. Returns commit_val_id.
    payload: final_id, url_registry_id, status, error_count, warning_count,
             errors (list → JSONB), warnings (list → JSONB)
    """

def get_pre_commit_validation_status(final_id: int) -> dict | None:
    """
    Returns most recent commit_validation_runs row for this final_id
    ordered by validated_at DESC.
    Returns None if none found.
    """

def fetch_gate_conditions_live(final_id: int) -> dict:
    """
    Reads all five gate conditions directly from final_merged_json.
    Returns: {has_unresolved_conflicts, pending_staging_values,
              spec_human_approved, experience_human_approved,
              experience_entries_reviewed, fields_remaining_null}
    Raises ValueError if final_id not found.
    """

def count_invalid_experiences(url_registry_id: int) -> int:
    """
    Returns count of phone_experiences where is_superseded=FALSE AND
    is_suppressed=FALSE AND (confidence < 0.50 OR experience_text IS NULL).
    Used by Layer 3 Run B final check.
    """
```

---

### Task 9.2 — Implement `run_pre_commit_validation()` in `validation_service.py`

```python
async def run_pre_commit_validation(
    final_id: int,
    url_registry_id: int,
) -> dict:
    """
    Returns: {passed: bool, errors: list[dict], warnings: list[dict], commit_val_id: int}
    Persists result to pipeline.commit_validation_runs.
    """
```

**Five checks (in order):**

```python
# Check 1 — Structural re-validation (same as Layer 1)
# Fetch final_json and run same checks as run_pre_ui_validation.
# Catches any structural issues introduced by admin edits.

# Check 2 — FK pre-resolution check
from app.config.field_mapping import SCALAR_FK_MAP
from app.services.normalizer import _expand_wildcard_path
from app.services.conflict_resolver import _get_at_path

for field_path, table_path in SCALAR_FK_MAP.items():
    concrete_paths = _expand_wildcard_path(final_json, field_path)
    for cp in concrete_paths:
        val = _get_at_path(final_json, cp)
        if val is not None and not isinstance(val, int):
            errors.append({
                "type":       "fk_not_resolved",
                "field_path": cp,
                "value":      val,
                "message":    f"String value must be resolved to int PK. "
                              f"Staging entry may not have been back-propagated."
            })

# Check 3 — Five-condition gate (live DB read)
gate = await asyncio.to_thread(fetch_gate_conditions_live, final_id)
if gate["has_unresolved_conflicts"]:
    errors.append({"type": "unresolved_conflicts", "message": "Flagged conflicts remain unresolved"})
if gate["pending_staging_values"] > 0:
    errors.append({"type": "pending_staging",
                   "count": gate["pending_staging_values"],
                   "message": f"{gate['pending_staging_values']} staging entries unresolved"})
if not gate["spec_human_approved"]:
    errors.append({"type": "spec_not_approved", "message": "Admin has not approved the spec"})
if not gate["experience_human_approved"]:
    errors.append({"type": "experiences_not_approved",
                   "message": "Admin has not approved experiences"})
if not gate["experience_entries_reviewed"]:
    errors.append({"type": "entries_not_reviewed",
                   "message": "Admin has not reviewed experience entries"})

# Check 4 — Run B final check
invalid_exp_count = await asyncio.to_thread(count_invalid_experiences, url_registry_id)
if invalid_exp_count > 0:
    errors.append({
        "type":    "invalid_experiences",
        "count":   invalid_exp_count,
        "message": f"{invalid_exp_count} active experience(s) have confidence < 0.50 "
                   f"or null experience_text"
    })

# Check 5 — Structural consistency (warnings only)
displays = final_json.get("displays") or []
brand_name = (final_json.get("brand") or {}).get("brand_name", "").lower()
if len(displays) == 1 and any(k in brand_name for k in ["fold", "flip"]):
    warnings.append({"type": "possible_foldable_missing_display",
                     "message": "Foldable-style brand but only one display in final_json"})
```

**Result:**
```python
passed = len(errors) == 0
commit_val_id = await asyncio.to_thread(insert_commit_validation, {
    "final_id": final_id,
    "url_registry_id": url_registry_id,
    "status": "passed" if passed else "failed",
    "error_count": len(errors),
    "warning_count": len(warnings),
    "errors": errors,
    "warnings": warnings,
})
return {"passed": passed, "errors": errors, "warnings": warnings, "commit_val_id": commit_val_id}
```

---

### Task 9.3 — Add Layer 3 endpoints to `approval.py`

```python
@router.post("/validate-pre-commit")
async def validate_pre_commit(
    req: PreCommitValidateRequest,
    x_admin_user: str | None = Header(default=None),
) -> dict:
    pkg = await asyncio.to_thread(fetch_approval_package, req.final_id)
    if not pkg:
        raise HTTPException(status_code=404, detail=f"final_id={req.final_id} not found")
    result = await run_pre_commit_validation(req.final_id, pkg["url_registry_id"])
    if not result["passed"]:
        raise HTTPException(status_code=400, detail=result)
    return result

@router.get("/validate-pre-commit/{final_id}")
async def get_pre_commit_validation_status(final_id: int) -> dict:
    row = await get_pre_commit_validation_status(final_id)
    if row is None:
        raise HTTPException(status_code=404,
                            detail=f"No Layer 3 validation found for final_id={final_id}")
    return row
```

**Verification:**
- `POST /approval/validate-pre-commit` on a fully-approved record → HTTP 200 `{"passed": true}`
- `POST /approval/validate-pre-commit` before `spec/approve` → HTTP 400 with `spec_not_approved` error
- `POST /approval/validate-pre-commit` with an unresolved staging entry → HTTP 400 with `pending_staging` error

---

## PHASE 10 — DB Commit Orchestrator

**Purpose:** Atomic write of `final_json` to all 30+ mobile_specs tables in strict dependency order.

**Files created/modified:**
- `app/repositories/mobile_specs_repository.py` (new — all upsert/insert functions)
- `app/services/commit_orchestrator.py` (implement)
- `app/api/approval.py` (add commit endpoint — already defined in Task 8.2)

---

### Task 10.1 — Implement `mobile_specs_repository.py`

**Read `Mobile_schema_SQL_queries.md` in full before writing a single function.**

All functions in this file are synchronous (called via `asyncio.to_thread()`). Use `get_client().schema("mobile_specs")` for all `mobile_specs` tables. Use `get_client().schema("public")` for `public.brands`. Use `get_client().schema("pipeline")` for `pipeline.url_registry`, `pipeline.db_commit_runs`, and `pipeline.phone_experiences`.

**Column name mapping (common discrepancies to watch for):**

| `final_json` field | `mobile_specs` column | Table |
|---|---|---|
| `charging.charging_power` | `charging_power` | `charging_specs` |
| `charging.wireless_charging_power` | `wireless_charging_power` | `charging_specs` |
| `displays[*].refresh_rate` | `refresh_rate` | `phone_displays` |
| `displays[*].brightness_hbm` | `brightness_hbm` | `phone_displays` |
| `network.sim_configuration` | resolved via `sim_config_id` FK | `network` |
| `camera_lenses[*].sensor_size_denominator` | `sensor_size_denominator` | `camera_lens_specs` |
| `os_and_security.os_name` | resolved via `os_id` FK | `os_and_security` |
| `phone_identity.model_name` | `model_name` | `phones` |
| `phone_identity.launch_date` | `launch_date` | `phones` |

**Functions to implement (all synchronous):**

```python
# Brands (public schema)
def fetch_brand_id(brand_name: str) -> int | None: ...

# Chipsets
def upsert_chipset(row: dict) -> int: ...  # ON CONFLICT (chipset_name) DO UPDATE; returns chipset_id

# Phones
def upsert_phone(row: dict) -> int: ...  # ON CONFLICT (brand_id, model_name) DO UPDATE; returns model_id

# Variants
def upsert_variant(row: dict) -> None: ...  # ON CONFLICT (model_id, ram_capacity, storage_capacity) DO UPDATE

# Displays + junction
def upsert_display(row: dict) -> int: ...  # ON CONFLICT (model_id, display_type, display_position) DO UPDATE; returns display_id
def insert_display_feature(display_id: int, feature_id: int) -> bool: ...  # ON CONFLICT DO NOTHING; returns True if inserted

# Body features
def upsert_body_features(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE

# Charging specs + junction
def upsert_charging_specs(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE
def insert_charger_technology(model_id: int, tech_id: int) -> bool: ...

# Audio + junction
def upsert_audio(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE
def insert_audio_codec(model_id: int, codec_id: int) -> bool: ...

# Sensors + junction
def upsert_sensors(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE
def insert_phone_sensor(model_id: int, sensor_id: int) -> bool: ...

# Connectivity + junctions
def upsert_connectivity(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE
def insert_wifi_technology(model_id: int, tech_id: int) -> bool: ...
def insert_location_service(model_id: int, service_id: int) -> bool: ...
def insert_usb_feature(model_id: int, feature_id: int) -> bool: ...

# Network + junctions
def upsert_network(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE
def insert_network_band(model_id: int, band_id: int) -> bool: ...
def insert_cellular_feature(model_id: int, feature_id: int) -> bool: ...

# Camera overview
def upsert_camera_overview(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE

# Camera lenses + junctions
def upsert_camera_lens(row: dict) -> int: ...  # ON CONFLICT (model_id, lens_type_id) DO UPDATE; returns lens_id
def insert_lens_stabilization(lens_id: int, stab_id: int) -> bool: ...
def insert_camera_feature(model_id: int, feature_id: int) -> bool: ...

# OS and security + junctions
def upsert_os_and_security(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE
def insert_biometric(model_id: int, biometric_id: int) -> bool: ...
def insert_unlock_method(model_id: int, method_id: int) -> bool: ...
def insert_security_feature(model_id: int, feature_id: int) -> bool: ...

# Certifications + junctions
def upsert_certifications(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE
def insert_ip_rating(model_id: int, rating_id: int) -> bool: ...
def insert_video_certification(model_id: int, cert_id: int) -> bool: ...
def insert_audio_certification(model_id: int, cert_id: int) -> bool: ...

# AI capabilities + junction
def upsert_ai_capabilities(row: dict) -> None: ...  # ON CONFLICT (model_id) DO UPDATE
def insert_ai_feature(model_id: int, feature_id: int) -> bool: ...

# Extra features + box contents
def insert_extra_feature(model_id: int, feature_id: int) -> bool: ...
def insert_box_content(model_id: int, item_id: int, specification: str | None, quantity: int) -> bool: ...

# Commit audit + markers (pipeline schema)
def insert_commit_run(final_id: int, url_registry_id: int, session_id: int | None) -> int: ...
def update_commit_run(
    commit_run_id: int, status: str, model_id: int | None,
    tables_written: list[str], rows_inserted: int, failed_items: int,
    unresolved_fields: list[str], error_message: str | None
) -> None: ...
def mark_url_registry_stored(url_registry_id: int) -> None:
    """Sets pipeline.url_registry.status = 'stored_mainDB'."""
```

**Implementation pattern for all `insert_*` junction functions:**
```python
def insert_display_feature(display_id: int, feature_id: int) -> bool:
    """Returns True if a new row was inserted, False if it already existed."""
    result = (
        get_client()
        .schema("mobile_specs")
        .table("phone_display_features")
        .upsert(
            {"display_id": display_id, "feature_id": feature_id},
            on_conflict="display_id,feature_id",
            ignore_duplicates=True
        )
        .execute()
    )
    return len(result.data or []) > 0
```

---

### Task 10.2 — Implement `commit_orchestrator.py`

Read `hitl_commit_system_design_v1.md` Sections 8.1–8.8 in full before writing.

**Module-level helpers to implement:**
- `_resolve_fk(value, table_path) → int | None`
- `_resolve_array_fk(values, table_path) → (list[int], list[str])`
- `_copy_if_present(src, dst, field_map)` — NEVER copies None values
- `_t(fn, *args)` — thin async wrapper: `return await asyncio.to_thread(fn, *args)`
- `_mark_experiences_committed(url_registry_id) → int` — sets `is_verified=TRUE` on `pipeline.phone_experiences` where `is_suppressed=FALSE AND is_superseded=FALSE`

**Display position mapping:**
```python
_DISPLAY_TYPE_TO_POSITION: dict[str, str] = {
    "main":  "Primary",
    "inner": "Primary",
    "cover": "Secondary",
}
```

**`run_db_commit(final_id, session_id)` — strict step order:**

```python
async def run_db_commit(final_id: int, session_id: int | None) -> dict:
    # Step 0: Fetch final_merged_json package
    package = await _t(fetch_final_merged_json, final_id)
    if not package:
        raise ValueError(f"final_id={final_id} not found")
    url_registry_id = package["url_registry_id"]
    final_json = dict(package["final_json"])

    # Strip video_capabilities (no mobile_specs table in v1)
    _vc = final_json.pop("video_capabilities", None)

    # Step 1: Pre-commit validation (Layer 3)
    validation = await run_pre_commit_validation(final_id, url_registry_id)
    if not validation["passed"]:
        raise ValueError(
            f"Pre-commit validation failed ({len(validation['errors'])} errors). "
            f"commit_val_id={validation.get('commit_val_id')}"
        )

    # Step 2: Create audit row
    commit_run_id = await _t(insert_commit_run, final_id, url_registry_id, session_id)

    tables_written: list[str] = []
    rows_inserted: int = 0
    unresolved_fields: list[str] = []
    model_id: int = -1

    try:
        # Steps 3–22: write sequence (see system design Section 8.3)
        # ... implement all 22 steps ...

        # Step 23: Update audit row
        await _t(update_commit_run, commit_run_id, "completed", model_id,
                 list(dict.fromkeys(tables_written)), rows_inserted, 0,
                 unresolved_fields, None)

        # Step 24: Fire Run C (non-blocking)
        asyncio.create_task(_run_inference_safely(model_id, url_registry_id, commit_run_id))

        return {
            "success":           True,
            "model_id":          model_id,
            "commit_run_id":     commit_run_id,
            "tables_written":    list(dict.fromkeys(tables_written)),
            "rows_inserted":     rows_inserted,
            "unresolved_fields": unresolved_fields,
        }

    except Exception as exc:
        try:
            await _t(update_commit_run, commit_run_id, "failed", None,
                     tables_written, rows_inserted, 0, unresolved_fields, str(exc))
        except Exception:
            pass
        raise
```

**Band deduplication (Steps 13):**
```python
all_bands = list(network.get("bands_5g", []) or []) + list(network.get("bands_4g", []) or [])
band_ids, band_unresolved = _resolve_array_fk(all_bands, "mobile_specs.lookup_network_bands.band_name")
seen_band_ids: set[int] = set()
for bid in band_ids:
    if bid in seen_band_ids:
        continue
    seen_band_ids.add(bid)
    inserted = await _t(insert_network_band, model_id, bid)
    if inserted:
        rows_inserted += 1
```

**Run C launcher:**
```python
async def _run_inference_safely(model_id: int, url_registry_id: int, commit_run_id: int) -> None:
    try:
        from app.services.inference_engine import run_inference_engine
        await run_inference_engine(model_id=model_id, url_registry_id=url_registry_id)
        logger.info("Run C: completed for model_id=%d", model_id)
    except ImportError:
        logger.info("Run C: not yet implemented — skipping (model_id=%d)", model_id)
    except Exception as exc:
        logger.error("Run C: FAILED model_id=%d commit_run_id=%d: %s",
                     model_id, commit_run_id, exc, exc_info=True)
```

**Verification:**
```python
result = await run_db_commit(final_id=1, session_id=None)
assert result["success"] is True
assert result["model_id"] > 0
assert len(result["tables_written"]) >= 10
assert "mobile_specs.phones" in result["tables_written"]
assert result["tables_written"][-3] == "pipeline.url_registry"  # last write before audit
print(f"Commit: model_id={result['model_id']} rows={result['rows_inserted']} "
      f"unresolved={len(result['unresolved_fields'])}")
```

Verify in DB:
```sql
SELECT model_id, model_name FROM mobile_specs.phones WHERE model_id = <model_id>;
SELECT status FROM pipeline.url_registry WHERE url_registry_id = <id>;
-- status should be 'stored_mainDB'
```

---

## PHASE 11 — Run C: Inference Engine

**Purpose:** Zero-cost, zero-LLM deterministic rules. Fires async after commit.

**Files created:**
- `app/services/inference_engine.py` (implement)

**Files modified:**
- `app/repositories/extraction_repository.py` (extend — Run C repo functions)

---

### Task 11.1 — Add Run C repository functions

```python
def fetch_active_inference_rules() -> list[dict]:
    """
    Returns all pipeline.lookup_inference_rules rows where is_active=TRUE.
    Returns full row including thresholds JSONB, all templates, sentiment labels,
    confidence_score, category_id, rule_id.
    """

def insert_inference_run(model_id: int, url_registry_id: int, triggered_by: str) -> int:
    """Inserts pipeline.inference_runs row. Returns inference_run_id."""

def update_inference_run(
    inference_run_id: int,
    rules_evaluated: int,
    rules_written: int,
    rules_skipped: int,
    errors: list[str],
) -> None:
    """Updates pipeline.inference_runs with final counts. Sets completed_at=NOW(), status based on errors."""

def upsert_phone_spec_inference(payload: dict) -> int:
    """
    Upserts pipeline.phone_spec_inferences row.
    ON CONFLICT (model_id, rule_id) DO UPDATE all fields.
    Returns inference_id.
    """
```

---

### Task 11.2 — Seed `lookup_inference_rules`

Run the following SQL in the Supabase SQL editor. Replace `<category_id>` with the correct integer from `pipeline.lookup_experience_categories`.

```sql
-- First confirm which category_ids exist
SELECT category_id, category_name FROM pipeline.lookup_experience_categories;

-- Then insert all 7 rules (adjust category_ids to match your lookup table)
INSERT INTO pipeline.lookup_inference_rules
    (rule_name, category_id, description, thresholds,
     positive_template, neutral_template, negative_template, confidence_score)
VALUES
(
    'jio_5g_compatibility', <connectivity_category_id>,
    'Counts supported Jio India 5G bands (n28, n78, n5, n8)',
    '{"bands_excellent": 4, "bands_partial": 2}'::jsonb,
    'Fully compatible with Jio 5G — supports all {band_count} key Jio bands including n28 (700MHz) for rural coverage.',
    'Partially compatible with Jio 5G — supports {band_count} of 4 key bands. Missing: {missing_bands}.',
    'Limited Jio 5G compatibility — only {band_count} of 4 key bands supported. Missing: {missing_bands}.',
    0.90
),
(
    'airtel_5g_compatibility', <connectivity_category_id>,
    'Counts supported Airtel India 5G bands (n8, n78)',
    '{"bands_full": 2, "bands_partial": 1}'::jsonb,
    'Fully compatible with Airtel 5G — supports both key Airtel bands (n8 + n78).',
    'Partially compatible with Airtel 5G — supports {band_count} of 2 key bands.',
    'Limited Airtel 5G compatibility — missing key bands: {missing_bands}.',
    0.90
),
(
    'battery_endurance_tier', <battery_category_id>,
    'Battery capacity and display refresh rate endurance tier',
    '{"mah_excellent": 5000, "mah_good": 4500, "hi_refresh_hz": 90}'::jsonb,
    'Excellent battery endurance — {mah}mAh capacity provides extended usage.',
    'Adequate battery at {mah}mAh, though the {refresh_hz}Hz display may reduce longevity.',
    'Battery endurance may be a concern — {mah}mAh with a {refresh_hz}Hz display.',
    0.85
),
(
    'charger_in_box_value', <charging_category_id>,
    'Charger inclusion and charging speed value assessment',
    '{"watt_premium": 65}'::jsonb,
    'Excellent value — includes a fast {watt}W charger in the box.',
    'Charger included in the box ({watt}W).',
    'No charger included in the retail box — additional purchase required.',
    0.90
),
(
    'hybrid_sim_limitation', <connectivity_category_id>,
    'Flags hybrid SIM/SD tray configurations',
    '{}'::jsonb,
    'Standard dual SIM configuration with a dedicated microSD slot.',
    NULL,
    'Hybrid SIM tray — the second SIM slot doubles as the microSD slot, limiting simultaneous dual-SIM and expandable storage use.',
    0.90
),
(
    'multimedia_quality', <audio_category_id>,
    'Speaker count and stereo configuration',
    '{"speakers_stereo": 2}'::jsonb,
    'Stereo speakers ({speaker_count} speakers, {speaker_positions}) for immersive audio.',
    'Single speaker setup — adequate for basic audio needs.',
    'Speaker configuration not confirmed.',
    0.85
),
(
    'aperture_low_light', <camera_category_id>,
    'Best camera aperture (MIN f-number = best low-light)',
    '{"aperture_excellent": 1.8, "aperture_good": 2.2, "aperture_min_sane": 0.8}'::jsonb,
    'Excellent low-light capability — widest aperture is f/{aperture}, allowing substantial light intake.',
    'Good low-light performance with f/{aperture} aperture on the main lens.',
    'Limited low-light performance — main lens aperture is f/{aperture}.',
    0.85
);
```

Verify:
```sql
SELECT rule_name, is_active FROM pipeline.lookup_inference_rules ORDER BY rule_id;
-- Expected: 7 rows, all is_active=TRUE
```

---

### Task 11.3 — Implement `inference_engine.py`

Read `hitl_commit_system_design_v1.md` Section 9 in full before writing.

**Module structure:**
```python
import sys
_HAS_ASYNCIO_TIMEOUT = sys.version_info >= (3, 11)
_RULE_TIMEOUT_SECONDS = 30

_RULE_HANDLERS: dict[str, Any] = {}  # populated at BOTTOM of file after all handler definitions
```

**Handler template (use as starting point for all 7 handlers):**
```python
async def _rule_<name>(rule: dict, model_id: int, url_registry_id: int) -> dict | None:
    thresholds = rule.get("thresholds") or {}
    # Extract thresholds with defaults
    # ...

    client = _get_ms_client()
    res = await asyncio.to_thread(lambda: (
        client.table("<relevant_table>")
            .select("<relevant_columns>")
            .eq("model_id", model_id)
            .execute()
    ))
    rows = res.data or []
    if not rows:
        return None  # data not available — skip

    # Evaluate logic
    # ...

    snapshot = {<relevant_data_for_audit>}
    text = _render_template(rule[f"{sentiment.lower()}_template"], **template_vars)
    sentiment = rule.get(f"sentiment_{tier.lower()}", tier)
    return {"inference_text": text, "sentiment": sentiment, "input_field_snapshot": snapshot}
```

**Critical handler-specific rules:**

For `_rule_battery_endurance`:
- Fetch `charging_specs.battery_capacity` (NOT mAh from anywhere else)
- Fetch `phone_displays.refresh_rate` (NOT `refresh_rate_max_hz` — C3 fix)
- LTPO check (N2): query `phone_display_features` for `'ltpo'` or `'adaptive'` in feature name for primary display → if found, skip the refresh rate downgrade

For `_rule_charger_in_box`:
- Column is `charging_power` (NOT `max_charging_speed_watt` — C2 fix)
- Return `None` if no rows (not a negative sentiment)

For `_rule_hybrid_sim`:
- Column is `sim_config_id` (NOT `sim_configuration_id` — M1 fix)
- Join to `lookup_sim_configurations(configuration_name)`

For `_rule_aperture_low_light`:
- Use `min(apertures)` — NEVER `max()`
- Add N5 sanity guard: `if best_aperture < 0.8: return None`
- `input_field_snapshot` must include `note: "MIN aperture used — inverse metric"`

For `_rule_jio_5g` and `_rule_airtel_5g`:
- Normalise band names: `.lower().replace(" ", "").replace("-", "")`
- Join through `lookup_network_bands(band_name)`

**Handler registry (at bottom of file after all definitions):**
```python
_RULE_HANDLERS = {
    "jio_5g_compatibility":    _rule_jio_5g,
    "airtel_5g_compatibility": _rule_airtel_5g,
    "battery_endurance_tier":  _rule_battery_endurance,
    "charger_in_box_value":    _rule_charger_in_box,
    "hybrid_sim_limitation":   _rule_hybrid_sim,
    "multimedia_quality":      _rule_multimedia_quality,
    "aperture_low_light":      _rule_aperture_low_light,
}
```

**Verification:**
```python
result = await run_inference_engine(model_id=1, url_registry_id=1)
assert result["success"] is True
print(f"Run C: evaluated={result['rules_evaluated']} written={result['rules_written']} "
      f"skipped={result['rules_skipped']} errors={len(result['errors'])}")

# Verify in DB
SELECT rule_name, sentiment, inference_text
FROM pipeline.phone_spec_inferences
WHERE model_id = 1
ORDER BY rule_id;
```

For a phone with 4 Jio 5G bands:
```sql
SELECT sentiment FROM pipeline.phone_spec_inferences
WHERE model_id = 1
AND rule_id = (SELECT rule_id FROM pipeline.lookup_inference_rules WHERE rule_name = 'jio_5g_compatibility');
-- Expected: 'Positive'
```

For a phone with main camera aperture f/1.8:
```sql
SELECT sentiment, input_field_snapshot->>'best_aperture' as best_aperture
FROM pipeline.phone_spec_inferences
WHERE model_id = 1
AND rule_id = (SELECT rule_id FROM pipeline.lookup_inference_rules WHERE rule_name = 'aperture_low_light');
-- Expected: sentiment='Positive', best_aperture='1.8'
-- (NOT the worst aperture — MIN was used)
```

---

## PHASE 12 — Integration Testing

---

### Task 12.1 — Full Phases 7.5–11 Run

Starting from a phone with a complete `final_merged_json` (from Phases 4–7):

1. `POST /extraction/validate-pre-ui` → `passed=true`
2. `POST /approval/session/start` → `session_id=N`
3. `GET /approval/staging-queue` → handle any pending entries
4. `POST /approval/staging/resolve` × N → all staging resolved
5. `GET /approval/phone/{final_id}` → verify `pending_staging_values=0`
6. `POST /approval/resolve-conflict` × N → all flagged conflicts resolved
7. `GET /approval/phone/{final_id}` → verify `has_unresolved_conflicts=false`
8. `POST /approval/spec/approve` → gate condition 3
9. `POST /approval/experiences/approve` → gate conditions 4+5
10. `POST /approval/validate-pre-commit` → `passed=true`
11. `POST /approval/commit` → `success=true`, note `model_id`
12. `GET /approval/phone/{final_id}` → verify `url_registry.status='stored_mainDB'`
13. Verify `mobile_specs.phones` row exists
14. Verify `pipeline.phone_spec_inferences` rows exist (Run C ran successfully)

### Task 12.2 — Gate Blocking Tests

1. `POST /approval/commit` before `spec/approve` → HTTP 400, `spec_not_approved` error
2. `POST /approval/commit` with `has_unresolved_conflicts=true` → HTTP 400
3. `POST /approval/commit` with `pending_staging_values > 0` → HTTP 400
4. `POST /approval/validate-pre-commit` with an unresolved string in a SCALAR_FK_MAP field → HTTP 400, `fk_not_resolved` error

### Task 12.3 — Idempotent Re-Commit

1. `POST /approval/commit` on an already-committed phone
2. Verify `mobile_specs.phones` has ONE row (not two)
3. Verify `pipeline.db_commit_runs` has TWO rows (both runs recorded)
4. Verify `pipeline.phone_spec_inferences` has updated (not duplicated) rows

### Task 12.4 — Staging Back-Propagation Verification

1. Find a phone with a staging entry
2. Inspect `final_json[field_path]` BEFORE resolution → should be a string
3. `POST /approval/staging/resolve` with `resolution='mapped_to_existing'` and a valid `resolved_lookup_id`
4. Fetch `final_json[field_path]` AFTER resolution → must be the integer `resolved_lookup_id`
5. `POST /approval/validate-pre-commit` → no `fk_not_resolved` error for that field

### Task 12.5 — Inverse Metric Verification (Aperture)

1. Commit a phone with a multi-lens camera: main lens f/1.8, telephoto f/3.5, ultrawide f/2.2
2. Query `pipeline.phone_spec_inferences` for `aperture_low_light` rule
3. Verify `input_field_snapshot.best_aperture = 1.8` (not 3.5)
4. Verify `sentiment = 'Positive'` (f/1.8 ≤ threshold 1.8)

### Task 12.6 — LTPO Battery Exemption

1. Commit a phone with: `battery_capacity = 4800mAh`, `refresh_rate = 120Hz`, display has LTPO feature
2. Query `battery_endurance_tier` inference — base tier is `Neutral` (4800 < 5000 mAh_excellent)
3. Verify sentiment = `Neutral` (NOT downgraded to Negative) because LTPO exempts the high-refresh penalty
4. Verify `input_field_snapshot.is_adaptive_refresh = true`

### Task 12.7 — Evidence Tooltip (No 404)

1. `GET /approval/evidence/{final_id}/nonexistent.deeply.nested.field`
2. Verify HTTP 200 response with `{"evidence_text": null, "source_label": "No source recorded"}`
3. Verify NOT HTTP 404

---

## Known Constraints

| Constraint | Detail |
|---|---|
| `public.brands` pre-seeded | Commit fails at Step 3 with clear error if brand not in `public.brands`. Add brand manually via SQL before committing phones of that brand. |
| `video_capabilities` always present | `final_json.pop("video_capabilities", None)` at start of `run_db_commit()`. Never treat as error. |
| LOOKUP_CACHE currency | If new lookup rows inserted during review, call `/extraction/cache/refresh` before commit. Stale cache → fields written as NULL → appear in `unresolved_fields`. |
| Run C timeout requires Python 3.11+ | `asyncio.timeout()` not available on 3.10. Per-rule timeout guard silently skipped. Upgrade to 3.11+ for production. |
| `evidence_quote` is immutable | HTTP 400 for any attempt to edit it via `/experience/edit`. |
| `_copy_if_present()` never clears committed values | Re-committing a phone does not clear any previously committed non-null fields. Direct SQL update required to explicitly null a committed field. |
| Both experience gate conditions set together | `experience_human_approved` and `experience_entries_reviewed` are always set in the same call. No API path sets one without the other. |
| New inference rules require both DB row + Python handler | Neither alone is sufficient. Rules without handlers are skipped (WARNING). Handlers without DB rows are never called. |
