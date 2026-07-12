# Feature: Skip-Enrichment Fast-Path (`/promote-normalized`)

## Context

This codebase is a Python FastAPI admin backend for a mobile phone specs pipeline.
The pipeline flow is:

```
Run A (extraction) → Normalisation → Gap Analysis → Enrichment → Conflict Resolution → final_merged_json → Admin UI
```

We are adding a **skip-enrichment fast-path** that lets the admin bypass Gap Analysis,
Enrichment, and Conflict Resolution entirely, and promote the `normalized_spec_json`
directly to `final_merged_json` so it can be reviewed in the Admin UI immediately.

---

## Files to Read First

Before writing any code, read these files in full:

1. `app/api/extraction.py`
2. `app/services/conflict_resolver.py`
3. `app/repositories/extraction_repository.py`

Understand the existing patterns before making any changes.

---

## Changes Required

### Change 1 — `app/services/conflict_resolver.py`

Add a new async function `promote_normalized_to_final` at the bottom of the file,
after all existing functions.

**Signature:**
```python
async def promote_normalized_to_final(normalized_id: int) -> dict:
```

**Logic:**
1. Fetch the normalized spec row using the existing `fetch_normalized_spec` repository
   function (already used elsewhere in this file). Wrap in `asyncio.to_thread`.
2. If the row is `None` or not found, raise `ValueError(f"normalized_id={normalized_id} not found")`.
3. Extract from the row:
   - `url_registry_id = norm_row["url_registry_id"]`
   - `normalized_json = norm_row.get("normalized_json") or {}`
4. Call the existing `upsert_final_merged_json` repository function (already used in
   `build_final_merged_json`) with this payload:
   ```python
   {
       "normalized_id":       normalized_id,
       "url_registry_id":     url_registry_id,
       "merged_json":         normalized_json,
       "conflict_count":      0,
       "auto_resolved_count": 0,
       "fill_count":          0,
       "flagged_count":       0,
       "concordant_count":    0,
       "promoted_directly":   True,
   }
   ```
   Wrap in `asyncio.to_thread`.
5. Return:
   ```python
   {
       "final_id":            <int returned by upsert_final_merged_json>,
       "flagged_count":       0,
       "auto_resolved_count": 0,
       "fill_count":          0,
       "concordant_count":    0,
   }
   ```

**Do NOT modify** `detect_and_resolve_conflicts` or `build_final_merged_json`.

**Logging:** Add two log lines using the existing `logger`:
- `INFO` at start: `"promote_normalized_to_final: START normalized_id=%d"`
- `INFO` at end: `"promote_normalized_to_final: COMPLETE normalized_id=%d final_id=%d"`

---

### Change 2 — `app/api/extraction.py`

Add a new endpoint `POST /extraction/promote-normalized` in the **Phase 6** section
of the file, directly after the `/enrich` endpoint block.

**Request model** (add with the other models at the top of the Phase 6 section):
```python
class PromoteNormalizedRequest(BaseModel):
    normalized_id: int
```

**Response model:** Reuse the existing `ResolveConflictsResponse` — do not create
a new one.

**Import:** Add `promote_normalized_to_final` to the existing import from
`app.services.conflict_resolver` at the top of the file.

**Handler:**
```python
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
```

---

### Change 3 — `app/repositories/extraction_repository.py` (only if needed)

Check whether `upsert_final_merged_json` already accepts a `promoted_directly` key
in its payload dict. If it passes the dict through to Supabase as-is (i.e. does a
`table.upsert(payload)` call), no change is needed — Supabase will accept the extra
column as long as the `final_merged_json` table has a `promoted_directly boolean`
column.

If the function constructs its own dict internally and ignores extra keys, add
`"promoted_directly": payload.get("promoted_directly", False)` to its internal dict.

**Do not make any other changes to this file.**

---

## What NOT to Change

- `detect_and_resolve_conflicts` — untouched
- `build_final_merged_json` — untouched
- `run_enrichment` — untouched
- `detect_missing_fields` (gap analyzer) — untouched
- `run_normalisation` — untouched
- Any other service, repository, or API file not listed above

---

## Database

The `final_merged_json` table needs a `promoted_directly boolean DEFAULT false` column
if it doesn't already have one. Check the existing table definition. If the column is
missing, write the migration SQL as a comment at the top of your response but do NOT
run it — just flag it so the developer can apply it manually:

```sql
-- Run this migration if promoted_directly column does not exist:
ALTER TABLE pipeline.final_merged_json
ADD COLUMN IF NOT EXISTS promoted_directly boolean DEFAULT false;
```

---

## Verification Checklist

After implementing, confirm each of these:

- [ ] `promote_normalized_to_final` is importable from `app/services/conflict_resolver.py`
- [ ] `POST /extraction/promote-normalized` is registered on the router
- [ ] The endpoint appears in the Phase 6 section of `extraction.py`, after `/enrich`
- [ ] `ResolveConflictsResponse` is reused — no new response model created
- [ ] `promote_normalized_to_final` import is added to the `conflict_resolver` import line
- [ ] No existing endpoints or functions are modified
- [ ] Logger calls use the existing `logger` instance in each file
- [ ] Rate limit decorator `@limiter.limit("20/minute")` is present on the new endpoint
