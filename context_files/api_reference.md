# SpecAI Admin Backend — API Reference

**Source:** `raw_pipeline_dev/admin_backend/app/api/`
**Base URL:** `http://localhost:8000`
**Last updated:** after 11-fix patch batch

---

## Critical Notes

### Auth — `/approval/*` only

Only endpoints under `/approval/` require auth headers. All others (`/admin/*`, `/extraction/*`) need only `Content-Type: application/json`.

```
X-API-Key:    <NEXT_PUBLIC_ADMIN_API_KEY>
X-Admin-User: admin
```

### Endpoints Not Yet Built

| Endpoint                                                 | Blocks                         |
| -------------------------------------------------------- | ------------------------------ |
| `GET /admin/lookup/schema`                             | Phase 11 (Staged Queue wizard) |
| `GET /admin/lookup/values`                             | Phase 11 (Staged Queue wizard) |
| `GET /admin/sites` does not return `url_registry_id` | See note below                 |
| `GET /admin/products`                                  | Phase 14                       |
| `GET /admin/products/{model_id}`                       | Phase 14                       |

### `url_registry_id` — how the frontend gets it

`GET /admin/models` now returns `url_registry_id` per model (the gsmarena anchor row's `url_id`). `GET /admin/sites` still does not. For Jarvis-phase endpoints that need `url_registry_id`, read it from `GET /approval/phone/{final_id}` → `url_registry_id` (top-level field on the response).

---

## Admin Lookup (`/admin`)

### `GET /admin/health/db`

**Auth:** None

**Response `200`:**

```json
{ "status": "ok" }
```

**Response `500`:** `{ "detail": "DB connection failed: <error>" }`

---

### `GET /admin/brands`

All distinct brands, sorted A→Z.

**Auth:** None

**Response `200`:**

```json
{ "brands": ["Apple", "CMF", "Google", "Motorola", "OnePlus", "Samsung"] }
```

---

### `GET /admin/models?brand=<brand>`

All models for a brand with aggregate color and `url_registry_id`.

**Auth:** None

**Response `200`:**

```json
{
  "models": [
    { "model_name": "Galaxy S25",       "url_registry_id": 42, "color": "green"  },
    { "model_name": "Galaxy S25 Ultra", "url_registry_id": 43, "color": "yellow" },
    { "model_name": "Galaxy S25+",      "url_registry_id": 44, "color": "red"    }
  ]
}
```

> `url_registry_id` is the gsmarena anchor row's `url_id` — the first row seen per model_name. This is the id used throughout the pipeline as the canonical phone identifier.

**`color` logic:**

| Condition                  | `color`    |
| -------------------------- | ------------ |
| All sites`not_scraped`   | `"red"`    |
| Mix of done and not-done   | `"orange"` |
| All sites`scraped_raw`   | `"yellow"` |
| All sites`stored_mainDB` | `"green"`  |

---

### `GET /admin/sites?brand=<brand>&model=<model>`

All source sites for a brand + model.

**Auth:** None

**Response `200`:**

```json
{
  "sites": [
    {
      "site_name":    "gsmarena",
      "display_name": "GSMArena",
      "status":       "scraped_raw",
      "badge_color":  "green"
    }
  ]
}
```

**`status` values:** `not_scraped` · `currently_scraping` · `scraped_raw` · `stored_mainDB`

**`badge_color`:** `"red"` (not_scraped) · `"blue"` (currently_scraping) · `"green"` (scraped_raw or stored_mainDB)

> No `url_registry_id` returned. Not needed — `POST /admin/scrape` resolves it internally.

---

## Scraper (`/admin`)

### `POST /admin/scrape`

**Auth:** None

**Request body:**

```json
{
  "brand":      "Samsung",
  "model_name": "Galaxy S25 Ultra",
  "site_name":  "gsmarena"
}
```

> Fields are `model_name` and `site_name`. No `url_registry_id`.

**Response `200`:**

```json
{
  "success":      true,
  "execution_id": 42,
  "message":      "Scrape completed successfully"
}
```

> Only these three fields. No `exec_count`, `duration_seconds`, `site`, or `model` in response.

**Response `409`:** `{ "detail": "Scrape already in progress for this source." }`

**Response `500`:** `{ "detail": "<error message>" }`

---

## YouTube (`/admin/youtube`)

### `GET /admin/youtube/phones?brand=<brand>`

**Auth:** None

**Response `200`:**

```json
{
  "phones": [
    {
      "brand":              "Samsung",
      "model_name":         "Galaxy S25 Ultra",
      "url_registry_id":    42,
      "last_searched_at":   "2025-01-15T10:30:00Z",
      "search_count":       3,
      "last_search_status": "success_with_results",
      "videos_total":       8,
      "videos_fetched_raw": 5,
      "videos_failed":      1,
      "videos_not_fetched": 2
    }
  ]
}
```

`last_searched_at` and `last_search_status` are `null` if never searched.

---

### `GET /admin/youtube/videos?brand=<brand>&model=<model>`

**Auth:** None

**Response `200`:**

```json
{
  "videos": [
    {
      "video_registry_id": 101,
      "yt_video_id":       "dQw4w9WgXcQ",
      "video_url":         "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "video_title":       "Galaxy S25 Ultra Review",
      "published_at":      "2025-01-10T08:00:00Z",
      "status":            "fetched_raw",
      "badge_color":       "green",
      "channel_name":      "Trakin Tech English",
      "channel_handle":    "@TrakinTechEnglish",
      "language":          "English"
    }
  ]
}
```

**`status`:** `not_fetched` · `currently_fetching` · `fetched_raw` · `failed`

**`badge_color`:** `"gray"` · `"yellow"` · `"green"` · `"red"`

**Response `404`:** No GSMArena anchor exists for this phone.

---

### `POST /admin/youtube/search`

**Auth:** None

**Request body:**

```json
{
  "brand":        "Samsung",
  "model_name":   "Galaxy S25 Ultra",
  "triggered_by": "admin_manual"
}
```

`triggered_by`: `"initial"` · `"admin_manual"` · `"scheduled"`

**Response `200`:**

```json
{
  "success":               true,
  "search_log_id":         12,
  "videos_found":          8,
  "new_videos_registered": 3,
  "channels_searched":     12,
  "message":               "success_with_results"
}
```

**Response `400`:** Invalid `triggered_by`. **Response `500`:** `{ "detail": "<error>" }`

---

### `POST /admin/youtube/fetch-transcript`

**Auth:** None

**Request body:** `{ "video_registry_id": 101 }`

**Response `200`:** `{ "success": true, "exec_id": 88, "message": "Pipeline completed successfully" }`

**Response `409`:** `{ "detail": "Pipeline already running for this video." }`

---

### `GET /admin/youtube/transcript/{video_registry_id}/srt`

**Auth:** None

**Response `200`:**

```json
{ "signed_url": "https://...", "expires_in": 3600, "srt_path": "samsung/..." }
```

**Response `404`:** No transcript yet.

---

### `POST /admin/youtube/fetch-transcripts-for-model`

**Auth:** None

**Request body:**

```json
{
  "brand":                "Samsung",
  "model_name":           "Galaxy S25 Ultra",
  "skip_already_fetched": true,
  "delay_seconds":        10
}
```

**Response `200`:**

```json
{
  "overall_status":          "success",
  "pipeline_run_id":         "uuid-string",
  "brand":                   "Samsung",
  "model_name":              "Galaxy S25 Ultra",
  "total_videos":            8,
  "processed":               6,
  "succeeded":               5,
  "failed":                  1,
  "skipped_in_progress":     0,
  "skipped_already_fetched": 2,
  "results": [
    { "video_registry_id": 101, "yt_video_id": "abc", "video_title": "...", "status": "ok", "exec_id": 88 },
    { "video_registry_id": 102, "yt_video_id": "xyz", "video_title": "...", "status": "failed", "failure_reason": "no_transcript", "message": "..." }
  ]
}
```

**`overall_status`:** `"success"` · `"partial_failure"` · `"failed"` · `"no_op"`

**Per-video `status`:** `"ok"` · `"failed"` · `"skipped_in_progress"` · `"error"`

**`failure_reason`:** `"no_transcript"` · `"rate_limited"` · `"network_error"` · `"timeout"` · `"pipeline_error"`

---

## Extraction (`/extraction`)

### `POST /extraction/validate`

**Auth:** None

**Request body:** `{ "brand": "Samsung", "model_name": "Galaxy S25 Ultra" }`

**Response `200`:**

```json
{
  "validation_id": 1, "canonical_url_id": 42, "validated_at": "...", "validated_by": "admin_manual",
  "total_urls_registered": 3, "urls_not_attempted": 0, "urls_scraped_success": 2,
  "official_url_scraped": true, "gsmarena_scraped": true,
  "youtube_search_done": true, "transcript_available": true,
  "can_proceed": true, "blocking_reasons": [], "warnings": [], "unscraped_url_ids": []
}
```

**Response `404`:** `{ "error": "PHONE_NOT_FOUND", "message": "..." }`

---

### `GET /extraction/validation-status/{canonical_url_id}`

Same shape as `POST /extraction/validate`. **Response `404`:** No validation run yet.

---

### `POST /extraction/run-a`

**Auth:** None · **Rate limit:** 10/minute

**Auto mode:**

```json
{ "auto_resolve": true, "brand": "Samsung", "model_name": "Galaxy S25 Ultra", "schema_version": "v2" }
```

**Manual mode:**

```json
{ "auto_resolve": false, "brand": "Samsung", "model_name": "Galaxy S25 Ultra", "raw_source_ids": [11, 12], "schema_version": "v2" }
```

`raw_transcript_ids` optional in manual mode.

**Response `200`:**

```json
{
  "success": true, "output_id": 88, "run_id": 5,
  "pipeline_run_id": "uuid-string", "message": "...", "failed_source_ids": []
}
```

> `pipeline_run_id` is what you pass to `GET /extraction/run-status/{run_id}`.
> `output_id` is what you pass to `POST /extraction/normalise`.

**Response `422`:**

```json
{
  "error": "PRE_VALIDATION_FAILED", "message": "...",
  "blocking_reasons": [{ "code": "NO_SOURCES", "message": "..." }],
  "warnings": []
}
```

**Response `400`:** Mode mismatch. **Response `404`:** Phone not found. **Response `429`:** Rate limit.

---

### `POST /extraction/run-b`

**Auth:** None · **Rate limit:** 10/minute

**Auto mode:** `{ "auto_resolve": true, "brand": "Samsung", "model_name": "Galaxy S25 Ultra" }`

**Manual mode:** `{ "auto_resolve": false, "brand": "Samsung", "model_name": "Galaxy S25 Ultra", "raw_transcript_ids": [7, 8, 9] }`

**Response `200`:**

```json
{
  "success": true, "aggregation_run_id": 3, "exp_run_id": null,
  "pipeline_run_id": "uuid-string", "experiences_extracted": 14,
  "new_transcripts": 3, "reused_transcripts": 0,
  "transcripts_processed": 3, "transcripts_failed": 0,
  "message": "...", "error": null
}
```

---

### `POST /extraction/run-all`

**Auth:** None · **Rate limit:** 5/minute

Same request as `run-a`. Optional `raw_transcript_ids` for Run B; omit to skip Run B.

**Response `200`:**

```json
{
  "run_a": { "success": true, "output_id": 88, "run_id": 5, "pipeline_run_id": "uuid-a", "message": "...", "failed_source_ids": [] },
  "run_b": { "success": true, "aggregation_run_id": 3, "pipeline_run_id": "uuid-b", "experiences_extracted": 14, "new_transcripts": 3, "reused_transcripts": 0, "transcripts_processed": 3, "transcripts_failed": 0, "message": "..." },
  "both_succeeded": true
}
```

---

### `GET /extraction/run-status/{run_id}`

Progress polling. Poll at 1500ms; stop on terminal status.

**Auth:** None

**`run_id`:** UUID from `pipeline_run_id` in run-a/run-b/run-all responses.

> ⚠️ **No `result` field.** This endpoint is for live progress only. The actual result (`output_id`, `run_id`) comes from the synchronous POST response — store it immediately on the initial call.

**Terminal `status` values:** `"completed"` · `"partial"` · `"failed"`

**Response `200`:**

```json
{
  "run_id": "uuid", "run_type": "run_a", "status": "running",
  "current_stage": "spec_extraction", "current_step": "Processing source 2/3...",
  "processed": 2, "total": 3, "failed": 0,
  "elapsed_seconds": 14, "started_at": "...", "completed_at": null,
  "updated_at": "...", "error_summary": []
}
```

---

### `GET /extraction/recent-runs?url_registry_id=<id>&limit=<n>`

**Auth:** None

**Response `200`:**

```json
{
  "url_registry_id": 42,
  "runs": [
    { "run_id": "uuid", "run_type": "run_a", "status": "completed", "processed_items": 3, "total_items": 3, "failed_items": 0, "started_at": "...", "completed_at": "..." }
  ]
}
```

---

### `POST /extraction/normalise`

**Auth:** None · **Rate limit:** 20/minute

**Request body:** `{ "output_id": 88 }`

**Response `200`:**

```json
{
  "success": true, "normalized_id": 12,
  "issue_count": 2, "staging_count": 1, "remaining_nulls": 5,
  "ready_for_enrichment": true, "message": "..."
}
```

> No `staged_values` array — only the count. Use `GET /approval/staging-queue` to inspect staged entries.

---

### `POST /extraction/cache/refresh`

**Auth:** None

**Response `200`:** `{ "message": "LOOKUP_CACHE refreshed. 14 tables loaded." }`

---

### `POST /extraction/gaps`

**Auth:** None · **Rate limit:** 20/minute

**Request body:** `{ "normalized_id": 12 }`

**Response `200`:**

```json
{ "success": true, "normalized_id": 12, "gaps_found": 8, "missing_field_ids": [101, 102, 103], "message": "..." }
```

---

### `POST /extraction/enrich`

**Auth:** None · **Rate limit:** 20/minute

**Request body:**

```json
{ "normalized_id": 12, "brand": "Samsung", "model_name": "Galaxy S25 Ultra" }
```

> Field is `model_name` — matches all other endpoints. (Was `model` before the fix.)

**Response `200`:**

```json
{
  "success": true, "enrichment_run_id": 7,
  "fields_targeted": 8, "fields_resolved": 5,
  "total_api_cost_inr": 2.45, "message": "..."
}
```

---

### `POST /extraction/promote-normalized`

**Auth:** None · **Rate limit:** 20/minute

**Request body:** `{ "normalized_id": 12 }`

**Response `200`:**

```json
{
  "success": true, "final_id": 88,
  "flagged_count": 0, "auto_resolved_count": 0, "fill_count": 0, "concordant_count": 0,
  "message": "Normalized spec promoted directly to final_merged_json (final_id=88)."
}
```

---

### `POST /extraction/resolve-conflicts`

**Auth:** None · **Rate limit:** 20/minute

**Request body:** `{ "normalized_id": 12, "enrichment_run_id": 7 }`

**Response `200`:**

```json
{
  "success": true, "final_id": 88,
  "flagged_count": 2, "auto_resolved_count": 4, "fill_count": 3, "concordant_count": 12,
  "message": "..."
}
```

---

### `POST /extraction/validate-pre-ui`

**Auth:** None

**Request body:** `{ "final_id": 88, "url_registry_id": 42, "normalized_id": 12 }`

**Response `200` (always — passed is a field, not a status code):**

```json
{
  "passed": true, "pre_ui_val_id": 5,
  "error_count": 0, "warning_count": 1,
  "errors": [],
  "warnings": [{ "code": "LOW_CONFIDENCE", "field": "battery_capacity", "message": "..." }],
  "message": "Validation passed — admin gate may open."
}
```

---

### `GET /extraction/validation-status-pre-ui/{final_id}`

**Auth:** None

**Response `200` (run exists):** Same shape as POST above.

**Response `200` (not yet run):** `{ "status": "not_run", "final_id": 88, "normalized_id": 12 }`

**Response `404`:** `final_id` not in `final_merged_json`.

---

## Approval (`/approval`)

> All endpoints require `X-API-Key` and `X-Admin-User` headers.

---

### `GET /approval/resolve-final-id?brand=<brand>&model_name=<model_name>`

Resolves the most recent `final_id` for a phone from brand + model_name. Use to enter Jarvis from a PhoneSelector selection when you don't already have `final_id` in the store.

**Response `200`:**

```json
{ "final_id": 88, "url_registry_id": 42, "normalized_id": 12, "ready_for_commit": false }
```

**Response `404`:** Phone not found or no `final_merged_json` row yet.

---

### `GET /approval/phones`

**Query params (all optional):**

- `ready_only=true` — only phones where `ready_for_commit=true`
- `has_conflicts=true/false` — filter by `has_unresolved_conflicts`
- `limit` (default 100, max 500), `offset` (default 0)

**Response `200`:**

```json
{
  "phones": [
    {
      "final_id": 88, "url_registry_id": 42, "brand": "Samsung", "model_name": "Galaxy S25 Ultra",
      "spec_human_approved": false, "experience_human_approved": false,
      "experience_entries_reviewed": false, "has_unresolved_conflicts": true,
      "pending_staging_values": 2, "ready_for_commit": false
    }
  ],
  "count": 1, "total": 1, "offset": 0
}
```

---

### `GET /approval/phone/{final_id}`

Full approval package. The primary data source for the Jarvis shell.

**Response `200`:**

```json
{
  "final_id":        88,
  "url_registry_id": 42,
  "normalized_id":   12,
  "final_json":      { "...": "full spec JSON" },
  "gate_conditions": {
    "spec_human_approved":         false,
    "experience_human_approved":   false,
    "experience_entries_reviewed": false,
    "has_unresolved_conflicts":    true,
    "pending_staging_values":      2,
    "fields_remaining_null":       5,
    "ready_for_commit":            false
  },
  "approver_metadata": { "...": "remaining flat fields from the DB row" },
  "flagged_conflicts": [
    { "conflict_id": 3, "field_path": "battery.capacity", "run_a_value": 5000, "enrich_value": 4800, "resolution": null }
  ],
  "flagged_conflict_count": 1,
  "pending_staging":        [{ "staging_id": 7, "extracted_value": "120Hz", "target_lookup_table": "...", "field_path": "..." }],
  "pending_staging_count":  1
}
```

> `gate_conditions` is now a sub-object. Read as `response.gate_conditions.spec_human_approved` etc.

**Response `404`:** `final_id` not found.

---

### `GET /approval/source-file/{source_type}/{source_id}`

**STUB.** `source_type`: `"raw_scraped"` or `"transcript"`.

**Response `200`:** `{ "source_type": "raw_scraped", "source_id": 11, "status": "stub...", "content": null }`

---

### `GET /approval/evidence/{final_id}/{field_path}`

Field-level evidence tooltip. `field_path` uses dot+bracket notation.

**Response `200` (found):**

```json
{
  "field_path": "battery.capacity", "evidence_text": "5000mAh battery...",
  "source_type": "scraped", "source_label": "Scraped source (raw_id=11)",
  "confidence": 0.92, "source_url": null, "grounded": true
}
```

**Response `200` (not found):**

```json
{ "field_path": "battery.capacity", "evidence_text": null, "source_type": null, "source_label": "No source recorded", "confidence": null, "source_url": null }
```

---

### `GET /approval/evidence-table/{final_id}`

Bulk evidence for entire phone. Fetch once on Jarvis mount, cache for session.

**Response `200`:**

```json
{
  "final_id": 88, "url_registry_id": 42,
  "entries": [
    {
      "field_path": "battery.capacity", "source_type": "scraped",
      "source_label": "scraped (raw_id=11)", "evidence_text": "...",
      "char_start": 420, "char_end": 465,
      "raw_id": 11, "raw_transcript_id": null, "grounded": true
    }
  ],
  "ungrounded_fields": ["display.refresh_rate"],
  "total_fields": 45, "grounded_count": 44, "ungrounded_count": 1
}
```

---

### `POST /approval/session/start`

**Request body:** `{ "final_id": 88, "initial_view": "ui_view" }`

`initial_view`: `"ui_view"` or `"json_view"`

**Response `200`:** `{ "session_id": 5, "final_id": 88, "admin_user": "admin" }`

---

### `POST /approval/session/close`

**Request body:** `{ "session_id": 5, "outcome": "approved" }`

`outcome`: `"approved"` · `"rejected"` · `"deferred"` · `"partial_edit"`

**Response `200`:** `{ "session_id": 5, "outcome": "approved" }`

---

### `POST /approval/spec/override`

**Request body:**

```json
{
  "session_id": 5, "final_id": 88, "field_path": "battery.capacity",
  "new_value": 5000, "override_reason": "admin manual override",
  "resolves_conflict_id": null
}
```

**Response `200`:**

```json
{ "override_id": 12, "field_path": "battery.capacity", "previous_value": 4800, "new_value": 5000, "fields_remaining_null": 4 }
```

---

### `POST /approval/resolve-conflict`

**Request body:**

```json
{
  "session_id": 5, "conflict_id": 3, "final_id": 88,
  "resolution": "human_override", "resolved_value": 5000,
  "field_path": "battery.capacity"
}
```

`resolution`: `"kept_run_a"` · `"kept_enrichment"` · `"human_override"`

**Response `200`:**

```json
{ "conflict_id": 3, "resolution": "human_override", "has_unresolved_conflicts": false, "fields_remaining_null": 4 }
```

---

### `POST /approval/spec/approve`

**Request body:** `{ "final_id": 88 }`

**Response `200`:** `{ "final_id": 88, "spec_human_approved": true, "approved_by": "admin" }`

---

### `GET /approval/experiences/{url_registry_id}`

**Response `200`:**

```json
{
  "url_registry_id": 42, "total": 12,
  "by_category": {
    "1": [
      { "experience_id": 55, "category_id": 1, "experience_text": "...", "sentiment": "Positive", "confidence": 0.88, "is_suppressed": false, "admin_edited": false, "url_registry_id": 42 }
    ]
  }
}
```

---

### `GET /approval/experience/{experience_id}`

Full experience row including `evidence_quote`. **Response `404`:** Not found.

---

### `POST /approval/experience/edit`

**Request body:**

```json
{ "session_id": 5, "experience_id": 55, "field": "sentiment", "new_value": "Positive", "override_reason": "..." }
```

`field`: `"experience_text"` or `"sentiment"`. `"evidence_quote"` returns 400.

`sentiment` values (case-insensitive): `"Positive"` · `"Negative"` · `"Neutral"` · `"Mixed"`

**Response `200`:**

```json
{ "exp_override_id": 8, "experience_id": 55, "field": "sentiment", "previous_value": "Neutral", "new_value": "Positive" }
```

---

### `POST /approval/experience/suppress`

**Request body:** `{ "experience_id": 55 }`
**Response `200`:** `{ "experience_id": 55, "is_suppressed": true }`

---

### `POST /approval/experience/restore`

**Request body:** `{ "experience_id": 55 }`
**Response `200`:** `{ "experience_id": 55, "is_suppressed": false }`

---

### `POST /approval/experiences/approve`

**Request body:** `{ "final_id": 88, "url_registry_id": 42 }`

**Response `200`:**

```json
{ "final_id": 88, "experience_human_approved": true, "experience_entries_reviewed": true, "approved_by": "admin" }
```

---

### `GET /approval/staging-queue`

Accepts either `url_registry_id` or `final_id` (resolves internally). If both provided, `url_registry_id` takes precedence.

**Query params:** `?url_registry_id=42` OR `?final_id=88`

**Response `200`:**

```json
{
  "url_registry_id": 42, "pending_count": 2,
  "by_lookup_table": {
    "mobile_specs.lookup_camera_features": [
      { "staging_id": 7, "extracted_value": "OIS", "target_lookup_table": "mobile_specs.lookup_camera_features", "field_path": "camera_lenses[0].features", "new_row_data": null, "resolution_target_table": null }
    ]
  }
}
```

---

### `POST /approval/staging/resolve`

**Request body — Insert new:**

```json
{
  "staging_id": 7, "final_id": 88, "url_registry_id": 42,
  "resolution": "inserted_new", "resolved_lookup_id": null,
  "resolution_target_table": "mobile_specs.lookup_camera_features",
  "new_row_data": { "canonical_name": "OIS", "category": "stabilization" }
}
```

**Request body — Map to existing:**

```json
{ "staging_id": 7, "final_id": 88, "url_registry_id": 42, "resolution": "mapped_to_existing", "resolved_lookup_id": 14 }
```

**Request body — Commit as null:**

```json
{ "staging_id": 7, "final_id": 88, "url_registry_id": 42, "resolution": "commit_as_null" }
```

`resolved_lookup_id` required for `inserted_new` and `mapped_to_existing`.

**Response `200`:**

```json
{ "staging_id": 7, "resolution": "mapped_to_existing", "resolved_lookup_id": 14, "pending_staging_values": 1 }
```

---

### `POST /approval/validate-pre-commit`

**Request body:** `{ "final_id": 88 }`

> ⚠️ Always returns **HTTP 200**. Read `result.passed` to check outcome — do not check the status code.

**Response `200` (passed=true):**

```json
{ "passed": true, "errors": [], "warnings": [{ "code": "MISSING_EVIDENCE", "field": "display.size", "message": "..." }], "commit_val_id": 3 }
```

**Response `200` (passed=false):**

```json
{ "passed": false, "errors": [{ "code": "SCHEMA_VIOLATION", "field": "battery.capacity", "message": "..." }], "warnings": [], "commit_val_id": 3 }
```

---

### `GET /approval/validate-pre-commit/{final_id}`

Latest pre-commit result without re-running. **Response `404`:** No run yet.

---

### `POST /approval/commit`

**Request body — First press:**

```json
{ "final_id": 88, "session_id": 5, "confirmed_new_values": false }
```

**Response `200` — Requires confirmation:**

```json
{
  "requires_confirmation": true,
  "pending_deferred_inserts": [
    { "staging_id": 7, "extracted_value": "OIS", "target_lookup_table": "...", "resolution_target_table": "...", "field_path": "...", "new_row_data": { "canonical_name": "OIS" } }
  ],
  "message": "1 new lookup value(s) will be inserted on confirmation. Re-submit with confirmed_new_values=true to proceed."
}
```

> Field is `pending_deferred_inserts` (not `pending_inserts`).

**Request body — Second press:**

```json
{ "final_id": 88, "session_id": 5, "confirmed_new_values": true }
```

**Response `200` — Success:**

```json
{ "success": true, "model_id": 101, "commit_run_id": 9, "tables_written": ["mobile_specs.phones", "..."], "rows_inserted": 42, "unresolved_fields": [] }
```

**Response `400`:** Pre-commit validation failed. **Response `500`:** Commit error (safe to retry).

---

## Inference (`/admin/inference`)

### `POST /admin/inference/run-batch`

**Auth:** None

**Request body:**

```json
{ "model_ids": [101, 102], "batch_size": 50, "offset": 0 }
```

`model_ids`: omit or `null` for all committed phones.

**Response `200`:**

```json
{ "total": 1, "batch_size": 50, "offset": 0, "processed": 1, "total_remaining": 0, "succeeded": 1, "failed": 0, "skipped": 0, "results": [{ "model_id": 101, "status": "ok" }] }
```

---

## Frontend Code Fixes Still Needed

These are in the already-written Phase 2 files:

| File                                          | Issue                                                        | Fix                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `scraper/page.tsx` — `ScrapeRequest`     | Sends`model`, `site`, `url_registry_id`                | Change to`model_name`, `site_name`, drop `url_registry_id`                       |
| `scraper/page.tsx` — `ScrapeSuccess`     | Has`exec_count`, `duration_seconds`, `site`, `model` | Only`success`, `execution_id`, `message` exist                                   |
| `scraper/page.tsx` — result display        | Uses non-existent fields                                     | Show`site_name` + `model_name` from request vars; `execution_id` from response   |
| `scraper/ModelList.tsx` — `ModelItem`    | Has only`model_name` assumed, no `url_registry_id`       | Add`url_registry_id` field — now returned by backend                                |
| `scraper/ModelList.tsx` — color mapping    | Maps`aggregate_status` strings                             | Map`color` string directly: `"red"` · `"orange"` · `"yellow"` · `"green"` |
| `shared/PhoneSelector.tsx` — `ModelItem` | Same as above                                                | Same fix — add`url_registry_id`, use `color`                                      |

---

*End of document*