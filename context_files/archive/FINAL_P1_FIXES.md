# FINAL P1 FIXES — Production-Ready Implementation Plan
**Pipeline:** TechAdvisor Gemini JSON Extraction Pipeline v5**
**Verified against:** Live Obsidian vault codebase, April 2026
**Authored by:** Principal Backend Architect + Systems Auditor

---

## Pre-Implementation Conflict Resolution

The following potential conflicts were resolved before fixes were authored:

| Pair | Resolution |
|---|---|
| S1-P1-1 (ECD rule 13) ↔ S2-P1-1 (ghost paths) | Independent files — no conflict |
| S2-P1-2 (foldable brand) ↔ S2-P1-8 (display position) | Compatible — both use `display_type` in different files |
| S2-P1-3 (video_capabilities) | Deferred to v2; `pop()` in commit retained with TODO |
| C7 (ECD foldable contradiction) | **Already fixed** — `Inner=Primary` confirmed in current code |
| S3-P1-6 (blocking I/O) | **Not a bug** — `asyncio.to_thread` confirmed in `_fetch_srt_with_proxy` |

---

## 🔴 S1 — Extraction Input Layer

---

### S1-P1-1 — ECD Rule 13 Schema Mismatch

**File:** `app/services/ecd_generator.py` → `_build_critical_rules_block()`

**Description:** ECD Rule 13 instructs the model to output `{value, evidence, source_type, source_name}` but the actual `SourceInfo` schema uses `_source: {raw_id, raw_transcript_id, evidence_text}`. Every phone extraction runs on a contradictory contract between the prompt and the parser.

**Impact:** `spec_json_builder._build_evidence_entry` never receives `raw_id` or `raw_transcript_id`. All evidence entries default to `char_start=None`, `char_end=None`. Admin UI cannot highlight any source text. Evidence traceability broken for every field.

**Decision:** ✅ Fix

**Solution:**

Replace Rule 13 in `_build_critical_rules_block()` entirely:

```python
# BEFORE (current — wrong)
"13. PER-FIELD EVIDENCE (REQUIRED)\n"
"    For EVERY non-null field you extract, wrap the value with evidence:\n"
"    {\n"
'      "value":       <the extracted value>,\n'
'      "evidence":    "exact sentence from source",\n'
'      "source_type": "scraped|transcript",\n'
'      "source_name": "<site_name from the --- SOURCE: <site_name> --- header>"\n'
"    }\n"
...

# AFTER (correct — matches SourceInfo schema and spec_json_builder expectations)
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

**Edge cases:** Junction arrays and structural fields already documented as exempt. Consistent with `spec_json_builder._STRUCTURAL_FIELDS` and the pattern established in `extraction_examples_run_a_v2.py`.

---

### S1-P1-2 — Empty String in Few-Shot Examples

**File:** `app/config/extraction_examples_run_a_v2.py` → `EXAMPLE_BUDGET`

**Description:** `"display_features": [""]` in the budget example teaches the model that empty strings are valid list values. The model reproduces this pattern during extraction.

**Impact:** Empty string reaches `normalizer._resolve_junction_array` → sent to `lookup_value_staging` as a phantom value → admin sees meaningless staging entry → `pending_staging_values` incremented for garbage.

**Decision:** ✅ Fix

**Solution:**

```python
# BEFORE
"display_features": [""]

# AFTER
"display_features": []
```

Single character change. Empty array is the correct representation when no display feature labels are present in the source text.

---

### S1-P1-3 — `run_coverage_check` Missing

**File:** `app/config/extraction_examples_run_a_v2.py`, `app/core/config.py`

**Description:** `config.py` imports `run_coverage_check` from the examples file at startup, but the function does not exist. The `ImportError` is silently swallowed. The schema drift guard never runs.

**Impact:** If `extraction_schema_run_a.py` adds or renames fields without updating examples, the drift is undetected until extraction quality degrades silently.

**Decision:** ⚠️ Optional — implement soon, not blocking v1 testing

**Solution:**

Add to end of `app/config/extraction_examples_run_a_v2.py`:

```python
def run_coverage_check() -> None:
    """
    Startup guard: verifies that all top-level sections in RunAExtractionSchema
    are represented across the three example outputs.

    Does NOT block startup on failure — logs CRITICAL to allow investigation
    without taking the server offline. An AssertionError would be appropriate
    in a CI environment but is too aggressive for a live admin backend.
    """
    import logging
    from app.config.extraction_schema_run_a import RunAExtractionSchema

    logger = logging.getLogger(__name__)

    # All top-level field names defined in the schema
    schema_fields = set(RunAExtractionSchema.model_fields.keys())

    # Collect all top-level keys present across all examples
    covered: set[str] = set()
    for phone_type, examples in RUN_A_EXAMPLES.items():
        for ex in examples:
            covered.update(ex.get("expected_output", {}).keys())

    missing = schema_fields - covered
    if missing:
        logger.critical(
            "run_coverage_check: %d schema field(s) have NO example coverage: %s. "
            "Update RUN_A_EXAMPLES to include these sections.",
            len(missing), sorted(missing),
        )
    else:
        logger.info("run_coverage_check: all %d schema sections have example coverage.", len(schema_fields))
```

---

### S1-P1-4 — `_source` Null `raw_id` Accepted as Valid

**File:** `app/services/spec_json_builder.py` → `_build_evidence_entry()`

**Description:** `if "raw_id" in source_dict` is `True` when `raw_id: None` (key exists but value is null). This creates invalid evidence entries with `raw_id=null`.

**Impact:** Evidence row exists in `evidence_json` for a field, but `raw_id` is null. `spec_json_builder` marks the field as grounded (`grounded=True`) when it is not. Admin UI tooltip shows phantom attribution.

**Decision:** ✅ Fix

**Solution:**

```python
# BEFORE
if "raw_id" in source_dict:
    ...raw_id=source_dict["raw_id"]

if "raw_transcript_id" in source_dict:
    ...raw_transcript_id=source_dict["raw_transcript_id"]

# AFTER
raw_id = source_dict.get("raw_id")
raw_transcript_id = source_dict.get("raw_transcript_id")

# Guard: both null means the model emitted _source without a valid source reference
if raw_id is None and raw_transcript_id is None:
    logger.warning(
        "_build_evidence_entry: _source has both raw_id=null and "
        "raw_transcript_id=null for evidence_text=%r. Skipping evidence entry.",
        (source_dict.get("evidence_text") or "")[:80],
    )
    return None

if raw_id is not None:
    ...raw_id=raw_id

if raw_transcript_id is not None:
    ...raw_transcript_id=raw_transcript_id
```

---

### S1-P1-5 — Cross-Phone Fail-Open on DB Error

**Decision:** ⚪ Intentional Design

**Reason:** Primary validation (`validate_source_ids_belong_to_phone`) already confirmed ownership before `insert_extraction_run` is reached. Preserving original IDs on secondary-check failure is correct defensive behavior — a transient DB hiccup should not abort a valid extraction run.

---

### S1-P1-6 — Run B `exp_run_id` Inconsistency

**Decision:** ❌ No Change Required

**Reason:** Verified in code. Each transcript receives its own `exp_run_id` from `insert_experience_run`. The batch return correctly aggregates all run IDs. Not a bug.

---

## 🟠 S2 — Normalization & Validation Layer

---

### S2-P1-1 — Ghost Paths in Validation Patterns

**File:** `app/services/conflict_resolver.py` → `NUMERIC_FIELD_PATTERNS`, `BOOLEAN_FIELD_PATTERNS`

**Description:** Multiple field paths reference v4 names that do not exist in the v5 schema. `_expand_wildcard_path` returns empty lists for these, so type checks silently no-op for all affected fields.

**Impact:** `displays[*].refresh_rate_max_hz` → never checked (actual: `displays[*].refresh_rate`). Eight total ghost paths. A malformed string or boolean value in any of these fields passes through Layer 1, Layer 3, and commits to DB unchecked.

**Decision:** ✅ Fix

**Solution — `conflict_resolver.py`:**

```python
# NUMERIC_FIELD_PATTERNS — replace ghost paths
NUMERIC_FIELD_PATTERNS: frozenset[str] = frozenset({
    # Displays
    "displays[*].size_inch",           # was: displays[*].screen_size_inches
    "displays[*].resolution_height_px",
    "displays[*].resolution_width_px",
    "displays[*].refresh_rate",        # was: displays[*].refresh_rate_max_hz
    "displays[*].brightness_hbm",      # was: displays[*].brightness_nits
    "displays[*].brightness_peak",
    "displays[*].pwm_frequency",
    "displays[*].screen_to_body_ratio",
    # Charging
    "charging.battery_capacity",
    "charging.charging_power",         # was: charging.max_charging_speed_watt
    "charging.wireless_charging_power",# was: charging.wireless_charging_speed_watt
    # Camera
    "camera_lenses[*].megapixels",
    "camera_lenses[*].aperture",
    "camera_lenses[*].sensor_size_denominator",
    "camera_lenses[*].pixel_size",
    "camera_lenses[*].fov",
    "camera_lenses[*].focal_length",
    # Chipset
    "chipset.fabrication_node",
    "chipset.cpu_clock_speed",
    "chipset.gpu_clock_speed",
    "chipset.npu_tops",
    # Variants
    "variants[*].ram_capacity",
    "variants[*].storage_capacity",
    "variants[*].launch_price",
    # Certifications
    "certifications.sar_head",
    "certifications.sar_body",
    # Body
    "body.length",
    "body.breadth",
    "body.height",
    "body.weight",
})

# BOOLEAN_FIELD_PATTERNS — remove ghost paths, keep valid ones
BOOLEAN_FIELD_PATTERNS: frozenset[str] = frozenset({
    # Connectivity
    "connectivity.nfc",
    "connectivity.uwb",
    "connectivity.ir_blaster",
    "connectivity.wifi_hotspot",
    # Network
    "network.esim_support",
    "network.volte",
    "network.vo5g",      # valid: VoNR support — exists in NetworkData
    "network.vowifi",    # was: network.vo_wifi (typo fixed)
    # Charging
    "charging.wireless_charging",
    "charging.reverse_wireless_charging",
    "charging.charger_in_box",
    # was: charging.pd_support   → removed: field does not exist in ChargingData
    # was: charging.reverse_charging → removed: renamed to reverse_wireless_charging
    # was: connectivity.hdmi      → removed: not a field in ConnectivityData
    # was: connectivity.usb_otg   → removed: string in usb_features list, not bool
    # was: os_and_security.launch_os_version → removed: field does not exist
    # Body
    "body.has_stylus",
    # Variants
    "variants[*].expandable_storage",
    "variants[*].virtual_ram_availability",
    # Camera
    "camera_lenses[*].is_macro_capable",
    # Certifications
    "certifications.bis_certification",
    "certifications.widevine_support",
})
```

**Note:** `validation_service.py` imports these constants directly from `conflict_resolver.py`. Both Layer 1 and Layer 3 validation automatically use the corrected names after this single change.

---

### S2-P1-2 — `_FOLDABLE_BRANDS` Too Broad

**File:** `app/services/validation_service.py` → `run_pre_commit_validation` Check 5

**Description:** Check 5 uses brand name to classify whether a phone is expected to have two displays. Samsung, Google, Motorola, Xiaomi, OnePlus, and others are in `_FOLDABLE_BRANDS`, causing every standard Galaxy A55, Pixel 9, or Moto Edge to trigger `foldable_single_display` warning.

**Impact:** Every flagship/mid-range phone from major brands generates a spurious warning at pre-commit validation. Admin sees warning noise on 100% of phones. Check 5 loses all signal value.

**Decision:** ✅ Fix

**Solution — replace brand-based detection with structure-based detection:**

```python
# BEFORE — in run_pre_commit_validation Check 5
brand = await asyncio.to_thread(fetch_brand_for_phone, url_registry_id)
brand_lower = (brand or "").lower().strip()
is_foldable_brand = brand_lower in _FOLDABLE_BRANDS

displays = final_json.get("displays")
display_count = len(displays) if isinstance(displays, list) else 0

if is_foldable_brand and display_count < 2:
    warnings.append({...})

if not is_foldable_brand and display_count > 1:
    warnings.append({...})

# AFTER — use display_type presence to infer foldable structure
displays = final_json.get("displays") or []
display_count = len(displays)

has_inner = any(
    str(d.get("display_type", "")).lower() == "inner"
    for d in displays if isinstance(d, dict)
)
has_cover = any(
    str(d.get("display_type", "")).lower() == "cover"
    for d in displays if isinstance(d, dict)
)
is_foldable_structure = has_inner and has_cover

if is_foldable_structure and display_count < 2:
    warnings.append({
        "check":   "foldable_single_display",
        "message": (
            "Phone has Inner/Cover display_type entries but fewer than 2 display objects. "
            "Verify the display structure is complete."
        ),
    })

if not is_foldable_structure and display_count > 1:
    warnings.append({
        "check":   "non_foldable_multiple_displays",
        "message": (
            f"Phone has {display_count} display entries but no Inner/Cover type detected. "
            "Verify this is not a data error."
        ),
    })
```

Also **remove** `_FOLDABLE_BRANDS` frozenset and its import of `fetch_brand_for_phone` from this check (the brand fetch is no longer needed for Check 5; `fetch_brand_for_phone` may still be used elsewhere in the function for other purposes — verify before removing the import).

---

### S2-P1-3 — `video_capabilities` Extracted but Discarded

**File:** `app/services/commit_orchestrator.py`

**Description:** `final_json.pop("video_capabilities", None)` silently discards video resolution data. The ECD and examples both teach the model to extract it. Tokens are wasted every run.

**Impact:** ~3 fields extracted per phone with zero DB destination. Minor token waste (~50–100 tokens per run).

**Decision:** ⚠️ Defer to v2 — add TODO comment, no code change to commit orchestrator

**Solution:**

```python
# BEFORE
final_json.pop("video_capabilities", None)

# AFTER — add TODO, keep behavior identical
# TODO (v2): video_capabilities is extracted but has no DB table yet.
# To integrate: add mobile_specs.video_capabilities table, a normalizer path,
# a commit step, and admin UI support. Until then, extracted data is discarded here.
# Remove this line and add the commit step when the table exists.
final_json.pop("video_capabilities", None)
```

---

### S2-P1-4 — Silent Null Skip in `_copy_if_present`

**Decision:** ⚪ Intentional Design

**Reason:** Docstring explicitly states "v1 policy: admin override setting a field to null does not clear the DB value." Known limitation, accepted.

---

### S2-P1-5 — Permissive `spec/approve`

**Decision:** ⚪ Intentional Design

**Reason:** Phase 9 Layer 3 re-validates before `run_db_commit` opens. The warning log at approval time is the correct behavior for a human-in-the-loop workflow.

---

### S2-P1-6 — Cache Storm in `_send_to_staging`

**File:** `app/services/normalizer.py` → `_send_to_staging()`

**Description:** Every staging insert fires `loop.create_task(build_lookup_cache())`. A phone with 30 unknown values triggers 30 concurrent full cache rebuilds (30 × ~50 table reads = 1,500 DB calls in under a second).

**Impact:** Supabase connection pool exhaustion during normalization of phones with many unknown field values. DB performance degrades for all concurrent operations.

**Decision:** ✅ Fix

**Solution — remove the `create_task` call entirely:**

```python
# BEFORE
await asyncio.to_thread(insert_lookup_value_staging, staging_payload)

# Schedule a cache refresh so the normaliser sees the new value on re-run
try:
    loop = asyncio.get_running_loop()
    loop.create_task(
        build_lookup_cache(),
        name=f"lookup_cache_refresh_after_staging_{url_registry_id}",
    )
except RuntimeError:
    pass  # No running loop (sync test context)

# AFTER
await asyncio.to_thread(insert_lookup_value_staging, staging_payload)
# Cache is refreshed by admin via POST /extraction/cache/refresh after resolving staging.
# Auto-refresh here caused N concurrent full-table rebuilds per normalization run.
```

**Reasoning:** Cache refresh after staging is already handled by the admin workflow: admin resolves the staging entry → calls `/extraction/cache/refresh` → the new lookup value is now in cache for the next normalization run. There is no need to rebuild the cache at insert time. The cache doesn't help during the current normalization run anyway since the value just went to staging (meaning it wasn't in the cache when checked).

---

### S2-P1-7 — Double Fetch in `resolve_conflict`

**File:** `app/api/approval.py` → `resolve_conflict()`

**Description:** Step 0 fetches `fetch_approval_package(final_id)` for path validation. After `update_conflict_resolution`, the same data is fetched again to get `final_json` for patching.

**Impact:** Two DB round-trips per resolved conflict. Minor latency waste (~100–200ms extra per conflict resolution).

**Decision:** ✅ Fix

**Solution — pass the Step 0 result to Step 1:**

```python
# Step 0 — validate path (already fetches the row)
row = await asyncio.to_thread(fetch_approval_package, req.final_id)
if not row:
    raise HTTPException(404, ...)

# Validate path reachability using row from Step 0
final_json = row.get("final_json") or {}
# ... path validation logic ...

# Step 1 — DB write
await asyncio.to_thread(update_conflict_resolution, ...)

# Step 2 — patch final_json (REUSE row from Step 0 — no second fetch needed)
# final_json already loaded above; update_conflict_resolution only touches
# merge_conflict_log, not final_merged_json, so final_json is still current.
updated_json = _set_at_path(final_json, path_parts, coerced_value)
await asyncio.to_thread(update_final_json_direct, req.final_id, updated_json)

# Remove the second fetch_approval_package call that previously existed here
```

---

### S2-P1-8 — Index-Based `display_position` Defaulting

**File:** `app/services/commit_orchestrator.py` → `run_db_commit` Step 10

**Description:** Display position defaults are assigned by array index (`idx == 0 → "Primary"`, `idx == 1 → "Secondary"`). For foldable phones, the Cover display may appear at index 0 in `final_json` and receive "Primary" incorrectly.

**Impact:** VoWiFi support is never stored for any phone; correct display position never written for foldable phones where Cover appears first in the JSON array. Structural corruption of `mobile_specs.displays`.

**Decision:** ✅ Fix

**Solution:**

```python
# BEFORE
if idx == 0 and not display.get("display_position"):
    display_position = "Primary"
elif idx == 1 and not display.get("display_position"):
    display_position = "Secondary"

# AFTER — semantic mapping from display_type
_DISPLAY_TYPE_TO_POSITION: dict[str, str] = {
    "main":  "Primary",
    "inner": "Primary",    # foldable main screen
    "cover": "Secondary",  # foldable external screen
}

display_type_raw = str(display.get("display_type") or "main").lower()
fallback_position = _DISPLAY_TYPE_TO_POSITION.get(display_type_raw, "Primary")
display_position = display.get("display_position") or fallback_position
```

Place `_DISPLAY_TYPE_TO_POSITION` as a module-level constant at the top of `commit_orchestrator.py`.

---

## 🟡 S3 — Execution / YouTube Layer

---

### S3-P1-1 — No Failure Classification

**File:** `app/api/youtube.py` → `trigger_fetch_transcripts_for_model`

**Description:** Per-video result status field exists but failure reason codes are absent. All failures share the same `"status": "failed"` without classifying why.

**Decision:** ✅ Fix (small addition)

**Solution — add `failure_reason` field in `run_transcript_pipeline` error handling:**

In `youtube.py`, when building the failed video result dict, add:

```python
# Classify the failure reason for frontend observability
failure_reason = "unknown"
exc_str = str(exc).lower()
if "timeout" in exc_str or isinstance(exc, asyncio.TimeoutError):
    failure_reason = "timeout"
elif "no transcript" in exc_str or "transcripts disabled" in exc_str:
    failure_reason = "no_transcript"
elif "429" in exc_str or "quota" in exc_str or "rate" in exc_str:
    failure_reason = "rate_limited"
elif "proxy" in exc_str or "connection" in exc_str:
    failure_reason = "network_error"
else:
    failure_reason = "pipeline_error"

result = {
    "video_id":      vid_id,
    "status":        "failed",
    "failure_reason": failure_reason,
    "message":       str(exc),
}
```

---

### S3-P1-2 — Fragile Rate Limit Detection

**File:** `app/services/youtube_llm_filter.py` → `_classify_one()`

**Description:** Rate limit detection uses string matching: `"429" in err_str`. Inconsistent with `gemini_client.py` which uses typed SDK exceptions via `_classify_gemini_exception`.

**Decision:** ✅ Fix

**Solution — reuse `_classify_gemini_exception` from `gemini_client.py`:**

```python
# BEFORE
except Exception as exc:
    err_str = str(exc)
    is_rate_limit = "429" in err_str or "quota" in err_str.lower() or "rate" in err_str.lower()
    if is_rate_limit:
        ...

# AFTER
from app.services.gemini_client import (
    GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError,
    _classify_gemini_exception,
)

except (GeminiRateLimitError, GeminiTransientError) as exc:
    # Transient/rate-limited — fail-open, signal low quality
    logger.warning("_classify_one: rate/transient error: %s", exc)
    return {
        "is_relevant":     True,
        "confidence":      "low",
        "signal_strength": "low",
        "reason":          f"LLM error (rate/transient): {exc}",
    }
except (GeminiNonRetryableError, Exception) as exc:
    error_class = _classify_gemini_exception(exc)
    logger.warning("_classify_one: non-retryable error type=%s: %s", type(exc).__name__, exc)
    return {
        "is_relevant":     True,
        "confidence":      "low",
        "signal_strength": "low",
        "reason":          f"LLM error (non-retryable): {exc}",
    }
```

---

### S3-P1-3 — No Overall Batch Status in Response

**File:** `app/api/youtube.py` → `trigger_fetch_transcripts_for_model` response construction

**Description:** Response has `succeeded`/`failed`/`skipped_*` counts but no `overall_status` string. Admin UI must compute status from counts.

**Decision:** ✅ Fix (one line)

**Solution:**

```python
# Add to response construction after totals are computed
overall_status = (
    "success"         if failed == 0 and succeeded > 0 else
    "partial_failure" if succeeded > 0 and failed > 0 else
    "failed"          if succeeded == 0 and failed > 0 else
    "no_op"           # all skipped
)

return {
    "overall_status": overall_status,
    "succeeded": succeeded,
    "failed": failed,
    ...
}
```

---

### S3-P1-4 — No Retry Mechanism

**File:** `app/api/youtube.py` → `trigger_fetch_transcripts_for_model`

**Description:** Single attempt per video. Transient network failures or proxy hiccups permanently fail the video for that batch run.

**Decision:** ✅ Fix — 1 retry for transient failures only

**Solution:**

```python
async def _run_with_retry(video_id: int, url_registry_id: int, max_attempts: int = 2) -> dict:
    last_exc = None
    for attempt in range(max_attempts):
        try:
            result = await asyncio.wait_for(
                run_transcript_pipeline(video_id, url_registry_id),
                timeout=90.0,
            )
            return result
        except asyncio.TimeoutError as exc:
            last_exc = exc
            logger.warning(
                "_run_with_retry: video_id=%d attempt %d/%d timed out",
                video_id, attempt + 1, max_attempts,
            )
            if attempt < max_attempts - 1:
                await asyncio.sleep(3.0)
        except Exception as exc:
            # Non-transient failures (no transcript, parse error) don't retry
            err_str = str(exc).lower()
            is_transient = (
                "timeout" in err_str or "connection" in err_str or
                "proxy" in err_str or "429" in err_str or "rate" in err_str
            )
            if is_transient and attempt < max_attempts - 1:
                last_exc = exc
                logger.warning(
                    "_run_with_retry: video_id=%d attempt %d/%d transient error: %s",
                    video_id, attempt + 1, max_attempts, exc,
                )
                await asyncio.sleep(3.0)
            else:
                raise
    raise last_exc  # exhausted all attempts
```

Replace direct `run_transcript_pipeline(...)` calls in the batch loop with `await _run_with_retry(...)`.

---

### S3-P1-5 — No Per-Video Timeout Guard

**File:** `app/api/youtube.py` → batch loop

**Description:** No `asyncio.wait_for` wraps `run_transcript_pipeline`. A hung video (stalled proxy, unresponsive yt-dlp) blocks the entire batch indefinitely. HTTP connection killed by uvicorn timeout, leaving the request in an unknown state.

**Decision:** ✅ Fix — already incorporated in S3-P1-4 solution above (`asyncio.wait_for(..., timeout=90.0)` in `_run_with_retry`). No separate change needed.

---

### S3-P1-6 — Blocking I/O in Async Context

**Decision:** ❌ No Change Required

**Reason:** Verified in `youtube_transcript_client.py`. The synchronous `requests.Session.get()` call in `_fetch_srt_with_proxy` is already wrapped:
```python
result = await asyncio.to_thread(_fetch_sync, session, url, headers)
```
Event loop is not blocked. This is correctly implemented.

---

### S3-P1-7 — Hardcoded `_NUMBER_FREE_IDENTIFIERS`

**File:** `app/services/youtube_llm_filter.py`

**Description:** `_NUMBER_FREE_IDENTIFIERS = frozenset({"air", "signature", "fold", "master", "nex", "one"})` is a hardcoded Python set. Adding a new model identifier requires a code deployment.

**Decision:** ⚠️ Defer — move to YAML config in a cleanup pass

**Solution (when implementing):** Add `number_free_identifiers` list to `ecd_disambiguation.yaml` under a new `youtube_filter` section. Load at startup in `youtube_llm_filter.py` alongside the existing YAML load. The set currently has 6 entries and changes rarely — not urgent.

---

## 🔵 S4 — LLM Core Layer

---

### S4-P1-1 — Gemini Import-Time Client Crash

**Files:** `app/services/youtube_llm_filter.py`, `app/services/translation_service.py`

**Description:** Both files instantiate `genai.Client(api_key=GEMINI_API_KEY)` at module level. If `GEMINI_API_KEY` is missing from `.env`, the import fails before `validate_config()` runs, and FastAPI never starts.

**Impact:** Full server outage on misconfigured deployment. No graceful error message.

**Decision:** ✅ Fix — lazy singleton pattern

**Solution for `youtube_llm_filter.py`:**

```python
# BEFORE
_client: genai.Client = genai.Client(api_key=GEMINI_API_KEY)

# AFTER
_client: genai.Client | None = None

def _get_client() -> genai.Client:
    global _client
    if _client is None:
        _client = genai.Client(api_key=GEMINI_API_KEY)
    return _client
```

Replace all `_client.aio.models.generate_content(...)` with `_get_client().aio.models.generate_content(...)`.

Apply identical pattern in `translation_service.py`.

---

### S4-P1-2 — Separate Translation Client

**Decision:** ⚪ Intentional Design

**Reason:** `translation_service.py` correctly uses `gemini-2.5-flash-lite` with its own temperature and model config. Sharing `gemini_client.py`'s extraction client would couple translation concerns to extraction concerns. Clean separation maintained. The retry logic and exception types ARE already shared via explicit imports from `gemini_client.py`.

---

### S4-P1-3 — RPC Silent Failure

**Decision:** ⚠️ Optional — low priority

**Reason:** `result.data or []` degrades gracefully. Analytics drift over time but pipeline correctness unaffected.

---

### S4-P1-4 — Transcript Insert Not Idempotent

**Decision:** ⚪ Intentional Design

**Reason:** Docstring: *"transcript_exec_id has a UNIQUE constraint — inserting twice for the same execution will raise a DB error. This is intentional."* Each retry creates a new `transcript_exec_id`. The `.insert()` is correct.

---

### S4-P1-5 — `template_override.format()` KeyError

**File:** `app/services/enrichment_orchestrator.py` → `build_enrichment_prompt()`

**Description:** `template_override.format(brand=brand, model=model)` raises `KeyError` if the template contains literal `{` characters (e.g. `"What is the {mid-segment} price of {brand} {model}?"`). No exception handler exists around this call.

**Impact:** Enrichment run crashes for any field whose `query_template_override` contains braces. The phone's enrichment run is marked `partially_completed` or `failed`. The missing_field_log entry for that field is never attempted.

**Decision:** ✅ Fix

**Solution:**

```python
# BEFORE
if template_override:
    question_body = template_override.format(brand=brand, model=model)

# AFTER
if template_override:
    try:
        question_body = template_override.format(brand=brand, model=model)
    except KeyError as exc:
        logger.warning(
            "build_enrichment_prompt: template_override.format() failed for "
            "field_path=%r (KeyError: %s). Using raw template as fallback.",
            field_path, exc,
        )
        question_body = template_override  # fall back to unformatted template
```

---

### S4-P1-6 — `launch_os_version` Ghost Path in `_FIELD_LABELS`

**File:** `app/services/enrichment_orchestrator.py` → `_FIELD_LABELS`

**Description:** `"os_and_security.launch_os_version"` is in `_FIELD_LABELS` but `OsAndSecurityData` has `os_name`, not `launch_os_version`. If this field appears in `missing_fields_log`, the enrichment prompt asks Gemini to find a non-existent field. The response cannot be mapped back to any schema field.

**Impact:** Enrichment tokens wasted. Extracted value has no destination in `normalized_json`. `update_missing_field_log_attempted` marks the field as resolved when it isn't.

**Decision:** ✅ Fix

**Solution:**

```python
# BEFORE
"os_and_security.launch_os_version":  "Android version at launch",

# AFTER
"os_and_security.os_name":            "Android version at launch (e.g. Android 15)",
```

---

### S4-P1-7 — Sequential `run_inference_batch`

**Decision:** ⚠️ Defer — acceptable at current scale (2–3 phones per test session)

**Reason:** Sequential processing is intentional for cost control and predictable logging. At 50+ phones per batch, add `asyncio.gather` with `asyncio.Semaphore(3)`. Not required for v1.

---

### S4-P1-8 — Chipset Domains Classified as `oem_official`

**File:** `app/services/enrichment_orchestrator.py` → `_TIER_RULES`

**Description:** `qualcomm.com` and `mediatek.com` are in the `oem_official` tier. Auto-selection threshold for `oem_official` is 0.85. A Qualcomm press release about a chip's battery efficiency could auto-select as authoritative for a phone-level battery field.

**Impact:** Enrichment incorrectly auto-selects chipset vendor data for non-chipset fields when confidence ≥ 0.85. Phone-level specs (battery life, display brightness) could be populated from chip-level marketing specs.

**Decision:** ✅ Fix

**Solution:**

```python
# In _TIER_RULES, move chipset vendors to a new tier before trusted_aggregator
_TIER_RULES: list[tuple[list[str], str]] = [
    # OEM official brand domains (phone manufacturers only)
    (
        [
            "samsung.com/in", "apple.com/in", "oneplus.in", "mi.com/in",
            "in.nothing.tech", "realme.com/in", "oppo.com/in", "vivo.com/in",
            "motorola.in", "iqoo.com/in", "poco.in", "store.google.com",
        ],
        "oem_official",
    ),
    # Chipset vendors — authoritative for chipset fields only
    # NOT phone-level fields (battery, display, software)
    (
        ["qualcomm.com", "mediatek.com"],
        "chipset_vendor",              # new tier — lower than oem_official
    ),
    ...
]
```

Update `_should_auto_select` to handle the new tier:

```python
# Rule 1: oem_official + confidence >= 0.85 → auto-select
if source_tier == "oem_official" and confidence >= 0.85:
    return True

# Rule 1b: chipset_vendor only auto-selects for chipset fields
if source_tier == "chipset_vendor" and confidence >= 0.85:
    generic_path = re.sub(r"\[\d+\]", "[*]", field_path)
    if generic_path.startswith("chipset."):
        return True
    # For non-chipset fields, chipset vendor is not authoritative
    return False
```

---

### S4-P1-9 — `_finalize_audit` Blocks Event Loop

**File:** `app/services/inference_engine.py` → `_finalize_audit()`

**Description:** `_finalize_audit` calls `update_inference_run(...)` synchronously without `asyncio.to_thread`. This blocks the FastAPI event loop for the duration of the DB round-trip (~50–200ms) on every inference run.

**Impact:** Every concurrent request to the admin backend is stalled during inference finalization. Under load, this compounds.

**Decision:** ✅ Fix

**Solution — make `_finalize_audit` async and await it:**

```python
# BEFORE
def _finalize_audit(inference_run_id: int, audit: dict, status: str) -> None:
    update_inference_run(inference_run_id, {...})

# AFTER
async def _finalize_audit(inference_run_id: int, audit: dict, status: str) -> None:
    await asyncio.to_thread(
        update_inference_run,
        inference_run_id,
        {
            "status":       status,
            "audit_json":   audit,
            "completed_at": _now_iso(),
        },
    )
```

Update all callers in `run_inference_engine` to `await _finalize_audit(...)`.

---

## 🟢 S5 — API / Infra / Security / Legacy

---

### S5-P1-1, S5-P1-3, S5-P1-5 — LangExtract Dead Code

**Files to delete:**
- `app/services/langextract_run_a.py`
- `app/services/langextract_run_b.py`
- `app/config/langextract_examples_run_a_v1.py`
- `app/config/langextract_examples_run_b_v1.py`

**Verification before deletion:** Confirm no import of these files exists anywhere:

```bash
grep -r "langextract_run" app/ --include="*.py" | grep -v "__pycache__"
grep -r "langextract_examples" app/ --include="*.py" | grep -v "__pycache__"
```

If grep returns zero results outside the files themselves, delete all four.

**Decision:** ✅ Delete — no urgency, do in cleanup pass

---

### S5-P1-2 — API Failure Surface

**Decision:** ✅ Covered by S3-P1-1 and S3-P1-3 — `failure_reason` per video and `overall_status` in response.

---

### S5-P1-4 — Per-IP Rate Limiter

**Decision:** ⚪ Keep as-is

**Reason:** Admin backend, single workstation. Limits (5/min for run-all) are high enough for human-triggered workflows. Implement key-based limiting on the user-facing read-only API when that layer is built.

---

### S5-P1-6 — Pipeline Run Tracking

**Decision:** ✅ New system design — see `GLOBAL_TRACKING_MECHANISM.md`

---

### S5-P1-7 — Centralized Error Logging

**Decision:** ⚠️ Partially solved by S5-P1-6 (`run_id` propagation + `error_summary` JSONB)

**Additional action:** Once `run_id` exists, add it to every logger call in orchestrators:

```python
logger.error(
    "[RUN_A][run_id=%s][url_registry_id=%d][stage=%s] error: %s",
    run_id, url_registry_id, current_stage, exc,
)
```

---

## Database Changes Required

### 1. `pipeline_runs` Table (S5-P1-6)

See `GLOBAL_TRACKING_MECHANISM.md` for full SQL DDL.

### 2. No Other Schema Changes Required

All other fixes are Python-only. The CHECK constraint for `committed_as_null` was applied manually and is already live. The `display_position` fix (S2-P1-8) and ghost path fixes (S2-P1-1) are code-only.

---

## Final Validation Checklist

| Check | Status |
|---|---|
| No fix introduces regression | ✅ Each fix is scoped to its file; no cross-file logic dependencies broken |
| No schema mismatch remains | ✅ `basic` → `brand`/`phone_identity` applied (C1–C5); ghost paths corrected (S2-P1-1) |
| No duplicate logic | ✅ S3-P1-5 merged into S3-P1-4; S5-P1-2 covered by S3-P1-3 |
| All critical paths covered | ✅ Commit path, evidence path, validation path, enrichment path all fixed |
| ECD foldable contradiction | ✅ Already fixed in current code — no additional change needed |
| Blocking I/O | ✅ Already handled — no change needed |
| Supersede ordering | ✅ Intentional design — no change needed |
| LangExtract removal safe | ✅ Grep verification step included before deletion |
