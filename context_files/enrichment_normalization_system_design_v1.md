# TechAdvisor — Enrichment & Normalisation Pipeline
## System Design Document
**Version:** 1.0
**Status:** Implementation Complete — Production Ready (Pre-Launch)
**Module:** Admin Backend — Post-Extraction Pipeline (Phases 4–7)
**Boundary:** Receives `spec_extraction_output` + `phone_experiences` from the Extraction Pipeline. Produces `final_merged_json`. Phases 7.5–11 (validation, HITL, commit, Run C) are covered in the HITL & Commit Pipeline System Design.
**Audience:** Human engineers + AI coding agents continuing development
**Depends on:** Extraction Pipeline (upstream — produces `partial_json` and `phone_experiences`)
**Last updated:** May 2026

---

## Table of Contents

1. [Purpose and Scope](#1-purpose-and-scope)
2. [Where This Pipeline Sits](#2-where-this-pipeline-sits)
3. [Architecture Overview](#3-architecture-overview)
4. [Technology Stack](#4-technology-stack)
5. [Key Architectural Decisions](#5-key-architectural-decisions)
6. [Core Components](#6-core-components)
   - 6.1 Normalisation Engine
   - 6.2 Gap Analysis
   - 6.3 Enrichment Orchestrator
   - 6.4 Conflict Resolution
   - 6.5 Final Merged JSON Builder
7. [API Surface](#7-api-surface)
8. [Data Flow Diagram](#8-data-flow-diagram)
9. [Database Tables (This Pipeline)](#9-database-tables-this-pipeline)
10. [Error Handling and Failure Modes](#10-error-handling-and-failure-modes)
11. [Constraints and Operational Notes](#11-constraints-and-operational-notes)

---

## 1. Purpose and Scope

This pipeline takes the intermediate JSON output of the Extraction Pipeline and transforms it through automated data quality passes into a clean, human-reviewable `final_merged_json` artifact ready for the HITL gate.

**This document covers Phases 4–7 only:**

- Phase 4: Normalisation (FK resolution, unit stripping, type coercion, range validation)
- Phase 5: Gap Analysis (null-field detection, type classification, site hint assignment)
- Phase 6: Enrichment (Gemini grounded search per missing field)
- Phase 7: Conflict Resolution (Run A vs. enrichment comparison, auto-resolution, final merge)

**Output of this pipeline:** `pipeline.final_merged_json` — the commit-ready artifact passed to the HITL & Commit Pipeline.

**Out of scope for this document** (covered in the HITL & Commit Pipeline System Design):
- Phase 7.5: Pre-UI System Validation (Layer 1)
- Phase 8: Admin HITL Gate
- Phase 9: Pre-Commit Validation (Layer 3)
- Phase 10: DB Commit
- Phase 11: Run C Inference Engine

**Note on `phone_experiences`:** This pipeline treats `phone_experiences` as read-only inputs (for confidence checks and Run B final check references). These are Stage 2 aggregated outputs derived from persistent `phone_experience_candidates`. They carry `is_superseded` logic from incremental Run B re-runs. See Extraction Pipeline System Design Section 6.6 for the full two-stage lifecycle. The HITL pipeline owns the `is_verified` and `is_suppressed` state transitions.

---

## 2. Where This Pipeline Sits

```
UPSTREAM (Extraction Pipeline — separate document)

  Run A → pipeline.spec_extraction_output (partial_json, evidence_json)
  Run B → pipeline.phone_experiences (is_superseded=FALSE)
          pipeline.phone_experience_candidates (Stage 1 persistent candidates)

THIS PIPELINE (Enrichment & Normalisation — Phases 4–7)

  Phase 4:  Normalisation
            → pipeline.normalized_spec_json (normalized_json)
            → pipeline.lookup_value_staging (unknown FK values)

  Phase 5:  Gap Analysis
            → pipeline.missing_fields_log

  Phase 6:  Enrichment
            → pipeline.enrichment_runs
            → pipeline.enrichment_field_candidates

  Phase 7:  Conflict Resolution + Final Merge
            → pipeline.merge_conflict_log
            → pipeline.final_merged_json  ← OUTPUT: handed to HITL pipeline

DOWNSTREAM (HITL & Commit Pipeline — separate document)

  Phase 7.5 → Pre-UI Validation
  Phase 8   → Admin HITL Gate
  Phase 9   → Pre-Commit Validation
  Phase 10  → DB Commit → mobile_specs.*
  Phase 11  → Run C Inference → pipeline.phone_spec_inferences
```

---


## 3. Architecture Overview

This pipeline is fully automated — no human in the loop. Each phase produces a database artifact that the next phase reads. The pipeline ends when `final_merged_json` is created, which is then handed to the HITL & Commit Pipeline.

**Phase ownership:**
- Phases 4–7: fully automated (no human in the loop)
- Validation, admin review, commit, and inference: all in the HITL & Commit Pipeline

**Key architectural principle: every write is idempotent.** Re-running any phase produces the same result. This enables safe retries at any point without manual cleanup.

---

## 4. Technology Stack

| Component | Technology | Notes |
|---|---|---|
| Normalisation | Pure Python | LOOKUP_CACHE in-memory, zero DB queries per field |
| Fuzzy matching | `python-Levenshtein` | Distance threshold 2, min string length 4 |
| Enrichment LLM | `gemini-2.5-flash-lite` via `call_gemini_grounded()` | Vertex AI grounding enabled |
| Enrichment cost | ₹2.94 per grounded query | Paid tier, tracked per run |
| Enrichment cap | 20 fields per run | Prevents cost explosion on complex phones |
| Conflict resolution | Pure Python | Type coercion, four-rule auto-resolution |
| DB commit | Supabase-py upserts | Idempotent saga pattern, no native transaction |

---

## 5. Key Architectural Decisions

---

### DECISION 1: In-Memory LOOKUP_CACHE for Zero-Query Normalisation

**Chosen:** Build a complete `{table_path: {cleaned_value: pk_id}}` dict at startup. Zero DB queries per field during normalisation.

**Rejected:** Per-field DB lookup (one query per FK field).

**Why:** A single phone has 80+ fields. If even half need FK resolution, that is 40+ sequential DB roundtrips per normalisation run. With Supabase over the network, each roundtrip is 20–100ms — making a single normalisation run take 1–4 seconds at minimum. The in-memory cache reduces per-phone normalisation time to <50ms regardless of field count.

**Operational note:** `build_lookup_cache()` runs at startup and on `POST /extraction/cache/refresh`. If the server restarts, call `/cache/refresh` before triggering normalisation. If the cache is empty at normalisation time, a `RuntimeError` is raised (guard in `run_normalisation`).

**Cache structure:**
```python
LOOKUP_CACHE = {
    "mobile_specs.lookup_panel_types.panel_type": {
        "super amoled": 3,
        "ltpo amoled":  7,
        ...
    },
    ...
}
```
`clean_for_lookup()` normalises strings before insertion and before lookup: lowercased, whitespace/hyphen/underscore collapsed to single space.

---

### DECISION 2: Levenshtein Fuzzy Matching with Strict Guards

**Chosen:** Fuzzy match with `_FUZZY_THRESHOLD = 2` edit distance, subject to per-table and per-string-length guards.

**Why fuzzy matching is needed:** LLM output rarely matches lookup table strings exactly. "Super-AMOLED" vs "Super AMOLED" (distance 1 after cleaning). "LPDDR 5X" vs "LPDDR5X" (distance 1 after cleaning). Without fuzzy matching, these go to staging for human review unnecessarily.

**Why guards are essential:**

`_NO_FUZZY_TABLE_PATHS` blocks fuzzy matching entirely for specific tables where similar values are intentionally different:
- `lookup_widevine_levels` — "L1" / "L2" / "L3" differ by exactly 1 character. A fuzzy match here commits the wrong DRM level.
- `lookup_video_certifications` — "HDR10" vs "HDR10+" is distance 1. A wrong match here misrepresents the phone's capabilities.

`_FUZZY_MIN_LENGTH = 4` — strings shorter than 4 characters are sent directly to staging. A 2-character string like "L1" with threshold 2 would match almost anything.

**Resolution types returned:** `"exact"` | `"fuzzy"` | `"not_found"`. Fuzzy matches are logged as issues in `normalisation_runs.issues_found` for admin audit.

---

### DECISION 3: Band Prefix Normalisation (Deterministic Before Fuzzy)

**Chosen:** `_normalize_band_value()` enforces correct prefixes before any lookup.

**Why:** The LLM occasionally outputs raw integers like "28" or "78" for network bands. Without normalisation:
- "28" cleaned → "28" → fuzzy match finds "B8" (distance 1 on "28" vs "b8") → wrong band committed
- "78" cleaned → "78" → fuzzy match finds "n7" (distance 1) → wrong band committed

The fix is deterministic: for `bands_4g` fields, strip any prefix and re-apply "B" (result: "B28"). For `bands_5g` fields, re-apply "n" (result: "n78"). Applied in `_resolve_array_fks` BEFORE `resolve_lookup_value()` is called. This bypasses fuzzy matching entirely for pure-numeric inputs.

---

### DECISION 4: Deterministic Brand Charging Fallback (Step 8.5)

**Chosen:** Fill `charging.proprietary_charging` from `_BRAND_CHARGING_FALLBACK` map after normalisation, before null counting.

**Why:** `proprietary_charging` is almost never on a spec page by its canonical name — manufacturers describe it as "TurboPower charging" not "TurboPower charging (TurboPower)". The LLM routinely leaves this field null. Rather than waste an enrichment API call on a value we can deterministically infer from brand (Motorola → "TurboPower", Samsung → "Super Fast Charging", etc.), we fill it in normalisation.

**Brands with no proprietary name** (Google, Apple, Nothing) → `None` in the map, field stays null (correct behaviour).

Runs at Step 8.5, AFTER range validation, so it never overwrites a legitimately extracted value.

---

### DECISION 5: Dependency Filters in Gap Analysis

**Chosen:** Skip gap logging for fields that are genuinely N/A based on other field values.

**Two dependency filters:**
- `body.stylus_features`: skipped if `has_stylus == False` — a phone confirmed to have no stylus will always have null stylus_features; logging a gap triggers a wasted enrichment call
- Wireless charging sub-fields (`wireless_charging_power`, `wireless_charging_standard`, `reverse_wireless_charging`, `reverse_wireless_charging_power`): skipped if `wireless_charging == False`

**Why not all dependent fields?** Only these two classes have stable binary flags that reliably indicate N/A. Other dependencies (e.g. foldable-specific fields) are handled by `_FIELD_SITE_HINTS` priority assignment or the `"skip"` priority value in `FIELD_PRIORITY_MAP`.

---

### DECISION 6: Gemini Grounded Search for Enrichment (Not Firecrawl)

**Chosen:** `call_gemini_grounded()` with Vertex AI web grounding.

**Rejected:** Firecrawl scraping (Firecrawl credits exhausted).

**Why grounded search works for enrichment:** Enrichment targets specific scalar fields (SAR value, NPU TOPS, panel type, etc.) that are well-documented in structured spec pages. A grounded search prompt like "What is the NPU TOPS for the Samsung Galaxy S25 Ultra sold in India?" reliably surfaces the answer from OEM pages and spec aggregators. Grounding gives a source URL for confidence adjustment.

**Cost:** ₹2.94 per grounded query (paid tier, tracked in `enrichment_runs.total_api_cost_inr`). With a 20-field cap, maximum cost per phone enrichment run is ₹58.80.

**Cap logic:** `_MAX_ENRICHMENT_FIELDS_PER_RUN = 20`. `fetch_gap_fields_for_enrichment()` returns rows ordered `high → medium` priority. The slice preserves the most impactful fields.

---

### DECISION 7: Source Tier Classification + URL Quality Confidence Penalty

**Chosen:** Multi-tier domain classification with multiplicative confidence penalty based on URL quality.

**Why separate oem_official from chipset_vendor (S4-P1-8):** Chipset vendor pages (qualcomm.com, mediatek.com) are authoritative for chipset specs but not for phone-level fields. A Qualcomm press release confirms npu_tops for a Snapdragon chip but tells us nothing about Samsung's specific battery capacity or India box contents. Separating these tiers prevents chipset vendor data from auto-selecting phone-level fields.

**Tier hierarchy:**
```
oem_official    — OEM brand's own India pages (samsung.com/in, oneplus.in, etc.)
chipset_vendor  — qualcomm.com, mediatek.com (chipset fields only)
trusted_aggregator — gsmarena.com, smartprix.com, 91mobiles.com, etc.
tech_media      — theverge.com, gadgets360.com, androidauthority.com, etc.
forum           — reddit.com, xda-developers.com
unknown         — unclassified domains (Vertex AI redirect URLs resolve to this)
```

**URL quality penalty** (`adjust_confidence_for_source_url()`):
- URL contains brand_slug AND model_slug → ×1.00 (no penalty)
- URL contains brand_slug only → ×0.85
- URL contains neither → ×0.80
- `source_url is None` (parametric source) → ×0.85

**Historical bug (L7.1 Fix 2):** Gemini grounding originally returned redirect URLs (`vertexaisearch.cloud.google.com/grounding-api-redirect/...`). These parsed as "unknown" tier and took the ×0.80 penalty on every candidate, so `is_selected` was always FALSE. Fix: `_resolve_grounding_redirect()` follows the redirect (HEAD request, 3s timeout) to extract the real source URL before tier classification.

---

### DECISION 8: Auto-Selection Rules and E1 Deselection Fix

**Three auto-selection rules:**

1. `source_tier == 'oem_official' AND confidence >= 0.85` → `is_selected = True` immediately. OEM official pages are the authoritative source.
2. `confidence - best_existing_confidence >= 0.20` → `is_selected = True`. A meaningfully better candidate displaces the current best.
3. All else → `is_selected = False`. Admin decides in the staging/conflict UI.

**E1 fix (critical):** Before inserting any new `is_selected=True` candidate, `deselect_all_candidates_for_field(missing_field_id)` is called. This prevents two rows having `is_selected=TRUE` for the same field, which would cause both values to be applied in the fill pass — resulting in the second one silently overwriting the first.

---

### DECISION 9: Chipset Deduplication for `npu_tops`

**Chosen:** Before calling Gemini for `chipset.npu_tops`, check whether another phone with the same chipset_name already has a confirmed enrichment candidate. If yes, copy it.

**Why only npu_tops:** NPU TOPS is a chipset-level spec, not a phone-level spec. A Snapdragon 8 Elite chip has the same NPU TOPS regardless of which phone it's in. Firing a fresh Gemini query for every phone with that chipset wastes ₹2.94 × (number of phones with same chipset).

Confidence is re-adjusted for the current phone's brand/model slugs (source URL relevance may differ). The copy is inserted with `is_selected=True` directly.

**All other chipset fields** (fabrication_node, cpu configuration, etc.) are also shared across phones with the same chipset, but `npu_tops` is the field most likely to be null after normalisation and the one requiring the most enrichment calls. Other chipset fields may be extended in v2.

---

### DECISION 10: Conflict Detection with Type Coercion (C4)

**Chosen:** `_coerce_to_match(run_a_val, enr_val)` applied before equality comparison.

**Why:** JSONB `extracted_value` in `enrichment_field_candidates` is stored as a string even when the value is numeric. Run A's normalised value for `battery_capacity` is Python `int 5000`. The enrichment candidate returns `str "5000"`. Without coercion, `5000 != "5000"` → every enrichment candidate generates a false conflict.

**Coercion rules:**
- `run_a_val` is `bool` → parse `"true"/"1"/"yes"` → True, else False
- `run_a_val` is `int` → `int(float(str(enr_val)))` (handles "5000" and "5000.0")
- `run_a_val` is `float` → `float(str(enr_val))`
- All others → unchanged

Returns `enr_val` unchanged on any conversion error.

---

### DECISION 11: Four-Rule Conflict Auto-Resolution

**Context:** A conflict = both Run A (normalized) and enrichment have a non-null value AND they differ after coercion. Fills (Run A null, enrichment non-null) never generate conflict rows.

**Four rules (applied in order, first match wins):**

1. Enrichment from `oem_official` + confidence >= 0.85 + Run A NOT from `oem_official` → `kept_enrichment`, `resolved_by='auto_source_priority'`
2. Run A from `oem_official` + confidence >= 0.85 + enrichment NOT from `oem_official` → `kept_run_a`, `resolved_by='auto_source_priority'` (C5 fix: OEM raw_ids now correctly identified)
3. |delta| >= 0.20 → keep higher confidence value, `resolved_by='auto_confidence'`
4. All else → `flagged`, `resolved_by=None` (admin must decide)

**Implied Run A confidence:**
- Run A sourced from OEM official (`raw_id in oem_raw_ids`) → 0.90
- Run A sourced from aggregator/unknown scraped → 0.80
- Run A sourced from transcript → 0.75
- No evidence entry → 0.65

**Idempotency (#7 fix):** All conflict payloads are collected FIRST. Then `delete_conflict_log_for_phone(normalized_id)` deletes old rows. Then the new batch is inserted. This prevents partial-failure data loss where old rows were deleted but some new inserts failed.

---

### DECISION 12: Fill Pass Uses ALL Candidates (C7)

**Chosen:** In `build_final_merged_json()`, the fill pass (Run A null → apply enrichment) uses ALL candidates, not just `is_selected=TRUE` candidates. The highest-confidence candidate per field is used.

**Why:** `is_selected` auto-selection may fail for fields where no candidate meets the auto-select threshold (confidence < 0.85, no delta >= 0.20, source is not oem_official). These fields would stay null in the final JSON even though a valid candidate exists. The fill pass is a safety net: if Run A has no value, use the best available candidate regardless of selection status. Only for conflict cases (both non-null and different) does `is_selected` matter — those require deliberate selection by auto-rules or admin.

---


## 6. Core Components

### 6.1 Normalisation Engine

**File:** `app/services/normalizer.py`
**Function:** `run_normalisation(output_id: int)`

Reads `partial_json` from `spec_extraction_output` and produces `normalized_json` in `normalized_spec_json`.

**Step order:**
1. LOOKUP_CACHE guard — raise RuntimeError if cache is empty
2. Fetch `partial_json` from `spec_extraction_output`
3. Deep-copy → working `normalized_json`
4. Discard `RUN_C_CALCULATED_FIELDS` (ppi, sensor_size_decimal)
5. Walk all `SCALAR_FK_MAP` fields → exact/fuzzy/staging resolution
6. Walk all `ARRAY_FK_MAP` fields → element resolution + dedup + alpha sort
7. `_walk_and_strip_units()` — "5000mAh" → 5000, "8GB" → 8, "f/1.8" → 1.8
8. `_walk_and_coerce_booleans()` — "true"/"yes" → True
9. `_validate_ranges()` — out-of-range values nulled + issue logged
10. `_apply_brand_charging_fallback()` — proprietary_charging from brand map
11. Upsert `normalized_spec_json` row
12. Update `normalization_runs` with issues, null count, status

**Issue types logged:** `fuzzy_match (dist N)`, `not_found_sent_to_staging`, `out_of_range`, `run_c_field_discarded`

**Staging flow:** `resolve_lookup_value()` returns `"not_found"` → `insert_lookup_value_staging({extracted_value, target_lookup_table, field_path, source_stage='normalization'})` → field set to null in `normalized_json`.

---

### 6.2 Gap Analysis

**File:** `app/services/gap_analyzer.py`
**Function:** `detect_missing_fields(normalized_id: int)`

Walks `normalized_json` for every null scalar and empty array. Creates `pipeline.missing_fields_log` rows (idempotent: `ON CONFLICT (normalized_id, field_path) DO UPDATE`).

**Field type classification:**
- `field_path` in `JUNCTION_TABLE_FIELDS` → `type_b` (junction table gap, needs array enrichment)
- All else → `type_a` (scalar enrichment)

**Site hint resolution:**
- `FIELD_SITE_HINTS[generic_path]` → static domain hint (e.g. `displays[*].panel_type` → `gsmarena.com`)
- `chipset.npu_tops` → dynamic: resolved from chipset_name keyword (`"snapdragon"` → `qualcomm.com`, `"tensor"` → `store.google.com`)

**Priority values:** `high`, `medium`, `skip`. Fields with `priority='skip'` are never logged (and never enriched).

**Type B gap candidates:** For phones with `url_registry.status == 'stored_mainDB'`, additional `type_b_gap_candidates` rows are created by querying what values already exist in the junction table for this phone. This feeds a verification enrichment step.

---

### 6.3 Enrichment Orchestrator

**File:** `app/services/enrichment_orchestrator.py`
**Function:** `run_enrichment(normalized_id: int, brand: str, model: str)`

Fires one `call_gemini_grounded()` per missing field (capped at 20). Stores candidates in `pipeline.enrichment_field_candidates`.

**Per-field flow:**
1. Check chipset dedup (npu_tops only) — skip API call if copy available
2. Build enrichment prompt via `build_enrichment_prompt()`
3. Insert `enrichment_search_queries` row (log before API call)
4. Call `call_gemini_grounded()` with 3× retry + backoff
5. Extract `value`, `confidence`, `evidence`, `source_url`, `source_domain`
6. Classify `source_tier` via `_determine_source_tier()`
7. Apply URL quality penalty via `adjust_confidence_for_source_url()`
8. Check `_should_auto_select()` (Rules 1–2)
9. If `is_selected=True`: call `deselect_all_candidates_for_field()` first (E1 fix)
10. Insert `enrichment_field_candidates` if value is not null/empty
11. Update `missing_fields_log.enrichment_attempted`
12. Update `enrichment_search_queries` with cost and status

**Run status:** `completed` (all targeted fields resolved), `partially_completed` (some API failures), `failed` (zero fields resolved). Total cost written to `enrichment_runs.total_api_cost_inr`.

---

### 6.4 Conflict Resolution

**File:** `app/services/conflict_resolver.py`
**Function:** `detect_and_resolve_conflicts(normalized_id: int, enrichment_run_id: int)`

Compares each normalized_json field with its selected enrichment candidate. Classifies as fill / concordant / auto-resolved / flagged. Creates `merge_conflict_log` rows for all genuine conflicts.

**Classification logic:**
```
Run A null + enrichment non-null  → FILL (no conflict row, counted only)
Run A null + enrichment null      → skip
enrichment null                   → skip (keep Run A, no conflict)
Run A == enrichment (after coerce) → CONCORDANT (no conflict row)
Run A != enrichment               → GENUINE CONFLICT → four-rule auto-resolution
```

**OEM detection (C5):** `fetch_oem_raw_ids_for_phone()` returns all `raw_id` values from `raw_scraped_data` where `site_name LIKE '%_official'`. Used to classify Run A source tier correctly.

---

### 6.5 Final Merged JSON Builder

**File:** `app/services/conflict_resolver.py`
**Function:** `build_final_merged_json(normalized_id: int, enrichment_run_id: int | None)`

Builds `pipeline.final_merged_json` — the commit-ready artifact.

**Merge precedence:**
1. Start with deep copy of `normalized_json` (Run A base)
2. For each field where Run A is null: apply highest-confidence candidate (ALL candidates, not just selected) — **FILL**
3. For each field where both non-null and different: apply candidate only if `resolution='kept_enrichment'` in `merge_conflict_log`

**Gate conditions written:**
```python
{
    "fields_remaining_null":       int,   # count of None values in final_json
    "has_unresolved_conflicts":    bool,  # any merge_conflict_log rows with resolution='flagged'
    "pending_staging_values":      int,   # count of lookup_value_staging rows with status='pending_review'
    "spec_human_approved":         False, # always False on build; set by admin
    "experience_human_approved":   False, # always False on build; set by admin
    "experience_entries_reviewed": False, # always False on build; set by admin
    "ready_for_commit":            False, # always False on build
}
```

---


## 7. API Surface

All endpoints are on the `/extraction` router and require `_require_admin_auth`.

| Method | Path | Description |
|---|---|---|
| POST | `/extraction/normalise` | Phase 4: normalise a completed Run A output |
| POST | `/extraction/cache/refresh` | Rebuild LOOKUP_CACHE |
| POST | `/extraction/gaps` | Phase 5: gap analysis on normalised output |
| POST | `/extraction/enrich` | Phase 6: enrichment |
| POST | `/extraction/resolve-conflicts` | Phase 7: conflict resolution + final merge |

**Note:** Phases 7.5–11 endpoints (`/extraction/validate-pre-ui`, `/approval/*`, `/approval/commit`) are owned by the HITL & Commit Pipeline router. See the HITL & Commit System Design document.

### HTTP Status Codes

| Code | Meaning |
|---|---|
| 404 | output_id / normalized_id / enrichment_run_id not found |
| 503 | LOOKUP_CACHE empty — call `/extraction/cache/refresh` first |
| 500 | Normalisation, enrichment, or DB error |

## 8. Data Flow Diagram

```
pipeline.spec_extraction_output (partial_json, evidence_json)
        │
        ▼ POST /extraction/normalise
pipeline.normalized_spec_json (normalized_json)
pipeline.lookup_value_staging (unknown FK values)
        │
        ▼ POST /extraction/gaps
pipeline.missing_fields_log (null fields, type_a/type_b, priority, site_hint)
        │
        ▼ POST /extraction/enrich
pipeline.enrichment_runs
pipeline.enrichment_field_candidates (value, confidence, source_tier, is_selected)
        │
        ▼ POST /extraction/resolve-conflicts
pipeline.merge_conflict_log (fill/concordant/auto-resolved/flagged)
pipeline.final_merged_json (final_json, gate conditions initialised to FALSE)
        │
        ▼ ── BOUNDARY ──
        Handed to HITL & Commit Pipeline
        (Phase 7.5 → 8 → 9 → 10 → 11)
```

## 9. Database Tables (This Pipeline)

All tables are in the `pipeline` schema.

| Table | Phase | Purpose |
|---|---|---|
| `pipeline.normalized_spec_json` | 4 | Normalised spec JSON. FK values resolved to PKs. Units stripped. |
| `pipeline.normalization_runs` | 4 | Audit row per normalisation run. `issues_found` JSONB. |
| `pipeline.lookup_value_staging` | 4 | Unknown FK values awaiting human resolution. Resolved by admin in HITL phase. |
| `pipeline.missing_fields_log` | 5 | One row per gap. `missing_type`, `priority`, `preferred_site_hint`. Idempotent upsert. |
| `pipeline.type_b_gap_candidates` | 5 | Existing junction table PKs for phones already in mainDB. |
| `pipeline.enrichment_runs` | 6 | One row per enrichment session. `total_api_cost_inr`. |
| `pipeline.enrichment_search_queries` | 6 | One row per Gemini grounded call. `query_text`, `http_status`, `api_cost_inr`. |
| `pipeline.enrichment_field_candidates` | 6 | One row per extracted enrichment value. `extracted_value`, `confidence`, `is_selected`. |
| `pipeline.merge_conflict_log` | 7 | One row per genuine conflict. `resolution`, `resolved_by`. Deleted and re-inserted on re-run. |
| `pipeline.final_merged_json` | 7 | The commit-ready artifact. `final_json`, gate condition flags (all FALSE until HITL sets them). |

**Note:** Tables for Phases 7.5–11 (`pre_ui_validation_runs`, `admin_review_sessions`, `admin_field_overrides`, `commit_validation_runs`, `db_commit_runs`, `phone_spec_inferences`, `inference_runs`, `mobile_specs.*`) are owned by the HITL & Commit Pipeline. See that document for their schemas.

---

## 10. Error Handling and Failure Modes

### Normalisation Failure

Empty LOOKUP_CACHE → `RuntimeError` immediately (guard). Partial staging failures (DB unavailable for staging insert) are swallowed with a WARNING — staging is best-effort and not required for normalisation completion.

### Enrichment Failure

Per-field `GeminiRateLimitError`/`GeminiTransientError` → already retried 3× inside `call_gemini_grounded()`. After all retries fail: field skipped, `run_status = 'partially_completed'`. If ALL fields fail: `run_status = 'failed'`. Admin can re-trigger enrichment.

### Conflict Detection Failure

Per-field insert failure in the conflict batch is logged and skipped (other fields continue). The `delete_conflict_log_for_phone()` call happens after all payloads are collected, so no data is lost on partial failure.

### `final_merged_json` Write Failure

If `build_final_merged_json()` fails to upsert, the exception propagates to the API layer → HTTP 500. The normalised JSON is safe (already committed). Re-trigger `/resolve-conflicts`.

---

## 11. Constraints and Operational Notes

### LOOKUP_CACHE Must Be Rebuilt After New Lookup Values

When an admin resolves a staging entry by inserting a new lookup row, the in-memory LOOKUP_CACHE is not automatically updated. Call `POST /extraction/cache/refresh` before running normalisation for the next phone.

### Enrichment Cost Cap

With `_MAX_ENRICHMENT_FIELDS_PER_RUN = 20` and `_GROUNDED_QUERY_COST_INR = ₹2.94`, maximum enrichment cost per phone is ₹58.80.

### Single-Worker Deployment

Inherited from extraction pipeline. `uvicorn --workers 1` required.

### `phone_experiences` Are Stage 2 Aggregated Outputs

`phone_experiences` rows consumed by this pipeline (for confidence checks) are Stage 2 aggregated outputs. The `is_superseded` flag is managed by the Extraction Pipeline (Run B). The `is_suppressed` and `is_verified` flags are managed by the HITL Pipeline. This pipeline reads `phone_experiences` but never writes to it.
