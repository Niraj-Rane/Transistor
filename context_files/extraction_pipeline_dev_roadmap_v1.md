# TechAdvisor — Extraction Pipeline
## Development Roadmap
**Version:** 1.0
**Module:** Admin Backend — Extraction Pipeline
**Type:** AI Agent Implementation Roadmap
**Depends on:**
- `extraction_pipeline_system_design_v1.md` — read before starting
- `Pipeline_schema_SQL_queries.md` — for schema reference
- `Mobile_schema_SQL_queries.md` — for mobile_specs schema reference
**Last updated:** May 2026

---

## HOW TO USE THIS DOCUMENT

This document is written for an AI coding agent (Antigravity) implementing the extraction pipeline from scratch. Each phase is self-contained. Complete phases in order. Do not start a phase until the previous phase passes its verification checklist.

**Reading order before any implementation:**
1. `extraction_pipeline_system_design_v1.md` (required — architecture, all decisions)
2. `Pipeline_schema_SQL_queries.md` (required — all table schemas before writing any query)
3. `Mobile_schema_SQL_queries.md` (required — mobile_specs schema for commit-adjacent work)
4. This document (implementation tasks, phase by phase)

**When to use Obsidian MCP:**
- Checking an existing function signature before calling it: `obsidian_get_file_contents` on the relevant service file
- Verifying a column name before writing a query: `obsidian_get_file_contents` on `Pipeline_schema_SQL_queries.md`
- Checking if a repository function exists: `obsidian_get_file_contents` on `extraction_repository.py`

**When NOT to use Obsidian MCP:**
- For lookup table values inferable from schema
- When you already have the file content in context

---

## Global Implementation Rules

Apply to every phase without exception:

1. **Layered architecture is strict.** API layer → Service layer → Repository layer. No DB calls in services. No business logic in the API layer. No DB calls in the API layer.
2. **All synchronous DB calls are wrapped in `asyncio.to_thread()`** in the service layer. Never block the FastAPI event loop.
3. **Repository functions call `get_client()` from `core/supabase_client.py`.** Services call repository functions. Never call `get_client()` directly in a service.
4. **Schema prefix always required.** `get_client().schema("pipeline")` for pipeline tables. `get_client().schema("mobile_specs")` for committed data. Never `.schema("public")` for pipeline operations.
5. **All new endpoints require `_require_admin_auth` dependency.** Same pattern as existing `/approval/*` endpoints.
6. **Never guess imports.** Read the actual file before importing from it.
7. **Signed URLs:** Generate at access time via `fetch_file_content(path)`. 60-second TTL. Use once. Never store, log, or return in API responses.
8. **`_RUN_B_SEMAPHORE` is process-local.** Run uvicorn with `--workers 1`. Document this in start scripts.
9. **`GATE_ERROR_PREFIX`** is defined in `app/core/constants.py`. Import from there; do not hardcode the string.
10. **Schema versioning:** `extraction_schema_version` stored on run records. Default `'v2'`.
11. **Rate limiting:** `slowapi`. `/run-a` and `/run-b` at 10/minute. `/run-all` at 5/minute. Limiter instantiated in `extraction.py` and registered on `app.state` in `main.py`.
12. **Array notation for multi-row entities:** `displays[]`, `variants[]`, `camera_lenses[]`.
13. **`is_superseded=FALSE` filter:** Every query that reads `phone_experiences` MUST include this filter.

---

## Project Folder Structure

```
app/
  main.py                              # Register router, attach rate limiter, build_lookup_cache()
  core/
    config.py                          # EXISTING — run_coverage_check import
    constants.py                       # MODIFY — GATE_ERROR_PREFIX, PipelineStage class
    supabase_client.py                 # EXISTING — unchanged
  services/
    storage_service.py                 # EXISTING — fetch_file_content()
    gemini_client.py                   # MODIFY — add call_gemini_json()
    ecd_generator.py                   # EXISTING — build_ecd(phone_type, has_transcript)
    extraction_run_a.py                # NEW — spec extraction service
    extraction_run_b.py                # NEW — two-stage experience extraction service
    spec_json_builder.py               # NEW — two-layer evidence builder
    validation_service.py              # NEW — three validation layers
    normalizer.py                      # EXISTING — run_normalisation(), LOOKUP_CACHE
    gap_analyzer.py                    # EXISTING — detect_missing_fields()
    enrichment_orchestrator.py         # EXISTING — run_enrichment()
    conflict_resolver.py               # EXISTING — detect_and_resolve_conflicts()
    inference_engine.py                # EXISTING — unchanged (downstream)
    commit_orchestrator.py             # EXISTING — unchanged (downstream)
  repositories/
    extraction_repository.py           # MODIFY — add new functions per phase
    mobile_specs_repository.py         # EXISTING — unchanged
    pipeline_run_repository.py         # NEW — global run tracking
  utils/
    path_builder.py                    # EXISTING — do not modify
  api/
    extraction.py                      # NEW — all extraction endpoints
    approval.py                        # EXISTING — staging fixes (separate document)
    admin_lookup.py                    # EXISTING — unchanged
    inference.py                       # EXISTING — unchanged
    scraper.py                         # EXISTING — unchanged
    youtube.py                         # EXISTING — unchanged
  config/
    spec_template.yaml                 # EXISTING — unchanged
    ecd_disambiguation.yaml            # EXISTING — unchanged
    field_mapping.py                   # EXISTING — unchanged
    extraction_schema_run_a.py         # NEW — RunAExtractionSchema (Pydantic)
    extraction_examples_run_a_v2.py    # NEW — RUN_A_EXAMPLES dict + run_coverage_check()
    extraction_examples_run_b_v1.py    # EXISTING — RUN_B_EXAMPLES (v1 format)
    extraction_examples_run_b_v2_stage1.py  # NEW — RUN_B_STAGE1_EXAMPLES (Stage 1 examples)
```

---

## DB Migrations (Apply Before Any Code)

Run all migrations in the Supabase SQL editor before writing any implementation code. Apply in the numbered order below. After applying each migration, append it to `Database_migration.md` under its numbered heading.

### Migration 1 — `raw_transcript_ids JSONB` on `spec_extraction_runs`

Replaces the single FK `raw_transcript_id INT` with a JSONB array to support Run A using up to 3 transcripts.

```sql
ALTER TABLE pipeline.spec_extraction_runs
ADD COLUMN IF NOT EXISTS raw_transcript_ids JSONB DEFAULT '[]'::jsonb;

COMMENT ON COLUMN pipeline.spec_extraction_runs.raw_transcript_ids IS
'Array of up to 3 youtube_raw_transcript_data.raw_transcript_id values used in this run.
Top 3 selected by channel_reliability_score DESC, file_size_bytes DESC.
Replaces the single raw_transcript_id FK.';
```

### Migration 2 — `validated_by` constraint adds `auto_pre_run`

```sql
ALTER TABLE pipeline.pre_extraction_validation
DROP CONSTRAINT IF EXISTS chk_val_validated_by;

ALTER TABLE pipeline.pre_extraction_validation
ADD CONSTRAINT chk_val_validated_by
CHECK (validated_by IN ('admin_manual', 'auto_pre_run', 'system'));
```

### Migration 3 — `is_superseded` on `phone_experiences`

```sql
ALTER TABLE pipeline.phone_experiences
ADD COLUMN IF NOT EXISTS is_superseded BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN pipeline.phone_experiences.is_superseded IS
'TRUE = this row has been replaced by a newer Run B. Never delete; keep for audit.
All queries on this table MUST filter is_superseded=FALSE.';
```

### Migration 4 — Partial unique index on `phone_experiences`

```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_phone_experiences_active
ON pipeline.phone_experiences(url_registry_id, experience_text)
WHERE is_superseded = FALSE;
```

### Migration 5 — `phone_experience_candidates` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.phone_experience_candidates (
    candidate_id            SERIAL PRIMARY KEY,
    url_registry_id         INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id) ON DELETE CASCADE,
    raw_transcript_id       INT NOT NULL REFERENCES pipeline.youtube_raw_transcript_data(raw_transcript_id),
    exp_run_id              INT REFERENCES pipeline.experience_extraction_runs(exp_run_id),
    experience_text         TEXT NOT NULL,
    sentiment               VARCHAR(20) NOT NULL DEFAULT 'Neutral',
    evidence_quote          TEXT,
    category                VARCHAR(50) NOT NULL,
    confidence              NUMERIC(4,2) NOT NULL DEFAULT 0.0,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_experience_candidates_phone
ON pipeline.phone_experience_candidates(url_registry_id);

CREATE INDEX idx_experience_candidates_transcript
ON pipeline.phone_experience_candidates(url_registry_id, raw_transcript_id);

COMMENT ON TABLE pipeline.phone_experience_candidates IS
'Stage 1 output. Stores per-transcript candidate observations before cross-transcript
aggregation in Stage 2. Rows are kept permanently for audit and incremental re-run support.';
```

### Migration 6 — `experience_aggregation_runs` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.experience_aggregation_runs (
    aggregation_run_id          SERIAL PRIMARY KEY,
    url_registry_id             INT NOT NULL REFERENCES pipeline.url_registry(url_registry_id),
    model_used                  VARCHAR(100) NOT NULL,
    schema_version              VARCHAR(10) NOT NULL DEFAULT 'v2',
    total_candidates_input      INT NOT NULL DEFAULT 0,
    transcripts_input           INT NOT NULL DEFAULT 0,
    new_transcripts_count       INT NOT NULL DEFAULT 0,
    reused_transcripts_count    INT NOT NULL DEFAULT 0,
    total_experiences_output    INT,
    status                      VARCHAR(20) NOT NULL DEFAULT 'running'
                                CHECK (status IN ('running', 'completed', 'failed')),
    error_message               TEXT,
    started_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at                 TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### Migration 7 — `phone_experiences` modifications for two-stage system

```sql
ALTER TABLE pipeline.phone_experiences
ADD COLUMN IF NOT EXISTS aggregation_run_id INT REFERENCES pipeline.experience_aggregation_runs(aggregation_run_id),
ADD COLUMN IF NOT EXISTS source_transcript_count INT NOT NULL DEFAULT 1;

ALTER TABLE pipeline.phone_experiences
ALTER COLUMN exp_run_id DROP NOT NULL;

COMMENT ON COLUMN pipeline.phone_experiences.aggregation_run_id IS
'Stage 2 run that produced this experience. NULL for rows produced by old single-stage system.';

COMMENT ON COLUMN pipeline.phone_experiences.source_transcript_count IS
'Number of Stage 1 candidates merged into this experience by Stage 2.';

COMMENT ON COLUMN pipeline.phone_experiences.exp_run_id IS
'NULL for Stage 2 output rows. Populated for legacy single-stage rows.';
```

### Migration 8 — `pipeline.pipeline_runs` table

```sql
CREATE TABLE IF NOT EXISTS pipeline.pipeline_runs (
    run_id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    url_registry_id     INT         NOT NULL REFERENCES pipeline.url_registry(url_registry_id) ON DELETE CASCADE,
    run_type            TEXT        NOT NULL
                        CHECK (run_type IN ('run_a','run_b','run_all','youtube_fetch','normalise','enrich','resolve_conflicts')),
    status              TEXT        NOT NULL DEFAULT 'running'
                        CHECK (status IN ('running','completed','partial','failed')),
    current_stage       TEXT,
    current_step        TEXT,
    total_items         INT,
    processed_items     INT         NOT NULL DEFAULT 0,
    failed_items        INT         NOT NULL DEFAULT 0,
    error_summary       JSONB       NOT NULL DEFAULT '[]'::jsonb,
    spec_extraction_run_id      INT REFERENCES pipeline.spec_extraction_runs(run_id),
    normalization_run_id        INT REFERENCES pipeline.normalization_runs(normalization_run_id),
    enrichment_run_id           INT REFERENCES pipeline.enrichment_runs(enrichment_run_id),
    started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at        TIMESTAMPTZ,
    CONSTRAINT pipeline_runs_items_check CHECK (processed_items >= 0 AND failed_items >= 0)
);

CREATE INDEX idx_pipeline_runs_url_registry ON pipeline.pipeline_runs(url_registry_id, started_at DESC);
```

### Migration 9 — `channel_reliability_score` on `youtube_channels`

```sql
ALTER TABLE pipeline.youtube_channels
ADD COLUMN IF NOT EXISTS channel_reliability_score NUMERIC(3,2) DEFAULT NULL;

-- Seed initial values (update to reflect your 15 channels)
-- Example: UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.90 WHERE channel_name = 'Trakin Tech English';
```

### Migration 10 — `committed_as_null` to `lookup_value_staging` status constraint

```sql
ALTER TABLE pipeline.lookup_value_staging
DROP CONSTRAINT IF EXISTS chk_staging_status;

ALTER TABLE pipeline.lookup_value_staging
ADD CONSTRAINT chk_staging_status
CHECK (status IN ('pending', 'resolved', 'rejected', 'committed_as_null'));
```

### Migration 11 — `youtube_video_url_registry.video_type`

```sql
ALTER TABLE pipeline.youtube_video_url_registry
ADD COLUMN IF NOT EXISTS video_type VARCHAR(20) DEFAULT 'review'
CHECK (video_type IN ('review', 'unboxing', 'camera_test', 'comparison', 'other'));
```

**Verification after all migrations:**
```sql
-- Check all new columns exist
SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'spec_extraction_runs'
  AND column_name = 'raw_transcript_ids';
-- → 1 row

SELECT table_name FROM information_schema.tables
WHERE table_schema = 'pipeline'
  AND table_name IN ('phone_experience_candidates', 'experience_aggregation_runs', 'pipeline_runs');
-- → 3 rows

SELECT column_name FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'phone_experiences'
  AND column_name IN ('is_superseded', 'aggregation_run_id', 'source_transcript_count');
-- → 3 rows
```

---

## PHASE 1 — Foundation: Gemini JSON Client + Constants + YouTube Transcript Cap

**Purpose:** Establish the extraction engine and the YouTube transcript quality controls before any extraction code is written. Everything downstream depends on `call_gemini_json()` and the transcript cap.

**Files modified:**
- `app/services/gemini_client.py` (extend)
- `app/core/constants.py` (extend)
- `app/services/youtube_llm_filter.py` (extend)
- `app/services/youtube_search_orchestrator.py` (extend)

---

### Task 1.1 — Add `call_gemini_json()` to `gemini_client.py`

Read `gemini_client.py` in full before touching it. The existing file already has: `_client` singleton, `EXTRACTION_MODEL = "gemini-2.5-flash-lite"`, all exception classes (`GeminiRateLimitError`, `GeminiTransientError`, `GeminiNonRetryableError`), `_retry_with_backoff()`, `_classify_gemini_exception()`, `_extract_json_object()`, and `call_gemini_grounded()`. Do NOT modify any of that.

Add only `call_gemini_json()` below `call_gemini_grounded`.

**Function signature:**
```python
async def call_gemini_json(
    system_prompt: str,
    user_content: str,
    output_schema: type | None,      # Pydantic model class or None
    temperature: float = 0.1,
    max_retries: int = 3,
) -> dict[str, Any]:
```

**Implementation requirements:**
- Use `_client.aio.models.generate_content()` with:
  - `model=EXTRACTION_MODEL`
  - `system_instruction=system_prompt` inside `GenerateContentConfig`
  - `response_mime_type="application/json"`
  - `response_schema=output_schema` (pass through if not None; omit if None)
  - `temperature=temperature`
- Parse response via `json.loads(response.text)`
- Fallback on parse failure: `_extract_json_object(raw_text)` → retry `json.loads()`
- Raise `GeminiNonRetryableError` if both parse attempts fail
- Wrap in `_retry_with_backoff(_call, max_retries=max_retries)`
- All non-Gemini exceptions routed through `_classify_gemini_exception()`

**Verification:**
```python
import asyncio
from app.services.gemini_client import call_gemini_json

async def test():
    result = await call_gemini_json(
        system_prompt="Extract a JSON object with key 'answer'.",
        user_content="What is 2+2?",
        output_schema=None,
    )
    assert isinstance(result, dict)
    print(result)

asyncio.run(test())
```

---

### Task 1.2 — Add `PipelineStage` constants to `constants.py`

Add to `app/core/constants.py` (read file first, do not overwrite existing constants):

```python
class PipelineStage:
    """Stage name constants for pipeline_runs.current_stage updates."""
    ASSEMBLING_SOURCES    = "assembling_sources"
    GEMINI_EXTRACTION     = "gemini_extraction"
    BUILDING_SPEC_JSON    = "building_spec_json"
    SAVING_OUTPUT         = "saving_output"
    EXPERIENCE_EXTRACTION = "experience_extraction"
    TRANSCRIPT_FETCH      = "transcript_fetch"
    LLM_CLASSIFICATION    = "llm_classification"
    TRANSCRIPT_PIPELINE   = "transcript_pipeline"
    NORMALISING           = "normalising"
    ENRICHING             = "enriching"
    RESOLVING_CONFLICTS   = "resolving_conflicts"
```

Verify `GATE_ERROR_PREFIX` already exists. If not, add:
```python
GATE_ERROR_PREFIX = "EXTRACTION_GATE_FAILED"
```

---

### Task 1.3 — Add `signal_strength` to `youtube_llm_filter.py`

Read `youtube_llm_filter.py` in full before modifying.

**Step A:** Add `signal_strength` to `_SYSTEM_PROMPT` JSON schema at the end of the prompt:
```
{
  "is_relevant": true or false,
  "primary_subject": "...",
  "confidence": "high" or "medium" or "low",
  "signal_strength": "high" or "medium" or "low",
  "reason": "..."
}

SIGNAL STRENGTH RULES:
  high   — dedicated in-depth review, hands-on, unboxing, camera test, or long-term review of ONLY this phone.
  medium — partial coverage: brief hands-on, first impressions, quick look, or comparison where this phone is one of exactly two.
  low    — passing mention, list video (top 5 phones), or group comparison with 3+ phones.

Assign signal_strength even if is_relevant=false.
```

**Step B:** In `_classify_one()` return dict, add:
```python
"signal_strength": str(result.get("signal_strength", "medium"))
```
Also add to the fail-open return dict.

**Step C:** In `llm_filter_videos()`, when `is_relevant` is True, attach before appending to `final`:
```python
video["_llm_signal_strength"] = llm_result["signal_strength"]
video["_llm_confidence"]      = llm_result["confidence"]
final.append(video)
```

---

### Task 1.4 — Add pre-filter cap and transcript cap to `youtube_search_orchestrator.py`

Read `youtube_search_orchestrator.py` in full before modifying.

**Step A — Pre-filter cap (before Stage 2 LLM):**
Before the call to `llm_filter_videos()`, add:
```python
_PRE_FILTER_CAP = 20
all_videos = all_videos[:_PRE_FILTER_CAP]
```

**Step B — Signal rank constants and helper (after `prioritize_by_connectivity`):**
```python
_SIGNAL_RANK:     dict[str, int] = {"high": 0, "medium": 1, "low": 2}
_CONFIDENCE_RANK: dict[str, int] = {"high": 0, "medium": 1, "low": 2}
_TRANSCRIPT_CAP_DEFAULT: int = 10

def _apply_transcript_cap(videos: list[dict], cap: int) -> list[dict]:
    """
    Sorts passing videos by LLM signal quality and keeps the top `cap` videos.
    Sort key: (signal_strength rank, confidence rank) — ascending = best first.
    Videos without _llm_* keys default to medium/medium.
    Returns unchanged if len(videos) <= cap.
    """
    if len(videos) <= cap:
        return videos
    def sort_key(v):
        sig = v.get("_llm_signal_strength", "medium")
        conf = v.get("_llm_confidence", "medium")
        return (_SIGNAL_RANK.get(sig, 1), _CONFIDENCE_RANK.get(conf, 1))
    return sorted(videos, key=sort_key)[:cap]
```

**Step C — Apply cap AFTER Stage 2 LLM filter, BEFORE upsert:**
```python
relevant_videos = _apply_transcript_cap(relevant_videos, _TRANSCRIPT_CAP_DEFAULT)
logger.info(
    "transcript_cap: %d videos remain after cap (cap=%d)",
    len(relevant_videos), _TRANSCRIPT_CAP_DEFAULT,
)
```

**Verification:**
Run the YouTube orchestrator for a popular phone (e.g., Samsung Galaxy S25 Ultra). Confirm:
- `all_videos` is capped to 20 before Stage 2 LLM filter
- Final `relevant_videos` has at most 10 entries before upsert

---

## PHASE 2 — DB Schema Migrations

**Purpose:** Apply all schema migrations before writing any extraction code.

**Task 2.1:** Apply Migrations 1–11 from the DB Migrations section above to the Supabase SQL editor in order.

**Task 2.2:** Run all verification queries from Migration 11's verification block.

**Task 2.3:** Append each migration block to `Database_migration.md` under its numbered heading. Never overwrite existing migrations.

**Verification:**
```sql
-- All 3 new tables exist
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'pipeline'
  AND table_name IN ('phone_experience_candidates', 'experience_aggregation_runs', 'pipeline_runs');
-- Expected: 3 rows

-- phone_experiences has all new columns
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'pipeline' AND table_name = 'phone_experiences'
  AND column_name IN ('is_superseded', 'aggregation_run_id', 'source_transcript_count', 'exp_run_id');
-- Expected: 4 rows
```

---

## PHASE 3 — Extraction Schemas, Examples, and ECD Verification

**Purpose:** Define the Pydantic schemas, few-shot example structure, and verify the ECD system before building Run A.

**Files created/modified:**
- `app/config/extraction_schema_run_a.py` (new — Pydantic schema for Run A output)
- `app/config/extraction_examples_run_a_v2.py` (new — examples + run_coverage_check)
- `app/config/extraction_examples_run_b_v2_stage1.py` (new — Stage 1 examples)
- `app/services/ecd_generator.py` (verify Rule 13 contract)

---

### Task 3.1 — Verify ECD Rule 13 in `ecd_generator.py`

Read `ecd_generator.py` in full. Find `_build_critical_rules_block()`. Verify Rule 13 matches this exact contract:

```python
"13. PER-FIELD EVIDENCE (REQUIRED)\n"
"    For EVERY non-null scalar field, wrap it in this exact structure:\n"
"    For scraped sources (raw_id tag):\n"
"    {\n"
'      "value": <extracted value>,\n'
'      "_source": {"raw_id": <int from <source raw_id="X"> tag>, "evidence_text": "verbatim substring"}\n'
"    }\n"
"    For transcript sources (raw_transcript_id tag):\n"
"    {\n"
'      "value": <extracted value>,\n'
'      "_source": {"raw_transcript_id": <int from <source raw_transcript_id="X"> tag>, "evidence_text": "verbatim substring"}\n'
"    }\n"
"    Rules:\n"
"    • evidence_text MUST be an exact verbatim substring of the source text. Never paraphrase.\n"
"    • Use the integer ID from the XML tag, not the site name.\n"
"    • Only ONE of raw_id or raw_transcript_id is populated per _source — never both.\n"
"    • Fields with null values: output null directly (no _source wrapper needed).\n"
"    • Junction arrays (e.g. display_features, bands_5g): plain list — NO _source wrapper.\n"
"    • Structural fields (display_type, display_position, lens_type, is_base_variant): plain value — NO _source wrapper.\n"
```

If it does not match, replace it exactly. This contract must be identical to what `spec_json_builder._build_evidence_entry()` expects.

---

### Task 3.2 — Create `extraction_schema_run_a.py`

File: `app/config/extraction_schema_run_a.py`

Define `RunAExtractionSchema` and `RunAExtractionSchemaSimple` as Pydantic v2 models matching `spec_template.yaml`. Key structural requirements:

- Top-level sections: `brand`, `phone_identity`, `chipset`, `body`, `variants` (list), `displays` (list), `charging`, `audio`, `sensors`, `connectivity`, `network`, `camera_overview`, `camera_lenses` (list), `os_and_security`, `certifications`, `ai_capabilities`, `video_capabilities`, `in_the_box` (list), `extra_features` (list[str])
- Scalar fields are `Any` type (value + `_source` wrapper handled by `spec_json_builder`, not by Pydantic here)
- All fields are Optional with `None` defaults
- `RunAExtractionSchemaSimple` is a flattened version for phones with very few sources (no few-shot block)

Do NOT define field types as `{"value": X, "_source": {...}}` structures in the schema. The schema represents the top-level section structure only. The `_source` tag handling is in `spec_json_builder`.

---

### Task 3.3 — Create `extraction_examples_run_a_v2.py`

File: `app/config/extraction_examples_run_a_v2.py`

Define `RUN_A_EXAMPLES: dict[str, list[dict]]` with keys `"standard"`, `"foldable"`, `"flippable"`. Each value is a list of example dicts with keys:
- `"input_excerpt"` — a short (200–500 char) excerpt from a real source
- `"expected_output"` — the partial JSON output the model should produce for that excerpt
- `"description"` (optional) — short label for logging

**Critical:** In the `"standard"` example, `"display_features"` must be an empty list `[]` if no display feature labels appear in the source excerpt — never `[""]`.

Add `run_coverage_check()` at the end of the file:

```python
def run_coverage_check() -> None:
    """
    Startup guard: verifies that all top-level sections in RunAExtractionSchema
    are represented across the example outputs.
    Logs CRITICAL on mismatch (does not block startup).
    """
    import logging
    from app.config.extraction_schema_run_a import RunAExtractionSchema
    logger = logging.getLogger(__name__)
    schema_fields = set(RunAExtractionSchema.model_fields.keys())
    covered: set[str] = set()
    for examples in RUN_A_EXAMPLES.values():
        for ex in examples:
            covered.update(ex.get("expected_output", {}).keys())
    missing = schema_fields - covered
    if missing:
        logger.critical(
            "run_coverage_check: Schema fields not covered by examples: %s. "
            "Update extraction_examples_run_a_v2.py.",
            sorted(missing),
        )
```

---

### Task 3.4 — Create `extraction_examples_run_b_v2_stage1.py`

File: `app/config/extraction_examples_run_b_v2_stage1.py`

Define `RUN_B_STAGE1_EXAMPLES: list[dict]`. Each example dict must have:
- `"input_excerpt"` — a 300–600 char excerpt from a real review transcript
- `"expected_output"` — list of experience dicts (as would be returned in `{"experiences": [...]}`)
- `"description"` — label (e.g., `"positive camera observation"`, `"spec fact rejected"`)

The examples must demonstrate at least: one accepted experience with evidence_quote, one rejected spec fact, one rejected comparison, one accepted experience from a transcript that discusses subjective feeling.

---

## PHASE 4 — Pre-Extraction Validation Service

**Purpose:** The gate that blocks extraction when data quality preconditions are not met.

**Files created:**
- `app/services/validation_service.py` (pre-extraction validation section only)
- New repository functions in `app/repositories/extraction_repository.py`

---

### Task 4.1 — Add repository functions to `extraction_repository.py`

Read `extraction_repository.py` in full. Add the following functions at the end of the pre-validation section (do not overwrite existing functions):

```python
def fetch_url_registry_for_phone(canonical_url_id: int) -> list[dict]:
    """
    Returns all url_registry rows for the phone identified by canonical_url_id.
    Finds the brand and model_name from the canonical row, then fetches
    all rows with matching (brand, model_name) across all site_names.
    Returns: list of {url_id, site_name, status, brand, model_name}
    """

def fetch_youtube_search_log(canonical_url_id: int) -> list[dict]:
    """
    Returns all youtube_search_log rows for this canonical_url_id.
    Returns: list of {search_log_id, url_registry_id, search_status, searched_at}
    """

def fetch_transcript_availability(canonical_url_id: int) -> list[dict]:
    """
    Returns youtube_raw_transcript_data rows for transcripts linked to this phone
    with status='fetched_raw'.
    Join path: youtube_raw_transcript_data → youtube_video_url_registry → url_registry
    Returns: list of {raw_transcript_id, video_registry_id}
    """

def insert_pre_extraction_validation(payload: dict) -> dict:
    """
    Inserts a pre_extraction_validation row and returns the inserted record.
    """

def fetch_latest_validation(url_registry_id: int) -> dict | None:
    """
    Returns the most recent pre_extraction_validation row for this url_registry_id
    ordered by validated_at DESC.
    Returns None if no row exists.
    """
```

---

### Task 4.2 — Implement `validation_service.py` (pre-extraction section)

File: `app/services/validation_service.py`

Implement `run_pre_extraction_validation(canonical_url_id, validated_by)` and `get_validation_status(canonical_url_id)`. See System Design Section 6.3 for the full specification.

**Blocking reasons (any one returns `can_proceed=False`):**
1. `urls_not_attempted > 0`
2. `urls_scraped_success == 0`
3. `youtube_search_done == False`

`_SUCCESS_STATUSES = {"scraped_raw", "stored_mainDB"}`
`_NOT_ATTEMPTED_STATUSES = {"not_scraped"}`
`_YOUTUBE_DONE_STATUSES = {"success_zero", "success_with_results"}`

**Verification:**
Call `run_pre_extraction_validation(canonical_url_id=1, validated_by='admin_manual')` for a phone with all preconditions met. Confirm the returned dict has `can_proceed=True`, empty `blocking_reasons`, and is persisted to DB.

---

## PHASE 5 — Run A: Spec Extraction Service

**Purpose:** The core spec extraction service. Single Gemini call per phone.

**Files created/modified:**
- `app/services/spec_json_builder.py` (new)
- `app/services/extraction_run_a.py` (new)
- `app/repositories/extraction_repository.py` (extend)

---

### Task 5.1 — Add Run A repository functions

Read `extraction_repository.py`. Add to the Run A section:

```python
def fetch_canonical_id_by_brand_model(brand: str, model_name: str) -> int:
    """
    Resolves the canonical url_registry_id (GSMArena anchor row) for a phone.
    Queries: SELECT url_id FROM pipeline.url_registry
             WHERE brand = brand AND model_name = model_name AND site_name = 'gsmarena'
    Raises ValueError if not found.
    """

def fetch_sources_for_run_phone(canonical_url_id: int) -> dict:
    """
    Resolves all available source IDs for this phone:
      raw_source_ids:     All raw_scraped_data.raw_id where url_registry_id=canonical_url_id
                          and status IN ('scraped_raw', 'stored_mainDB')
      raw_transcript_ids: ALL youtube_raw_transcript_data.raw_transcript_id linked to this phone
                          (after upstream cap, status='fetched_raw')
      top3_transcript_ids: Top 3 raw_transcript_ids ranked by
                           channel_reliability_score DESC, file_size_bytes DESC
    Returns: {"raw_source_ids": [...], "raw_transcript_ids": [...], "top3_transcript_ids": [...]}
    """

def validate_source_ids_belong_to_phone(
    canonical_url_id: int,
    raw_source_ids: list[int],
    raw_transcript_ids: list[int],
) -> dict:
    """
    Validates that all provided IDs belong to canonical_url_id.
    Returns: {"valid": bool, "foreign_source_ids": [...], "foreign_transcript_ids": [...]}
    On any DB error: treats ALL supplied IDs as unverified (safe default).
    """

def fetch_raw_source_rows(raw_source_ids: list[int]) -> list[dict]:
    """
    Returns raw_scraped_data rows for the given IDs:
    [{"raw_id": int, "site_name": str, "markdown_path": str}, ...]
    """

def fetch_transcript_row(raw_transcript_id: int) -> dict:
    """
    Returns youtube_raw_transcript_data row:
    {"raw_transcript_id": int, "translation_status": str | None,
     "processed_transcript_path": str | None, "translated_transcript_path": str | None}
    """

def insert_extraction_run(payload: dict) -> int:
    """
    Inserts a spec_extraction_runs row. Returns the integer run_id PK.
    payload keys: url_registry_id, raw_source_ids (list), raw_transcript_ids (list, JSONB),
                  model_used, extraction_schema_version, status
    raw_source_ids and raw_transcript_ids are stored as JSONB arrays.
    """

def insert_extraction_output(payload: dict) -> int:
    """
    Inserts a spec_extraction_output row. Returns the integer output_id PK.
    payload keys: extraction_run_id, url_registry_id, partial_json, evidence_json,
                  null_field_count, filled_field_count
    """

def update_extraction_run(run_id: int, payload: dict) -> None:
    """Partial update on spec_extraction_runs row."""
```

---

### Task 5.2 — Implement `spec_json_builder.py`

File: `app/services/spec_json_builder.py`

Implement `build_spec_json(raw_output, raw_source_ids, raw_transcript_ids, assembled_source_string, url_registry_id)`. See System Design Section 6.7 for the full specification.

**Required internal functions:**
- `_extract_value_and_source(field_value) → (value, source_dict | None)`
- `_build_evidence_entry(source_dict, assembled_source_string) → dict | None`
- `_normalize_text(text) → str` (collapse whitespace)
- `_walk_section(section_dict, section_key, ...)` — single-entity section walker
- `_walk_array_section(array_list, schema_key, ...)` — indexed array walker
- `_strip_run_c_fields_from_partial(partial_json) → dict`
- `_check_array_completeness(partial_json, url_registry_id)` — log-only
- `_check_ungrounded_rate(partial_json, evidence_json, url_registry_id)` — log-only
- `_STRUCTURAL_FIELDS: frozenset` — fields with no `_source` wrapper
- `_ARRAY_MINIMUMS: dict` — thresholds for completeness warnings

**Critical implementation notes:**
- If `raw_output` is empty, return `({}, {})` with a WARNING log
- `_walk_section` and `_walk_array_section` never raise; all errors are logged as warnings
- Dedup `extra_features[]` on exact string match
- Dedup `in_the_box[]` on `item_name`
- Strip Run C fields: `ppi` from each `displays[]` item, `sensor_size_decimal` from each `camera_lenses[]` item

**Verification:**
```python
raw_output = {
    "brand": {"brand_name": {"value": "Samsung", "_source": {"raw_id": 1, "evidence_text": "Samsung Galaxy"}}},
    "chipset": {"chipset_name": {"value": "Snapdragon 8 Elite", "_source": {"raw_id": 1, "evidence_text": "Snapdragon 8 Elite processor"}}},
    "displays": [{"display_position": "Primary", "display_type": "Main", "size_inch": {"value": 6.9, "_source": {"raw_id": 2, "evidence_text": "6.9-inch display"}}}],
}
assembled = "Samsung Galaxy\n---\nSnapdragon 8 Elite processor\n---\n6.9-inch display"
partial, evidence = build_spec_json(raw_output, [1,2], [], assembled, url_registry_id=1)

assert partial["brand"]["brand_name"] == "Samsung"
assert evidence["brand.brand_name"]["evidence_text"] == "Samsung Galaxy"
assert evidence["brand.brand_name"]["source_type"] == "scraped"
assert evidence["displays[0].size_inch"]["char_start"] is not None
assert "display_position" not in evidence  # structural field — no evidence entry
```

---

### Task 5.3 — Implement `extraction_run_a.py`

File: `app/services/extraction_run_a.py`

Implement `run_spec_extraction(...)` with the 11-step flow from System Design Section 6.5. Also implement:
- `assemble_run_a_input(raw_source_ids, raw_transcript_ids, brand)` (Section 6.4)
- `_detect_phone_type(brand, model_name)`
- `_build_system_prompt(brand, model_name, phone_type, has_transcript, few_shot_block)`
- `_build_few_shot_block(examples)` — accepts both `"input_excerpt"/"expected_output"` and `"input"/"output"` key variants
- `_count_fields(obj)` — recursive null/filled counter
- `_track(pipeline_run_id, **kwargs)` — fire-and-forget tracking helper
- `_EXAMPLES_MODULE_MAP: dict[str, str]` — `{"v2": "app.config.extraction_examples_run_a_v2"}`
- `_load_run_a_examples(schema_version)` — `@functools.lru_cache(maxsize=None)`

**Key implementation rules:**
- `output_schema=None` for Run A (JSON mode enforced via ECD prompt, not Pydantic schema)
- `temperature=0.1`
- `asyncio.wait_for(..., timeout=60.0)`
- Gate check BEFORE `insert_extraction_run()` — no run record created if gate fails
- On exception after run record exists: `update_extraction_run(status='failed')` then re-raise
- `_track()` spawned as `asyncio.create_task()` — never awaited directly, never blocking

**Verification:**
Trigger a Run A for a phone with available scraped sources. Verify:
1. `spec_extraction_runs` row created with `status='running'`, then updated to `status='completed'`
2. `spec_extraction_output` row created with non-empty `partial_json` and `evidence_json`
3. `pipeline_runs` row updated at each stage
4. `failed_source_ids` is an empty list on successful run
5. Return dict has `success=True`, valid `output_id`, valid `run_id`

---

## PHASE 6 — Run B: Two-Stage Experience Extraction

**Purpose:** The two-stage experience extraction service.

**Files created/modified:**
- `app/services/extraction_run_b.py` (new)
- `app/repositories/extraction_repository.py` (extend)

---

### Task 6.1 — Add Run B repository functions

Read `extraction_repository.py`. Add to the Run B section:

```python
def insert_experience_run(payload: dict) -> int:
    """
    Inserts an experience_extraction_runs row. Returns integer PK exp_run_id.
    payload: url_registry_id, raw_transcript_id, model_used,
             extraction_schema_version, status
    """

def update_experience_run(exp_run_id: int, payload: dict) -> None:
    """Partial update on experience_extraction_runs."""

def supersede_experiences(url_registry_id: int) -> int:
    """
    Marks all active phone_experiences rows (is_superseded=FALSE) for this phone
    as is_superseded=TRUE.
    Returns count of rows updated.
    """

def bulk_insert_experience_candidates(rows: list[dict]) -> int:
    """
    Inserts Stage 1 candidate rows into phone_experience_candidates.
    Uses upsert with ignore_duplicates=True (idempotent re-run support).
    Returns count of rows stored.
    rows: [{url_registry_id, raw_transcript_id, exp_run_id, experience_text,
            sentiment, evidence_quote, category, confidence}]
    """

def fetch_existing_candidates_for_transcript(
    url_registry_id: int,
    raw_transcript_id: int,
) -> list[dict]:
    """
    Returns existing phone_experience_candidates for this (url_registry_id, raw_transcript_id).
    Used to determine if Stage 1 can be skipped (incremental re-run).
    """

def fetch_all_candidates_for_phone(url_registry_id: int) -> list[dict]:
    """
    Returns ALL phone_experience_candidates for this phone.
    Used as input to Stage 2 aggregation.
    Returns: [{raw_transcript_id, experience_text, sentiment, evidence_quote,
               category, confidence, candidate_id}]
    """

def fetch_experience_category_map() -> dict[str, int]:
    """
    Returns {category_name: category_id} from lookup_experience_categories.
    All 16 valid categories must be present. Raises RuntimeError if 'Overall' missing.
    """

def insert_aggregation_run(payload: dict) -> int:
    """
    Inserts an experience_aggregation_runs row. Returns aggregation_run_id.
    """

def update_aggregation_run(aggregation_run_id: int, payload: dict) -> None:
    """Partial update on experience_aggregation_runs."""

def bulk_insert_aggregated_experiences(rows: list[dict]) -> None:
    """
    Inserts Stage 2 output rows into phone_experiences.
    Uses upsert with on_conflict="url_registry_id,experience_text"
    and ignore_duplicates=False (partial unique index backstop).
    """
```

---

### Task 6.2 — Implement `extraction_run_b.py`

File: `app/services/extraction_run_b.py`

Implement the full two-stage system. See System Design Section 6.6 for complete specification.

**Core functions:**
- `run_experience_extraction_batch(...)` — public entry point
- `_run_single_transcript_stage1(...)` — semaphore-gated per-transcript Stage 1
- `_run_stage2_aggregation(...)` — single-call Stage 2
- `_parse_experiences(raw_output, exp_run_id)` — confidence filter + category normalise + dedup
- `_build_few_shot_block(examples)` — Stage 1 examples formatter
- `_load_run_b_examples(schema_version)` — `@functools.lru_cache(maxsize=None)`
- `_track(pipeline_run_id, **kwargs)` — fire-and-forget tracking

**Constants:**
```python
_RUN_B_SEMAPHORE: asyncio.Semaphore = asyncio.Semaphore(5)
_RUN_B_STORAGE_SEMAPHORE: asyncio.Semaphore = asyncio.Semaphore(3)
_MAX_TRANSCRIPT_CHARS: int = 120_000
_MIN_CONFIDENCE: float = 0.50
_RUN_B_TIMEOUT_SECONDS: float = 45.0
_STAGE2_TIMEOUT_SECONDS: float = 120.0
_STAGE2_MAX_INPUT_CANDIDATES: int = 200
_DEFAULT_SCHEMA_VERSION_B = "v2"
```

**Schemas:**
```python
class ExperienceItem(BaseModel):
    experience_text: str
    sentiment: str
    evidence_quote: str | None = None
    category: str
    confidence: float

class RunBExtractionSchema(BaseModel):
    experiences: List[ExperienceItem]

class AggregatedExperienceItem(BaseModel):
    experience_text: str
    sentiment: str
    evidence_quote: str              # Required — never null in Stage 2
    category: str
    source_transcript_count: int
    representative_raw_transcript_id: int

class RunBStage2Schema(BaseModel):
    experiences: list[AggregatedExperienceItem]
```

**System prompts:** `EXPERIENCE_SYSTEM_PROMPT` (Stage 1) and `_STAGE2_SYSTEM_PROMPT` (Stage 2) must be implemented exactly as specified in System Design Section 6.6. Do not paraphrase or abbreviate the rules — they are tested against real data.

**Critical supersede order:**
```
gate_check
→ classify transcripts (Stage 1 needed vs. reuse)
→ Stage 1 parallel (asyncio.gather, return_exceptions=True)
→ fetch_all_candidates_for_phone()
→ Stage 2 LLM call (inside _run_stage2_aggregation)
   → ON SUCCESS: supersede_experiences() THEN bulk_insert_aggregated_experiences()
```
Old `phone_experiences` rows must NOT be touched until Stage 2 LLM call returns successfully.

**Verification:**
Trigger Run B for a phone with 3+ transcripts. Verify:
1. `phone_experience_candidates` populated with Stage 1 output
2. Re-trigger Run B — Stage 1 skipped for transcripts that already have candidates
3. `phone_experiences` has `is_superseded=FALSE` rows only in the active set
4. Old rows from first run have `is_superseded=TRUE`
5. `aggregation_run_id` is set on all new rows

---

## PHASE 7 — Global Pipeline Run Tracking

**Purpose:** Real-time status tracking for the admin UI polling loop.

**Files created:**
- `app/repositories/pipeline_run_repository.py`

---

### Task 7.1 — Implement `pipeline_run_repository.py`

File: `app/repositories/pipeline_run_repository.py`

```python
def create_pipeline_run(
    url_registry_id: int,
    run_type: str,
    total_items: int | None = None,
) -> str:
    """Creates a pipeline_runs row. Returns run_id (UUID string)."""

def update_pipeline_run(
    run_id: str,
    *,
    current_stage: str | None = None,
    current_step: str | None = None,
    processed_items: int | None = None,
    failed_items: int | None = None,
    status: str | None = None,
    completed_at: str | None = None,
    error_summary: list | None = None,
    spec_extraction_run_id: int | None = None,
    normalization_run_id: int | None = None,
    enrichment_run_id: int | None = None,
) -> None:
    """Partial update — only non-None fields written."""

def fetch_pipeline_run(run_id: str) -> dict | None:
    """Returns single pipeline_runs row or None."""

def fetch_recent_pipeline_runs(url_registry_id: int, limit: int = 10) -> list[dict]:
    """Returns N most recent runs for phone, ordered started_at DESC."""
```

All functions are synchronous (called via `asyncio.to_thread()`). No async/await in repository functions.

**Verification:**
```python
import asyncio
from app.repositories.pipeline_run_repository import (
    create_pipeline_run, update_pipeline_run, fetch_pipeline_run
)

async def test():
    run_id = await asyncio.to_thread(create_pipeline_run, 1, "run_a")
    await asyncio.to_thread(update_pipeline_run, run_id, status="completed", current_step="Done.")
    row = await asyncio.to_thread(fetch_pipeline_run, run_id)
    assert row["status"] == "completed"
    assert row["current_step"] == "Done."
    print("OK:", row)

asyncio.run(test())
```

---

## PHASE 8 — Extraction API

**Purpose:** The FastAPI router that wires everything together with proper input validation, rate limiting, and error handling.

**Files created/modified:**
- `app/api/extraction.py` (new)
- `app/main.py` (modify — register router, attach rate limiter)

---

### Task 8.1 — Implement `extraction.py`

File: `app/api/extraction.py`

Implement all endpoints listed in System Design Section 7. Key implementation requirements:

**`ExtractionRequest` model (unified for run-a, run-b, run-all):**
```python
class ExtractionRequest(BaseModel):
    model_config = {"protected_namespaces": ()}
    auto_resolve: bool
    brand: str
    model_name: str
    raw_source_ids: list[int] = []
    raw_transcript_ids: list[int] = []
    schema_version: str = "v2"
```

**`_validate_extraction_request()` rules:**
- `auto_resolve=True` + `raw_source_ids` or `raw_transcript_ids` present → HTTP 400
- `auto_resolve=False` + `raw_source_ids` empty (run-a, run-all) → HTTP 400
- `auto_resolve=False` + `raw_transcript_ids` empty (run-b) → HTTP 400
- Empty `brand` or `model_name` → HTTP 400

**`_normalize_brand_model(brand, model_name)`:** Strip whitespace only. Do not change case.

**Run-all parallel launch:** `asyncio.gather(run_a_coro, run_b_coro, return_exceptions=True)`. Failure of one does NOT block the other. Both results returned independently.

**Rate limiter:** Instantiate `limiter = Limiter(key_func=get_remote_address)` in `extraction.py`. Register on `app.state.limiter` in `main.py`.

**Error handling mapping:**
- `ValueError` starting with `GATE_ERROR_PREFIX` → HTTP 422 with `"error": "EXTRACTION_GATE_FAILED"`
- Other `ValueError` → HTTP 404
- `Exception` → HTTP 500 with `"error": "INTERNAL_ERROR"`

**`GET /extraction/run-status/{run_id}` response must include:**
```json
{
  "run_id": "...",
  "run_type": "run_a",
  "status": "running",
  "current_stage": "gemini_extraction",
  "current_step": "Sending to Gemini for extraction...",
  "processed": 0,
  "total": null,
  "failed": 0,
  "elapsed_seconds": 12,
  "started_at": "...",
  "completed_at": null,
  "updated_at": "...",
  "error_summary": []
}
```

---

### Task 8.2 — Register router in `main.py`

Read `main.py` in full before modifying. Add:

```python
from app.api.extraction import router as extraction_router, limiter as extraction_limiter
from app.services.normalizer import build_lookup_cache

app.include_router(extraction_router, dependencies=[Depends(_require_admin_auth)])
app.state.limiter = extraction_limiter

@app.on_event("startup")
async def startup_event():
    await build_lookup_cache()
    # Import and call run_coverage_check if it exists
    try:
        from app.core.config import run_coverage_check
        run_coverage_check()
    except ImportError:
        pass
```

Also add the `SlowAPIMiddleware` if not already registered:
```python
from slowapi.middleware import SlowAPIMiddleware
app.add_middleware(SlowAPIMiddleware)
```

---

### Task 8.3 — Implement validation endpoints in `validation_service.py`

Add the Layer 1 (Pre-UI) and Layer 3 (Pre-Commit) validation functions. These are downstream of the extraction pipeline but live in the same file and are exposed through the extraction router.

**Pre-UI Validation (`run_pre_ui_validation`):** Runs after conflict resolution, before admin gate. Checks schema structure, required fields, type correctness, evidence integrity (warning), Run B minimum (warning), enrichment confidence floor (warning). See System Design Section 10.

**Pre-Commit Validation (`run_pre_commit_validation`):** Runs after admin approval, before DB transaction. Checks Pydantic structural re-validation, FK pre-resolution against LOOKUP_CACHE, five-condition gate (live DB read), Run B final check. See System Design Section 10.

**Five commit gate conditions** (all must pass):
1. `has_unresolved_conflicts == False`
2. `pending_staging_values == 0`
3. `spec_human_approved == True`
4. `experience_human_approved == True`
5. `experience_entries_reviewed == True`

---

## PHASE 9 — Integration Testing

**Purpose:** End-to-end verification of the complete extraction pipeline before declaring the pipeline production-ready.

---

### Task 9.1 — Full pipeline run (auto mode)

1. Select a phone with: ≥1 scraped source, ≥1 transcript, YouTube search done.
2. `POST /extraction/validate` — confirm `can_proceed=True`
3. `POST /extraction/run-all` with `auto_resolve=true`
4. Poll `GET /extraction/run-status/{run_id}` until `status='completed'`
5. Verify in DB:
   - `spec_extraction_runs` has `status='completed'`
   - `spec_extraction_output` has non-empty `partial_json` and `evidence_json`
   - `phone_experience_candidates` has entries
   - `experience_aggregation_runs` has `status='completed'`
   - `phone_experiences` has 15–25 rows with `is_superseded=FALSE`
   - `pipeline_runs` has two rows (one `run_a`, one `run_b`), both `status='completed'`

### Task 9.2 — Incremental Run B re-run

1. Add one new transcript for the phone (simulate by inserting a `youtube_raw_transcript_data` row with status='fetched_raw').
2. `POST /extraction/run-b` with `auto_resolve=true`
3. Verify:
   - Only the new transcript ran Stage 1 (old transcripts' candidates were reused)
   - `phone_experiences` has fresh rows (`aggregation_run_id` matches new run)
   - Old rows have `is_superseded=TRUE`

### Task 9.3 — Manual mode with cross-phone contamination attempt

1. `POST /extraction/run-a` with `auto_resolve=false`, providing a `raw_source_id` that belongs to a different phone.
2. Verify HTTP 400 with `"error": "FOREIGN_IDS_DETECTED"`.

### Task 9.4 — Gate failure

1. Register a URL for a phone with `status='not_scraped'`.
2. `POST /extraction/run-a` — verify HTTP 422 with blocking reason `urls_not_attempted`.

### Task 9.5 — Evidence quality check

1. After Task 9.1, query `spec_extraction_output.evidence_json` for the phone.
2. Spot-check 5 fields. For each:
   - `source_type` is `'scraped'` or `'transcript'`
   - `evidence_text` is a real sentence from the source
   - `char_start` is not null (at least for fields from sources with clean text)
3. Check `ungrounded_rate` warning in logs — should be < 20%.

### Task 9.6 — Rate limiting

1. Fire 11 POST `/extraction/run-a` requests in rapid succession.
2. Verify the 11th returns HTTP 429.

---

## Known Constraints (Read Before Any Deployment)

| Constraint | Detail |
|---|---|
| Single worker | `uvicorn --workers 1` required. `_RUN_B_SEMAPHORE` is process-local. |
| `LANGEXTRACT_API_KEY` removed | Remove from `.env` and any templates. |
| `run_coverage_check()` | Logs CRITICAL on startup if schema fields are not covered by examples. Non-blocking. |
| `phone_experiences` unique index | Partial unique index on `(url_registry_id, experience_text) WHERE is_superseded=FALSE`. Stage 1 `bulk_insert_experience_candidates` uses `ignore_duplicates=True`; Stage 2 uses `ignore_duplicates=False`. |
| `Overall` category required | `lookup_experience_categories` must have an 'Overall' row before any Run B can succeed. |
| `LOOKUP_CACHE` rebuild | Call `POST /extraction/cache/refresh` after any server restart before triggering normalisation. |
| `channel_reliability_score` | Must be seeded in `pipeline.youtube_channels` for all 15 channels. If missing, top-3 selection falls back to `file_size_bytes` only. |
```
