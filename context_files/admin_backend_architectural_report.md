# Antigravity Admin Backend — Complete Architectural Handoff Report
### Version: LangExtract Architecture (Phase L7 Final)
### Written for: Incoming Claude instance resuming development

---

## 1. Introduction

### What This Backend Is

The `admin_backend` is the sole data ingestion, extraction, curation, and commit engine for the Antigravity mobile phone comparison platform (India-focused). It is a **FastAPI application** that runs locally (or on a server) and is operated entirely by a human admin through a connected admin UI (called "Jarvis"). It has no user-facing API surface—everything it writes eventually flows to the `mobile_specs` Postgres schema, which the user-facing backend reads from.

### What Problem It Solves

Building an accurate, structured database of mobile phone specifications for the Indian market is extremely hard because:

1. Manufacturer spec pages, GSMArena, and aggregators often disagree on values.
2. Indian market units differ from global/EU specs (charger-in-box, SAR standard, 4G/5G band availability for Jio/Airtel).
3. Real-world performance data (battery life under Indian usage, thermal behavior, camera in varied lighting) does not exist in any spec sheet — only in YouTube reviewer transcripts.
4. FK-resolution, type normalization, and range validation cannot be done by an LLM alone without human audit.

The admin backend solves this by: scraping all sources, mining transcripts from 15 curated Indian YouTube channels, running LangExtract-based extraction, normalizing output, enriching gaps, resolving conflicts, and gatekeeping a human admin before anything is committed to the production database.

### System Philosophy

- **Admin-triggered, never autonomous.** Every pipeline operation is triggered explicitly by the admin. The system never auto-picks or auto-processes records.
- **Strict validation gates.** Three sequential validation layers (pre-UI, human-in-the-loop, pre-commit) prevent malformed data from reaching `mobile_specs`.
- **Deterministic pipelines.** Source priority, concat order, conflict resolution rules, and FK resolution are all rule-based and reproducible. LLMs are used only for what they are reliable at (extracting structured data from unstructured text), not for decisions that require auditability.
- **Immutable audit trail.** Every extraction run, admin override, session, staging resolution, and commit is logged to append-only DB tables. Nothing is ever deleted from audit tables.
- **Write-only to `mobile_specs`.** This backend only writes to the production schema. Reads are the user backend's job (not yet built).
- **Fail loud, fail clean.** Startup validates all configuration and example modules. Mid-run failures mark DB records as `failed` and reset row statuses to retryable states. No silent data corruption.

---

## 2. What You (the Reader) Must Know About Previous System History

**⚠ CRITICAL CONTEXT — Read before everything else.**

The codebase has gone through two major migrations. If you only know the old system, you will be confused. Here is what changed.

### Migration 1: Custom Extraction → LangExtract (Phase L1–L7)

**Old system (deleted):** The extraction pipeline used a custom Gemini JSON wrapper called `extraction_orchestrator.py`. It sent a massive structured prompt to Gemini, asked for a JSON response matching a YAML schema, and manually parsed the response with nested cleaning logic. It also had a separate `experience_orchestrator.py` for Run B. Both were fragile — Gemini would hallucinate structure, keys would drift, and evidence tracking was hand-rolled and unreliable. The files `extraction_orchestrator.py` and `experience_orchestrator.py` **no longer exist** (deleted in Phase L7).

**New system (current):** Both Run A (spec extraction) and Run B (experience extraction) use **LangExtract** (`lx.extract()`), a Google library that:
- Enforces schema via few-shot `ExampleData` objects — the examples *are* the schema.
- Returns character-level `char_interval` grounding on every extraction — every field value can be traced to an exact text span in the source document.
- Uses Gemini's JSON mode internally — no manual JSON parsing.
- Generates annotated JSONL files that can be rendered as evidence-highlight HTML via `lx.visualize()`.

The new orchestrators are `langextract_run_a.py` (Run A) and `langextract_run_b.py` (Run B). They fully replace the old orchestrators and are the sole implementation.

**What Run A is:** Spec extraction. Takes all scraped markdown + one best transcript per phone. Returns `partial_json` (structured spec values) + `evidence_json` (field → source attribution).

**What Run B is:** Experience extraction. Takes all transcripts for a phone (one `lx.extract()` call per transcript, parallel, semaphore-capped at 5). Returns `phone_experiences` rows — subjective reviewer observations with sentiment, confidence, evidence quote, and category.

### Migration 2: Cookies → Residential Proxy (YouTube Transcripts)

**Old system:** `youtube-transcript-api` was configured with a `cookies.txt` file containing YouTube session cookies. This broke constantly because Google bans datacenter IPs and invalidates cookies on rate-limit detection.

**New system:** `youtube_transcript_client.py` uses a **residential proxy** (Decodo/Smartproxy-compatible) with:
- Sticky session support: `{PROXY_USERNAME}-session-{session_id}` username format keeps the same residential IP for one batch.
- Chrome-like browser headers (`_BROWSER_HEADERS`) to mask the python-requests User-Agent that Google actively flags.
- `PROXY_ENABLED` env var toggle — if `false`, the pipeline runs without a proxy (for local dev/testing).
- Session IDs are `uuid4` strings generated per batch at the API layer (`trigger_fetch_transcripts_for_model`). Each new batch call generates a new UUID, rotating the IP.
- The `cookies.txt` file still exists on disk but is NOT used anywhere in the code.

---

## 3. Project Structure

```
raw_pipeline_dev/
├── admin_backend/
│   ├── app/
│   │   ├── main.py                          # FastAPI entry point, startup lifespan
│   │   ├── __init__.py
│   │   │
│   │   ├── api/                             # Route handlers (thin HTTP layer)
│   │   │   ├── __init__.py
│   │   │   ├── admin_lookup.py              # /admin/health, /admin/brands, /admin/models, /admin/sites
│   │   │   ├── approval.py                  # /approval/* — all human review + commit endpoints
│   │   │   ├── extraction.py                # /extraction/* — Run A, Run B, normalise, gaps, enrich, conflicts
│   │   │   ├── inference.py                 # /admin/inference/run-batch — Run C trigger
│   │   │   ├── scraper.py                   # /admin/scrape — Firecrawl trigger
│   │   │   └── youtube.py                   # /admin/youtube/* — search + transcript endpoints
│   │   │
│   │   ├── config/                          # Static configuration (loaded at startup, never per-request)
│   │   │   ├── __init__.py
│   │   │   ├── ecd_disambiguation.yaml      # Disambiguation rules for ECD prompt (loaded by ecd_generator.py)
│   │   │   ├── field_mapping.py             # SCALAR_FK_MAP, ARRAY_FK_MAP, RUN_C_CALCULATED_FIELDS
│   │   │   ├── langextract_examples_run_a_v2.py  # Few-shot ExampleData objects for Run A (current version)
│   │   │   ├── langextract_examples_run_b_v1.py  # Few-shot ExampleData objects for Run B (current version)
│   │   │   └── spec_template.yaml           # Spec schema YAML (used by ECD generator)
│   │   │
│   │   ├── core/                            # Cross-cutting infrastructure
│   │   │   ├── __init__.py
│   │   │   ├── config.py                    # .env loader, PROXY_* vars, validate_config()
│   │   │   ├── constants.py                 # GATE_ERROR_PREFIX shared constant
│   │   │   └── supabase_client.py           # Lazy singleton Supabase client, get_client()
│   │   │
│   │   ├── repositories/                    # DB access layer (all synchronous, wrapped in asyncio.to_thread)
│   │   │   ├── __init__.py
│   │   │   ├── config_repository.py         # get_config_template(), get_lookup_source()
│   │   │   ├── execution_repository.py      # create_execution(), finish_execution() for scrape runs
│   │   │   ├── extraction_repository.py     # All extraction pipeline DB ops (largest repo file)
│   │   │   ├── mobile_specs_repository.py   # All upsert ops into mobile_specs schema at commit time
│   │   │   ├── raw_data_repository.py       # insert_raw_scraped_data()
│   │   │   ├── url_registry_repository.py   # claim_for_scraping(), get_gsmarena_anchor(), status transitions
│   │   │   ├── youtube_channel_repository.py         # get_active_channels()
│   │   │   ├── youtube_execution_repository.py       # Transcript execution log ops
│   │   │   ├── youtube_raw_transcript_repository.py  # insert/get raw transcript data rows
│   │   │   ├── youtube_search_log_repository.py      # create/close search log rows
│   │   │   └── youtube_video_registry_repository.py  # upsert_video(), claim/status ops for videos
│   │   │
│   │   ├── services/                        # Business logic (all the real work happens here)
│   │   │   ├── __init__.py
│   │   │   ├── commit_orchestrator.py       # Phase 10: final_merged_json → mobile_specs upserts
│   │   │   ├── config_resolver.py           # Injects {{URL}}/{{PHONE_ID}} into Firecrawl templates
│   │   │   ├── conflict_resolver.py         # Run A vs enrichment conflict detection + auto-resolution
│   │   │   ├── ecd_generator.py             # Builds the 4-layer prompt ECD, cached by phone type
│   │   │   ├── enrichment_orchestrator.py   # Gemini grounded search to fill missing fields
│   │   │   ├── firecrawl_client.py          # HTTPX wrapper for Firecrawl /scrape API
│   │   │   ├── gap_analyzer.py              # Recursively walks normalized JSON to find null gaps
│   │   │   ├── gemini_client.py             # Direct Gemini API wrapper (grounded search, LLM filter)
│   │   │   ├── inference_engine.py          # Run C: deterministic Python rules, zero LLM cost
│   │   │   ├── langextract_run_a.py         # Run A full orchestrator (LangExtract spec extraction)
│   │   │   ├── langextract_run_b.py         # Run B parallel orchestrator (LangExtract experience extraction)
│   │   │   ├── normalizer.py                # FK resolution, unit stripping, boolean coercion, range checks
│   │   │   ├── scrape_orchestrator.py       # Firecrawl scrape full flow (claim → scrape → upload → DB)
│   │   │   ├── spec_json_builder.py         # Converts flat lx.extractions list → nested partial_json + evidence_json
│   │   │   ├── srt_processor.py             # Strips SRT timestamps/sequence numbers → plain TXT
│   │   │   ├── storage_service.py           # Supabase Storage: upload, fetch, delete files
│   │   │   ├── translation_service.py       # Gemini: Hindi SRT → English plain text
│   │   │   ├── validation_service.py        # All 3 validation layers (pre-extraction, pre-UI, pre-commit)
│   │   │   ├── video_relevance_filter.py    # Token extraction + scoring (Stage 1 uses it; score_video dead code)
│   │   │   ├── youtube_api_client.py        # YouTube Data API v3: search.list + videos.list
│   │   │   ├── youtube_llm_filter.py        # Stage 1 presence check + Stage 2 Gemini LLM semantic filter
│   │   │   ├── youtube_search_orchestrator.py    # Full YouTube search flow per phone
│   │   │   ├── youtube_transcript_client.py      # youtube-transcript-api + residential proxy session
│   │   │   └── youtube_transcript_orchestrator.py # Atomic transcript pipeline per video
│   │   │
│   │   └── utils/
│   │       ├── __init__.py
│   │       ├── image_utils.py               # base64 → WebP via Pillow; extract_screenshots()
│   │       └── path_builder.py              # slugify(), build_storage_paths(), build_youtube_storage_paths(), get_concat_order()
│   │
│   ├── cookies.txt                          # LEGACY ARTIFACT — NOT USED. Proxy replaces cookies.
│   ├── requirements.txt                     # Python dependencies
│   ├── start_backend.bat / .ps1             # Windows startup scripts (uvicorn)
│   └── stop_backend.bat / .ps1              # Windows stop scripts
│
├── context_files/                           # System design + schema documentation
│   ├── extraction_pipeline_system_design.md      # Full extraction pipeline design (Version 4, LangExtract)
│   ├── extraction_pipeline_dev_roadmap.md         # Development task roadmap
│   ├── scraper_system design_document.md          # Scraper design doc
│   ├── scraper_development_roadmap.md
│   ├── youtube_transcript_pipeline_system_design.md
│   ├── youtube_transcript_pipeline_dev_roadmap.md
│   ├── FRONTEND_SYSTEM_DESIGN.md
│   ├── Mobile_schema_SQL_queries.md / .sql        # mobile_specs schema definition
│   ├── Pipeline_schema_SQL_queries.md / .sql      # pipeline schema definition
│   ├── extraction_pipeline_schema_SQL_queries.sql # Extraction-specific pipeline tables
│   ├── extraction_templates_v3.md
│   ├── _table_cols_map.txt                        # Quick-reference column map
│   ├── _junction_cols.txt                         # Junction table column map
│   └── _pipeline_table_cols_map.txt
│
└── project_structure.txt
```

---

## 4. System Design Overview

### Architecture Style

This is a **synchronous-async hybrid pipeline** backed by Supabase Postgres. The FastAPI application is fully async at the HTTP layer. Database calls use `supabase-py`, which is synchronous, and are always wrapped in `asyncio.to_thread()` to prevent blocking the event loop. LangExtract (`lx.extract()`) is also synchronous and is similarly wrapped. The pattern is consistent throughout the codebase.

### Two Schemas, One Backend

All pipeline state lives in the `pipeline` schema. All committed production data lives in `mobile_specs`. The backend writes to both. The user-facing backend reads only from `mobile_specs`. The `pipeline` schema is never exposed to end users.

All DB calls must use `.schema("pipeline")` or `.schema("mobile_specs")` before `.table(...)` — the default schema is `public`. This is enforced by convention throughout the codebase.

### Pipeline Philosophy

**State is tracked in the DB, not in memory.** Every pipeline run creates a DB record first (status=`running`), updates it on completion (status=`completed`) or failure (status=`failed`), and never loses state across server restarts.

**Idempotent upserts.** The commit orchestrator and inference engine use `ON CONFLICT DO UPDATE` semantics everywhere. Re-running the same commit is safe — it produces identical results without creating duplicates.

**Source priority is enforced structurally, not heuristically.** The concatenation order of source documents in `assemble_run_a_input()` is deterministic, and `spec_json_builder.py`'s first-seen-wins merge algorithm means the source at the lowest character offset always wins on conflicting fields. This is not a prompt instruction — it's code.

### Separation of Concerns

| Layer | Responsibility |
|---|---|
| `api/` | HTTP parsing, input validation, response shaping. No business logic. |
| `services/` | All orchestration, external API calls, pipeline logic. |
| `repositories/` | All DB reads and writes. No business logic. Wrap supabase-py calls. |
| `config/` | Static data loaded once at startup. Immutable during a session. |
| `core/` | Cross-cutting: env loading, DB client singleton, shared constants. |
| `utils/` | Pure utility functions with no DB/external dependencies. |

### DB Design Philosophy

- The `pipeline` schema is append-only for audit tables (`scrape_executions`, `youtube_transcript_executions`, `youtube_search_log`, `admin_field_overrides`, `admin_experience_overrides`).
- Status columns (`url_registry.status`, `youtube_video_url_registry.status`) are state machines with explicit valid transitions. Atomic conditional UPDATEs prevent race conditions (e.g., `claim_for_scraping()`, `claim_video_for_fetching()`).
- The `mobile_specs` schema uses `UPSERT ON CONFLICT DO UPDATE` for all tables — re-commits update rows without creating duplicates.
- Lookup tables (prefixed `lookup_`) in `mobile_specs` are pre-seeded and only extended by human admins via the staging queue. They are never written to by the pipeline directly.

---

## 5. High-Level Pipeline Summary

The full pipeline for one phone, from first trigger to user-readable data, has these phases:

**Phase 1 — Ingestion (Parallel)**
- Web scraper: Firecrawl scrapes 2–3 source URLs per phone (OEM official, GSMArena, Smartprix), stores markdown + WebP screenshots in Supabase Storage (`raw_files` bucket).
- YouTube pipeline: Searches 15 curated Indian channels, runs two-stage relevance filter (lexical + Gemini LLM), stores video registry. Then per-video: fetches SRT via residential proxy, translates Hindi if needed, processes to clean TXT, stores in Storage.

**Phase 2 — Pre-Extraction Validation**
- `POST /extraction/validate`: checks all registered URLs were attempted, at least one succeeded, YouTube search was done. Sets `can_proceed` gate.

**Phase 3 — LangExtract Extraction (Parallel)**
- `POST /extraction/run-all` (or separate run-a / run-b):
  - Run A: concatenates scraped markdown + best transcript, calls `lx.extract()` with 4-layer prompt + few-shot examples, builds nested `partial_json` + `evidence_json`.
  - Run B: one `lx.extract()` call per transcript (parallel, semaphore-5), produces `phone_experiences` rows.

**Phase 4 — Normalisation**
- `POST /extraction/normalise`: resolves string FK values to integer PKs via `LOOKUP_CACHE`, strips unit suffixes, coerces booleans, validates numeric ranges, sends unknowns to `lookup_value_staging`.

**Phase 5 — Gap Analysis**
- `POST /extraction/gaps`: walks normalized JSON, logs every null scalar (Type A) and empty array (Type B) to `missing_fields_log`.

**Phase 6 — Enrichment**
- `POST /extraction/enrich`: one Gemini grounded search per missing field; stores candidates with confidence scores in `enrichment_field_candidates`.

**Phase 7 — Conflict Resolution**
- `POST /extraction/resolve-conflicts`: compares Run A values vs enrichment candidates using 4 auto-resolution rules; flags unresolvable conflicts for admin; builds `final_merged_json`.

**Phase 7.5 — Pre-UI Validation**
- `POST /extraction/validate-pre-ui`: Pydantic structural checks before opening admin gate. Hard block on schema violations.

**Phase 8 — Admin Approval Gate (Human)**
- Admin reviews `final_merged_json` in Jarvis UI, resolves flagged conflicts, edits experience entries, resolves staging queue, approves both spec and experiences.

**Phase 9 — Pre-Commit Validation (Layer 3)**
- `POST /approval/validate-pre-commit`: re-runs Pydantic checks on post-edit final_json, FK pre-resolution, re-reads 5-condition gate from live DB.

**Phase 10 — Atomic DB Commit**
- `POST /approval/commit`: writes `final_merged_json` → `mobile_specs` in strict dependency order (19 table upserts). Sets `url_registry.status = 'stored_mainDB'`. Fires Run C asynchronously.

**Phase 11 — Run C Inference (Async, Zero Cost)**
- `run_inference_engine()`: evaluates deterministic Python rules from `pipeline.lookup_inference_rules`, writes `phone_spec_inferences` rows (Jio/Airtel 5G compatibility, battery tier, charger value, etc.).

---

## 6. Migration Explanation

### 6.1 Custom Extraction → LangExtract

**What the old system did:** `extraction_orchestrator.run_spec_extraction()` assembled a prompt by serializing a YAML schema into text, sent it to Gemini via `google-genai`, and asked for a JSON blob matching the schema. Then it manually parsed the JSON, mapped fields, tracked evidence by looking for string matches between extracted values and source content (unreliable), and cleaned nested structures. Same pattern for `experience_orchestrator.py` for Run B.

**Why it failed:**
- Gemini frequently hallucinated structure — wrong key names, wrong nesting depth, merged array items into scalars.
- Evidence tracking was brittle — looking for a value in source text is not the same as knowing *where* Gemini extracted it from.
- Prompt bloat: the JSON schema prompt grew to 11,000+ tokens, consuming context budget and degrading quality.
- No schema enforcement: Gemini could output anything; the code had to handle every possible malformation.

**What LangExtract solves:** `lx.extract()` uses Gemini's controlled generation (JSON mode) with schema derived from the few-shot `ExampleData` objects. The model is constrained to match the attribute structure of the examples. It returns a flat list of `Extraction` objects, each with `char_interval` pointing to the exact character span in the source text it was extracted from. No manual JSON parsing. No manual evidence tracking.

**How Run A works internally:**
1. `assemble_run_a_input()` concatenates all source files in priority order with section headers (`--- SOURCE: gsmarena (raw_id=N) ---`).
2. `_build_run_a_prompt()` assembles the 4-layer prompt (base task + ECD + reduced YAML rules + phone-type rules).
3. `lx.extract(combined_content, prompt_description=prompt, examples=RUN_A_EXAMPLES, model_id="gemini-2.5-flash", extraction_passes=1, max_workers=10, max_char_buffer=25000)` runs in `asyncio.to_thread()`.
4. `_build_source_section_offsets()` maps `char_interval` positions to the correct `raw_id` (OEM vs GSMArena vs transcript) by finding section headers via regex anchored to line-start.
5. `spec_json_builder.build_spec_json()` converts the flat `Extraction` list to nested `partial_json` + `evidence_json` using first-seen-wins merge, sorted by char_interval start position (lower position = higher priority source).
6. JSONL is uploaded to Supabase Storage for on-demand visualization via `lx.visualize()`.

**How Run B works internally:**
1. `run_experience_extraction_batch()` fires one `_run_single_transcript()` coroutine per transcript ID, all via `asyncio.gather(return_exceptions=True)`.
2. Each coroutine acquires `_RUN_B_SEMAPHORE` (cap 5) before calling `lx.extract()`.
3. `_parse_lx_experiences()` filters by confidence ≥ 0.50, normalizes category strings, deduplicates on `experience_text`.
4. Results bulk-inserted to `pipeline.phone_experiences` with proper `category_id` FK.
5. Run B is append-only — re-running adds new rows without modifying existing approved data.

### 6.2 Cookies → Residential Proxy

**Why cookies failed:** The `youtube-transcript-api` library makes HTTP requests to YouTube's transcript endpoints. When originating from a datacenter IP (a cloud server or even a home server without residential IP characteristics), YouTube returns 429 Too Many Requests or simply refuses the connection. Session cookies helped temporarily but Google invalidates them aggressively and the `cookies.txt` file expired constantly.

**How the proxy system works:**

The `_build_session()` function in `youtube_transcript_client.py` constructs a `requests.Session` with:

1. **Browser headers** (`_BROWSER_HEADERS`): User-Agent mimics Chrome 123 on Windows 10. Accept-Language set to `en-US`. This masks the python-requests User-Agent that Google's anti-bot systems flag.
2. **Proxy injection** (when `PROXY_ENABLED=true`): The session proxy URL is constructed as:
   ```
   http://{PROXY_USERNAME}-session-{proxy_session_id}:{PROXY_PASSWORD}@{PROXY_HOST}:{PROXY_PORT}
   ```
   The `-session-{id}` suffix is the Decodo/Smartproxy sticky session format. All requests made with the same session ID use the same residential IP.
3. **Session ID rotation**: The `proxy_session_id` is a `uuid4` string generated once per batch in `trigger_fetch_transcripts_for_model()`. All videos in one batch call share the same session ID (same residential IP). When the next batch call is made, a new UUID is generated, rotating to a different IP.

**What `fetch_transcript_srt()` does:**
1. Builds a `requests.Session` via `_build_session()`.
2. Creates `YouTubeTranscriptApi(http_client=session)` — injecting the proxy-enabled session.
3. Calls `transcript_list.find_manually_created_transcript(language_priority)` first. If not found, falls back to `find_generated_transcript(language_priority)`.
4. Language priority is `['en', 'hi']` for English/mixed channels, `['hi', 'en']` for Hindi channels.
5. Returns `(srt_content, language_code, is_auto_generated)`.

---

## 7. Current System State

### Completed

- **Full scraper pipeline** (Phase 1–9 of scraper roadmap): Firecrawl integration, Pixel config injection, 409 concurrency guard, status state machine, WebP screenshot assembly, Storage upload, execution logging.
- **Full YouTube search pipeline**: YouTube Data API v3 search, two-stage filter (Stage 1 presence check + Stage 2 Gemini LLM), connectivity prioritization, video upsert.
- **Full YouTube transcript pipeline** (atomic): SRT fetch via residential proxy, Hindi translation via Gemini, SRT processing to TXT, all Storage uploads, execution logging, video status state machine.
- **Batch transcript fetcher** (`/youtube/fetch-transcripts-for-model`): processes all videos for a phone sequentially with jitter-based throttling and shared proxy session ID.
- **Run A — LangExtract spec extraction**: 4-layer prompt, ECD generation, source concatenation with priority ordering, `spec_json_builder` nested JSON construction, JSONL upload, evidence attribution via `char_interval`.
- **Run B — LangExtract experience extraction**: parallel per-transcript, semaphore-capped, confidence filter, category normalization, dedup, JSONL upload.
- **Auto-resolve mode** for Run A, Run B, and Run All: `auto_resolve=true` resolves all IDs from brand + model_name.
- **Phase 4 Normalisation**: full `LOOKUP_CACHE`, FK resolution with Levenshtein fuzzy match, unit stripping, boolean coercion, range constraints, staging queue for unknowns.
- **Phase 5 Gap Analysis**: Type A (scalar) and Type B (junction array) missing field detection.
- **Phase 6 Enrichment**: Gemini grounded search per gap, confidence adjustment, auto-selection rules, chipset deduplication.
- **Phase 7 Conflict Resolution**: fill pass, concordance detection, 4 auto-resolution rules, `final_merged_json` assembly.
- **Phase 7.5 Pre-UI Validation** (Layer 1): Pydantic structural + type checks.
- **Phase 8 Admin Approval Gate**: full approval router with API key auth, spec override, conflict resolve, experience edit/suppress, staging queue, session management.
- **Phase 9 Pre-Commit Validation** (Layer 3): Pydantic re-check on post-edit data, FK pre-resolution, live 5-condition gate re-read.
- **Phase 10 DB Commit**: 19-table upsert sequence, `video_capabilities` strip, idempotent saga pattern, Run C async fire.
- **Phase 11 Run C Inference Engine**: 7 rule handlers (Jio 5G, Airtel 5G, battery endurance, charger-in-box, hybrid SIM, multimedia quality, aperture low-light), per-rule timeout, audit row.
- **LangExtract visualization** (`GET /approval/visualization/{run_type}/{run_id}`): JSONL fetched from Storage, rendered via `lx.visualize()`, returned as `text/html`.
- **Startup validation sequence**: `validate_config()` → `pre_warm_ecd()` → `build_lookup_cache()` → `lx.visualize` check → example module validation.
- **Rate limiting** (`slowapi`): `/extraction/run-a` and `/run-b` at 10/min; `/extraction/run-all` at 5/min.

### Partially Implemented

- **Staging queue resolution** (`POST /approval/staging/resolve`): Updates staging row status and counter on `final_merged_json`. The full atomic `jsonb_set` patch on both `normalized_spec_json` and `final_merged_json` described in the roadmap is marked as a Phase 10 task and not fully implemented — only the counter decrement and status update are done.
- **Source file proxy** (`GET /approval/source-file/{type}/{id}`): Returns a stub response. Full signed-URL proxy for showing raw source files in the admin UI is not yet implemented.
- **Vector pipeline readiness** endpoint (`GET /pipeline/embedding-payload/{url_registry_id}`): Referenced in the system design document but not present in current API files.
- **Inference rule coverage**: 7 rules are implemented. The DB may contain additional active rules that have no registered Python handler — these are skipped with a WARNING log (see `_validate_active_rules_vs_handlers()`).

### Not Implemented

- **User backend** (separate project): The user-facing API that reads from `mobile_specs` for phone comparison, search, and recommendations.
- **KNN / vector similarity layer**: Embedding generation, vector DB, and semantic search pipeline.
- **Scheduled search/fetch automation**: `triggered_by='scheduled'` is a valid DB enum value but no scheduler exists yet.
- **Playwright fallback**: Mentioned in scraper design doc as an ad-hoc tab in the UI. No backend implementation.
- **ECD cache refresh endpoint** (`POST /admin/ecd/refresh`): Referenced in system design but not present in current API files.
- **Run A v1 examples** (`langextract_examples_run_a_v1.py`): Referenced in `_EXAMPLES_MODULE_MAP` but the module doesn't appear to exist (only v2 is present). This would cause a fallback to v2 if `schema_version='v1'` is passed.

### Known Issues

- **Staging resolution is incomplete** (see "Partially Implemented" above): If an admin resolves a staging entry with `inserted_new` or `mapped_to_existing`, the actual FK value is not back-propagated into `normalized_spec_json` or `final_merged_json`. The counter decrements but the data remains NULL. This means staging-resolved fields remain NULL at commit time and end up in `unresolved_fields`.
- **`lx.visualize` API contract**: At startup, the code verifies `lx.visualize` is callable. If the LangExtract version changes and `visualize` is removed/renamed, the server refuses to start. This is intentional fail-fast behavior but requires pinning the `langextract` version in `requirements.txt` (currently unpinned).
- **`youtube-transcript-api` version pinned at 1.2.4**: `requirements.txt` pins `youtube-transcript-api==1.2.4`. Newer versions may change the API. Do not upgrade without testing.
- **Run A `v1` example module missing**: `_EXAMPLES_MODULE_MAP` in `langextract_run_a.py` maps `"v1"` to `"app.config.langextract_examples_run_a_v1"` but this file is not present. If any caller passes `schema_version="v1"`, the fallback to `v2` triggers a warning but doesn't fail — this is acceptable but a code smell.
- **`LOOKUP_CACHE` empty guard**: If `build_lookup_cache()` fails at startup (e.g. DB connectivity issue), `run_normalisation()` raises `RuntimeError`. There is no retry mechanism — a server restart is required.

### Technical Debt

- `video_relevance_filter.py` contains dead code: `score_video()`, `filter_videos()`, `RELEVANCE_THRESHOLD`, `_match_weak_token()`, `_match_weak_intruder()`. These are preserved because the debug endpoint `POST /admin/youtube/debug/score-video` uses `score_video()` diagnostically. If the debug endpoint is removed, this dead code should be cleaned up.
- `cookies.txt` sits on disk and serves no purpose. It is not read by any code. It should be deleted or moved to a clearly-labeled legacy directory.
- `_copy_if_present()` in `commit_orchestrator.py` has documented "never clear" behavior: if a field is `None` in `final_json`, it does not overwrite the existing DB value. This means an explicit admin `null` override cannot be committed without a direct SQL update. This is documented as intentional v1 policy but needs a "force_null" path in a future version.
- The `requirements.txt` does not pin most dependency versions (only `youtube-transcript-api==1.2.4` and `pydantic>=2.0` are pinned). Production deployment should pin all versions.

---

## 8. Full Data Flow

### Trigger → DB Commit (Step-by-Step)

```
SCRAPE PIPELINE
═══════════════
Admin → POST /admin/scrape {brand, model_name, site_name}
  → scraper.py: validate request, call run_scrape()
  → scrape_orchestrator.run_scrape():
      1. url_registry_repository.get_url_registry_row()      → gets url, scrape_identifier
      2. url_registry_repository.claim_for_scraping()        → atomic UPDATE WHERE status != 'currently_scraping'
         If 409: raise HTTPException(409) — caller re-raises
      3. config_repository.get_lookup_source()               → gets template_id
      4. config_repository.get_config_template()             → gets config_template JSONB
      5. execution_repository.create_execution()             → INSERT scrape_executions
      6. config_resolver.resolve_config()                    → inject {{URL}}/{{PHONE_ID}} into template
      7. firecrawl_client.scrape_with_firecrawl()           → POST api.firecrawl.dev/v1/scrape
      8. firecrawl_client.validate_firecrawl_response()     → check success + structure
      9. image_utils.extract_screenshots()                  → parse base64 from actions.screenshots
      10. image_utils.assemble_screenshot() × N             → base64 → WebP bytes via Pillow
      11. path_builder.build_storage_paths()                → generate deterministic Storage paths
      12. storage_service.upload_file() × 3                 → upload .md + 2× .webp to raw_files bucket
      13. raw_data_repository.insert_raw_scraped_data()     → INSERT pipeline.raw_scraped_data
      14. execution_repository.finish_execution()           → UPDATE scrape_executions set success=True
      15. url_registry_repository.set_status_scraped_raw()  → UPDATE url_registry.status='scraped_raw'
  On failure: delete uploaded files, finish_execution(success=False), set_status_not_scraped()

YOUTUBE SEARCH PIPELINE
═══════════════════════
Admin → POST /admin/youtube/search {brand, model_name, triggered_by}
  → youtube.py: validate triggered_by, call run_youtube_search()
  → youtube_search_orchestrator.run_youtube_search():
      1. url_registry_repository.get_gsmarena_anchor()      → resolve canonical phone identity
      2. youtube_search_log_repository.create_search_log()  → INSERT youtube_search_log
      3. youtube_channel_repository.get_active_channels()   → fetch all active channels
      4. video_relevance_filter.extract_search_tokens()     → pre-compute tokens + connectivity
      5. url_registry_repository.check_connectivity_variants() → has_4g, has_5g flags
      6. For each channel:
         a. youtube_api_client.search_videos_for_channel()  → YouTube search.list API
         b. youtube_api_client.fetch_video_descriptions()   → YouTube videos.list API (batched)
         c. youtube_llm_filter.stage1_prefilter()          → presence check (no API cost)
         d. youtube_llm_filter.llm_filter_videos()         → Gemini 2.5 Flash Lite per video (parallel)
         e. prioritize_by_connectivity()                   → reorder by 4G/5G match
      7. youtube_video_registry_repository.upsert_video() × N → ON CONFLICT DO NOTHING
      8. youtube_search_log_repository.close_search_log()  → UPDATE with status, counts
      9. youtube_search_log_repository.update_url_registry_search_denorm() → UPDATE denorm cols

TRANSCRIPT PIPELINE
═══════════════════
Admin → POST /admin/youtube/fetch-transcript {video_registry_id}
  → youtube.py: call run_transcript_pipeline()
  → youtube_transcript_orchestrator.run_transcript_pipeline():
      1. youtube_video_registry_repository.get_video_row()        → fetch video + channel info
      2. youtube_video_registry_repository.get_phone_info_for_video() → get brand, model_name
      3. path_builder.build_youtube_storage_paths()               → build SRT/TXT paths
      4. youtube_video_registry_repository.claim_video_for_fetching() → atomic UPDATE
      5. storage_service.delete_file(processed_path)             → pre-emptive cleanup
      6. storage_service.delete_file(translated_path)            → pre-emptive cleanup
      7. youtube_execution_repository.create_transcript_execution()
      8. youtube_transcript_client.fetch_transcript_srt()        → SRT via proxy + youtube-transcript-api
      9. storage_service.upload_file(srt_path)                   → SRT is now immutable
      10. If language != 'en': translation_service.translate_to_english() → Gemini
          storage_service.upload_file(translated_path)
      11. srt_processor.process_srt_to_txt()                     → strip timestamps
      12. storage_service.upload_file(processed_path)
      13. youtube_raw_transcript_repository.insert_raw_transcript_data()
      14. youtube_execution_repository.finish_transcript_execution()
      15. youtube_video_registry_repository.set_video_fetched_raw()

EXTRACTION PIPELINE
═══════════════════
Admin → POST /extraction/validate {canonical_url_id}
  → validation_service.run_pre_extraction_validation()
  → INSERT pipeline.pre_extraction_validation, return can_proceed=True/False

Admin → POST /extraction/run-all {auto_resolve:true, brand, model_name}
  (or run-a / run-b separately)
  → extraction.py:
      1. _validate_extraction_request() — mode consistency check
      2. extraction_repository.fetch_canonical_id_by_brand_model() → url_registry_id
      3. extraction_repository.fetch_sources_for_run_phone() → raw_source_ids, best_transcript_id, all transcript_ids
      4. get_validation_status() → single gate check (can_proceed must be True)
      5. asyncio.gather(run_spec_extraction_lx(), run_experience_extraction_batch())

  Run A → langextract_run_a.run_spec_extraction_lx():
      1. fetch_latest_validation() → gate check
      2. _load_run_a_examples() → importlib + lru_cache
      3. insert_extraction_run() → INSERT spec_extraction_runs (status='running')
      4. assemble_run_a_input() → fetch_raw_source_rows(), fetch_transcript_row()
                                  fetch_file_content() × N from Storage
                                  concatenate with section headers
      5. _build_source_section_offsets() → regex map of section positions
      6. _build_run_a_prompt() → build_ecd() + layers
      7. asyncio.wait_for(asyncio.to_thread(lx.extract, ...), timeout=300)
      8. spec_json_builder.build_spec_json() → partial_json + evidence_json
      9. _store_run_a_jsonl() → lx.io.save_annotated_documents → Storage upload (non-fatal)
      10. insert_extraction_output() → INSERT spec_extraction_output
      11. update_extraction_run(status='completed') + update_spec_run_jsonl_path()

  Run B → langextract_run_b.run_experience_extraction_batch():
      1. fetch_latest_validation() → single gate check
      2. asyncio.gather(*[_run_single_transcript(tid) for tid in raw_transcript_ids])
      Each _run_single_transcript():
          a. _load_run_b_examples() → importlib + lru_cache
          b. insert_experience_run() → INSERT experience_extraction_runs
          c. fetch_transcript_row() → get processed_transcript_path
          d. [async with _RUN_B_SEMAPHORE]: fetch_file_content() → truncate at 120k chars
          e. [async with _RUN_B_SEMAPHORE]: asyncio.wait_for(asyncio.to_thread(lx.extract, ...), 300)
          f. _parse_lx_experiences() → confidence filter + category normalise + dedup
          g. _store_run_b_jsonl() → Storage upload (non-fatal)
          h. fetch_experience_category_map() → category_id FK resolution
          i. bulk_insert_phone_experiences()
          j. update_experience_run(completed) + update_exp_run_jsonl_path()

Admin → POST /extraction/normalise {output_id}
  → normalizer.run_normalisation():
      LOOKUP_CACHE (in-memory) → insert_normalisation_run
      deep-copy partial_json → _resolve_scalar_fks() → _resolve_array_fks()
      → _walk_and_strip_units() → _walk_and_coerce_booleans() → _validate_ranges()
      → upsert_normalized_spec() → INSERT pipeline.normalized_spec_json
      → update_normalisation_run(completed)
      (unknowns: insert_lookup_value_staging for human review)

Admin → POST /extraction/gaps {normalized_id}
  → gap_analyzer.detect_missing_fields()
  → INSERT pipeline.missing_fields_log rows (Type A + Type B)

Admin → POST /extraction/enrich {normalized_id, brand, model}
  → enrichment_orchestrator.run_enrichment()
  → one Gemini grounded search per gap → INSERT enrichment_field_candidates
  → auto-select where confidence rules allow

Admin → POST /extraction/resolve-conflicts {normalized_id, enrichment_run_id}
  → conflict_resolver.detect_and_resolve_conflicts()
  → conflict_resolver.build_final_merged_json()
  → INSERT/UPDATE pipeline.final_merged_json

Admin → POST /extraction/validate-pre-ui {final_id, url_registry_id, normalized_id}
  → validation_service.run_pre_ui_validation()

[Admin UI Review — Jarvis]
POST /approval/session/start → INSERT admin_review_sessions
POST /approval/spec/override → INSERT admin_field_overrides + UPDATE final_json blob
POST /approval/resolve-conflict → UPDATE merge_conflict_log + patch final_json
POST /approval/experience/edit → INSERT admin_experience_overrides + UPDATE phone_experiences
POST /approval/experience/suppress → UPDATE is_suppressed=TRUE
POST /approval/experiences/approve → UPDATE experience_human_approved + entries_reviewed = TRUE
POST /approval/spec/approve → UPDATE spec_human_approved = TRUE
POST /approval/staging/resolve × N → UPDATE lookup_value_staging status + decrement counter
POST /approval/session/close → UPDATE admin_review_sessions

Admin → POST /approval/validate-pre-commit {final_id}
  → validation_service.run_pre_commit_validation()
  → Pydantic re-check + FK pre-resolution + live 5-condition gate re-read
  → INSERT commit_validation_runs

Admin → POST /approval/commit {final_id}
  → commit_orchestrator.run_db_commit():
      1. run_pre_commit_validation() → gate check
      2. insert_commit_run() → INSERT pipeline.db_commit_runs (status='running')
      3–20. Upsert 19 tables in dependency order (brands → chipsets → phones → variants
             → displays → body → charging → audio → sensors → connectivity → network
             → camera_overview → camera_lenses → os_security → certifications
             → ai_capabilities → extra_features → box_contents → phone_experiences)
      21. mark_url_registry_stored() → url_registry.status = 'stored_mainDB'
      22. update_commit_run(completed)
      23. asyncio.create_task(run_inference_engine()) → fires Run C async

Run C (async) → inference_engine.run_inference_engine():
  → fetch_active_inference_rules() → evaluate each via _RULE_HANDLERS
  → upsert_phone_spec_inference() × N → INSERT pipeline.phone_spec_inferences
  → update_inference_run(completed)
```

---

## 9. Scraper Pipeline

### `api/scraper.py`

**`trigger_scrape(body: ScrapeRequest) → dict`**
- Inputs: `{brand: str, model_name: str, site_name: str}`
- Calls `run_scrape()`, maps `success=False` to HTTP 500, passes 409 through unchanged.
- Returns `{success, execution_id, message}`.

### `services/scrape_orchestrator.py`

**`run_scrape(brand, model_name, site_name) → dict`**
- The full scrape flow. Implements all 15 steps in the data flow above.
- Failure invariants: `execution_id`, `url_id`, `claimed` initialized to `None`/`False` before try. Inner try cleans up orphan Storage files. Outer except resets status only if `claimed=True`. 409 re-raises directly without status reset.
- Side effects: INSERT scrape_executions, INSERT raw_scraped_data, 3× Storage uploads, UPDATE url_registry.status.

### `services/firecrawl_client.py`

**`scrape_with_firecrawl(resolved_config: dict) → dict`**
- HTTPX POST to `https://api.firecrawl.dev/v1/scrape` with `Authorization: Bearer {FIRECRAWL_API_KEY}`.
- Returns parsed JSON response body.

**`validate_firecrawl_response(response, template_name)`**
- Checks `response.get("success") == True` and `response.get("data", {}).get("markdown")` is non-empty.
- Raises `ValueError` on validation failure — triggers outer except in `run_scrape`.

### `services/config_resolver.py`

**`resolve_config(template_jsonb, site_name, url, scrape_identifier)`**
- `json.dumps(template_jsonb)` → replace placeholder string → `json.loads()`.
- `google_pixel_newer` → replace `{{PHONE_ID}}` with `scrape_identifier`.
- `google_pixel_older` → replace `{{PHONE_NAME}}` with `scrape_identifier`.
- All others → replace `{{URL}}` with `url`.

### `utils/image_utils.py`

**`extract_screenshots(response, template_name) → {before: ..., after: ...}`**
- Reads `response["data"]["actions"]["screenshots"]` for templates with action-based screenshots.
- Falls back to `response["data"]["screenshot"]` for `simple_config_template`.
- Returns dict with optional `{data: bytes, mime_type: str}` for before/after.

**`assemble_screenshot(base64_string) → bytes`**
- Strips `data:...;base64,` prefix if present.
- Decodes base64 → PIL.Image.open → save as WEBP quality=85 → returns bytes.

### `utils/path_builder.py`

**`build_storage_paths(brand, model_name, site_name) → dict`**
- Returns `{markdown_path, screenshot_before_path, screenshot_after_path}`.
- Pattern: `{brand_slug}/{model_slug}/{SiteName}/{brand_slug}-{model_slug}-{short_code}-{timestamp}.md`
- `site_name` → folder: `official/` for OEM, `GSMarena/` for gsmarena, `Smartprix/` for smartprix.

**`slugify(text) → str`**
- Lowercases, replaces non-alphanumeric with hyphens, collapses consecutive hyphens, strips leading/trailing hyphens.

**`get_concat_order(site_name) → int`**
- Returns integer sort key for source concatenation order in Run A.
- `official/*` → 0, `gsmarena` → 1, `smartprix` → 2, `devicespecifications` → 3, others → 5, `transcript` → 99.

---

## 10. YouTube Transcript Pipeline

### `api/youtube.py`

**Key endpoints:**
- `POST /admin/youtube/search` → validates `triggered_by`, calls `run_youtube_search()`.
- `POST /admin/youtube/fetch-transcript` → single video, calls `run_transcript_pipeline()`.
- `POST /admin/youtube/fetch-transcripts-for-model` → all videos for a phone, sequential with jitter throttle. Generates one `batch_session_id = str(uuid4())` for the entire batch — all videos share the same residential IP.
- `GET /admin/youtube/videos` → resolves GSMArena anchor, calls `get_videos_for_phone()`, adds `badge_color`.
- `GET /admin/youtube/transcript/{video_registry_id}/srt` → generates Supabase Storage signed URL for SRT file.
- `POST /admin/youtube/debug/score-video` → diagnostic only. Runs Stage 1 + `score_video()` without upserting. `scorer_score` is informational only, NOT used in the live pipeline.

### `services/youtube_search_orchestrator.py`

**`run_youtube_search(brand, model_name, triggered_by) → dict`**
- Full search flow. Resolves GSMArena anchor, opens search log, iterates all active channels.
- For each channel: `search_videos_for_channel()` → `fetch_video_descriptions()` → `stage1_prefilter()` → `llm_filter_videos()` → `prioritize_by_connectivity()`.
- Channel failures are caught and counted — one broken channel does not abort the run.
- Upserts all surviving videos with `ON CONFLICT DO NOTHING`.
- Closes search log with `success_zero`, `success_with_results`, or `failed`.
- `search_status = 'failed'` only if ALL channels failed. Zero results from all channels = `success_zero` (valid, not failure).

**`prioritize_by_connectivity(videos, descriptions, target_connectivity, has_4g, has_5g) → list`**
- Only runs when both 4G and 5G variants exist in the registry.
- Uses `re.search(r'\b5\s+g\b', normalized_text)` — note the space: `_normalize_text("5g")` expands to `"5 g"`.
- Preferred (matching connectivity) go first. If no preferred, returns original order.

### `services/youtube_llm_filter.py`

**`stage1_prefilter(videos, descriptions, brand, model_name) → list`**
- Pure presence check. Rejects videos where combined title+description does not contain BOTH a brand alias AND the primary numeric token.
- Uses `_BRAND_ALIASES` dict (includes `"iphone"` for Apple, `"pixel"` for Google — these are brand identifiers here, not series tokens as they are in the scoring system).
- For number-free models (iPhone Air, Pixel Fold): checks for `_NUMBER_FREE_IDENTIFIERS` (`air`, `signature`, `fold`, `master`, `nex`, `one`).
- No API cost. Never raises.

**`llm_filter_videos(videos, descriptions, brand, model_name) → list`**
- Gemini 2.5 Flash Lite, temperature=0.0, response_mime_type=application/json.
- One call per video, all parallel via `asyncio.gather(return_exceptions=True)`.
- Five classification rules: Primary Subject, Description Pollution, Variant Precision, Comparison, Uncertainty.
- Fails OPEN: any API error returns `is_relevant=True, confidence=low` — infrastructure errors never silently drop valid videos.

### `services/youtube_transcript_client.py`

**`fetch_transcript_srt(yt_video_id, language_priority, proxy_session_id) → (srt, lang, is_auto)`**
- `_build_session()`: constructs `requests.Session` with `_BROWSER_HEADERS` + optional proxy.
- Proxy URL format: `{PROXY_SCHEME}://{PROXY_USERNAME}-session-{proxy_session_id}:{PROXY_PASSWORD}@{PROXY_HOST}:{PROXY_PORT}`.
- If `PROXY_ENABLED=false` or missing config, falls back to plain session (no proxy).
- Tries manual transcripts first (`find_manually_created_transcript(language_priority)`), then auto-generated (`find_generated_transcript(language_priority)`).
- Terminal failures: `NoTranscriptFound`, `TranscriptsDisabled`, `VideoUnavailable`.
- Retryable failures: all other exceptions.
- ALL sync calls wrapped in `asyncio.to_thread(_fetch_sync)`.

### `services/youtube_transcript_orchestrator.py`

**`run_transcript_pipeline(video_registry_id, proxy_session_id) → dict`**
- 8-variable initialization guard before try block — see code comments on each variable's purpose.
- SRT immutability: once `srt_uploaded = True`, the SRT is NEVER deleted, even on all downstream failures. Only derivative files (processed.txt, translated.txt) are cleaned up.
- Content failures → `set_video_failed()` (terminal, not retried).
- Infrastructure failures → `set_video_not_fetched()` (retryable).
- 409 re-raises directly without any status reset.

---

## 11. Extraction Pipeline (LangExtract ETL)

### `api/extraction.py`

All extraction endpoints use `ExtractionRequest` with the `auto_resolve` toggle:
- `auto_resolve=True` + `brand` + `model_name` → resolves all IDs internally.
- `auto_resolve=False` + explicit IDs → caller provides IDs directly.
- Modes are mutually exclusive — combining them returns HTTP 400.

**`POST /extraction/run-a`** → Rate-limited 10/min. Calls `run_spec_extraction_lx()`.
**`POST /extraction/run-b`** → Rate-limited 10/min. Calls `run_experience_extraction_batch()`.
**`POST /extraction/run-all`** → Rate-limited 5/min. Single gate check before `asyncio.gather(run_a_coro, run_b_coro)`. Gate failure produces one HTTP 422.
**`POST /extraction/normalise`** → Calls `run_normalisation()`.
**`POST /extraction/cache/refresh`** → Forces full `LOOKUP_CACHE` rebuild.
**`POST /extraction/gaps`** → Calls `detect_missing_fields()`.
**`POST /extraction/enrich`** → Calls `run_enrichment()`.
**`POST /extraction/resolve-conflicts`** → Calls `detect_and_resolve_conflicts()` + `build_final_merged_json()`.
**`POST /extraction/validate-pre-ui`** → Calls `run_pre_ui_validation()`.
**`GET /extraction/validation-status-pre-ui/{final_id}`** → Returns latest pre-UI validation result.

### `services/langextract_run_a.py`

**`run_spec_extraction_lx(url_registry_id, raw_source_ids, raw_transcript_id, brand, model_name, schema_version)`**
- Gate check BEFORE creating run record — prevents stale `running` records on blocked phones.
- DB record → assemble → prompt → extract → build JSON → store JSONL → insert output → mark complete.
- JSONL upload failure is non-fatal: run completes, `jsonl_path=NULL`, visualization shows "not available."
- On any exception: marks run as `failed` with error message, then re-raises.

**`assemble_run_a_input(raw_source_ids, raw_transcript_id, brand)`**
- Fetches all source rows, sorts by `get_concat_order(site_name)`.
- Duplicate `site_name` guard: raises `ValueError` if two raw rows share the same site (A11 fix).
- For transcripts: always uses `processed_transcript_path` (never `translated_transcript_path` — the processed path already contains the translated content after the SRT processing step).
- Returns `(combined_content, file_map, failed_source_ids)`.

**`_build_source_section_offsets(combined_content, file_map) → dict`**
- Builds `{site_name: (start_char, end_char)}` using regex anchored to line-start.
- This enables `spec_json_builder` to attribute each `char_interval` to the correct `raw_id`.

**`_build_run_a_prompt(brand, model_name, has_transcript) → str`**
- Layer 1: `_LAYER_1_BASE_TASK` (~150 chars, invariant).
- Layer 2: `build_ecd(phone_type, has_transcript)` (~3,000–5,000 chars, dynamic, cached).
- Layer 3: `_LAYER_3_REDUCED_YAML_RULES` (~600 chars, static): covers camera, AI, cellular, lookup values, storage units, SAR, charger-in-box.
- Layer 4: `_LAYER_4_FOLDABLE_RULES` or `_LAYER_4_STANDARD_RULES` (~300 chars, per phone type).

**`_detect_phone_type(brand, model_name) → str`**
- Checks lowercase model name for flip/razr keywords → FLIPPABLE, fold/find-n keywords → FOLDABLE, else → STANDARD.

**Four-layer LangExtract call parameters:**
```python
lx.extract(
    combined_content,
    prompt_description=prompt,
    examples=RUN_A_EXAMPLES,
    model_id="gemini-2.5-flash",
    extraction_passes=1,
    max_workers=10,
    max_char_buffer=25000,
)
```
Wrapped in `asyncio.wait_for(..., timeout=300)`.

### `services/langextract_run_b.py`

**`run_experience_extraction_batch(url_registry_id, raw_transcript_ids, brand, model_name, schema_version)`**
- Single gate check before launching all tasks.
- `asyncio.gather(*[_run_single_transcript(tid) for tid in raw_transcript_ids], return_exceptions=True)`.
- Returns `list[dict | Exception]` — callers must check `isinstance(r, Exception)`.

**`_run_single_transcript(url_registry_id, raw_transcript_id, brand, model_name, schema_version)`**
- Acquires `_RUN_B_SEMAPHORE` only around the `fetch_file_content()` + `lx.extract()` calls, NOT around DB ops.
- Truncates transcript at `_MAX_TRANSCRIPT_CHARS = 120,000` chars before passing to LangExtract.
- `_parse_lx_experiences()`: confidence filter → category normalise via `_CATEGORY_NORMALISE` dict (lowercase map avoids `.title()` bug) → dedup by `experience_text.lower().strip()`.
- B4 fix: `"In the Box"` normalizes correctly from the lowercased map. `.title()` would produce `"In The Box"` (wrong).
- B7 fix: empty `evidence_quote` stored as NULL.
- Category fallback: unknown category → `"Overall"`.

**`RUN_B_PROMPT`**: Multi-rule extraction prompt. Key rules: extract subjective observations only, assign exactly one category from 16 valid options, write `experience_text` as third-person present tense what-a-user-would-search, require verbatim `evidence_quote`, confidence 0.00–1.00.

### `services/spec_json_builder.py`

**`build_spec_json(extractions, source_text, raw_source_ids, raw_transcript_id, source_section_offsets, raw_source_ids_by_site, url_registry_id) → (partial_json, evidence_json)`**

The critical function that converts the flat `lx_result.extractions` list into the nested structure expected by the pipeline:

1. Sort extractions by `char_interval.start_pos` ascending. None values sort to end. This enforces source priority structurally: OEM content (chars 0–N) wins over GSMArena (chars N+1–M) on any conflicting field.
2. Single-entity sections (chipset, body, charging, etc.): first-seen-wins per attribute key.
3. Indexed array sections (variants, displays, camera_lenses): group by numeric index attribute, first-seen-wins per `(index, attribute_key)` pair.
4. Append-all sections: `extra_feature` deduplicated by `feature_name`; `in_the_box_item` produces `{item_name, item_specification, quantity}` dicts.
5. Strip Run C calculated fields: `displays[*].ppi`, `camera_lenses[*].sensor_size_decimal`.

Evidence JSON format per field:
```json
{
  "displays[0].panel_type": {
    "evidence_text": "...",
    "source_type": "scraped",
    "raw_id": 15,
    "grounded": true
  }
}
```

### `services/normalizer.py`

**`build_lookup_cache() → None`** (called at startup)
- Queries all tables referenced in `SCALAR_FK_MAP` and `ARRAY_FK_MAP`.
- Builds `LOOKUP_CACHE = {table_path: {cleaned_value: pk_id}}` and `_LOOKUP_CANONICAL = {table_path: {cleaned_value: canonical_str}}`.
- Table path format: `"mobile_specs.lookup_panel_types.panel_type"` → schema=`mobile_specs`, table=`lookup_panel_types`, value_column=`panel_type`.
- PK column auto-detected as the column ending in `_id` that isn't the value column.

**`resolve_lookup_value(value, table_path) → (pk_id, corrected_value, resolution_type)`**
1. Exact match on `clean_for_lookup(value)` → returns `(pk, canonical, "exact")`.
2. Levenshtein fuzzy match (distance ≤ 2) → returns `(pk, canonical, "fuzzy")`.
3. Not found → returns `(None, None, "not_found")`.

**`clean_for_lookup(value) → str`**: `strip().lower()`, replace `[-_\s]+` with single space. Preserves `/` (needed for `f/1.8` aperture values).

**`run_normalisation(output_id) → dict`**
- Step order: discard Run C fields → scalar FK resolution → array FK resolution → unit stripping → boolean coercion → range validation.
- Unknown values: `insert_lookup_value_staging({extracted_value, target_lookup_table, field_path, url_registry_id, source_stage='normalization'})`.
- `LOOKUP_CACHE` empty guard: raises `RuntimeError` if cache is empty — prevents all-null normalisation output.

### `services/gap_analyzer.py`

**`detect_missing_fields(normalized_id) → list[int]`**
- Fetches `normalized_spec_json.normalized_json`.
- Walks recursively: null scalar → Type A gap; empty array in a junction-table field → Type B gap.
- Each gap creates a `pipeline.missing_fields_log` row with `field_type`, `priority`, `preferred_site_hint`.
- Type B gaps on phones already in `mobile_specs` also create `type_b_gap_candidates` rows.
- Returns list of created `missing_field_id` values.

### `services/enrichment_orchestrator.py`

**`run_enrichment(normalized_id, brand, model) → dict`**
- Fetches pending `missing_fields_log` rows.
- For each: fires one Gemini grounded search call. One call = search + fetch + extract.
- `adjust_confidence_for_source_url()`: × 1.0 if URL contains brand + model slug; × 0.85 if brand only; × 0.80 if neither; × 0.85 if no URL.
- `_should_auto_select()`: auto-select if `source_tier='oem_official'` AND `confidence >= 0.85`, OR confidence delta vs best existing candidate `>= 0.20`.
- Auto-selection deselects all previous `is_selected=TRUE` candidates first.
- Chipset deduplication: for `chipset.npu_tops`, copies from another phone with same `chipset_name` if available.
- Returns `{success, enrichment_run_id, fields_resolved, fields_targeted, total_api_cost_inr}`.

### `services/conflict_resolver.py`

**`detect_and_resolve_conflicts(normalized_id, enrichment_run_id) → dict`**
- Fill pass: Run A is null + enrichment non-null → apply enrichment value. No conflict row.
- Concordant: both non-null, equal after `_coerce_to_match()`. No action.
- Genuine conflict: both non-null, different after coercion → auto-resolution rules.

Auto-resolution order:
1. Enrichment is `oem_official` + `confidence >= 0.85` AND Run A is not OEM → `kept_enrichment`.
2. Run A is OEM + enrichment is not OEM + Run A confidence `>= 0.85` → `kept_run_a`.
3. Absolute confidence delta `>= 0.20` → keep higher-confidence value.
4. All else → `flagged` (admin must decide manually).

**`build_final_merged_json(normalized_id, enrichment_run_id) → int`**
- Merges normalised spec with auto-resolved + fill enrichment values.
- Inserts or updates `pipeline.final_merged_json`.
- Returns `final_id`.

**`_coerce_to_match(reference, new_value)`**: Coerces `new_value` to match the Python type of `reference`. Prevents string-vs-int false conflicts (e.g., enrichment returns `"5000"` (str) vs Run A `5000` (int)).

### `services/validation_service.py`

**Layer 1 — `run_pre_ui_validation(final_id, url_registry_id, normalized_id)`**
- Pydantic structural + type checks on `final_merged_json.final_json`.
- Hard errors: schema violations, missing required fields, type errors.
- Warnings: missing evidence, low confidence, no Run B entries.
- Stores result in `pipeline.pre_ui_validation_runs`.

**Layer 3 — `run_pre_commit_validation(final_id, url_registry_id)`**
- Re-runs all Layer 1 checks on post-admin-edit `final_json`.
- FK pre-resolution: every `SCALAR_FK_MAP` field must be NULL or present in `LOOKUP_CACHE`.
- Re-reads all 5 gate conditions from live DB (not from cached booleans).
- Run B check: all non-suppressed `phone_experiences` must have non-null text + confidence ≥ 0.50.
- Stores result in `pipeline.commit_validation_runs`.
- Returns `{passed, errors, warnings, commit_val_id}`.

---

## 12. Database Interaction Layer

### Repositories Summary

All repository functions are synchronous. Callers wrap them in `asyncio.to_thread()`.

**`extraction_repository.py`** (largest repo): Contains all extraction pipeline DB ops: insert/update for extraction runs, outputs, normalisation runs, normalised specs, experience runs, experiences, enrichment candidates, conflict log, final merged JSON, pre-UI validation, pre-commit validation, approval package, admin overrides, review sessions, staging entries, inference rules, inference runs, inference rows, JSONL path updates, commit-related DB ops.

**`mobile_specs_repository.py`**: All upsert operations for the commit phase. `upsert_phone()`, `upsert_chipset()`, `upsert_variant()`, `upsert_display()`, `upsert_camera_lens()`, etc. Plus all junction table inserts (`insert_display_feature()`, `insert_network_band()`, etc.). Also `fetch_brand_id()`, `insert_commit_run()`, `update_commit_run()`, `mark_url_registry_stored()`.

**`url_registry_repository.py`**: `get_url_registry_row()`, `claim_for_scraping()` (atomic conditional UPDATE), `get_gsmarena_anchor()`, `set_status_scraped_raw()`, `set_status_not_scraped()`, `check_connectivity_variants()`.

**`youtube_video_registry_repository.py`**: `upsert_video()` (ON CONFLICT DO NOTHING), `claim_video_for_fetching()` (atomic UPDATE), `get_video_row()`, `get_phone_info_for_video()`, `set_video_fetched_raw()`, `set_video_failed()`, `set_video_not_fetched()`, `get_videos_for_phone()`.

### RPC Usage

The admin lookup endpoint uses an RPC call:
```python
get_client().rpc("get_youtube_phones_for_brand", {"_brand": brand}).execute()
```
This is a Postgres stored function. Its exact SQL is in `context_files/Pipeline_schema_SQL_queries.sql`.

The YouTube search denorm update also uses an RPC:
```python
# Postgres function: atomically increments youtube_search_count + sets last_youtube_search_at
```

### Upsert Pattern

All `mobile_specs` writes use PostgreSQL `ON CONFLICT DO UPDATE`. The supabase-py method is:
```python
get_client().schema("mobile_specs").table("phones").upsert(row_dict).execute()
```
The `upsert()` method maps to `INSERT ... ON CONFLICT DO UPDATE`. The conflict column(s) must be defined by a UNIQUE constraint in the schema.

### Five-Condition Commit Gate

All five conditions are stored as columns on `pipeline.final_merged_json` and re-read atomically in Layer 3 validation:
1. `has_unresolved_conflicts = FALSE`
2. `pending_staging_values = 0`
3. `spec_human_approved = TRUE`
4. `experience_human_approved = TRUE`
5. `experience_entries_reviewed = TRUE`

---

## 13. Validation and Safety Mechanisms

### Gate Check Pattern

`GATE_ERROR_PREFIX = "Pre-extraction validation not passed"` (from `core/constants.py`) is the canonical prefix for gate check `ValueError`s. API routes catch `ValueError` and check if the message starts with this prefix to return HTTP 422 (gate failure) instead of HTTP 500 (server error). This convention is consistent throughout the codebase.

Never declare this string locally — always import from `core.constants`.

### Startup Validation

1. `validate_config()`: checks all 7 required env vars, runs `run_coverage_check()` from the Run A examples module (schema drift → boot failure).
2. `pre_warm_ecd()`: loads and parses both YAML config files. YAML syntax error → boot failure.
3. `build_lookup_cache()`: queries all lookup tables. Partial failures are logged but don't abort boot. Empty cache → `run_normalisation()` raises `RuntimeError` on first call.
4. `lx.visualize` callable check: verifies LangExtract API compatibility. Mismatch → boot failure.
5. Example module validation: `_load_run_a_examples("v2")` and `_load_run_b_examples("v1")` are called at boot. Bad example module → boot failure.

### Atomic Claim Pattern

Both scraper and transcript pipelines use the same single-UPDATE atomic claim pattern:
```python
UPDATE pipeline.url_registry SET status = 'currently_scraping'
WHERE url_id = {id} AND status != 'currently_scraping'
RETURNING url_id
```
If `RETURNING` returns nothing, another process holds the claim → 409. This prevents race conditions without application-level locking.

### Three Validation Layers

| Layer | When | What | Blocking |
|---|---|---|---|
| Layer 1 | After conflict resolution, before admin gate | Pydantic structural + type checks on final_merged_json | Yes — hard block |
| Layer 2 | Live in admin UI (Zod) | Same rules as Layer 1, per-field in real time | Prevents bad edits |
| Layer 3 | After admin approval, before DB transaction | Layer 1 re-check on post-edit data + FK pre-resolution + live 5-condition gate re-read | Yes — hard block |

### Rate Limiting

`slowapi` rate limiter attached to app in `main.py`. Key by remote IP (`get_remote_address`).
- `/extraction/run-a`: 10/min
- `/extraction/run-b`: 10/min
- `/extraction/run-all`: 5/min

### API Key Auth

All `/approval/*` endpoints are protected by `X-API-Key` header checked against `ADMIN_API_KEY` from `.env`. The `_require_admin_auth` FastAPI dependency is applied at router level via `dependencies=[Depends(_require_admin_auth)]`.

---

## 14. Key Design Decisions

1. **LangExtract is final.** There is no fallback to the old custom Gemini JSON wrapper. `extraction_orchestrator.py` and `experience_orchestrator.py` are deleted. Do not attempt to restore them.
2. **Proxy system is mandatory for YouTube transcripts in production.** `PROXY_ENABLED=false` is only for local development. Never deploy without `PROXY_ENABLED=true`.
3. **Admin backend is write-only.** It never returns data that the user-facing app needs. The user-facing backend will read directly from `mobile_specs` (not yet built).
4. **Strong validation gates.** Three validation layers exist specifically to prevent a situation where LLM errors, type mismatches, or human mistakes reach the production DB. Do not bypass or relax them.
5. **Deterministic inference layer.** Run C uses zero LLM calls — all rules are Python code. This is intentional: inference results must be reproducible, explainable, and zero-cost at scale.
6. **Source priority is structural, not instructional.** The LLM is not trusted to resolve source conflicts — the concat order + first-seen-wins merge does it deterministically. LLM instructions in the prompt about source priority are supplementary, not the primary mechanism.
7. **All writes are idempotent.** A failed mid-commit can be retried safely. No partial state cleanup is needed.
8. **JSONL visualization is generated on demand.** The HTML from `lx.visualize()` is never stored. Only the JSONL (the raw annotated document) is stored. This prevents stale HTML from surviving schema changes.
9. **`evidence_quote` is immutable.** Once written to `phone_experiences`, it cannot be edited via the approval API. It is a permanent verbatim artifact used for evidence verification. Admin can only edit `experience_text` and `sentiment`.
10. **The GSMArena row is the canonical phone identity anchor.** All YouTube pipeline operations resolve to the GSMArena `url_registry` row. If the GSMArena row is missing for a phone, YouTube search cannot run.

---

## 15. Constraints and Assumptions

**Gemini API:**
- `LANGEXTRACT_API_KEY` is auto-assigned from `GEMINI_API_KEY` at startup (no need to set it separately).
- Run A uses `gemini-2.5-flash`. Run B uses `gemini-2.5-flash`. Enrichment uses `gemini-2.5-flash-lite` for grounded search. YouTube LLM filter uses `gemini-2.5-flash-lite`.
- 300-second timeout on all `lx.extract()` calls.
- Concurrency cap for Run B: `_RUN_B_SEMAPHORE = asyncio.Semaphore(5)`. At 5, a phone with 22 transcripts completes in 5 waves ≈ 5× slower than uncapped but avoids 429s.

**YouTube Data API:**
- `search.list` costs 100 quota units per call. `videos.list` for descriptions costs 1 unit per call (batched). With 15 channels and 5 results each: 15 × 100 + 15 × 1 = 1,515 quota units per phone search.
- Quota is not enforced by this backend — operator responsibility.

**Proxy:**
- Provider must support Decodo/Smartproxy `-session-{id}` sticky session format in the username.
- `PROXY_SCHEME`, `PROXY_HOST`, `PROXY_PORT`, `PROXY_USERNAME`, `PROXY_PASSWORD` must all be set in `.env` when `PROXY_ENABLED=true`.

**Supabase:**
- Service role key required (not anon key). All pipeline ops use the service role.
- Storage bucket `raw_files` must exist and be private.
- All DB operations use `.schema("pipeline")` or `.schema("mobile_specs")`. Never `.schema("public")` for pipeline ops.

**LangExtract:**
- Version must expose `lx.visualize` (checked at startup).
- `youtube-transcript-api==1.2.4` is pinned — do not upgrade without testing.
- `lx.extract()` is synchronous. Always wrap in `asyncio.to_thread()`.

**`mobile_specs` brands table:** Must be pre-seeded before any commit. `fetch_brand_id(brand_name)` raises `ValueError` if the brand is not found. Phone brands must be inserted into `public.brands` before the first commit for that brand.

**Source priority for numeric precision fields:** For `resolution_px`, `battery_capacity_mah`, body dimensions, and `megapixels` — aggregator (scraped) values take priority over transcript values. This is encoded in the ECD prompt and Layer 3 YAML rules.

---

## 16. Known Issues and Risks

**Rate limiting risks:**
- The extraction endpoints are rate-limited at 10/min at the API layer, but `lx.extract()` calls are not throttled internally. If 10 Run A requests arrive simultaneously, 10 Gemini calls fire concurrently. At 10 concurrent calls, Gemini 2.5 Flash may return 429s. Monitor logs for 429s and reduce rate limit if needed.
- YouTube transcript fetch: the `delay_seconds` field in `FetchTranscriptsForModelRequest` defaults to 10s with 1.5× jitter. This is conservative. Too low and YouTube bans the IP; too high and processing is slow.

**Concurrency issues:**
- `_RUN_B_SEMAPHORE` is process-local. If multiple FastAPI workers run simultaneously (e.g. `uvicorn --workers 4`), each worker has its own semaphore with cap 5, producing up to 20 concurrent Gemini calls. Run the server with a single worker (`--workers 1`) until proper distributed rate limiting is implemented.
- `LOOKUP_CACHE` is a module-level global. It is built at startup and mutated in-place by `build_lookup_cache()`. With multiple workers, each worker has its own cache — this is fine as long as they are all loaded from the same DB.

**DB constraint gaps:**
- `pipeline.phone_experiences` has no UNIQUE constraint preventing duplicate `(url_registry_id, raw_transcript_id, experience_text)`. Run B re-runs can produce duplicate rows if not carefully managed. The dedup in `_parse_lx_experiences()` only deduplicates within one extraction call, not across multiple run B calls.
- `pipeline.lookup_value_staging` uses `ON CONFLICT DO NOTHING` — if a value was previously rejected (committed as NULL), re-running normalisation will try to insert it again but silently skip. This is the correct behavior but means the staging queue can accumulate historical ignored entries.

**Pipeline fragility points:**
- If `fetch_file_content()` raises on a critical transcript path in Run A (file missing from Storage), `assemble_run_a_input()` re-raises the exception (not graceful). The run record is marked failed. Operator must investigate storage consistency.
- The `_build_source_section_offsets()` regex uses the full section header format. If `assemble_run_a_input()` ever changes the header format, evidence attribution will silently fail for all sources (offsets dict will be empty → `evidence_json` will have no entries).
- `spec_json_builder.build_spec_json()` has a camera lens ordering requirement: Main → Ultra-wide → Telephoto → Macro → Depth. If LangExtract returns lenses in a different `lens_index` order, the wrong lens type gets committed. The `lens_index` attribute in the examples must match the expected order.

**LangExtract version pinning:**
- `requirements.txt` does not pin the `langextract` version. A version update that removes `lx.visualize` or changes the `lx.extract()` API causes a boot failure. Pin the version in `requirements.txt` before any production deployment.

---

## 17. Next Steps

The admin backend is functionally complete for the ingestion-to-commit pipeline. The following are the logical next priorities for the platform:

**1. Fix Staging Queue Back-Propagation (High Priority)**
The staging resolution (`POST /approval/staging/resolve`) currently only updates the staging row status and decrements the `pending_staging_values` counter. It does not back-propagate the resolved FK value into `normalized_spec_json` or `final_merged_json`. This means staging-resolved fields remain NULL at commit time. Implement the `jsonb_set` patch on both JSON blobs when resolution is `inserted_new` or `mapped_to_existing`.

**2. User Backend (Primary Next Build)**
A separate FastAPI backend reading from `mobile_specs` schema. Key endpoints:
- Phone search by specs (filterable by brand, chipset, RAM, storage, price, 5G bands).
- Phone detail page (all specs + Run B experiences + Run C inferences).
- Comparison endpoint (side-by-side two or more phones).
- This backend is read-only from `mobile_specs` and has no connection to the `pipeline` schema.

**3. Vector Retrieval System (KNN)**
Uses the data already collected:
- Run B `phone_experiences` (`experience_text` where `confidence >= 0.75`, `is_suppressed=FALSE`).
- Run C `phone_spec_inferences` (`inference_text` where `is_suppressed=FALSE`).
- Run A specs as generated summary sentences (raw JSON is not directly embeddable).
Infrastructure needed: embedding model (Gemini text-embedding or similar), vector DB (pgvector in Supabase or Pinecone), embedding pipeline that calls `GET /pipeline/embedding-payload/{url_registry_id}` (endpoint described in design docs but not yet implemented).

**4. LLM Layer for Natural Language Queries**
Sits on top of the vector retrieval system. User asks "which phone has the best camera for night photography under ₹30,000?" → retrieval finds top-K phones by vector similarity → LLM synthesizes a recommendation from Run A specs + Run B experiences + Run C inferences for those phones.

**5. Run A v1 Example Module**
`_EXAMPLES_MODULE_MAP` references `langextract_examples_run_a_v1` but the file doesn't exist. Either remove the v1 entry or create the file. Currently harmless (falls back to v2) but is a code smell.

**6. Pin All Dependencies**
`requirements.txt` only pins `youtube-transcript-api==1.2.4` and `pydantic>=2.0`. Before any production deployment, freeze all versions: `pip freeze > requirements.txt`.

**7. Scheduled Search/Fetch Automation**
`triggered_by='scheduled'` is a valid enum value in `youtube_search_log`. A simple cron job or Supabase scheduled function can trigger `POST /admin/youtube/search` and `POST /admin/youtube/fetch-transcripts-for-model` for all phones periodically to keep transcripts fresh.

---

## 18. Mental Model Summary — 30-Second Version

The Antigravity admin backend is a **structured data factory for Indian market mobile phones**. It has two ingestion pipelines (web scraper via Firecrawl, YouTube transcripts via proxy+youtube-transcript-api) that both dump files into a private Supabase Storage bucket. A LangExtract-powered ETL pipeline then extracts structured specs (Run A) and subjective reviewer experiences (Run B) from those files. The extracted data flows through normalisation (FK resolution + unit stripping), gap analysis, Gemini-powered enrichment, and conflict resolution before a human admin reviews and approves it in the "Jarvis" admin UI. Three validation layers prevent malformed data from reaching the production `mobile_specs` database. After human approval, an atomic commit writes everything to `mobile_specs` in strict table dependency order. Post-commit, a zero-cost deterministic rule engine (Run C) generates India-specific inferences (Jio 5G compatibility, charger-in-box value, battery tier) from the committed data.

**The key insight:** LLMs are used only for extraction (turning unstructured text into structured values). All merging, prioritization, conflict resolution, and inference are deterministic Python code. The human admin is the final gate before production.

---

## 19. Outro

This document was generated by directly reading every source file in the `admin_backend` codebase via Obsidian MCP tools. It reflects the actual implementation, not documentation or assumptions. Where code contradicts any existing documentation, the code above is truth.

The `admin_backend_detailed_report.md` file in the vault is an older, shallower version of this report. This document supersedes it.

If you are continuing development: start from "17. Next Steps" for the roadmap. Start from "7. Current System State — Known Issues" for bug fixes. Start from "6. Migration Explanation" for understanding how the system differs from anything you may have encountered in earlier conversations about this project.

---
*Generated by Claude Sonnet 4.6 via Obsidian MCP — April 2026*
*Source: raw_pipeline_dev/admin_backend (all files read directly)*
