# TechAdvisor — Extraction Pipeline
## System Design Document
**Version:** 1.0
**Status:** Implementation Complete — Production Ready (Pre-Launch)
**Module:** Admin Backend — Extraction Pipeline
**Audience:** Human engineers + AI coding agents continuing development
**Depends on:** Scraping Pipeline, YouTube Transcript Pipeline (both upstream)
**Last updated:** May 2026

---

## Table of Contents

1. [Purpose and Scope](#1-purpose-and-scope)
2. [Where This Pipeline Sits](#2-where-this-pipeline-sits)
3. [Architecture Overview](#3-architecture-overview)
4. [Technology Stack](#4-technology-stack)
5. [Key Architectural Decisions](#5-key-architectural-decisions)
6. [Core Components](#6-core-components)
   - 6.1 Gemini JSON Extraction Client
   - 6.2 ECD System (Extraction Control Document)
   - 6.3 Pre-Extraction Validation
   - 6.4 Source Assembly
   - 6.5 Run A — Spec Extraction
   - 6.6 Run B — Two-Stage Experience Extraction
   - 6.7 Spec JSON Builder (Two-Layer Evidence)
   - 6.8 Global Pipeline Run Tracking
7. [API Surface](#7-api-surface)
8. [Data Flow Diagram](#8-data-flow-diagram)
9. [Database Tables (This Pipeline)](#9-database-tables-this-pipeline)
10. [Validation Layers](#10-validation-layers)
11. [Error Handling and Failure Modes](#11-error-handling-and-failure-modes)
12. [Constraints and Operational Notes](#12-constraints-and-operational-notes)

---

## 1. Purpose and Scope

The extraction pipeline turns unstructured text — scraped markdown files from OEM sites and aggregators, and processed YouTube transcript files — into clean, schema-validated, human-reviewable structured JSON. It is the first transformation stage in the full ETL pipeline.

**This document covers everything from raw file inputs to intermediate JSON storage:**

- Pre-extraction validation gate
- YouTube transcript quality ranking and capping
- Source assembly (scraped markdown + transcripts concatenated with section headers)
- Run A: single Gemini call → structured spec JSON with per-field evidence attribution
- Run B: two-stage LLM pipeline → deduplicated, high-quality experience observations
- Spec JSON builder: two-layer evidence (LLM-provided text tags + backend-computed char offsets)
- Global pipeline run tracking (status polling for admin UI)
- API endpoints for all extraction triggers

**Out of scope for this document** (covered in the Enrichment & Normalisation Pipeline document):
- Normalisation (FK resolution, unit stripping, coercion)
- Gap analysis
- Enrichment (Gemini grounded search)
- Conflict resolution
- Final merged JSON construction

---

## 2. Where This Pipeline Sits

Two upstream pipelines feed raw files into Supabase Storage. The extraction pipeline consumes them.

```
UPSTREAM (separate pipelines — not covered here)

  Web Scraping Pipeline
  ├── Firecrawl scrapes OEM official sites, GSMArena, Smartprix
  └── Stores raw markdown in Supabase Storage (raw_files bucket)
      Metadata in: pipeline.raw_scraped_data

  YouTube Transcript Pipeline
  ├── YouTube Data API v3 → video discovery → 15 curated channels
  ├── Two-stage relevance filter (string match + Gemini LLM)
  ├── Transcript fetch → SRT → processed .txt
  ├── Translation: Hindi → English via Gemini (if needed)
  └── Stores .txt in Supabase Storage (raw_files bucket)
      Metadata in: pipeline.youtube_raw_transcript_data

EXTRACTION PIPELINE (this document)

  Pre-Extraction Validation Gate
  → Source Assembly
  → Run A (spec extraction)   ─── parallel ─── Run B (experience extraction)
  → Intermediate JSON stored in pipeline.spec_extraction_output
                              ───────────────── pipeline.phone_experience_candidates
                                                pipeline.phone_experiences

DOWNSTREAM (Enrichment & Normalisation Pipeline — separate document)

  Normalisation → Gap Analysis → Enrichment → Conflict Resolution → Final Merge
  → Admin HITL Gate → Run C Inference → DB Commit → mobile_specs.*
```

---

## 3. Architecture Overview

### Design Philosophy

The extraction pipeline is designed as a **batch extraction system**, not an agentic system. All inputs (scraped sources + transcripts) are assembled before any LLM call. The model has everything it needs in a single pass. This allows:

- One LLM call per extraction (no chaining, no tool calling)
- Predictable cost (approximately ₹0.05–0.10 per phone for Run A + Run B)
- Predictable latency (60s timeout for Run A, 45s per transcript for Run B Stage 1)
- Full auditability (assembled source string is stored, char offsets are computed)

### Extraction Runs

Two parallel extraction jobs per phone:

**Run A — Spec Extraction**
One Gemini call. Inputs: all scraped markdown + up to 3 transcripts (top-ranked by channel reliability). Output: structured spec JSON covering ~80 fields across 14 sections (chipset, display, camera, network, etc.). Each non-null scalar field includes a `_source` attribution tag.

**Run B — Experience Extraction (Two-Stage)**
Generates a curated set of 15–25 high-quality reviewer experience observations.

- **Stage 1** (parallel, one call per transcript): Extracts 8–15 candidate observations from each transcript. Strict rules: no spec facts, no comparisons, atomic observations only. Stored in `pipeline.phone_experience_candidates`.
- **Stage 2** (one call per phone): Aggregates ALL candidates (including from previous runs). Semantic deduplication, spec filtering, canonical rewriting, evidence selection. Output stored in `pipeline.phone_experiences`.

This two-stage design addresses a core quality problem: single-stage per-transcript extraction produces 20–30× more experiences than needed, with cross-transcript duplicates, spec facts, and non-atomic bundles mixed in.

### API Mode: Auto vs. Manual

Both Run A and Run B support two modes:

- **Auto mode** (`auto_resolve: true`): backend resolves all source IDs from the DB. Admin provides only `brand` + `model_name`.
- **Manual mode** (`auto_resolve: false`): admin provides specific `raw_source_ids` / `raw_transcript_ids`. Backend validates all IDs belong to the resolved phone (cross-phone contamination guard).

`canonical_url_id` is never accepted from the caller in either mode. It is always resolved internally from brand + model_name using the GSMArena anchor row.

---

## 4. Technology Stack

| Component | Technology | Notes |
|---|---|---|
| Extraction engine — Run A + B | Custom `call_gemini_json()` | Direct Gemini JSON mode. One API call per extraction. No AFC, no tool calling. |
| LLM — all extraction | `gemini-2.5-flash-lite` (`EXTRACTION_MODEL`) | Sufficient for structured extraction. 4× cheaper than Flash. Defined in `gemini_client.py`. |
| LLM — YouTube filter | `gemini-2.5-flash-lite` | Stage 2 relevance classifier (upstream pipeline). |
| SDK | `google-genai` | Initialised as `_client` singleton in `gemini_client.py`. |
| API framework | FastAPI | Async throughout. |
| Rate limiting | `slowapi` | `/run-a`, `/run-b` at 10/min; `/run-all` at 5/min. |
| Database | Supabase Postgres | `pipeline` schema for extraction state. `mobile_specs` for committed data. |
| File storage | Supabase Storage — private `raw_files` bucket | Signed URLs: 60s TTL, generated at access time, used once, discarded. Never stored. |
| Schema validation | Pydantic v2 | `RunAExtractionSchema`, `RunBExtractionSchema`, `RunBStage2Schema`. |
| Fuzzy matching | `python-Levenshtein` | Used downstream in normaliser only. |
| Concurrency control | `asyncio.Semaphore` | `_RUN_B_SEMAPHORE(5)` for Gemini calls; `_RUN_B_STORAGE_SEMAPHORE(3)` for Storage fetches. |

---

## 5. Key Architectural Decisions

These decisions represent the definitive choices for this pipeline. Each was made after evaluating alternatives.

---

### DECISION 1: Custom `call_gemini_json()` Over LangExtract

**Chosen:** Direct Gemini JSON mode with one call per extraction.

**Rejected:** LangExtract (AFC-based extraction framework).

**Why LangExtract was rejected:**
LangExtract uses Gemini's AFC (Automatic Function Calling) as its underlying engine, chaining up to 10 sequential Gemini API calls per extraction task. Because every Gemini API call is stateless, the static content — system prompt, few-shot examples, tool definitions (~17,000–24,500 tokens) — is re-sent on every round. Across 7+ AFC rounds, this creates a 7–10× token multiplier per extraction. In production, this caused:
- 200,000+ tokens per phone for a task that should cost 5,000–10,000 tokens
- Systemic `TimeoutError` on most transcript extractions
- 503 UNAVAILABLE responses from Gemini (50 simultaneous requests per phone)
- Cost of ₹15–30 per phone instead of the designed ₹0.05–0.10

**Why AFC is wrong for this task:**
AFC is designed for agentic tasks where the model needs to discover information or call external tools to answer a question. This pipeline's task is batch extraction — all sources are pre-assembled, the schema is fixed, and the model has everything it needs in one pass. AFC adds no intelligence; it only adds cost and fragility.

**Custom pipeline approach:**
`call_gemini_json()` makes one API call with:
- `response_mime_type="application/json"` — enforces structured JSON output
- `response_schema=<PydanticModel>` — enforces schema compliance at the API level
- `temperature=0.1` for Run A (deterministic), `temperature=0.3` for Run B (expressive)
- Retry with exponential backoff (2s → 4s → 8s) for transient errors

---

### DECISION 2: LLM for Stage 2 Experience Aggregation (Not Deterministic)

**Chosen:** Single Gemini call for cross-transcript aggregation in Run B Stage 2.

**Rejected:** Deterministic deduplication (string matching, edit distance, embedding cosine similarity).

**Why LLM was chosen:**
Semantic deduplication of reviewer experiences cannot be done reliably with deterministic methods. Consider:
- "Battery lasted 7 hours in my testing run" (transcript 23)
- "I got 7 to 8 hours of screen on time" (transcript 24)
- "Easily lasts all day with moderate usage" (transcript 26)
- "Over a day of battery with typical use" (transcript 29)

These four sentences express the same observation with zero lexical overlap. String matching fails. Edit distance fails. Even embeddings struggle because the phrasing patterns diverge significantly. The Stage 2 LLM does three things simultaneously: semantic clustering, canonical rewriting into a precise neutral third-person statement, and evidence selection (selecting the best verbatim quote from the cluster). These are fundamentally NLU tasks.

**Stage 2 quality controls:**
- Temperature 0.1 (near-deterministic behavior for controlled rewriting)
- `evidence_quote` required (never null) — forces the model to select real evidence
- `representative_raw_transcript_id` required — links canonical output back to a source
- 15–25 total output cap — prevents bloat even with 10+ transcripts
- Category cap: maximum 6 experiences per category

---

### DECISION 3: Two-Stage Run B Architecture

**Chosen:** Stage 1 (per-transcript, parallel candidate extraction) + Stage 2 (per-phone aggregation).

**Rejected:** Single-stage per-transcript extraction directly to `phone_experiences`.

**Evidence for why single-stage fails:**
From the first live production run (Motorola Edge 50 Fusion 5G, 10 transcripts):
- 228 experiences produced (target: 20–25)
- Cross-transcript duplicates: "Stereo speakers + Dolby Atmos, sounds good" — 10 rows, one per transcript
- Spec fact leakage: "Phone supports LDAC and LHDC codecs" stored as an experience
- Comparison contamination: "OnePlus has better haptics" stored under Motorola's `url_registry_id`
- `confidence` never filtered (model gave everything ≥0.75; confidence floor of 0.50 never triggered)
- Non-atomic bundles: one experience packing 5 unrelated signals

**Two-stage solution:**
Stage 1 enforces strict per-transcript rules (max 15 per transcript, no specs, no comparisons, atomic observations). Stage 2 receives all candidates from all transcripts and performs cross-transcript semantic deduplication. Stage 2 supersedes old `phone_experiences` rows **only after** Stage 2 completes successfully, so old data is safe until the LLM call returns.

**Incremental re-run support:**
If new transcripts are added for a phone that already has Stage 1 candidates, only the new transcripts run Stage 1. Existing candidates are reused. Stage 2 always runs over the full candidate set (old + new), producing a complete updated set.

---

### DECISION 4: `brand + model_name` as the Public API Input

**Chosen:** `brand` + `model_name` as the only public identifiers. `canonical_url_id` resolved internally.

**Rejected:** Accepting `canonical_url_id` directly from the API caller.

**Why:**
The admin UI populates extraction requests from phone name dropdowns, not from internal DB IDs. Exposing `canonical_url_id` in the API contract would require the UI to track and pass an internal FK, adding complexity and introducing a contamination risk if the wrong ID is passed. The backend resolves `canonical_url_id` (the GSMArena anchor row for the phone) from brand + model_name on every request.

**Cross-phone contamination guard (manual mode):**
In manual mode, the admin provides specific `raw_source_ids` and/or `raw_transcript_ids`. The backend validates that every provided ID belongs to the resolved `canonical_url_id` via `validate_source_ids_belong_to_phone()`. If any ID belongs to a different phone, the request is rejected with `HTTP 400 FOREIGN_IDS_DETECTED` before any extraction state is written.

---

### DECISION 5: Two-Layer Evidence Attribution

**Chosen:** LLM-provided `_source` tags (Layer 1) + backend-computed `char_start`/`char_end` (Layer 2).

**Rejected:** Single-layer (char offsets only, as in v4 LangExtract approach).

**How it works:**
Layer 1: The LLM is instructed to wrap every non-null scalar field in a `_source` structure:
```json
{
  "value": "5000",
  "_source": {"raw_id": 15, "evidence_text": "Battery: 5000 mAh (Li-Ion)"}
}
```
Layer 2: `spec_json_builder.py` calls `assembled_source_string.find(evidence_text)` to compute `char_start` and `char_end`. If exact match fails, normalised match (whitespace-collapsed) is attempted. If normalised match succeeds, offsets are NOT set (they cannot be reliably mapped back to the original string position). If both fail, `char_start`/`char_end` stay `null` — hover tooltip still works, click-to-highlight is gracefully disabled.

**Why two layers:**
The LLM-provided `evidence_text` is the semantic attribution (what the model believes it extracted from). The char offsets are the UI affordance (what the admin can click to highlight). Separating them means the admin UI degrades gracefully if the LLM paraphrased slightly — tooltip works regardless.

---

### DECISION 6: `is_superseded` Pattern for Run B Re-Runs

**Chosen:** Soft delete via `is_superseded BOOLEAN NOT NULL DEFAULT FALSE` on `phone_experiences`.

**Rejected:** Hard delete (DELETE existing rows before insert), in-place update.

**Why:**
Hard delete destroys the audit trail and makes re-run debugging impossible. In-place update on aggregated rows is ambiguous when transcript count changes. The supersede pattern:
- Marks all existing `is_superseded=FALSE` rows as `is_superseded=TRUE` at the start of Stage 2 commit (after Stage 2 LLM call succeeds)
- Inserts fresh rows with `is_superseded=FALSE`
- **ALL queries on `phone_experiences` MUST filter `is_superseded=FALSE`**
- Superseded rows are permanent audit records, never treated as active data

Supersede happens inside `_run_stage2_aggregation()` — ONLY after the Stage 2 LLM call returns successfully. If Stage 2 fails for any reason, the old active rows are untouched.

---

### DECISION 7: Automatic Pre-Extraction Validation on Every Trigger

**Chosen:** Pre-extraction validation auto-runs at the API layer before every `/run-a`, `/run-b`, `/run-all` call. Writes `validated_by='auto_pre_run'`.

**Plus:** Defence-in-depth gate check retained inside the service layer (`fetch_latest_validation → can_proceed`).

**Why auto-trigger:**
Manual validation as a separate step creates a workflow gap — the admin could forget to validate, or validate and then trigger extraction days later (after source state has changed). Auto-triggering ensures the validation record is always fresh at the moment of extraction.

**Three blockers** prevent extraction from proceeding:
1. `urls_not_attempted > 0` — there are registered URLs that have never been scraped
2. `urls_scraped_success == 0` — no source files were successfully scraped
3. `youtube_search_done == False` — YouTube search has not been run (even zero results counts as "done")

**Two warnings** are surfaced to the admin but do not block:
- OEM official URL registered but scrape failed
- No transcript fetched

---

### DECISION 8: YouTube Transcript Quality Cap

**Chosen:** Two caps applied sequentially:
1. Pre-filter cap (20 videos) — applied before Stage 2 LLM relevance filter
2. Transcript cap (10 videos) — applied after Stage 2 LLM filter, ranked by `(signal_strength, confidence)`

**Why:**
Without caps, popular phones accumulate 25–35 transcripts. Every transcript means one Stage 1 LLM call in Run B. The pre-filter cap prevents cost explosion before the LLM relevance filter runs. The transcript cap limits Run B to the highest-signal videos. Videos beyond the cap are never registered, never fetched, and never extracted. The cap is applied **before upsert** to `youtube_raw_transcript_data`.

**Signal strength values:** `high` (dedicated review), `medium` (first impressions, partial), `low` (list video, group comparison). Sort key: `(signal_strength_rank ASC, confidence_rank ASC)` — best first.

---

### DECISION 9: Display Position Invariant

**Chosen:** Single invariant for all foldable and flippable phones: Inner screen → `display_position='Primary'`, Cover screen → `display_position='Secondary'`.

**Rejected:** Conditional logic based on phone type or form factor.

**Why a single invariant:**
Conditional logic between PHONE_TYPE_FOLDABLE and PHONE_TYPE_FLIPPABLE introduces a mapping ambiguity that propagates through commit, inference, and the user-facing API. A single invariant is enforced in the ECD system prompt, in `_FOLDABLE_RULES` in `extraction_run_a.py`, and in `_DISPLAY_TYPE_TO_POSITION` in `commit_orchestrator.py`. All three must agree. `display_type` remains as the physical descriptor (Inner / Cover / Main) — it is never used as a position indicator.

---

## 6. Core Components

### 6.1 Gemini JSON Extraction Client

**File:** `app/services/gemini_client.py`
**Function:** `call_gemini_json(system_prompt, user_content, output_schema, temperature, max_retries)`

The extraction engine for both Run A and Run B. Makes one Gemini API call with:
- `response_mime_type="application/json"` — JSON mode enforced
- `response_schema=<PydanticModel>` — schema compliance at API level (`output_schema` must be a Pydantic model class, not a raw dict)
- Retry logic: 3 attempts with exponential backoff (2s → 4s → 8s)
- Error classification: `GeminiRateLimitError`, `GeminiTransientError`, `GeminiNonRetryableError`
- JSON parsing fallback: if `json.loads()` fails, attempts `_extract_json_object()` extraction before raising

**Model constant:** `EXTRACTION_MODEL = "gemini-2.5-flash-lite"` defined in `gemini_client.py`. Single source of truth for both Run A and Run B model selection.

**asyncio safety:** `call_gemini_json()` is natively async. Never wrapped in `asyncio.to_thread()`.

---

### 6.2 ECD System (Extraction Control Document)

**Files:** `app/services/ecd_generator.py`, `app/config/spec_template.yaml`, `app/config/ecd_disambiguation.yaml`

The ECD is the system prompt for Run A. It is built dynamically at request time and cached per `(phone_type, has_transcript)` combination.

**ECD composition:**
1. `build_ecd(phone_type, has_transcript)` — core schema instructions from `spec_template.yaml` + disambiguation rules from `ecd_disambiguation.yaml`
2. `_EXTRACTION_RULES` — static extraction rules appended in `extraction_run_a.py` (India-specific fields, band format, SAR standard, lookup value formatting, etc.)
3. `_FOLDABLE_RULES` or `_STANDARD_RULES` — phone-type-specific display/dimension rules
4. Few-shot examples block — 2–3 examples from `extraction_examples_run_a_v2.py`, keyed by phone_type

**Critical ECD rule (Rule 13 — Per-Field Evidence):**
Every non-null scalar field must be wrapped in `_source: {raw_id|raw_transcript_id, evidence_text}`. The `evidence_text` must be verbatim — no paraphrasing. The `raw_id` or `raw_transcript_id` must match the integer ID from the `<source raw_id="X">` XML tag in the assembled source string. Structural fields (display_type, display_position, lens_type, is_base_variant) and junction arrays (bands_4g, display_features, etc.) are exempt from `_source` wrapping.

**Phone type detection:**
Form factor is detected from `model_name` keywords before the ECD is built:
- "flip", "razr" → `PHONE_TYPE_FLIPPABLE`
- "fold", "find n" → `PHONE_TYPE_FOLDABLE`
- Default → `PHONE_TYPE_STANDARD`

---

### 6.3 Pre-Extraction Validation

**File:** `app/services/validation_service.py`
**Function:** `run_pre_extraction_validation(canonical_url_id, validated_by)`

Writes a record to `pipeline.pre_extraction_validation`. The gate check inside `run_spec_extraction()` (service layer) reads the most recent record via `fetch_latest_validation()`.

**Checks performed:**

| Check | Type | Detail |
|---|---|---|
| `urls_not_attempted > 0` | Blocker | Registered URLs that haven't been scraped must be scraped first |
| `urls_scraped_success == 0` | Blocker | At least one source file required |
| `youtube_search_done == False` | Blocker | Search must be run (even zero results counts) |
| OEM URL registered but failed | Warning | Extraction proceeds without OEM data |
| No transcript fetched | Warning | Extraction proceeds from scraped markdown only |

**Validation flow context:**
The service layer gate check (`fetch_latest_validation → can_proceed`) acts as defence-in-depth. Since `run_pre_extraction_validation()` at the API layer writes a fresh record immediately before calling the service, the gate will read a current record under normal conditions. Both checks are retained independently — one is not a substitute for the other.

---

### 6.4 Source Assembly

**File:** `app/services/extraction_run_a.py`
**Function:** `assemble_run_a_input(raw_source_ids, raw_transcript_ids, brand)`

Fetches all source files from Supabase Storage and concatenates them with XML-style section headers:
```
--- SOURCE: samsung_official (raw_id=15) ---

<content>

--- SOURCE: gsmarena (raw_id=23) ---

<content>

--- SOURCE: transcript (raw_transcript_id=7) ---

<content>
```

**Concatenation order** (defined in `path_builder.get_concat_order()`):
1. OEM official markdown — structural anchor, clearest field layout
2. GSMArena markdown
3. Smartprix markdown
4. DeviceSpecifications markdown
5. Any other aggregator — in fetch order
99. Transcript(s) — contextual, always last; up to 3, in reliability rank order

**Transcript path selection:** If `translation_status == 'translation_complete'`, uses `translated_transcript_path`. Otherwise uses `processed_transcript_path`.

**Run A vs. Run B transcript selection:**
- Run A: top 3 transcripts by `channel_reliability_score DESC, file_size_bytes DESC` (selectivity matters — spec extraction benefits from the most reliable sources)
- Run B: ALL available transcripts after the upstream cap (breadth matters — more transcripts = better experience coverage)

**Failure handling:** Individual source fetch failures are logged and added to `failed_source_ids`. The run proceeds with remaining sources. If ALL sources fail, a `ValueError` is raised and the run is marked `failed`.

**Duplicate site_name guard:** If two scraped sources share the same `site_name`, an error is raised. The file_map would be corrupted (only one entry per site_name key). Deduplication is the caller's responsibility.

The assembled string returned from this function is also the `assembled_source_string` passed to `build_spec_json()` for char offset computation. It is never stored.

---

### 6.5 Run A — Spec Extraction

**File:** `app/services/extraction_run_a.py`
**Function:** `run_spec_extraction(url_registry_id, raw_source_ids, raw_transcript_ids, brand, model_name, schema_version, pipeline_run_id)`

**Execution flow:**

```
Step 0:  Gate check — fetch_latest_validation(url_registry_id) → can_proceed
         Raises ValueError with GATE_ERROR_PREFIX if gate fails (defence-in-depth)
Step 1:  Load examples — _load_run_a_examples(schema_version) → (RUN_A_EXAMPLES, actual_version)
         Fallback to default version with WARNING if requested version not in map
Step 2:  Detect phone type — _detect_phone_type(brand, model_name)
Step 3:  Create run record — insert_extraction_run(status='running', raw_transcript_ids=[...])
         run_id is the integer PK from pipeline.spec_extraction_runs
Step 4:  assemble_run_a_input() → (assembled_source_string, file_map, failed_source_ids)
Step 5:  Build system prompt — _build_system_prompt(brand, model_name, phone_type, has_transcript, few_shot_block)
         = ECD + _EXTRACTION_RULES + type_rules + few-shot examples
Step 6:  asyncio.wait_for(call_gemini_json(...), timeout=60.0)
         output_schema=None (Run A uses JSON mode without Pydantic schema enforcement at API level — 
         structure is enforced via the ECD system prompt and few-shot examples)
         temperature=0.1
Step 7:  build_spec_json(raw_output, ..., assembled_source_string)
         → (partial_json, evidence_json)
Step 8:  _count_fields(partial_json) → (null_count, filled_count)
Step 9:  insert_extraction_output({partial_json, evidence_json, null_count, filled_count})
         output_id is the integer PK from pipeline.spec_extraction_output
Step 10: update_extraction_run(status='completed', finished_at=now())
Step 11: Return {success, output_id, run_id, message, failed_source_ids}
```

**On any exception between Steps 3–10:**
`update_extraction_run(status='failed', error_message=str(exc))` is called, then the exception is re-raised.

**Timeout:** 60 seconds (reduced from 300s in the LangExtract AFC architecture).

**`failed_source_ids`:** List of `raw_id` values for scraped sources that failed to fetch. Transcript failures are logged but not included in this list (transcript IDs use a separate namespace).

**Schema versioning:** `extraction_schema_version` stored on the run record. Default `'v2'`. Falls back to default with a WARNING log if an unrecognised version is requested.

---

### 6.6 Run B — Two-Stage Experience Extraction

**File:** `app/services/extraction_run_b.py`
**Function:** `run_experience_extraction_batch(url_registry_id, raw_transcript_ids, brand, model_name, schema_version, pipeline_run_id)`

#### Stage 1 — Per-Transcript Candidate Extraction

**Function:** `_run_single_transcript_stage1(...)`

Extracts candidate observations from one transcript. All Stage 1 tasks for a phone run in parallel via `asyncio.gather()`.

**Key constants:**
- `_RUN_B_SEMAPHORE = asyncio.Semaphore(5)` — caps concurrent Gemini calls
- `_RUN_B_STORAGE_SEMAPHORE = asyncio.Semaphore(3)` — caps concurrent Storage fetches
- `_MAX_TRANSCRIPT_CHARS = 120_000` — soft cap; reduced further if few-shot block is large
- `_MIN_CONFIDENCE = 0.50` — confidence floor for candidate output
- `_RUN_B_TIMEOUT_SECONDS = 45.0` — per-call timeout

**Stage 1 output schema:** `RunBExtractionSchema` (Pydantic model wrapping `List[ExperienceItem]`). Passed as `output_schema` to `call_gemini_json()`, which enforces it at the Gemini API level via `response_schema`.

**Post-processing pipeline (inside `_parse_experiences()`):**
1. Confidence filter: items below `_MIN_CONFIDENCE` discarded
2. Category normalisation: case-insensitive remapping to 16 canonical categories
3. Exact-text deduplication on `experience_text` (within this one transcript's run)

**Storage:** Candidates stored in `pipeline.phone_experience_candidates` (NOT in `phone_experiences`). Keyed by `(url_registry_id, raw_transcript_id)`.

**Skip logic:** If candidates already exist for `(url_registry_id, raw_transcript_id)`, Stage 1 is skipped for that transcript (incremental re-run support). Stage 2 always re-runs over the full candidate set.

**Stage 1 system prompt (`EXPERIENCE_SYSTEM_PROMPT`):**
- Aim: 8–12 observations; hard maximum 15
- **RULE 1 — NO SPEC FACTS:** Objective hardware/software properties are excluded (battery capacity, Wi-Fi version, IP rating as a bare fact, etc.)
- **RULE 2 — NO COMPARISONS WITH OTHER PHONES**
- **RULE 3 — ATOMIC OBSERVATIONS ONLY**
- **RULE 4 — NO GENERIC STATEMENTS** (under 10 words, no concrete claim)
- `evidence_quote` must be verbatim; set to null only if no sentence clearly supports the observation

#### Stage 2 — Cross-Transcript Aggregation

**Function:** `_run_stage2_aggregation(...)`

Single LLM call per phone per Run B trigger. Receives ALL candidate observations across all transcripts.

**Key constants:**
- `_STAGE2_TIMEOUT_SECONDS = 120.0` — longer timeout (larger input)
- `_STAGE2_MAX_INPUT_CANDIDATES = 200` — hard cap on input candidates
- Temperature: `0.1` — near-deterministic rewriting

**Output schema:** `RunBStage2Schema` (wrapping `List[AggregatedExperienceItem]`). `evidence_quote` is required (never null). `representative_raw_transcript_id` required.

**Stage 2 rules (in `_STAGE2_SYSTEM_PROMPT`):**
- RULE 1 — SEMANTIC DEDUPLICATION: merge by semantic cluster, produce one canonical experience per cluster
- RULE 2 — CANONICAL REWRITING: neutral, precise, present-tense third-person statement
- RULE 3 — EVIDENCE QUOTE REQUIRED: verbatim from input candidates; never generated; drop cluster if no evidence
- RULE 4 — DROP SPEC FACTS
- RULE 5 — DROP COMPARISONS
- RULE 6 — DROP WEAK ENTRIES (< 10 words, non-atomic)
- RULE 7 — CATEGORY CAP: max 6 per category
- RULE 8 — TOTAL OUTPUT CAP: 15–25 experiences

**Supersede order (critical):**
```
Gate check → [Stage 1 parallel] → fetch all candidates → Stage 2 LLM call
→ supersede_experiences() marks old active rows is_superseded=TRUE
→ bulk_insert_aggregated_experiences() inserts new rows
→ update_aggregation_run(status='completed')
```
Old `phone_experiences` rows are touched **only after Stage 2 LLM call succeeds**.

#### Valid Experience Categories (16)

`Thermal`, `Camera`, `Battery Life`, `Charging Speed`, `Display`, `Performance`, `Audio`, `Build Quality`, `Software`, `Gaming`, `Call Quality`, `Haptics`, `Connectivity`, `In the Box`, `Durability`, `Overall`

---

### 6.7 Spec JSON Builder (Two-Layer Evidence)

**File:** `app/services/spec_json_builder.py`
**Function:** `build_spec_json(raw_output, raw_source_ids, raw_transcript_ids, assembled_source_string, url_registry_id)`

Converts the raw Gemini JSON output dict → `(partial_json, evidence_json)`.

**Section types:**

| Type | Keys | Evidence handling |
|---|---|---|
| Single-entity | `brand`, `phone_identity`, `chipset`, `body`, `charging`, `audio`, `sensors`, `connectivity`, `network`, `camera_overview`, `os_and_security`, `certifications`, `ai_capabilities`, `video_capabilities` | Per-field attribution |
| Indexed array | `variants[]`, `displays[]`, `camera_lenses[]` | Per-field, per-index attribution |
| Append-all dedup | `extra_features[]` | No evidence (junction array) |
| Structured append | `in_the_box[]` | Attribution on `item_name`, `item_specification` |

**Structural fields** (listed in `_STRUCTURAL_FIELDS`): `display_type`, `display_position`, `lens_type`, `is_base_variant`. These are always written as plain values — no `_source` tag, no evidence entry.

**`_extract_value_and_source()`:** Splits `{"value": X, "_source": {...}}` into `(X, source_dict)`. Plain values (list, scalar, None) pass through unchanged.

**`_build_evidence_entry()`:** Builds the final evidence entry:
1. Extract `raw_id` or `raw_transcript_id` from `source_dict`
2. Attempt exact `str.find()` on `assembled_source_string` for `char_start`/`char_end`
3. If exact fails, attempt normalised match (`_normalize_text()` collapses all whitespace). If normalised matches: offsets NOT set (cannot map back to original positions)
4. If both fail: `char_start`/`char_end` = None; WARNING logged. Tooltip still works, click-to-highlight disabled gracefully

**Run C field stripping:** `ppi` (computed as `sqrt(h²+w²) / size_inch`) and `sensor_size_decimal` (computed as `1.0 / sensor_size_denominator`) are stripped from `partial_json` if the LLM included them. These are deterministically computed by Run C after commit.

**Quality monitors (log-only, never blocking):**
- Array completeness: warns if arrays like `bands_4g`, `bands_5g`, `display_features` fall below heuristic minimums
- Ungrounded rate: warns if > 20% of non-null scalar values lack a `evidence_json` entry

---

### 6.8 Global Pipeline Run Tracking

**Files:** `app/repositories/pipeline_run_repository.py`, `app/core/constants.py`
**Table:** `pipeline.pipeline_runs`

**Cross-cutting infrastructure layer:** The `pipeline_runs` system is owned and defined by the Extraction Pipeline but consumed by all three pipeline stages (Extraction, Enrichment & Normalisation, HITL & Commit). The `run_type` enum includes values for all stages (`run_a`, `run_b`, `normalise`, `enrich`, `resolve_conflicts`). Each stage is responsible for creating its own `pipeline_runs` rows using `pipeline_run_repository.py`. This is not an extraction-only concern — it is shared infrastructure that intentionally spans stage boundaries.

Every extraction trigger creates a `pipeline_runs` row before calling the service. The service updates the row in real-time as it executes. The admin UI polls `GET /extraction/run-status/{run_id}` (1.5s interval) while `status='running'`.

**Design scope:** v1 design for single admin, single-worker deployment. HTTP polling (no WebSockets, no SSE — deferred). Database-backed state.

**Run types:** `run_a`, `run_b`, `run_all`, `youtube_fetch`, `normalise`, `enrich`, `resolve_conflicts`

**Status values:** `running`, `completed`, `partial`, `failed`

**Tracking helper in services (`_track()`):**
Fire-and-forget async background task. Swallows all exceptions — a tracking failure must never crash Run A or Run B.

**`PipelineStage` constants** (in `app/core/constants.py`):
`assembling_sources`, `gemini_extraction`, `building_spec_json`, `saving_output`, `experience_extraction`, `transcript_fetch`, `llm_classification`, `transcript_pipeline`, `normalising`, `enriching`, `resolving_conflicts`

---

## 7. API Surface

All endpoints require admin authentication via `_require_admin_auth` dependency.

### Pre-Extraction Validation

| Method | Path | Description |
|---|---|---|
| POST | `/extraction/validate` | Run pre-extraction validation. Body: `{brand, model_name}`. Returns validation record. |
| GET | `/extraction/validation-status/{canonical_url_id}` | Most recent validation record for this phone. |

### Extraction Triggers

| Method | Path | Rate limit | Description |
|---|---|---|---|
| POST | `/extraction/run-a` | 10/min | Spec extraction. Body: `ExtractionRequest`. |
| POST | `/extraction/run-b` | 10/min | Experience extraction. Body: `ExtractionRequest`. |
| POST | `/extraction/run-all` | 5/min | Run A + Run B in parallel. Body: `ExtractionRequest`. |

**`ExtractionRequest` model:**
```json
{
  "auto_resolve": true,
  "brand": "Samsung",
  "model_name": "Galaxy S25 Ultra",
  "raw_source_ids": [],
  "raw_transcript_ids": [],
  "schema_version": "v2"
}
```

### Run Status Polling

| Method | Path | Description |
|---|---|---|
| GET | `/extraction/run-status/{run_id}` | Live status of a pipeline run by UUID. |
| GET | `/extraction/recent-runs?url_registry_id=N&limit=10` | Recent runs for a phone. |

### Downstream Phase Endpoints

The `/extraction` router also hosts the Enrichment & Normalisation pipeline triggers (Phases 4–7) and the cache refresh endpoint. These are specified in the Enrichment & Normalisation System Design document and its dev roadmap:

| Method | Path | Owned by |
|---|---|---|
| POST | `/extraction/normalise` | Enrichment & Normalisation Pipeline |
| POST | `/extraction/cache/refresh` | Enrichment & Normalisation Pipeline |
| POST | `/extraction/gaps` | Enrichment & Normalisation Pipeline |
| POST | `/extraction/enrich` | Enrichment & Normalisation Pipeline |
| POST | `/extraction/resolve-conflicts` | Enrichment & Normalisation Pipeline |
| POST | `/extraction/validate-pre-ui` | HITL & Commit Pipeline |
| GET | `/extraction/validation-status-pre-ui/{final_id}` | HITL & Commit Pipeline |

These endpoints share the `/extraction` router prefix for implementation convenience (they use the same `extraction_repository.py` functions) but are logically owned by their respective downstream pipeline stages.


| Code | Meaning |
|---|---|
| 400 | Mode validation failure; cross-phone IDs detected; no sources available |
| 404 | Phone not found in DB; output_id not found |
| 422 | Pre-extraction validation failed (blocking reasons in response body) |
| 429 | Rate limit exceeded |
| 500 | Extraction, storage, or DB error |

---

## 8. Data Flow Diagram

```
ADMIN TRIGGER (brand + model_name, auto_resolve)
        │
        ▼
┌─────────────────────────────────────────────────────────┐
│ API Layer (extraction.py)                                │
│                                                          │
│  1. _validate_extraction_request()                       │
│  2. fetch_canonical_id_by_brand_model()                  │
│  3. fetch_sources_for_run_phone() [auto]                 │
│     OR validate_source_ids_belong_to_phone() [manual]    │
│  4. run_pre_extraction_validation() → writes new record  │
│  5. create_pipeline_run() → run_id UUID                  │
└────────────────────┬────────────────────────────────────┘
                     │
        ┌────────────┴────────────┐
        │                         │
        ▼                         ▼
┌──────────────┐        ┌─────────────────────────────┐
│    RUN A     │        │           RUN B              │
│              │        │                              │
│ Gate check   │        │ Gate check (once, shared)    │
│ Load examples│        │                              │
│ Detect type  │        │ STAGE 1 (parallel):          │
│ Create run   │        │  For each transcript:        │
│ Assemble     │        │   Skip if candidates exist   │
│ sources      │        │   Fetch transcript (.txt)    │
│ Build ECD    │        │   call_gemini_json()         │
│ call_gemini  │        │   [semaphore(5)]             │
│ _json()      │        │   _parse_experiences()       │
│ build_spec   │        │   → phone_experience_        │
│ _json()      │        │     candidates               │
│ Count fields │        │                              │
│ Store output │        │ STAGE 2 (one call):          │
│              │        │  Fetch ALL candidates        │
│ → spec_      │        │  Build labeled input         │
│   extraction_│        │  call_gemini_json()          │
│   output     │        │  [semaphore(5)]              │
│ → evidence_  │        │  Parse & validate output     │
│   json       │        │  supersede_experiences()     │
└──────────────┘        │  bulk_insert_aggregated_     │
        │               │    experiences()             │
        │               │ → phone_experiences          │
        │               └─────────────────────────────┘
        │                             │
        └─────────────┬───────────────┘
                      │
        ┌─────────────▼───────────────┐
        │ pipeline_runs tracking      │
        │ (fire-and-forget _track())  │
        └─────────────────────────────┘
                      │
                      ▼
        ┌─────────────────────────────┐
        │ Admin UI polls              │
        │ GET /run-status/{run_id}    │
        └─────────────────────────────┘
```

---

## 9. Database Tables (This Pipeline)

All tables are in the `pipeline` schema. Cross-schema references use `mobile_specs.` prefix.

| Table | Purpose |
|---|---|
| `pipeline.url_registry` | Canonical phone registry. One row per phone. `url_registry_id` is the primary identifier throughout the pipeline. |
| `pipeline.raw_scraped_data` | Metadata for scraped markdown files. FK: `url_registry_id`. |
| `pipeline.youtube_raw_transcript_data` | Metadata for processed transcript files. FK: `video_registry_id` → `youtube_video_url_registry`. |
| `pipeline.youtube_channels` | 15 curated channels. Includes `channel_reliability_score` (0.00–1.00). |
| `pipeline.pre_extraction_validation` | Validation records. Multiple per phone, latest is authoritative. `validated_by`: `'admin_manual'` or `'auto_pre_run'`. |
| `pipeline.spec_extraction_runs` | One row per Run A trigger. Tracks status, model, schema version, `raw_transcript_ids` (JSONB array). |
| `pipeline.spec_extraction_output` | Run A output: `partial_json` (JSONB), `evidence_json` (JSONB), null/filled counts. |
| `pipeline.experience_extraction_runs` | One row per Stage 1 transcript. Status, errors. |
| `pipeline.phone_experience_candidates` | Stage 1 output. One row per candidate observation. Keyed by `(url_registry_id, raw_transcript_id)`. |
| `pipeline.experience_aggregation_runs` | One row per Stage 2 call. Tracks input/output counts, status. |
| `pipeline.phone_experiences` | Stage 2 final output. Active rows: `is_superseded=FALSE`. Superseded rows: `is_superseded=TRUE` (audit). |
| `pipeline.pipeline_runs` | Global run tracking. One row per trigger. UUID primary key. Polled by admin UI. |

**Critical constraint on `phone_experiences`:**
Partial unique index: `(url_registry_id, experience_text) WHERE is_superseded=FALSE`.
This prevents exact-text duplicates within the active set (backstop for Stage 1 dedup). All queries on `phone_experiences` MUST include `is_superseded=FALSE`.

---

## 10. Validation Layers

The extraction pipeline enforces one validation layer:

**Pre-Extraction Validation (Layer 0)**
- **Where:** `validation_service.run_pre_extraction_validation()`, called from the API layer before every trigger
- **What:** Source availability, scrape status, YouTube search completion
- **Gate:** `can_proceed=True` required. If false, extraction is blocked with HTTP 422.
- **Defence in depth:** `fetch_latest_validation → can_proceed` also checked inside `run_spec_extraction()` at Step 0.

The downstream enrichment and normalisation pipeline adds further validation layers (Layer 1 Pre-UI Validation, Layer 3 Pre-Commit Validation). Those are covered in the Enrichment & Normalisation System Design document.

---

## 11. Error Handling and Failure Modes

### Run A Failure

**Gate failure:** `ValueError` with `GATE_ERROR_PREFIX` prefix → HTTP 422. No run record created.

**Source assembly failure:** If all sources fail to fetch, `ValueError` raised. Run record is marked `failed`. `failed_source_ids` lists the partial failures.

**Gemini timeout (60s):** `asyncio.TimeoutError` caught, run marked `failed`. Admin can re-trigger.

**Gemini rate limit / transient error:** `_retry_with_backoff()` handles up to 3 retries before propagating as a `failed` run.

**JSON decode failure:** Fallback `_extract_json_object()` attempted. If that fails, run marked `failed` with a clear error message.

### Run B Stage 1 Failure

Per-transcript failures are caught with `return_exceptions=True` in `asyncio.gather()`. Failed transcripts are logged and added to `stage1_failed`. Stage 2 proceeds with whatever candidates are available. If zero candidates are available after Stage 1, a structured failure response is returned without calling Stage 2.

### Run B Stage 2 Failure

Stage 2 failure does NOT touch `phone_experiences` (supersede has not run yet). The aggregation run is marked `failed`. Old active experiences remain intact. The admin can re-trigger Run B.

### DB Write Failure (Update Run as Failed)

If marking a run as `failed` itself fails (DB unavailable), the error is logged separately. The original exception is still re-raised to the API layer. The pipeline never suppresses both errors.

### Tracking Failure

`_track()` swallows all exceptions. A tracking failure never crashes Run A or Run B. The admin may see stale status in the UI but extraction data is unaffected.

---

## 12. Constraints and Operational Notes

### Single-Worker Constraint
`_RUN_B_SEMAPHORE` and `_RUN_B_STORAGE_SEMAPHORE` are process-local Python semaphores. The server **must** run with `--workers 1`. Multiple uvicorn workers would each have their own semaphore instances, bypassing the concurrency cap and causing 429 errors from the Gemini API.

### Signed URL Policy
Supabase Storage signed URLs have a 60-second TTL. They are generated at access time, used once, and discarded. They are **never stored** in any DB table or returned in any API response. All storage access is via `fetch_file_content(path)` which generates a fresh signed URL internally.

### LOOKUP_CACHE Dependency
`run_spec_extraction()` does not depend on `LOOKUP_CACHE` directly — the normaliser uses it. However, `run_pre_commit_validation()` (downstream) does depend on it. If `LOOKUP_CACHE` is empty (server just restarted without cache rebuild), the FK pre-resolution check in Layer 3 is skipped with a WARNING. Use `POST /extraction/cache/refresh` after any server restart to rebuild.

### Schema Version
`extraction_schema_version` is stored on every run record. The default is `'v2'`. If a new schema version is introduced, add an entry to `_EXAMPLES_MODULE_MAP` (Run A) and `_EXAMPLES_MODULE_MAP_B` (Run B) before bumping the default. Fallback to the default version is safe but logged as WARNING.

### LangExtract API Key
`LANGEXTRACT_API_KEY` environment variable has been removed. It must not be present in `.env`. The `LANGEXTRACT_API_KEY` line should be deleted from any `.env` template.

### Production Environment Variables
Required: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `ADMIN_API_KEY`, `FIRECRAWL_API_KEY` (for scraper), `YOUTUBE_DATA_API_KEY`.

### Run B Confidence Floor
`_MIN_CONFIDENCE = 0.50` is applied during Stage 1 `_parse_experiences()`. Stage 2 output rows are assigned a fixed confidence of `0.90` — they have already passed through Stage 2's quality rules, so the raw confidence from Stage 1 is superseded. The pre-commit validation enforces a `0.50` floor on non-superseded `phone_experiences` rows before the DB transaction opens.
```
