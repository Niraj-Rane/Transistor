# Global Pipeline Run Tracking Mechanism
**System Design — TechAdvisor Admin Backend**
**Version:** 1.0 (v1 scope — single admin, polling-based)

---

## 1. Purpose

### Problem

The current pipeline is fire-and-forget. Once an admin triggers Run A, Run B, or a YouTube transcript fetch, there is no way to:
- Know what stage the pipeline is currently executing
- See progress (e.g. 7 of 10 transcripts processed)
- Know how long it has been running
- Know what failed and why without reading server logs
- Distinguish a hung run from a slow one

### What This Solves

- Admin sees a live progress bar for any active run
- Each pipeline phase updates a single row as it executes
- Admin can poll `GET /pipeline/run-status/{run_id}` from the UI
- Failures surface structured error reasons (not raw exceptions)
- Completed runs remain queryable for post-run audit

### Scope

This is a v1 design for a single admin, single-worker deployment. It uses database-backed state and HTTP polling. WebSockets and SSE are explicitly deferred.

---

## 2. Data Model

### Table: `pipeline.pipeline_runs`

```sql
CREATE TABLE pipeline.pipeline_runs (
    run_id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    url_registry_id     INT         NOT NULL
                        REFERENCES  pipeline.url_registry(url_registry_id)
                        ON DELETE   CASCADE,

    run_type            TEXT        NOT NULL
                        CHECK (run_type IN (
                            'run_a',
                            'run_b',
                            'run_all',
                            'youtube_fetch',
                            'normalise',
                            'enrich',
                            'resolve_conflicts'
                        )),

    status              TEXT        NOT NULL DEFAULT 'running'
                        CHECK (status IN (
                            'running',
                            'completed',
                            'partial',
                            'failed'
                        )),

    -- Current execution position (updated in real-time during run)
    current_stage       TEXT,               -- e.g. "assembling_sources", "gemini_call"
    current_step        TEXT,               -- human-readable status line for UI

    -- Progress counters (meaningful for batch runs like run_b, youtube_fetch)
    total_items         INT,                -- total transcripts / videos / etc.
    processed_items     INT         NOT NULL DEFAULT 0,
    failed_items        INT         NOT NULL DEFAULT 0,

    -- Structured error log — array of {stage, message, item_id?}
    error_summary       JSONB       NOT NULL DEFAULT '[]'::jsonb,

    -- Linked run IDs for cross-reference with existing tables
    spec_extraction_run_id      INT REFERENCES pipeline.spec_extraction_runs(run_id),
    normalization_run_id        INT REFERENCES pipeline.normalization_runs(normalization_run_id),
    enrichment_run_id           INT REFERENCES pipeline.enrichment_runs(enrichment_run_id),

    -- Timestamps
    started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at        TIMESTAMPTZ,

    CONSTRAINT pipeline_runs_items_check
        CHECK (processed_items >= 0 AND failed_items >= 0)
);

-- Index for fast lookup by url_registry_id (most common query pattern)
CREATE INDEX idx_pipeline_runs_url_registry
    ON pipeline.pipeline_runs(url_registry_id, started_at DESC);

-- Auto-update updated_at on any row change
CREATE OR REPLACE FUNCTION pipeline.update_pipeline_runs_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pipeline_runs_updated_at
    BEFORE UPDATE ON pipeline.pipeline_runs
    FOR EACH ROW
    EXECUTE FUNCTION pipeline.update_pipeline_runs_updated_at();
```

### Stage Name Constants

Define these in `app/core/constants.py` and use everywhere:

```python
# Pipeline run stage names — used in current_stage updates
class PipelineStage:
    # Run A stages
    ASSEMBLING_SOURCES    = "assembling_sources"
    GEMINI_EXTRACTION     = "gemini_extraction"
    BUILDING_SPEC_JSON    = "building_spec_json"
    SAVING_OUTPUT         = "saving_output"

    # Run B stages
    EXPERIENCE_EXTRACTION = "experience_extraction"
    TRANSCRIPT_FETCH      = "transcript_fetch"

    # YouTube stages
    LLM_CLASSIFICATION    = "llm_classification"
    TRANSCRIPT_PIPELINE   = "transcript_pipeline"

    # Other stages
    NORMALISING           = "normalising"
    ENRICHING             = "enriching"
    RESOLVING_CONFLICTS   = "resolving_conflicts"
```

---

## 3. Repository Layer

### New file: `app/repositories/pipeline_run_repository.py`

```python
import asyncio
from app.core.supabase_client import get_client
from app.core.db_retry import db_call_with_retry

def create_pipeline_run(
    url_registry_id: int,
    run_type: str,
    total_items: int | None = None,
) -> str:
    """Creates a new pipeline_runs row. Returns run_id (UUID string)."""
    result = (
        get_client()
        .schema("pipeline")
        .table("pipeline_runs")
        .insert({
            "url_registry_id": url_registry_id,
            "run_type":        run_type,
            "status":          "running",
            "total_items":     total_items,
        })
        .execute()
    )
    if not result.data:
        raise RuntimeError(f"create_pipeline_run: insert failed for run_type={run_type!r}")
    return result.data[0]["run_id"]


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
    """Partial update on a pipeline_runs row. Only non-None fields are written."""
    payload: dict = {}
    if current_stage      is not None: payload["current_stage"]           = current_stage
    if current_step       is not None: payload["current_step"]            = current_step
    if processed_items    is not None: payload["processed_items"]         = processed_items
    if failed_items       is not None: payload["failed_items"]            = failed_items
    if status             is not None: payload["status"]                  = status
    if completed_at       is not None: payload["completed_at"]            = completed_at
    if error_summary      is not None: payload["error_summary"]           = error_summary
    if spec_extraction_run_id is not None:
        payload["spec_extraction_run_id"] = spec_extraction_run_id
    if normalization_run_id is not None:
        payload["normalization_run_id"]   = normalization_run_id
    if enrichment_run_id  is not None:
        payload["enrichment_run_id"]      = enrichment_run_id

    if not payload:
        return

    (
        get_client()
        .schema("pipeline")
        .table("pipeline_runs")
        .update(payload)
        .eq("run_id", run_id)
        .execute()
    )


def fetch_pipeline_run(run_id: str) -> dict | None:
    """Fetches a single pipeline_runs row by run_id."""
    result = (
        get_client()
        .schema("pipeline")
        .table("pipeline_runs")
        .select("*")
        .eq("run_id", run_id)
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


def fetch_recent_pipeline_runs(url_registry_id: int, limit: int = 10) -> list[dict]:
    """Returns the N most recent runs for a phone, ordered by started_at DESC."""
    result = (
        get_client()
        .schema("pipeline")
        .table("pipeline_runs")
        .select("run_id, run_type, status, current_stage, current_step, "
                "total_items, processed_items, failed_items, "
                "started_at, updated_at, completed_at, error_summary")
        .eq("url_registry_id", url_registry_id)
        .order("started_at", desc=True)
        .limit(limit)
        .execute()
    )
    return result.data or []
```

---

## 4. Orchestrator Update Flow

### Design Principle

Updates are **fire-and-forget** — never awaited in the hot path. A DB update failure for run tracking must never crash the extraction pipeline itself.

### Helper function (add to each orchestrator):

```python
async def _track(run_id: str | None, **kwargs) -> None:
    """Non-blocking pipeline run status update. Swallows all errors."""
    if run_id is None:
        return
    try:
        await asyncio.to_thread(update_pipeline_run, run_id, **kwargs)
    except Exception as exc:
        logger.debug("_track: update_pipeline_run failed silently: %s", exc)
```

### Run A — `extraction_run_a.py`

```python
async def run_spec_extraction(
    url_registry_id: int,
    ...,
    run_id: str | None = None,      # NEW parameter
) -> dict:

    # Step 0: Gate check
    await _track(run_id, current_stage=PipelineStage.ASSEMBLING_SOURCES,
                 current_step="Checking extraction gate...")

    # Step 5: Source assembly
    await _track(run_id, current_stage=PipelineStage.ASSEMBLING_SOURCES,
                 current_step="Assembling source documents...")

    # Step 8: Gemini call
    await _track(run_id, current_stage=PipelineStage.GEMINI_EXTRACTION,
                 current_step="Sending to Gemini for extraction...")

    # Step 10: Build spec JSON
    await _track(run_id, current_stage=PipelineStage.BUILDING_SPEC_JSON,
                 current_step="Building spec JSON with evidence...")

    # Step 12: Save output
    await _track(run_id, current_stage=PipelineStage.SAVING_OUTPUT,
                 current_step="Saving extraction output to database...")

    # On completion
    await _track(run_id, status="completed", completed_at=_now_iso(),
                 spec_extraction_run_id=spec_run_id)

    # On failure
    await _track(run_id, status="failed", completed_at=_now_iso(),
                 error_summary=[{"stage": current_stage, "message": str(exc)}])
```

### Run B — `extraction_run_b.py`

```python
async def run_experience_extraction_batch(
    url_registry_id: int,
    ...,
    run_id: str | None = None,      # NEW parameter
) -> dict:

    transcripts = await fetch_transcripts(...)
    total = len(transcripts)
    await _track(run_id, total_items=total,
                 current_stage=PipelineStage.EXPERIENCE_EXTRACTION,
                 current_step=f"Starting experience extraction for {total} transcripts...")

    processed = 0
    failed = 0

    async def _tracked_single(transcript_id: int, ...) -> dict:
        nonlocal processed, failed
        await _track(run_id,
                     current_step=f"Extracting experiences from transcript {transcript_id}...")
        result = await _run_single_transcript(transcript_id, ...)
        if result.get("success"):
            processed += 1
        else:
            failed += 1
        await _track(run_id, processed_items=processed, failed_items=failed)
        return result

    results = await asyncio.gather(*[
        _tracked_single(t["raw_transcript_id"], ...) for t in transcripts
    ], return_exceptions=True)

    final_status = "completed" if failed == 0 else "partial" if processed > 0 else "failed"
    await _track(run_id, status=final_status, completed_at=_now_iso())
```

### YouTube Fetch — `youtube.py`

```python
async def trigger_fetch_transcripts_for_model(...) -> dict:
    run_id = await asyncio.to_thread(
        create_pipeline_run, url_registry_id, "youtube_fetch", total_items=len(target_ids)
    )

    processed = 0
    failed = 0

    for vid_id in target_ids:
        await asyncio.to_thread(update_pipeline_run, run_id,
            current_stage=PipelineStage.TRANSCRIPT_PIPELINE,
            current_step=f"Fetching transcript for video {vid_id}...",
            processed_items=processed,
        )
        result = await _run_with_retry(vid_id, url_registry_id)
        if result["status"] == "ok":
            processed += 1
        elif result["status"] == "failed":
            failed += 1
        ...

    final_status = "completed" if failed == 0 else "partial" if processed > 0 else "failed"
    await asyncio.to_thread(update_pipeline_run, run_id,
        status=final_status,
        processed_items=processed,
        failed_items=failed,
        completed_at=_now_iso(),
    )
    return {"run_id": run_id, ...}
```

---

## 5. API Design

### Endpoint 1 — Start a Run (existing endpoints, updated)

All existing trigger endpoints (`POST /extraction/run-a`, `POST /extraction/run-b`, etc.) now create a `pipeline_runs` row and include `run_id` in their response:

```json
// POST /extraction/run-a
// Response:
{
  "success": true,
  "run_id": "550e8400-e29b-41d4-a716-446655440000",
  "spec_run_id": 142,
  "message": "Run A extraction complete.",
  ...
}
```

### Endpoint 2 — Fetch Run Status

```
GET /pipeline/run-status/{run_id}
```

**Response (running):**
```json
{
  "run_id":          "550e8400-e29b-41d4-a716-446655440000",
  "run_type":        "run_b",
  "status":          "running",
  "current_stage":   "experience_extraction",
  "current_step":    "Extracting experiences from transcript 7...",
  "processed":       7,
  "total":           10,
  "failed":          1,
  "elapsed_seconds": 134,
  "completed_at":    null,
  "error_summary":   [
    {"stage": "experience_extraction", "message": "Gemini timeout for transcript 3"}
  ]
}
```

**Response (completed):**
```json
{
  "run_id":          "550e8400-e29b-41d4-a716-446655440000",
  "run_type":        "run_b",
  "status":          "completed",
  "current_stage":   "experience_extraction",
  "current_step":    "Done.",
  "processed":       10,
  "total":           10,
  "failed":          0,
  "elapsed_seconds": 189,
  "completed_at":    "2026-04-26T12:34:56Z",
  "error_summary":   []
}
```

**Implementation in `app/api/extraction.py`:**

```python
@router.get("/run-status/{run_id}")
async def get_run_status(run_id: str) -> dict:
    row = await asyncio.to_thread(fetch_pipeline_run, run_id)
    if row is None:
        raise HTTPException(status_code=404, detail=f"run_id={run_id!r} not found.")

    started_at = row.get("started_at")
    elapsed = 0
    if started_at:
        from datetime import datetime, timezone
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
        "completed_at":    row.get("completed_at"),
        "error_summary":   row.get("error_summary") or [],
    }
```

### Endpoint 3 — Recent Runs for a Phone

```
GET /pipeline/recent-runs?url_registry_id={id}&limit=5
```

Returns last N runs for a phone. Used by admin UI to show run history.

---

## 6. UI Behavior

### Component Structure

```
PipelineTracker
├── StageIndicator         (current_stage → human label)
├── StepText               ("Extracting experiences from transcript 7...")
├── ProgressBar            (processed / total × 100%)
├── ElapsedTimer           (elapsed_seconds, counts up while status=running)
├── StatusBadge            (running / completed / partial / failed)
└── ErrorList              (error_summary items, collapsed by default)
```

### Stage Display Mapping

```javascript
const STAGE_LABELS = {
  "assembling_sources":   "Preparing Sources",
  "gemini_extraction":    "Gemini Extraction",
  "building_spec_json":   "Building Spec JSON",
  "saving_output":        "Saving to Database",
  "experience_extraction":"Experience Extraction",
  "transcript_fetch":     "Fetching Transcripts",
  "llm_classification":   "LLM Classification",
  "transcript_pipeline":  "Transcript Pipeline",
  "normalising":          "Normalising",
  "enriching":            "Enriching",
  "resolving_conflicts":  "Resolving Conflicts",
};
```

### Progress Bar

```
• For run_b and youtube_fetch: (processed / total) × 100%
• For run_a: indeterminate animation (no discrete items)
  → Use stage-based steps instead (4 stages, each worth 25%)
```

### Claude-style Step Indicator

Display completed/active/pending stages as a vertical list:

```
✓ Preparing Sources
⟳ Gemini Extraction           ← animated pulse
○ Building Spec JSON
○ Saving to Database
```

Map `current_stage` to which step is `⟳`. All stages before it are `✓`. All after are `○`.

### Elapsed Timer

Start counting from `started_at`. Count up in seconds every 1 second (client-side). Do not rely on server for elapsed calculation — avoid clock drift issues.

### Status Colors

| Status | Color | Icon |
|---|---|---|
| running | Blue | ⟳ |
| completed | Green | ✓ |
| partial | Yellow | ⚠ |
| failed | Red | ✗ |

---

## 7. Failure Handling

### Partial Success

When some items succeed and some fail, `status = "partial"`.

Display:
```
⚠ Partial Success
9 of 10 transcripts processed
1 failed (see details below)

▼ Failures:
  • Transcript #3: Gemini timeout after 90s
```

### Retry Visibility

Each run creates a new `run_id`. When an admin retries, the new run appears at the top of the recent runs list. The old failed run remains visible. Admin can see that the retry succeeded.

### Hung Run Detection (client-side)

```javascript
// If status is "running" but updated_at hasn't changed in 5 minutes, show warning
const isStale = (
  row.status === "running" &&
  (Date.now() - new Date(row.updated_at).getTime()) > 5 * 60 * 1000
);
if (isStale) showWarning("This run may be stuck. Consider re-triggering.");
```

---

## 8. Polling Strategy

### Parameters

```javascript
const POLL_INTERVAL_MS = 1500;     // 1.5 seconds while running
const POLL_INTERVAL_IDLE_MS = 0;   // Stop polling when completed/failed/partial
```

### Implementation

```javascript
async function pollRunStatus(run_id, onUpdate) {
  let intervalId;
  const poll = async () => {
    const data = await fetch(`/pipeline/run-status/${run_id}`).then(r => r.json());
    onUpdate(data);
    if (["completed", "failed", "partial"].includes(data.status)) {
      clearInterval(intervalId);
    }
  };
  await poll();  // immediate first call
  intervalId = setInterval(poll, POLL_INTERVAL_MS);
  return () => clearInterval(intervalId);  // cleanup function
}
```

### Why Polling (not WebSockets)

| Consideration | Polling | WebSocket |
|---|---|---|
| Complexity | Simple | Complex (connection management, reconnect logic) |
| Admin count | 1 | N/A at this scale |
| Infrastructure | None | Requires ws handler, keepalive |
| Reliability | Predictable | Connection drops need handling |
| Mobile support | ✓ | Extra complexity |

At single-admin scale, 1.5s polling adds ~40 trivial DB reads per minute. Not worth the complexity of WebSockets. Upgrade to SSE or WebSocket when concurrent admin sessions are needed.

---

## 9. Performance Considerations

### DB Write Frequency

Each stage update fires one `UPDATE` to `pipeline_runs`. For Run B with 10 transcripts:
- 1 initial INSERT
- ~30 UPDATEs during execution (3 per transcript × 10)
- 1 final UPDATE on completion

Total: 32 DB operations. Negligible.

### Index on `url_registry_id`

The index `idx_pipeline_runs_url_registry` on `(url_registry_id, started_at DESC)` ensures recent run queries are fast even with hundreds of historical runs.

### Row Retention

No automatic cleanup is specified. Rows accumulate indefinitely in v1. When the table exceeds ~10,000 rows (months of usage at this scale), consider:
```sql
DELETE FROM pipeline.pipeline_runs
WHERE completed_at < now() - interval '90 days';
```

---

## 10. Migration

```sql
-- Run this in Supabase SQL editor as Migration 7
-- (After Database_migration.md Migrations 1–6)

CREATE TABLE pipeline.pipeline_runs (
    run_id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    url_registry_id     INT         NOT NULL
                        REFERENCES  pipeline.url_registry(url_registry_id)
                        ON DELETE   CASCADE,
    run_type            TEXT        NOT NULL
                        CHECK (run_type IN (
                            'run_a', 'run_b', 'run_all',
                            'youtube_fetch', 'normalise',
                            'enrich', 'resolve_conflicts'
                        )),
    status              TEXT        NOT NULL DEFAULT 'running'
                        CHECK (status IN ('running', 'completed', 'partial', 'failed')),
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
    CONSTRAINT pipeline_runs_items_check
        CHECK (processed_items >= 0 AND failed_items >= 0)
);

CREATE INDEX idx_pipeline_runs_url_registry
    ON pipeline.pipeline_runs(url_registry_id, started_at DESC);

CREATE OR REPLACE FUNCTION pipeline.update_pipeline_runs_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pipeline_runs_updated_at
    BEFORE UPDATE ON pipeline.pipeline_runs
    FOR EACH ROW
    EXECUTE FUNCTION pipeline.update_pipeline_runs_updated_at();
```
