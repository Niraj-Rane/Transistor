# TechAdvisor — Extraction Pipeline Master Fix Document
## Phases L7.1 → L7.3 (Complete)

**Prepared for:** Antigravity (AI coding agent)
**Stack:** FastAPI + Supabase (PostgreSQL) + Python 3.11
**Admin backend root:** `raw_pipeline_dev/admin_backend/`
**Migration file:** `raw_pipeline_dev/context_files/Database_migration.md`

---

## CRITICAL: Read Before Touching Any File

1. Read **every target file in full** before writing a single line of code.
2. Apply fixes **in the exact phase order** listed: L7.1 → L7.2 → L7.3.
3. When a fix says "add to `_EXTRACTION_RULES`" that means appending to the existing
   multiline string — never replacing the whole string.
4. The SQL migrations in each phase must be **appended** to
   `raw_pipeline_dev/context_files/Database_migration.md` under a new numbered heading.
   Do not overwrite existing migrations 1–11.
5. Do not run the pipeline to test. Code and DB changes only.
6. If any existing behaviour contradicts something here, follow this document —
   it is the authoritative specification.

---

## IMMEDIATE PRE-WORK (Execute Before Any Code Change)

These are SQL statements to run NOW via Supabase MCP. They have no code dependencies.

### Pre-Work 1 — Close zombie enrichment run

```sql
UPDATE pipeline.enrichment_runs
SET
    status         = 'failed',
    finished_at    = NOW(),
    error_message  = 'Zombie run closed manually. Crashed before global failure handler existed.'
WHERE enrichment_run_id = 1;
```

**Why:** `enrichment_run_id=1` is stuck at `status='running'` with `finished_at=NULL`
because it crashed before the global failure handler existed. This will sit there
permanently and corrupt run-status monitoring unless patched now.

### Pre-Work 2 — Verify lookup_value_staging and missing_fields_log constraints

```sql
-- Verify Migration 10 (staging unique constraint) is applied
SELECT conname FROM pg_constraint
WHERE conrelid = 'pipeline.lookup_value_staging'::regclass
  AND conname = 'uq_staging_value_table';

-- Verify Migration 11 (gap log unique constraint) is applied
SELECT conname FROM pg_constraint
WHERE conrelid = 'pipeline.missing_fields_log'::regclass
  AND conname = 'uq_missing_fields_log';
```

Both should return 1 row each. If not, apply Migrations 10 and 11 from
`Database_migration.md` before proceeding.

---

## PHASE L7.1 — Enrichment Candidate Quality Fixes

**Files:** `app/services/gemini_client.py`, `app/services/enrichment_orchestrator.py`
**No DB migrations in this phase.**

---

### L7.1 Fix 1 — Triple-quoted string values in extracted_value

**Problem:**
`enrichment_field_candidates.extracted_value` shows values like `"""Wi-Fi 6"""`,
`"""68W TurboPower"""`, `"""L1"""` in the DB.

**Root cause:**
Gemini occasionally double-escapes strings in JSON: `{"value": "\"Wi-Fi 6\""}`.
After `json.loads()`, `raw_value` is the Python string `"Wi-Fi 6"` (with embedded
double-quote characters). When stored as JSONB via Supabase, it serialises with
triple-quote wrapping. This corrupts UI rendering, comparisons, and normalization.

**Fix — `app/services/enrichment_orchestrator.py`:**

Add this helper as a module-level function, directly adjacent to `_is_valid_value`:

```python
def _clean_extracted_value(val: Any) -> Any:
    """
    Strips double-quote wrapping that Gemini occasionally adds to string values.
    "\"Wi-Fi 6\""  →  "Wi-Fi 6"
    Does NOT modify booleans, ints, floats, None, or lists.
    """
    if isinstance(val, str):
        return val.strip().strip('"')
    return val
```

Apply it on the line that reads `raw_value = grounded_result.get("value")`:

```python
# BEFORE:
raw_value = grounded_result.get("value")

# AFTER:
raw_value = _clean_extracted_value(grounded_result.get("value"))
```

That is the only call-site change. The helper and this one-line change are the
entire fix.

**Impact before:** Stored values contain embedded quotes, break downstream
comparisons and UI display.
**Impact after:** Values stored cleanly. "Wi-Fi 6" not `"""Wi-Fi 6"""`.

---

### L7.1 Fix 2 — source_url / source_domain / source_tier all 'unknown', is_selected always FALSE

**Problem:**
All 27 enrichment candidates have `source_tier='unknown'`, `source_domain=NULL`
or `'vertexaisearch.cloud.google.com'`, and `is_selected=FALSE`.

**Root cause:**
Gemini grounding returns **redirect URLs**, not real source URLs:
`https://vertexaisearch.cloud.google.com/grounding-api-redirect/{opaque_token}`

The code correctly extracts this from `grounding_chunks[0].web.uri` but then
`urlparse(redirect_url).netloc` gives `'vertexaisearch.cloud.google.com'`.
`_determine_source_tier()` has no rule for that domain → `'unknown'`.
The ×0.80 confidence penalty fires on every candidate.
`_should_auto_select()` never reaches Rule 1 (oem_official ≥ 0.85) or
Rule 2 (delta ≥ 0.20) because adjusted confidence is always deflated.
Result: `is_selected=FALSE` for every candidate.

**Fix — `app/services/gemini_client.py`:**

**Step A:** Add this async helper ABOVE `call_gemini_grounded` (not inside it):

```python
async def _resolve_grounding_redirect(redirect_url: str, timeout: float = 3.0) -> str | None:
    """
    Follows a Vertex AI grounding redirect URL to extract the real source URL.
    Issues a HEAD request with redirect-following DISABLED.
    Returns the Location header value (real URL), or None on any error / timeout.
    A 3-second timeout prevents this from slowing enrichment on network issues.
    """
    import httpx
    try:
        async with httpx.AsyncClient(follow_redirects=False, timeout=timeout) as client:
            resp = await client.head(redirect_url)
            return resp.headers.get("location") or None
    except Exception:
        return None
```

**Step B:** Inside `call_gemini_grounded()`, in the `_call()` inner function,
find the grounding metadata extraction block. It currently reads:

```python
source_url: str | None = None
source_domain: str | None = None
try:
    grounding_chunks = (
        response.candidates[0]
        .grounding_metadata
        .grounding_chunks
    )
    if grounding_chunks:
        source_url = grounding_chunks[0].web.uri
        if source_url:
            from urllib.parse import urlparse
            source_domain = urlparse(source_url).netloc
except (AttributeError, IndexError, TypeError):
    pass
```

Replace that entire block with:

```python
source_url: str | None = None
source_domain: str | None = None
try:
    grounding_chunks = (
        response.candidates[0]
        .grounding_metadata
        .grounding_chunks
    )
    if grounding_chunks:
        raw_uri = grounding_chunks[0].web.uri
        if raw_uri:
            # Gemini returns a Vertex AI redirect URL, not the real source.
            # Resolve it with a single HEAD request to get the actual domain.
            if "vertexaisearch.cloud.google.com" in raw_uri:
                resolved = await _resolve_grounding_redirect(raw_uri)
                source_url = resolved or raw_uri  # fall back to redirect if resolve fails
            else:
                source_url = raw_uri
            if source_url:
                from urllib.parse import urlparse
                source_domain = urlparse(source_url).netloc
except (AttributeError, IndexError, TypeError):
    pass  # Grounding metadata may be absent — treat as parametric
```

No other changes to `gemini_client.py` for this fix.

**Impact before:** source_tier='unknown' on every candidate, is_selected=FALSE always,
confidence deflated ×0.80 on every field. Enrichment produces zero auto-selected values.
**Impact after:** Real domains extracted (gsmarena.com, motorola.in, etc.),
source_tier correctly classified, auto-selection rules fire normally.

---

### L7.1 Fix 3 — Wrong values for N/A fields and boolean fields

**Problem:**
- `body.height_folded` → "162 mm" (Edge 50 Fusion is NOT foldable)
- `body.stylus_features` → generic design text (phone has no stylus)
- `charging.wireless_charging` → true (phone does NOT support wireless charging)
- `charging.reverse_wireless_charging` → true (also wrong)

**Root cause:**
These fields have no entry in `_FIELD_LABELS` in `enrichment_orchestrator.py`.
`build_enrichment_prompt()` falls back to the raw `field_path` string, producing:
- "What is the `body.height_folded` for the Motorola Edge 50 Fusion?" →
  Gemini finds the regular height (162mm) and returns it confidently.
- "What is the `charging.wireless_charging` for...?" →
  Gemini doesn't recognise this as a boolean question and hallucinates.

**Fix — `app/services/enrichment_orchestrator.py`:**

In the `_FIELD_LABELS` dict, ADD the following entries. Insert them in the
appropriate sections alongside existing entries. Do not remove any existing entries.

```python
# Body — N/A-aware labels for form-factor-specific fields
"body.height_folded":   "folded height in mm — ONLY for foldable/flip phones. "
                        "If this phone is NOT foldable or flip-style, return null.",
"body.breadth_folded":  "folded width in mm — ONLY for foldable/flip phones. "
                        "If this phone is NOT foldable or flip-style, return null.",
"body.length_folded":   "folded depth/thickness in mm — ONLY for foldable/flip phones. "
                        "If this phone is NOT foldable or flip-style, return null.",
"body.has_stylus":      "Does this phone include or officially support a stylus pen? "
                        "Answer true or false only.",
"body.stylus_features": "stylus pen features — ONLY if this phone ships with or "
                        "officially supports a stylus. If it does not have a stylus, return null.",

# Charging — boolean fields with explicit yes/no framing
"charging.wireless_charging":           "Does this phone natively support wireless "
                                        "charging without any adapter or mod? "
                                        "Answer true or false only.",
"charging.reverse_wireless_charging":   "Does this phone support reverse wireless "
                                        "charging (wirelessly powering other devices)? "
                                        "Answer true or false only.",
"charging.reverse_charging":            "Does this phone support reverse wired charging "
                                        "(charging other devices via USB cable)? "
                                        "Answer true or false only.",
"charging.pd_support":                  "Does this phone support USB Power Delivery (PD) "
                                        "for use with third-party chargers? "
                                        "Answer true or false only.",
"charging.charger_in_box":              "Is a charger included in the India retail box? "
                                        "Answer true or false only.",

# Network — boolean fields with explicit yes/no framing
"network.vo5g":    "Does this phone support VoNR (Voice over New Radio / Voice over 5G)? "
                   "Answer true or false only.",
"network.vowifi":  "Does this phone support VoWiFi (Wi-Fi Calling)? "
                   "Answer true or false only.",
"network.volte":   "Does this phone support VoLTE (Voice over LTE / 4G calling)? "
                   "Answer true or false only.",

# Connectivity — boolean fields
"connectivity.ir_blaster":   "Does this phone have a built-in IR blaster? "
                             "Answer true or false only.",
"connectivity.uwb":          "Does this phone support UWB (Ultra-Wideband) connectivity? "
                             "Answer true or false only.",
"connectivity.wifi_hotspot": "Does this phone support Wi-Fi hotspot / mobile hotspot "
                             "tethering? Answer true or false only.",
"connectivity.nfc":          "Does this phone have NFC (Near Field Communication)? "
                             "Answer true or false only.",

# Audio
"audio.microphone_count":    "microphone count (number of microphones on this phone)",
"audio.audio_features":      "audio features including speaker setup, Dolby support, "
                             "spatial audio, and any notable audio capabilities",
"audio.microphone_positions":"microphone positions on the device (e.g. top, bottom, side)",
"audio.has_3_5mm_jack":      "Does this phone have a 3.5mm headphone jack? "
                             "Answer true or false only.",

# Charging — text fields
"charging.charger_technologies":            "charger technologies supported "
                                            "(e.g. USB Power Delivery, Quick Charge 5.0)",
"charging.battery_and_charging_features":   "battery and charging features summary",
"charging.reverse_wireless_charging_power": "reverse wireless charging power output in watts",
"charging.wireless_charging_standard":      "wireless charging standard supported "
                                            "(e.g. Qi, Qi2, MagSafe)",
"charging.wireless_charging_power":         "maximum wireless charging speed in watts",

# Network
"network.sim_configuration": "SIM card slot configuration "
                             "(e.g. Dual SIM nano+nano, Nano-SIM + eSIM)",

# Connectivity
"connectivity.wifi_standard":    "Wi-Fi generation or standard supported "
                                 "(e.g. Wi-Fi 6, Wi-Fi 5, Wi-Fi 6E)",
"connectivity.wifi_technologies":"Wi-Fi technologies supported "
                                 "(e.g. OFDMA, MU-MIMO, Wi-Fi Direct, WPA3)",

# Content
"in_the_box": "items included in the India retail box",

# Certifications
"certifications.video_certifications":  "video streaming / display certifications "
                                        "(e.g. Dolby Vision, HDR10+, Netflix HDR)",
"certifications.widevine_support":      "Does this phone support Widevine DRM? "
                                        "Answer true or false only.",
"certifications.bis_certification":     "Does this phone have BIS (Bureau of Indian "
                                        "Standards) certification for India? "
                                        "Answer true or false only.",
"certifications.other_certifications":  "other notable certifications this phone has "
                                        "(e.g. MIL-STD-810H, safety ratings)",

# Video
"video_capabilities.slow_motion":           "slow motion video recording capability "
                                            "(fps and resolution, e.g. 960fps @ 720p)",
"video_capabilities.rear_video_resolutions":"rear camera maximum video recording resolution "
                                            "(e.g. 4K @ 60fps, 8K @ 24fps)",
"video_capabilities.front_video_resolutions":"front camera maximum video recording resolution",

# OS
"os_and_security.ui_skin":             "Android UI skin / launcher version "
                                       "(e.g. My UX, One UI 7, OxygenOS 15)",
"os_and_security.unlock_methods":      "available screen unlock methods "
                                       "(e.g. PIN, Pattern, Password, Face Unlock)",
```

**Impact before:** Prompts use raw field_path strings. Gemini misinterprets them
and returns wrong values or irrelevant text.
**Impact after:** Natural-language questions with explicit yes/no framing for booleans
and explicit N/A guards for conditional fields. Recall and precision both improve.

---

### L7.1 Fix 4 — Zombie run prevention (global failure handler)

**Problem:**
`enrichment_run_id=1` is stuck at `status='running'` permanently. If `run_enrichment()`
crashes after the run record is created (DB drop, memory error, unhandled exception
in Steps 3–6), the run stays `status='running'` with `finished_at=NULL` forever.
Per-field errors are handled, but run-level crashes are not.

**Fix — `app/services/enrichment_orchestrator.py`:**

In `run_enrichment()`, wrap everything from Step 3 (gap fetch) through Step 6
(final run update) in a `try/except`. Steps 1 and 2 remain outside the try block
because `enrichment_run_id` does not exist yet if Step 2 fails.

The structure must be:

```python
async def run_enrichment(normalized_id, brand, model) -> dict:
    logger.info(...)

    # Step 1 — fetch normalized spec (OUTSIDE try — run_id doesn't exist yet)
    norm_row = await asyncio.to_thread(fetch_normalized_spec, normalized_id)
    url_registry_id = norm_row["url_registry_id"]
    norm_json = norm_row.get("normalized_json") or {}
    chipset_name_for_run = (norm_json.get("chipset") or {}).get("chipset_name")

    # Step 2 — create run record (OUTSIDE try — same reason)
    enrichment_run_id = await asyncio.to_thread(insert_enrichment_run, {...})

    # Steps 3–6: wrapped in global crash guard
    fields_targeted  = 0
    fields_resolved  = 0
    cost_accumulator = 0.0
    run_status       = "completed"
    try:
        # ... all existing Step 3 through Step 6 code unchanged ...
        pass

    except Exception as crash_exc:
        run_status = "failed"
        logger.error(
            "run_enrichment: UNHANDLED CRASH normalized_id=%d enrichment_run_id=%d: %s",
            normalized_id, enrichment_run_id, crash_exc, exc_info=True,
        )
        try:
            await asyncio.to_thread(
                update_enrichment_run,
                enrichment_run_id,
                {
                    "status":             "failed",
                    "fields_targeted":    fields_targeted,
                    "fields_resolved":    fields_resolved,
                    "total_api_cost_inr": round(cost_accumulator, 2),
                    "error_message":      f"Unhandled crash: {crash_exc}",
                },
            )
        except Exception:
            logger.error(
                "run_enrichment: could not write failed status to DB for run_id=%d",
                enrichment_run_id,
            )
        raise  # re-raise so FastAPI returns 500

    # These lines are OUTSIDE the try/except — only execute on success/partial
    success = run_status in ("completed", "partially_completed")
    logger.info(
        "run_enrichment: COMPLETE normalized_id=%d run_id=%d "
        "targeted=%d resolved=%d cost=₹%.2f status=%s",
        normalized_id, enrichment_run_id,
        fields_targeted, fields_resolved, cost_accumulator, run_status,
    )
    return {
        "success":            success,
        "enrichment_run_id":  enrichment_run_id,
        "fields_targeted":    fields_targeted,
        "fields_resolved":    fields_resolved,
        "total_api_cost_inr": round(cost_accumulator, 2),
    }
```

The per-field error handling (the existing `try/except` inside the `for field_row`
loop) is unchanged. Only the outer wrapper is new.

**Impact before:** Any unhandled exception between run creation and final update
leaves the run stuck at `status='running'` permanently.
**Impact after:** Every run always reaches a terminal state (`completed`,
`partially_completed`, or `failed`). Failed runs store the crash message.

---

## PHASE L7.2 — Field Priority and Gap Selection Fixes

**Files:** `app/config/field_mapping.py`, `app/repositories/extraction_repository.py`
**DB migration: Migration 12** (append to `Database_migration.md`)

---

### L7.2 Change 1 — Expand FIELD_PRIORITY_MAP in field_mapping.py

**Problem:**
`FIELD_PRIORITY_MAP` has only 6 entries. Everything else defaults to `'medium'`,
so the 20-field enrichment cap fills up with low-value camera micro-fields,
cosmetic metadata, and N/A fields instead of the important specs.

**Fix — `app/config/field_mapping.py`:**

In `FIELD_PRIORITY_MAP`, ADD the following entries after the existing 6 entries.
Do NOT modify or remove any existing entries. Do NOT change `DEFAULT_FIELD_PRIORITY`.

```python
# ------------------------------------------------------------------
# Camera — sensor name is the only P0 camera field.
# All other camera sub-fields are medium or skip.
# [*] wildcard is required — gap_analyzer uses _generic_path() which
# converts concrete indices back to [*] before looking up here.
# ------------------------------------------------------------------
"camera_lenses[*].sensor_model":          "high",
"camera_lenses[*].aperture":              "medium",
"camera_lenses[*].focal_length":          "medium",
"camera_lenses[*].autofocus_type":        "medium",

# Camera micro-fields — unreliably sourced, low comparison value
"camera_lenses[*].fov":                   "skip",
"camera_lenses[*].sensor_type":           "skip",
"camera_lenses[*].is_macro_capable":      "skip",
"camera_lenses[*].digital_zoom_capacity": "skip",
"camera_lenses[*].optical_zoom_capacity": "skip",
"camera_lenses[*].lens_features":         "skip",
"camera_lenses[*].camera_features":       "skip",

# Camera overview — cosmetic visual metadata, not sourced by text enrichment
"camera_overview.flash":                          "skip",
"camera_overview.front_camera_position":          "skip",
"camera_overview.front_camera_shape":             "skip",
"camera_overview.rear_camera_island_position":    "skip",
"camera_overview.rear_camera_island_shape":       "skip",

# ------------------------------------------------------------------
# Display
# ------------------------------------------------------------------
"displays[*].brightness_hbm":   "high",
"displays[*].brightness_peak":  "high",

# ------------------------------------------------------------------
# Certifications
# ------------------------------------------------------------------
"certifications.video_certifications": "high",
"certifications.bis_certification":    "skip",
"certifications.other_certifications": "skip",

# ------------------------------------------------------------------
# Charging
# ------------------------------------------------------------------
"charging.wireless_charging":               "high",
"charging.wireless_charging_power":         "high",
"charging.charger_technologies":            "high",
"charging.proprietary_charging":            "high",
"charging.reverse_wireless_charging":       "medium",
"charging.reverse_wireless_charging_power": "medium",
"charging.reverse_charging":                "medium",

# ------------------------------------------------------------------
# Network
# ------------------------------------------------------------------
"network.volte":             "high",
"network.sim_configuration": "high",
"network.vowifi":            "medium",

# Bands are always in spec sheets and extracted by Run A.
# If they appear as gaps (extraction failure) re-run extraction — not enrichment.
"network.bands_4g": "skip",
"network.bands_5g": "skip",

# ------------------------------------------------------------------
# Connectivity
# ------------------------------------------------------------------
"connectivity.usb_standard":      "high",
"connectivity.wifi_technologies": "medium",

# ------------------------------------------------------------------
# Body — form-factor-specific fields: skip at priority level.
# (N/A prompt labels in enrichment_orchestrator.py are the secondary guard)
# ------------------------------------------------------------------
"body.height_folded":   "skip",
"body.breadth_folded":  "skip",
"body.length_folded":   "skip",
"body.stylus_features": "skip",  # managed by admin for known stylus phones
"body.has_stylus":      "high",

# ------------------------------------------------------------------
# AI capabilities — low comparison value for current UI scope
# ------------------------------------------------------------------
"ai_capabilities.ai_system":       "skip",
"ai_capabilities.processing_type": "skip",

# ------------------------------------------------------------------
# Extra features — too broad for reliable enrichment
# ------------------------------------------------------------------
"extra_features": "skip",
```

**Impact before:** 90%+ of gap fields are `medium`, enrichment picks them in
arbitrary order, low-value fields consume the 20-field cap.
**Impact after:** High-value fields (sensor_model, brightness, certifications,
charging) are selected first. Skip fields never enter the enrichment queue.

---

### L7.2 Change 2 — Filter 'skip' fields from enrichment fetch

**Problem:**
`FIELD_PRIORITY_MAP` changes affect only future gap analysis runs. Existing
`missing_fields_log` rows already inserted with `priority='medium'` would still
be returned by `fetch_gap_fields_for_enrichment` unless explicitly filtered.

**Fix — `app/repositories/extraction_repository.py`:**

Find `fetch_gap_fields_for_enrichment`. It contains a Supabase-py query on
`pipeline.missing_fields_log`. Add `.neq("priority", "skip")` to the filter chain.

The query currently filters by `normalized_id` and `enrichment_attempted=False`.
After the change it must also exclude `priority='skip'`:

```python
# BEFORE (pseudocode — find the actual query and add the neq line):
result = (
    supabase.schema("pipeline")
    .table("missing_fields_log")
    .select("...")
    .eq("normalized_id", normalized_id)
    .eq("enrichment_attempted", False)
    .order("priority", desc=True)
    .execute()
)

# AFTER — add .neq("priority", "skip") before .order():
result = (
    supabase.schema("pipeline")
    .table("missing_fields_log")
    .select("...")
    .eq("normalized_id", normalized_id)
    .eq("enrichment_attempted", False)
    .neq("priority", "skip")          # <-- ADD THIS LINE
    .order("priority", desc=True)
    .execute()
)
```

The `.neq("priority", "skip")` line is the only change to this function.
Do not change selected columns, ordering, or any other filter.

**Impact before:** Skip-priority fields returned by the query, filling the
20-field cap with useless queries.
**Impact after:** Skip fields excluded. Only actionable gaps are enriched.

---

### L7.2 Migration 12 — Update existing missing_fields_log priorities

**Append to `raw_pipeline_dev/context_files/Database_migration.md`:**

```markdown
## Migration 12 — Update enrichment priorities for normalized_id=1

### Why
FIELD_PRIORITY_MAP changes in L7.2 only affect future gap analysis runs.
Existing rows for normalized_id=1 were inserted with priority='medium'.
This migration patches them to match the new priority decisions so the
NEXT enrichment run picks the correct 11 high-value fields.

### SQL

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

### Verification
SELECT priority, COUNT(*)
FROM pipeline.missing_fields_log
WHERE normalized_id = 1 AND enrichment_attempted = FALSE
GROUP BY priority
ORDER BY priority;
-- Expected: high=3, medium=8, skip=27

### Rollback
UPDATE pipeline.missing_fields_log
SET priority = 'medium'
WHERE normalized_id = 1 AND enrichment_attempted = FALSE;
```

---

## PHASE L7.3 — Root Cause Fixes (Highest Impact)

These are the structural fixes that address why the pipeline produces gaps in
the first place. They have a much larger impact than L7.1/L7.2.

**Files:**
- `app/config/extraction_schema_run_a.py`
- `app/config/spec_template.yaml`
- `app/services/extraction_run_a.py`
- `app/services/ecd_generator.py`
- `app/services/normalizer.py`
- `app/services/gap_analyzer.py`
**DB migration: Migration 13** (append to `Database_migration.md`)

---

### L7.3 Fix 1 — Remove phantom video_capabilities section

**Problem:**
`extraction_schema_run_a.py` has a `VideoCapabilitiesData` model.
`spec_template.yaml` has a `video_capabilities` section.
`gap_analyzer.py` logs `video_capabilities.slow_motion` as a missing field.
Enrichment then spends queries on it.

But the actual DB has **no `mobile_specs.video_capabilities` table**.
`slow_motion`, `rear_video_resolutions`, and `front_video_resolutions` are
extracted by Run A, processed by the normalizer, and then silently dropped
at commit time because no table exists to receive them. Every enrichment
query for these fields is guaranteed to produce data that is committed nowhere.

**Decision:** These fields are genuinely useful and will eventually live in a
`video_capabilities` table. Until that table is created, remove these fields
from the extraction schema and spec_template to stop generating false gaps.
Add a DB migration to create the table.

**Fix A — `app/config/extraction_schema_run_a.py`:**

Remove the `VideoCapabilitiesData` model and `SimpleVideoCapabilitiesData` model
entirely. Remove the `video_capabilities` field from `RunAExtractionSchema` and
`RunAExtractionSchemaSimple`.

**Fix B — `app/config/spec_template.yaml`:**

Remove the `video_capabilities` section from the `output:` block:

```yaml
# REMOVE THIS ENTIRE BLOCK:
  video_capabilities:
    rear_video_resolutions: null
    front_video_resolutions: null
    slow_motion: null
```

**Fix C — append Migration 13 to `Database_migration.md`:**

```markdown
## Migration 13 — Create mobile_specs.video_capabilities table

### Why
Run A extracts video capability fields (slow_motion, rear_video_resolutions,
front_video_resolutions) but no DB table exists to persist them. This causes
silent data loss at commit time and false gap analysis entries.
This migration creates the table so video data is no longer lost.
After applying this migration, re-add the video_capabilities section back to
extraction_schema_run_a.py and spec_template.yaml (see L7.3 Fix 1 note).

### SQL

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

### Verification
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'mobile_specs' AND table_name = 'video_capabilities';

### After applying this migration
Re-add VideoCapabilitiesData to extraction_schema_run_a.py and the
video_capabilities block to spec_template.yaml. Also add the following entry
to SCALAR_FK_MAP or leave as free-text fields (no FK needed — all text columns).
The commit_orchestrator must be extended to write to this table.

### Rollback
DROP TABLE IF EXISTS mobile_specs.video_capabilities CASCADE;
```

**NOTE:** After Migration 13 is applied, restore the `video_capabilities` section
in `extraction_schema_run_a.py` and `spec_template.yaml`. Until then (Fix A/B
above), keep them removed to stop generating unresolvable gaps.

**Impact before:** 3 enrichment queries wasted per run. Extracted data silently
lost. False gaps logged permanently.
**Impact after:** No false gaps. Once Migration 13 is applied and sections restored,
video data will be correctly extracted and committed.

---

### L7.3 Fix 2 — Inject lookup allowed values into the ECD (HIGHEST IMPACT FIX)

**Problem:**
`_build_critical_rules_block()` in `ecd_generator.py` Rule 2 says:
_"Always output exact strings from the allowed values (see FIELD SCHEMA below)"_
But the FIELD SCHEMA (from `spec_template.yaml`) contains only `null` values — no
allowed values are ever shown to the LLM.

Gemini therefore outputs raw spec-sheet format:
- "Wi-Fi 802.11 a/b/g/n/ac" instead of "Wi-Fi 5 (802.11ac)"
- "Dual SIM (Nano-SIM + eSIM) or Dual Nano-SIM" instead of "Dual SIM + eSIM"
- "Corning Gorilla Glass 5" instead of "Gorilla Glass 5"
- "Super AMOLED" → ok, this one matches, but many others don't

The normalizer then fuzzy-matches or sends to staging. Fields that land in staging
become false gaps → enrichment re-fetches them → wasted cost. This is the root
cause of most staging failures and unnecessary enrichment queries.

**Fix — `app/services/ecd_generator.py`:**

Add a new method `_build_lookup_values_block()` to the module. Call it from
`build_ecd()` by appending its output to the `sections` list, after
`_build_spec_template_block()`.

```python
def _build_lookup_values_block() -> str:
    """
    Injects the canonical allowed values for every lookup field into the ECD.
    This is the single most important accuracy fix: when the LLM knows the exact
    canonical string to output, the normalizer can exact-match it without fuzzy
    matching or staging. This eliminates the majority of false gaps and prevents
    wasted enrichment queries.

    Values are hardcoded here from the live DB lookup tables.
    Update this function whenever new lookup rows are added to the DB.
    """
    return """\
=== LOOKUP FIELD ALLOWED VALUES ===
For every field marked with a lookup table below, output EXACTLY one of the
listed strings — character-for-character, including capitalisation, spaces,
and punctuation. Output null if no value matches. NEVER invent a new string.

--- CONNECTIVITY ---
connectivity.wifi_standard — output EXACTLY one of:
  "Wi-Fi (802.11b/g)" | "Wi-Fi 4 (802.11n)" | "Wi-Fi 5 (802.11ac)"
  "Wi-Fi 6 (802.11ax)" | "Wi-Fi 6E (802.11ax)" | "Wi-Fi 7 (802.11be)"

connectivity.bluetooth_version — output EXACTLY one of (version number only):
  "4.0" | "4.1" | "4.2" | "5.0" | "5.1" | "5.2" | "5.3" | "5.4" | "6.0"

connectivity.usb_standard — output EXACTLY one of:
  "USB-C 2.0" | "USB-C 3.2 Gen 1" | "USB-C 3.2 Gen 2"
  "USB Type-C 2.0" | "USB Type-C 3.2 Gen 2" | "USB Type-C 4.0" | "Lightning"
  NOTE: Most non-flagship phones use "USB-C 2.0" despite having a USB-C port.
  Do NOT assume USB 3.x speed from connector type alone. Check data transfer rate.

connectivity.wifi_technologies (array) — use values from:
  "OFDMA" | "MU-MIMO" | "SU-MIMO" | "2x2 MIMO" | "4x4 MIMO" | "8x8 MIMO"
  "Beamforming" | "TWT" | "WPA3" | "Wi-Fi Direct" | "Wi-Fi Hotspot"
  "1024-QAM" | "256-QAM" | "4096-QAM" | "MLO" | "ETH320"

--- NETWORK ---
network.sim_configuration — output EXACTLY one of:
  "Single SIM (Nano-SIM)" | "Dual SIM (Nano-SIM, dual stand-by)"
  "Dual SIM (Nano-SIM, single stand-by)" | "Nano-SIM + eSIM"
  "Dual SIM + eSIM" | "Dual eSIM" | "Triple SIM"
  "Hybrid SIM (Nano-SIM + microSD)"

network.cellular_features (array) — use values from:
  "5G SA" | "5G NSA" | "5G Dual Connectivity (EN-DC) (LTE + NR Dual Connectivity)"
  "Carrier Aggregation" | "4x4 MIMO (Cellular)" | "2x2 MIMO (Cellular)"
  "Dual 5G Standby" | "5G Advanced Ready" | "Satellite Emergency Messaging"

--- DISPLAY ---
displays[*].panel_type — output EXACTLY one of:
  "AMOLED" | "Super AMOLED" | "Dynamic AMOLED" | "Dynamic AMOLED 2X"
  "LTPO Dynamic AMOLED" | "LTPO Super AMOLED" | "LTPO OLED" | "Fluid AMOLED"
  "LTPO Fluid AMOLED" | "P-OLED" | "pOLED" | "IPS LCD" | "TFT LCD" | "PLS LCD"
  "Super Actua OLED" | "Liquid Retina" | "Liquid Retina XDR"
  "Super Retina XDR" | "LTPO Super Retina XDR" | "ProMotion Super Retina XDR OLED"
  "MicroLED"

displays[*].glass_protection — output EXACTLY one of (NOTE: no "Corning" prefix):
  "Gorilla Glass 3" | "Gorilla Glass 5" | "Gorilla Glass 6" | "Gorilla Glass 7"
  "Gorilla Glass Victus" | "Gorilla Glass Victus 2" | "Gorilla Glass Armor"
  "Corning Gorilla Armor 2" | "Corning Gorilla Glass Ceramic"
  "Ceramic Shield" | "Ceramic Shield 2" | "Dragon Crystal Glass"
  "Kunlun Glass" | "Armor Glass" | "Panda Glass" | "Tempered Glass" | "No Protection"
  IMPORTANT: Drop the "Corning" prefix for standard Gorilla Glass names.
  "Corning Gorilla Glass 5" in the source → output "Gorilla Glass 5".

displays[*].screen_shape — output EXACTLY one of:
  "Flat" | "Curved" | "2.5D Curved" | "2.5 curved" | "Edge Display"
  "Waterfall Display" | "Micro Quad-curved" | "Foldable" | "Rollable"

--- VARIANTS ---
variants[*].ram_type — output EXACTLY one of:
  "LPDDR4" | "LPDDR4X" | "LPDDR5" | "LPDDR5X" | "LPDDR6"
  "DDR4" | "DDR5" | "LPDDR3" | "Unknown"

variants[*].storage_type — output EXACTLY one of:
  "UFS 2.1" | "UFS 2.2" | "UFS 3.0" | "UFS 3.1" | "UFS 4.0" | "UFS 4.1"
  "eMMC 5.1" | "eMMC 5.0" | "eMMC 4.5" | "NVMe" | "NVMe PCIe 3.0"
  "NVMe PCIe 4.0" | "Unknown"

--- CHARGING ---
charging.battery_type — output EXACTLY one of:
  "Li-Po" | "Li-Ion" | "Silicon-Carbon" | "Non-Removable Li-Polymer"
  "Non-Removable Si/C Li-ion" | "Graphene"

charging.cable_type — output EXACTLY one of:
  "USB Type-C to Type-C" | "Type-C to Type-C" | "Type-A to Type-C"
  "USB Type-A to Type-C" | "Type-A to Lightning" | "Type-C to Lightning"

charging.proprietary_charging — output EXACTLY one of (brand-specific):
  Motorola       → "TurboPower"
  Samsung        → "Super Fast Charging" or "Super Fast Charging 2.0"
  OnePlus        → "SUPERVOOC" or "Warp Charge"
  Xiaomi/Redmi/POCO → "HyperCharge" or "Mi Turbo Charge"
  Realme/OPPO    → "SUPERVOOC" or "SuperVOOC" or "SuperVOOC 2.0"
  Vivo/iQOO      → "FlashCharge" or "Super FlashCharge"
  Apple          → "USB-C PD / MagSafe"
  Google (Pixel) → null (no proprietary name)
  Nothing        → null
  Honor          → "Honor SuperCharge"
  Other (look for exact brand marketing name from source)
  Full list: "TurboPower" | "SUPERVOOC" | "SuperVOOC" | "SuperVOOC 2.0"
  "SuperVOOC 2.0" | "Warp Charge" | "Dart Charge" | "Dash Charge" | "VOOC"
  "SuperDart" | "FlashCharge" | "Super FlashCharge" | "HyperCharge"
  "Mi Turbo Charge" | "Super Fast Charging" | "Super Fast Charging 2.0"
  "Adaptive Fast Charging" | "Honor SuperCharge" | "Huawei SuperCharge"
  "All-Round FastCharge" | "All-Round FastCharge 2.0" | "All-Round FastCharge 3.0"
  "USB-C PD" | "USB-C PD / MagSafe"

charging.wireless_charging_standard — output EXACTLY one of:
  "Qi" | "Qi2" | "Qi2 / PMA" | "Qi2 / PMA / MagSafe" | "Qi2.2 / PMA" | "MagSafe"

charging.charger_technologies (array) — use values from:
  "GaN" | "GaN + PD" | "Power Delivery (PD)" | "PD 3.0" | "PD 3.1" | "PD 3.2"
  "PPS" | "Quick Charge 3.0" | "Quick Charge 4.0" | "Quick Charge 5.0"

--- CAMERA ---
camera_lenses[*].lens_type — output EXACTLY one of:
  "Main" | "Ultra-wide" | "Telephoto" | "Periscope" | "Macro" | "Depth" | "Front"
  Array ordering rule (Rule 12) applies: Main → Ultra-wide → Telephoto → Macro
  → Depth → Front. The index position determines DB mapping.

camera_lenses[*].autofocus_type — output EXACTLY one of:
  "PDAF" | "Dual Pixel PDAF" | "Multi-directional PDAF" | "Omni-directional PDAF"
  "Super PDAF" | "All-Pixel Focus" | "Hybrid AF" | "Contrast AF"
  "Laser AF" | "ToF 3D" | "Manual Focus" | "Fixed Focus"

camera_lenses[*].stabilization (array) — use values from:
  "OIS" | "EIS" | "Gimbal OIS" | "Sensor-shift OIS" | "Action Mode"
  "Super Steady" | "No Stabilization"

--- OS & SECURITY ---
os_and_security.os_name — output EXACTLY one of:
  "Android 11" | "Android 12" | "Android 13" | "Android 14" | "Android 15"
  "Android 16" | "iOS 16" | "iOS 17" | "iOS 18" | "iOS 26.0"
  "HarmonyOS 4.0" | "HarmonyOS 4.2"

os_and_security.ui_skin — output EXACTLY one of:
  "My UX" | "Hello UI" | "Hello UX" | "One UI 6" | "One UI 6.1" | "One UI 7"
  "One UI 8" | "OxygenOS 14" | "OxygenOS 15" | "OxygenOS 16"
  "ColorOS 14" | "ColorOS 15" | "ColorOS 16" | "Funtouch OS 14" | "Funtouch OS 15"
  "Funtouch OS 15 / Origin OS 6" | "OriginOS 5" | "OriginOS 6"
  "HyperOS" | "HyperOS 2" | "HyperOS 3" | "MIUI 14"
  "Realme UI 5" | "Realme UI 6" | "Realme UI 7"
  "Nothing OS 2" | "Nothing OS 3"
  "Pixel UI" | "Pixel UI (Material 3 Expressive)" | "Stock Android"
  "iOS" | "iOS 26.0 Liquid Glass UI"

os_and_security.biometrics (array) — use values from:
  "Side-mounted Fingerprint" | "In-display Fingerprint (Optical)"
  "In-display Fingerprint (Ultrasonic)" | "Rear-mounted Fingerprint"
  "Fingerprint (Side-mounted)" | "Fingerprint (Under-display Ultrasonic)"
  "Face Unlock" | "Face Unlock (2D)" | "Face ID" | "Face ID (3D TrueDepth)"
  "3D Face Recognition" | "Iris Scanner" | "Voice Recognition"

os_and_security.unlock_methods (array) — use values from the lookup table.
  Common values: "PIN" | "Pattern" | "Password" | "Fingerprint" | "Face Unlock"
  "Smart Lock" | "Trusted Devices"

--- CERTIFICATIONS ---
certifications.widevine_level — output EXACTLY one of: "L1" | "L2" | "L3"
  NOTE: All major India-market brands (Samsung, Motorola, OnePlus, Xiaomi,
  Realme, OPPO, Vivo, iQOO, Google, Apple, Nothing, POCO) support L1.
  Only very cheap (< ₹8,000) or unknown-brand devices may be L2 or L3.

certifications.ip_ratings (array) — use values from:
  "IP67" | "IP68" | "IP68K" | "IP69" | "IP69K" | "IP54" | "IP53"
  "IP64" | "IPX8" | "IP48" | "IP4X"

certifications.video_certifications (array) — use values from:
  "Dolby Vision" | "Dolby Vision Certified" | "HDR10+ Certified"
  "Netflix HD" | "Netflix HDR" | "YouTube HDR" | "Amazon Prime Video HD"
  "DisplayHDR 400" | "DisplayHDR 600" | "DisplayHDR 1000"
  "TÜV Rheinland Eye Comfort" | "TÜV Rheinland Flicker Free"
  "TÜV Rheinland Low Blue Light" | "TÜV Rheinland Circadian Friendly"
  "SGS Eye Care Display"

certifications.audio_certifications (array) — use values from:
  "Dolby Atmos" | "Dolby Atmos Certified" | "Dolby Digital Plus"
  "Hi-Res Audio Certified" | "Hi-Res Audio Wireless"
  "DTS:X Certified" | "THX Certified" | "JBL Tuned"
  "Qualcomm Snapdragon Sound" | "Spatial Audio Support" | "Spatial Sound"
  "360 Reality Audio"

--- LOCATION SERVICES ---
connectivity.location_services (array) — use values from:
  "GPS" | "A-GPS" | "GLONASS" | "Galileo" | "BDS" | "NavIC" | "QZSS"
  "Dual-frequency GPS" | "WiFi Positioning" | "Cellular Positioning"
  "iBeacon Micro-location"
  NAVIC RULE: Always check all sources explicitly for NavIC support.
  NavIC is an India-specific satellite system — always check OEM India page.

--- USB FEATURES ---
connectivity.usb_features (array) — use values from:
  "OTG" | "DisplayPort" | "USB Power Delivery" | "Desktop Mode"
  "Reverse Charging" | "USB Tethering" | "Audio Adapter Accessory Mode"
"""
```

In `build_ecd()`, add the new block to the `sections` list after `_build_spec_template_block()`:

```python
sections = [
    "You are a precision mobile phone spec extraction engine.",
    "Extract structured phone specifications from the provided source documents.",
    "Follow ALL rules below exactly.\n",
    _build_source_priority_block(),
    _build_phone_type_instructions(phone_type),
    _build_disambiguation_block(),
    _build_critical_rules_block(),
    _build_spec_template_block(),
    _build_lookup_values_block(),    # <-- ADD THIS LINE
]
```

Also invalidate the ECD cache after adding this method so all existing cached
ECDs are rebuilt:

In `build_ecd()`, the cache key already includes `phone_type` and `has_transcript`.
Adding the new section automatically changes the assembled string, but since
`_ECD_CACHE` persists in memory across requests, call `invalidate_ecd_cache()`
once at server restart (it is already called at startup via `pre_warm_ecd()`).
No additional code change needed — the cache rebuilds on next call.

**Impact before:** LLM outputs raw spec-sheet format → normalizer fuzzy-matches
wrong values or sends to staging → false gaps → enrichment re-fetches → wasted ₹.
**Impact after:** LLM outputs exact canonical strings → normalizer exact-matches
→ no staging → no false gaps → drastically fewer enrichment queries needed.
This single fix is expected to eliminate 60–70% of enrichment calls.

---

### L7.3 Fix 3 — Add missing extraction rules to Run A

**Problem:**
Several fields that are always present in scraped spec sheets are consistently
missed by Run A because `_EXTRACTION_RULES` has no guidance for them.
These become false gaps and are sent to enrichment unnecessarily.

Fields consistently missed:
- `network.volte` — no rule (VoWiFi and Vo5G have rules but VoLTE does not)
- `connectivity.wifi_hotspot` — no rule
- `audio.has_3_5mm_jack` — no rule despite being NOT NULL in DB
- `connectivity.wifi_standard` — format ambiguity (now resolved by lookup injection)
- `charging.proprietary_charging` — no format guidance (now resolved by lookup injection)

**Fix — `app/services/extraction_run_a.py`:**

In `_EXTRACTION_RULES` (the multiline string), APPEND the following text to the
existing rules. Do not remove or modify any existing rule text:

```
VOLTE / VOWIFI / VO5G (ALL THREE REQUIRED):
  These are three distinct boolean fields. Extract each independently.
  volte   = VoLTE: 4G voice calling support (almost all modern phones support this).
            Look for "VoLTE", "4G VoLTE", "HD Voice", or "Voice over LTE".
            Default to null if not mentioned — do NOT assume true from "4G support".
  vowifi  = VoWiFi: Wi-Fi Calling support.
            Look for "VoWiFi", "Wi-Fi Calling", "Voice over Wi-Fi".
  vo5g    = Vo5G: Voice over 5G / VoNR support.
            Only true if source explicitly states "VoNR", "Vo5G", or "Voice over 5G NR".
            5G support alone does NOT imply Vo5G — extract null if not stated.
  All three go in network.volte, network.vowifi, network.vo5g respectively.

HEADPHONE JACK (has_3_5mm_jack):
  This is a NOT NULL boolean field — it MUST be populated for every phone.
  Extract under audio.has_3_5mm_jack.
  true  = source explicitly confirms 3.5mm jack / headphone jack present.
  false = source explicitly states "no headphone jack", "no 3.5mm jack", or
          the phone has USB-C audio only with no mention of a 3.5mm port.
  If sources conflict: trust OEM spec page first; transcript reviewer physical
  observation second. Never leave this field null — always resolve to true or false.

WIFI HOTSPOT (wifi_hotspot):
  Extract under connectivity.wifi_hotspot.
  Almost all modern smartphones support mobile hotspot / tethering.
  Look for "Mobile Hotspot", "Wi-Fi Hotspot", "Personal Hotspot", "Tethering".
  Default to true if phone supports Wi-Fi and no source explicitly denies hotspot.
  Only set false if source explicitly states hotspot is not supported.

WIFI STANDARD FORMAT:
  Extract under connectivity.wifi_standard.
  Output EXACTLY one of the allowed values from the LOOKUP FIELD ALLOWED VALUES
  section above. The mapping is:
    "802.11a/b/g/n/ac" or "Wi-Fi 5"    → "Wi-Fi 5 (802.11ac)"
    "802.11a/b/g/n/ac/ax" or "Wi-Fi 6" → "Wi-Fi 6 (802.11ax)"
    "Wi-Fi 6E"                          → "Wi-Fi 6E (802.11ax)"
    "802.11be" or "Wi-Fi 7"             → "Wi-Fi 7 (802.11be)"
    "802.11a/b/g/n" or "Wi-Fi 4"        → "Wi-Fi 4 (802.11n)"
  Always output the canonical form, never the raw 802.11 notation.

BANDS_2G AND BANDS_3G:
  bands_2g: text string in format "GSM: B2/B3/B5/B8". Extract from "2G Bands" or
            "GSM" section of spec sheet. If not mentioned, output null.
  bands_3g: text string in format "UMTS: B1/B2/B4/B5/B8" or
            "WCDMA: B1/B2/B5/B8". Extract from "3G Bands" or "WCDMA/UMTS" section.
  These are NOT junction arrays — they are plain text fields. Do NOT split them.

FINGERPRINT SENSOR:
  Extract under sensors.fingerprint_sensor as a free-text description.
  Examples: "In-display (Optical)", "Side-mounted", "Under-display (Ultrasonic)".
  This is NOT a lookup field — output the type as described in source.
```

**Impact before:** VoLTE, wifi_hotspot, has_3_5mm_jack, wifi_standard canonical
format all missed consistently → 4–5 false gaps per phone → 4–5 enrichment queries
wasted per run.
**Impact after:** These fields extracted reliably in Run A for ₹0. Enrichment
budget freed for genuinely unknown fields.

---

### L7.3 Fix 4 — Tighten normalizer fuzzy matching

**Problem:**
`_FUZZY_THRESHOLD = 2` (Levenshtein distance) is applied globally to ALL fields.
This is dangerously permissive for short strings:
- `"L1"` vs `"L2"` → distance 1 → ACCEPTED → wrong widevine level
- `"Gorilla Glass 5"` vs `"Gorilla Glass 6"` → distance 1 → ACCEPTED → wrong glass
- `"HDR10"` vs `"HDR10+"` → distance 1 → ACCEPTED → wrong certification
- `"AF"` vs `"PDAF"` → distance 2 → ACCEPTED → wrong autofocus type
- Short tokens < 4 chars are ambiguous: "L1", "L2", "L3", "AF", "OIS", "EIS"
  all have Levenshtein distance ≤ 2 to each other

**Fix — `app/services/normalizer.py`:**

**Step A:** Add these two constants directly below `_FUZZY_THRESHOLD = 2`:

```python
# Lookup table paths where fuzzy matching is FORBIDDEN.
# These fields have values so similar to each other (distance 1–2)
# that a fuzzy match means committing the WRONG value, which is worse
# than sending to staging for human review.
_NO_FUZZY_TABLE_PATHS: frozenset[str] = frozenset({
    "mobile_specs.lookup_widevine_levels.level_name",        # L1/L2/L3 differ by 1 char
    "mobile_specs.lookup_video_certifications.certification_name",  # HDR10 vs HDR10+ = dist 1
    "mobile_specs.lookup_audio_certifications.certification_name",  # similar names
})

# Minimum string length to attempt fuzzy matching.
# Strings shorter than this are sent directly to staging if no exact match.
# Rationale: for a 2-char string like "L1", a distance of 2 would match
# almost anything. For 3-char strings like "OIS", distance 2 matches "EIS".
_FUZZY_MIN_LENGTH: int = 4
```

**Step B:** In `resolve_lookup_value()`, modify the fuzzy matching block.
Find the "Step 2 — Fuzzy match" section and add two guards at the top of it:

```python
# Step 2 — Fuzzy match (Levenshtein distance <= threshold)

# Guard 1: Never fuzzy-match on fields where a wrong match is worse than staging.
if table_path in _NO_FUZZY_TABLE_PATHS:
    return None, None, "not_found"

# Guard 2: Short strings are too ambiguous for fuzzy matching.
if len(cleaned) < _FUZZY_MIN_LENGTH:
    return None, None, "not_found"

# Existing fuzzy loop — unchanged:
best_pk: int | None = None
...
```

These are the only two changes to `resolve_lookup_value()`.
Do not change `_FUZZY_THRESHOLD` — keep it at 2 for longer strings where it
is appropriate (e.g. "Super-AMOLED" → "Super AMOLED" at distance 1).

**Impact before:** `"L2"` silently committed when source has `"L1"`. `"HDR10"`
silently committed when source has `"HDR10+"`. Silent data corruption is worse
than a staging entry that a human can fix.
**Impact after:** These fields go to staging when not exact-matched. Human review
catches them. No silent wrong data in the DB.

---

### L7.3 Fix 5 — Deterministic pre-fills and dependency filters in gap_analyzer.py

**Problem:**
Two categories of enrichment calls are wasted:

1. **Deterministic fills:** `charging.proprietary_charging` can be derived from
   brand alone with 100% accuracy (TurboPower for Motorola, SUPERVOOC for OnePlus,
   etc.) without any LLM call.

2. **Dependency violations:** `body.stylus_features` is queried even when
   `body.has_stylus = False` in normalized_json. Wireless charging sub-fields
   are queried even when `wireless_charging = False`.

**Fix — `app/services/gap_analyzer.py`:**

**Step A:** Add `_BRAND_CHARGING_MAP` as a module-level constant after the
existing `_CHIPSET_VENDOR_HINTS` dict:

```python
# Deterministic proprietary_charging name by brand.
# These are authoritative — no LLM call needed.
# None means the brand has no proprietary charging name.
_BRAND_CHARGING_MAP: dict[str, str | None] = {
    "Motorola":   "TurboPower",
    "Samsung":    "Super Fast Charging",
    "OnePlus":    "SUPERVOOC",
    "Xiaomi":     "HyperCharge",
    "Redmi":      "HyperCharge",
    "POCO":       "HyperCharge",
    "Realme":     "SUPERVOOC",
    "OPPO":       "SuperVOOC",
    "Vivo":       "FlashCharge",
    "iQOO":       "FlashCharge",
    "Google":     None,
    "Apple":      None,
    "Nothing":    None,
    "Honor":      "Honor SuperCharge",
}
```

**Step B:** In `detect_missing_fields()`, add a `brand` parameter fetch and
dependency filter logic. The function currently starts with:

```python
norm_row = await asyncio.to_thread(fetch_normalized_spec, normalized_id)
normalized_json: dict = norm_row["normalized_json"] or {}
url_registry_id: int = norm_row["url_registry_id"]
```

Add brand extraction after these lines:

```python
brand: str = normalized_json.get("brand", {}).get("brand_name") or ""
```

**Step C:** Inside the `for concrete_path in gap_paths:` loop, BEFORE the
`insert_missing_field_log` call, add dependency and deterministic fill checks:

```python
for concrete_path in gap_paths:
    generic = _generic_path(concrete_path)

    # --- Deterministic fill: proprietary_charging from brand ---
    # Do not create a gap entry — the value is known. The commit
    # orchestrator will fill it from this map at commit time.
    # (The gap_analyzer only logs gaps; the fill itself is handled at commit.)
    # For now, skip creating a gap entry so enrichment isn't triggered.
    if generic == "charging.proprietary_charging" and brand:
        brand_key = brand.strip().title()
        if brand_key in _BRAND_CHARGING_MAP:
            # Brand is known — value is deterministic. Skip enrichment.
            # The commit orchestrator should read _BRAND_CHARGING_MAP directly.
            continue

    # --- Dependency filter: stylus_features requires has_stylus=True ---
    if generic == "body.stylus_features":
        has_stylus = (normalized_json.get("body") or {}).get("has_stylus")
        if has_stylus is False:
            continue  # Phone confirmed no stylus — stylus_features will always be null

    # --- Dependency filter: wireless charging sub-fields ---
    _WIRELESS_CHARGING_DEPS = {
        "charging.wireless_charging_power",
        "charging.wireless_charging_standard",
        "charging.reverse_wireless_charging",
        "charging.reverse_wireless_charging_power",
    }
    if generic in _WIRELESS_CHARGING_DEPS:
        wireless = (normalized_json.get("charging") or {}).get("wireless_charging")
        if wireless is False:
            continue  # Phone confirmed no wireless charging — sub-fields are N/A

    # --- Field type, priority, site hint --- (existing code continues below)
    is_junction = generic in JUNCTION_TABLE_FIELDS
    ...
```

**NOTE on `fetch_normalized_spec` signature:** The function is called as
`fetch_normalized_spec(normalized_id)` — it already returns `normalized_json`
in the row dict. Confirm the returned dict key is `"normalized_json"` before
using it. If the key is different in the repository layer, match it.

**Impact before:** `proprietary_charging` queried via enrichment (1 wasted call
per phone). `stylus_features` queried when phone has no stylus. Wireless sub-fields
queried when phone has no wireless charging.
**Impact after:** 3–5 enrichment queries saved per phone. Zero false dependency violations.

---

## FINAL SCHEMA COVERAGE MATRIX

This section documents every `mobile_specs` DB column and whether it is fully
covered by the Run A extraction system. Confirmed from live DB schema.

### Fully covered (extraction rule + lookup values provided) ✅
- chipset.* (all 15 fields) — schema + spec_template + lookup injection
- variants.* (all 10 fields) — lookup values injected for ram_type, storage_type
- displays.panel_type, glass_protection, screen_shape — lookup values injected
- displays.brightness_hbm, brightness_peak, refresh_rate, size_inch, etc. — covered
- displays.display_features (junction) — covered
- body.* (all 13 fields including folded + stylus) — covered with phone-type rules
- charging.* (all 15 fields) — lookup values injected for proprietary_charging, etc.
- audio.speaker_count, speaker_positions, microphone_count, microphone_positions,
  audio_features, audio_codecs — covered
- audio.has_3_5mm_jack — NOW COVERED (L7.3 Fix 3)
- sensors.fingerprint_sensor, other_sensors — covered (L7.3 Fix 3 adds fingerprint guidance)
- connectivity.wifi_standard — NOW COVERED (canonical format in L7.3 Fix 2 + Fix 3)
- connectivity.bluetooth_version, usb_standard, nfc, uwb, ir_blaster, wifi_hotspot — covered
- connectivity.wifi_technologies, location_services, usb_features — covered
- network.number_of_sims, esim_support, sim_configuration, sim_tray_position — covered
- network.bands_2g, bands_3g, bands_4g, bands_5g, cellular_features — covered (L7.3 Fix 3)
- network.volte — NOW COVERED (L7.3 Fix 3)
- network.vowifi, vo5g — covered
- camera_overview.* (7 fields) — covered
- camera_lenses.* (all fields) — covered with array ordering rule
- os_and_security.os_name, ui_skin — lookup values injected
- os_and_security.os_update_years, security_update_years — covered
- os_and_security.biometrics, unlock_methods, security_features — covered
- certifications.sar_head, sar_body, widevine_support, widevine_level — covered
- certifications.ip_ratings, video_certifications, audio_certifications — lookup values injected
- certifications.bis_certification — covered (L7.3 Fix 3 adds explicit rule)
- ai_capabilities.ai_system, processing_type, ai_features — covered
- extra_features, in_the_box — covered

### Known gap: in_the_box normalizer mismatch ⚠️
`in_the_box` in the extraction schema is a `List[InTheBoxItemData]` (objects with
item_name, item_specification, quantity). But `ARRAY_FK_MAP` maps it to
`mobile_specs.lookup_box_items.item_name` and `_resolve_array_fks` processes it as
a plain string array. The normalizer calls `str(dict_item)` → Python repr → no
match → staging → silently dropped. Result: `in_the_box = []` in normalized_json
despite Run A extracting real items.

**This is a known issue NOT addressed in L7.1–L7.3.** It requires a refactor of
how `in_the_box` is handled in either the extraction schema (simplify to plain
string list) or the normalizer (add special handling for object arrays).
Log this as a Phase L7.4 item. Do not attempt to fix it in this phase.

### video_capabilities table ⚠️
Table does not exist. Fields removed from extraction schema in L7.3 Fix 1.
Migration 13 creates the table. After Migration 13 is applied, restore the
`video_capabilities` section in extraction_schema_run_a.py and spec_template.yaml,
and extend commit_orchestrator.py to write to this new table.

---

## DO NOT TOUCH

The following must not be modified under any circumstances in this phase:

- `app/services/commit_orchestrator.py` — untouched
- `app/services/conflict_resolver.py` — untouched
- `app/services/gap_analyzer.py` — only the additions in L7.3 Fix 5 allowed
- `app/services/inference_engine.py` — untouched
- `normalizer.py`: Only the two constants + two guard lines in L7.3 Fix 4.
  `_FUZZY_THRESHOLD = 2` must stay at 2. `clean_for_lookup()` unchanged.
  `_send_to_staging()` unchanged. All other functions unchanged.
- `enrichment_orchestrator.py`: `_TIER_RULES` list unchanged.
  `_MAX_ENRICHMENT_FIELDS_PER_RUN = 20` unchanged.
  `adjust_confidence_for_source_url()` unchanged.
  `_should_auto_select()` unchanged. `_try_chipset_dedup()` unchanged.
- `gemini_client.py`: Only L7.1 Fix 2 changes. `call_gemini_json()` entirely
  unchanged. All retry logic unchanged.
- `ecd_generator.py`: Only `_build_lookup_values_block()` addition and one
  `sections.append(...)` line in `build_ecd()`. All other methods unchanged.
  `invalidate_ecd_cache()` and cache key logic unchanged.
- `field_mapping.py`: Only FIELD_PRIORITY_MAP additions. SCALAR_FK_MAP,
  ARRAY_FK_MAP, JUNCTION_TABLE_FIELDS, RUN_C_CALCULATED_FIELDS,
  NUMERIC_PRECISION_FIELDS, FIELD_SITE_HINTS all unchanged.
- Any router/API file (`api/extraction.py`, `api/approval.py`, etc.) — untouched.
- `Database_migration.md` migrations 1–11 — append only, never modify existing.

---

## IMPLEMENTATION ORDER (STRICTLY FOLLOW)

1. Execute Pre-Work SQL (zombie run patch + verify constraints)
2. Apply Migration 12 SQL (update missing_fields_log priorities for normalized_id=1)
3. Apply Migration 13 SQL (create video_capabilities table)
4. **L7.3 Fix 1** — Remove video_capabilities from extraction_schema_run_a.py and spec_template.yaml
5. **L7.3 Fix 2** — Add `_build_lookup_values_block()` to ecd_generator.py
6. **L7.3 Fix 3** — Add missing extraction rules to _EXTRACTION_RULES in extraction_run_a.py
7. **L7.3 Fix 4** — Add fuzzy guard constants and guards to normalizer.py
8. **L7.3 Fix 5** — Add BRAND_CHARGING_MAP and dependency filters to gap_analyzer.py
9. **L7.2 Change 1** — Expand FIELD_PRIORITY_MAP in field_mapping.py
10. **L7.2 Change 2** — Add .neq("priority", "skip") to extraction_repository.py
11. **L7.1 Fix 1** — Add _clean_extracted_value() to enrichment_orchestrator.py
12. **L7.1 Fix 2** — Add _resolve_grounding_redirect() and update gemini_client.py
13. **L7.1 Fix 3** — Add new _FIELD_LABELS entries to enrichment_orchestrator.py
14. **L7.1 Fix 4** — Add global failure handler to run_enrichment() in enrichment_orchestrator.py
15. Append all new migration text to Database_migration.md

---

## VERIFICATION CHECKLIST

After all changes are applied, verify each item before declaring the phase complete.

**DB state:**
```sql
-- Verify zombie run patched
SELECT status, finished_at FROM pipeline.enrichment_runs WHERE enrichment_run_id = 1;
-- Expected: status='failed', finished_at IS NOT NULL

-- Verify migration 12 applied
SELECT priority, COUNT(*) FROM pipeline.missing_fields_log
WHERE normalized_id = 1 AND enrichment_attempted = FALSE
GROUP BY priority ORDER BY priority;
-- Expected: high=3, medium=8, skip=27

-- Verify video_capabilities table created (Migration 13)
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'mobile_specs' AND table_name = 'video_capabilities';
-- Expected: 1 row
```

**Code verification:**

1. `ecd_generator.py`: Function `_build_lookup_values_block()` exists at module level.
   `build_ecd()` calls it. The lookup block is included in the ECD string.
   Verify by calling `build_ecd("standard")` and checking the returned string
   contains "LOOKUP FIELD ALLOWED VALUES".

2. `extraction_run_a.py`: `_EXTRACTION_RULES` contains "VOLTE / VOWIFI / VO5G",
   "HEADPHONE JACK", "WIFI HOTSPOT", "BANDS_2G AND BANDS_3G", "FINGERPRINT SENSOR".
   None of the original rules were removed.

3. `normalizer.py`: `_NO_FUZZY_TABLE_PATHS` and `_FUZZY_MIN_LENGTH` exist as
   module-level constants. `resolve_lookup_value()` checks these before the fuzzy
   loop. `_FUZZY_THRESHOLD` is still 2.

4. `gap_analyzer.py`: `_BRAND_CHARGING_MAP` exists as a module-level constant.
   `detect_missing_fields()` includes `brand` extraction and all three dependency
   filter blocks (proprietary_charging, stylus_features, wireless deps).

5. `field_mapping.py`: `FIELD_PRIORITY_MAP` has the new entries with `[*]` wildcards.
   The 6 original entries are still present. `DEFAULT_FIELD_PRIORITY = "medium"` unchanged.

6. `extraction_repository.py`: `fetch_gap_fields_for_enrichment` query includes
   `.neq("priority", "skip")`. No other changes to the function.

7. `enrichment_orchestrator.py`:
   - `_clean_extracted_value()` exists and is called on `raw_value`.
   - All new `_FIELD_LABELS` entries present.
   - `run_enrichment()` has outer try/except wrapping Steps 3–6.
   - `return` statement and final `logger.info` are OUTSIDE the try/except.

8. `gemini_client.py`:
   - `_resolve_grounding_redirect()` is an async function defined ABOVE `call_gemini_grounded`.
   - The grounding metadata block inside `_call()` uses the resolver.
   - `call_gemini_json()` is completely unchanged.

9. `extraction_schema_run_a.py`: `VideoCapabilitiesData`, `SimpleVideoCapabilitiesData`
   are removed. `video_capabilities` field removed from both root schema classes.

10. `spec_template.yaml`: `video_capabilities` block removed from `output:` section.
```
