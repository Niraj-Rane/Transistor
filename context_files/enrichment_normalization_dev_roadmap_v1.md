# TechAdvisor — Enrichment & Normalisation Pipeline
## Development Roadmap
**Version:** 1.0
**Module:** Admin Backend — Post-Extraction Pipeline
**Type:** AI Agent Implementation Roadmap
**Depends on:**
- `enrichment_normalization_system_design_v1.md` — read before starting
- `extraction_pipeline_system_design_v1.md` — for upstream context
- `Pipeline_schema_SQL_queries.md` — for schema reference
- `Mobile_schema_SQL_queries.md` — for mobile_specs schema
**Last updated:** May 2026

---

## HOW TO USE THIS DOCUMENT

This document is written for an AI coding agent (Antigravity) implementing Phases 4–11 from scratch. Each phase is self-contained. Complete phases in order. Do not start a phase until the previous phase passes its verification checklist.

**Reading order before any implementation:**
1. `enrichment_normalization_system_design_v1.md` (required — all decisions and architecture)
2. `extraction_pipeline_system_design_v1.md` (required — upstream pipeline context)
3. `Pipeline_schema_SQL_queries.md` (required — all table schemas before writing any query)
4. `Mobile_schema_SQL_queries.md` (required — mobile_specs tables for commit phase)
5. This document (implementation tasks)

**Obsidian MCP usage:**
- Before calling any existing function: read the file to verify the signature
- Before writing any query: verify column names in the schema doc
- Never guess imports or column names

---

## Global Implementation Rules

1. **Layered architecture:** API → Service → Repository. Never call `get_client()` in a service. Never write business logic in the API layer.
2. **All sync DB calls** wrapped in `asyncio.to_thread()` in service layer.
3. **Schema prefix required:** `get_client().schema("pipeline")` for pipeline tables, `.schema("mobile_specs")` for committed data.
4. **All `/approval` endpoints** require `_require_admin_auth` dependency.
5. **Never guess imports.** Read the file first.
6. **LOOKUP_CACHE guard:** Every service that depends on LOOKUP_CACHE must check `if not LOOKUP_CACHE: raise RuntimeError(...)` before proceeding.
7. **Idempotency:** Every Phase 4–10 function must be safely re-runnable. Use upserts, ON CONFLICT guards, and the delete-before-reinsert pattern for conflict logs.
8. **`is_superseded=FALSE` filter:** Every query on `phone_experiences` must include this filter.
9. **`is_suppressed=FALSE` filter:** Every query on `phone_experiences` at commit time must include this filter.
10. **`video_capabilities` key:** Present in `final_json`. Never treat as an error. Always discarded at commit by `final_json.pop("video_capabilities", None)`.
11. **`_copy_if_present()` null-skip:** Never copy a None value from source to destination dict in the commit orchestrator. Non-None values only.

---

## Project Folder Structure (This Pipeline's Files)

```
app/
  services/
    normalizer.py              # Phase 4 — LOOKUP_CACHE + run_normalisation()
    gap_analyzer.py            # Phase 5 — detect_missing_fields()
    enrichment_orchestrator.py # Phase 6 — run_enrichment()
    conflict_resolver.py       # Phase 7 — detect_and_resolve_conflicts() + build_final_merged_json()
    commit_orchestrator.py     # HITL & Commit Pipeline (separate document)
    inference_engine.py        # HITL & Commit Pipeline (separate document)
    gemini_client.py           # EXISTING — call_gemini_grounded() already present
  repositories/
    extraction_repository.py   # EXTEND — new functions per phase
    mobile_specs_repository.py # HITL & Commit Pipeline (separate document)
  api/
    extraction.py              # EXTEND — add Phase 4–7.5 endpoints
    approval.py                # HITL & Commit Pipeline (separate document)
  config/
    field_mapping.py           # EXISTING — SCALAR_FK_MAP, ARRAY_FK_MAP, FIELD_PRIORITY_MAP,
                               #            FIELD_SITE_HINTS, JUNCTION_TABLE_FIELDS,
                               #            RUN_C_CALCULATED_FIELDS, NUMERIC_PRECISION_FIELDS
```

---

## DB Migrations (Apply Before Any Code)

Apply in order. Append each to `Database_migration.md`.

### Migration 12 — `normalization_runs` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.normalization_runs (
    normalization_run_id  SERIAL PRIMARY KEY,
    output_id             INT NOT NULL REFERENCES pipeline.spec_extraction_output(output_id),
    url_registry_id       INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    status                VARCHAR(20) NOT NULL DEFAULT 'running'
                          CHECK (status IN ('running', 'completed', 'failed')),
    issue_count           INT NOT NULL DEFAULT 0,
    issues_found          JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_message         TEXT,
    started_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at           TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### Migration 13 — `normalized_spec_json` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.normalized_spec_json (
    normalized_id         SERIAL PRIMARY KEY,
    normalization_run_id  INT NOT NULL REFERENCES pipeline.normalization_runs(normalization_run_id),
    url_registry_id       INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    normalized_json       JSONB NOT NULL,
    remaining_null_count  INT NOT NULL DEFAULT 0,
    ready_for_enrichment  BOOLEAN NOT NULL DEFAULT FALSE,
    ready_for_commit      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_normalized_spec_json_run
ON pipeline.normalized_spec_json(normalization_run_id);
```

### Migration 14 — `lookup_value_staging` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.lookup_value_staging (
    staging_id            SERIAL PRIMARY KEY,
    extracted_value       TEXT NOT NULL,
    target_lookup_table   TEXT NOT NULL,
    field_path            TEXT NOT NULL,
    url_registry_id       INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    source_stage          TEXT NOT NULL,
    status                VARCHAR(30) NOT NULL DEFAULT 'pending_review'
                          CHECK (status IN ('pending_review','resolved','rejected','committed_as_null')),
    resolved_lookup_id    INT,
    resolved_by           TEXT,
    resolved_at           TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_staging_value_table
        UNIQUE (extracted_value, target_lookup_table)
);
```

### Migration 15 — `missing_fields_log` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.missing_fields_log (
    missing_field_id        SERIAL PRIMARY KEY,
    normalized_id           INT NOT NULL REFERENCES pipeline.normalized_spec_json(normalized_id),
    url_registry_id         INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    field_path              TEXT NOT NULL,
    missing_type            VARCHAR(10) NOT NULL CHECK (missing_type IN ('type_a', 'type_b')),
    priority                VARCHAR(10) NOT NULL DEFAULT 'medium'
                            CHECK (priority IN ('high', 'medium', 'skip')),
    preferred_site_hint     TEXT,
    query_template_override TEXT,
    enrichment_attempted    BOOLEAN NOT NULL DEFAULT FALSE,
    enrichment_successful   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_missing_fields_log
        UNIQUE (normalized_id, field_path)
);
```

### Migration 16 — `type_b_gap_candidates` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.type_b_gap_candidates (
    candidate_id      SERIAL PRIMARY KEY,
    missing_field_id  INT NOT NULL REFERENCES pipeline.missing_fields_log(missing_field_id) ON DELETE CASCADE,
    url_registry_id   INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    candidate_value   TEXT NOT NULL,
    lookup_table      TEXT NOT NULL,
    lookup_row_id     INT NOT NULL,
    inclusion_reason  TEXT NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### Migration 17 — `enrichment_runs` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.enrichment_runs (
    enrichment_run_id  SERIAL PRIMARY KEY,
    normalized_id      INT NOT NULL REFERENCES pipeline.normalized_spec_json(normalized_id),
    url_registry_id    INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    search_provider    VARCHAR(50) NOT NULL DEFAULT 'gemini_grounding',
    status             VARCHAR(30) NOT NULL DEFAULT 'running'
                       CHECK (status IN ('running','completed','partially_completed','failed')),
    fields_targeted    INT NOT NULL DEFAULT 0,
    fields_resolved    INT NOT NULL DEFAULT 0,
    total_api_cost_inr NUMERIC(8,2) NOT NULL DEFAULT 0.00,
    error_message      TEXT,
    started_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at        TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### Migration 18 — `enrichment_search_queries` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.enrichment_search_queries (
    query_id             SERIAL PRIMARY KEY,
    enrichment_run_id    INT NOT NULL REFERENCES pipeline.enrichment_runs(enrichment_run_id),
    missing_field_id     INT NOT NULL REFERENCES pipeline.missing_fields_log(missing_field_id),
    query_text           TEXT NOT NULL,
    query_template_used  TEXT,
    grounding_used       BOOLEAN NOT NULL DEFAULT TRUE,
    http_status          INT,
    api_cost_inr         NUMERIC(6,2) NOT NULL DEFAULT 0.00,
    error_message        TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### Migration 19 — `enrichment_field_candidates` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.enrichment_field_candidates (
    candidate_id       SERIAL PRIMARY KEY,
    query_id           INT REFERENCES pipeline.enrichment_search_queries(query_id),
    missing_field_id   INT NOT NULL REFERENCES pipeline.missing_fields_log(missing_field_id),
    enrichment_run_id  INT NOT NULL REFERENCES pipeline.enrichment_runs(enrichment_run_id),
    field_path         TEXT NOT NULL,
    extracted_value    TEXT NOT NULL,
    raw_confidence     NUMERIC(4,2) NOT NULL,
    confidence         NUMERIC(4,2) NOT NULL,
    evidence_text      TEXT,
    source_url         TEXT,
    source_domain      TEXT,
    source_tier        VARCHAR(30) NOT NULL DEFAULT 'unknown',
    is_selected        BOOLEAN NOT NULL DEFAULT FALSE,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_enrichment_candidates_field
ON pipeline.enrichment_field_candidates(missing_field_id, confidence DESC);
```

### Migration 20 — `merge_conflict_log` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.merge_conflict_log (
    conflict_id               SERIAL PRIMARY KEY,
    url_registry_id           INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    normalized_id             INT NOT NULL REFERENCES pipeline.normalized_spec_json(normalized_id),
    field_path                TEXT NOT NULL,
    run_a_value               JSONB,
    enrichment_value          JSONB,
    enrichment_candidate_id   INT REFERENCES pipeline.enrichment_field_candidates(candidate_id),
    resolution                VARCHAR(30) NOT NULL DEFAULT 'flagged'
                              CHECK (resolution IN ('flagged','kept_run_a','kept_enrichment','human_override')),
    resolved_by               VARCHAR(50),
    resolution_note           TEXT,
    resolved_at               TIMESTAMPTZ,
    human_override_value      JSONB,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_merge_conflict_normalized
ON pipeline.merge_conflict_log(normalized_id, resolution);
```

### Migration 21 — `final_merged_json` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.final_merged_json (
    final_id                   SERIAL PRIMARY KEY,
    url_registry_id            INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    normalized_id              INT NOT NULL REFERENCES pipeline.normalized_spec_json(normalized_id),
    enrichment_run_id          INT REFERENCES pipeline.enrichment_runs(enrichment_run_id),
    final_json                 JSONB NOT NULL,
    fields_remaining_null      INT NOT NULL DEFAULT 0,
    has_unresolved_conflicts   BOOLEAN NOT NULL DEFAULT FALSE,
    pending_staging_values     INT NOT NULL DEFAULT 0,
    spec_human_approved        BOOLEAN NOT NULL DEFAULT FALSE,
    experience_human_approved  BOOLEAN NOT NULL DEFAULT FALSE,
    experience_entries_reviewed BOOLEAN NOT NULL DEFAULT FALSE,
    ready_for_commit           BOOLEAN NOT NULL DEFAULT FALSE,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_final_merged_json_normalized
        UNIQUE (normalized_id)
);
```

### Migrations 22–31 — Covered in HITL & Commit Pipeline

Migrations for `pre_ui_validation_runs`, `admin_review_sessions`, `admin_field_overrides`, `admin_experience_overrides`, `commit_validation_runs`, `db_commit_runs`, `phone_spec_inferences`, `inference_runs`, `lookup_inference_rules`, and `phone_experiences` additions are defined in `hitl_commit_dev_roadmap_v1.md`.

Apply those migrations before starting the HITL pipeline implementation. The enrichment pipeline (Phases 4–7) depends only on Migrations 12–21 above.

**Verification after Migrations 12–21:**
```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'pipeline'
  AND table_name IN (
    'normalization_runs', 'normalized_spec_json', 'lookup_value_staging',
    'missing_fields_log', 'enrichment_runs', 'enrichment_field_candidates',
    'merge_conflict_log', 'final_merged_json'
  );
-- Expected: 8 rows
```

---

## PHASE 4 — Normalisation Engine
**Purpose:** Transform `partial_json` (raw LLM strings) into `normalized_json` (resolved PKs, stripped units, coerced types, range-validated values).

**Files modified:**
- `app/services/normalizer.py` (implement)
- `app/repositories/extraction_repository.py` (extend)
- `app/api/extraction.py` (add endpoints)

---

### Task 4.1 — Add Phase 4 repository functions

Read `extraction_repository.py` in full. Add the following:

```python
def fetch_spec_extraction_output(output_id: int) -> dict:
    """
    Returns spec_extraction_output row by output_id.
    Keys: output_id, extraction_run_id, url_registry_id, partial_json, evidence_json.
    Raises ValueError if not found.
    """

def insert_normalisation_run(payload: dict) -> int:
    """
    Inserts a normalization_runs row. Returns normalization_run_id.
    payload: output_id, url_registry_id, status
    """

def update_normalisation_run(norm_run_id: int, payload: dict) -> None:
    """Partial update on normalization_runs row."""

def upsert_normalized_spec(payload: dict) -> int:
    """
    Upserts a normalized_spec_json row. Returns normalized_id.
    payload: normalization_run_id, url_registry_id, normalized_json,
             remaining_null_count, ready_for_enrichment, ready_for_commit
    ON CONFLICT (normalization_run_id) DO UPDATE.
    """

def fetch_normalized_spec(normalized_id: int) -> dict:
    """
    Returns normalized_spec_json row by normalized_id.
    Raises ValueError if not found.
    """

def insert_lookup_value_staging(payload: dict) -> None:
    """
    Inserts a lookup_value_staging row. Silently ignores ON CONFLICT
    (extracted_value, target_lookup_table) — idempotent.
    payload: extracted_value, target_lookup_table, field_path,
             url_registry_id, source_stage
    """
```

---

### Task 4.2 — Implement `normalizer.py`

Read the system design Section 6.1 and Decision 1–5 before writing. Implement:
- `build_lookup_cache()` — async, calls `_load_one_table()` for each table in `SCALAR_FK_MAP.values() | ARRAY_FK_MAP.values()`
- `run_normalisation(output_id)` — full 10-step sequence
- All internal helpers: `resolve_lookup_value()`, `clean_for_lookup()`, `_normalize_band_value()`, `_strip_numeric_suffix()`, `_coerce_boolean()`, `_check_range()`, `_apply_brand_charging_fallback()`, `_resolve_scalar_fks()`, `_resolve_array_fks()`, `_send_to_staging()`, `_walk_and_strip_units()`, `_walk_and_coerce_booleans()`, `_validate_ranges()`, `_count_nulls()`, `_expand_wildcard_path()`, `_get_nested()`, `_set_nested()`, `_tokenize_path()`
- Module-level: `LOOKUP_CACHE`, `_LOOKUP_CANONICAL`, `_NO_FUZZY_TABLE_PATHS`, `_FUZZY_THRESHOLD`, `_FUZZY_MIN_LENGTH`, `_RANGE_CONSTRAINTS`, `_BRAND_CHARGING_FALLBACK`

**Key implementation rules:**
- `LOOKUP_CACHE` guard at the top of `run_normalisation()`: raise `RuntimeError` if empty
- `_send_to_staging()` must be called via sync `insert_lookup_value_staging()` (not async) — it is called from within `_resolve_scalar_fks()` which runs in `asyncio.to_thread()`
- `_resolve_scalar_fks()` and `_resolve_array_fks()` are synchronous functions called via `asyncio.to_thread()`
- `_normalize_band_value()` called INSIDE `_resolve_array_fks` BEFORE `resolve_lookup_value()` for band fields
- Step 8.5 (`_apply_brand_charging_fallback()`) runs AFTER range validation (Step 8)

**Verification:**
```python
import asyncio
from app.services.normalizer import build_lookup_cache, run_normalisation, LOOKUP_CACHE

async def test():
    await build_lookup_cache()
    assert len(LOOKUP_CACHE) > 10, "cache should have >10 tables"

    # Run normalisation on an existing output_id
    result = await run_normalisation(output_id=1)
    assert result["success"] is True
    assert result["normalized_id"] > 0
    assert isinstance(result["issue_count"], int)
    print("Normalisation result:", result)

asyncio.run(test())
```

---

### Task 4.3 — Add Phase 4 endpoints to `extraction.py`

Read `extraction.py` in full. Add:

```python
class NormaliseRequest(BaseModel):
    output_id: int
    pipeline_run_id: str | None = None

@router.post("/normalise")
@limiter.limit("10/minute")
async def normalise_endpoint(req: NormaliseRequest, request: Request):
    """POST /extraction/normalise — Phase 4 normalisation."""
    try:
        result = await run_normalisation(req.output_id)
        return result
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Normalisation failed: {exc}")

@router.post("/cache/refresh")
async def refresh_cache_endpoint():
    """POST /extraction/cache/refresh — rebuild LOOKUP_CACHE."""
    await build_lookup_cache()
    return {"success": True, "table_count": len(LOOKUP_CACHE)}
```

**Verification:**
- `POST /extraction/normalise` with valid `output_id` returns `{"success": true, "normalized_id": N, ...}`
- `POST /extraction/cache/refresh` returns `{"success": true, "table_count": N}`
- `POST /extraction/normalise` with empty LOOKUP_CACHE returns HTTP 503

---

## PHASE 5 — Gap Analysis

**Purpose:** Walk `normalized_json` and log every null/empty field for enrichment targeting.

**Files modified:**
- `app/services/gap_analyzer.py` (implement)
- `app/repositories/extraction_repository.py` (extend)
- `app/api/extraction.py` (add endpoint)

---

### Task 5.1 — Add Phase 5 repository functions

```python
def fetch_url_registry_status(url_registry_id: int) -> dict:
    """Returns {status, brand, model_name} from url_registry."""

def insert_missing_field_log(payload: dict) -> int | None:
    """
    Upserts a missing_fields_log row. Returns missing_field_id.
    payload: normalized_id, url_registry_id, field_path, missing_type,
             priority, preferred_site_hint, query_template_override
    ON CONFLICT (normalized_id, field_path) DO UPDATE.
    Returns None if insert was a no-op (existing row not updated).
    """

def fetch_junction_table_existing_pks(
    url_registry_id: int,
    generic_path: str,
    table_path: str,
) -> list[dict]:
    """
    For a type_b gap on a phone already in mainDB, queries the junction table
    for all PKs currently associated with this phone.
    Returns: [{pk: int, canonical_value: str}]
    The table_path format is "schema.table.column".
    """

def insert_type_b_gap_candidates(candidates: list[dict]) -> None:
    """
    Bulk-inserts type_b_gap_candidates rows. Ignores conflicts.
    Each dict: {missing_field_id, url_registry_id, candidate_value,
                lookup_table, lookup_row_id, inclusion_reason}
    """
```

---

### Task 5.2 — Implement `gap_analyzer.py`

Implement `detect_missing_fields(normalized_id)`. See system design Section 6.2 and Decisions 5.

**Internal functions:**
- `_walk_nulls(data, prefix)` — recursive walker, returns list of concrete gap paths
- `_generic_path(concrete_path)` — converts `displays[0].panel_type` → `displays[*].panel_type`
- `_resolve_chipset_site_hint(chipset_name)` — keyword-to-domain map
- `_create_type_b_candidates(missing_field_id, url_registry_id, generic_path)` — best-effort, errors swallowed

**Dependency filters (must be in detect_missing_fields before log creation):**
1. `body.stylus_features`: skip if `has_stylus == False`
2. Wireless charging sub-fields: skip if `wireless_charging == False`
3. Any field with `priority == 'skip'` in `FIELD_PRIORITY_MAP`: skip

**Verification:**
```python
result = await detect_missing_fields(normalized_id=1)
assert isinstance(result, list)
assert all(isinstance(i, int) for i in result)
print(f"Gap analysis: {len(result)} missing fields logged")
```

---

### Task 5.3 — Add Phase 5 endpoint to `extraction.py`

```python
class GapAnalysisRequest(BaseModel):
    normalized_id: int

@router.post("/gaps")
async def gap_analysis_endpoint(req: GapAnalysisRequest):
    """POST /extraction/gaps — Phase 5 gap analysis."""
    try:
        created_ids = await detect_missing_fields(req.normalized_id)
        return {"success": True, "missing_fields_logged": len(created_ids), "ids": created_ids}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gap analysis failed: {exc}")
```

---

## PHASE 6 — Enrichment

**Purpose:** Fire one Gemini grounded query per missing field. Store candidates with source tier and confidence adjustment.

**Files modified:**
- `app/services/enrichment_orchestrator.py` (implement)
- `app/repositories/extraction_repository.py` (extend)
- `app/api/extraction.py` (add endpoint)

---

### Task 6.1 — Add Phase 6 repository functions

```python
def fetch_gap_fields_for_enrichment(normalized_id: int) -> list[dict]:
    """
    Returns missing_fields_log rows where enrichment_attempted=FALSE,
    ordered by priority (high first, medium second).
    Returns: [{missing_field_id, field_path, missing_type, priority,
               preferred_site_hint, query_template_override}]
    """

def insert_enrichment_run(payload: dict) -> int:
    """Inserts enrichment_runs row. Returns enrichment_run_id."""

def update_enrichment_run(enrichment_run_id: int, payload: dict) -> None:
    """Partial update on enrichment_runs row."""

def insert_enrichment_search_query(payload: dict) -> int:
    """Inserts enrichment_search_queries row. Returns query_id."""

def update_enrichment_search_query(query_id: int, payload: dict) -> None:
    """Partial update on enrichment_search_queries row."""

def insert_enrichment_candidate(payload: dict) -> int:
    """Inserts enrichment_field_candidates row. Returns candidate_id."""

def deselect_all_candidates_for_field(missing_field_id: int) -> None:
    """Sets is_selected=FALSE on all enrichment_field_candidates for this field."""

def fetch_best_existing_candidate_confidence(missing_field_id: int) -> float | None:
    """
    Returns the highest confidence score among existing candidates for this field.
    Returns None if no candidates exist.
    """

def update_missing_field_log_attempted(missing_field_id: int, successful: bool) -> None:
    """Sets enrichment_attempted=TRUE and enrichment_successful=successful."""

def fetch_chipset_enrichment_copy(chipset_name: str, field_path: str) -> dict | None:
    """
    For chipset dedup: find an existing is_selected=TRUE enrichment_field_candidates
    row for any phone with this chipset_name and this field_path.
    Returns the row dict or None.
    Join path: enrichment_field_candidates → missing_fields_log → normalized_spec_json
               → normalized_spec_json.normalized_json->>'chipset'->>'chipset_name'
    """
```

---

### Task 6.2 — Implement `enrichment_orchestrator.py`

Implement `run_enrichment(normalized_id, brand, model)`. See system design Section 6.3 and Decisions 6–9.

**Module-level constants:**
```python
_GROUNDED_QUERY_COST_INR: float = 2.94
_MAX_ENRICHMENT_FIELDS_PER_RUN: int = 20
_TIER_RULES: list[tuple[list[str], str]]  # (see system design)
_FIELD_LABELS: dict[str, str]             # (see system design — full map required)
```

**Functions to implement:**
- `run_enrichment(normalized_id, brand, model)` — main orchestrator (Steps 1–6)
- `build_enrichment_prompt(brand, model, field_path, site_hint, template_override)` — natural-language question builder
- `adjust_confidence_for_source_url(raw_confidence, source_url, brand, model)` — URL quality penalty
- `_determine_source_tier(source_domain)` — domain → tier string
- `_should_auto_select(source_tier, confidence, missing_field_id)` — async, wraps sync DB call
- `_try_chipset_dedup(chipset_name, missing_field_id, field_path, enrichment_run_id, brand, model)` — async
- `_is_valid_value(val)` — guard against None/empty string
- `_clean_extracted_value(val)` — strip double-quote wrapping

**Critical E1 rule:** `deselect_all_candidates_for_field(missing_field_id)` must be called BEFORE `insert_enrichment_candidate()` whenever `is_selected=True`.

**Critical template_override.format() guard:** Wrap `template_override.format(brand=brand, model=model)` in try/except KeyError. On KeyError, use the raw template string as-is (templates may contain literal `{braces}` that are not format placeholders).

**Verification:**
```python
result = await run_enrichment(normalized_id=1, brand="Samsung", model="Galaxy S25 Ultra")
assert result["success"] is True
assert result["fields_targeted"] > 0
print(f"Enrichment: {result['fields_resolved']}/{result['fields_targeted']} resolved, "
      f"cost=₹{result['total_api_cost_inr']:.2f}")
```

---

### Task 6.3 — Add Phase 6 endpoint to `extraction.py`

```python
class EnrichRequest(BaseModel):
    normalized_id: int
    brand: str
    model_name: str

@router.post("/enrich")
async def enrich_endpoint(req: EnrichRequest):
    """POST /extraction/enrich — Phase 6 enrichment."""
    try:
        result = await run_enrichment(req.normalized_id, req.brand, req.model_name)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Enrichment failed: {exc}")
```

---

## PHASE 7 — Conflict Resolution + Final Merge

**Purpose:** Compare Run A normalised values with enrichment candidates. Auto-resolve or flag conflicts. Build `final_merged_json`.

**Files modified:**
- `app/services/conflict_resolver.py` (implement)
- `app/repositories/extraction_repository.py` (extend)
- `app/api/extraction.py` (add endpoint)

---

### Task 7.1 — Add Phase 7 repository functions

```python
def fetch_selected_enrichment_candidates(enrichment_run_id: int) -> list[dict]:
    """
    Returns enrichment_field_candidates where is_selected=TRUE for this run.
    Returns: [{candidate_id, field_path, extracted_value, confidence, source_tier,
               evidence_text, source_url, source_domain}]
    """

def fetch_all_enrichment_candidates_for_run(enrichment_run_id: int) -> list[dict]:
    """
    Returns ALL enrichment_field_candidates for this run, ordered confidence DESC.
    Used by build_final_merged_json for the fill pass (C7 — all candidates, not just selected).
    """

def fetch_latest_spec_output_for_phone(url_registry_id: int) -> dict | None:
    """
    Returns the most recent spec_extraction_output row for this phone.
    Keys: evidence_json (JSONB), output_id, extraction_run_id.
    Returns None if not found.
    Previously named fetch_spec_extraction_output — C1 rename.
    """

def fetch_oem_raw_ids_for_phone(url_registry_id: int) -> set[int]:
    """
    Returns all raw_scraped_data.raw_id values where site_name LIKE '%_official'
    for this url_registry_id.
    Used for Run A source tier detection in conflict resolution (C5 fix).
    Returns empty set if none found.
    """

def delete_conflict_log_for_phone(normalized_id: int) -> None:
    """
    Deletes all merge_conflict_log rows for this normalized_id where
    resolution != 'human_override' (preserve admin overrides).
    Called for idempotency before re-inserting conflict batch (#7 fix).
    """

def insert_merge_conflict(payload: dict) -> int:
    """Inserts merge_conflict_log row. Returns conflict_id."""

def fetch_conflict_resolution_map(normalized_id: int) -> dict[str, str]:
    """
    Returns {field_path: resolution} for all resolved conflicts for this normalized_id.
    Used in build_final_merged_json to determine which fields to overwrite.
    """

def upsert_final_merged_json(payload: dict) -> int:
    """
    Upserts final_merged_json row. Returns final_id.
    ON CONFLICT (normalized_id) DO UPDATE.
    """

def fetch_final_merged_json(final_id: int) -> dict | None:
    """Returns final_merged_json row by final_id. None if not found."""

def fetch_flagged_conflict_count(normalized_id: int) -> int:
    """Returns count of merge_conflict_log rows where resolution='flagged'."""

def fetch_pending_staging_count(url_registry_id: int) -> int:
    """Returns count of lookup_value_staging rows where status='pending_review'."""
```

---

### Task 7.2 — Implement `conflict_resolver.py`

Implement `detect_and_resolve_conflicts(normalized_id, enrichment_run_id)` and `build_final_merged_json(normalized_id, enrichment_run_id)`. See system design Section 6.4–6.5 and Decisions 10–12.

**Module-level constants:**
```python
_IMPLIED_CONF_OEM:         float = 0.90
_IMPLIED_CONF_SCRAPED:     float = 0.80
_IMPLIED_CONF_TRANSCRIPT:  float = 0.75
_IMPLIED_CONF_NO_EVIDENCE: float = 0.65
_OEM_AUTO_THRESHOLD:       float = 0.85
_DELTA_THRESHOLD:          float = 0.20
```

**Functions to implement:**
- `detect_and_resolve_conflicts(normalized_id, enrichment_run_id)` — full conflict pass (#7 collect-delete-insert pattern)
- `build_final_merged_json(normalized_id, enrichment_run_id)` — merge normalized + fills + winners → upsert
- `_coerce_to_match(run_a_val, enr_val)` — type coercion (C4)
- `_infer_run_a_source_tier(field_path, evidence_json, oem_raw_ids)` — OEM detection (C5)
- `_infer_run_a_confidence(field_path, evidence_json, oem_raw_ids)` — implied confidence
- `_auto_resolve_conflict(run_a_source_tier, run_a_conf, enrichment_tier, enrichment_conf)` — four rules
- `_get_at_path(obj, path)`, `_set_at_path(obj, path, value)` — path navigation (C9: _set_at_path logs WARNING on fail)
- `_parse_path(path)` — path tokeniser
- `_count_nulls(obj)` — recursive null counter
- `_path_has_secondary_index(path)` — C8 secondary index detection
- `KNOWN_SPEC_TOP_LEVEL_KEYS`, `REQUIRED_FIELDS`, `NUMERIC_FIELD_PATTERNS`, `BOOLEAN_FIELD_PATTERNS` — used by validation_service

**Critical #7 pattern:**
```python
pending_payloads = []
for cand in candidates:
    # ... classify, build payload, append to pending_payloads ...
# ONLY after all payloads are collected:
await asyncio.to_thread(delete_conflict_log_for_phone, normalized_id)
for payload in pending_payloads:
    conflict_id = await asyncio.to_thread(insert_merge_conflict, payload)
```

**Verification:**
```python
result = await detect_and_resolve_conflicts(normalized_id=1, enrichment_run_id=1)
print(f"Conflicts: fill={result['fill_count']} concordant={result['concordant_count']} "
      f"auto={result['auto_resolved_count']} flagged={result['flagged_count']}")

final_id = await build_final_merged_json(normalized_id=1, enrichment_run_id=1)
assert isinstance(final_id, int)
print(f"Final merged JSON created: final_id={final_id}")
```

---

### Task 7.3 — Add Phase 7 endpoint to `extraction.py`

```python
class ConflictResolveRequest(BaseModel):
    normalized_id: int
    enrichment_run_id: int

@router.post("/resolve-conflicts")
async def resolve_conflicts_endpoint(req: ConflictResolveRequest):
    """POST /extraction/resolve-conflicts — Phase 7 conflict resolution + final merge."""
    try:
        conflict_result = await detect_and_resolve_conflicts(
            req.normalized_id, req.enrichment_run_id
        )
        final_id = await build_final_merged_json(
            req.normalized_id, req.enrichment_run_id
        )
        return {**conflict_result, "final_id": final_id}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Conflict resolution failed: {exc}")
```

---

## PHASES 7.5–11 — Covered in HITL & Commit Pipeline

Phases 7.5 (Pre-UI Validation), 8 (Admin HITL Gate), 9 (Pre-Commit Validation), 10 (DB Commit), and 11 (Run C Inference) are fully specified in:

**`hitl_commit_dev_roadmap_v1.md`**

The enrichment pipeline's responsibility ends after Phase 7 (`build_final_merged_json`). Hand off: the `final_merged_json` row created by `POST /extraction/resolve-conflicts` is the input artifact for the HITL pipeline.

---

## PHASE 7 Integration Test

After completing Phases 4–7, run this end-to-end check before handing off:

1. `POST /extraction/normalise` with a valid `output_id` → `normalized_id` created, `issue_count` reasonable
2. `POST /extraction/cache/refresh` → `table_count > 0`
3. `POST /extraction/gaps` → `missing_fields_logged > 0`
4. `POST /extraction/enrich` → `fields_resolved > 0`, `total_api_cost_inr > 0`
5. `POST /extraction/resolve-conflicts` → `final_id` created, `fields_remaining_null` count present
6. Query `pipeline.final_merged_json` for the phone → `final_json` is a non-empty JSONB object, all five gate conditions are FALSE (set by HITL pipeline)
7. Confirm `pipeline.merge_conflict_log` has rows where `resolution != 'flagged'` (auto-resolved) and zero or more `'flagged'` rows (awaiting admin in HITL)

---

## Known Constraints

| Constraint | Detail |
|---|---|
| `LOOKUP_CACHE` must be rebuilt | `POST /extraction/cache/refresh` required after server restart and after inserting new lookup rows |
| Enrichment cost cap | `_MAX_ENRICHMENT_FIELDS_PER_RUN = 20`. Maximum ₹58.80 per phone. |
| Single-worker deployment | Inherited from extraction pipeline. `uvicorn --workers 1` required. |
| `phone_experiences` are read-only here | This pipeline never writes `is_suppressed` or `is_verified` — those are HITL pipeline concerns. |
| `phone_experiences` are Stage 2 aggregates | Rows are derived from `phone_experience_candidates` via Run B Stage 2. The `is_superseded` flag is managed by Run B re-runs in the Extraction Pipeline. |
