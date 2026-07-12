# Database Migration — Extraction Pipeline v5

**File location:** Repo root (`Database_migration.md`)
**Apply before any v5 code changes.**
**Apply via Supabase SQL editor or migration tool — not via backend code.**

---

## Why This Migration Is Required

Version 5 of the extraction pipeline makes schema changes across four areas:

1. **Run A now uses top 3 transcripts** (previously 1). The single-integer FK column must become a JSONB array.
2. **Pre-extraction validation is now auto-triggered.** The `validated_by` constraint must accept a new value.
3. **Run B now uses a supersede model.** A new `is_superseded` boolean column is required to mark old experience rows as inactive when Run B re-runs.
4. **Deduplication enforcement.** A partial unique index prevents duplicate experience text across active rows.

---

## Migration 1 — spec_extraction_runs: raw_transcript_id → raw_transcript_ids

### What Changes

|               | Before (v4)                         | After (v5)                                    |
| ------------- | ----------------------------------- | --------------------------------------------- |
| Column name   | `raw_transcript_id`                 | `raw_transcript_ids`                          |
| Type          | `INTEGER`                           | `JSONB NOT NULL DEFAULT '[]'`                 |
| FK constraint | FK to `youtube_raw_transcript_data` | No FK (array — enforced at application layer) |
| Nullability   | Nullable                            | NOT NULL, defaults to `[]`                    |

### Why Remove the FK

A JSONB array column cannot have a native Postgres FK constraint. The application layer (`_fetch_top3_transcripts` in `extraction_run_a.py`) validates all IDs before insert.

### SQL

```sql
-- Step 1: Drop the existing FK constraint
ALTER TABLE pipeline.spec_extraction_runs
    DROP CONSTRAINT IF EXISTS spec_extraction_runs_raw_transcript_id_fkey;

-- Step 2: Drop the old column
ALTER TABLE pipeline.spec_extraction_runs
    DROP COLUMN IF EXISTS raw_transcript_id;

-- Step 3: Add the new JSONB column
ALTER TABLE pipeline.spec_extraction_runs
    ADD COLUMN raw_transcript_ids JSONB NOT NULL DEFAULT '[]';

-- Step 4: Add a GIN index for array membership queries
CREATE INDEX IF NOT EXISTS idx_spec_ext_runs_transcript_ids
    ON pipeline.spec_extraction_runs USING GIN (raw_transcript_ids);

-- Step 5: Update comment
COMMENT ON COLUMN pipeline.spec_extraction_runs.raw_transcript_ids IS
'JSONB array of raw_transcript_id integers used in this Run A.
In v5, Run A uses the top 3 transcripts by channel_reliability_score DESC.
Example: [7, 12, 3]. Empty array [] if no transcripts were available.
FK enforcement is at application layer — JSONB arrays cannot have native FKs.
Transcripts are appended LAST after all scraped sources in concat order.
Priority 2 in conflict resolution: all three transcripts share the same priority.';
```

### Verification

```sql
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'spec_extraction_runs'
  AND column_name = 'raw_transcript_ids';
-- Expected: column_name=raw_transcript_ids, data_type=jsonb, is_nullable=NO
```

### Impact on Existing Rows

Existing rows will have `raw_transcript_ids = '[]'`. Correct — they were v4 runs.

---

## Migration 2 — pre_extraction_validation: Add 'auto_pre_run' to validated_by

### What Changes

```sql
-- Before
CONSTRAINT chk_val_validated_by CHECK (
    validated_by IN ('admin_manual', 'scheduled_check')
)

-- After
CONSTRAINT chk_val_validated_by CHECK (
    validated_by IN ('admin_manual', 'scheduled_check', 'auto_pre_run')
)
```

### Why

In v5, the gate auto-triggers at the start of every `/run-a`, `/run-b`, `/run-all` handler. The backend writes `validated_by='auto_pre_run'`. The current constraint rejects this with a CHECK violation.

### SQL

```sql
ALTER TABLE pipeline.pre_extraction_validation
    DROP CONSTRAINT IF EXISTS chk_val_validated_by;

ALTER TABLE pipeline.pre_extraction_validation
    ADD CONSTRAINT chk_val_validated_by CHECK (
        validated_by IN ('admin_manual', 'scheduled_check', 'auto_pre_run')
    );

COMMENT ON COLUMN pipeline.pre_extraction_validation.validated_by IS
'Who/what triggered this validation check.
  admin_manual:    Triggered by admin via POST /extraction/validate
  scheduled_check: Triggered by a scheduled background job
  auto_pre_run:    Triggered automatically at the start of /run-a, /run-b, or /run-all
                   (v5 behaviour — validation is mandatory before every extraction trigger)';
```

### Verification

```sql
-- Confirm new value is accepted
INSERT INTO pipeline.pre_extraction_validation (
    canonical_url_id, validated_by, can_proceed, blocking_reasons, warnings
) VALUES (
    (SELECT url_id FROM pipeline.url_registry LIMIT 1),
    'auto_pre_run', FALSE, '[]'::jsonb, '[]'::jsonb
) RETURNING validation_id;

-- Clean up test row
DELETE FROM pipeline.pre_extraction_validation WHERE validated_by = 'auto_pre_run';
```

---

## Migration 3 — spec_extraction_runs: jsonl_path Column (Deprecation Comment)

### Context

`jsonl_path` was added in v4 for LangExtract JSONL visualization. In v5 LangExtract is removed. The column is now unused but retained for historical data integrity.

### SQL

```sql
COMMENT ON COLUMN pipeline.spec_extraction_runs.jsonl_path IS
'DEPRECATED in v5 (custom pipeline). Was used by LangExtract (v4) to store JSONL
visualization files. Always NULL for v5 runs. Column retained for historical v4 records.
Do not write to this column from v5 code.';
```

---

## Migration 4 — phone_experiences: Add is_superseded Column

### Why

In v5, Run B uses a **supersede model** instead of accumulating rows indefinitely. When Run B is re-triggered for a phone, all previous active rows for that `url_registry_id` are marked `is_superseded = TRUE` before new rows are inserted. This keeps the dataset clean and prevents admin review overload.

**Without this column**, re-runs accumulate experience rows indefinitely:

- Admin must review hundreds of near-duplicate entries
- Vector pipeline embeddings include stale data
- Commit orchestrator commits all rows, including outdated ones

**With this column**, only active rows (`is_superseded = FALSE`) are:

- Shown to the admin for review
- Committed to `mobile_specs`
- Included in the vector pipeline payload

### What Changes

|                  | Before (v4)                  | After (v5)                                      |
| ---------------- | ---------------------------- | ----------------------------------------------- |
| Re-run behaviour | Rows accumulate indefinitely | Old rows marked `is_superseded = TRUE`          |
| Admin review     | Sees all historical rows     | Sees only active (`is_superseded = FALSE`) rows |
| Commit           | Commits non-suppressed rows  | Commits non-suppressed AND non-superseded rows  |

### SQL

```sql
-- Step 1: Add the column
ALTER TABLE pipeline.phone_experiences
    ADD COLUMN is_superseded BOOLEAN NOT NULL DEFAULT FALSE;

-- Step 2: Add index for fast filtering of active rows
-- This index is on the hot path: every admin review query and commit query
-- filters WHERE is_superseded = FALSE.
CREATE INDEX IF NOT EXISTS idx_phone_exp_active
    ON pipeline.phone_experiences (url_registry_id, is_superseded)
    WHERE is_superseded = FALSE;

-- Step 3: Comment
COMMENT ON COLUMN pipeline.phone_experiences.is_superseded IS
'TRUE if this row was superseded by a subsequent Run B re-trigger for the same phone.
When Run B re-runs for a url_registry_id, ALL existing rows for that phone where
is_superseded = FALSE are set to TRUE before new rows are inserted.
Only rows where is_superseded = FALSE are shown to admin, committed to mobile_specs,
or included in the vector pipeline payload.
Old superseded rows are retained for audit purposes — never hard-deleted.';
```

### Verification

```sql
-- Confirm column exists with correct default
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'phone_experiences'
  AND column_name = 'is_superseded';
-- Expected: column_name=is_superseded, data_type=boolean, is_nullable=NO, column_default=false

-- Confirm index exists
SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename = 'phone_experiences'
  AND indexname = 'idx_phone_exp_active';
```

### Impact on Existing Rows

All existing `phone_experiences` rows will have `is_superseded = FALSE`. This is correct — they are the current active dataset. No data loss. No re-runs required.

---

## Migration 5 — phone_experiences: Partial Unique Index on (url_registry_id, experience_text)

### Why

This index enforces deduplication at the database level among **active rows only**. It prevents identical `experience_text` values from being inserted twice for the same phone in a single run.

**Why partial (WHERE is_superseded = FALSE):**
A full unique index would block re-insertion after supersede. When Run B re-runs, old rows are marked `is_superseded = TRUE` first, then new rows are inserted. The new rows may have the same text as the now-superseded old rows — this is expected and correct behaviour. The partial index allows this while still blocking true duplicates within an active run.

**Why not a full table UNIQUE constraint:**
A regular UNIQUE constraint would fail on superseded rows with the same text, preventing clean re-runs. The partial index solves this precisely.

**Relationship to prompt-level dedup (Change 3):**
The Run B system prompt instructs the LLM to merge semantically similar experiences. This partial index is a database-level backstop that catches exact-text duplicates the prompt-level instruction may miss. Both layers work together.

### SQL

```sql
-- Partial unique index: enforces uniqueness only among active (non-superseded) rows
CREATE UNIQUE INDEX IF NOT EXISTS idx_phone_exp_unique_active_text
    ON pipeline.phone_experiences (url_registry_id, experience_text)
    WHERE is_superseded = FALSE;
```

**Note:** This requires Migration 4 (`is_superseded` column) to be applied first.

### Verification

```sql
-- Confirm partial unique index exists
SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename = 'phone_experiences'
  AND indexname = 'idx_phone_exp_unique_active_text';
-- Expected: CREATE UNIQUE INDEX idx_phone_exp_unique_active_text ON pipeline.phone_experiences
--           USING btree (url_registry_id, experience_text) WHERE (is_superseded = FALSE)
```

---

### Migration 6 — Update `chk_staging_status` on `lookup_value_staging`

**Why:** To support Phase 8 staging queue resolutions, the system needs to accept `committed_as_null` as a valid resolution status when an admin chooses to commit a field as NULL.

#### SQL

```sql
ALTER TABLE pipeline.lookup_value_staging
DROP CONSTRAINT IF EXISTS chk_staging_status;

ALTER TABLE pipeline.lookup_value_staging
ADD CONSTRAINT chk_staging_status CHECK (
    status IN ('pending_review','inserted_new','mapped_to_existing','rejected','committed_as_null')
);
```

#### Verification

```sql
SELECT pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conname = 'chk_staging_status';
-- Expected: CHECK (status = ANY (ARRAY['pending_review'::text, 'inserted_new'::text, 'mapped_to_existing'::text, 'rejected'::text, 'committed_as_null'::text]))
```

---

## Migration Order

Apply in this exact order:

| #   | Migration                                        | Must Apply Before                  |
| --- | ------------------------------------------------ | ---------------------------------- | --- |
| 1   | raw_transcript_ids (JSONB array)                 | Any v5 backend deployment          |
| 2   | validated_by constraint update                   | Any v5 backend deployment          |
| 3   | jsonl_path deprecation comment                   | Optional, anytime                  |
| 4   | is_superseded column + index                     | Any v5 backend deployment          |
| 5   | Partial unique index on phone_experiences        | After Migration 4                  |
| 6   | chk_staging_status constraint update             | Before Phase 8 approval deployment |
| 7   | pipeline_runs table                              | Any v5 backend deployment          |
| 28  | Drop jsonl_path from experience_extraction_runs  | 2026-05-11                         | ✅  |
| 29  | Update lookup_experience_categories descriptions | 2026-05-11                         | ✅  |

Migrations 1, 2, 4, 5, 6, and 7 must all be applied before the corresponding v5/Phase 8 backend starts, because:

- `extraction_run_a.py` inserts `raw_transcript_ids` (JSONB) immediately
- Every `/run-a`, `/run-b`, `/run-all` handler writes `validated_by='auto_pre_run'`
- `extraction_run_b.py` sets `is_superseded = TRUE` on old rows before every batch insert
- The partial unique index enforces dedup on all Run B inserts
- Phase 8 `resolve_staging_entry` writes `committed_as_null` directly
- Every `/run-a`, `/run-b`, `/run-all`, `/youtube/fetch-transcripts-for-model` handler creates a `pipeline.pipeline_runs` row for tracking.

---

## Rollback Plan

### Migration 1 rollback

```sql
ALTER TABLE pipeline.spec_extraction_runs DROP COLUMN IF EXISTS raw_transcript_ids;
ALTER TABLE pipeline.spec_extraction_runs
    ADD COLUMN raw_transcript_id INTEGER
    REFERENCES pipeline.youtube_raw_transcript_data(raw_transcript_id)
    ON DELETE SET NULL;
```

### Migration 2 rollback

```sql
ALTER TABLE pipeline.pre_extraction_validation
    DROP CONSTRAINT IF EXISTS chk_val_validated_by;
ALTER TABLE pipeline.pre_extraction_validation
    ADD CONSTRAINT chk_val_validated_by CHECK (
        validated_by IN ('admin_manual', 'scheduled_check')
    );
-- Note: delete auto_pre_run rows first if any exist:
-- DELETE FROM pipeline.pre_extraction_validation WHERE validated_by = 'auto_pre_run';
```

### Migration 4 rollback

```sql
DROP INDEX IF EXISTS idx_phone_exp_active;
ALTER TABLE pipeline.phone_experiences DROP COLUMN IF EXISTS is_superseded;
```

### Migration 5 rollback

```sql
DROP INDEX IF EXISTS idx_phone_exp_unique_active_text;
```

### Migration 6 rollback

```sql
ALTER TABLE pipeline.lookup_value_staging
DROP CONSTRAINT IF EXISTS chk_staging_status;

ALTER TABLE pipeline.lookup_value_staging
ADD CONSTRAINT chk_staging_status CHECK (
    status IN ('pending_review','inserted_new','mapped_to_existing','rejected')
);
-- Note: remap any existing 'committed_as_null' to 'rejected' first:
-- UPDATE pipeline.lookup_value_staging SET status = 'rejected' WHERE status = 'committed_as_null';
```

---

## Migration 7 — pipeline.pipeline_runs: Global Pipeline Run Tracking

### Why

To provide the Admin UI with real-time visibility into extraction pipeline execution (Run A, Run B, YouTube Transcript fetching). This avoids silent backend timeouts and gives accurate progress tracking for large batches.

### What Changes

A new table `pipeline.pipeline_runs` is created to track the state, progress, and errors of individual pipeline executions.

### SQL

```sql
-- 1. Create the table
CREATE TABLE pipeline.pipeline_runs (
    run_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    url_registry_id INTEGER NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    run_type TEXT NOT NULL CHECK (run_type IN ('run_a', 'run_b', 'youtube_fetch')),
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'partial')),

    current_stage TEXT,
    current_step TEXT,

    total_items INTEGER,
    processed_items INTEGER DEFAULT 0,
    failed_items INTEGER DEFAULT 0,
    error_summary JSONB DEFAULT '[]'::jsonb,

    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Add auto-update trigger for updated_at
CREATE OR REPLACE FUNCTION pipeline.update_pipeline_runs_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ language 'plpgsql';

CREATE TRIGGER trg_pipeline_runs_updated_at
    BEFORE UPDATE ON pipeline.pipeline_runs
    FOR EACH ROW
    EXECUTE FUNCTION pipeline.update_pipeline_runs_updated_at();

-- 3. Add index for fast retrieval of recent runs
CREATE INDEX idx_pipeline_runs_recent
    ON pipeline.pipeline_runs(url_registry_id, started_at DESC);

-- 4. Comment
COMMENT ON TABLE pipeline.pipeline_runs IS 'Tracks live execution status of pipeline triggers (Run A, Run B, YouTube Fetch) for the Admin UI.';
```

### Verification

```sql
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'pipeline' AND table_name = 'pipeline_runs';
```

### Rollback Plan

```sql
DROP TABLE IF EXISTS pipeline.pipeline_runs CASCADE;
DROP FUNCTION IF EXISTS pipeline.update_pipeline_runs_updated_at CASCADE;
```

---

## Migration 8 — Two Bug Fix Patches (Run B constraint + Run A trigger column)

### Why

Two production bugs discovered during first full pipeline test run (April 2026):

1. `phone_experiences` was missing the UNIQUE constraint required by `bulk_insert_phone_experiences()` ON CONFLICT clause, causing every Run B DB insert to throw `42P10` and produce zero experience rows despite successful Gemini extraction.
2. `spec_extraction_runs` had a `BEFORE UPDATE` trigger calling `trigger_set_timestamp()` which sets `NEW.updated_at`, but the table had no `updated_at` column — causing every PATCH to `spec_extraction_runs` to fail with `record "new" has no field "updated_at"`, breaking Run A failure logging.

### SQL

```sql
-- Fix 1: phone_experiences — add UNIQUE constraint required by ON CONFLICT clause
ALTER TABLE pipeline.phone_experiences
ADD CONSTRAINT uq_exp_transcript_category
UNIQUE (exp_run_id, raw_transcript_id, category_id);

-- Fix 2: spec_extraction_runs — add missing updated_at column for trigger compatibility
ALTER TABLE pipeline.spec_extraction_runs
ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
```

### Verification

```sql
-- Verify Fix 1
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'pipeline.phone_experiences'::regclass
  AND conname = 'uq_exp_transcript_category';

-- Verify Fix 2
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'spec_extraction_runs'
  AND column_name = 'updated_at';
```

### Rollback

```sql
-- Rollback Fix 1
ALTER TABLE pipeline.phone_experiences
DROP CONSTRAINT IF EXISTS uq_exp_transcript_category;

-- Rollback Fix 2
ALTER TABLE pipeline.spec_extraction_runs
DROP COLUMN IF EXISTS updated_at;
```

---

## Migration 9 — Drop uq_exp_transcript_category constraint (Run B fix)

### Why

The `uq_exp_transcript_category` constraint added in Migration 8 was semantically incorrect. It limited `phone_experiences` to one row per `(exp_run_id, raw_transcript_id, category_id)`, causing `21000: ON CONFLICT DO UPDATE command cannot affect row a second time` whenever Gemini extracted multiple experiences of the same category from one transcript. Idempotency is already handled by the supersede model and Migration 5's partial unique index on `(url_registry_id, experience_text) WHERE is_superseded = FALSE`.

### SQL

```sql
ALTER TABLE pipeline.phone_experiences
DROP CONSTRAINT IF EXISTS uq_exp_transcript_category;
```

### Verification

```sql
SELECT conname FROM pg_constraint
WHERE conrelid = 'pipeline.phone_experiences'::regclass
  AND conname = 'uq_exp_transcript_category';
-- Expected: 0 rows
```

### Rollback

Do not re-add this constraint — it is architecturally incorrect for this domain.

---

## Migration 10 — Add UNIQUE constraint to lookup_value_staging

### Why

`insert_lookup_value_staging` calls `.upsert(on_conflict="extracted_value,target_lookup_table")` but no matching UNIQUE constraint existed, causing `42P10` errors on every staging insert. All 25 unknown lookup values were silently dropped during normalisation run 1. This constraint enables the ON CONFLICT clause to work correctly so new lookup values are queued once without duplicates.

### SQL

```sql
ALTER TABLE pipeline.lookup_value_staging
ADD CONSTRAINT uq_staging_value_table
UNIQUE (extracted_value, target_lookup_table);
```

### Verification

```sql
SELECT conname FROM pg_constraint
WHERE conrelid = 'pipeline.lookup_value_staging'::regclass
  AND conname = 'uq_staging_value_table';
-- Expected: 1 row
```

---

## Migration 11 — Add UNIQUE constraint to missing_fields_log

### Why

`insert_missing_field_log` calls `.upsert(on_conflict="normalized_id,field_path")` but no matching UNIQUE constraint existed, causing `42P10` errors on every gap insert. All 67 gaps for normalized_id=1 were detected but none saved (`created 0 log rows`), leaving enrichment with nothing to work from.

### SQL

```sql
ALTER TABLE pipeline.missing_fields_log
ADD CONSTRAINT uq_missing_fields_log
UNIQUE (normalized_id, field_path);
```

### Verification

```sql
SELECT conname FROM pg_constraint
WHERE conrelid = 'pipeline.missing_fields_log'::regclass
  AND conname = 'uq_missing_fields_log';
-- Expected: 1 row
```

## Migration 12 — Update enrichment priorities for normalized_id=1

### Why

FIELD_PRIORITY_MAP changes in L7.2 only affect future gap analysis runs.
Existing rows for normalized_id=1 were inserted with priority='medium'.
This migration patches them to match the new priority decisions so the
NEXT enrichment run picks the correct 11 high-value fields.

### SQL

```sql
-- Step 1: Mark low-value and N/A fields as 'skip'
UPDATE pipeline.missing_fields_log
SET priority = 'skip'
WHERE normalized_id = 1
  AND enrichment_attempted = FALSE
  AND field_path IN (
    'ai_capabilities.ai_system',
    'ai_capabilities.processing_type',
    'camera_lenses[0].fov',
    'camera_lenses[0].is_macro_capable',
    'camera_lenses[0].lens_features',
    'camera_lenses[0].optical_zoom_capacity',
    'camera_lenses[0].sensor_type',
    'camera_lenses[1].camera_features',
    'camera_lenses[1].digital_zoom_capacity',
    'camera_lenses[1].lens_features',
    'camera_lenses[1].optical_zoom_capacity',
    'camera_lenses[1].sensor_type',
    'camera_lenses[2].camera_features',
    'camera_lenses[2].digital_zoom_capacity',
    'camera_lenses[2].fov',
    'camera_lenses[2].is_macro_capable',
    'camera_lenses[2].lens_features',
    'camera_lenses[2].optical_zoom_capacity',
    'camera_lenses[2].sensor_type',
    'camera_overview.flash',
    'camera_overview.front_camera_position',
    'camera_overview.front_camera_shape',
    'camera_overview.rear_camera_island_position',
    'camera_overview.rear_camera_island_shape',
    'certifications.bis_certification',
    'certifications.other_certifications',
    'extra_features'
  );

-- Step 2: Elevate high-value unattempted fields to 'high'
UPDATE pipeline.missing_fields_log
SET priority = 'high'
WHERE normalized_id = 1
  AND enrichment_attempted = FALSE
  AND field_path IN (
    'camera_lenses[1].sensor_model',
    'camera_lenses[2].sensor_model',
    'certifications.video_certifications'
  );
```

### Verification

```sql
SELECT priority, COUNT(*)
FROM pipeline.missing_fields_log
WHERE normalized_id = 1 AND enrichment_attempted = FALSE
GROUP BY priority
ORDER BY priority;
-- Expected: high=3, medium=8, skip=27
```

### Result

Applied 2026-05-01. Verified: high=3, medium=8, skip=27 ✅

### Rollback

```sql
UPDATE pipeline.missing_fields_log
SET priority = 'medium'
WHERE normalized_id = 1 AND enrichment_attempted = FALSE;
```

## Migration 13 — Create mobile_specs.video_capabilities table

### Why

Run A extracts video capability fields (slow_motion, rear_video_resolutions,
front_video_resolutions) but no DB table existed to persist them. This caused
silent data loss at commit time and false gap analysis entries (3 enrichment
queries wasted per phone run, with extracted data committed nowhere).
This migration creates the table so video data is no longer lost.
After applying this migration, re-add the video_capabilities section back to
extraction_schema_run_a.py and spec_template.yaml (see L7.3 Fix 1 note), and
extend commit_orchestrator.py to write to this new table.

### SQL

```sql
CREATE TABLE IF NOT EXISTS mobile_specs.video_capabilities (
    video_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    rear_video_resolutions TEXT,
    front_video_resolutions TEXT,
    slow_motion TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_video_phone
        FOREIGN KEY (model_id)
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

CREATE TRIGGER trg_video_capabilities_updated_at
    BEFORE UPDATE ON mobile_specs.video_capabilities
    FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();

COMMENT ON TABLE mobile_specs.video_capabilities IS
'Video recording capabilities per phone. slow_motion stores fps@resolution
string (e.g. "960fps @ 720p, 240fps @ 1080p"). rear/front_video_resolutions
store max recording resolution (e.g. "8K @ 24fps, 4K @ 60fps").';
```

### Verification

```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'mobile_specs' AND table_name = 'video_capabilities';
-- Expected: 1 row
```

### Result

Applied 2026-05-01. Verified: table exists ✅

### After applying this migration

Re-add VideoCapabilitiesData to extraction_schema_run_a.py and the
video_capabilities block to spec_template.yaml. Also extend
commit_orchestrator.py to write to this table (all 3 fields are plain TEXT,
no FK / lookup tables needed).

### Rollback

```sql
DROP TABLE IF EXISTS mobile_specs.video_capabilities CASCADE;
```

---

## Migration 14 — pipeline.youtube_channels: Add channel_reliability_score

### Status

ALREADY APPLIED TO DB on 2026-05-03 via execute_sql.
Column confirmed present. DO NOT re-run the SQL.

### Problem It Fixed

`fetch_sources_for_run_phone()` queries:
SELECT channel_id, channel_reliability_score FROM pipeline.youtube_channels
WHERE channel_id IN (...)
The column did not exist → Supabase returned HTTP 400.
The try/except in fetch_sources_for_run_phone() swallowed the error silently,
falling back to ranking by file_size_bytes only. Channel quality was ignored
for every top-3 transcript selection across all Run B invocations.

### No Code Change Required

The existing code handles the column correctly. The query now succeeds.

### SQL (applied 2026-05-03)

```sql
ALTER TABLE pipeline.youtube_channels
ADD COLUMN IF NOT EXISTS channel_reliability_score NUMERIC(3,2) DEFAULT NULL;

UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.85 WHERE channel_name = 'Trakin Tech English';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'Marques Brownlee (MKBHD)';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.80 WHERE channel_name = 'Beebom';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'Mrwhosetheboss';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.90 WHERE channel_name = 'Trakin Tech';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'JerryRigEverything';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.85 WHERE channel_name = 'Technical Guruji';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.80 WHERE channel_name = 'TechBar';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.90 WHERE channel_name = 'TechWiser';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.65 WHERE channel_name = 'Techburner';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_name = 'Gyan Therapy';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.75 WHERE channel_name = 'MobiScrub';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_name = 'Technology Gyan';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.75 WHERE channel_name = 'MobiScrub Hindi';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.75 WHERE channel_name = 'Sillycorns';

COMMENT ON COLUMN pipeline.youtube_channels.channel_reliability_score IS
'Score 0.0-1.0 for Run A top-3 transcript ranking. NULL falls back to
file_size_bytes. English channels scored higher (better ASR quality).
Seed values applied 2026-05-03.';
```

### Verification

```sql
SELECT channel_name, channel_reliability_score
FROM pipeline.youtube_channels ORDER BY channel_reliability_score DESC NULLS LAST;
-- Expected: 15 rows, all with non-null scores
```

### Rollback

```sql
ALTER TABLE pipeline.youtube_channels DROP COLUMN IF EXISTS channel_reliability_score;
```

---

## Migration 15 — pipeline.phone_experience_candidates: Stage 1 output table

### Why

The two-stage Run B pipeline needs persistent storage for Stage 1 (per-transcript)
candidate experiences. When Run B is triggered again for a phone, Stage 1 is
skipped for any (url_registry_id, raw_transcript_id) pair that already has rows here.
This enables incremental updates without re-extraction — a new long-term review
triggers Stage 1 only for the new transcript, then Stage 2 aggregates everything.

### SQL (already applied 2026-05-03)

```sql
CREATE TABLE pipeline.phone_experience_candidates (
    candidate_id SERIAL PRIMARY KEY,
    url_registry_id INTEGER NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    raw_transcript_id INTEGER NOT NULL REFERENCES pipeline.youtube_raw_transcript_data(raw_transcript_id) ON DELETE CASCADE,
    exp_run_id INTEGER NOT NULL REFERENCES pipeline.experience_extraction_runs(exp_run_id) ON DELETE CASCADE,
    experience_text TEXT NOT NULL,
    sentiment VARCHAR(10) NOT NULL CHECK (sentiment IN ('Positive','Negative','Neutral','Mixed')),
    evidence_quote TEXT,
    category VARCHAR(50) NOT NULL,
    confidence DECIMAL(3,2) NOT NULL CHECK (confidence BETWEEN 0.00 AND 1.00),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_candidate_text_nonempty CHECK (LENGTH(TRIM(experience_text)) > 0)
);
CREATE INDEX idx_candidates_url_transcript ON pipeline.phone_experience_candidates (url_registry_id, raw_transcript_id);
CREATE INDEX idx_candidates_url ON pipeline.phone_experience_candidates (url_registry_id);
CREATE INDEX idx_candidates_exp_run ON pipeline.phone_experience_candidates (exp_run_id);
```

### Verification

```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema='pipeline' AND table_name='phone_experience_candidates';
-- Expected: 1 row
```

### Rollback

```sql
DROP TABLE IF EXISTS pipeline.phone_experience_candidates CASCADE;
```

---

## Migration 16 — pipeline.experience_aggregation_runs: Stage 2 audit table

### Why

Audit trail for Stage 2 LLM aggregation calls. One row per time Stage 2 runs for
a phone. Tracks model used, input/output counts, new vs reused transcript counts.
Linked from phone_experiences.aggregation_run_id so each final experience is
traceable back to the aggregation run that produced it.

### SQL (already applied 2026-05-03)

```sql
CREATE TABLE pipeline.experience_aggregation_runs (
    aggregation_run_id SERIAL PRIMARY KEY,
    url_registry_id INTEGER NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    model_used TEXT NOT NULL,
    schema_version TEXT NOT NULL DEFAULT 'v2',
    total_candidates_input INTEGER NOT NULL DEFAULT 0,
    transcripts_input INTEGER NOT NULL DEFAULT 0,
    new_transcripts_count INTEGER NOT NULL DEFAULT 0,
    reused_transcripts_count INTEGER NOT NULL DEFAULT 0,
    total_experiences_output INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
    error_message TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    CONSTRAINT chk_agg_run_counts CHECK (
        total_candidates_input >= 0 AND transcripts_input >= 0 AND total_experiences_output >= 0)
);
CREATE INDEX idx_agg_runs_url ON pipeline.experience_aggregation_runs (url_registry_id);
CREATE INDEX idx_agg_runs_status ON pipeline.experience_aggregation_runs (status);
```

### Verification

```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema='pipeline' AND table_name='experience_aggregation_runs';
-- Expected: 1 row
```

### Rollback

```sql
DROP TABLE IF EXISTS pipeline.experience_aggregation_runs CASCADE;
```

---

## Migration 17 — pipeline.phone_experiences: Two-stage model columns

### Why

Three schema changes to support the two-stage pipeline:

1. `exp_run_id` made nullable: Stage 2-produced rows set this to NULL and use
   `aggregation_run_id` instead. Legacy rows (pre-two-stage) still have `exp_run_id` set.
2. `aggregation_run_id` added: FK to `experience_aggregation_runs`. Set for all
   Stage 2-produced rows. NULL for legacy rows.
3. `source_transcript_count` added: how many Stage 1 candidates were merged into
   this experience by Stage 2. Consensus signal — higher = stronger agreement
   across reviewers. Used downstream for recommendation weighting.

### SQL (already applied 2026-05-03)

```sql
ALTER TABLE pipeline.phone_experiences ALTER COLUMN exp_run_id DROP NOT NULL;
ALTER TABLE pipeline.phone_experiences DROP CONSTRAINT IF EXISTS phone_experiences_exp_run_id_fkey;
ALTER TABLE pipeline.phone_experiences ADD CONSTRAINT phone_experiences_exp_run_id_fkey
    FOREIGN KEY (exp_run_id) REFERENCES pipeline.experience_extraction_runs(exp_run_id) ON DELETE SET NULL;
ALTER TABLE pipeline.phone_experiences ADD COLUMN IF NOT EXISTS aggregation_run_id INTEGER
    REFERENCES pipeline.experience_aggregation_runs(aggregation_run_id) ON DELETE SET NULL;
ALTER TABLE pipeline.phone_experiences ADD COLUMN IF NOT EXISTS source_transcript_count INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_exp_aggregation_run ON pipeline.phone_experiences (aggregation_run_id)
    WHERE aggregation_run_id IS NOT NULL;
```

### Verification

```sql
SELECT column_name, is_nullable FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='phone_experiences'
  AND column_name IN ('exp_run_id','aggregation_run_id','source_transcript_count');
-- Expected: 3 rows; exp_run_id is_nullable=YES
```

### Rollback

```sql
ALTER TABLE pipeline.phone_experiences ALTER COLUMN exp_run_id SET NOT NULL;
ALTER TABLE pipeline.phone_experiences DROP COLUMN IF EXISTS aggregation_run_id;
ALTER TABLE pipeline.phone_experiences DROP COLUMN IF EXISTS source_transcript_count;
```

---

## Migration 18 — pipeline.youtube_video_url_registry: Add video_type column

### Why

The `youtube_llm_filter` Stage 2 prompt now classifies videos as `dedicated_review`,
`comparison`, or `group_review`. This is stored here and used by
`fetch_sources_for_run_phone` to exclude `comparison` and `group_review` videos
from Run B Stage 1 extraction. Prevents competitor-referencing observations from
entering the candidate table.

### SQL (already applied 2026-05-03)

```sql
ALTER TABLE pipeline.youtube_video_url_registry
    ADD COLUMN IF NOT EXISTS video_type TEXT
        CHECK (video_type IN ('dedicated_review','comparison','group_review','unknown'))
        DEFAULT 'unknown';

COMMENT ON COLUMN pipeline.youtube_video_url_registry.video_type IS
'Classified by Stage 2 LLM filter. dedicated_review = single-phone only.
comparison = head-to-head with one other phone. group_review = 3+ phones.
unknown = not yet classified (default for all pre-migration rows).
Run B Stage 1 excludes comparison and group_review via not_.in_ filter.';
```

### Backward compatibility

All existing rows get `video_type = 'unknown'` (the DEFAULT).
The `not_.in_` filter excludes only `'comparison'` and `'group_review'`.
`'unknown'` rows are NOT excluded, so all existing transcripts continue to work.

### Verification

```sql
SELECT column_name FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='youtube_video_url_registry'
  AND column_name='video_type';
-- Expected: 1 row
```

### Rollback

```sql
ALTER TABLE pipeline.youtube_video_url_registry DROP COLUMN IF EXISTS video_type;
```

---

## Migration 19 — SIM Configuration Normalizer Aliases (No DB Change)

### Why

No database change required — the canonical SIM configuration lookup values are correct. These aliases handle variant phrasing from OEM India sites and GSMArena that maps to the same canonical value.

### Change

Handled entirely in `normalizer.py` alias dictionary (Change 3a, applied 2026-05-07).

```
"Dual SIM (2 Nano SIMs)"         → "Dual SIM (Nano-SIM, dual stand-by)"
"Dual SIM (Nano-SIM + Nano-SIM)" → "Dual SIM (Nano-SIM, dual stand-by)"
"Dual Nano-SIM"                  → "Dual SIM (Nano-SIM, dual stand-by)"
"Dual SIM (Nano, dual stand-by)" → "Dual SIM (Nano-SIM, dual stand-by)"
```

### Status

Applied 2026-05-07. Normalizer aliases confirmed in code. No SQL to run.

---

## Migration 20 — Drop `gpu_architecture` from `mobile_specs.chipsets`

### Why

`gpu_architecture` (Adreno, Mali, Immortalis, IMG) is already embedded verbatim inside `gpu_name` (e.g. "Adreno 710", "Mali-G615 MC6"). Storing it as a separate column is redundant — both must always agree, and the column adds no queryable information that is not already in `gpu_name`. Schema code changes (Change 1d, 2b, commit_orchestrator) applied before this migration.

### SQL

```sql
ALTER TABLE mobile_specs.chipsets
DROP COLUMN IF EXISTS gpu_architecture;
```

### Verification

```sql
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'mobile_specs' AND table_name = 'chipsets' AND column_name = 'gpu_architecture';
-- Expected: 0 rows
```

### Result

Applied 2026-05-07. Verified: 0 rows ✅

### Rollback

```sql
ALTER TABLE mobile_specs.chipsets
ADD COLUMN IF NOT EXISTS gpu_architecture VARCHAR(100);
```

---

## Migration 21 — Rename `cpu_high_performance` → `cpu_high_performance_cores` in `mobile_specs.chipsets`

### Why

The previous column name `cpu_high_performance` was ambiguous — it reads as a boolean flag. The column stores the Performance cluster configuration string (e.g. "4x2.40 GHz Cortex-A78"). Renaming makes it unambiguous and consistent with `cpu_performance_cores` and `cpu_efficiency_cores`. Schema code changes (Change 1c, 2a, 3d, 6a) applied before this migration.

### SQL

```sql
ALTER TABLE mobile_specs.chipsets
RENAME COLUMN cpu_high_performance TO cpu_high_performance_cores;

COMMENT ON COLUMN mobile_specs.chipsets.cpu_high_performance_cores IS
'DEFINITION: Configuration of the high-clock Performance CPU cluster (the "big" cores).
EXAMPLE: "4x2.40 GHz Cortex-A78", "1x Cortex-X4 @ 3.3GHz".
UNIT: String descriptor (count x clock x core type).
CONSTRAINTS: NOT NULL when chipset CPU data is available.
AI LOGIC:
- Cortex-A78, A710, A720, X-series = Performance cores. These go here.
- For standard big.LITTLE dual-cluster designs, this is the only high-power cluster.
- For tri-cluster designs (Snapdragon 8 Gen 2+), this field holds the Prime/X-series core row only.
- Used for single-core performance estimation and burst workload scoring.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_performance_cores IS
'DEFINITION: Configuration of the mid-tier balanced CPU cluster (only for tri-cluster SoCs).
EXAMPLE: "3x Cortex-A720 @ 3.15GHz".
UNIT: String descriptor.
CONSTRAINTS: NULL for standard dual-cluster (big.LITTLE) designs. Only populated for tri-cluster chipsets.
AI LOGIC:
- Present on: Snapdragon 8 Gen 2+, Dimensity 9300+, and similar tri-cluster designs.
- NULL on: All standard dual-cluster mid-range/budget chipsets.
- Used alongside performance and efficiency cores to estimate sustained multi-core performance.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_efficiency_cores IS
'DEFINITION: Configuration of the low-power Efficiency CPU cluster (the "little" cores).
EXAMPLE: "4x1.95 GHz Cortex-A55", "4x Cortex-A520 @ 2.27GHz".
UNIT: String descriptor.
CONSTRAINTS: Present in virtually all modern mobile chipsets.
AI LOGIC:
- Cortex-A55, A510, A520 = Efficiency cores. These go here.
- Determines battery life during idle/low-load tasks (ambient, notifications, standby).
- A wider clock gap between performance and efficiency clusters = more aggressive power gating.';
```

### Verification

```sql
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'mobile_specs' AND table_name = 'chipsets' AND column_name = 'cpu_high_performance_cores';
-- Expected: 1 row
```

### Result

Applied 2026-05-07. Verified: 1 row ✅

### Rollback

```sql
ALTER TABLE mobile_specs.chipsets
RENAME COLUMN cpu_high_performance_cores TO cpu_high_performance;
```

---

## Migration 22 — Remove "Wi-Fi Hotspot" from `mobile_specs.lookup_wifi_technologies`

### Why

`mobile_specs.connectivity` has a dedicated `wifi_hotspot` boolean column. Having "Wi-Fi Hotspot" also in `lookup_wifi_technologies` causes duplicate data. The normalizer (Change 3c) is also updated to explicitly exclude "Wi-Fi Hotspot" from the junction table insert.

### SQL

```sql
-- Step 1: Remove from junction table first (child before parent)
DELETE FROM mobile_specs.phone_wifi_technologies pwt
USING mobile_specs.lookup_wifi_technologies lwt
WHERE pwt.wifi_tech_id = lwt.wifi_tech_id
  AND lwt.technology_name = 'Wi-Fi Hotspot';

-- Step 2: Remove the lookup entry itself
DELETE FROM mobile_specs.lookup_wifi_technologies
WHERE technology_name = 'Wi-Fi Hotspot';
```

### Verification

```sql
SELECT count(*) FROM mobile_specs.lookup_wifi_technologies
WHERE technology_name = 'Wi-Fi Hotspot';
-- Expected: 0
```

### Result

Applied 2026-05-07. Verified: 0 rows ✅

### Rollback

```sql
INSERT INTO mobile_specs.lookup_wifi_technologies (technology_name, description)
VALUES ('Wi-Fi Hotspot', 'Mobile hotspot capability')
ON CONFLICT DO NOTHING;
```

---

## Migration 23 — Create `mobile_specs.performance_benchmarks` Table

### Why

AnTuTu, Geekbench, 3DMark scores, and thermal/cooling info appear in scraped aggregator data and transcripts but have no home in the schema. Aggregator sites provide exact scores; transcripts provide verbal approximations. The pipeline rounds all scores to reduce false precision from multi-source averaging.

> **Data Type Correction:** `database_migrations_pending.md` listed `model_id` as `BIGINT`. The `mobile_specs.phones.model_id` PK is `INTEGER`. Applied as `INTEGER` to avoid FK type mismatch.

### SQL

```sql
CREATE TABLE IF NOT EXISTS mobile_specs.performance_benchmarks (
    benchmark_id    SERIAL PRIMARY KEY,
    model_id        INTEGER NOT NULL REFERENCES mobile_specs.phones(model_id) ON DELETE CASCADE,
    antutu_version  TEXT,
    antutu_score    INTEGER,
    geekbench_version       TEXT,
    geekbench_single_core   INTEGER,
    geekbench_multi_core    INTEGER,
    three_d_mark_test   TEXT,
    three_d_mark_score  INTEGER,
    cooling_system  TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_benchmarks_model
    ON mobile_specs.performance_benchmarks(model_id);

CREATE TRIGGER set_performance_benchmarks_timestamp
BEFORE UPDATE ON mobile_specs.performance_benchmarks
FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();
```

Full column comments applied via Migration 25.

### Verification

```sql
SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema = 'mobile_specs' AND table_name = 'performance_benchmarks' AND column_name = 'model_id';
-- Expected: model_id, integer
```

### Result

Applied 2026-05-07. Verified: table exists, model_id is INTEGER, trigger attached ✅

### Rollback

```sql
DROP TABLE IF EXISTS mobile_specs.performance_benchmarks CASCADE;
```

---

## Migration 24 — Add "Quad PDAF" to `mobile_specs.lookup_autofocus_types`

### Why

Motorola's official India site uses "Quad PDAF - All Pixel Focus". The existing lookup has "PDAF", "All-Pixel Focus", and "Multi-directional PDAF" as separate distinct entries — all three are different technologies and must remain separate. "Quad PDAF" is Motorola's specific marketing name for a distinct quad-pixel PDAF implementation.

Normalizer aliases (Change 3b) map variant phrasing to canonical names:

- `"Quad PDAF - All Pixel Focus"` → `"Quad PDAF"`
- `"Quad PDAF – All Pixel Focus"` → `"Quad PDAF"`
- `"All Pixel Focus"` → `"All-Pixel Focus"` (different feature)
- `"All-pixel Focus"` → `"All-Pixel Focus"`

### SQL

```sql
INSERT INTO mobile_specs.lookup_autofocus_types (autofocus_type, description)
VALUES (
    'Quad PDAF',
    'Quad-pixel phase detection autofocus. All four photodiodes in each quad-pixel cluster participate in phase detection. Motorola marketing name used on Edge 50 series. Distinct from: Multi-directional PDAF (Samsung/omnidirectional coverage), All-Pixel Focus (OmniVision/Sony branding for similar but separate implementation), and standard PDAF (partial pixel coverage).'
)
ON CONFLICT DO NOTHING;
```

### Verification

```sql
SELECT autofocus_type FROM mobile_specs.lookup_autofocus_types
WHERE autofocus_type = 'Quad PDAF';
-- Expected: 1 row
```

### Result

Applied 2026-05-07. Verified: 1 row ✅

### Rollback

```sql
DELETE FROM mobile_specs.lookup_autofocus_types WHERE autofocus_type = 'Quad PDAF';
```

---

## Migration 25 — Add Missing Column Comments (Rich Format, 35 Columns)

### Why

Multiple business-logic columns across `mobile_specs` tables were missing structured comments
in the canonical `DEFINITION / UNIT / CONSTRAINTS / AI LOGIC` format used throughout the schema.
Comments are the primary AI reasoning guide for the Admin AI system.

### SQL

```sql
-- ── chipsets ──────────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.chipsets.gpu_unit_count IS
'DEFINITION: Number of GPU shader cores or execution units (if publicly disclosed by the manufacturer).
UNIT: Integer count.
EXAMPLES: 6 (Apple GPU 6-core), 10 (Adreno 740 approximate).
CONSTRAINTS: Often NOT published for Qualcomm/MediaTek chipsets. Set NULL if unknown.
AI LOGIC:
- Not suitable for cross-vendor comparison. Adreno "cores" and Mali "cores" are architecturally incompatible units.
- Only reliable for Apple silicon where core count is officially stated.
- Use 3DMark scores for GPU performance comparison instead.';

COMMENT ON COLUMN mobile_specs.chipsets.gpu_unit_type IS
'DEFINITION: The type label for the GPU execution units (vendor-specific terminology).
EXAMPLES: "Shader Cores" (Mali/Immortalis), "Execution Units" (Intel), "GPU Cores" (Apple).
CONSTRAINTS: NULL if unknown or not disclosed.
AI LOGIC:
- Informational/reference only. Different vendors use incompatible terminology for functionally similar units.
- Do NOT compare gpu_unit_count across vendors using this label as a basis.';

-- ── body_features ─────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.body_features.length_folded IS
'DEFINITION: Vertical height of the device in its folded/closed state.
UNIT: Millimeters (mm).
CONSTRAINTS: NULL for all standard (non-foldable) phones. Only populated for flip and book-style foldables.
AI LOGIC:
- For flip phones (Z Flip style): folded height is typically ~half the unfolded height.
- Critical for answering "Will this fit in my pocket?" queries about foldables.
- FOLDABLE RULE: Unfolded dimensions are stored in the standard length/breadth/height columns.';

COMMENT ON COLUMN mobile_specs.body_features.breadth_folded IS
'DEFINITION: Horizontal width of the device in its folded/closed state.
UNIT: Millimeters (mm).
CONSTRAINTS: NULL for all standard phones.
AI LOGIC: For book-style foldables (Z Fold style), folded width is approximately half the unfolded width.
Critical for one-handed grip width assessment.';

COMMENT ON COLUMN mobile_specs.body_features.height_folded IS
'DEFINITION: Thickness/depth of the device in its folded/closed state.
UNIT: Millimeters (mm).
CONSTRAINTS: NULL for all standard phones. Foldables are typically 2x thicker when closed vs unfolded.
AI LOGIC:
- Critical differentiator for foldables. A thick folded profile (>15mm) feels bulky in a pocket.
- Compare against standard phones (~8mm) to explain the foldable thickness trade-off in recommendations.';

-- ── phone_displays ────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.phone_displays.model_id IS
'DEFINITION: Foreign Key linking this display record to its parent phone.
CONSTRAINTS: NOT NULL. Cascades on Phone deletion.
AI LOGIC: Always filter by model_id first, then display_position for multi-screen phones.';

COMMENT ON COLUMN mobile_specs.phone_displays.display_position IS
'DEFINITION: Logical position label for the screen in multi-display configurations.
VALUES:
- "Primary": The main screen (inner screen for foldables, the only screen for standard phones).
- "Secondary": The cover/outer screen on book-style foldables.
- "Tertiary": Rare third screen (tri-fold devices).
CONSTRAINTS: Check constraint enforces allowed values.
AI LOGIC:
- For ALL "Screen Size", brightness, and display quality queries, ALWAYS filter WHERE display_position = Primary.
- NEVER sum or average specs across Primary and Secondary screens.
- For foldables: Inner = Primary, Outer = Secondary. Apply consistently.';

COMMENT ON COLUMN mobile_specs.phone_displays.resolution_width_px IS
'DEFINITION: Horizontal pixel count (the shorter dimension in standard portrait orientation).
UNIT: Pixels.
EXAMPLES: 1080 (FHD+), 1440 (QHD+), 1812 (typical foldable inner unfolded width).
AI LOGIC:
- Combined with resolution_height_px: PPI = sqrt(w^2 + h^2) / size_inch.
- For foldables, the inner screen width is unusually wide (near-square when unfolded).';

COMMENT ON COLUMN mobile_specs.phone_displays.aspect_ratio IS
'DEFINITION: The display width-to-height ratio as a colon-separated string.
EXAMPLES: "20:9" (standard Android), "21:9" (Sony Xperia cinematic), "22:9" (tall/gaming).
AI LOGIC:
- "20:9" is the modern Android standard. Taller ratios allow more content but require scrolling.
- Foldable inner screens often approach square (e.g., "4:3") when fully unfolded.
- Use resolution columns for numeric comparison — do not parse this string mathematically.';

COMMENT ON COLUMN mobile_specs.phone_displays.colour_depth IS
'DEFINITION: Number of bits per color channel, determining the total displayable color range.
UNIT: Bits per channel.
EXAMPLES: 8 (16.7M colors, standard), 10 (1.07B colors, HDR-capable), 12 (4.3B, high-end).
AI LOGIC:
- 10-bit minimum required for true HDR content (Dolby Vision, HDR10+).
- Budget phones: 8-bit. Mid-range+: 10-bit.
- Answer "Can this phone display HDR properly?" by checking this value.';

COMMENT ON COLUMN mobile_specs.phone_displays.shape_id IS
'DEFINITION: Foreign Key to screen curvature/form factor classification (lookup_screen_shapes).
AI LOGIC:
- "Curved Edge": Premium feel indicator. Can cause accidental touches. Screen protectors harder to apply.
- "Flat": Preferred for screen protector and case compatibility.
- "Waterfall": Extreme curve. Difficult edge touch rejection. Polarizing aesthetics.
- Use to filter for user preferences: "flat screen phones only" or "curved display phones".';

-- ── phones ────────────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.phones.model_name_lower IS
'DEFINITION: Auto-generated lowercase version of model_name for case-insensitive deduplication and search.
CONSTRAINTS: GENERATED ALWAYS AS (LOWER(model_name)) STORED. Cannot be manually set or updated.
AI LOGIC:
- Used internally by the UNIQUE constraint (uq_phone_brand_model) to prevent entries like
  "Galaxy S24 Ultra" and "galaxy s24 ultra" from coexisting.
- NEVER display this column to users — always use model_name for all display purposes.
- Useful for fuzzy matching and normalization during pipeline ingestion.';

-- ── charging_specs ────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.charging_specs.charging_voltage IS
'DEFINITION: Peak input voltage supported by the wired charging circuit.
UNIT: Volts (V).
CONSTRAINTS: Positive decimal. Typical consumer range: 4.5V-20V.
AI LOGIC:
- Technical detail for engineers and power users. Use charging_power (W) for general speed comparisons.
- CRITICAL: Only populate when EXPLICITLY stated by the manufacturer in official spec sheets.
  DO NOT calculate or infer from wattage alone — W = V x A requires both values to be known.
- If unknown or not stated, set NULL. Do not guess or derive.';

COMMENT ON COLUMN mobile_specs.charging_specs.charging_ampere IS
'DEFINITION: Peak input current supported by the wired charging circuit.
UNIT: Amperes (A).
CONSTRAINTS: Positive decimal. Typical consumer range: 1A-10A.
AI LOGIC:
- Technical detail. Use charging_power (W) for general speed comparisons.
- CRITICAL: Only populate when EXPLICITLY stated by the manufacturer in official spec sheets.
  DO NOT calculate or infer from wattage alone.
- High-current proprietary systems (e.g., 6A VOOC, 10A HyperCharge) require a specific cable.
- If unknown or not stated, set NULL. Do not guess or derive.';

-- ── video_capabilities ────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.video_capabilities.video_id IS
'DEFINITION: Primary Key. System-generated unique identifier for this video capabilities record.';

COMMENT ON COLUMN mobile_specs.video_capabilities.model_id IS
'DEFINITION: Foreign Key linking to the parent phone.
CONSTRAINTS: Unique (1:1 Relationship). NOT NULL. Cascades on Phone deletion.';

COMMENT ON COLUMN mobile_specs.video_capabilities.rear_video_resolutions IS
'DEFINITION: Normalized text summary of rear camera video recording modes.
FORMAT: "4K@30fps, 1080p@60fps, 1080p@30fps" — highest resolution first, comma-separated.
NORMALIZATION RULES (applied by pipeline before storage):
- UHD = 4K (3840x2160 for phones).
- FHD = 1080p. HD = 720p. 8K = 8K.
- Combine duplicate resolution+fps entries that only differ in aspect ratio.
  Example: "UHD @30fps, UHD 20:9@30fps, FHD@60fps" → "4K@30fps, 1080p@60fps".
AI LOGIC:
- "4K@60fps" = current flagship standard.
- "1080p@240fps" or "720p@960fps" = slow-motion capable (store in slow_motion column instead).
- Use to answer "Can this phone shoot 4K?" directly.';

COMMENT ON COLUMN mobile_specs.video_capabilities.front_video_resolutions IS
'DEFINITION: Normalized text summary of front (selfie) camera video recording modes.
FORMAT: Same as rear_video_resolutions. Highest resolution first.
NORMALIZATION: Same UHD->4K, FHD->1080p rules apply.
AI LOGIC:
- Most flagship front cameras support 4K@30fps.
- Budget phones are typically limited to 1080p@30fps.
- Use for "Best selfie video" queries.';

COMMENT ON COLUMN mobile_specs.video_capabilities.slow_motion IS
'DEFINITION: Slow motion recording capabilities expressed as fps@resolution.
FORMAT: Multiple modes comma-separated. Example: "960fps@720p, 240fps@1080p".
CONSTRAINTS: NULL if the phone does not support dedicated slow-motion modes.
AI LOGIC:
- "960fps@720p" = High-speed slow-motion (Qualcomm ISP feature, premium phones).
- "240fps@1080p" = Standard slow-motion. Most mid-range phones.
- "120fps@1080p" = Basic slow-motion. Entry-level capability.
- Higher FPS = smoother slow-motion BUT at lower resolution.';

-- ── lookup_youtube_channels ───────────────────────────────────────

COMMENT ON COLUMN mobile_specs.lookup_youtube_channels.subscriber_count IS
'DEFINITION: Approximate subscriber count at time of last manual update. Not auto-synced.
UNIT: Integer count. Non-negative.
AI LOGIC:
- Used for channel authority tier classification only. Not real-time — treat as approximate.
- Rough tiers: >1M = Major channel, 100K-1M = Established, <100K = Niche/emerging.
- Do NOT use for live comparisons or exact ranking.';

-- ── youtube_videos ────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.youtube_videos.video_title IS
'DEFINITION: YouTube video title at time of ingestion into the database.
CONSTRAINTS: NOT NULL.
AI LOGIC:
- Primary text for display and keyword search in the Reviews tab.
- May drift from the live YouTube title if the creator edits it post-ingestion. Update periodically.';

COMMENT ON COLUMN mobile_specs.youtube_videos.video_description IS
'DEFINITION: Full YouTube video description at time of ingestion.
CONSTRAINTS: NULL if the creator uses no description or minimal text.
AI LOGIC: Internal use for content classification. Not displayed to end users.';

COMMENT ON COLUMN mobile_specs.youtube_videos.thumbnail_url IS
'DEFINITION: CDN URL of the video thumbnail image from the YouTube API.
FORMAT: Valid HTTPS URL. Typically ends in /maxresdefault.jpg or /hqdefault.jpg.
AI LOGIC: Pure UI display asset for the Reviews tab video cards. Do not analyze content.';

COMMENT ON COLUMN mobile_specs.youtube_videos.duration_seconds IS
'DEFINITION: Video duration in seconds at time of ingestion.
UNIT: Seconds (integer). Max 86400 (24h) enforced by check constraint.
EXAMPLES: 600 (10 min review), 1800 (30 min deep dive).
AI LOGIC:
- Used to filter out Shorts (<60s) and distinguish long-form reviews from quick takes.
- "Long-term review" classification requires duration >5 min AND published_date >3 months after launch.';

COMMENT ON COLUMN mobile_specs.youtube_videos.view_count IS
'DEFINITION: View count at time of ingestion (not live).
UNIT: Non-negative integer.
AI LOGIC:
- Used for default "Most Popular First" sort. NOT real-time — use as a relative indicator only.
- A video with 500K views at ingestion may have 2M now.';

COMMENT ON COLUMN mobile_specs.youtube_videos.like_count IS
'DEFINITION: Like count at time of ingestion (not live). NULL if creator disabled like counts.
UNIT: Non-negative integer.
AI LOGIC:
- Secondary quality signal. Like/view ratio can indicate audience satisfaction.
- Not a reliable sole ranking signal — entertainment content inflates likes artificially.';

COMMENT ON COLUMN mobile_specs.youtube_videos.display_order IS
'DEFINITION: Manual admin sort weight for the Reviews tab display order.
UNIT: Small integer (0-9999). Lower = displayed first.
CONSTRAINTS: Default 0 = no override (falls back to published_date DESC or view_count sort).
AI LOGIC:
- Set by admin to surface the most authoritative review at the top regardless of date.
- Example: A JerryRigEverything durability test should appear before a 3-year-old first-impressions video.';

COMMENT ON COLUMN mobile_specs.youtube_videos.is_approved IS
'DEFINITION: Admin moderation flag. Only approved videos are served to the public-facing UI.
DEFAULT: TRUE (auto-approve pipeline-sourced videos from trusted channels).
AI LOGIC:
- Set FALSE to soft-delete without removing the DB row (broken links, misleading content).
- Always filter WHERE is_approved = TRUE in all user-facing queries.';

COMMENT ON COLUMN mobile_specs.youtube_videos.added_by IS
'DEFINITION: Identifier of the admin account or pipeline that ingested this video.
EXAMPLES: "admin_jarvis", "pipeline_auto".
AI LOGIC: Audit trail only. Never exposed to end users.';

COMMENT ON COLUMN mobile_specs.youtube_videos.notes IS
'DEFINITION: Internal admin notes about this specific video entry.
EXAMPLES: "Best camera test available", "Hindi only", "Incorrect price mentioned — do not feature".
AI LOGIC: Internal context for admin workflow. Never displayed to end users.';

-- ── lookup description columns ────────────────────────────────────

COMMENT ON COLUMN mobile_specs.lookup_ai_features.description IS
'DEFINITION: Human-readable explanation of what this AI feature does and how it is triggered.
AI LOGIC: Admin reference and UI tooltips. Not indexed for user search.';

COMMENT ON COLUMN mobile_specs.lookup_bluetooth_versions.description IS
'DEFINITION: Key capabilities and protocol improvements introduced in this Bluetooth version.
EXAMPLE: "v5.3: LE Audio and Auracast multi-stream audio, improved connection stability".
AI LOGIC: Contextual reference. Higher version implies better efficiency, NOT better audio quality.';

COMMENT ON COLUMN mobile_specs.lookup_box_items.description IS
'DEFINITION: Clarification of what this accessory category includes and how to classify it.
AI LOGIC: Admin reference. For per-phone specifics (e.g. "68W GaN"), use item_specification in phone_box_contents.';

COMMENT ON COLUMN mobile_specs.lookup_camera_features.description IS
'DEFINITION: Technical explanation of the feature and its practical use case.
AI LOGIC: Used to disambiguate between similarly-named features and to resolve brand alias mapping.';

COMMENT ON COLUMN mobile_specs.lookup_glass_protection.description IS
'DEFINITION: Scratch resistance and drop protection characteristics of this glass type.
AI LOGIC: Use for "Most durable screen" queries by comparing version hierarchy (Victus 2 > Victus > GG6 > GG5).';

COMMENT ON COLUMN mobile_specs.lookup_image_types.description IS
'DEFINITION: What this image type captures and where it is rendered in the UI.
AI LOGIC: Controls which query fetches which images (Hero Image for search cards, Camera Feature for camera tab).';

COMMENT ON COLUMN mobile_specs.lookup_ip_ratings.description IS
'DEFINITION: Plain-language explanation of the protection level in human-readable form.
EXAMPLE: "Dust tight (IP6X) + water immersion up to 1.5m for 30 minutes (IPX8)".
AI LOGIC: Use for natural language summaries. Use dust_protection/water_protection integer columns for numeric filtering/sorting.';

COMMENT ON COLUMN mobile_specs.lookup_location_services.description IS
'DEFINITION: Coverage region, satellite operator, and frequency band for this positioning system.
EXAMPLE: "Navigation with Indian Constellation (ISRO) — 7 satellites, optimized for South Asia".
AI LOGIC: Critical for India-specific GPS queries. NavIC support is a high-value differentiator for government and navigation app users.';

COMMENT ON COLUMN mobile_specs.lookup_os_versions.description IS
'DEFINITION: Notable headline features and improvements introduced in this major OS release.
AI LOGIC: Use to answer "What is new in Android 15?" queries. Show this text in OS version tooltips on the product page.';

COMMENT ON COLUMN mobile_specs.lookup_screen_shapes.description IS
'DEFINITION: Physical description of the display curvature and edge treatment style.
AI LOGIC: Use to filter by user aesthetic preference. "Flat" phones are more compatible with screen protectors and cases.';

COMMENT ON COLUMN mobile_specs.lookup_security_features.description IS
'DEFINITION: What this security feature protects against and its hardware vs. software implementation level.
AI LOGIC:
- CRITICAL distinction: Hardware-backed security (Titan M2, Knox Vault, Secure Enclave) qualifies for banking/crypto recommendations.
- Software-only security (App Lock, Secure Folder) does NOT imply hardware isolation.';

COMMENT ON COLUMN mobile_specs.lookup_usb_features.description IS
'DEFINITION: What capability this USB feature enables and any hardware/standard prerequisites.
EXAMPLE: "DisplayPort: video output to external monitors. Requires USB 3.x or higher — does NOT work on USB 2.0 Type-C."
AI LOGIC: Do not assume USB-C implies any specific feature. Each capability must be explicitly linked in phone_usb_features.';

COMMENT ON COLUMN mobile_specs.lookup_usb_standards.description IS
'DEFINITION: Maximum data transfer speed and key characteristics of this USB standard.
EXAMPLE: "USB 2.0 (Type-C): 480 Mbps. No DisplayPort. The majority of mid-range and budget Type-C phones."
AI LOGIC:
- CRITICAL: USB Type-C connector does not equal USB 3.x speed. Many phones have Type-C but only USB 2.0 speeds.
- Always check usb_id in the connectivity table to determine actual transfer capability.';

COMMENT ON COLUMN mobile_specs.lookup_wifi_standards.description IS
'DEFINITION: Theoretical maximum throughput, supported frequency bands, and key protocol features.
EXAMPLE: "Wi-Fi 6 (802.11ax): up to 9.6 Gbps. 2.4GHz + 5GHz. Introduces OFDMA and TWT for dense networks."
AI LOGIC:
- Actual throughput is always significantly lower than theoretical maximum.
- Wi-Fi 6E adds the 6GHz band — requires BOTH the phone AND the router to support 6GHz.';

COMMENT ON COLUMN mobile_specs.lookup_wifi_technologies.description IS
'DEFINITION: Technical explanation of what this Wi-Fi sub-feature enables in practice.
EXAMPLE: "MLO (Multi-Link Operation): Wi-Fi 7 only. Aggregates 2.4GHz + 5GHz + 6GHz simultaneously."
AI LOGIC: Distinguish from the generation (in lookup_wifi_standards). Use to answer capability-specific queries like "Does this phone support Wi-Fi 7 MLO?".';
```

### Verification

```sql
-- Spot-check a few comments applied
SELECT obj_description(
    (SELECT oid FROM pg_attribute
     WHERE attrelid = 'mobile_specs.chipsets'::regclass AND attname = 'gpu_unit_count'),
    'pg_attribute'
);
-- Expected: non-null comment string
```

### Result

Applied 2026-05-07. All 35 column comments confirmed applied successfully.

### Rollback

No rollback needed — COMMENT statements are non-destructive. Prior comments were overwritten with enriched versions.

---

## Migration Order (Complete — Migrations 1–25)

| #   | Migration                                        | Applied     | Notes                            |
| --- | ------------------------------------------------ | ----------- | -------------------------------- |
| 1   | raw_transcript_ids (JSONB array)                 | Pre-2026-05 | ✅                               |
| 2   | validated_by constraint update                   | Pre-2026-05 | ✅                               |
| 3   | jsonl_path deprecation comment                   | Pre-2026-05 | ✅                               |
| 4   | is_superseded column + index                     | Pre-2026-05 | ✅                               |
| 5   | Partial unique index on phone_experiences        | Pre-2026-05 | ✅                               |
| 6   | chk_staging_status constraint update             | Pre-2026-05 | ✅                               |
| 7   | pipeline_runs table                              | Pre-2026-05 | ✅                               |
| 8   | Bug fixes (phone_experiences + spec_ext_runs)    | Pre-2026-05 | ✅                               |
| 9   | Drop uq_exp_transcript_category                  | Pre-2026-05 | ✅                               |
| 10  | UNIQUE constraint on lookup_value_staging        | Pre-2026-05 | ✅                               |
| 11  | UNIQUE constraint on missing_fields_log          | Pre-2026-05 | ✅                               |
| 12  | Update enrichment priorities for normalized_id=1 | 2026-05-01  | ✅                               |
| 13  | Create mobile_specs.video_capabilities           | 2026-05-01  | ✅                               |
| 14  | youtube_channels: channel_reliability_score      | 2026-05-03  | ✅ (via execute_sql)             |
| 15  | phone_experience_candidates table                | 2026-05-03  | ✅                               |
| 16  | experience_aggregation_runs table                | 2026-05-03  | ✅                               |
| 17  | phone_experiences: two-stage model columns       | 2026-05-03  | ✅                               |
| 18  | youtube_video_url_registry: video_type column    | 2026-05-03  | ✅                               |
| 19  | SIM config normalizer aliases                    | 2026-05-07  | ✅ Normalizer only — no DB SQL   |
| 20  | Drop gpu_architecture from chipsets              | 2026-05-07  | ✅ apply_migration               |
| 21  | Rename cpu_high_performance → \_cores            | 2026-05-07  | ✅ apply_migration               |
| 22  | Remove Wi-Fi Hotspot from lookup                 | 2026-05-07  | ✅ apply_migration               |
| 23  | Create performance_benchmarks table              | 2026-05-07  | ✅ INTEGER (not BIGINT per spec) |
| 24  | Add Quad PDAF to autofocus lookup                | 2026-05-07  | ✅ apply_migration               |
| 25  | Add missing column comments (35 columns)         | 2026-05-07  | ✅ apply_migration               |
| 26  | Rename body dimensions                           | 2026-05-08  | ✅ apply_migration               |

---

## Migration 26 — Rename Dimensions in `mobile_specs.body_features`

### Why

The `mobile_specs.body_features` table had 6 columns renamed in the DB to align with industry standard terminology.
No data has changed, only column names.

### SQL

```sql
-- ============================================================
-- STEP 1: Rename OLD height (which was actually thickness)
--         Must go first to free up the name before length→height
-- ============================================================
ALTER TABLE mobile_specs.body_features RENAME COLUMN height TO thickness;

-- ============================================================
-- STEP 2: Rename length → height
-- ============================================================
ALTER TABLE mobile_specs.body_features RENAME COLUMN length TO height;

-- ============================================================
-- STEP 3: Rename breadth → width
-- ============================================================
ALTER TABLE mobile_specs.body_features RENAME COLUMN breadth TO width;

-- ============================================================
-- STEP 4: Rename folded columns (same order — thickness first)
-- ============================================================
ALTER TABLE mobile_specs.body_features RENAME COLUMN height_folded   TO thickness_folded;
ALTER TABLE mobile_specs.body_features RENAME COLUMN length_folded   TO height_folded;
ALTER TABLE mobile_specs.body_features RENAME COLUMN breadth_folded  TO width_folded;

-- ============================================================
-- STEP 5a: Drop subscriber_count
-- ============================================================
ALTER TABLE mobile_specs.lookup_youtube_channels DROP COLUMN subscriber_count;

-- ============================================================
-- STEP 5b: Update column comments — body_features
-- ============================================================

COMMENT ON COLUMN mobile_specs.body_features.height IS
'DEFINITION: The tallest (vertical) dimension of the phone in its unfolded/standard state.
UNIT: Millimeters (mm). Stored as NUMERIC to support one decimal place (e.g., 162.8).
INDUSTRY CONVENTION: Always the largest of the three physical dimensions for a candybar phone. Reported first in manufacturer spec sheets as "Height × Width × Thickness".
AI LOGIC:
- Use for "tall phone" or "compact phone" queries. Phones ≤150 mm are considered compact; >165 mm is tall/large.
- For foldables, this stores the UNFOLDED height. The folded equivalent is in height_folded.
- Do NOT confuse with display size (diagonal inches), which is a separate column.
- Combine with width to assess overall form factor (e.g., tall-and-narrow vs short-and-wide).';

COMMENT ON COLUMN mobile_specs.body_features.width IS
'DEFINITION: The horizontal (side-to-side) dimension of the phone in its unfolded/standard state.
UNIT: Millimeters (mm). Stored as NUMERIC.
INDUSTRY CONVENTION: Always the second-largest of the three physical dimensions. Reported second in manufacturer spec sheets as "Height × Width × Thickness".
AI LOGIC:
- Critical for one-handed usability queries. Width ≤72 mm is thumb-reach-friendly for average hands; >77 mm is considered wide/hard to grip single-handed.
- For foldables, this stores the UNFOLDED width. The folded equivalent is in width_folded.
- Pair with height for aspect ratio estimation. Pair with thickness for overall bulk assessment.';

COMMENT ON COLUMN mobile_specs.body_features.thickness IS
'DEFINITION: The depth (front-to-back) dimension of the phone — how thin or thick it feels in hand and pocket.
UNIT: Millimeters (mm). Stored as NUMERIC. Measured at the thinnest flat point; camera bumps are excluded unless otherwise specified.
INDUSTRY CONVENTION: Always the smallest of the three physical dimensions. Reported third in manufacturer spec sheets as "Height × Width × Thickness". Colloquially called "thinness" when a brand markets a slim design.
AI LOGIC:
- Key signal for "slim phone" or "thin phone" queries. ≤7.5 mm = very slim flagship; 8–9 mm = average; >10 mm = bulky.
- For foldables, this stores the UNFOLDED (open flat) thickness. The folded equivalent is in thickness_folded, which is the more meaningful metric for pocket feel.
- Camera bump protrusion is NOT captured here — see other_features if notable.';

COMMENT ON COLUMN mobile_specs.body_features.height_folded IS
'DEFINITION: The vertical (tallest) dimension of the device in its fully folded/closed state.
UNIT: Millimeters (mm). Stored as NUMERIC.
CONSTRAINTS: NULL for all standard candybar phones. Populated ONLY for flip-style and book-style foldables.
INDUSTRY CONVENTION: Reported as the first dimension in the folded spec (e.g., "Folded: 85.1 × 71.9 × 15.1 mm").
AI LOGIC:
- For flip phones (e.g., Razr-style): folded height ≈ half the unfolded height, making it highly pocketable.
- For book-style foldables (e.g., Z Fold-style): folded height ≈ unfolded height; the width halves instead.
- Primary metric for answering "will this foldable fit in a jeans pocket?" — compare against candybar phones (~160 mm).
- Always present alongside thickness_folded for a complete pocket-feel picture.';

COMMENT ON COLUMN mobile_specs.body_features.width_folded IS
'DEFINITION: The horizontal (side-to-side) dimension of the device in its fully folded/closed state.
UNIT: Millimeters (mm). Stored as NUMERIC.
CONSTRAINTS: NULL for all standard phones.
INDUSTRY CONVENTION: Reported as the second dimension in the folded spec.
AI LOGIC:
- For book-style foldables: folded width ≈ half the unfolded width (~65–75 mm range), making it feel like a thick candybar phone when closed.
- For flip phones: folded width is the same as unfolded width (the fold axis is horizontal), so this mirrors the standard width column.
- Useful for assessing one-handed grip of a foldable in its closed/pocketable state.';

COMMENT ON COLUMN mobile_specs.body_features.thickness_folded IS
'DEFINITION: The depth (front-to-back) dimension of the device in its fully folded/closed state. This is the single most important dimension for assessing foldable pocketability and bulk.
UNIT: Millimeters (mm). Stored as NUMERIC.
CONSTRAINTS: NULL for all standard phones. Foldables are typically 1.8×–2.5× thicker when closed compared to their unfolded thickness.
INDUSTRY CONVENTION: Reported as the third dimension in the folded spec.
AI LOGIC:
- THE key differentiator when comparing a foldable against candybar phones for pocket comfort. >15 mm = noticeably bulky; 13–15 mm = acceptable trade-off; <13 mm = competitive with a thick standard phone.
- Always compare this against the thickness column of candybar alternatives in recommendation queries (e.g., "the Galaxy Z Flip folds to X mm, similar to carrying two credit cards stacked").
- When a user asks "is the foldable too thick for a pocket?", evaluate this column — NOT the unfolded thickness.';
```

### Result

Applied 2026-05-08. Verified successfully.

---

## Migration 27 — Rename `slow_motion` to `slow_motion_resolutions` in `mobile_specs.video_capabilities`

### Why

The column was renamed to `slow_motion_resolutions` to be more precise about the data it stores. The comment was also updated to explicitly instruct AI logic to separate standard video framerates from slow-motion capable framerates (>60fps). The column name change must precede the code changes so the commit orchestrator writes to the existing column.

### SQL

```sql
-- Rename slow_motion → slow_motion_resolutions
ALTER TABLE mobile_specs.video_capabilities
    RENAME COLUMN slow_motion TO slow_motion_resolutions;

-- Update the column comment
COMMENT ON COLUMN mobile_specs.video_capabilities.slow_motion_resolutions IS
'FORMAT: Comma-separated resolution@fps pairs where fps > 60 (slow-motion capable framerates only).
UNIT: Resolution label + fps. e.g. "1080p@120fps, 1080p@240fps", "4K@120fps, 1080p@240fps".
AI LOGIC:
- Only populate this field with framerates that exceed the normal video threshold (>60fps for most phones, >90fps for high-refresh flagships).
- Do NOT include standard video framerates here (24/30/60fps) — those belong in rear_video_resolutions or front_video_resolutions.
- Source sites often list all supported fps together: "1080p@24,30,60,120,240fps" — split them: 24/30/60 go to video_resolutions, 120/240 go here.
- If source only says "Slow Motion" with no fps value → null. Do not guess.
- Common values: "1080p@120fps" | "1080p@240fps" | "4K@120fps" | "720p@480fps"';
```

### Result

Applied 2026-05-10. Verified successfully.

---

## Migration 28 — Drop `jsonl_path` from `pipeline.experience_extraction_runs`

### Why

Legacy column from early design where Stage 1 output was going to be written to
Supabase Storage as JSONL files. The two-stage architecture writes Stage 1 candidates
directly to `phone_experience_candidates`. Never populated in production. Dead weight.

### SQL

```sql
ALTER TABLE pipeline.experience_extraction_runs DROP COLUMN IF EXISTS jsonl_path;
```

### Result

Applied 2026-05-11. Verified: 0 rows ✅

### Rollback

```sql
ALTER TABLE pipeline.experience_extraction_runs ADD COLUMN IF NOT EXISTS jsonl_path TEXT;
```

---

## Migration 29 — Update `pipeline.lookup_experience_categories` descriptions

### Why

All 16 category description columns updated with granular aspect lists that serve
as the authoritative reference for Stage 1 and Stage 2 prompt engineering. Each
description lists the exact sub-aspects that must be extracted separately and never
merged. This is the canonical source of truth for what constitutes a distinct
experience within each category.

### SQL

```sql
UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Gaming thermal: temperature specifically during sustained gaming sessions
- Charging thermal: heat generated during fast wired or wireless charging
- Sustained load thermal: heat during benchmarks, video export, CPU/GPU stress
- Daily use thermal: warmth during casual browsing, calls, streaming
- Throttling impact: whether heat causes measurable performance drops or frame rate loss'
WHERE category_name = 'Thermal';

UPDATE pipeline.lookup_experience_categories SET description =
'Camera is the most granular category. Each aspect below is a SEPARATE experience.
NEVER combine aspects even if one reviewer mentions multiple in one sentence.

Daylight photos:
- Daylight color science: natural/realistic vs processed/saturated/social-media-ready
- Daylight detail and sharpness: fine texture, crop quality, resolving power
- Daylight dynamic range and HDR: highlight recovery, shadow detail, HDR accuracy

Portrait mode:
- Portrait edge detection: accuracy on hair, glasses, complex outlines
- Portrait bokeh intensity: blur strength, falloff naturalness, artificial vs optical feel
- Portrait skin tone accuracy: warmth, realism, beautification/smoothing level

Low-light and night:
- Night photo quality: noise level, brightness, detail retention
- Night mode artifacts: oversharpening, halos, smearing, long-exposure blur
- Low-light indoor: performance in very dark artificial lighting specifically

Ultra-wide lens:
- Ultra-wide sharpness and distortion: edge sharpness, barrel distortion, field of view
- Ultra-wide color consistency: color match with main lens, shift in tone
- Ultra-wide low-light: softness, noise, usability in dim conditions

Selfie / front camera:
- Selfie detail and skin tone: clarity, natural vs beautified skin rendering
- Selfie portrait and edge detection: front camera bokeh and subject cutout quality

Video:
- Video stabilization: walking stability, handheld shake, action/movement
- Video color science: natural vs saturated, consistency across lenses
- Video exposure consistency: against backlight, mixed lighting, harsh sun
- Video audio quality: microphone pickup, wind noise rejection, clarity

Special features:
- Horizon lock: frame rotation stability during full phone rotation specifically
- Slow motion: quality, available fps options, resolution at high fps
- Macro: minimum focus distance, sharpness, detail at close range
- Zoom: optical quality at telephoto, digital degradation point
- Capture speed: shot-to-shot speed, shutter lag, burst capability, time between consecutive captures
- Camera app features: unique modes such as Tilt-Shift, Live Filters, Active Photos, AR Stickers'
WHERE category_name = 'Camera';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Screen-on time: total hours of active use per full charge
- Heavy use endurance: drain rate during gaming, camera, hotspot, or navigation
- Light use endurance: day-and-a-half or multi-day use on minimal load
- Background drain: battery loss during idle, overnight standby
- Battery degradation: long-term capacity retention (only from long-term reviews, 3+ months use)'
WHERE category_name = 'Battery Life';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Full charge time (0-100%): total duration from empty to full
- First-half charge speed (0-50%): practical top-up speed
- In-use charging speed: rate when phone is being actively used during charge
- Charger hardware quality: GaN construction, compact size, laptop compatibility, cable quality
- Wireless charging speed: wattage delivery and time (only if phone supports it)
- Reverse wireless charging: speed and real-world practicality (only if supported)'
WHERE category_name = 'Charging Speed';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Outdoor brightness and sunlight readability: visibility in direct sunlight, peak nits experience
- Color accuracy and vibrancy: natural/calibrated vs vivid/oversaturated rendering
- Smoothness and refresh rate feel: 120Hz/144Hz perceived fluidity, third-party app optimization
- Black depth and contrast: OLED deep blacks, shadow detail in dark content
- Wet touch functionality: touch response when fingers or screen are wet
- Accidental touch rejection: curved edge palm rejection, especially during gaming
- HDR content rendering: quality of Netflix, YouTube, or streaming HDR playback
- Always-on display: usefulness, information density, battery impact
- Eye comfort: blue light reduction, PWM flicker sensitivity for long viewing sessions'
WHERE category_name = 'Display';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- App launch speed: cold open times, first-launch vs warm-launch feel
- Multitasking and RAM management: app retention in background, reload frequency after switching
- UI smoothness and animations: jank, stutter, dropped frames during scrolling or transitions
- Storage read/write speed: app install time, file transfer, UFS optimization
- Fingerprint sensor speed and accuracy: unlock latency, wet finger performance, false rejection
- Face unlock speed and reliability: recognition speed in various lighting conditions
- Heavy workload handling: video export, large file processing, sustained multi-core tasks
- Micro-stutters under load: consistency degradation during prolonged heavy use'
WHERE category_name = 'Performance';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Loudness: maximum volume level and audibility at distance
- Clarity and distortion at max volume: crackling, muddiness, harshness at high volumes
- Bass response: low-end presence and depth
- Stereo separation and soundstage: width of left-right channel separation
- Dolby Atmos and spatial audio: immersive effect during movie or music playback
- Earpiece audio quality: clarity and volume during phone calls specifically
- 3.5mm headphone jack output: audio quality through wired headphones (only if jack present)
- Microphone quality: voice pickup clarity, background noise rejection, wind noise handling'
WHERE category_name = 'Audio';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- In-hand feel and grip: material texture, comfort, non-slip quality
- Weight and balance: heaviness perception, weight distribution in hand
- Thinness and slimness: how slim the phone feels compared to expectations
- Frame and back material quality: metal vs plastic vs vegan leather vs ceramic feel and finish
- Fingerprint and smudge attraction: how easily the finish picks up marks and how visible they are
- Structural rigidity: flex, creak, frame gap, overall solidity
- Drop survivability: real-world drop results from user testing (only in long-term reviews)
- Screen protector and case compatibility: curved edge difficulty, fit of included or third-party accessories'
WHERE category_name = 'Build Quality';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Bloatware: quantity of pre-installed apps, which can be uninstalled
- Ads in system apps: ads in weather, browser, gallery, or notifications
- UI design and cleanliness: visual clutter, layout quality, icon design
- Update policy: OS upgrade years promised, security patch frequency and consistency
- Unique and exclusive features: Ready For, Moto gestures, AI wallpapers, Peek Display
- Software reliability: crashes, random reboots, UI bugs over extended use
- Customization depth: themes, always-on display options, lock screen, home screen
- Notification and permission management: spam notifications, dismissibility, granular controls'
WHERE category_name = 'Software';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Frame rate in demanding titles: BGMI, COD, PUBG fps achieved and max settings supported
- Frame rate stability: drops, consistency over a 30-minute session
- Touch response and latency: gaming touch sampling rate, input lag feel
- Gaming thermal management: heat buildup and throttling specifically during gaming
- High FPS mode availability: whether 90fps or 120fps modes are unlocked in supported games
- Speaker vibration during gaming: tickling or uncomfortable haptic sensation from loud audio
- Game Mode features: performance boost toggle, notification suppression, latency mode'
WHERE category_name = 'Gaming';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Voice clarity over earpiece: audio quality of the received voice during calls
- Noise cancellation: background noise rejection on the microphone end
- VoLTE call quality: 4G HD voice call clarity and stability
- VoNR / Vo5G quality: voice over 5G experience, whether SIM stays on 5G during calls
- Loudspeaker call quality: volume and clarity when using speakerphone
- Signal reception and network holding: ability to hold signal in weak coverage areas indoors'
WHERE category_name = 'Call Quality';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Typing feedback: vibration feel when tapping keyboard keys
- Notification and call vibration: strength and detectability in pocket or on table
- Motor type and quality: linear motor vs basic rotary motor, X-axis vs Z-axis
- Precision and refinement: crisp, intentional feel vs generic buzzy vibration
- System UI haptics: button press feedback, slider interaction, system sound-haptic sync'
WHERE category_name = 'Haptics';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- 5G speed: real-world download and upload throughput on 5G networks
- 5G consistency and band stability: indoor 5G hold, band switching frequency
- Wi-Fi speed and range: 5GHz throughput, distance from router performance
- Wi-Fi stability: drop frequency, reconnection speed, sleep disconnect issues
- Bluetooth stability: audio dropout frequency, range, reconnection speed
- Bluetooth codec quality: LDAC, aptX, AAC — codec-specific audio quality over wireless
- USB connectivity: OTG performance, DisplayPort output, data transfer speed
- Mobile hotspot performance: speed delivered to connected devices, battery drain rate'
WHERE category_name = 'Connectivity';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- Charger quality and versatility: wattage accuracy, GaN construction, compact size, laptop compatibility
- Cable quality: material (braided vs rubber), length, connector durability
- Protective case / cover quality: material, fit, premium vs cheap feel
- Packaging quality and sustainability: eco-friendly materials, unboxing experience, premium feel
- Missing or absent accessories: what is NOT included that users expected (no charger, no earphones, no case)'
WHERE category_name = 'In the Box';

UPDATE pipeline.lookup_experience_categories SET description =
'Aspects to extract SEPARATELY — never combine across these:
- IP rating real-world performance: actual water and rain resistance in everyday use
- Drop survivability: screen, back glass, and frame damage outcomes from real drops
- Scratch resistance on screen: real-world scratches from keys, pocket debris
- Scratch and wear on back: finish degradation, coating wear, color fading over months
- Gorilla Glass or screen protection effectiveness: crack resistance from impact in actual use'
WHERE category_name = 'Durability';

UPDATE pipeline.lookup_experience_categories SET description =
'High-level holistic judgments only — use when reviewer is giving a summary verdict, not a specific feature observation.
Aspects to extract SEPARATELY — never combine across these:
- Value for money verdict: price-to-experience ratio judgment, whether worth buying at launch price
- Target audience fit: who the reviewer thinks the phone is best suited for (students, creators, gamers)
- Competitor comparison: specific named comparisons at the same price point
- Long-term ownership verdict: would the reviewer buy again or recommend after 3+ months of use
- Overall buy recommendation: final verdict — recommended, conditionally recommended, or not recommended'
WHERE category_name = 'Overall';
```

### Result

Applied 2026-05-11. All 16 descriptions populated ✅

### Rollback

```sql
UPDATE pipeline.lookup_experience_categories SET description = NULL;
```

---

## Migration 30 — Add ui_display_group column to lookup_camera_features

### Why

Add ui_display_group column to lookup_camera_features, nullable initially so existing rows are not blocked.

### SQL

```sql
ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN ui_display_group VARCHAR(50)
    CHECK (ui_display_group IN (
        'Core Photography Features',
        'Imaging Controls & Raw / Pro Features',
        'Zoom & Stabilization',
        'Location & Metadata',
        'Video Features'
    ));

CREATE INDEX idx_camera_features_ui_group
ON mobile_specs.lookup_camera_features(ui_display_group);

COMMENT ON COLUMN mobile_specs.lookup_camera_features.ui_display_group IS
'DEFINITION: The UI display group for user-facing camera feature rendering.
VALUES: Fixed set of 5 groups for the product page UI.
AI LOGIC: This is the only grouping shown to users. Internal taxonomy (category column) drives admin and filter queries; ui_display_group drives the product page UI.';
```

### Verification

```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'mobile_specs' AND table_name = 'lookup_camera_features' AND column_name = 'ui_display_group';
```

### Result

Applied on 2026-05-12. ✅

### Rollback

```sql
ALTER TABLE mobile_specs.lookup_camera_features DROP COLUMN ui_display_group;
```

---

## Migration 31 — Bulk-populate ui_display_group from category

### Why

Bulk-populate ui_display_group from existing category mappings.

### SQL

```sql
UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Video Features'
WHERE category IN ('Shooting Modes (Videography)', 'Audio Features', 'Video Format Features')
   OR feature_type = 'Videography';

UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Zoom & Stabilization'
WHERE category IN ('Zoom Capabilities', 'Stabilization', 'Autofocus System')
  AND ui_display_group IS NULL;

UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Imaging Controls & Raw / Pro Features'
WHERE category = 'Pro Mode/RAW/Manual'
  AND ui_display_group IS NULL;

UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Location & Metadata'
WHERE category = 'Metadata & Geotagging'
  AND ui_display_group IS NULL;

UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Core Photography Features'
WHERE ui_display_group IS NULL;
```

### Verification

```sql
SELECT ui_display_group, COUNT(*) FROM mobile_specs.lookup_camera_features GROUP BY ui_display_group;
```

### Result

Applied on 2026-05-12. ✅

### Rollback

```sql
UPDATE mobile_specs.lookup_camera_features SET ui_display_group = NULL;
```

---

## Migration 32 — Manual review of edge cases

### Why

Manual review and reassignment of specific rows because `AI Powered Features` and `Other Features` categories span multiple UI groups.

### SQL

```sql
-- AI features that are video-specific
UPDATE mobile_specs.lookup_camera_features SET ui_display_group = 'Video Features'
WHERE feature_name IN ('Video Boost', 'Auto Frame', 'Center Stage');

-- Multi-Capture: Dual Recording is video; the rest are photo.
UPDATE mobile_specs.lookup_camera_features SET ui_display_group = 'Video Features'
WHERE feature_name = 'Dual Recording';
```

### Verification

```sql
SELECT feature_name, ui_display_group FROM mobile_specs.lookup_camera_features WHERE feature_name IN ('Video Boost', 'Auto Frame', 'Center Stage', 'Dual Recording');
```

### Result

Applied on 2026-05-12. ✅

### Rollback

```sql
-- Manual rollback needed
```

---

## Migration 33 — Lock ui_display_group to NOT NULL

### Why

After Migrations 31 and 32, verify every row has a value, then lock to NOT NULL.

### SQL

```sql
ALTER TABLE mobile_specs.lookup_camera_features
ALTER COLUMN ui_display_group SET NOT NULL;
```

### Verification

```sql
SELECT column_name, is_nullable
FROM information_schema.columns
WHERE table_schema = 'mobile_specs' AND table_name = 'lookup_camera_features' AND column_name = 'ui_display_group';
```

### Result

Applied on 2026-05-12. ✅

### Rollback

```sql
ALTER TABLE mobile_specs.lookup_camera_features
ALTER COLUMN ui_display_group DROP NOT NULL;
```

---

## Migration 34 — Move brand-named canonical entries to lookup_feature_aliases

### Why

The original seed contains brand-specific marketing names in `lookup_camera_features` that violate the table's own governance rule. Move them to `lookup_feature_aliases` pointing to the correct canonical, then delete the brand-named rows from `lookup_camera_features`.

### SQL

```sql
-- Template — repeat per row in the table below
INSERT INTO mobile_specs.lookup_feature_aliases (feature_id, brand_alias, brand_id)
SELECT
    (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE feature_name = '<CANONICAL_NAME>'),
    '<BRAND_NAME>',
    (SELECT brand_id FROM public.brands WHERE brand_name = '<BRAND_NAME>')
WHERE EXISTS (SELECT 1 FROM mobile_specs.lookup_camera_features WHERE feature_name = '<BRAND_NAMED_CANONICAL>');

DELETE FROM mobile_specs.lookup_camera_features
WHERE feature_name = '<BRAND_NAMED_CANONICAL>';

/*
Reference list:
| Current canonical row | Move to alias for | Brand |
|---|---|---|
| `Nightography` (if present) | `Night Mode` | Samsung |
| `Super Steady` | `Active Video Stabilization` | Samsung |
| `ProRAW Capture` | `RAW Capture` | Apple |
| `Expert RAW` | `RAW Capture` | Samsung |
| `Apple Log` | `Log Video Recording` | Apple |
| `Cinematic Blur` | `Cinematic Mode` | Google |
| `Adaptive VDIS` | `Active Video Stabilization` | Samsung |
| `ZEISS Multifocal Portrait` | `Next-Gen Portraits` | Vivo |
*/
```

### Verification

```sql
SELECT * FROM mobile_specs.lookup_feature_aliases;
```

### Result

-- To be filled after manual verification

### Rollback

```sql
-- Manual rollback needed
```

---

## Migration 35 — Add resolution_target_table and new_row_data columns to lookup_value_staging

### Why

Support staging entries for `lookup_feature_aliases` and providing full metadata.

### SQL

```sql
ALTER TABLE pipeline.lookup_value_staging
ADD COLUMN resolution_target_table TEXT,
ADD COLUMN new_row_data JSONB;
```

### Verification

```sql
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'pipeline' AND table_name = 'lookup_value_staging' AND column_name IN ('resolution_target_table', 'new_row_data');
```

### Result

Applied on 2026-05-12. ✅

### Rollback

```sql
ALTER TABLE pipeline.lookup_value_staging
DROP COLUMN resolution_target_table,
DROP COLUMN new_row_data;
```

---

## Migration 36 — Update chk_staging_source constraint on lookup_value_staging

### Why

Extend the `source_stage` values to allow `'admin_split'` and `'admin_override'`.

### SQL

```sql
ALTER TABLE pipeline.lookup_value_staging
DROP CONSTRAINT IF EXISTS chk_staging_source;

ALTER TABLE pipeline.lookup_value_staging
ADD CONSTRAINT chk_staging_source CHECK (
    source_stage IN ('spec_extraction', 'normalization', 'enrichment', 'admin_override', 'admin_split')
);
```

### Verification

```sql
SELECT pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid = 'pipeline.lookup_value_staging'::regclass
  AND conname = 'chk_staging_source';
```

### Result

Applied on 2026-05-12. ✅

### Rollback

```sql
ALTER TABLE pipeline.lookup_value_staging
DROP CONSTRAINT IF EXISTS chk_staging_source;

ALTER TABLE pipeline.lookup_value_staging
ADD CONSTRAINT chk_staging_source CHECK (
    source_stage IN ('spec_extraction', 'normalization', 'enrichment')
);
```

---

## Migration 37 — Fix Stabilization category ui_display_group assignment

### Why

Migration 31's bulk-populate ran `feature_type = 'Videography'` as a sweep condition before the `category = 'Stabilization'` rule. Because the Stabilization category rule used `AND ui_display_group IS NULL`, all video-typed stabilization features were already stamped as `'Video Features'` and skipped by the Stabilization rule. Only photography-typed and both-typed stabilization features landed in `'Zoom & Stabilization'`.

This was wrong. All stabilization features — regardless of `feature_type` (Photography, Videography, or Both) — belong in `'Zoom & Stabilization'`. Stabilization is a hardware and computational capability, not a video-vs-photo concern. The user confirmed this explicitly by referencing the manually curated camera features reference sheet where all stabilization features (OIS, EIS, Horizon Lock, Fused Video Stabilization, Cinematic Pan Stabilization, Active Video Stabilization, etc.) are listed under the Zoom & Stabilization column.

Affected rows (all now corrected):

- Active Video Stabilization (Videography)
- Adaptive VDIS (Videography)
- Cinematic Pan Stabilization (Videography)
- Cinematic Video Stabilization (Videography)
- Fused Video Stabilization (Videography)
- Horizon Lock (Videography)
- Locked Video Stabilization (Videography)
- Super Steady (Videography)
- Time-Lapse with Stabilization (Videography)
- Ultra-Stabilized Video (Videography)
- Video Stabilization (Videography)

Zoom & Stabilization count: 20 → 31. Video Features count: 49 → 38. Total unchanged at 162.

**Governance rule going forward:** `category = 'Stabilization'` always maps to `ui_display_group = 'Zoom & Stabilization'`, unconditionally, regardless of `feature_type`. Any future stabilization rows must be assigned accordingly.

### SQL

```sql
-- Fix: ALL Stabilization category features belong in Zoom & Stabilization
-- regardless of feature_type (Photography / Videography / Both).
UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Zoom & Stabilization'
WHERE category = 'Stabilization';
```

### Verification

```sql
-- All stabilization rows should now be in Zoom & Stabilization
SELECT feature_name, feature_type, ui_display_group
FROM mobile_specs.lookup_camera_features
WHERE category = 'Stabilization'
ORDER BY feature_name;
-- Expected: all 15 rows show ui_display_group = 'Zoom & Stabilization'

-- No stabilization rows in Video Features
SELECT COUNT(*) FROM mobile_specs.lookup_camera_features
WHERE category = 'Stabilization' AND ui_display_group = 'Video Features';
-- Expected: 0

-- Updated group distribution
SELECT ui_display_group, COUNT(*) AS feature_count
FROM mobile_specs.lookup_camera_features
GROUP BY ui_display_group
ORDER BY ui_display_group;
-- Expected:
-- Core Photography Features:              78
-- Imaging Controls & Raw / Pro Features:  14
-- Location & Metadata:                     1
-- Video Features:                         38
-- Zoom & Stabilization:                   31
```

### Result

Applied 2026-05-12 via Supabase MCP (apply_migration). Verified: all 15 stabilization rows in Zoom & Stabilization, Video Features count 38, Zoom & Stabilization count 31. ✅

### Rollback

```sql
-- Revert stabilization rows back to Video Features (only those that were previously Videography type)
UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Video Features'
WHERE category = 'Stabilization'
  AND feature_type = 'Videography';
```

---

## Migration 38 — Fix Night Mode feature_type to 'Both'

### Why

Samsung's "Nightography" is a single marketing name that covers both low-light photography and low-light videography — it is not two separate features. The canonical `Night Mode` was originally seeded as `feature_type = 'Photography'`, which would have forced two alias rows in `lookup_feature_aliases` to map Nightography to both `Night Mode` and `Night Video Recording` — but the unique constraint `(brand_alias, brand_id)` only allows one alias row per brand per string, making that impossible without a constraint change.

The correct resolution is to change `Night Mode` to `feature_type = 'Both'`, reflecting that the capability spans photo and video. This matches the real-world behavior of low-light computational photography systems on all major brands — any phone with night photography typically also has night video support through the same pipeline. Samsung's `Nightography` then maps cleanly to a single alias row pointing to `Night Mode (Both)`.

**At render time:** `feature_type = 'Both'` with `ui_display_group = 'Core Photography Features'` signals the frontend to display this feature in both the photography and video sections of the camera features panel. This is consistent with how all other `feature_type = 'Both'` features are handled.

**`Night Video Recording` and `Night Sight Video`** remain as separate canonical entries for brands that have a distinct named video-only night mode (e.g. Google's Night Sight Video). They are not affected by this change.

### SQL

```sql
UPDATE mobile_specs.lookup_camera_features
SET feature_type = 'Both'
WHERE feature_name = 'Night Mode';
```

### Verification

```sql
SELECT feature_id, feature_name, feature_type, ui_display_group
FROM mobile_specs.lookup_camera_features
WHERE feature_name = 'Night Mode';
-- Expected: feature_type = 'Both', ui_display_group = 'Core Photography Features'
```

### Result

Applied 2026-05-12 via Supabase MCP (apply_migration). Verified: `feature_type = 'Both'` ✅

### Rollback

```sql
UPDATE mobile_specs.lookup_camera_features
SET feature_type = 'Photography'
WHERE feature_name = 'Night Mode';
```

---

## Migration 34 (Revised) — Move brand-named canonical entries to lookup_feature_aliases

### Why

The original seed inserted brand-specific marketing names directly into `lookup_camera_features`, violating the table's own governance rule ("DO NOT insert brand-specific marketing terms here"). These rows must be moved to `lookup_feature_aliases` pointing to the correct canonical feature, then deleted from `lookup_camera_features`.

**Revised scope — two entries excluded from original plan:**
`Adaptive VDIS` and `Super Steady` were originally listed for migration but are excluded here. Both are distinct Samsung stabilization modes that coexist on the same phone (e.g. Samsung S25 Ultra has both simultaneously — `Adaptive VDIS` is standard digital stabilization, `Super Steady` is the manual high-stabilization boost mode). They are genuinely distinct canonical features, not aliases for the same capability. They remain in `lookup_camera_features`.

**5 rows migrated:**

| Brand-named canonical (deleted) | Alias maps to canonical | Brand   |
| ------------------------------- | ----------------------- | ------- |
| `Apple Log`                     | `Log Video Recording`   | Apple   |
| `Cinematic Blur`                | `Cinematic Mode`        | Google  |
| `Expert RAW`                    | `RAW Capture`           | Samsung |
| `ProRAW Capture`                | `RAW Capture`           | Apple   |
| `ZEISS Multifocal Portrait`     | `Next-Gen Portraits`    | Vivo    |

### SQL

```sql
-- ── Apple Log → Log Video Recording (Apple) ─────────────────────────────
INSERT INTO mobile_specs.lookup_feature_aliases (feature_id, brand_alias, brand_id)
SELECT
    (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Log Video Recording'),
    'Apple Log',
    (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple')
WHERE EXISTS (SELECT 1 FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Apple Log');

DELETE FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Apple Log';

-- ── Cinematic Blur → Cinematic Mode (Google) ────────────────────────────
INSERT INTO mobile_specs.lookup_feature_aliases (feature_id, brand_alias, brand_id)
SELECT
    (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Cinematic Mode'),
    'Cinematic Blur',
    (SELECT brand_id FROM public.brands WHERE brand_name = 'Google')
WHERE EXISTS (SELECT 1 FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Cinematic Blur');

DELETE FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Cinematic Blur';

-- ── Expert RAW → RAW Capture (Samsung) ──────────────────────────────────
INSERT INTO mobile_specs.lookup_feature_aliases (feature_id, brand_alias, brand_id)
SELECT
    (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE feature_name = 'RAW Capture'),
    'Expert RAW',
    (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')
WHERE EXISTS (SELECT 1 FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Expert RAW');

DELETE FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Expert RAW';

-- ── ProRAW Capture → RAW Capture (Apple) ────────────────────────────────
INSERT INTO mobile_specs.lookup_feature_aliases (feature_id, brand_alias, brand_id)
SELECT
    (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE feature_name = 'RAW Capture'),
    'ProRAW Capture',
    (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple')
WHERE EXISTS (SELECT 1 FROM mobile_specs.lookup_camera_features WHERE feature_name = 'ProRAW Capture');

DELETE FROM mobile_specs.lookup_camera_features WHERE feature_name = 'ProRAW Capture';

-- ── ZEISS Multifocal Portrait → Next-Gen Portraits (Vivo) ───────────────
INSERT INTO mobile_specs.lookup_feature_aliases (feature_id, brand_alias, brand_id)
SELECT
    (SELECT feature_id FROM mobile_specs.lookup_camera_features WHERE feature_name = 'Next-Gen Portraits'),
    'ZEISS Multifocal Portrait',
    (SELECT brand_id FROM public.brands WHERE brand_name = 'Vivo')
WHERE EXISTS (SELECT 1 FROM mobile_specs.lookup_camera_features WHERE feature_name = 'ZEISS Multifocal Portrait');

DELETE FROM mobile_specs.lookup_camera_features WHERE feature_name = 'ZEISS Multifocal Portrait';
```

### Verification

```sql
-- All 5 alias rows inserted correctly
SELECT a.alias_id, a.brand_alias, b.brand_name, f.feature_name AS canonical
FROM mobile_specs.lookup_feature_aliases a
JOIN public.brands b ON b.brand_id = a.brand_id
JOIN mobile_specs.lookup_camera_features f ON f.feature_id = a.feature_id
ORDER BY a.alias_id;
-- Expected: 5 rows — Apple Log→Log Video Recording, Cinematic Blur→Cinematic Mode,
--           Expert RAW→RAW Capture, ProRAW Capture→RAW Capture,
--           ZEISS Multifocal Portrait→Next-Gen Portraits

-- All 5 brand-named rows deleted from canonical table
SELECT COUNT(*) FROM mobile_specs.lookup_camera_features
WHERE feature_name IN (
    'Apple Log', 'Cinematic Blur', 'Expert RAW',
    'ProRAW Capture', 'ZEISS Multifocal Portrait'
);
-- Expected: 0

-- Adaptive VDIS and Super Steady still present as canonicals
SELECT feature_id, feature_name, feature_type, ui_display_group
FROM mobile_specs.lookup_camera_features
WHERE feature_name IN ('Adaptive VDIS', 'Super Steady');
-- Expected: 2 rows, both Videography, both Zoom & Stabilization

-- Total canonical feature count
SELECT COUNT(*) FROM mobile_specs.lookup_camera_features;
-- Expected: 157 (was 162, minus 5 deleted brand-named rows)
```

### Result

Applied 2026-05-12 via Supabase MCP (apply_migration). All 5 alias rows inserted. All 5 brand-named canonicals deleted. Adaptive VDIS and Super Steady confirmed present as canonicals. Total count 157. ✅

### Rollback

```sql
-- Re-insert the 5 deleted canonical rows
INSERT INTO mobile_specs.lookup_camera_features (feature_name, category, subcategory, feature_type, is_ai_powered, ui_display_group)
VALUES
    ('Apple Log',              'Pro Mode/RAW/Manual',        'Video Log',   'Videography', FALSE, 'Video Features'),
    ('Cinematic Blur',         'Shooting Modes (Videography)','Cinematic',  'Videography', TRUE,  'Video Features'),
    ('Expert RAW',             'Pro Mode/RAW/Manual',        'RAW Format',  'Photography', FALSE, 'Imaging Controls & Raw / Pro Features'),
    ('ProRAW Capture',         'Pro Mode/RAW/Manual',        'RAW Format',  'Photography', FALSE, 'Imaging Controls & Raw / Pro Features'),
    ('ZEISS Multifocal Portrait','AI Powered Features',      'Advanced Portrait','Photography',TRUE,'Core Photography Features');

-- Delete the 5 alias rows
DELETE FROM mobile_specs.lookup_feature_aliases
WHERE brand_alias IN ('Apple Log', 'Cinematic Blur', 'Expert RAW', 'ProRAW Capture', 'ZEISS Multifocal Portrait');
```

---

## Migration 41 — Create `pipeline.lookup_price_tiers`

### Why

Tier classification (Ultra Flagship / Flagship / Premium / Midrange / Budget / Entry Level) governs three downstream things:

1. Whether a field is gap-analyzed at all (e.g. wireless charging is only enrichment-eligible above Midrange).
2. The maximum enrichment cost cap per phone.
3. Threshold semantics for "less than N features" rules.

Putting tier thresholds in a DB table instead of Python constants means:

- When Rs25,000 stops being "Budget" in 2027, admin updates one row instead of deploying code.
- Admin UI can render the same tier labels users would see — single source of truth.
- Per-tier enrichment caps live next to the tier definition, not scattered across enrichment logic.

**Schema rationale:**

- `min_inr` and `max_inr` are inclusive non-overlapping (phone at exactly `min_inr` falls into THIS tier).
- `max_inr` is nullable only for the top tier (Ultra Flagship — no upper bound).
- `enrichment_cap` is the discretionary cap excluding mandatory queries (SAR head, SAR body, launch price).
- `sort_order` lets admin UI render tiers from cheapest to most expensive. 1 = highest tier, 6 = lowest.

### SQL

```sql
CREATE TABLE pipeline.lookup_price_tiers (
    tier_id              SERIAL PRIMARY KEY,
    tier_name            TEXT NOT NULL UNIQUE,
    min_inr              INTEGER NOT NULL,
    max_inr              INTEGER,
    enrichment_cap       INTEGER NOT NULL,
    sort_order           INTEGER NOT NULL UNIQUE,
    description          TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_price_tiers_range
        CHECK (max_inr IS NULL OR max_inr >= min_inr),
    CONSTRAINT chk_enrichment_cap_positive
        CHECK (enrichment_cap > 0)
);

COMMENT ON TABLE pipeline.lookup_price_tiers IS
'Price-tier definitions for gap analyzer and enrichment. The base variant launch_price
(variants.is_base_variant = true) of a phone determines its tier. enrichment_cap is the
discretionary enrichment query budget excluding mandatory queries (SAR head/body,
launch price verification). Ranges are inclusive non-overlapping: phone at exactly
min_inr falls into THIS tier, not the one below.';

COMMENT ON COLUMN pipeline.lookup_price_tiers.enrichment_cap IS
'Maximum number of discretionary Gemini grounded search queries for phones in this tier.
Mandatory queries (SAR head, SAR body, launch price verification) are NOT counted.
At Rs2.70/query, the cap translates directly to a per-phone enrichment cost ceiling.';

COMMENT ON COLUMN pipeline.lookup_price_tiers.sort_order IS
'1 = highest tier (Ultra Flagship), 6 = lowest (Entry Level). Gap analyzer compares
the phone tier sort_order against the field policy min_tier_id sort_order to decide
inclusion: phone tier sort_order <= field min_tier sort_order means enrich.';

INSERT INTO pipeline.lookup_price_tiers
    (tier_name, min_inr, max_inr, enrichment_cap, sort_order, description)
VALUES
    ('Ultra Flagship',  120001, NULL,   35, 1,
     'iPhone Pro Max, Galaxy S Ultra, Pixel Pro Fold range. All discretionary specs enriched.'),
    ('Flagship',        80001,  120000, 30, 2,
     'Standard flagship tier. iPhone Pro, Galaxy S+, Pixel Pro.'),
    ('Premium',         50001,  80000,  25, 3,
     'Flagship killer / premium midrange. OnePlus, iQOO, Realme GT, Nothing Phone.'),
    ('Midrange',        25001,  50000,  25, 4,
     'Bulk of Indian smartphone market. Redmi Note Pro, Motorola Edge series, Samsung A5x.'),
    ('Budget',          15001,  25000,  20, 5,
     'Entry-mainstream. Redmi Note base, Realme C-series mid, Samsung M-series.'),
    ('Entry Level',     5000,   15000,  10, 6,
     'Affordable / entry segment. Most enrichment skipped per gap_enrichment_policy.');
```

### Verification

```sql
SELECT tier_name, min_inr, max_inr, enrichment_cap, sort_order
FROM pipeline.lookup_price_tiers
ORDER BY sort_order;
-- Expected: 6 rows, non-overlapping ranges, Entry Level lowest, Ultra Flagship top
```

### Result

Applied 2026-05-13 via Supabase MCP (apply_migration). Verified: 6 rows, correct ranges, correct sort order. ✅

### Rollback

```sql
DROP TABLE pipeline.lookup_price_tiers;
```

---

## Migration 42 — Create `pipeline.gap_enrichment_policy`

### Why

The gap analyzer currently uses a flat `FIELD_PRIORITY_MAP` in `field_mapping.py` (values: `high` / `medium` / `skip`). The v2 logic needs four extensions to that map:

1. **Tier-gated enrichment** — some fields are only enriched if the phone is at or above a tier.
2. **Threshold-based gating** — some array fields are only enriched if their current length is below a threshold.
3. **Flag-only fields** — never enriched, but surfaced in `missing_fields_log` so admin sees they need manual filling (bands if missed).
4. **Comma-split string fields** — `battery_and_charging_features` is a free-text string, not an FK array; threshold counting splits on commas.

Putting this in a DB table makes the policy admin-editable and avoids 50+ lines of `if/elif` chains in `gap_analyzer.py`.

**Two new ENUM types created:**

- `pipeline.enrichment_policy_kind`: `enrich`, `enrich_always`, `flag_only`, `skip`
- `pipeline.threshold_op_kind`: `lt`, `lte`, `eq`, `is_null`

**Constraint notes:**

- `chk_tier_only_for_enrich`: requires `min_tier_id IS NOT NULL` only for `policy='enrich'` rows. `enrich_always`, `flag_only`, and `skip` rows may have `min_tier_id = NULL` — constraint correctly allows this.
- `chk_threshold_consistency`: `threshold_count` and `threshold_op` must both be set or both be NULL.

**Seed: 47 rows** — 13 skip, 4 flag_only, 4 enrich_always, 26 enrich (tier-gated).

### SQL

```sql
CREATE TYPE pipeline.enrichment_policy_kind AS ENUM (
    'enrich',
    'enrich_always',
    'flag_only',
    'skip'
);

CREATE TYPE pipeline.threshold_op_kind AS ENUM (
    'lt',
    'lte',
    'eq',
    'is_null'
);

CREATE TABLE pipeline.gap_enrichment_policy (
    policy_id             SERIAL PRIMARY KEY,
    field_path            TEXT NOT NULL UNIQUE,
    policy                pipeline.enrichment_policy_kind NOT NULL,
    min_tier_id           INTEGER REFERENCES pipeline.lookup_price_tiers(tier_id),
    threshold_count       INTEGER,
    threshold_op          pipeline.threshold_op_kind,
    comma_split           BOOLEAN NOT NULL DEFAULT FALSE,
    preferred_site_hint   TEXT,
    enrichment_query_template TEXT,
    notes                 TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_threshold_consistency CHECK (
        (threshold_count IS NULL AND threshold_op IS NULL) OR
        (threshold_count IS NOT NULL AND threshold_op IS NOT NULL)
    ),
    CONSTRAINT chk_tier_only_for_enrich CHECK (
        policy != 'enrich' OR min_tier_id IS NOT NULL
    )
);

INSERT INTO pipeline.gap_enrichment_policy
    (field_path, policy, min_tier_id, threshold_count, threshold_op, comma_split, preferred_site_hint, notes)
VALUES
    -- ─── SKIP (never enriched, never logged) ─────────────────────────────────
    ('chipset.gpu_name',                       'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection in normalizer Step 4'),
    ('chipset.cpu_architecture',               'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.fabrication_node',               'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.cpu_efficiency_cores',           'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.cpu_performance_cores',          'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.cpu_high_performance_cores',     'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.npu_tops',                       'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection (or null + manual fill for new chipsets)'),
    ('chipset.npu_details',                    'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.gpu_unit_type',                  'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.gpu_unit_count',                 'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.number_of_cores',                'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('displays[*].colour_depth',               'skip', NULL, NULL, NULL, FALSE, NULL,
     'Cheaper to fill manually in Admin UI than ₹2.70 per Gemini call'),
    ('audio.audio_codecs',                     'skip', NULL, NULL, NULL, FALSE, NULL,
     'devicespecifications.com always lists codecs in Run A; missing case fills manually'),

    -- ─── FLAG-ONLY (logged but never enriched) ───────────────────────────────
    ('network.bands_2g', 'flag_only', NULL, NULL, NULL, FALSE, 'oem-india',
     'Run A reliably extracts bands; flag admin if missed'),
    ('network.bands_3g', 'flag_only', NULL, NULL, NULL, FALSE, 'oem-india', NULL),
    ('network.bands_4g', 'flag_only', NULL, NULL, NULL, FALSE, 'oem-india', NULL),
    ('network.bands_5g', 'flag_only', NULL, NULL, NULL, FALSE, 'oem-india', NULL),

    -- ─── ENRICH_ALWAYS (mandatory pre/post — not in gap flow, recorded for reference) ─
    ('variants[*].launch_price',     'enrich_always', NULL, NULL, NULL, FALSE, 'flipkart.com|amazon.in',
     'Pre-normalizer launch price enrichment; verified per-variant'),
    ('certifications.sar_head',      'enrich_always', NULL, NULL, NULL, FALSE, 'tec.fptc.gov.in',
     'India 0mm SAR, mandatory regardless of tier'),
    ('certifications.sar_body',      'enrich_always', NULL, NULL, NULL, FALSE, 'tec.fptc.gov.in',
     'India 0mm SAR, mandatory regardless of tier'),
    ('chipset.chipset_name',         'enrich_always', NULL, NULL, NULL, FALSE, 'gsmarena.com',
     'Conditional: only runs if extracted_json.chipset.chipset_name is null'),

    -- ─── ENRICH — tier-gated (in gap flow, capped) ──────────────────────────
    -- Chipset clock speeds: ALL tiers (phone-specific, can''t be cached)
    ('chipset.cpu_clock_speed', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'qualcomm.com|mediatek.com',
     'Phone-specific (OEM binning). Combined with GPU clock in one query.'),
    ('chipset.gpu_clock_speed', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'qualcomm.com|mediatek.com',
     'Phone-specific. Combined with CPU clock in same query.'),

    -- Camera sensor names: ALL tiers (Macro/Depth excluded by enrichment logic, not by policy)
    ('camera_lenses[*].sensor_model', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Per-lens, per-phone. Excludes Macro + Depth (handled by enrichment orchestrator).'),

    -- Camera per-lens detail specs (premium niche specs)
    ('camera_lenses[*].aperture', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Mid+ phones reliably publish aperture'),
    ('camera_lenses[*].focal_length', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Specialty info, Premium+ buyers only'),
    ('camera_lenses[*].stabilization', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Important spec for mid+ phones'),
    ('camera_lenses[*].sensor_size_denominator', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Niche spec, Premium+ only'),
    ('camera_lenses[*].pixel_size', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Niche spec, Premium+ only'),
    ('camera_lenses[*].fov', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Specialty spec for ultra-wide; Premium+ only'),

    -- Display brightness + PWM (universal health-relevance)
    ('displays[*].pwm_frequency', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Health-relevant spec for all users'),
    ('displays[*].brightness_hbm', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Outdoor visibility, every user cares'),
    ('displays[*].brightness_peak', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Outdoor visibility, every user cares'),

    -- Display features (array, threshold lt 3)
    ('displays[*].display_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     3, 'lt', FALSE, 'gsmarena.com',
     'Enrich only if fewer than 3 features extracted'),

    -- USB features (array, threshold lt 2)
    ('connectivity.usb_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     2, 'lt', FALSE, 'gsmarena.com',
     'Universal info; enrich if fewer than 2 features'),

    -- Security features (array, threshold lt 2, Budget+)
    ('os_and_security.security_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     2, 'lt', FALSE, 'gsmarena.com',
     'Mid+ phones have varied security suites'),

    -- Battery type (universal: Li-Po / Li-ion / SiC)
    ('charging.battery_type', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Li-Po vs Li-ion vs SiC matters for resale value'),

    -- Battery and charging features (comma-split string, threshold lt 2, Budget+)
    ('charging.battery_and_charging_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     2, 'lt', TRUE, 'gsmarena.com',
     'Comma-separated string field — count by splitting on commas'),

    -- Wireless charging cascade — MIDRANGE min_tier (NOT Premium).
    -- Step 8.7 already defaults wireless_charging=False for phones <₹30,000.
    -- Phones ≥₹30,000 (i.e. upper Midrange + Premium + above) leave it null,
    -- and gap analyzer must enrich them. Setting min_tier=Midrange ensures
    -- a ₹35,000 phone is not lost between the Step 8.7 default and the policy.
    ('charging.wireless_charging', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'oem-india',
     'Step 8.7 defaults to False for <₹30k. Phones ≥₹30k (upper Midrange+) reach this policy.'),
    ('charging.wireless_charging_power', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'oem-india',
     'Only enriched when wireless_charging=True (cascade handled by orchestrator)'),
    ('charging.reverse_wireless_charging', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'oem-india',
     'Only enriched when wireless_charging=True'),
    ('charging.reverse_wireless_charging_power', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'oem-india',
     'Only enriched when reverse_wireless_charging=True'),

    -- Certifications (Budget+)
    ('certifications.ip_ratings', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Important from Budget+ tier'),
    ('certifications.audio_certifications', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Dolby Atmos etc. — Budget+ phones often have these'),
    ('certifications.video_certifications', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'HDR10/Dolby Vision recording — Premium+ flagships'),

    -- Widevine level — defensive backup; Step 4 pre-fill (v1) handles 99% of cases.
    -- This row catches any phone where pre-fill was skipped (e.g. widevine_support=False
    -- with widevine_level still null, or pre-fill logic was overridden manually).
    ('certifications.widevine_level', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Defensive: Step 4 pre-fill defaults to L1 — this catches edge cases where pre-fill was skipped'),

    -- Extra features (array, threshold lt 4, Budget+)
    ('extra_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     4, 'lt', FALSE, 'gsmarena.com',
     'Mid+ phones have richer feature lists; enrich if fewer than 4');
```

### Verification

```sql
SELECT policy, COUNT(*) as count
FROM pipeline.gap_enrichment_policy
GROUP BY policy ORDER BY policy;
-- Expected: enrich=26, enrich_always=4, flag_only=4, skip=13

SELECT COUNT(*) as total FROM pipeline.gap_enrichment_policy;
-- Expected: 47
```

### Result

Applied 2026-05-13 via Supabase MCP (apply_migration). Verified: 47 rows — enrich=26, enrich_always=4, flag_only=4, skip=13. ✅

### Rollback

```sql
DROP TABLE pipeline.gap_enrichment_policy;
DROP TYPE pipeline.enrichment_policy_kind;
DROP TYPE pipeline.threshold_op_kind;
```

---

## Migration 43 — Add pipeline flags to `pipeline.normalized_spec_json`

### Why

Four new per-phone columns needed on `normalized_spec_json`:

1. **`new_chipset_detected BOOLEAN`** — set TRUE by the chipset DB-injection branch in normalizer Step 4 when a chipset name resolves but no row exists in `mobile_specs.chipsets`. Admin UI surfaces this flag so admin can add the chipset row; a normalizer re-run then injects detail fields automatically.

2. **`chipset_name_enriched BOOLEAN`** — set TRUE when the pre-normalizer Gemini enrichment had to run to find the chipset name (most common on Samsung India, where OEM site never lists the SoC). Useful for tracking extraction quality over time.

3. **`tier_id INTEGER`** — cached tier classification (FK to `lookup_price_tiers`) computed once during gap analysis from `variants[is_base_variant=true].launch_price`. Caching avoids recomputing on every read; NULL until gap analysis runs.

4. **`price_verified_at TIMESTAMPTZ`** — timestamp of last successful launch price verification via Gemini grounded search. NULL means price has never been verified. Used by `_needs_price_enrichment()` to skip re-verification on routine normalizer re-runs (saves Rs2.70 per skip).

Alternative considered: separate `pipeline.phone_pipeline_flags` table. Rejected — 1:1 with `normalized_spec_json`, adding a join table for every phone is unnecessary I/O.

### SQL

```sql
ALTER TABLE pipeline.normalized_spec_json
    ADD COLUMN new_chipset_detected   BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN chipset_name_enriched  BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN tier_id                INTEGER REFERENCES pipeline.lookup_price_tiers(tier_id),
    ADD COLUMN price_verified_at      TIMESTAMPTZ;

COMMENT ON COLUMN pipeline.normalized_spec_json.new_chipset_detected IS
'TRUE when the chipset name was successfully resolved but no row exists in
mobile_specs.chipsets. Indicates admin must add the chipset row, after which
a normalizer re-run injects detail fields automatically.';

COMMENT ON COLUMN pipeline.normalized_spec_json.chipset_name_enriched IS
'TRUE when chipset.chipset_name was filled by the pre-normalizer Gemini enrichment pass
(typically for Samsung phones, where the OEM India site does not list the SoC).';

COMMENT ON COLUMN pipeline.normalized_spec_json.tier_id IS
'Cached price tier (from lookup_price_tiers) based on the base variant launch_price.
Populated by gap_analyzer at runtime. NULL until gap analysis runs.';

COMMENT ON COLUMN pipeline.normalized_spec_json.price_verified_at IS
'Timestamp of last successful launch price verification via Gemini grounded search.
NULL means price has never been verified. Set by pre_normalizer_enrichment on
successful price enrichment. Used by _needs_price_enrichment() to skip re-verification
on routine normalizer re-runs (saves Rs2.70 per skipped run).';
```

### Verification

```sql
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'normalized_spec_json'
  AND column_name IN ('new_chipset_detected', 'chipset_name_enriched', 'tier_id', 'price_verified_at')
ORDER BY column_name;
-- Expected: 4 rows with correct types and defaults
```

### Result

Applied 2026-05-13 via Supabase MCP (apply_migration). Verified: 4 columns — `chipset_name_enriched` (boolean, NOT NULL, default false), `new_chipset_detected` (boolean, NOT NULL, default false), `price_verified_at` (timestamptz, nullable), `tier_id` (integer, nullable). ✅

### Rollback

```sql
ALTER TABLE pipeline.normalized_spec_json
    DROP COLUMN new_chipset_detected,
    DROP COLUMN chipset_name_enriched,
    DROP COLUMN tier_id,
    DROP COLUMN price_verified_at;
```

---

## Migration 44 — Add `is_flag_only` to `pipeline.missing_fields_log`

### Why

The gap analyzer's new `flag_only` policy (from Migration 42) logs certain fields for admin visibility without ever enriching them — bands_2g/3g/4g/5g are the primary cases (Run A extracts them 99%+ reliably after strict prompt rules; missing cases are faster to fix manually than to spend Rs2.70 on a Gemini query).

When enrichment_orchestrator reads `missing_fields_log`, it must know to skip these rows. The cleanest signal is a boolean column on the log row itself, so enrichment can `WHERE is_flag_only = FALSE` before claiming work.

### SQL

```sql
ALTER TABLE pipeline.missing_fields_log
    ADD COLUMN is_flag_only BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN pipeline.missing_fields_log.is_flag_only IS
'TRUE when the gap was logged for admin visibility only -- enrichment must skip these.
Per pipeline.gap_enrichment_policy, fields like bands_2g/3g/4g/5g are flag_only because
Run A reliably extracts them (99%+) and the 1% missing case is faster to fix manually
than to spend Rs2.70 on a Gemini query.';
```

### Verification

```sql
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'missing_fields_log'
  AND column_name = 'is_flag_only';
-- Expected: 1 row, data_type=boolean, is_nullable=NO, column_default=false
```

### Result

Applied 2026-05-13 via Supabase MCP (apply_migration). Verified: column present, boolean, NOT NULL, default false. ✅

### Rollback

```sql
ALTER TABLE pipeline.missing_fields_log DROP COLUMN is_flag_only;
```

---

## Migration 45 — Rename CPU core columns in `mobile_specs.chipsets`

### Why

The three CPU core tier fields used confusing names that were internal implementation labels rather than meaningful tier descriptions. The new names directly communicate the role of each cluster:

| Old name                     | New name                           | Tier                                        |
| ---------------------------- | ---------------------------------- | ------------------------------------------- |
| `cpu_high_performance_cores` | `cpu_ultra_high_performance_cores` | Prime/X-series cores (highest clock, burst) |
| `cpu_performance_cores`      | `cpu_high_performance_cores`       | Mid-tier cluster (tri-cluster designs only) |
| `cpu_efficiency_cores`       | `cpu_efficiency_cores`             | Low-power cluster (unchanged)               |

The old naming was especially confusing for tri-cluster designs: having both a "high_performance" and "performance" field with no clear hierarchy made admin entry error-prone. The new naming — ultra_high > high > efficiency — is self-explanatory and matches industry terminology (Prime core > Performance core > Efficiency core).

`pipeline.gap_enrichment_policy` field_path values also updated in the same transaction to keep the policy table consistent with column names.

### SQL

```sql
ALTER TABLE mobile_specs.chipsets
    RENAME COLUMN cpu_high_performance_cores TO cpu_ultra_high_performance_cores;

ALTER TABLE mobile_specs.chipsets
    RENAME COLUMN cpu_performance_cores TO cpu_high_performance_cores;

COMMENT ON COLUMN mobile_specs.chipsets.cpu_ultra_high_performance_cores IS
'DEFINITION: Configuration of the highest-clock Prime CPU cluster (Cortex-X series, Oryon Phoenix L, Apple P-cores).
EXAMPLE: "2x4.32 GHz Oryon V2 Phoenix L" | "1x3.30 GHz Cortex-X4" | "2x4.04 GHz (Apple P-core)".
CONSTRAINTS: Always populated for any chipset with known CPU data.
AI LOGIC:
- Cortex-X series, Oryon Phoenix L, Apple P-cores, Samsung Mongoose/Exynos M = this field.
- For All-Big designs (Dimensity 9300/9400, Oryon): cpu_efficiency_cores = null.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_high_performance_cores IS
'DEFINITION: Mid-tier balanced CPU cluster. ONLY for tri-cluster SoC designs.
EXAMPLE: "6x3.53 GHz Oryon V2 Phoenix M" | "3x3.15 GHz Cortex-A720" | "4x3.62 GHz Cortex-X4".
CONSTRAINTS: NULL for all standard dual-cluster (big.LITTLE) chipsets.
AI LOGIC:
- Dimensity 9300: 4x Cortex-A720 go here (no efficiency cores).
- Dimensity 9400: 3x Cortex-X4 go here.
- Oryon (Snapdragon 8 Elite): 6x Phoenix M go here (no efficiency cores).';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_efficiency_cores IS
'DEFINITION: Low-power Efficiency CPU cluster.
EXAMPLE: "4x1.95 GHz Cortex-A55" | "4x2.27 GHz Cortex-A520" | "4x2.42 GHz (Apple E-core)".
CONSTRAINTS: NULL for All-Big designs (Dimensity 9300, Dimensity 9400, Snapdragon 8 Elite/Gen5).
AI LOGIC: For All-Big designs, set NULL — never force a big core into this field.';

-- Also update gap_enrichment_policy field_path values
UPDATE pipeline.gap_enrichment_policy
SET field_path = 'chipset.cpu_ultra_high_performance_cores'
WHERE field_path = 'chipset.cpu_high_performance_cores';

UPDATE pipeline.gap_enrichment_policy
SET field_path = 'chipset.cpu_high_performance_cores'
WHERE field_path = 'chipset.cpu_performance_cores';
```

### Verification

```sql
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'mobile_specs' AND table_name = 'chipsets'
AND column_name LIKE 'cpu_%' ORDER BY column_name;
-- Expected: cpu_architecture, cpu_clock_speed, cpu_efficiency_cores,
--           cpu_high_performance_cores, cpu_ultra_high_performance_cores

SELECT field_path, policy FROM pipeline.gap_enrichment_policy
WHERE field_path LIKE 'chipset.cpu_%' ORDER BY field_path;
-- Expected: cpu_architecture(skip), cpu_clock_speed(enrich),
--           cpu_efficiency_cores(skip), cpu_high_performance_cores(skip),
--           cpu_ultra_high_performance_cores(skip)
```

### Result

Applied 2026-05-14 via Supabase MCP (apply*migration + execute_sql for gap_enrichment_policy update). Verified: 5 cpu*\* columns correct, 5 gap_enrichment_policy rows correct. ✅

### Rollback

```sql
-- Rollback gap_enrichment_policy first
UPDATE pipeline.gap_enrichment_policy
SET field_path = 'chipset.cpu_performance_cores'
WHERE field_path = 'chipset.cpu_high_performance_cores';

UPDATE pipeline.gap_enrichment_policy
SET field_path = 'chipset.cpu_high_performance_cores'
WHERE field_path = 'chipset.cpu_ultra_high_performance_cores';

-- Then rollback columns
ALTER TABLE mobile_specs.chipsets
    RENAME COLUMN cpu_high_performance_cores TO cpu_performance_cores;

ALTER TABLE mobile_specs.chipsets
    RENAME COLUMN cpu_ultra_high_performance_cores TO cpu_high_performance_cores;
```

---

## Migration 39 — Add new front camera lens type rows to `mobile_specs.lookup_lens_types`

### Why

Foldable and flip phones have physically distinct selfie cameras — one on the outer/cover display and one on the inner/main display. Book-fold phones like the Galaxy Z Fold series also sometimes have a secondary selfie camera on the same display face (e.g. Xiaomi 14 CiVi dual punch-hole). The existing single `"Front"` value cannot distinguish between these cases, causing data loss during extraction: the LLM cannot know which camera is the cover selfie and which is the inner selfie if they must both share the same `lens_type`.

Three new values added:

- `Front (Cover Display)` — outer/cover panel selfie on a flip or book-fold.
- `Front (Inner Display)` — inner/main panel selfie on a book-fold.
- `Front (Secondary)` — second selfie camera on the same display face (e.g. dual punch-hole arrangement).

Standard single-front-camera phones continue to use `"Front"` unchanged.

### SQL

```sql
INSERT INTO mobile_specs.lookup_lens_types (lens_type, description)
VALUES
  ('Front (Cover Display)',
   'Selfie camera mounted on the outer/cover display of a flip or book-fold phone. Physical position (center, punch-hole etc.) stored in camera_lens_specs.front_camera_position_id.'),
  ('Front (Inner Display)',
   'Selfie camera on the inner/main display of a book-fold phone. Separate from the cover display camera. Position stored in camera_lens_specs.front_camera_position_id.'),
  ('Front (Secondary)',
   'Second selfie camera on the same display face, side-by-side with the primary front camera. Example: Xiaomi 14 CiVi dual punch-hole. Position stored in camera_lens_specs.front_camera_position_id.')
ON CONFLICT DO NOTHING;
```

### Verification

```sql
SELECT lens_type FROM mobile_specs.lookup_lens_types ORDER BY lens_type;
-- Expected: 10 rows including the 3 new types
```

### Result

Applied 2026-05-14 via Supabase MCP (apply_migration). 3 rows inserted. ✅

### Rollback

```sql
DELETE FROM mobile_specs.lookup_lens_types
WHERE lens_type IN ('Front (Cover Display)', 'Front (Inner Display)', 'Front (Secondary)');
```

---

## Migration 39b — Extend `mobile_specs.lookup_front_camera_position` with missing position values

### Why

The original seed for `lookup_front_camera_position` only covered the most common positions (`Center`, `Left`, `Right`, `Top Bezel`). Modern phones — especially flagship and foldable devices — use several additional physical arrangements that cannot be accurately described with these values:

- **Popup** — motorised cameras used on older flagships (OnePlus 7 Pro, OPPO Reno series).
- **Under Display** — under-display cameras becoming more common on foldables (Galaxy Z Fold 6 inner).
- **Notch** — traditional notch still used on mid-range and older phones.
- **Pill/Island** — pill-shaped cutout (Dynamic Island on Apple, pill on some Android flagships).
- **Dual Punch-hole** — side-by-side cutouts on the same display face (Samsung Galaxy S23 Ultra front bar, Xiaomi 14 CiVi).

Without these values, the normalizer would stage every non-standard selfie position as an unknown value, producing unnecessary enrichment noise.

### SQL

```sql
INSERT INTO mobile_specs.lookup_front_camera_position (position_name, description)
VALUES
  ('Popup',          'Motorised pop-up selfie camera that retracts into the body'),
  ('Under Display',  'Camera hidden behind the display panel; visible only when active'),
  ('Notch',          'Traditional notch cutout at top center of the display'),
  ('Pill/Island',    'Pill-shaped cutout or Dynamic Island style'),
  ('Dual Punch-hole','Two side-by-side punch-hole cutouts on the same display face')
ON CONFLICT DO NOTHING;
```

### Verification

```sql
SELECT position_name FROM mobile_specs.lookup_front_camera_position ORDER BY position_name;
```

### Result

Applied 2026-05-14 via Supabase MCP (apply_migration). 5 rows inserted. ✅

### Rollback

```sql
DELETE FROM mobile_specs.lookup_front_camera_position
WHERE position_name IN ('Popup', 'Under Display', 'Notch', 'Pill/Island', 'Dual Punch-hole');
```

---

## Migration 40 — Add `front_camera_position_id` column to `mobile_specs.camera_lens_specs`

### Why

`camera_overview.front_camera_position_id` stores the position of the **primary** front camera as a convenience denormalization. For standard single-front-camera phones this is sufficient. However, foldable and dual-front-camera phones need per-lens position storage:

- A Galaxy Z Fold has `Front (Cover Display)` at `Center` **and** `Front (Inner Display)` at `Center` (under-display) — two different display panels, two different position rows.
- A Xiaomi 14 CiVi has two `Front (Secondary)` lenses on the same panel — each with its own position (e.g. `Left` and `Right`).

Storing position on `camera_lens_specs` directly (instead of only on `camera_overview`) gives the LLM the correct granular field to populate per-lens, and lets the frontend render the exact selfie arrangement of any foldable without joins.

`NULL` for all rear-facing lenses (`Main`, `Ultra-wide`, `Telephoto`, `Periscope`, `Macro`, `Depth`) is enforced by convention and documented in the column comment.

### SQL

```sql
ALTER TABLE mobile_specs.camera_lens_specs
ADD COLUMN IF NOT EXISTS front_camera_position_id INTEGER
    REFERENCES mobile_specs.lookup_front_camera_position(camera_position_id)
    ON DELETE SET NULL
    ON UPDATE CASCADE;

COMMENT ON COLUMN mobile_specs.camera_lens_specs.front_camera_position_id IS
'DEFINITION: Physical position of this specific front-facing lens on the display face.
CONSTRAINTS: NULL for all rear-facing lenses (Main, Ultra-wide, Telephoto, Periscope, Macro, Depth).
  Only populated when lens_type is any Front* variant.
VALUES: Center, Left, Right, Top Bezel, Popup, Under Display, Notch, Pill/Island, Dual Punch-hole.
AI LOGIC:
- For standard phones: always Center or Top Bezel.
- For foldables with Front (Cover Display) + Front (Inner Display): each lens gets its own position.
- camera_overview.front_camera_position_id is kept as a convenience denorm for the PRIMARY
  front camera only. For multi-front-camera phones use this per-lens column instead.';
```

### Verification

```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'mobile_specs'
  AND table_name = 'camera_lens_specs'
  AND column_name = 'front_camera_position_id';
-- Expected: 1 row, integer, nullable
```

### Result

Applied 2026-05-14 via Supabase MCP (apply_migration). Column present, nullable integer with FK to `lookup_front_camera_position`. ✅

### Rollback

```sql
ALTER TABLE mobile_specs.camera_lens_specs
DROP COLUMN IF EXISTS front_camera_position_id;
```

---

## Migration 46 — charging voltage/amperage lookup helper

### Why

Added an RPC to look up known voltage/amperage values based on brand, technology, and wattage, so that the pipeline can reliably inject these when missing but standard and wattage are known.

### SQL

```sql
-- Migration 46: charging voltage/amperage lookup helper
CREATE OR REPLACE FUNCTION mobile_specs.get_charging_specs_by_brand_tech_wattage(
    p_brand      TEXT,
    p_technology TEXT,
    p_power      INTEGER
)
RETURNS TABLE(charging_voltage NUMERIC, charging_ampere NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
    SELECT cs.charging_voltage,
           cs.charging_ampere
    FROM   mobile_specs.charging_specs cs
    JOIN   mobile_specs.lookup_proprietary_charging lpc
               ON cs.proprietary_charging_id = lpc.proprietary_id
    JOIN   mobile_specs.phones pi
               ON cs.model_id = pi.model_id
    JOIN   public.brands b
               ON pi.brand_id = b.brand_id
    WHERE  b.brand_name          = p_brand
      AND  lpc.technology_name   = p_technology
      AND  cs.charging_power     = p_power
      AND  cs.charging_voltage   IS NOT NULL
      AND  cs.charging_ampere    IS NOT NULL
    LIMIT  1;
$$;
```

### Result

Applied 2026-05-15 via Supabase MCP (apply_migration). Verified successfully. ✅

### Rollback

```sql
DROP FUNCTION IF EXISTS mobile_specs.get_charging_specs_by_brand_tech_wattage(TEXT, TEXT, INTEGER);
```

---

## Migration 47: Seed Gap Enrichment Policy for RAM Frequency and Virtual RAM Size

**Objective**: Seed the `gap_enrichment_policy` table to trigger automatic enrichment of `ram_frequency` and `virtual_ram_size` during gap analysis.

### SQL

```sql
INSERT INTO pipeline.gap_enrichment_policy
    (field_path, policy, min_tier_id, threshold_count, threshold_op, comma_split, preferred_site_hint, notes)
VALUES
    ('variants[*].ram_frequency', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Enrich RAM frequency for Midrange+ phones'),

    ('variants[*].virtual_ram_size', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'oem-india',
     'Enrich virtual RAM size if virtual_ram_availability is True');
```

### Result

Applied 2026-05-15 via Supabase MCP (execute_sql). Verified successfully. ✅

### Rollback

```sql
DELETE FROM pipeline.gap_enrichment_policy
WHERE field_path IN ('variants[*].ram_frequency', 'variants[*].virtual_ram_size');
```

---

## Migration 48: Add Protective Cover to lookup_box_items

### Why

Motorola's box contents list uses the exact wording "Protective Cover". No matching row existed in `mobile_specs.lookup_box_items`, so normalization always sent it to staging and `in_the_box` was missing this item. The `_BOX_ITEM_ALIASES` map in `normalizer.py` maps the LLM variant `"protective cover"` → `"Phone Case"`, but Motorola's canonical box wording is "Protective Cover" as a distinct item that should exist in the lookup table.

### SQL

```sql
-- Migration 48: Add Protective Cover to lookup_box_items
INSERT INTO mobile_specs.lookup_box_items (item_name, category, description)
VALUES ('Protective Cover', 'Protective Accessories', 'Protective cover included in box')
ON CONFLICT DO NOTHING;
```

### Result

Applied 2026-05-16 via Supabase MCP (apply_migration). ✅

### Rollback

````sql
DELETE FROM mobile_specs.lookup_box_items WHERE item_name = 'Protective Cover';
```sql
DELETE FROM mobile_specs.lookup_box_items WHERE item_name = 'Protective Cover';
````

---

## Migration 49: Move CPU/GPU Clock Speeds from Chipsets to Phones

### Why

Clock speeds vary per phone even when the chipset is the same — OEMs bin chipsets differently (e.g., Samsung vs Xiaomi both using Snapdragon 8 Gen 3 but at different peak clock speeds). Storing clock speeds on `mobile_specs.chipsets` conflates chipset-level and phone-level facts. Moving them to `mobile_specs.phones` gives correct per-phone granularity.

### SQL

```sql
-- Migration 49: Move CPU/GPU clock speeds from chipsets to phones
ALTER TABLE mobile_specs.phones
  ADD COLUMN cpu_clock_speed numeric NULL,
  ADD COLUMN gpu_clock_speed numeric NULL;

-- Drop from chipsets — they're not chipset-level facts
ALTER TABLE mobile_specs.chipsets
  DROP COLUMN cpu_clock_speed,
  DROP COLUMN gpu_clock_speed;
```

### Code Changes

- `normalizer.py`: `_CHIPSET_CANONICAL_COLS` no longer includes clock speeds; removed the clock-speed re-injection block.
- `commit_orchestrator.py`: removed clock speed writes from `cs_row` (chipset); added `_copy_if_present` block to write them into `phone_row` instead.
- `extraction_schema_run_a.py`: removed `cpu_clock_speed` and `gpu_clock_speed` from `ChipsetData` and `SimpleChipsetData`.
- `spec_template.yaml`: removed clock speed keys from chipset block.
- `extraction_run_a.py`: updated Rule 5b (chipset extract) and Rule 5d (clock speed handling) to reflect phone-level destination.
- `field_mapping.py`: added `chipset.cpu_clock_speed` and `chipset.gpu_clock_speed` as `skip` in `FIELD_PRIORITY_MAP`.

### Result

Applied 2026-05-16 via Supabase MCP (apply_migration). ✅

### Rollback

```sql
ALTER TABLE mobile_specs.chipsets
  ADD COLUMN cpu_clock_speed numeric NULL,
  ADD COLUMN gpu_clock_speed numeric NULL;

ALTER TABLE mobile_specs.phones
  DROP COLUMN cpu_clock_speed,
  DROP COLUMN gpu_clock_speed;
```

---

## Migration 50: Replace gpu_unit_type + gpu_unit_count with gpu_cores

### Why

`gpu_unit_type` (e.g., "Slices") and `gpu_unit_count` (e.g., 6) are hierarchical grouping metadata that varies in naming convention by GPU vendor. A single `gpu_cores` integer (total shader cores / execution units) is the canonical metric used for cross-architecture comparison and is what spec databases reliably report.

### SQL

```sql
-- Migration 50: Replace gpu_unit_type + gpu_unit_count with single gpu_cores column
ALTER TABLE mobile_specs.chipsets
  DROP COLUMN gpu_unit_type,
  DROP COLUMN gpu_unit_count;

ALTER TABLE mobile_specs.chipsets
  ADD COLUMN gpu_cores smallint NULL;
```

### Code Changes

- `normalizer.py`: `_CHIPSET_CANONICAL_COLS` replaces `gpu_unit_count`/`gpu_unit_type` with `gpu_cores`.
- `commit_orchestrator.py`: chipset `_copy_if_present` now maps `gpu_cores` instead of the two deprecated fields.
- `extraction_schema_run_a.py`: `ChipsetData` and `SimpleChipsetData` updated to use `gpu_cores: Optional[ExtractedInt]`.
- `spec_template.yaml`: chipset block now shows `gpu_cores: null`.
- `extraction_run_a.py`: Rule 5b updated to list `gpu_cores` as null-leave field.
- `field_mapping.py`: added `chipset.gpu_cores: "skip"` to `FIELD_PRIORITY_MAP`.

### Gap Policy

```sql
INSERT INTO pipeline.gap_enrichment_policy
    (field_path, policy, min_tier_id, notes)
VALUES
    ('chipset.gpu_cores', 'skip', NULL, 'gpu_cores is canonical chipset data — admin enters directly')
ON CONFLICT (field_path) DO UPDATE SET policy = EXCLUDED.policy, notes = EXCLUDED.notes;
```

### Result

Applied 2026-05-16 via Supabase MCP (apply_migration). ✅

### Rollback

```sql
ALTER TABLE mobile_specs.chipsets
  DROP COLUMN gpu_cores;

ALTER TABLE mobile_specs.chipsets
  ADD COLUMN gpu_unit_type varchar(50) NULL,
  ADD COLUMN gpu_unit_count smallint NULL;
```

---

## Migration 51: Seed Satellite/NTN Bands in lookup_network_bands

### Why

Modern flagship devices (e.g., Samsung Galaxy S25 series) support NTN (Non-Terrestrial Network) satellite connectivity. New 3GPP NR bands n253–n256 and generic NTN support need to be in the lookup table so the pipeline can normalize and commit them. The `bands_satellite` array field was added to the pipeline schema to carry these values separately from 4G/5G cellular bands.

### SQL

```sql
-- Step 1: Extend network_type column to accommodate "Satellite" (was varchar(5))
ALTER TABLE mobile_specs.lookup_network_bands
  ALTER COLUMN network_type TYPE varchar(20);

-- Step 2: Allow duplex_mode to be NULL (NTN bands don't always have a defined duplex mode)
ALTER TABLE mobile_specs.lookup_network_bands
  ALTER COLUMN duplex_mode DROP NOT NULL;

-- Step 3: Seed satellite and NTN bands
INSERT INTO mobile_specs.lookup_network_bands
  (band_name, network_type, duplex_mode, frequency_mhz, frequency_category, description)
VALUES
  ('n253',      'Satellite', 'FDD',  1492, 'L-Band',  'NTN Band n253 — L-band (1492–1517 MHz), used for satellite IoT/NTN'),
  ('n254',      'Satellite', 'FDD',  1525, 'L-Band',  'NTN Band n254 — L-band downlink (1525–1559 MHz)'),
  ('n255',      'Satellite', 'FDD',  1626, 'L-Band',  'NTN Band n255 — L-band uplink (1626.5–1660.5 MHz)'),
  ('n256',      'Satellite', 'FDD',  1980, 'S-Band',  'NTN Band n256 — S-band (1980–2010 / 2170–2200 MHz)'),
  ('NB-IoT 23', 'Satellite', NULL,   NULL, 'L-Band',  '3GPP Band 23 NB-IoT over NTN — narrowband satellite IoT'),
  ('NTN',       'Satellite', NULL,   NULL, NULL,       'Generic Non-Terrestrial Network support (unspecified band)')
ON CONFLICT (band_name) DO NOTHING;
```

### Code Changes

- `extraction_schema_run_a.py`: `NetworkData` and `SimpleNetworkData` gain `bands_satellite: Optional[List[str]]`.
- `spec_template.yaml`: network block gains `bands_satellite: []`.
- `field_mapping.py`: `ARRAY_FK_MAP` gains `network.bands_satellite → mobile_specs.lookup_network_bands.band_name`; `FIELD_PRIORITY_MAP` gains `network.bands_satellite: "skip"`.
- `commit_orchestrator.py`: satellite bands are resolved and inserted via the same `insert_network_band` junction function with the same `seen_band_ids` dedup guard.
- `extraction_run_a.py`: new extraction rule added for `SATELLITE BANDS (bands_satellite)` with allowed values and format requirements.

### Gap Policy

```sql
INSERT INTO pipeline.gap_enrichment_policy
    (field_path, policy, min_tier_id, preferred_site_hint, notes)
VALUES
    ('network.bands_satellite', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name = 'Flagship'),
     'gsmarena.com',
     'Enrich satellite band support for Flagship+ phones that may support NTN')
ON CONFLICT (field_path) DO UPDATE
  SET policy = EXCLUDED.policy, min_tier_id = EXCLUDED.min_tier_id,
      preferred_site_hint = EXCLUDED.preferred_site_hint, notes = EXCLUDED.notes;
```

### Result

Applied 2026-05-16 via Supabase MCP (apply_migration + execute_sql). 6 rows inserted. ✅

### Rollback

```sql
DELETE FROM mobile_specs.lookup_network_bands
WHERE band_name IN ('n253', 'n254', 'n255', 'n256', 'NB-IoT 23', 'NTN');

-- Note: network_type column widening and duplex_mode nullability change are safe to leave.
```

---

## Migration 52 — Reconstruct `mobile_specs.lookup_camera_features`: rename columns, expand to 9 UI groups / 18 ontology categories, lock CHECK constraints

### Why

Four changes bundled into one reconstruction:

1. **Column renames** — `feature_name` → `canonical` (accurately reflects its role as the brand-agnostic umbrella), `category` → `ontology_category` (distinguishes it from the UI grouping column).
2. **UI Display Group expansion** — from 5 values (Migrations 30–33) to 9 fixed values. New groups: Camera Assistance, AI Features, Special Effects & Filters, Hardware Features.
3. **Ontology Category lock** — new CHECK constraint on `ontology_category` restricting it to 18 fixed values. Replaces the unconstrained old `category` column. Prevents the rogue-insert corruption that produced feature_ids 164–193 with invalid category values ("Photo", "Selfie", "Video").
4. **Full data wipe** — the 187 rows in the table included corrupted rows (164–193), architectural violations (brand marketing names as canonicals), and seed data that doesn't conform to the new 5-layer ontology. Starting clean. `lookup_feature_aliases` wiped too (FKs depend on feature_ids). `phone_camera_features` was already empty.

Column order is intentional — Supabase pushes new columns to the end, so the DROP/ADD sequence is the only way to achieve the correct logical order without recreating the full table.

### SQL — Sequential (run each step separately in Supabase SQL Editor)

**Step 0 — Wipe data (safe: phone_camera_features is empty)**

```sql
TRUNCATE mobile_specs.lookup_feature_aliases RESTART IDENTITY CASCADE;
TRUNCATE mobile_specs.lookup_camera_features RESTART IDENTITY CASCADE;
-- Verify
SELECT 'lookup_camera_features' AS tbl, COUNT(*) FROM mobile_specs.lookup_camera_features
UNION ALL SELECT 'lookup_feature_aliases', COUNT(*) FROM mobile_specs.lookup_feature_aliases
UNION ALL SELECT 'phone_camera_features',  COUNT(*) FROM mobile_specs.phone_camera_features;
-- Expected: all 0
```

**Step 1 — Drop `feature_name`, add `canonical`**

```sql
-- Dropping feature_name also drops its UNIQUE constraint automatically
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN feature_name;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN canonical VARCHAR(100) NOT NULL UNIQUE;

COMMENT ON COLUMN mobile_specs.lookup_camera_features.canonical IS
'LAYER 4 OF TREE: The brand-agnostic technical descriptor — the umbrella concept that all brand aliases point to.
EXAMPLE: "Night Photography" is the canonical for Samsung "Nightography", Google "Night Sight", Apple "Night Mode", Motorola "Night Vision".
RULES: Generic technical descriptor only — never a brand marketing name. Title Case. No trademark symbols. Max 100 chars.
UNIQUENESS: Globally unique across the entire table — one row per distinct camera concept.';
```

**Step 2 — Drop `category`, add `ontology_category`**

```sql
-- Dropping category also drops any CHECK constraint on it automatically
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN category;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN ontology_category VARCHAR(60) NOT NULL
CONSTRAINT lookup_camera_features_ontology_category_check
CHECK (ontology_category IN (
    'Shooting Modes (Photography)',
    'Shooting Modes (Videography)',
    'Hardware Features',
    'Zoom Capabilities',
    'Stabilization',
    'Autofocus System',
    'Pro Mode/RAW/Manual',
    'HDR & Computational',
    'Audio Features',
    'High Resolution',
    'AI Powered Features',
    'Special Effects & Filters',
    'Multi-Capture',
    'Metadata & Geotagging',
    'Document Capture',
    'Other Features/Miscellaneous',
    'Video Format Features',
    'Camera Gestures'
));

COMMENT ON COLUMN mobile_specs.lookup_camera_features.ontology_category IS
'LAYER 2 OF TREE: Internal technical taxonomy — 18 fixed values enforced by CHECK constraint.
PURPOSE: Admin browsing, filtering, and pipeline logic. Independent of ui_display_group.
MANY-TO-MANY WITH UI: HDR & Computational and AI Powered Features deliberately span multiple UI groups — ui_display_group on each row determines where that specific feature appears.
ADDING NEW VALUES: Requires a new migration to update the CHECK constraint. Do not insert ad-hoc strings.';
```

**Step 3 — Drop `subcategory`, re-add `subcategory`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN subcategory;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN subcategory VARCHAR(60) NOT NULL;

COMMENT ON COLUMN mobile_specs.lookup_camera_features.subcategory IS
'LAYER 3 OF TREE: Fine-grained grouping cluster within the ontology category. Groups related canonicals under a shared concept.
EXAMPLE: subcategory "Low Light" groups Night Photography, Long Exposure, Astrophotography under ontology Shooting Modes (Photography).
EXAMPLE: subcategory "Macro" groups Macro Photography, Super Macro, Ultra Wide Macro, Tele Macro.
NOT NULL: Every canonical must belong to a named cluster. Ask "what type of X is this?" — the answer is the subcategory.
NOT the same as the canonical: subcategory is the cluster label; canonical is the specific concept within it.';
```

**Step 4 — Drop `ui_display_group`, re-add `ui_display_group` (expanded to 9 values)**

```sql
-- Dropping also drops the old 5-value CHECK constraint automatically
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN ui_display_group;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN ui_display_group VARCHAR(60) NOT NULL
CONSTRAINT lookup_camera_features_ui_display_group_check
CHECK (ui_display_group IN (
    'Core Photography Features',
    'Imaging Controls & Raw / Pro Features',
    'Zoom & Stabilization',
    'Location & Metadata',
    'Video Features',
    'Camera Assistance',
    'AI Features',
    'Special Effects & Filters',
    'Hardware Features'
));

COMMENT ON COLUMN mobile_specs.lookup_camera_features.ui_display_group IS
'LAYER 1 OF TREE (top level, user-facing): The section header shown on the product page UI.
VALUES: 9 fixed values enforced by CHECK constraint. Expanded from 5 in this migration.
NEW GROUPS ADDED: Camera Assistance (real-time capture helpers), AI Features (post-capture AI editing), Special Effects & Filters (promoted from ontology), Hardware Features (optical/hardware properties).
ADDING NEW VALUES: Requires a new migration + frontend UI update. Do not insert ad-hoc strings.';
```

**Step 5 — Drop `description`, re-add `description`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN description;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN description TEXT;

COMMENT ON COLUMN mobile_specs.lookup_camera_features.description IS
'1–2 sentence brand-agnostic technical definition of the canonical feature.
FORMAT: Plain technical language — not marketing copy. Example: "Long-exposure low-light capture mode that combines multiple frames for reduced noise and brighter shadows."
NULLABLE: Allowed but strongly recommended for all new entries. Used by admin review and by LLM query understanding.';
```

**Step 6 — Drop `feature_type`, re-add `feature_type`**

```sql
-- Dropping also drops its CHECK constraint automatically
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN feature_type;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN feature_type VARCHAR(20) NOT NULL
CONSTRAINT lookup_camera_features_feature_type_check
CHECK (feature_type IN ('Photography', 'Videography', 'Both'));

COMMENT ON COLUMN mobile_specs.lookup_camera_features.feature_type IS
'Cross-cutting medium flag — independent of ontology_category.
VALUES: "Photography" (photo-only), "Videography" (video-only), "Both" (applies to both, or ambiguous).
EXAMPLE: OIS is "Both". Slow Motion Video is "Videography". Portrait Mode is "Photography".
USE: Enables cross-category queries: "show me all video AI features on this phone" → feature_type IN (Videography, Both) AND is_ai_powered = TRUE.';
```

**Step 7 — Drop `is_ai_powered`, re-add `is_ai_powered`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN is_ai_powered;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN is_ai_powered BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN mobile_specs.lookup_camera_features.is_ai_powered IS
'TRUE if the feature uses computer vision, neural networks, or ML inference. FALSE for computational (multi-frame fusion, algorithmic) or non-AI features.
KEY DISTINCTION: Night Photography = FALSE (computational multi-frame). Photo Unblur = TRUE (ML model). Deep Fusion = FALSE. Camera Coach = TRUE (CV-based).
PURPOSE: Powers the AI badge on the product page, spans all UI groups. Also drives "phones with most AI features" ranking queries.
DEFAULT FALSE: When in doubt, leave false. Reserve TRUE for unambiguous AI/ML features.';
```

**Step 8 — Drop `created_at`, re-add `created_at`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN created_at;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

COMMENT ON COLUMN mobile_specs.lookup_camera_features.created_at IS
'Audit: timestamp when the canonical row was first inserted. Set automatically on INSERT via DEFAULT NOW(). Never manually updated.';
```

**Step 9 — Drop `updated_at`, re-add `updated_at`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN updated_at;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

COMMENT ON COLUMN mobile_specs.lookup_camera_features.updated_at IS
'Audit: timestamp when the canonical row was last modified. Updated by trigger_set_timestamp() trigger on any row change.
NOTE: After this column is re-added, verify the trigger is still attached (see verification query below). If detached, re-attach with the trigger SQL in this migration.';
```

**Step 10 — Add table-level comment**

```sql
COMMENT ON TABLE mobile_specs.lookup_camera_features IS
'Universal camera feature dictionary — stores Layers 1–4 of the 5-layer camera features tree.
LAYER 1: ui_display_group (9 fixed user-facing sections).
LAYER 2: ontology_category (18 fixed internal taxonomy values).
LAYER 3: subcategory (fine-grained grouping cluster within ontology).
LAYER 4: canonical (brand-agnostic umbrella concept — the identity of each row).
LAYER 5: brand aliases stored separately in lookup_feature_aliases.
PHONE INVENTORY: model_id × feature_id junctions stored in phone_camera_features.
GOVERNANCE: ontology_category and ui_display_group locked by CHECK constraints. New values require a migration. Brand marketing names must never be used as canonical values.';
```

**Step 11 — Re-attach updated_at trigger (if detached)**

```sql
-- Check if trigger is still attached
SELECT trigger_name FROM information_schema.triggers
WHERE event_object_schema = 'mobile_specs'
  AND event_object_table = 'lookup_camera_features';
-- Expected: set_lookup_camera_features_timestamp (or similar trigger name)

-- If NOT present, re-attach:
CREATE TRIGGER set_lookup_camera_features_timestamp
BEFORE UPDATE ON mobile_specs.lookup_camera_features
FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();
```

### SQL — Clean CREATE TABLE definition (reference only — do not run; table already exists after sequential steps above)

```sql
CREATE TABLE mobile_specs.lookup_camera_features (
    feature_id          SERIAL          PRIMARY KEY,
    canonical           VARCHAR(100)    NOT NULL UNIQUE,
    ontology_category   VARCHAR(60)     NOT NULL,
    subcategory         VARCHAR(60)     NOT NULL,
    ui_display_group    VARCHAR(60)     NOT NULL,
    description         TEXT,
    feature_type        VARCHAR(20)     NOT NULL,
    is_ai_powered       BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    CONSTRAINT lookup_camera_features_ontology_category_check
        CHECK (ontology_category IN (
            'Shooting Modes (Photography)',
            'Shooting Modes (Videography)',
            'Hardware Features',
            'Zoom Capabilities',
            'Stabilization',
            'Autofocus System',
            'Pro Mode/RAW/Manual',
            'HDR & Computational',
            'Audio Features',
            'High Resolution',
            'AI Powered Features',
            'Special Effects & Filters',
            'Multi-Capture',
            'Metadata & Geotagging',
            'Document Capture',
            'Other Features/Miscellaneous',
            'Video Format Features',
            'Camera Gestures'
        )),
    CONSTRAINT lookup_camera_features_ui_display_group_check
        CHECK (ui_display_group IN (
            'Core Photography Features',
            'Imaging Controls & Raw / Pro Features',
            'Zoom & Stabilization',
            'Location & Metadata',
            'Video Features',
            'Camera Assistance',
            'AI Features',
            'Special Effects & Filters',
            'Hardware Features'
        )),
    CONSTRAINT lookup_camera_features_feature_type_check
        CHECK (feature_type IN ('Photography', 'Videography', 'Both'))
);

COMMENT ON TABLE mobile_specs.lookup_camera_features IS '...'; -- see Step 10 above
-- Apply all COMMENT ON COLUMN statements from Steps 1–9 above
```

### Verification

```sql
-- 1. Confirm final column order and types
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'mobile_specs'
  AND table_name = 'lookup_camera_features'
ORDER BY ordinal_position;
-- Expected order: feature_id, canonical, ontology_category, subcategory,
--                 ui_display_group, description, feature_type, is_ai_powered,
--                 created_at, updated_at

-- 2. Confirm CHECK constraints
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'mobile_specs.lookup_camera_features'::regclass
  AND contype IN ('c', 'u')
ORDER BY conname;
-- Expected: 3 CHECK constraints + 1 UNIQUE on canonical

-- 3. Confirm bad insert is rejected (each should fail)
INSERT INTO mobile_specs.lookup_camera_features
  (canonical, ontology_category, subcategory, ui_display_group, feature_type)
VALUES ('Test', 'Photo', 'Low Light', 'Core Photography Features', 'Photography');
-- Expected: ERROR — violates lookup_camera_features_ontology_category_check

INSERT INTO mobile_specs.lookup_camera_features
  (canonical, ontology_category, subcategory, ui_display_group, feature_type)
VALUES ('Test', 'Shooting Modes (Photography)', 'Low Light', 'SomethingInvalid', 'Photography');
-- Expected: ERROR — violates lookup_camera_features_ui_display_group_check

-- 4. Confirm all three tables empty
SELECT 'lookup_camera_features' AS tbl, COUNT(*) FROM mobile_specs.lookup_camera_features
UNION ALL SELECT 'lookup_feature_aliases', COUNT(*) FROM mobile_specs.lookup_feature_aliases
UNION ALL SELECT 'phone_camera_features',  COUNT(*) FROM mobile_specs.phone_camera_features;
-- Expected: all 0
```

### Result

[To be filled after applying — date + verified ✅]

### Rollback

No simple rollback — this migration wipes data intentionally. To restore:

1. Restore `feature_name`, `category` columns: rename `canonical` back and `ontology_category` back using `ALTER TABLE ... RENAME COLUMN`.
2. Re-seed data from backup if available.
3. The 5-value ui_display_group CHECK can be restored by dropping the current constraint and adding the old one.

Do not roll back unless a backup of the 187 canonical rows exists.

---

## Migration 52 — Reconstruct `mobile_specs.lookup_camera_features`: rename columns, expand to 9 UI groups / 18 ontology categories, lock CHECK constraints

### Why

Four changes bundled into one reconstruction:

1. **Column renames** — `feature_name` → `canonical` (accurately reflects its role as the brand-agnostic umbrella), `category` → `ontology_category` (distinguishes it from the UI grouping column).
2. **UI Display Group expansion** — from 5 values (Migrations 30–33) to 9 fixed values. New groups: Camera Assistance, AI Features, Special Effects & Filters, Hardware Features.
3. **Ontology Category lock** — new CHECK constraint on `ontology_category` restricting it to 18 fixed values. Replaces the unconstrained old `category` column. Prevents the rogue-insert corruption that produced feature_ids 164–193 with invalid category values ("Photo", "Selfie", "Video").
4. **Full data wipe** — the 187 rows included corrupted entries, architectural violations (brand marketing names as canonicals), and seed data incompatible with the new 5-layer ontology. Starting clean. `lookup_feature_aliases` wiped too (FKs depend on feature_ids). `phone_camera_features` was already empty.

Column order is intentional — Supabase pushes new columns to the end, so the DROP/ADD sequence is the only way to achieve the correct logical order without recreating the full table.

### SQL — Sequential (run each step separately in Supabase SQL Editor)

**Step 0 — Wipe data**

```sql
TRUNCATE mobile_specs.lookup_feature_aliases RESTART IDENTITY CASCADE;
TRUNCATE mobile_specs.lookup_camera_features RESTART IDENTITY CASCADE;
-- Verify
SELECT 'lookup_camera_features' AS tbl, COUNT(*) FROM mobile_specs.lookup_camera_features
UNION ALL SELECT 'lookup_feature_aliases', COUNT(*) FROM mobile_specs.lookup_feature_aliases
UNION ALL SELECT 'phone_camera_features',  COUNT(*) FROM mobile_specs.phone_camera_features;
-- Expected: all 0
```

**Step 1 — Drop `feature_name`, add `canonical`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN feature_name;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN canonical VARCHAR(100) NOT NULL UNIQUE;

COMMENT ON COLUMN mobile_specs.lookup_camera_features.canonical IS
'LAYER 4 OF TREE: The brand-agnostic technical descriptor — the umbrella concept that all brand aliases point to.
EXAMPLE: "Night Photography" is the canonical for Samsung "Nightography", Google "Night Sight", Apple "Night Mode", Motorola "Night Vision".
RULES: Generic technical descriptor only — never a brand marketing name. Title Case. No trademark symbols. Max 100 chars.
UNIQUENESS: Globally unique across the entire table — one row per distinct camera concept.';
```

**Step 2 — Drop `category`, add `ontology_category`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN category;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN ontology_category VARCHAR(60) NOT NULL
CONSTRAINT lookup_camera_features_ontology_category_check
CHECK (ontology_category IN (
    'Shooting Modes (Photography)',
    'Shooting Modes (Videography)',
    'Hardware Features',
    'Zoom Capabilities',
    'Stabilization',
    'Autofocus System',
    'Pro Mode/RAW/Manual',
    'HDR & Computational',
    'Audio Features',
    'High Resolution',
    'AI Powered Features',
    'Special Effects & Filters',
    'Multi-Capture',
    'Metadata & Geotagging',
    'Document Capture',
    'Other Features/Miscellaneous',
    'Video Format Features',
    'Camera Gestures'
));

COMMENT ON COLUMN mobile_specs.lookup_camera_features.ontology_category IS
'LAYER 2 OF TREE: Internal technical taxonomy — 18 fixed values enforced by CHECK constraint.
PURPOSE: Admin browsing, filtering, and pipeline logic. Independent of ui_display_group.
MANY-TO-MANY WITH UI: HDR & Computational and AI Powered Features deliberately span multiple UI groups — the ui_display_group on each row determines where that specific canonical appears.
ADDING NEW VALUES: Requires a new migration to update the CHECK constraint.';
```

**Step 3 — Drop `subcategory`, re-add `subcategory`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN subcategory;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN subcategory VARCHAR(60) NOT NULL;

COMMENT ON COLUMN mobile_specs.lookup_camera_features.subcategory IS
'LAYER 3 OF TREE: Fine-grained grouping cluster within the ontology category. Groups related canonicals under a shared concept.
EXAMPLE: subcategory "Low Light" groups Night Photography, Long Exposure, Astrophotography.
EXAMPLE: subcategory "Macro" groups Macro Photography, Super Macro, Ultra Wide Macro, Tele Macro.
NOT NULL: Every canonical must belong to a named cluster. Ask "what type of X is this?" to find the subcategory.
DISTINCT FROM canonical: subcategory is the cluster label; canonical is the specific concept within it.';
```

**Step 4 — Drop `ui_display_group`, re-add `ui_display_group` (expanded to 9 values)**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN ui_display_group;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN ui_display_group VARCHAR(60) NOT NULL
CONSTRAINT lookup_camera_features_ui_display_group_check
CHECK (ui_display_group IN (
    'Core Photography Features',
    'Imaging Controls & Raw / Pro Features',
    'Zoom & Stabilization',
    'Location & Metadata',
    'Video Features',
    'Camera Assistance',
    'AI Features',
    'Special Effects & Filters',
    'Hardware Features'
));

COMMENT ON COLUMN mobile_specs.lookup_camera_features.ui_display_group IS
'LAYER 1 OF TREE (top level, user-facing): The section header shown on the product page UI.
VALUES: 9 fixed values enforced by CHECK constraint. Expanded from 5 in this migration.
NEW GROUPS ADDED: Camera Assistance (real-time capture helpers), AI Features (post-capture AI editing), Special Effects & Filters (promoted from ontology only), Hardware Features (optical/hardware properties).
ADDING NEW VALUES: Requires a new migration and frontend UI update.';
```

**Step 5 — Drop `description`, re-add `description`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN description;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN description TEXT;

COMMENT ON COLUMN mobile_specs.lookup_camera_features.description IS
'1–2 sentence brand-agnostic technical definition of the canonical feature.
FORMAT: Plain technical language — not marketing copy.
EXAMPLE: "Long-exposure low-light capture mode that combines multiple frames for reduced noise and brighter shadows."
NULLABLE: Allowed but strongly recommended for all new entries.';
```

**Step 6 — Drop `feature_type`, re-add `feature_type`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN feature_type;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN feature_type VARCHAR(20) NOT NULL
CONSTRAINT lookup_camera_features_feature_type_check
CHECK (feature_type IN ('Photography', 'Videography', 'Both'));

COMMENT ON COLUMN mobile_specs.lookup_camera_features.feature_type IS
'Cross-cutting medium flag — independent of ontology_category.
VALUES: "Photography" (photo-only), "Videography" (video-only), "Both" (applies to both or is ambiguous).
EXAMPLE: OIS = Both. Slow Motion Video = Videography. Portrait Mode = Photography.
USE: Enables cross-category queries — e.g. feature_type IN (Videography, Both) AND is_ai_powered = TRUE returns all video AI features.';
```

**Step 7 — Drop `is_ai_powered`, re-add `is_ai_powered`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN is_ai_powered;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN is_ai_powered BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN mobile_specs.lookup_camera_features.is_ai_powered IS
'TRUE if the feature uses computer vision, neural networks, or ML inference.
KEY DISTINCTION: Night Photography = FALSE (computational multi-frame). Photo Unblur = TRUE (ML model). Deep Fusion = FALSE. Camera Coach = TRUE (CV-based real-time analysis).
PURPOSE: Powers the AI badge on the product page UI across all 9 UI groups. Drives "most AI features" ranking queries via WHERE is_ai_powered = TRUE.
DEFAULT FALSE: Reserve TRUE for unambiguous AI/ML features only.';
```

**Step 8 — Drop `created_at`, re-add `created_at`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN created_at;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

COMMENT ON COLUMN mobile_specs.lookup_camera_features.created_at IS
'Audit: timestamp when the canonical row was first inserted. Set automatically via DEFAULT NOW(). Never manually updated.';
```

**Step 9 — Drop `updated_at`, re-add `updated_at`**

```sql
ALTER TABLE mobile_specs.lookup_camera_features
DROP COLUMN updated_at;

ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

COMMENT ON COLUMN mobile_specs.lookup_camera_features.updated_at IS
'Audit: timestamp when the canonical row was last modified. Updated by trigger_set_timestamp() trigger. Verify trigger is still attached after column recreation (see Step 11).';
```

**Step 10 — Table-level comment**

```sql
COMMENT ON TABLE mobile_specs.lookup_camera_features IS
'Universal camera feature dictionary — stores Layers 1–4 of the 5-layer camera features tree.
LAYER 1: ui_display_group — 9 fixed user-facing section headers.
LAYER 2: ontology_category — 18 fixed internal taxonomy values.
LAYER 3: subcategory — fine-grained grouping cluster within ontology.
LAYER 4: canonical — brand-agnostic umbrella concept (the identity of each row).
LAYER 5: brand aliases in lookup_feature_aliases. Phone inventory in phone_camera_features.
GOVERNANCE: ontology_category, ui_display_group, feature_type locked by CHECK constraints. New values require a migration. Brand marketing names must never appear in the canonical column.';
```

**Step 11 — Verify and re-attach trigger if detached**

```sql
SELECT trigger_name FROM information_schema.triggers
WHERE event_object_schema = 'mobile_specs'
  AND event_object_table = 'lookup_camera_features';
-- If no rows returned, re-attach:
CREATE TRIGGER set_lookup_camera_features_timestamp
BEFORE UPDATE ON mobile_specs.lookup_camera_features
FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();
```

### SQL — Clean CREATE TABLE definition (reference only — do not run; table already exists after sequential steps above)

```sql
CREATE TABLE mobile_specs.lookup_camera_features (
    feature_id          SERIAL          PRIMARY KEY,
    canonical           VARCHAR(100)    NOT NULL UNIQUE,
    subcategory         VARCHAR(60)     NOT NULL,
    ontology_category   VARCHAR(60)     NOT NULL,
    ui_display_group    VARCHAR(60)     NOT NULL,
    description         TEXT,
    feature_type        VARCHAR(20)     NOT NULL,
    is_ai_powered       BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    CONSTRAINT lookup_camera_features_ontology_category_check
        CHECK (ontology_category IN (
            'Shooting Modes (Photography)',
            'Shooting Modes (Videography)',
            'Hardware Features',
            'Zoom Capabilities',
            'Stabilization',
            'Autofocus System',
            'Pro Mode/RAW/Manual',
            'HDR & Computational',
            'Audio Features',
            'High Resolution',
            'AI Powered Features',
            'Special Effects & Filters',
            'Multi-Capture',
            'Metadata & Geotagging',
            'Document Capture',
            'Other Features/Miscellaneous',
            'Video Format Features',
            'Camera Gestures'
        )),
    CONSTRAINT lookup_camera_features_ui_display_group_check
        CHECK (ui_display_group IN (
            'Core Photography Features',
            'Imaging Controls & Raw / Pro Features',
            'Zoom & Stabilization',
            'Location & Metadata',
            'Video Features',
            'Camera Assistance',
            'AI Features',
            'Special Effects & Filters',
            'Hardware Features'
        )),
    CONSTRAINT lookup_camera_features_feature_type_check
        CHECK (feature_type IN ('Photography', 'Videography', 'Both'))
);
```

### Verification

```sql
-- 1. Final column order and types
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'mobile_specs'
  AND table_name = 'lookup_camera_features'
ORDER BY ordinal_position;
-- Expected order: feature_id, canonical, ontology_category, subcategory,
--                 ui_display_group, description, feature_type, is_ai_powered,
--                 created_at, updated_at

-- 2. CHECK constraints + UNIQUE
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'mobile_specs.lookup_camera_features'::regclass
  AND contype IN ('c', 'u')
ORDER BY conname;
-- Expected: 3 CHECK constraints + 1 UNIQUE on canonical

-- 3. Confirm bad insert rejected
INSERT INTO mobile_specs.lookup_camera_features
  (canonical, ontology_category, subcategory, ui_display_group, feature_type)
VALUES ('Test', 'Photo', 'Low Light', 'Core Photography Features', 'Photography');
-- Expected: ERROR — violates lookup_camera_features_ontology_category_check

-- 4. All three tables empty
SELECT 'lookup_camera_features' AS tbl, COUNT(*) FROM mobile_specs.lookup_camera_features
UNION ALL SELECT 'lookup_feature_aliases', COUNT(*) FROM mobile_specs.lookup_feature_aliases
UNION ALL SELECT 'phone_camera_features',  COUNT(*) FROM mobile_specs.phone_camera_features;
-- Expected: all 0
```

### Result

[To be filled after applying]

### Rollback

No simple rollback — data wipe is intentional. To restore previous state:

1. `ALTER TABLE mobile_specs.lookup_camera_features RENAME COLUMN canonical TO feature_name;`
2. `ALTER TABLE mobile_specs.lookup_camera_features RENAME COLUMN ontology_category TO category;`
3. Drop new CHECK constraints and restore 5-value ui_display_group CHECK from Migration 33.
4. Re-seed the 187 canonical rows from backup if needed.

---

## Migration 53 — Change partial_json and evidence_json columns to `json` type (preserve key order)

### Why

PostgreSQL `jsonb` does not preserve key insertion order — it re-sorts keys internally by
length then alphabetically on storage. The extraction pipeline's `canonicalize_spec()`
call (added in spec_canonicalizer.py, called in extraction_run_a.py Step 7b) correctly
orders the Python dict before insert, but `jsonb` destroys that order on write.

Changing these columns to `json` (text-based storage) preserves insertion order verbatim.
This means the canonical section and field order defined in My_data_schema.xlsx is visible
in the Supabase table editor, uvicorn logs, and admin UI — making manual QA and debugging
significantly easier.

**Trade-off accepted:** `json` is slightly slower than `jsonb` for path operator queries
(`->`, `->>`). These columns are never queried with path operators — they are always
read as a full blob and deserialized in Python. Zero functional impact.

### SQL

```sql
-- spec_extraction_output: partial_json and evidence_json
ALTER TABLE pipeline.spec_extraction_output
  ALTER COLUMN partial_json TYPE json USING partial_json::text::json;

ALTER TABLE pipeline.spec_extraction_output
  ALTER COLUMN evidence_json TYPE json USING evidence_json::text::json;

-- normalized_spec_json: both JSON blob columns
ALTER TABLE pipeline.normalized_spec_json
  ALTER COLUMN normalized_spec_json TYPE json USING normalized_spec_json::text::json;

ALTER TABLE pipeline.normalized_spec_json
  ALTER COLUMN final_merged_json TYPE json USING final_merged_json::text::json;
```

### Verification

```sql
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND column_name IN ('partial_json', 'evidence_json', 'normalized_spec_json', 'final_merged_json')
ORDER BY table_name, column_name;
-- Expected: all 4 rows show data_type = 'json' (not 'jsonb')
```

### Rollback

```sql
ALTER TABLE pipeline.spec_extraction_output
  ALTER COLUMN partial_json TYPE jsonb USING partial_json::text::jsonb;

ALTER TABLE pipeline.spec_extraction_output
  ALTER COLUMN evidence_json TYPE jsonb USING evidence_json::text::jsonb;

ALTER TABLE pipeline.normalized_spec_json
  ALTER COLUMN normalized_spec_json TYPE jsonb USING normalized_spec_json::text::jsonb;

ALTER TABLE pipeline.normalized_spec_json
  ALTER COLUMN final_merged_json TYPE jsonb USING final_merged_json::text::jsonb;
```

---

## Migration 54 — RPC function for lookup table schema introspection

**Purpose:** Supports `GET /admin/lookup/schema` endpoint (Phase 11 — Lookup Value Wizard). PostgREST does not expose `information_schema`, so the endpoint calls this function via `.rpc()`.

**Depends on:** Nothing — standalone function creation.

**Blocks:** Phase 11 of the admin frontend (`/admin/lookup/schema` will 500 without this). The `/admin/lookup/values` endpoint works independently.

### Apply

```sql
CREATE OR REPLACE FUNCTION public.get_lookup_table_schema(
    p_schema TEXT,
    p_table  TEXT
)
RETURNS TABLE (
    column_name  TEXT,
    data_type    TEXT,
    is_nullable  TEXT,
    is_pk        BOOLEAN,
    is_fk        BOOLEAN,
    fk_schema    TEXT,
    fk_table     TEXT,
    fk_column    TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
    WITH pk_cols AS (
        SELECT kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name   = kcu.constraint_name
         AND tc.table_schema      = kcu.table_schema
         AND tc.table_name        = kcu.table_name
        WHERE tc.table_schema     = p_schema
          AND tc.table_name       = p_table
          AND tc.constraint_type  = 'PRIMARY KEY'
    ),
    fk_cols AS (
        SELECT
            kcu.column_name,
            ccu.table_schema  AS fk_schema,
            ccu.table_name    AS fk_table,
            ccu.column_name   AS fk_column
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name   = kcu.constraint_name
         AND tc.table_schema      = kcu.table_schema
         AND tc.table_name        = kcu.table_name
        JOIN information_schema.constraint_column_usage ccu
          ON tc.constraint_name   = ccu.constraint_name
         AND tc.table_schema      = ccu.table_schema
        WHERE tc.table_schema     = p_schema
          AND tc.table_name       = p_table
          AND tc.constraint_type  = 'FOREIGN KEY'
    )
    SELECT
        c.column_name::TEXT,
        c.data_type::TEXT,
        c.is_nullable::TEXT,
        (EXISTS (SELECT 1 FROM pk_cols pk WHERE pk.column_name = c.column_name))::BOOLEAN AS is_pk,
        (EXISTS (SELECT 1 FROM fk_cols fk WHERE fk.column_name = c.column_name))::BOOLEAN AS is_fk,
        fk.fk_schema::TEXT,
        fk.fk_table::TEXT,
        fk.fk_column::TEXT
    FROM information_schema.columns c
    LEFT JOIN fk_cols fk ON fk.column_name = c.column_name
    WHERE c.table_schema = p_schema
      AND c.table_name   = p_table
    ORDER BY c.ordinal_position;
$$;

-- Grant execute to the roles Supabase uses for PostgREST
GRANT EXECUTE ON FUNCTION public.get_lookup_table_schema(TEXT, TEXT)
    TO authenticated, anon, service_role;

COMMENT ON FUNCTION public.get_lookup_table_schema IS
'Phase 11 — Returns column metadata (type, PK, FK) for a lookup table.
Called by GET /admin/lookup/schema via supabase-py .rpc().
Queries information_schema which is not accessible through PostgREST directly.';
```

### Verification

```sql
-- Should return column metadata for any lookup table
SELECT * FROM public.get_lookup_table_schema('mobile_specs', 'lookup_camera_features');
-- Expected: rows for feature_id (is_pk=true), feature_name, category, etc.
-- feature_id should show is_pk=true, any FK columns should show is_fk=true with fk_table populated.
```

### Rollback

```sql
DROP FUNCTION IF EXISTS public.get_lookup_table_schema(TEXT, TEXT);
```

---

## Data Fix 1 — Resync stale `pending_staging_values` counter in `final_merged_json`

**Applied:** 2026-05-26 (Jarvis Performance Fixes v2 — Fix 1)
**Type:** One-time data fix (not a schema migration). No rollback required.

### Problem

`pipeline.final_merged_json` had `pending_staging_values = 0` and `ready_for_commit = TRUE` for `url_registry_id = 2026` (Motorola Edge 50 Fusion), but there were 66 actual rows with `status = 'pending_review'` in `pipeline.lookup_value_staging`. The commit gate was open when it should have been hard-blocked. The Jarvis GateBar read the stale cached value, showing no staging badge and a green ready-to-commit state.

### SQL Applied

```sql
UPDATE pipeline.final_merged_json fmj
SET
    pending_staging_values = (
        SELECT COUNT(*)
        FROM pipeline.lookup_value_staging lvs
        WHERE lvs.url_registry_id = fmj.url_registry_id
          AND lvs.status = 'pending_review'
    ),
    ready_for_commit = CASE
        WHEN (
            SELECT COUNT(*)
            FROM pipeline.lookup_value_staging lvs
            WHERE lvs.url_registry_id = fmj.url_registry_id
              AND lvs.status = 'pending_review'
        ) > 0 THEN FALSE
        ELSE ready_for_commit
    END;
```

### Verification

```sql
SELECT
    final_id,
    url_registry_id,
    pending_staging_values,
    ready_for_commit,
    (
        SELECT COUNT(*) FROM pipeline.lookup_value_staging lvs
        WHERE lvs.url_registry_id = fmj.url_registry_id
          AND lvs.status = 'pending_review'
    ) AS actual_pending
FROM pipeline.final_merged_json fmj;
-- Expected: pending_staging_values = actual_pending for every row.
-- ready_for_commit = FALSE for any row with actual_pending > 0.
```

### Result

Applied 2026-05-26. Verified: `final_id=1`, `url_registry_id=2026`, `pending_staging_values=66`, `actual_pending=66`, `ready_for_commit=false` ✅

### Note

`pending_staging_values` has no automatic reconciliation guard. If a pipeline re-run repopulates staging rows without a counter update, the gate will drift again. A guard on `session/start` that resyncs the counter would catch this (deferred — see Jarvis Performance Fixes v2 Deferred section).

---

## Migration 55 — Run C: `pipeline.inferred_specs`

**Applied:** 2026-05-27 (Run C Phase 3)
**Depends on:** Nothing (new table in existing `pipeline` schema)

### Why

Run C needs a single structured row per phone to persist all inference rule outputs. This table is the primary destination consumed by user-side hard filters, price-segment scoring, and re-ranking. Every rule writes its column(s) here unconditionally — even if its narrative is suppressed by the Run B embedding gate.

### SQL

```sql
CREATE TABLE pipeline.inferred_specs (
    id                        BIGSERIAL PRIMARY KEY,
    model_id                  BIGINT NOT NULL,
    url_registry_id           BIGINT NOT NULL,

    -- Group A: Connectivity (India-specific)
    jio_5g_tier               TEXT,
    airtel_5g_tier            TEXT,
    vi_5g_tier                TEXT,
    bsnl_5g_tier              TEXT,
    india_4g_coverage         TEXT,
    has_low_band_4g           BOOLEAN,
    sim_profile               JSONB,

    -- Group B: Performance & Gaming
    chipset_tier              TEXT,
    gaming_tier_absolute      TEXT,
    gaming_tier_in_segment    TEXT,
    ram_tier_in_segment       TEXT,
    storage_speed_class       TEXT,
    multitasking_longevity    TEXT,

    -- Group C: Display & Multimedia
    panel_class               TEXT,
    hdr_effective             BOOLEAN,
    display_sharpness_score   NUMERIC,
    display_smoothness_score  NUMERIC,
    refresh_rate_class        TEXT,
    outdoor_visibility        TEXT,
    multimedia_tier           TEXT,

    -- Group D: Battery & Charging
    endurance_tier_absolute   TEXT,
    endurance_tier_in_segment TEXT,
    charging_speed_tier       TEXT,
    charger_in_box            JSONB,

    -- Group E: Camera (all low confidence)
    main_camera_hw            TEXT,
    camera_versatility        JSONB,
    zoom_capability           TEXT,
    video_capability          JSONB,

    -- Group F: Build & Durability
    ip_resistance             JSONB,
    build_material_tier       TEXT,
    portability               TEXT,
    display_durability        TEXT,

    -- Group G: Software & Ecosystem
    os_update_years           INT,
    security_update_years     INT,
    software_cleanliness      TEXT,
    ecosystem_depth           TEXT,
    ecosystem_profile         JSONB,

    -- Group H: Derived Positioning (run last)
    price_segment             TEXT,
    price_performance         TEXT,
    use_case_fitness          JSONB,
    target_audience           TEXT[],
    strengths                 TEXT[],
    compromises               TEXT[],
    value_verdict             TEXT,

    rule_engine_version       TEXT NOT NULL DEFAULT 'v1',
    created_at                TIMESTAMPTZ DEFAULT NOW(),
    updated_at                TIMESTAMPTZ DEFAULT NOW(),

    UNIQUE(model_id)
);

CREATE INDEX idx_inferred_specs_url_registry_id
    ON pipeline.inferred_specs (url_registry_id);

CREATE OR REPLACE FUNCTION pipeline.update_inferred_specs_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_inferred_specs_updated_at
    BEFORE UPDATE ON pipeline.inferred_specs
    FOR EACH ROW
    EXECUTE FUNCTION pipeline.update_inferred_specs_updated_at();
```

### Verification

```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'pipeline' AND table_name = 'inferred_specs';
-- Expected: 1 row
```

### Rollback

```sql
DROP TABLE IF EXISTS pipeline.inferred_specs CASCADE;
DROP FUNCTION IF EXISTS pipeline.update_inferred_specs_updated_at CASCADE;
```

---

## Migration 56 — Run C: `pipeline.inference_entries`

**Applied:** 2026-05-27 (Run C Phase 3)
**Depends on:** Nothing (new table)

### Why

One row per rule per phone. Stores narrative text and traceability for the Semantic Embedding Pipeline. `emitted_to_embedding` is set by the embedding narrative gate (Section 7 of spec) — FALSE if Run B already covers the same category. `conflict_flag = TRUE` rows go to the HITL admin queue.

### SQL

```sql
CREATE TABLE pipeline.inference_entries (
    id                        BIGSERIAL PRIMARY KEY,
    model_id                  BIGINT NOT NULL,
    url_registry_id           BIGINT NOT NULL,
    rule_key                  TEXT NOT NULL,
    inference_text            TEXT NOT NULL,
    sentiment                 TEXT CHECK (sentiment IN ('Positive', 'Neutral', 'Negative')),
    confidence                TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
    defers_to_runb_category   TEXT,
    emitted_to_embedding      BOOLEAN DEFAULT FALSE,
    conflict_flag             BOOLEAN DEFAULT FALSE,
    input_field_snapshot      JSONB,
    rule_engine_version       TEXT NOT NULL DEFAULT 'v1',
    created_at                TIMESTAMPTZ DEFAULT NOW(),

    UNIQUE(model_id, rule_key)
);

CREATE INDEX idx_inference_entries_url_registry_id
    ON pipeline.inference_entries (url_registry_id);

CREATE INDEX idx_inference_entries_conflicts
    ON pipeline.inference_entries (url_registry_id, conflict_flag)
    WHERE conflict_flag = TRUE;

CREATE INDEX idx_inference_entries_embedding
    ON pipeline.inference_entries (url_registry_id, emitted_to_embedding)
    WHERE emitted_to_embedding = TRUE;
```

### Verification

```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'pipeline' AND table_name = 'inference_entries';
-- Expected: 1 row
```

### Rollback

```sql
DROP TABLE IF EXISTS pipeline.inference_entries CASCADE;
```

---

## Migration 57 — Run C: `pipeline.chipset_tier_map` (+ seed)

**Applied:** 2026-05-27 (Run C Phase 3)
**Depends on:** Nothing (new lookup table)

### Why

Rule B1 (`chipset_tier`) must look up chipset → tier from a maintained table. DO NOT infer tier from chipset name strings in code. Seeded with 60 common chipsets across flagship / upper_mid / mid / entry tiers. Extend as new chipsets are encountered in extraction.

### SQL

```sql
CREATE TABLE pipeline.chipset_tier_map (
    chipset_id       BIGSERIAL PRIMARY KEY,
    chipset_name     TEXT NOT NULL UNIQUE,
    tier             TEXT NOT NULL CHECK (tier IN ('flagship', 'upper_mid', 'mid', 'entry')),
    antutu_band_low  INT,
    antutu_band_high INT,
    notes            TEXT,
    created_at       TIMESTAMPTZ DEFAULT NOW(),
    updated_at       TIMESTAMPTZ DEFAULT NOW()
);
-- Seeded with 60 chipsets. See migration file for full INSERT.
```

### Verification

```sql
SELECT tier, COUNT(*) FROM pipeline.chipset_tier_map GROUP BY tier ORDER BY tier;
-- Expected: entry ~11, flagship ~18, mid ~17, upper_mid ~13 (approximately)
SELECT chipset_name, tier FROM pipeline.chipset_tier_map WHERE chipset_name = 'Snapdragon 8 Elite';
-- Expected: tier = 'flagship'
```

### Result

Applied 2026-05-27. 60 rows seeded. ✅

### Rollback

```sql
DROP TABLE IF EXISTS pipeline.chipset_tier_map CASCADE;
```

---

## Migration 58 — Run C: `pipeline.brand_update_policy` (+ seed)

**Applied:** 2026-05-27 (Run C Phase 3)
**Depends on:** Nothing (new lookup table)

### Why

Rules G1/G2 (`os_update_longevity`, `security_update_longevity`) must read from a maintained table rather than hardcode brand policies. Policies change frequently (e.g. Samsung's 7-year pledge). Seeded with 62 rows covering 14 brands + per-segment breakdown. Use `price_segment = 'ALL'` for brands with uniform policies.

### Lookup logic (application layer)

1. Try exact match on `(brand, price_segment)`
2. Fall back to `(brand, 'ALL')` if no segment-specific row
3. If neither found: `os_update_years = None`, `confidence = 'low'`, log gap

### SQL

```sql
CREATE TABLE pipeline.brand_update_policy (
    policy_id             BIGSERIAL PRIMARY KEY,
    brand                 TEXT NOT NULL,
    price_segment         TEXT NOT NULL CHECK (price_segment IN (
                              'ALL', 'ULTRA_FLAGSHIP', 'FLAGSHIP', 'PREMIUM_MIDRANGE',
                              'UPPER_MIDRANGE', 'LOWER_MIDRANGE', 'BUDGET', 'ENTRY', 'ULTRA_BUDGET'
                          )),
    os_update_years       INT NOT NULL CHECK (os_update_years >= 0),
    security_update_years INT NOT NULL CHECK (security_update_years >= 0),
    policy_source         TEXT,
    effective_from        DATE,
    notes                 TEXT,
    created_at            TIMESTAMPTZ DEFAULT NOW(),
    updated_at            TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(brand, price_segment)
);
-- Seeded with 62 rows across 14 brands. See migration file for full INSERT.
```

### Verification

```sql
SELECT brand, price_segment, os_update_years, security_update_years
FROM pipeline.brand_update_policy
WHERE brand IN ('Google', 'Samsung', 'Motorola')
ORDER BY brand, price_segment;
-- Google: ALL → 7/7. Samsung: FLAGSHIP → 7/7, BUDGET → 2/4. Motorola: UPPER_MIDRANGE → 3/5.
```

### Result

Applied 2026-05-27. 62 rows seeded. ✅

### Rollback

```sql
DROP TABLE IF EXISTS pipeline.brand_update_policy CASCADE;
```

---

## Migration 70 — url_registry: Add `run_c_complete` Status Value

**Date:** 2026-05-27
**Phase:** Phase 10 — Run C Orchestration Finalisation
**Purpose:** The Run C orchestrator (`run_c_orchestrator.py`) writes `status = 'run_c_complete'` to `pipeline.url_registry` after all Groups A–H complete successfully. This documents the intended lifecycle of that status column.

### Context

`pipeline.url_registry.status` is a free-text column (not an enum), so no DDL ALTER is required. The existing progression is:

```
not_scraped → scraped_raw → stored_mainDB → run_c_complete
```

`run_c_complete` confirms both:
1. The phone's raw spec data is committed to `mobile_specs` (done by commit_orchestrator).
2. Run C deterministic inference (Groups A–H) has completed for that phone.

### No DDL Required

The column is already `TEXT DEFAULT 'not_scraped'`. No schema change needed.

### Verification Query

```sql
-- Check how many phones have completed Run C
SELECT status, COUNT(*) AS phone_count
FROM pipeline.url_registry
GROUP BY status
ORDER BY phone_count DESC;

-- Spot-check a specific phone's inferred outputs after Run C
SELECT
  i.price_segment,
  i.price_performance,
  i.chipset_tier,
  i.value_verdict,
  i.use_case_fitness,
  i.target_audience,
  i.endurance_tier_absolute,
  i.updated_at
FROM pipeline.inferred_specs i
JOIN pipeline.url_registry u ON u.url_id = i.url_registry_id
WHERE u.status = 'run_c_complete'
LIMIT 5;
```

### Result

No migration applied — informational only. Status value `run_c_complete` written by orchestrator. ✅

---

## Migration 71 — inference_entries: Embedding Gate Column

**Date:** 2026-05-27
**Phase:** Phase 10 — Run C Integration Finalisation
**Purpose:** Documents the `emitted_to_embedding` boolean column on `pipeline.inference_entries` and the gate logic applied by the orchestrator.

### Gate Logic (applied in `run_c_orchestrator.py`)

| Condition | `emitted_to_embedding` |
|---|---|
| `conflict_flag = TRUE` | `FALSE` — Run B wins |
| `defers_to_runb_category` is NULL | `TRUE` — no Run B conflict possible |
| `defers_to_runb_category` present AND Run B has that category | `FALSE` — Run B authoritative |
| `defers_to_runb_category` present AND Run B does NOT have that category | `TRUE` — gap filled by Run C |

### Verification Query

```sql
-- Check embedding gate distribution for a phone
SELECT
  rule_key,
  defers_to_runb_category,
  emitted_to_embedding,
  conflict_flag,
  confidence
FROM pipeline.inference_entries
WHERE url_registry_id = :url_registry_id
ORDER BY rule_key;

-- All Group E rules should have emitted_to_embedding = FALSE if Run B has Camera category
SELECT rule_key, emitted_to_embedding
FROM pipeline.inference_entries
WHERE url_registry_id = :url_registry_id
  AND rule_key LIKE '%camera%'
ORDER BY rule_key;
```

### Result

No DDL. Column already exists from Phase 3 migration. Gate logic verified in `run_c_orchestrator.py`. ✅

---

## Migration 72 — Drop legacy inference tables

**Date:** 2026-05-30
**Phase:** Run C clean-up (post Groups A–H implementation)
**Purpose:** Remove two legacy DB-driven inference tables that were replaced by the
new code-driven Group A–H architecture. Both tables were empty and no active code
path read from or wrote to them after the Run C rewrite.

### Why these tables are legacy

The old Run C design stored each rule as a DB row in `pipeline.lookup_inference_rules`
(thresholds, templates, sentiment text) and wrote results to `pipeline.phone_spec_inferences`.
The new design (Groups A–H) stores all rule logic as Python handler functions in
`inference_rules_group_*.py`. There is no DB rules table in the new architecture —
the handlers ARE the rules.

`lookup_inference_rules` was the only table `phone_spec_inferences` had a FK to
(`rule_id`), so `phone_spec_inferences` was dropped first.

### Why `lookup_price_tiers` was NOT dropped

`lookup_price_tiers` is **not a legacy table**. It has 6 active rows and is referenced
by `pipeline.gap_enrichment_policy` (51 rows) which controls how much enrichment runs
per price tier. It serves a different purpose from the `PRICE_TIERS` constant in
`core/constants.py` (Run C segment scoring). Both coexist intentionally.

### SQL

```sql
-- phone_spec_inferences has FK rule_id → lookup_inference_rules, drop it first.
DROP TABLE IF EXISTS pipeline.phone_spec_inferences CASCADE;
DROP TABLE IF EXISTS pipeline.lookup_inference_rules CASCADE;
```

### Verification

```sql
-- Expected: 0 rows returned
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'pipeline'
  AND table_name IN ('lookup_inference_rules', 'phone_spec_inferences');
```

### Result

Applied 2026-05-30. Both tables dropped. `lookup_price_tiers` retained. ✅

### Rollback

```sql
-- Recreate lookup_inference_rules
CREATE TABLE pipeline.lookup_inference_rules (
    rule_id          BIGSERIAL PRIMARY KEY,
    rule_name        TEXT NOT NULL UNIQUE,
    category_id      BIGINT,
    positive_template TEXT,
    neutral_template  TEXT,
    negative_template TEXT,
    sentiment_positive TEXT DEFAULT 'Positive',
    sentiment_neutral  TEXT DEFAULT 'Neutral',
    sentiment_negative TEXT DEFAULT 'Negative',
    thresholds        JSONB,
    confidence_score  NUMERIC DEFAULT 0.90,
    is_active         BOOLEAN DEFAULT TRUE,
    created_at        TIMESTAMPTZ DEFAULT NOW()
);

-- Recreate phone_spec_inferences
CREATE TABLE pipeline.phone_spec_inferences (
    inference_id      BIGSERIAL PRIMARY KEY,
    model_id          BIGINT NOT NULL,
    url_registry_id   BIGINT NOT NULL,
    rule_id           BIGINT NOT NULL REFERENCES pipeline.lookup_inference_rules(rule_id),
    category_id       BIGINT,
    inference_text    TEXT NOT NULL,
    sentiment         TEXT,
    confidence        NUMERIC,
    is_suppressed     BOOLEAN DEFAULT FALSE,
    input_field_snapshot JSONB,
    generated_at      TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(model_id, rule_id)
);
```

---

## Migration 73 — Fix `pipeline.apply_spec_override`: SQL NULL → JSON null coercion

### Why

The Jarvis UI allows admins to clear a scalar FK field back to null via the
"null (clear field)" option in `FkScalarEditor`. Python `None` is serialised
by supabase-py as SQL `NULL` for the `jsonb` parameter `p_new_value`.

Postgres `jsonb_set(target, path, NULL)` returns `NULL` for the **entire**
expression when the replacement value is SQL NULL (documented behaviour).
This caused `v_updated` to become SQL NULL, and the subsequent
`UPDATE final_merged_json SET final_json = NULL` violated the NOT NULL
constraint, producing a 500 error:

```
null value in column "final_json" of relation "final_merged_json"
violates not-null constraint
```

### Fix

Added `v_effective_value := COALESCE(p_new_value, 'null'::jsonb)` before
the `jsonb_set` call. SQL NULL is coerced to JSON `null` (the JSONB token),
which `jsonb_set` handles correctly — it sets the field to JSON null while
leaving the rest of the object intact.

### SQL

```sql
CREATE OR REPLACE FUNCTION pipeline.apply_spec_override(
  p_session_id           integer,
  p_final_id             integer,
  p_field_path           text,
  p_new_value            jsonb,
  p_override_reason      text    DEFAULT NULL,
  p_resolves_conflict_id integer DEFAULT NULL
)
RETURNS TABLE(
  override_id           integer,
  previous_value        jsonb,
  new_value             jsonb,
  fields_remaining_null integer
)
LANGUAGE plpgsql
AS $
DECLARE
  v_url_registry_id integer;
  v_final_json      jsonb;
  v_path            text[];
  v_previous        jsonb;
  v_updated         jsonb;
  v_null_count      integer;
  v_override_id     integer;
  v_effective_value jsonb;   -- SQL NULL → JSON null coercion applied here
BEGIN
  SELECT fmj.url_registry_id, fmj.final_json
    INTO v_url_registry_id, v_final_json
  FROM pipeline.final_merged_json fmj
  WHERE fmj.final_id = p_final_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'final_id=% not found', p_final_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Coerce SQL NULL → JSON null so jsonb_set does not return NULL for the
  -- whole expression. JSON null ('null'::jsonb) means "field exists, value
  -- is null"; SQL NULL would silently corrupt final_json.
  v_effective_value := COALESCE(p_new_value, 'null'::jsonb);

  v_path     := pipeline._parse_field_path(p_field_path);
  v_previous := v_final_json #> v_path;

  v_updated := jsonb_set(v_final_json, v_path, v_effective_value, false);

  v_null_count := pipeline._count_json_nulls(v_updated);

  UPDATE pipeline.final_merged_json
     SET final_json            = v_updated,
         fields_remaining_null = v_null_count,
         updated_at            = now()
   WHERE final_id = p_final_id;

  INSERT INTO pipeline.admin_field_overrides (
    session_id, final_id, url_registry_id, field_path,
    previous_value, new_value, override_reason, resolves_conflict_id
  ) VALUES (
    p_session_id, p_final_id, v_url_registry_id, p_field_path,
    v_previous, v_effective_value, p_override_reason, p_resolves_conflict_id
  )
  RETURNING admin_field_overrides.override_id INTO v_override_id;

  override_id           := v_override_id;
  previous_value        := v_previous;
  new_value             := v_effective_value;
  fields_remaining_null := v_null_count;
  RETURN NEXT;
END;
$;
```

### Verification

```sql
-- Confirm jsonb_set now behaves correctly for the null case:
SELECT
  jsonb_set('{"ai_system": 4}'::jsonb, '{ai_system}', 'null'::jsonb, false)
    AS expected_null_field,   -- should be: {"ai_system": null}
  jsonb_set('{"ai_system": 4}'::jsonb, '{ai_system}', NULL, false)
    AS old_broken_result;     -- should be: NULL (entire expression)
```

### Result

Applied 2026-06-05. `CREATE OR REPLACE FUNCTION` succeeded. Clearing a scalar
FK field to null in the Jarvis UI no longer returns a 500 error. ✅

### Rollback

Re-run the original function body (remove the `v_effective_value` variable
and `COALESCE` line; change `v_effective_value` back to `p_new_value` in
`jsonb_set` and the `INSERT`). Note: rollback restores the bug.

---

## Migration 56 — Extend `get_lookup_table_schema` RPC to return CHECK-constraint enum values

**Applied:** 2026-06-05 via Supabase migration tool.
**Type:** RPC function replacement (schema introspection).
**Depends on:** Migration 54 (original `get_lookup_table_schema` RPC).

### Why This Migration Is Required

The Jarvis staging wizard renders an input per column of a lookup table using the
metadata returned by `get_lookup_table_schema` (column name, type, nullability,
PK/FK flags). It could render a dropdown only for **foreign-key** columns, whose
options come from the referenced table via `/admin/lookup/values`.

Several lookup columns are **not** foreign keys but are still constrained to a
fixed set of values by a single-column `CHECK (... IN (...))` constraint. The
prime case is `mobile_specs.lookup_camera_features`:

- `ontology_category` — 18 fixed values (CHECK)
- `ui_display_group`  — 9 fixed values (CHECK)
- `feature_type`      — 3 fixed values (CHECK: Photography / Videography / Both)

Because the old RPC reported these as plain `character varying` with no enum
information, the wizard rendered them as free-text inputs. An admin inserting a
new canonical camera feature (the N6 path in the camera-features architecture)
could type an invalid value, and since all three columns are `NOT NULL`, an
empty submission would fail the insert outright.

This migration adds an `allowed_values text[]` column to the RPC result,
populated by parsing single-column CHECK constraints. The schema endpoint passes
this through, and the wizard renders a `<select>` for any column that has it.
This generalises to **every** CHECK-enum column in any whitelisted lookup table,
not just camera features. The database remains the single source of truth —
adding a new allowed value is still a deliberate migration that rewrites the
CHECK constraint; the dropdown always reflects exactly what the DB will accept.

### What Changes

|                    | Before (Migration 54)                                  | After (Migration 56)                                            |
| ------------------ | ------------------------------------------------------ | --------------------------------------------------------------- |
| Return columns     | column_name, data_type, is_nullable, is_pk, is_fk, fk_schema, fk_table, fk_column | + `allowed_values text[]`                                       |
| Enum awareness     | None                                                   | Single-column CHECK constraints parsed into `allowed_values`    |
| Multi-column CHECK | n/a                                                    | Ignored (only `array_length(conkey,1) = 1` constraints parsed)  |

### SQL

```sql
DROP FUNCTION IF EXISTS public.get_lookup_table_schema(text, text);

CREATE OR REPLACE FUNCTION public.get_lookup_table_schema(p_schema text, p_table text)
 RETURNS TABLE(column_name text, data_type text, is_nullable text, is_pk boolean, is_fk boolean, fk_schema text, fk_table text, fk_column text, allowed_values text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
    WITH pk_cols AS (
        SELECT kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name   = kcu.constraint_name
         AND tc.table_schema      = kcu.table_schema
         AND tc.table_name        = kcu.table_name
        WHERE tc.table_schema     = p_schema
          AND tc.table_name       = p_table
          AND tc.constraint_type  = 'PRIMARY KEY'
    ),
    fk_cols AS (
        SELECT
            kcu.column_name,
            ccu.table_schema  AS fk_schema,
            ccu.table_name    AS fk_table,
            ccu.column_name   AS fk_column
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name   = kcu.constraint_name
         AND tc.table_schema      = kcu.table_schema
         AND tc.table_name        = kcu.table_name
        JOIN information_schema.constraint_column_usage ccu
          ON tc.constraint_name   = ccu.constraint_name
         AND tc.table_schema      = ccu.table_schema
        WHERE tc.table_schema     = p_schema
          AND tc.table_name       = p_table
          AND tc.constraint_type  = 'FOREIGN KEY'
    ),
    -- Extract allowed values from single-column CHECK constraints of the form
    -- CHECK ((col)::text = ANY (ARRAY['a'::varchar, 'b'::varchar, ...])).
    -- Strategy: find CHECK constraints referencing exactly one column, then pull
    -- every single-quoted literal out of the constraint definition text.
    check_enums AS (
        SELECT
            att.attname AS column_name,
            ARRAY(
                SELECT m[1]
                FROM regexp_matches(
                    pg_get_constraintdef(con.oid),
                    '''((?:[^'']|'''')*)''',  -- single-quoted literal, handles '' escapes
                    'g'
                ) AS m
            ) AS allowed_values
        FROM pg_constraint con
        JOIN pg_class rel       ON rel.oid = con.conrelid
        JOIN pg_namespace nsp   ON nsp.oid = rel.relnamespace
        JOIN unnest(con.conkey) AS ck(attnum) ON TRUE
        JOIN pg_attribute att   ON att.attrelid = rel.oid AND att.attnum = ck.attnum
        WHERE nsp.nspname = p_schema
          AND rel.relname = p_table
          AND con.contype = 'c'
          AND array_length(con.conkey, 1) = 1   -- single-column checks only
    )
    SELECT
        c.column_name::TEXT,
        c.data_type::TEXT,
        c.is_nullable::TEXT,
        (EXISTS (SELECT 1 FROM pk_cols pk WHERE pk.column_name = c.column_name))::BOOLEAN AS is_pk,
        (EXISTS (SELECT 1 FROM fk_cols fk WHERE fk.column_name = c.column_name))::BOOLEAN AS is_fk,
        fk.fk_schema::TEXT,
        fk.fk_table::TEXT,
        fk.fk_column::TEXT,
        ce.allowed_values
    FROM information_schema.columns c
    LEFT JOIN fk_cols fk     ON fk.column_name = c.column_name
    LEFT JOIN check_enums ce ON ce.column_name = c.column_name
    WHERE c.table_schema = p_schema
      AND c.table_name   = p_table
    ORDER BY c.ordinal_position;
$function$;
```

### Verification

```sql
-- Should return the three enum-constrained camera columns with their value lists.
SELECT column_name, allowed_values
FROM public.get_lookup_table_schema('mobile_specs', 'lookup_camera_features')
WHERE allowed_values IS NOT NULL AND array_length(allowed_values, 1) > 0;

-- Expected:
--   ontology_category → 18 values (Shooting Modes (Photography), ... , Camera Gestures)
--   ui_display_group  → 9 values  (Core Photography Features, ... , Hardware Features)
--   feature_type      → 3 values  (Photography, Videography, Both)
```

### Result

Applied 2026-06-05. `DROP FUNCTION` + `CREATE OR REPLACE FUNCTION` succeeded.
Verification query returned all three camera-feature enum columns with the
correct value lists (18 / 9 / 3). The Jarvis camera-feature wizard now renders
dropdowns for `ontology_category`, `ui_display_group`, and `feature_type`. ✅

**Note (operational):** the FastAPI `/admin/lookup/schema` endpoint caches schema
results per process (`_SCHEMA_CACHE`). Restart the admin backend after applying
so the new `allowed_values` field is picked up rather than a stale cached schema.

### Rollback

Re-create the Migration 54 version of the function (without the `check_enums`
CTE and without the `allowed_values` return column). The `DROP FUNCTION` is
required first because the return signature changes:

```sql
DROP FUNCTION IF EXISTS public.get_lookup_table_schema(text, text);
-- then re-run the Migration 54 CREATE FUNCTION body (8-column RETURNS TABLE).
```

Rollback restores free-text inputs for CHECK-enum columns in the wizard.

---

## Migration — `catalog` schema + `phone_spec_blobs` (user-side pre-assembled specs)

**Applied:** 2026-06-14 via Supabase MCP (`apply_migration`).
**Reason:** User-facing product page must never run live joins. The admin assembly
(`admin_backend/app/api/products.py::get_product_spec`) takes ~20-25s even when
parallelized (down from the original ~4-5 min, but still far too slow for a user —
20s is enough to make them quit). Target is near-instant / <5s.

### Design

- A **separate shared schema** `catalog` holds the fully display-formatted spec JSON,
  one row per committed phone. It is catalog data shared across all users — distinct
  from the per-user `user` schema (sessions, conversations, profiles, etc.).
- The blob is **baked once at commit time** by reusing the admin assembly logic
  (refactored into `assemble_spec_json(client, model_id)`), so the user blob and the
  admin product page can never drift.
- The single-phone page and the comparison page both read from here via an O(1)
  `model_id` lookup — no joins, no lookup-table resolution at request time.
- **Blob contents are PURE `mobile_specs` display data only.** Run C inferred data
  and Run B experience data are NEVER exposed to the user side (they are used only
  for recommendation + embedding creation).
- Filter/sort fields (RAM, storage, battery mAh, benchmark scores, price, refresh
  rate, megapixels) store BOTH `{"display": "≈630,000", "raw": 630000}` so the page
  renders the display string instantly while the recommendation/filter engine sorts
  on `raw` without re-parsing. Cosmetic-only fields store `display` only.

### SQL

```sql
CREATE SCHEMA IF NOT EXISTS catalog;

CREATE TABLE IF NOT EXISTS catalog.phone_spec_blobs (
    model_id              INTEGER PRIMARY KEY,
    brand_name            TEXT        NOT NULL,
    model_name            TEXT        NOT NULL,
    blob                  JSONB       NOT NULL,   -- full assembled spec (display + raw)
    card                  JSONB       NOT NULL,   -- lightweight listing-card subset
    assembled_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    source_commit_run_id  BIGINT                  -- audit; nullable for cron/manual rebakes
);

CREATE INDEX IF NOT EXISTS idx_phone_spec_blobs_brand
    ON catalog.phone_spec_blobs ((card->>'brand_name'));
CREATE INDEX IF NOT EXISTS idx_phone_spec_blobs_assembled_at
    ON catalog.phone_spec_blobs (assembled_at DESC);

GRANT USAGE ON SCHEMA catalog TO user_backend_rw, service_role, authenticated, anon;
GRANT SELECT ON catalog.phone_spec_blobs TO user_backend_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.phone_spec_blobs TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA catalog
    GRANT SELECT ON TABLES TO user_backend_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA catalog
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO service_role;
```

### Grants rationale

Mirrors the existing role pattern: `user_backend_rw` is SELECT-only on `catalog`
(exactly as it is SELECT-only on `mobile_specs`, 92 tables). The admin backend bake
hook runs under `service_role` (full write). `ALTER DEFAULT PRIVILEGES` ensures any
future `catalog` table inherits the same SELECT-only-for-user pattern.

### Population & invalidation (application layer — not in this migration)

- **Bake hook:** `commit_orchestrator` calls `assemble_spec_json` after a successful
  commit and upserts into `catalog.phone_spec_blobs`.
- **Invalidation rule:** EVERY write to normalized tables for a committed phone must
  regenerate that phone's blob (no exceptions) via a `rebake_phone(model_id)` helper.
- **Backstop:** a nightly cron rebake (pg_cron not currently installed — run as a
  scheduled job from the admin backend, or install pg_cron later).

### Verification

```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema='catalog' AND table_name='phone_spec_blobs'
ORDER BY ordinal_position;
-- Expect: model_id(int,NO), brand_name(text,NO), model_name(text,NO),
--         blob(jsonb,NO), card(jsonb,NO), assembled_at(timestamptz,NO),
--         source_commit_run_id(bigint,YES)

SELECT privilege_type FROM information_schema.role_table_grants
WHERE grantee='user_backend_rw' AND table_schema='catalog';
-- Expect: SELECT only
```

### Result

Applied 2026-06-14. Schema, table, indexes, and grants created successfully.
`user_backend_rw` confirmed SELECT-only on `catalog.phone_spec_blobs`. ✅

### Rollback

```sql
DROP TABLE IF EXISTS catalog.phone_spec_blobs;
DROP SCHEMA IF EXISTS catalog;   -- only if no other catalog tables exist
```

---

## Migration 74 — `mobile_specs.validate_commit_rows` (commit dry-run validator)

**Status: APPLIED** (2026-07-03, via Supabase MCP: `074_validate_commit_rows`).
Full DDL in canonical .sql file.

### Purpose

The phone commit (`commit_orchestrator.run_db_commit`) writes ~40 rows across
`mobile_specs` as independent PostgREST calls with NO transaction. A mid-sequence
constraint failure leaves a half-committed phone. This function powers the Option-B
pre-commit dry-run: it replays the EXACT rows the commit would write, inside ONE
transaction that ALWAYS rolls back, and collects EVERY Postgres constraint
violation (NOT NULL, CHECK range/enum/regex/conditional, FK, UNIQUE, datatype
width/precision) in a single pass.

It is GENERIC — no phone-specific logic. Python (`commit_plan_builder.py`) builds
the row plan reusing the commit's own row construction; Postgres validates it. The
real commit and the dry-run consume the same builder output, so they cannot drift.

Consumed by `commit_dry_run.run_commit_dry_run`, wired into
`validation_service.run_pre_commit_validation` as Check 6.

### DDL

Canonical source: `Backends/admin_backend/migrations/074_validate_commit_rows.sql`
(full function body stored there to avoid dollar-quote escaping in this log).
Summary: `mobile_specs.validate_commit_rows(p_writes jsonb) RETURNS jsonb`,
plpgsql, SECURITY DEFINER. Iterates the ordered p_writes array; resolves `$name`
tokens to captured parent PKs (missing capture -> row added to `blocked`);
INSERTs each row via `jsonb_populate_record` inside a per-write BEGIN..EXCEPTION
savepoint (collect-all); captures RETURNING PKs; on failure records
{ref,table,sqlstate,constraint,message} via GET STACKED DIAGNOSTICS; finally
raises SQLSTATE P0001 to force ROLLBACK, returning {ok,errors,blocked} read back
from PG_EXCEPTION_DETAIL. GRANT EXECUTE TO service_role.

### Design notes

- INSERT (explicit col list) SELECT ... FROM jsonb_populate_record() so only
  supplied columns are written and identity-PK DEFAULTs fire. Rowtype cast
  enforces real column types.
- Per-write savepoints collect ALL violations in one pass (not first-failure).
- Sentinel P0001 forces rollback; handler reads PG_EXCEPTION_DETAIL. Verified
  zero rows persist.
- Validates INSERT semantics, not upsert; recommit UNIQUE handling lives in the
  plan builder so the validator stays generic.
- Identity-sequence values consumed in a dry-run roll back leaving harmless gaps.

### Verification (live DB, via temp function, before recording)

- Valid multi-table plan (phones -> variant -> display, `$model_id` threaded):
  inserted + captured PK; blocked empty. Passed.
- Bad SAR (12.0 into numeric(3,2)): caught as 22003 numeric field overflow
  (datatype precision - a class the Python validator never caught). Passed.
- chk_cpu_cores violation: caught with exact constraint name + 23514. Passed.
- Child blocked when parent failed: reported in blocked, not a spurious FK. Passed.
- Post-run row counts: zero leftover on every test. Passed.

### Result

Pending sign-off. Not yet applied.

### Rollback

```sql
DROP FUNCTION IF EXISTS mobile_specs.validate_commit_rows(jsonb);
```


---

## Migration — YouTube Permanent Ban List (pipeline.youtube_banned_videos)

**Applied:** 2026-06-30 (via Supabase MCP `apply_migration`, two migrations: `youtube_banned_videos`, `youtube_banned_videos_grants`)
**Project:** `wpdnncabcyoelslhtqub`

### Why

YouTube search re-runs kept re-surfacing the same wrong-phone false positives. Deleting a
video in the Admin UI only removed the registry row for that run; the next `run_youtube_search`
re-discovered and re-registered it. A permanent, re-run-surviving ban was needed.

### What Changes

New table `pipeline.youtube_banned_videos` records permanently-banned videos by their stable
`yt_video_id` (NOT `video_registry_id`, which is deleted on ban and re-created on re-search).

Scope:
- `url_registry_id` SET  -> ban applies to that phone only (wrong-phone false positive)
- `url_registry_id` NULL -> GLOBAL ban (spam/clickbait channel; skipped for every phone)

### DDL

```sql
CREATE TABLE IF NOT EXISTS pipeline.youtube_banned_videos (
    ban_id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    yt_video_id       TEXT        NOT NULL,
    url_registry_id   INTEGER     REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    video_title       TEXT,
    reason            TEXT,
    banned_by         TEXT        DEFAULT 'admin',
    banned_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One ban per (video, scope). COALESCE folds NULL onto -1 so duplicate global
-- bans of the same video are also forbidden.
CREATE UNIQUE INDEX IF NOT EXISTS uq_youtube_banned_video_scope
    ON pipeline.youtube_banned_videos (yt_video_id, COALESCE(url_registry_id, -1));

CREATE INDEX IF NOT EXISTS idx_youtube_banned_url_registry
    ON pipeline.youtube_banned_videos (url_registry_id);
CREATE INDEX IF NOT EXISTS idx_youtube_banned_yt_video_id
    ON pipeline.youtube_banned_videos (yt_video_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON pipeline.youtube_banned_videos TO service_role;
GRANT USAGE, SELECT ON SEQUENCE pipeline.youtube_banned_videos_ban_id_seq TO service_role;
```

### Application-layer wiring (not in this migration)

- `repositories/youtube_banned_video_repository.py` — `get_banned_video_ids`, `ban_video`,
  `unban_video`, `list_banned_videos`.
- `services/youtube_search_orchestrator.py` — after dedup, BEFORE `_apply_transcript_cap`,
  banned ids are filtered out of the ranked candidate pool (step 4.6). This is what promotes
  the next-best non-banned candidate into the freed slot. Fail-open on lookup error.
- `api/youtube.py` — `POST /admin/youtube/video/{id}/ban` (bans then deletes the row),
  `GET /admin/youtube/banned` (unban view), `DELETE /admin/youtube/banned/{ban_id}` (unban).

### Verification

```sql
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='youtube_banned_videos'
ORDER BY ordinal_position;
-- Expect: ban_id(bigint,NO), yt_video_id(text,NO), url_registry_id(int,YES),
--         video_title(text,YES), reason(text,YES), banned_by(text,YES), banned_at(timestamptz,NO)
```

### Result

Applied 2026-06-30. Table, indexes, unique scope constraint, and service_role grants created
successfully. ✅

### Rollback

```sql
DROP TABLE IF EXISTS pipeline.youtube_banned_videos;
```

---

## Migration: add_get_lookup_pk_rpc

Applied 2026-06-30. Dedicated single-value PK resolver for lookup tables, used by
`/admin/lookup/values` (`_resolve_pk`). Fixes scalar-FK fields in the Jarvis rendered
panel (battery_type, cable_type, etc.) intermittently rendering raw integer IDs:
the previous PK came from `get_lookup_table_schema`, whose occasional empty return
under cold-start/parallel-load nulled every row id for that table, emptying the
frontend lookupMap and forcing the raw-int fallback. This RPC returns exactly the
PK column name from pg_index and cannot return an all-empty column set.

```sql
CREATE OR REPLACE FUNCTION public.get_lookup_pk(p_schema text, p_table text)
RETURNS text
LANGUAGE sql
STABLE
AS $func$
  SELECT a.attname::text
  FROM   pg_index i
  JOIN   pg_attribute a
         ON a.attrelid = i.indrelid
        AND a.attnum   = ANY(i.indkey)
  WHERE  i.indrelid = (quote_ident(p_schema) || '.' || quote_ident(p_table))::regclass
    AND  i.indisprimary
  LIMIT  1;
$func$;

GRANT EXECUTE ON FUNCTION public.get_lookup_pk(text, text) TO anon, authenticated, service_role;
```

### Rollback

```sql
DROP FUNCTION IF EXISTS public.get_lookup_pk(text, text);
```

---

## Migration: add_reverse_wired_charging_columns

Applied 2026-06-30. Adds reverse WIRED charging as a tracked spec (distinct from
reverse wireless), mirroring the existing reverse_wireless pair. Fixes the Jarvis
rendered panel showing a mislabeled "Reverse Charging" with no power field: the old
final_json carried a stray `charging.reverse_charging` boolean with no backing
column. Now there are real columns, and the extraction template (`spec_template.yaml`),
`field_mapping.py` priority map, `commit_orchestrator` Step 9, `spec_assembler`, and
frontend `fieldOrder.ts` all carry `reverse_wired_charging` + `reverse_wired_charging_power`.

```sql
ALTER TABLE mobile_specs.charging_specs
  ADD COLUMN IF NOT EXISTS reverse_wired_charging       boolean,
  ADD COLUMN IF NOT EXISTS reverse_wired_charging_power numeric;

COMMENT ON COLUMN mobile_specs.charging_specs.reverse_wired_charging IS
  'Whether the phone can output power over its wired (USB-C/OTG) port to charge another device.';
COMMENT ON COLUMN mobile_specs.charging_specs.reverse_wired_charging_power IS
  'Reverse wired (OTG) charging output power in Watts.';
```

Also back-patched existing `pipeline.final_merged_json` final_id=4: renamed the stray
`charging.reverse_charging` key to `reverse_wired_charging` and added
`reverse_wired_charging_power` (null).

### Rollback

```sql
ALTER TABLE mobile_specs.charging_specs
  DROP COLUMN IF EXISTS reverse_wired_charging,
  DROP COLUMN IF EXISTS reverse_wired_charging_power;
```

---

## Migration: add_ieee_protocols_to_wifi_standards

Applied 2026-06-30. Adds an `ieee_protocols` column to
`mobile_specs.lookup_wifi_standards` holding the cumulative, backward-compatible
IEEE 802.11 protocol letters supported by each Wi-Fi generation (a newer standard
supports all older protocols on its bands).

```sql
ALTER TABLE mobile_specs.lookup_wifi_standards
  ADD COLUMN IF NOT EXISTS ieee_protocols character varying;

COMMENT ON COLUMN mobile_specs.lookup_wifi_standards.ieee_protocols IS
  'Cumulative IEEE 802.11 protocol letters supported, backward-compatible (e.g. Wi-Fi 7 = a/b/g/n/ac/ax/be).';

UPDATE mobile_specs.lookup_wifi_standards SET ieee_protocols = 'a/b/g/n/ac/ax/be' WHERE wifi_standard = 'Wi-Fi 7';
UPDATE mobile_specs.lookup_wifi_standards SET ieee_protocols = 'a/b/g/n/ac/ax'    WHERE wifi_standard = 'Wi-Fi 6E';
UPDATE mobile_specs.lookup_wifi_standards SET ieee_protocols = 'a/b/g/n/ac/ax'    WHERE wifi_standard = 'Wi-Fi 6';
UPDATE mobile_specs.lookup_wifi_standards SET ieee_protocols = 'a/b/g/n/ac'       WHERE wifi_standard = 'Wi-Fi 5';
UPDATE mobile_specs.lookup_wifi_standards SET ieee_protocols = 'a/b/g/n'          WHERE wifi_standard = 'Wi-Fi 4';
UPDATE mobile_specs.lookup_wifi_standards SET ieee_protocols = 'a/b/g'            WHERE wifi_standard = 'Wi-Fi';
```

Resulting values: Wi-Fi 7 = a/b/g/n/ac/ax/be; Wi-Fi 6E = a/b/g/n/ac/ax; Wi-Fi 6 =
a/b/g/n/ac/ax; Wi-Fi 5 = a/b/g/n/ac; Wi-Fi 4 = a/b/g/n; legacy Wi-Fi = a/b/g.
(6 and 6E share the same letters; the 6E difference is the 6 GHz band, captured in
`default_bands`.)

### Rollback

```sql
ALTER TABLE mobile_specs.lookup_wifi_standards
  DROP COLUMN IF EXISTS ieee_protocols;
```

---

## Migration — Phase 2a: 7-band budget scheme + extra_preferences jsonb

**Applied:** 2026-06-14 via Supabase MCP (`apply_migration`).
**Reason:** Recommendation funnel redesign. (1) Expand budget bands from 5 to a
finer 7-band scheme that matches the Indian market. (2) Add a `jsonb` column to
`user.buyer_profiles` so new funnel-question answers can be stored without a
per-field migration during the iterative question-bank expansion.

### New 7-band budget scheme (INR)

| Band | Range |
|------|-------|
| ultra_budget     | 0 – 7,000 |
| budget           | 7,000 – 15,000 |
| midrange         | 15,000 – 25,000 |
| premium_midrange | 25,000 – 45,000 |
| flagship_killer  | 45,000 – 80,000 |
| flagship         | 80,000 – 120,000 |
| ultra_flagship   | 120,000 – (no ceiling) |

Replaces the old 5-band set (affordable/budget/mid/flagship_killer/flagship).
Code (`constants.py`, `utils/budget.py`, `question_bank.py`, `models.py`) updated
in lockstep to use the new band identifiers.

### SQL

```sql
-- 1. New 7-band budget_band CHECK
ALTER TABLE "user".buyer_profiles DROP CONSTRAINT buyer_profiles_budget_band_check;
ALTER TABLE "user".buyer_profiles ADD CONSTRAINT buyer_profiles_budget_band_check
  CHECK (budget_band IS NULL OR budget_band IN (
    'ultra_budget','budget','midrange','premium_midrange',
    'flagship_killer','flagship','ultra_flagship'));

-- 2. jsonb home for new iterative preference fields (no per-field migration)
ALTER TABLE "user".buyer_profiles
  ADD COLUMN extra_preferences jsonb NOT NULL DEFAULT '{}'::jsonb;
```

### Posture

`extra_preferences` is validated in Pydantic (code-side), not by DB CHECK — this
is intentional for the iterative phase. Once a new field's question is finalized,
it can be promoted to a typed column with its own CHECK constraint in a later
migration. No data loss; the single existing test row keeps its (now
re-interpreted) band value, which is throwaway.

### Verification

```sql
SELECT pg_get_constraintdef(oid) FROM pg_constraint
WHERE conname='buyer_profiles_budget_band_check';
-- Expect: 7-band IN-list

SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema='user' AND table_name='buyer_profiles'
  AND column_name='extra_preferences';
-- Expect: extra_preferences, jsonb
```

Applied 2026-06-14. 7-band CHECK + extra_preferences jsonb confirmed. ✅

### Rollback

```sql
ALTER TABLE "user".buyer_profiles DROP COLUMN extra_preferences;
ALTER TABLE "user".buyer_profiles DROP CONSTRAINT buyer_profiles_budget_band_check;
ALTER TABLE "user".buyer_profiles ADD CONSTRAINT buyer_profiles_budget_band_check
  CHECK (budget_band IS NULL OR budget_band IN
    ('affordable','budget','mid','flagship_killer','flagship'));
-- NOTE: rolling back the bands also requires reverting the code files.
```

---

## Migration — grant `anon` + `authenticated` RW on the `user` schema (fix 401)

**Applied:** 2026-06-14 via Supabase MCP (`apply_migration`).
**Reason:** Even after granting `user_backend_rw` to `authenticator`, the user
backend still got `401 Unauthorized` + `permission denied for schema user` on
`POST /conversation/start` and every other `user`-schema write.

### Root cause

The `.env` `SUPABASE_USER_BACKEND_KEY` is set to the project's PUBLISHABLE key
(`sb_publishable_...`), which resolves to the `anon` role — NOT the intended
`user_backend_rw` role. A `user_backend_rw` JWT was never minted. So PostgREST
authenticated every request as `anon`, which had no privileges on the `user`
schema. (The earlier `GRANT user_backend_rw TO authenticator` was correct and
remains in place, but is inert until/unless a real user_backend_rw JWT is used.)

### Chosen fix (Option B — dev/MVP)

Grant `anon` + `authenticated` read-write on the `user` schema so the
publishable key works as-is.

```sql
GRANT USAGE ON SCHEMA "user" TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "user" TO anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "user" TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA "user"
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA "user"
  GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated;
```

### Posture / SECURITY NOTE

⚠️ This is LOOSER than the intended design. Anyone with the public anon key can
read/write the `user` schema (conversations, profiles, messages, recommendation
results, analytics). Acceptable for development/MVP with no real traffic. For
production, mint a proper `user_backend_rw` JWT (signed with the project JWT
secret, `role` claim = `user_backend_rw`), put it in `.env`, and REVOKE these
anon/authenticated grants (rollback below). The `user` schema must also be in
Supabase → Settings → API → Exposed schemas for PostgREST to route to it.

### Verification

```sql
SELECT has_schema_privilege('anon','user','USAGE'),
       has_table_privilege('anon','user.conversations','INSERT');
-- Expect: true, true
```

Applied 2026-06-14. anon USAGE + INSERT on user tables confirmed. ✅

### Rollback

```sql
REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "user" FROM anon, authenticated;
REVOKE USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "user" FROM anon, authenticated;
REVOKE USAGE ON SCHEMA "user" FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA "user"
  REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA "user"
  REVOKE USAGE, SELECT ON SEQUENCES FROM anon, authenticated;
```

---

## Migration — grant `user_backend_rw` TO `authenticator` (fix 401 on `user` schema)

**Applied:** 2026-06-14 via Supabase MCP (`apply_migration`).
**Reason:** The user backend hit `401 Unauthorized` + `permission denied for
schema user` (`42501`) on `POST /conversation/start` and every other write to
the `user` schema (conversations, buyer_profiles, messages,
recommendation_results, analytics_events).

### Root cause

The user backend authenticates with a JWT whose role claim is `user_backend_rw`.
That custom role was already correctly configured:
- `USAGE` on the `user` schema ✅
- `SELECT/INSERT/UPDATE/DELETE` on all `user` tables ✅
- `SELECT` on `mobile_specs` / `pipeline` / `embeddings` / `public` ✅

BUT `user_backend_rw` had **not** been granted **to** the `authenticator` role.
PostgREST connects as `authenticator`, then `SET ROLE` to the JWT's role. If the
authenticator is not a member of the target role, that `SET ROLE` fails and
PostgREST returns 401 *before any table is touched* — which is why the error was
an auth (401) failure, not a table-level permission error.

### SQL

```sql
GRANT user_backend_rw TO authenticator;
```

### Posture

This is the standard Supabase pattern for a custom PostgREST role. It grants
NOTHING to `anon` or `authenticated` — least privilege is preserved; only the
properly-scoped `user_backend_rw` role becomes assumable by PostgREST. The role
remains NOLOGIN and read-only on the spec schemas (writes restricted to the
`user` schema by its existing table grants).

### Verification

```sql
SELECT bool_or(true) FROM pg_auth_members am
  JOIN pg_roles member ON member.oid = am.member
  JOIN pg_roles parent ON parent.oid = am.roleid
WHERE parent.rolname = 'user_backend_rw' AND member.rolname = 'authenticator';
-- Expect: true
```

Applied 2026-06-14. `authenticator` membership in `user_backend_rw` confirmed. ✅

### Rollback

```sql
REVOKE user_backend_rw FROM authenticator;
```

---

## Migration — grant `catalog` SELECT to `anon` + `authenticated` (fix 42501)

**Applied:** 2026-06-14 via Supabase MCP (`apply_migration`).
**Reason:** The user backend hit `permission denied for table phone_spec_blobs`
(`42501`) on `GET /products/filter-index`.

### Root cause

The Supabase API key (`SUPABASE_USER_BACKEND_KEY`) authenticates PostgREST as the
`anon` / `authenticated` role — NOT as the custom Postgres role `user_backend_rw`.
The original `catalog` migration granted SELECT only to `user_backend_rw`, so the
actual request role was denied. Confirmed by inspecting `mobile_specs`: there,
`anon` and `authenticated` each hold SELECT on all 92 tables, which is exactly why
the user backend can already read `mobile_specs`. The catalog grants were missing
that same pair.

### SQL

```sql
GRANT SELECT ON catalog.phone_spec_blobs TO anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA catalog
    GRANT SELECT ON TABLES TO anon, authenticated;
```

### Posture

`catalog` is public, read-only catalog data, so SELECT for anon/authenticated is
the intended safe posture (mirrors `mobile_specs`). Writes remain restricted to
`service_role` (the admin bake hook). `user_backend_rw` retains its SELECT grant
too (harmless; not on the active request path).

### Verification

```sql
SELECT grantee, privilege_type FROM information_schema.role_table_grants
WHERE table_schema='catalog' AND table_name='phone_spec_blobs'
ORDER BY grantee, privilege_type;
-- Expect anon=SELECT, authenticated=SELECT, service_role=ALL, user_backend_rw=SELECT
```

Applied 2026-06-14. anon + authenticated confirmed SELECT. ✅

---

## Migration 75 — `mobile_specs.commit_rows` (atomic transactional commit)

**Status: APPLIED** (2026-07-03, via Supabase MCP: `075_commit_rows` +
`075b_commit_rows_recommit`). Full DDL in
`Backends/admin_backend/migrations/075_commit_rows.sql`.

**Signature: `mobile_specs.commit_rows(p_writes jsonb, p_replace jsonb DEFAULT NULL)`.**
The `p_replace` param enables atomic re-commit: `{"table":"mobile_specs.phones",
"match":{"brand_id":N,"model_name":"X"}}` deletes the existing phone first (children
cascade via ON DELETE CASCADE), then inserts the fresh plan — all in one
transaction. Makes "fix a value and press commit again" safe and non-duplicating.
Verified live (rolled back): fresh insert, re-commit of already-committed S25
(count stayed 1), and bad-SAR abort left zero rows.

### Purpose

Replaces the old sequential idempotent-saga in `commit_orchestrator.run_db_commit`
(~40 independent PostgREST upserts, no transaction, half-commit risk) with a single
transactional RPC. `commit_rows` is the COMMITTING sibling of `validate_commit_rows`
(Migration 74): it executes the exact same ordered write plan produced by
`commit_plan_builder.build_commit_plan`, but COMMITs instead of rolling back.

Because the whole write sequence runs inside one plpgsql function, Postgres wraps it
in one implicit transaction: every row is written (COMMIT) or, on ANY error, the
whole thing aborts (ROLLBACK). No more half-committed phones. The dry-run
(validate_commit_rows) and the real commit (commit_rows) consume the same plan, so
they cannot drift.

### Signature / behaviour

`mobile_specs.commit_rows(p_writes jsonb) RETURNS jsonb`, plpgsql, SECURITY DEFINER.
Resolves `$name` tokens to captured parent PKs (an unresolved capture is a HARD
error here, unlike validate_commit_rows which collects it as `blocked` — a real
commit must never silently skip a child). INSERTs each row via
`jsonb_populate_record` (explicit col list so identity-PK DEFAULTs fire), captures
RETURNING PKs (notably `model_id`). Returns
`{ok, model_id, rows_inserted, tables_written, captures}` on success. On any failure
the error propagates, aborting the transaction (nothing written); the Python caller
(`run_db_commit`) marks `db_commit_runs` failed and re-raises. GRANT EXECUTE TO
service_role.

### Python wiring (already applied on disk)

- `commit_orchestrator.run_db_commit`: Steps 4–20b (the ~40 `_t(upsert_*)` saga
  calls) replaced by `build_commit_plan(final_json, brand_id)` +
  `mobile_specs.commit_rows` RPC. Steps 0–2.5 (fetch, pre-commit validation, audit
  row, staging resolve) and Steps 21–24 (mark experiences, url_registry marker,
  audit completed, bake blob, Run C) are unchanged. `_resolve_fk`,
  `_resolve_array_fk`, `_copy_if_present`, `_DISPLAY_TYPE_TO_POSITION` are retained
  (imported by commit_plan_builder). The unused `upsert_*`/`insert_*` imports were
  trimmed.

### Verification (live DB, via manually-rolled-back probe, before recording)

- Valid plan (phones -> variant, `$model_id` threaded): inserted, returned
  `model_id`, `rows_inserted`, `tables_written`. Passed.
- Wrapped in a manual BEGIN/ROLLBACK so nothing persisted. Passed.

### Result

Pending sign-off. Not yet applied.

### Rollback

```sql
DROP FUNCTION IF EXISTS mobile_specs.commit_rows(jsonb);
```

---

## Gate cleanup (code-side) — `experience_entries_reviewed` removed from the commit gate

**Status: code applied on disk. DB column drop pending (optional follow-up).**

`experience_entries_reviewed` was redundant with `experience_human_approved` — both
are set TRUE together by `approve_experiences` and FALSE together by
`reset_experience_approval`, never independently. It has been removed from the gate
logic so the commit gate is now FOUR conditions
(`has_unresolved_conflicts`, `pending_staging_values`, `spec_human_approved`,
`experience_human_approved`):

- `validation_service.run_pre_commit_validation` Check 3 gate loop — tuple removed.
- `extraction_repository._recompute_ready_for_commit` — no longer selects or requires
  the column.
- `approval.get_approval_package._GATE_KEYS` — key removed.

The column still exists on `pipeline.final_merged_json` (`NOT NULL DEFAULT false`) and
is still written by `approve_experiences` (harmless — it just mirrors
`experience_human_approved` and no longer gates anything). Dropping the column
entirely is an optional follow-up migration:

```sql
-- Optional follow-up (after confirming nothing else reads the column):
-- ALTER TABLE pipeline.final_merged_json DROP COLUMN experience_entries_reviewed;
```


