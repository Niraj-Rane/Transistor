# TechAdvisor — HITL, Commit & Inference Pipeline
## System Design Document
**Version:** 1.0
**Status:** Implementation Complete — Production Ready (Pre-Launch)
**Module:** Admin Backend — Phases 7.5–11
**Audience:** Human engineers + AI coding agents continuing development
**Depends on:** Enrichment & Normalisation Pipeline (produces `final_merged_json`)
**Last updated:** May 2026

---

## Table of Contents

1. [Purpose and Scope](#1-purpose-and-scope)
2. [Where This Pipeline Sits](#2-where-this-pipeline-sits)
3. [Architecture Overview](#3-architecture-overview)
4. [The Five-Condition Commit Gate](#4-the-five-condition-commit-gate)
5. [Phase 7.5 — Pre-UI Validation (Layer 1)](#5-phase-75--pre-ui-validation-layer-1)
6. [Phase 8 — Admin HITL Gate (Jarvis)](#6-phase-8--admin-hitl-gate-jarvis)
7. [Phase 9 — Pre-Commit Validation (Layer 3)](#7-phase-9--pre-commit-validation-layer-3)
8. [Phase 10 — DB Commit Orchestrator](#8-phase-10--db-commit-orchestrator)
9. [Phase 11 — Run C: Inference Engine](#9-phase-11--run-c-inference-engine)
10. [Key Architectural Decisions](#10-key-architectural-decisions)
11. [API Surface](#11-api-surface)
12. [Data Flow Diagram](#12-data-flow-diagram)
13. [Error Handling and Failure Modes](#13-error-handling-and-failure-modes)
14. [Constraints and Operational Notes](#14-constraints-and-operational-notes)

---

## 1. Purpose and Scope

This pipeline is the final stage of the TechAdvisor admin backend. It takes the `final_merged_json` artifact produced by the Enrichment & Normalisation Pipeline and carries it through human review, a multi-layer validation gate, an atomic database commit, and post-commit deterministic inference.

**This document covers:**

- **Phase 7.5:** Pre-UI System Validation — automated structural gate before the admin sees the record
- **Phase 8:** Admin HITL Gate ("Jarvis") — the complete human review interface: spec edits, staging queue resolution, conflict resolution, experience review, and approval
- **Phase 9:** Pre-Commit Validation (Layer 3) — final automated re-validation immediately before the DB transaction
- **Phase 10:** DB Commit Orchestrator — 22-step ordered write to 30+ tables in `mobile_specs`
- **Phase 11:** Run C Inference Engine — post-commit, async, zero-cost deterministic rule evaluation

**Upstream dependency:** The `final_merged_json` table, populated by `build_final_merged_json()` in the Enrichment & Normalisation Pipeline. Everything in this document reads from or patches that artifact.

**Downstream output:** Committed rows in `mobile_specs.*`, `is_verified=TRUE` on `pipeline.phone_experiences`, and `pipeline.phone_spec_inferences` rows from Run C.

**Note on `phone_experiences`:** Rows consumed and approved in this pipeline are Stage 2 aggregated outputs derived from persistent `phone_experience_candidates` (Stage 1). They carry `is_superseded` state from incremental Run B re-runs (managed by the Extraction Pipeline). This pipeline adds two new state transitions: `is_suppressed=TRUE` (admin suppresses an entry) and `is_verified=TRUE` (set at commit time). Downstream consumers must filter `is_superseded=FALSE AND is_suppressed=FALSE AND is_verified=TRUE`.

**Note on global pipeline tracking:** `pipeline.pipeline_runs` and `pipeline_run_repository.py` are cross-cutting infrastructure defined in the Extraction Pipeline but consumed here. The `commit` run type creates its own `pipeline_runs` row. See Extraction Pipeline System Design Section 6.8.

---

## 2. Where This Pipeline Sits

```
FROM ENRICHMENT PIPELINE (upstream)

  pipeline.final_merged_json
    ├── final_json               (JSONB — the merged spec data)
    ├── fields_remaining_null    (count of None values)
    ├── has_unresolved_conflicts (bool)
    ├── pending_staging_values   (count)
    ├── spec_human_approved      (FALSE — set by admin in this pipeline)
    ├── experience_human_approved (FALSE — set by admin in this pipeline)
    └── experience_entries_reviewed (FALSE — set by admin in this pipeline)

  pipeline.phone_experiences (is_superseded=FALSE, is_suppressed=FALSE)

THIS PIPELINE

  Phase 7.5 → pipeline.pre_ui_validation_runs
  Phase 8   → pipeline.admin_review_sessions
              pipeline.admin_field_overrides
              pipeline.admin_experience_overrides
              pipeline.final_merged_json (patched in-place)
              pipeline.lookup_value_staging (status updates)
              pipeline.merge_conflict_log (resolution updates)
              pipeline.phone_experiences (edit/suppress)
  Phase 9   → pipeline.commit_validation_runs
  Phase 10  → mobile_specs.* (30+ tables)
              pipeline.url_registry (status='stored_mainDB')
              pipeline.phone_experiences (is_verified=TRUE)
              pipeline.db_commit_runs (audit)
  Phase 11  → pipeline.phone_spec_inferences
              pipeline.inference_runs (audit)

DOWNSTREAM

  Embedding Pipeline reads:
    mobile_specs.*, pipeline.phone_spec_inferences,
    pipeline.phone_experiences (is_verified=TRUE)
```

---

## 3. Architecture Overview

This pipeline is the only human-gated stage in the entire ETL system. Everything from extraction through conflict resolution is fully automated. This pipeline requires a human to review, decide, and approve before the commit proceeds.

**Human-gated vs automated breakdown:**

| Phase | Owner | Blocks on |
|---|---|---|
| 7.5 Pre-UI Validation | Automated | Structural errors in final_json |
| 8 Admin Review | Human | Admin must resolve staging, conflicts, approve |
| 9 Pre-Commit Validation | Automated | Five-condition gate + FK re-check |
| 10 DB Commit | Automated (triggered by admin) | Layer 3 passing |
| 11 Run C | Automated (post-commit async) | Nothing — fire-and-forget |

**Idempotency guarantee:** Every write in this pipeline is safe to retry. `admin_field_overrides` is append-only (each edit adds a row — no updates). `final_json` is fully replaced on each patch (whole-blob replace). The commit uses upsert semantics throughout. Run C uses `ON CONFLICT (model_id, rule_id) DO UPDATE`.

**Audit trail guarantee:** Every admin action leaves a permanent, append-only record. The audit trail can reconstruct the full review session from `admin_review_sessions`, `admin_field_overrides`, and `admin_experience_overrides`. These rows are never deleted or modified.

---

## 4. The Five-Condition Commit Gate

This is the central control mechanism for the human review phase. All five conditions must be `TRUE` before `run_pre_commit_validation()` passes and `run_db_commit()` is allowed to proceed.

```
┌─────────────────────────────────────────────────────────────────┐
│                    FIVE-CONDITION COMMIT GATE                    │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  1. has_unresolved_conflicts = FALSE                             │
│     ↳ Set by: POST /approval/resolve-conflict (last flagged one) │
│     ↳ Auto-updated when admin resolves each conflict             │
│                                                                  │
│  2. pending_staging_values = 0                                   │
│     ↳ Set by: POST /approval/staging/resolve (each entry)        │
│     ↳ Count decremented on each resolution                       │
│                                                                  │
│  3. spec_human_approved = TRUE                                   │
│     ↳ Set by: POST /approval/spec/approve                        │
│     ↳ Admin's explicit sign-off on the spec data                 │
│                                                                  │
│  4. experience_human_approved = TRUE                             │
│     ↳ Set by: POST /approval/experiences/approve                 │
│     ↳ Admin's sign-off on the experience entries                 │
│                                                                  │
│  5. experience_entries_reviewed = TRUE                           │
│     ↳ Set by: POST /approval/experiences/approve (same call)     │
│     ↳ Confirms admin has reviewed individual entries             │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

**Gate re-read rule:** The gate conditions are re-read from the live DB at Layer 3 validation time (Phase 9), not from any cached state. This prevents race conditions where the admin approves, then someone else resolves a conflict that re-opens the gate.

**Permissive approve design:** `POST /approval/spec/approve` sets `spec_human_approved=TRUE` unconditionally, even if other gate conditions are open. This allows the admin to approve in any order they choose. The Layer 3 gate re-verifies all five before allowing commit. Setting the flag with open conditions generates a WARNING log entry.

**Ready for commit flag:** `ready_for_commit` in `final_merged_json` is NOT set by any of the five condition setters — it is only set by the pre-commit validation if all five pass. The admin UI should check `ready_for_commit` for the "commit" button enabled state, not individual flags.

---

## 5. Phase 7.5 — Pre-UI Validation (Layer 1)

**File:** `app/services/validation_service.py`
**Function:** `run_pre_ui_validation(final_id, url_registry_id, normalized_id)`
**Triggered by:** `POST /extraction/validate-pre-ui`
**Purpose:** Block the admin gate if `final_json` has structural errors the admin cannot resolve through the UI. Hard errors must be fixed by re-running upstream phases.

### What Layer 1 Checks

**Hard blocks (errors — prevent admin access):**

| Check | Field/Rule | Why it blocks |
|---|---|---|
| Unknown top-level key | Any key not in `KNOWN_SPEC_TOP_LEVEL_KEYS` | Unknown keys cannot be committed and cannot be patched via the admin UI |
| Required field null | `phone_identity.model_name`, `variants[0].ram_capacity`, `displays[0].panel_type` | Commit would fail or produce an unusable record |
| Arrays below minimum length | `variants < 1`, `displays < 1`, `camera_lenses < 1` | Commit depends on at least one row per array |
| Numeric field wrong type | Fields in `NUMERIC_FIELD_PATTERNS` must be int or float | Commit would insert wrong types into SMALLINT/NUMERIC columns |
| Boolean field wrong type | Fields in `BOOLEAN_FIELD_PATTERNS` must be bool | Commit would insert wrong types into BOOLEAN columns |

**Secondary index demotion (C8 fix):** Type errors on array indices ≥ 1 (e.g. `displays[1].refresh_rate`, `camera_lenses[2].aperture`) are demoted to warnings. Foldable phones often have incomplete data for secondary/tertiary displays; blocking the admin gate on these is disproportionate.

**Advisory warnings (do not block):**
- > 20% of non-null scalar fields lack an evidence_json entry and are not from enrichment
- Zero `phone_experiences` rows with `confidence >= 0.50`
- Enrichment candidates with `confidence < 0.30`

**Result storage:** Persisted to `pipeline.pre_ui_validation_runs`. The admin queue (`GET /approval/phones`) should surface the Layer 1 status so the admin knows before opening a record whether it needs upstream re-processing.

---

## 6. Phase 8 — Admin HITL Gate (Jarvis)

**File:** `app/api/approval.py`
**Prefix:** `/approval`
**Auth:** `X-API-Key` header matching `ADMIN_API_KEY` from `.env`

### 6.1 Admin UI Design (Jarvis Gate)

The admin review interface is a split-panel layout:

**Left panel — structured field list:**
- Fields grouped by section (chipset, displays, camera, etc.)
- Each field shows current value + origin colour-code:
  - **Green:** Run A extracted, evidence available
  - **Blue:** Filled by enrichment (Run A was null)
  - **Amber:** Admin-edited (override applied)
  - **Red/flagged:** Conflict awaiting resolution
  - **Grey:** Null (no value from any source)
- Hover on any field → tooltip shows `evidence_text` + source label (scraped/transcript/grounded)
- Click on any field with `char_start != null` → right panel scrolls to and highlights the evidence span

**Right panel — source document viewer:**
- Displays the assembled source string for the phone
- Character-range highlight on field click (using `char_start`/`char_end` from `evidence_json`)
- Degrades gracefully if `char_start` is null — tooltip still works, highlight disabled

**Two view modes:**
- **UI view:** structured field-by-field review (default, `initial_view='ui_view'`)
- **JSON view:** raw `final_json` blob for advanced inspection

**Tabs / panels:**
- Spec review (field-by-field)
- Experience review (list of 15–25 experiences by category)
- Staging queue (unknown FK values needing resolution)
- Conflicts (flagged conflicts needing admin decision)
- Evidence table (all evidence entries, grounded/ungrounded counts)

### 6.2 Review Session Model

Every admin review window is tracked as a session:

```python
POST /approval/session/start → session_id (int)
  # All subsequent actions tag session_id for audit

POST /approval/session/close → outcome
  # outcome: 'approved' | 'rejected' | 'deferred' | 'partial_edit'
```

All `admin_field_overrides` and `admin_experience_overrides` rows are tagged with `session_id`. This enables post-hoc reconstruction of every decision made during a review session.

### 6.3 Spec Field Override Workflow

`POST /approval/spec/override` handles any inline edit to `final_json`:

**Steps internally:**
1. Fetch current `final_json` from `final_merged_json`
2. Read `previous_value` at `field_path` using `_get_at_path()`
3. Validate parent container exists (reachability check — P8-6)
4. Coerce `new_value` to match `previous_value`'s Python type (P8-7 — prevents re-introducing string/numeric mismatches)
5. Insert `admin_field_overrides` row (append-only audit)
6. Deep-copy `final_json`, apply `_set_at_path(updated_json, field_path, coerced_value)`
7. Recount nulls via `_count_nulls(updated_json)`
8. `update_final_json_direct(final_id, updated_json)` — full blob replace
9. `update_gate_conditions(final_id, {fields_remaining_null: new_count})`

**Value coercion contract:**
```python
_coerce_to_match(previous_value, new_value)
# bool field: "true"/"yes" → True, else False
# int field:  int(float(str(new_value)))  handles "5000" and "5000.0"
# float field: float(str(new_value))
# str field:  new_value unchanged
```

**Evidence tooltip for admin-edited fields:** After an override, `GET /approval/evidence/{final_id}/{field_path}` returns `source_type='admin_override'` with the admin's override reason as `evidence_text`. The UI renders this with an amber "admin-edited" indicator instead of the original source attribution.

### 6.4 Staging Queue Workflow

When normalisation cannot resolve a value (e.g. "Super AMOLED+" not in `lookup_panel_types`), the value goes to `pipeline.lookup_value_staging`. The admin must resolve every staging entry before the commit gate unlocks.

**Three resolution options:**

| Resolution | When to use | What happens |
|---|---|---|
| `inserted_new` | The value is valid and should be permanently added to the lookup table | `lookup_value_staging.resolved_lookup_id = new_pk`, `status = 'resolved'` |
| `mapped_to_existing` | The value is a variant of an existing lookup entry | `lookup_value_staging.resolved_lookup_id = existing_pk`, `status = 'resolved'` |
| `commit_as_null` | The value is invalid, stale, or irrelevant — commit this field as NULL | `status = 'committed_as_null'` |

**Back-propagation (Fix 7 — critical):**

For `inserted_new` and `mapped_to_existing`, the resolved FK must be written back into `final_json` immediately. Otherwise the field remains a raw string at commit time and the pre-commit FK check blocks the commit.

Implementation order is critical:
1. Fetch pending staging entries (to get `field_path`)
2. Find entry with matching `staging_id` in the pending list → capture `field_path`
3. Call `resolve_staging_entry()` → row status changes (row disappears from pending)
4. Fetch `final_json` from `final_merged_json`
5. `_set_at_path(final_json, field_path, resolved_lookup_id)`
6. `update_final_json_direct(final_id, updated_json)`
7. Recount pending staging entries → update `pending_staging_values`

Step 2 must happen BEFORE step 3. After `resolve_staging_entry()`, `fetch_pending_staging_entries()` no longer returns that row.

**`POST /extraction/cache/refresh` after `inserted_new`:** When the admin inserts a new lookup row, the LOOKUP_CACHE does not automatically update. Call `/extraction/cache/refresh` after inserting new lookup rows so subsequent phones benefit from the new value without going to staging.

### 6.5 Conflict Resolution Workflow

Flagged conflicts (where neither Run A nor enrichment could be auto-resolved) appear in the conflicts panel.

**Three admin choices:**

| Resolution | Meaning | What happens |
|---|---|---|
| `kept_run_a` | Trust Run A's extracted value | No `final_json` patch (Run A value already there) |
| `kept_enrichment` | Trust enrichment's value | Patch `final_json` with enrichment value at `field_path` |
| `human_override` | Neither is right; admin sets a custom value | Patch `final_json` with `resolved_value` at `field_path` |

**Internal implementation (`POST /approval/resolve-conflict`):**
1. Fetch package ONCE (single DB read — reused for both the path check and the patch)
2. If `resolution != 'kept_run_a'`: validate field path is reachable in `final_json`
3. Write `update_conflict_resolution(conflict_id, resolution, resolved_value, admin)`
4. If `resolution != 'kept_run_a'`: coerce + patch `final_json` + log `admin_field_overrides`
5. Re-count remaining flagged conflicts via `fetch_flagged_conflicts_for_phone()`
6. `update_gate_conditions(final_id, {has_unresolved_conflicts: still_has_conflicts})`

When `still_has_conflicts = False`, condition 1 of the commit gate unlocks.

### 6.6 Experience Review Workflow

Experiences are listed grouped by `category_id`. Each entry shows:
- `experience_text` (the canonical neutral third-person statement)
- `sentiment` (Positive/Negative/Neutral/Mixed)
- `evidence_quote` (verbatim quote from transcript — immutable, for context)
- Origin indicator: `admin_edited=TRUE` → amber, `is_suppressed=TRUE` → grey

**Permitted admin actions:**
- Edit `experience_text` or `sentiment` via `POST /approval/experience/edit`
- Suppress/restore via `POST /approval/experience/suppress` and `/restore`

**`evidence_quote` is immutable.** `POST /approval/experience/edit` returns HTTP 400 if `field='evidence_quote'`. It is a permanent audit artifact — the verbatim source text that Stage 2 selected as evidence. It cannot be changed.

**Sentiment normalisation (P9-3):** The `/experience/edit` endpoint normalises sentiment case-insensitively: `"positive"`, `"POSITIVE"`, `"Positive"` all produce `"Positive"`. Invalid values return HTTP 422.

**Approval:** `POST /approval/experiences/approve` sets BOTH `experience_human_approved=TRUE` AND `experience_entries_reviewed=TRUE` in a single call. These two conditions always move together — the admin cannot approve experiences without being considered to have reviewed entries.

### 6.7 Evidence System

**Evidence tooltip** (`GET /approval/evidence/{final_id}/{field_path}`):

Three possible response shapes:

1. **Run A evidence:** `{source_type: 'scraped'|'transcript', evidence_text: '...', source_label: 'Scraped source (raw_id=15)'}`
2. **Admin override evidence:** `{source_type: 'admin_override', evidence_text: override_reason, source_label: 'Admin override'}`
3. **No evidence:** `{evidence_text: null, source_label: 'No source recorded', confidence: null}` — UI renders grey indicator, never 404

**Evidence table** (`GET /approval/evidence-table/{final_id}`): Returns ALL evidence entries as a structured list with `field_path`, `evidence_text`, `char_start`, `char_end`, `raw_id`/`raw_transcript_id`, and `grounded` flag. Used by the admin UI to build the click-to-highlight index for the source document viewer.

### 6.8 ECD Management Endpoints

**`POST /approval/admin/ecd/refresh`:** Invalidates the in-process ECD string cache and rebuilds from YAML config files. Use after editing `spec_template.yaml` or `ecd_disambiguation.yaml`. Does NOT require a server restart. Returns estimated token count.

**`GET /approval/admin/ecd/preview`:** Returns the full current ECD as plain text for a standard phone. Use to verify what the model receives as its system prompt before triggering extraction.

---

## 7. Phase 9 — Pre-Commit Validation (Layer 3)

**File:** `app/services/validation_service.py`
**Function:** `run_pre_commit_validation(final_id, url_registry_id)`
**Called by:** `run_db_commit()` (automatic) and `POST /approval/validate-pre-commit` (manual)

Layer 3 is the final automated gate. It runs on the post-admin-edit state of `final_json` and re-reads all gate conditions from the live DB. Passing Layer 3 is the only path to `run_db_commit()`.

### Checks (in order)

**Check 1 — Structural re-validation:**
Same rules as Layer 1 (Phase 7.5), applied to the current `final_json` (which may have changed due to admin edits). Catches any structural issues introduced by overrides.

**Check 2 — FK pre-resolution:**
Every field in `SCALAR_FK_MAP` that is present in `final_json` must be either:
- `null` (the field has no value — acceptable)
- `int` (already resolved to a PK — required)

Any remaining `str` value means the admin resolved a staging entry but the back-propagation to `final_json` failed. This generates an `fk_not_resolved` hard error:
```json
{"type": "fk_not_resolved", "field_path": "displays[0].panel_type",
 "value": "LTPO AMOLED", "message": "String value must be resolved to int PK before commit"}
```

**Check 3 — Five-condition gate (live DB read):**
Reads `has_unresolved_conflicts`, `pending_staging_values`, `spec_human_approved`, `experience_human_approved`, `experience_entries_reviewed` directly from `final_merged_json` in the DB. All five must pass. Returns specific error for each failing condition.

**Check 4 — Run B final check:**
All non-superseded, non-suppressed `phone_experiences` rows must have:
- `experience_text` is not null and not empty
- `confidence >= 0.50`

**Check 5 — Structural consistency (warnings only):**
- Phone brand suggests foldable but only one display in `final_json`
- Phone brand suggests standard form factor but two displays in `final_json`

**Result:** `{passed: bool, errors: list[dict], warnings: list[dict], commit_val_id: int}`. Persisted to `pipeline.commit_validation_runs`. If `passed=False`, `run_db_commit()` raises `ValueError` immediately — no DB rows are created, nothing is written.

---

## 8. Phase 10 — DB Commit Orchestrator

**File:** `app/services/commit_orchestrator.py`
**Function:** `run_db_commit(final_id, session_id)`

### 8.1 Transaction Model

Supabase-py does not expose a native async `BEGIN`/`COMMIT` API. The commit uses the **idempotent saga pattern**:

- Every write is an `upsert` with `ON CONFLICT DO UPDATE` semantics
- A partial failure can be safely retried from the beginning — already-committed tables are updated (not duplicated)
- The commit marker (`url_registry.status = 'stored_mainDB'`) is always the LAST write, so a partially-failed commit can be detected by checking the marker

**Idempotency is guaranteed by the unique constraints in `mobile_specs`:**
- `phones`: UNIQUE on `(brand_id, model_name)`
- `phone_displays`: UNIQUE on `(model_id, display_type, display_position)`
- `variant`: UNIQUE on `(model_id, ram_capacity, storage_capacity)`

### 8.2 FK Resolution at Commit Time

`_resolve_fk(value, table_path)` handles three cases:
- `value is int` → already resolved by normaliser, pass through unchanged
- `value is str` → resolve via `LOOKUP_CACHE[table_path][clean_for_lookup(value)]`
- `value is None` → write NULL

If a string value is not found in LOOKUP_CACHE, it is written as NULL and the field path is added to `unresolved_fields`. The commit continues — one unresolvable FK does not block the entire commit. `unresolved_fields` is returned in the commit response and stored in `db_commit_runs.unresolved_fields`.

`_resolve_array_fk(values, table_path)` resolves a list of values, returning `(resolved_ids, unresolved_values)`. Unresolved values are added to `unresolved_fields` with a path like `connectivity.wifi_technologies.Wi-Fi 7`.

### 8.3 The 22-Step Write Sequence

The order is strictly enforced — children depend on parents. Never reorder.

```
Pre-flight:
  Step 0:  Fetch final_merged_json package
           Strip video_capabilities (no mobile_specs table in v1)
  Step 1:  run_pre_commit_validation → raise ValueError if failed (no DB writes)
  Step 2:  insert_commit_run → commit_run_id (audit row, status='running')

Core writes (dependency order):
  Step 3:  fetch_brand_id(brand_name) → brand_id  [public.brands must be pre-seeded]
  Step 4:  upsert_chipset → chipset_id
  Step 5:  upsert_phone(brand_id, model_name, chipset_id) → model_id  ← ALL later writes use model_id
  Step 6:  upsert_variant[] × N  (per variant in final_json.variants)
  Step 7:  upsert_display[] + insert_display_feature[][] × N
  Step 8:  upsert_body_features
  Step 9:  upsert_charging_specs + insert_charger_technology[]
  Step 10: upsert_audio + insert_audio_codec[]
  Step 11: upsert_sensors + insert_phone_sensor[]
  Step 12: upsert_connectivity + insert_wifi_technology[] + insert_location_service[] + insert_usb_feature[]
  Step 13: upsert_network + insert_network_band[] (bands_4g + bands_5g merged) + insert_cellular_feature[]
  Step 14: upsert_camera_overview
  Step 15: upsert_camera_lens[] + insert_lens_stabilization[] + insert_camera_feature[]
  Step 16: upsert_os_and_security + insert_biometric[] + insert_unlock_method[] + insert_security_feature[]
  Step 17: upsert_certifications + insert_ip_rating[] + insert_video_certification[] + insert_audio_certification[]
  Step 18: upsert_ai_capabilities + insert_ai_feature[]
  Step 19: insert_extra_feature[]
  Step 20: insert_box_content[]

Commit markers:
  Step 21: mark_experiences_committed → phone_experiences.is_verified=TRUE (non-suppressed, non-superseded)
  Step 22: mark_url_registry_stored → url_registry.status='stored_mainDB'  ← LAST WRITE

Audit + post-commit:
  Step 23: update_commit_run(status='completed', model_id, tables_written, rows_inserted)
  Step 24: asyncio.create_task(_run_inference_safely())  ← Run C, non-blocking
```

### 8.4 `_copy_if_present()` — Intentional Null-Skip

```python
def _copy_if_present(src: dict, dst: dict, field_map: dict[str, str]) -> None:
    for src_key, dst_key in field_map.items():
        val = src.get(src_key)
        if val is not None:      # ← None values are NEVER copied
            dst[dst_key] = val
```

**Why this is intentional (N2 policy):** If `src[key]` is None, the destination row in `mobile_specs` already contains whatever the previous commit set. A re-commit must not clear a previously-committed non-null value by accident. If an admin explicitly wants to null out a field, they must issue a direct SQL update — there is no UI path in v1.

**Consequence:** If the admin nulls a field via `spec/override` and then commits, that field is NOT cleared in `mobile_specs` — it retains the previous value. This is the correct v1 behaviour. It prevents accidental data loss at the cost of requiring a SQL workaround to explicitly clear committed fields.

### 8.5 Display Position Semantic Mapping

Display position at commit time is derived from `display_type`, not from array index:

```python
_DISPLAY_TYPE_TO_POSITION = {
    "main":  "Primary",
    "inner": "Primary",   # foldable inner screen → Primary
    "cover": "Secondary", # foldable cover screen → Secondary
}
```

**Why not array index:** Foldable phones sometimes have the cover display described first in spec sheets, placing it at `displays[0]` in `final_json`. Using `idx == 0 → Primary` would commit the cover screen as Primary — wrong. The display_type semantic mapping is always correct regardless of array order.

Fallback: if `display_type` is missing or unrecognised, defaults to `"Primary"`. This is safe for standard phones (one display, always Primary).

### 8.6 Band Deduplication at Commit

`phone_network_bands` receives bands from both `network.bands_5g` and `network.bands_4g`. These are merged into a single list before FK resolution:

```python
all_bands = list(network.get("bands_5g", []) or []) + list(network.get("bands_4g", []) or [])
```

Duplicates are eliminated using a `seen_band_ids` set. Only the first occurrence of each `band_id` is inserted. This handles cases where the same band appears in both lists.

### 8.7 `video_capabilities` Deferral

```python
_vc = final_json.pop("video_capabilities", None)
if _vc:
    logger.info("video_capabilities stripped — no mobile_specs table in v1")
```

`video_capabilities` is extracted by the ECD, stored in `partial_json` → `normalized_json` → `final_json`, and passes all validation layers. At commit time it is silently stripped because no `mobile_specs.video_capabilities` table exists in v1.

**To integrate in v2:** Add `mobile_specs.video_capabilities` table, add normaliser paths, add a commit step (Step 20.5 between extra_features and phone_experiences), add admin UI column mapping. Then remove the `pop()`.

### 8.8 Run C Launch (Fire-and-Forget)

```python
async def _run_inference_safely(model_id, url_registry_id, commit_run_id):
    try:
        from app.services.inference_engine import run_inference_engine
        await run_inference_engine(model_id=model_id, url_registry_id=url_registry_id)
    except Exception as exc:
        logger.error("Run C FAILED model_id=%d: %s", model_id, exc, exc_info=True)

asyncio.create_task(_run_inference_safely())
```

Run C is wrapped in `_run_inference_safely()` and spawned as a non-awaited background task. Any exception inside Run C is logged at ERROR level but never propagates to the commit response. The commit response is returned to the admin immediately after Step 23.

---

## 9. Phase 11 — Run C: Inference Engine

**File:** `app/services/inference_engine.py`
**Function:** `run_inference_engine(model_id, url_registry_id, triggered_by='post_commit')`

Zero LLM calls. Zero API cost. Pure Python. Reads from `mobile_specs.*`, writes to `pipeline.phone_spec_inferences`.

### 9.1 Architecture

**DB-driven rule definitions:** Rules are stored in `pipeline.lookup_inference_rules`. Each rule row contains:
- `rule_name` — matches a Python handler function name
- `thresholds` (JSONB) — tunable parameters (e.g. `{"mah_excellent": 5000}`)
- `positive_template`, `neutral_template`, `negative_template` — `str.format()` templates
- `sentiment_positive/neutral/negative` — sentiment strings for each outcome
- `confidence_score` — assigned to all inferences from this rule
- `is_active` — false skips the rule without deleting it

**Python handler registry:** `_RULE_HANDLERS: dict[str, async_callable]`. Maps `rule_name → handler function`. Unknown rule names are skipped (WARNING logged once per run — N1).

**Handler contract:** A handler receives `(rule: dict, model_id: int, url_registry_id: int)` and returns either:
- `dict` with keys `inference_text`, `sentiment`, `input_field_snapshot` — the result payload
- `None` — if required data is missing (e.g. no battery data for `battery_endurance_tier`)

The orchestrator stamps common envelope fields (url_registry_id, model_id, rule_id, category_id, confidence, is_suppressed, generated_at) onto the returned dict before upsert.

**Per-rule timeout (N4):** `asyncio.timeout(30s)` wraps each handler call (Python 3.11+). A hung DB query triggers `TimeoutError` → logged at ERROR, counted in `errors`, run continues with next rule. On Python < 3.11, the guard is silently skipped (graceful degradation).

**Upsert semantics:** `pipeline.phone_spec_inferences` has `UNIQUE (model_id, rule_id)`. A re-commit or admin-triggered Run C re-run updates existing rows, never creates duplicates.

### 9.2 Inverse Metric Rules — Critical Reading

Several Run C rules evaluate metrics where a lower number is better. These are called **inverse metrics**. Using the wrong aggregation function produces the wrong result.

| Metric | Direction | Correct aggregation | Wrong aggregation |
|---|---|---|---|
| Aperture (f-number) | Lower = better (wider = more light) | `MIN(aperture)` | `MAX(aperture)` would pick the worst lens |
| SAR head/body | Lower W/kg = less radiation = safer | `MIN(sar)` | `MAX(sar)` would pick the most dangerous |
| Fabrication node | Lower nm = more efficient | `MIN(node_nm)` | `MAX(node_nm)` would pick the least efficient |
| Battery capacity | Higher mAh = more endurance | `MAX(battery_capacity)` | Not inverse — normal metric |
| PWM frequency | Higher Hz = less flicker = easier on eyes | `MAX(pwm_hz)` | Not inverse — normal metric |

These are documented in the `inference_engine.py` module docstring and must be respected in every new handler.

### 9.3 Current Rule Handlers

#### `jio_5g_compatibility`
Counts how many of Jio India's 4 5G bands (n28, n78, n5, n8) the phone supports.

Band names are normalised to lowercase with whitespace and hyphens stripped before matching (`"N 28"` → `"n28"`). This ensures `"N28"`, `"n-28"`, `"N 28"` all match correctly.

Sentiment tiers (configurable via `thresholds`):
- `band_count >= bands_excellent (4)` → Positive
- `band_count >= bands_partial (2)` → Neutral
- `band_count < bands_partial` → Negative

Returns `input_field_snapshot: {found_bands, missing_bands, band_count}` for auditability.

#### `airtel_5g_compatibility`
Counts Airtel India 5G bands (n8, n78). Same band-normalisation logic.

Tiers: both bands → Positive; one → Neutral; none → Negative.

#### `battery_endurance_tier`
Evaluates battery endurance from two signals: battery capacity and primary display refresh rate.

**Base tier:** Set by `battery_capacity` against thresholds (`mah_excellent: 5000`, `mah_good: 4500`).

**Refresh rate downgrade:** If primary display `refresh_rate >= hi_refresh_hz (90)` AND the panel is NOT adaptive, downgrade base tier by one level. Rationale: a high static refresh rate continuously drains the battery — a 90Hz always-on display draws significantly more power than 60Hz.

**LTPO exemption (N2 fix):** Adaptive/LTPO displays spend most time at ≤1Hz, so the high-refresh penalty does not apply. Check: query `phone_display_features` for `'ltpo'` or `'adaptive'` in feature_name for the primary display. If found, `is_adaptive=True` → skip the downgrade.

**Column name (C3 fix):** The column is `refresh_rate` in `mobile_specs.phone_displays`, not `refresh_rate_max_hz`.

#### `charger_in_box_value`
Evaluates charger inclusion and speed.

- `charger_in_box = FALSE` → Negative (regardless of wattage)
- `charging_power >= watt_premium (65W)` → Positive (fast charger included)
- `charger_in_box = TRUE, power < 65W` → Neutral

**Column name (C2 fix):** The column is `charging_power` in `mobile_specs.charging_specs`, not `max_charging_speed_watt`.

#### `hybrid_sim_limitation`
Flags hybrid SIM trays where the second SIM slot shares space with the microSD slot.

Queries `network.sim_config_id` → joins to `lookup_sim_configurations.configuration_name`. If `"hybrid"` is in the configuration name → Negative.

**Column name (M1 fix):** The FK column is `sim_config_id` in `mobile_specs.network`, not `sim_configuration_id`.

#### `multimedia_quality`
Evaluates speaker configuration from `audio.speaker_count`.

- `speaker_count >= speakers_stereo (2)` → Positive
- `speaker_count == 1` → Neutral
- `speaker_count == 0` or null → Negative

Returns `input_field_snapshot: {speaker_count, speaker_positions}`.

#### `aperture_low_light`
**INVERSE METRIC — ALWAYS USE MIN.**

Evaluates low-light photography capability from the best camera aperture value (widest = lowest f-number).

- `best_aperture = MIN(all apertures)` — mandatory. Never MAX.
- `best_aperture <= aperture_excellent (1.8)` → Positive
- `best_aperture <= aperture_good (2.2)` → Neutral
- `best_aperture > aperture_good` → Negative
- `best_aperture < aperture_min_sane (0.8)` → **SKIP** (N5 sanity guard — f/0.8 is physically impossible, indicates corrupted extraction data)

`input_field_snapshot` includes a `note` field: `"MIN aperture used — lower f-number = wider = more light (inverse metric)"` to make this explicit for future engineers.

### 9.4 Adding New Inference Rules

To add a new inference rule, two steps are required:

**Step 1 — DB row:**
```sql
INSERT INTO pipeline.lookup_inference_rules
    (rule_name, category_id, description, thresholds,
     positive_template, neutral_template, negative_template,
     confidence_score, is_active)
VALUES (
    'my_new_rule',          -- must match handler key in _RULE_HANDLERS
    <category_id>,
    'Description of what this rule evaluates',
    '{"threshold_a": 100, "threshold_b": 50}'::jsonb,
    'Positive outcome: {value} meets threshold.',
    'Neutral outcome: {value} is marginal.',
    'Negative outcome: {value} is below threshold.',
    0.90,
    TRUE
);
```

**Step 2 — Python handler:**
```python
async def _rule_my_new_rule(
    rule: dict,
    model_id: int,
    url_registry_id: int,
) -> dict | None:
    thresholds = rule.get("thresholds") or {}
    threshold_a = float(thresholds.get("threshold_a", 100))

    # Query mobile_specs for the relevant data
    client = _get_ms_client()
    res = await asyncio.to_thread(lambda: (
        client.table("relevant_table")
            .select("relevant_column")
            .eq("model_id", model_id)
            .limit(1)
            .execute()
    ))
    rows = res.data or []
    if not rows or rows[0].get("relevant_column") is None:
        return None  # missing data — skip this rule for this phone

    value = float(rows[0]["relevant_column"])
    snapshot = {"relevant_column": value}

    if value >= threshold_a:
        sentiment = rule.get("sentiment_positive", "Positive")
        text = _render_template(rule["positive_template"], value=value)
    else:
        sentiment = rule.get("sentiment_negative", "Negative")
        text = _render_template(rule["negative_template"], value=value)

    return {"inference_text": text, "sentiment": sentiment, "input_field_snapshot": snapshot}

# Register in _RULE_HANDLERS dict (at the bottom of inference_engine.py):
_RULE_HANDLERS["my_new_rule"] = _rule_my_new_rule
```

**Important:** If Step 1 is done but Step 2 is not, the rule is silently skipped with a WARNING log. If Step 2 is done but Step 1 is not, the handler simply never gets called. Both steps are required.

---

## 10. Key Architectural Decisions

---

### DECISION 1: Whole-Blob Replace for `final_json` Patches

**Chosen:** `update_final_json_direct(final_id, full_updated_dict)` — replace the entire `final_json` JSONB column.

**Rejected:** SQL `jsonb_set()` for targeted field patches.

**Why whole-blob:** The admin may edit multiple fields in one session. Each edit produces one `admin_field_overrides` row and one `final_json` replacement. This is simpler than composing multiple `jsonb_set()` calls and avoids the risk of one patch partially applying while another fails. The blob is small enough (~50KB) that full replacement is practical.

**Concurrency note:** v1 is single-admin, single-worker. Concurrent edits from multiple admins would require optimistic locking or `jsonb_set()` to be safe. Not implemented in v1.

---

### DECISION 2: Append-Only Audit Trail for All Admin Actions

**Chosen:** `admin_field_overrides` and `admin_experience_overrides` are append-only. Never updated, never deleted.

**Why:** Every admin decision must be recoverable. If an admin sets a field to the wrong value, the original value is preserved in the override row. The full sequence of edits is auditable. Rows are keyed to `session_id` for session-level grouping.

**Consequence:** If an admin edits the same field twice, there are two `admin_field_overrides` rows. `final_json` reflects only the most recent value (the last whole-blob replace). The history is in the audit table.

---

### DECISION 3: Staging Resolution Must Back-Propagate Before the Commit

**Chosen:** Back-propagate resolved FKs into `final_json` immediately in `POST /approval/staging/resolve`.

**Why:** Without back-propagation, the field remains a string in `final_json`. Layer 3 validation's FK check would find the unresolved string and block the commit — but the admin has no UI path to fix it (staging entry is already resolved, not re-triggerable). The admin would be stuck.

**The Fix 7 ordering problem:** After calling `resolve_staging_entry()`, the staging row's status changes from `pending_review` to `resolved`. `fetch_pending_staging_entries()` returns only `pending_review` rows, so the resolved row disappears. The `field_path` must be read BEFORE the status change.

---

### DECISION 4: Layer 3 Always Re-Reads from Live DB

**Chosen:** `run_pre_commit_validation()` makes fresh DB reads for all five gate conditions.

**Rejected:** Trusting `final_merged_json`'s cached gate condition flags.

**Why:** Between the admin's last approval action and clicking commit, another process could theoretically change the underlying data. More importantly, the flags in `final_merged_json` could be stale if any intermediate update failed silently. Reading from the live source of truth guarantees the gate conditions reflect current state.

---

### DECISION 5: Run C Must Never Block the Commit Response

**Chosen:** `asyncio.create_task()` — non-awaited background task.

**Why:** Run C takes 2–10 seconds (7 DB queries × up to 7 rules, plus asyncio overhead). Blocking the commit response would make the admin wait unnecessarily for data that only affects the embedding pipeline downstream. The commit is complete and correct regardless of Run C's outcome.

**Failure handling:** `_run_inference_safely()` wraps Run C in try/except. Any exception is logged at ERROR level but never propagates. Run C failures do not affect `mobile_specs` data or the admin pipeline.

---

### DECISION 6: `spec_human_approved` Is Permissive

**Chosen:** `POST /approval/spec/approve` sets the flag unconditionally, even with open gate conditions.

**Why:** Forcing strict gate-condition sequencing before approval creates UX friction. The admin may prefer to approve spec data first, then resolve remaining staging entries, then approve experiences. Any ordering should be allowed. Layer 3 is the authoritative gate — it re-checks everything right before the commit.

**Warning log:** When approving with open conditions, a WARNING is logged: `"spec/approve: final_id=N approved with open gate conditions — has_unresolved_conflicts=True admin=..."`. This surfaces in monitoring without blocking the workflow.

---

### DECISION 7: Experiences Are Committed by Marking, Not Moving

**Chosen:** `phone_experiences.is_verified = TRUE` set at commit time. Experiences stay in the `pipeline` schema permanently.

**Rejected:** Copying experience rows into a `mobile_specs.phone_experiences` table.

**Why:** `phone_experiences` already has the correct structure, foreign keys, and audit columns. Duplicating rows into `mobile_specs` would create two sources of truth and complicate the Run B incremental re-run semantics (which touches `phone_experiences` in the pipeline schema). The embedding pipeline and the user-facing API both read from `pipeline.phone_experiences` directly, filtered by `is_verified=TRUE AND is_suppressed=FALSE AND is_superseded=FALSE`.

---

## 11. API Surface

### Pre-UI Validation (Extraction Router)

| Method | Path | Description |
|---|---|---|
| POST | `/extraction/validate-pre-ui` | Phase 7.5 Layer 1 validation. Body: `{final_id, url_registry_id, normalized_id}` |
| GET | `/extraction/validation-status-pre-ui/{final_id}` | Most recent Layer 1 result |

### Admin Review (Approval Router) — All require `X-API-Key`

**Queue and package:**

| Method | Path | Description |
|---|---|---|
| GET | `/approval/phones` | All phones with a `final_merged_json` row — the admin queue |
| GET | `/approval/phone/{final_id}` | Full approval package: `final_json`, gate conditions, conflicts, staging count |

**Session management:**

| Method | Path | Description |
|---|---|---|
| POST | `/approval/session/start` | Open review session. Returns `session_id`. |
| POST | `/approval/session/close` | Close session with outcome. |

**Spec review:**

| Method | Path | Description |
|---|---|---|
| POST | `/approval/spec/override` | Inline field edit. Patches `final_json` + logs audit row. |
| POST | `/approval/resolve-conflict` | Resolve a flagged conflict. Patches `final_json` if needed. |
| POST | `/approval/spec/approve` | Set `spec_human_approved=TRUE`. |

**Evidence:**

| Method | Path | Description |
|---|---|---|
| GET | `/approval/evidence/{final_id}/{field_path}` | Hover tooltip for one field. Never 404. |
| GET | `/approval/evidence-table/{final_id}` | All evidence entries with char offsets. |

**Experience review:**

| Method | Path | Description |
|---|---|---|
| GET | `/approval/experiences/{url_registry_id}` | All experiences grouped by category |
| GET | `/approval/experience/{experience_id}` | Single experience with full detail |
| POST | `/approval/experience/edit` | Edit `experience_text` or `sentiment`. HTTP 400 for `evidence_quote`. |
| POST | `/approval/experience/suppress` | Set `is_suppressed=TRUE` |
| POST | `/approval/experience/restore` | Set `is_suppressed=FALSE` |
| POST | `/approval/experiences/approve` | Set both experience gate conditions TRUE |

**Staging queue:**

| Method | Path | Description |
|---|---|---|
| GET | `/approval/staging-queue?url_registry_id=N` | All pending staging entries, grouped by table |
| POST | `/approval/staging/resolve` | Resolve one entry + back-propagate FK into `final_json` |

**Commit:**

| Method | Path | Description |
|---|---|---|
| POST | `/approval/validate-pre-commit` | Manual Layer 3 pre-check. HTTP 400 if failed. |
| GET | `/approval/validate-pre-commit/{final_id}` | Most recent Layer 3 result |
| POST | `/approval/commit` | Phase 10 DB commit. Triggers Layer 3 internally. |

**Admin tooling:**

| Method | Path | Description |
|---|---|---|
| POST | `/approval/admin/ecd/refresh` | Rebuild ECD cache from YAML files |
| GET | `/approval/admin/ecd/preview` | Preview current ECD for standard phone |

### HTTP Status Codes

| Code | When | Endpoint(s) |
|---|---|---|
| 200 | Success | All GET and successful POST |
| 400 | Validation failure, unreachable path, pre-commit failure, `evidence_quote` edit attempt | `/override`, `/resolve-conflict`, `/validate-pre-commit`, `/experience/edit`, `/commit` |
| 401 | Missing or incorrect X-API-Key | All `/approval` endpoints |
| 404 | Resource not found | `/phone/{id}`, `/experience/{id}`, `/validate-pre-commit/{id}` |
| 422 | Layer 1 validation failed | `/validate-pre-ui` |
| 500 | Unexpected server error | Any endpoint |

---

## 12. Data Flow Diagram

```
pipeline.final_merged_json (from Phase 7)
pipeline.phone_experiences (from Run B)
        │
        ▼ POST /extraction/validate-pre-ui
pipeline.pre_ui_validation_runs
        │ (passed=TRUE required — hard errors block admin access)
        ▼
ADMIN REVIEW SESSION (Jarvis Gate)
        │
        ├── POST /approval/session/start → session_id
        │
        ├── GET  /approval/staging-queue
        │   └── POST /approval/staging/resolve ──────────────────────┐
        │       (all entries) → final_json patched                   │
        │                     → pending_staging_values decremented   │
        │                                                            ↓
        ├── GET  /approval/phone/{final_id}              gate condition 2 (pending_staging=0)
        │
        ├── POST /approval/resolve-conflict ─────────────────────────┐
        │   (each flagged conflict) → final_json patched             │
        │                          → has_unresolved rechecked        ↓
        │                                             gate condition 1 (no conflicts)
        │
        ├── POST /approval/spec/override → final_json patched
        │
        ├── POST /approval/spec/approve ──────────────────────────────→ gate condition 3
        │
        ├── POST /approval/experience/edit|suppress|restore
        │
        ├── POST /approval/experiences/approve ───────────────────────→ gate conditions 4+5
        │
        └── POST /approval/session/close
        │
        ▼ (all 5 gate conditions = TRUE)
        POST /approval/validate-pre-commit  (optional manual check)
        POST /approval/commit
        │
        ▼ run_pre_commit_validation (Layer 3)
        │ (passed=TRUE required — HTTP 400 if failed)
        ▼
run_db_commit:
  Steps 0–23: upsert chain → mobile_specs.*
  Step 21: pipeline.phone_experiences.is_verified=TRUE
  Step 22: pipeline.url_registry.status='stored_mainDB'  ← commit marker
  Step 23: pipeline.db_commit_runs (audit)
        │
        ▼ asyncio.create_task (non-blocking)
run_inference_engine:
  7 rules → pipeline.phone_spec_inferences (UPSERT)
  pipeline.inference_runs (audit)
```

---

## 13. Error Handling and Failure Modes

### Layer 3 Validation Failure

`run_pre_commit_validation()` returns `passed=False` → `run_db_commit()` raises `ValueError` → `POST /approval/commit` returns HTTP 400 with the full error payload. No DB writes occur. No `db_commit_runs` row is created. The state is clean — the admin can fix the issue and retry.

### Mid-Commit Write Failure

Any exception during Steps 3–22 propagates up. `update_commit_run(status='failed')` is called in the except block. The exception is re-raised to the API layer → HTTP 500. Because all writes are idempotent, the admin can safely `POST /approval/commit` again — already-written tables are updated (upsert), not duplicated, and the sequence resumes effectively.

**Note on brand not found:** If `fetch_brand_id(brand_name)` returns None (brand not in `public.brands`), the commit raises `ValueError` at Step 3 — before any mobile_specs writes occur. The fix is to pre-seed the brand in `public.brands` and re-commit.

### Staging Back-Propagation Failure

If `fetch_approval_package()` returns None for the `final_id` during staging resolution, the FK back-propagation is skipped with a WARNING log. The staging entry is still marked resolved, but `final_json` is not patched. Layer 3's FK pre-resolution check will catch this and block the commit, forcing the admin to re-investigate. This is a safe degradation — the commit never proceeds with an unresolved string.

### Run C Failure

Caught inside `_run_inference_safely()`. Logged at ERROR. Never propagates. The commit response is already returned. Run C can be re-triggered by re-committing the phone (all writes are idempotent — existing inference rows are updated).

### Audit Row Write Failure

Both `update_commit_run(status='failed')` calls (in Phase 10's except block) and `_finalize_audit()` (in Run C) are themselves wrapped in try/except. A failure to write the audit row is logged separately. The original exception is still propagated.

---

## 14. Constraints and Operational Notes

### `public.brands` Must Be Pre-Seeded

All brand names in `public.brands` must be inserted before committing phones of that brand. `fetch_brand_id()` returns None on miss → commit fails at Step 3 with a clear error. New brands are added via SQL. The brand name match is case-sensitive to the `UNIQUE` constraint.

### LOOKUP_CACHE Must Be Current at Commit Time

`_resolve_fk()` reads from `LOOKUP_CACHE`. If the cache is stale (new lookup rows added since last refresh), those values are written as NULL and appear in `unresolved_fields`. Call `POST /extraction/cache/refresh` before committing if any new lookup rows were inserted during the review session (e.g. after `POST /approval/staging/resolve` with `inserted_new`).

### Single Admin in v1

The admin review interface is designed for one admin at a time (single-worker, no session locking, whole-blob `final_json` replacement). Concurrent access by two admins editing the same phone simultaneously would cause last-write-wins data loss. Not a concern for v1 given the single-admin deployment model.

### `video_capabilities` Is Always Present and Always Discarded

`video_capabilities` appears in `final_json` and passes both validation layers. It is silently discarded in `run_db_commit()`. Any code path that reads `final_json` without being aware of this key will encounter it — treat it as expected.

### Inference Rules Are Not Automatic on New Phones

Run C fires automatically after each individual commit. It does not run in batch on existing phones. If a new inference rule is added, it will not produce results for phones already committed before the rule existed. To backfill: implement an admin batch endpoint that calls `run_inference_engine(model_id, url_registry_id, triggered_by='admin_batch')` for each committed phone.

### `experience_entries_reviewed` and `experience_human_approved` Are Set Together

`POST /approval/experiences/approve` always sets both flags in a single call. There is no way to set one without the other via the API. This is intentional — the design considers the review and approval as inseparable acts.

### Per-Rule Timeout on Python < 3.11

`asyncio.timeout()` was introduced in Python 3.11. On Python 3.10, the per-rule timeout guard in Run C is silently skipped (`_HAS_ASYNCIO_TIMEOUT = sys.version_info >= (3, 11)`). On 3.10, a hung DB query inside a rule handler would hang Run C indefinitely. The fix is to upgrade to Python 3.11+, which is the recommended deployment version.
