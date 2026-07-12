# YouTube Transcript Pipeline — System Design

> **Project:** AI-Powered Mobile Phone Comparison Platform (Indian Market)
> **Scope:** YouTube Transcript Mining sub-pipeline within the dual ingestion architecture
> **Stack:** FastAPI · Supabase Postgres (`pipeline` schema) · Supabase Storage (`raw_files` bucket) · Python 3.11
> **Status:** Search pipeline, two-stage filter, and atomic transcript pipeline all implemented and working.

---

## 1. Purpose and Motivation

### Why YouTube Transcripts

Manufacturer spec pages and aggregators like GSMArena report what a phone is *claimed* to do under ideal conditions. They do not capture real-world battery drain under Indian usage patterns, thermal throttling, camera behavior in varied lighting, software stability, or value perception relative to Indian market pricing.

Indian tech YouTube channels — in both Hindi and English — are the primary source of observed, real-world behavioral data for Indian market phones. Their transcripts represent the richest available qualitative signal for this use case.

The pipeline mines these transcripts systematically: searches for relevant videos per phone, stores raw SRT artifacts in Supabase Storage, processes them into extraction-ready plain text, and makes them available as inputs for a future LangExtract phase that will produce structured JSON per phone.

### Where This Pipeline Sits

The platform has two ingestion pipelines operating in parallel. They share the same database schema (`pipeline`), the same storage bucket (`raw_files`), and the same architectural discipline. They are independent — a failure in one does not affect the other.

| Subsystem | Source | Tool | Output |
|---|---|---|---|
| Website Scraping | Manufacturer pages, GSMArena, Smartprix, DeviceSpecifications | Firecrawl API | Markdown files + screenshots |
| YouTube Transcript Mining | Indian tech YouTube channels | YouTube Data API v3 + youtube-transcript-api | Raw SRT + Processed TXT |

Every pipeline operation is admin-triggered via API endpoint. The backend never auto-selects or auto-processes records. The schema supports `triggered_by = 'scheduled'` for future automation.

---

## 2. High-Level Architecture

```
Admin UI
    │
    ▼  POST /admin/youtube/search
    │
YouTube Search Orchestrator
    ├── Resolve GSMArena anchor  → url_registry (canonical phone identity)
    ├── Open search log          → youtube_search_log
    ├── Per active channel:
    │   ├── YouTube Data API v3 search.list (videoDuration=medium, max 5 per channel)
    │   ├── YouTube Data API v3 videos.list (fetch descriptions, batched, 1 quota unit)
    │   ├── Stage 1: Pure presence check (stateless, no API calls)
    │   └── Stage 2: Gemini LLM semantic verification (parallel, asyncio.gather)
    ├── Connectivity prioritization (4G vs 5G ordering)
    ├── Upsert videos            → youtube_video_url_registry (ON CONFLICT DO NOTHING)
    └── Close search log + update denorm columns

    │
    ▼  POST /admin/youtube/fetch-transcript
    │
Atomic Transcript Pipeline (per video)
    ├── Fetch video row + phone info
    ├── Atomic claim (status = currently_fetching)
    ├── Open execution log       → youtube_transcript_executions
    ├── Step 1: Fetch SRT        → youtube-transcript-api → upload raw.srt (immutable)
    ├── Step 2: Translate        → Gemini (Hindi/mixed only) → upload translated.txt
    ├── Step 3: Process to TXT   → strip SRT structure → upload processed.txt
    ├── Insert transcript row    → youtube_raw_transcript_data
    ├── Close execution log
    └── Set status = fetched_raw

    │
    ▼  [Future Phase] LangExtract per processed TXT
    │
Structured JSON inserted into mobile_specs schema
```

---

## 3. Search Pipeline and Two-Stage Filter

### The Problem with Single-Stage Scoring

The original pipeline passed all search results through a single scoring function (`filter_videos` / `score_video`). This produced false negatives because the "strong intruder" penalty fired on common English adjectives.

The penalty was designed for variant disambiguation — e.g., to distinguish a "Realme 8 Pro" video from a "Realme 8 4G" search. But the tokens flagged as intruders (`pro`, `ultra`, `power`, `turbo`, `lite`, `max`, `mini`, `fusion`, `prime`, `zoom`, `speed`, `stylus`, `sport`) are also extremely common English adjectives in phone review descriptions.

Concrete example — searching `"Motorola G96 5G"`:

A legitimate G96 review with the description *"power-packed Snapdragon chipset, pro-grade camera, ultra premium build"* scores:
- brand "motorola" → +3
- numeric "96" → +4
- series "g" → +3
- intruder "ultra" fires → −5 (bonus suppressed)
- **Total: +5 → FAILS threshold 7**

This video is correct but is rejected. Lowering the threshold alone does not help because scores can go deeply negative from description text containing multiple common adjectives. A video scoring −6 is not saved by a lower threshold.

The intruder penalty belongs in Stage 2 (semantic verification), not Stage 1. Stage 1's only job is: does this video have any brand/model relationship to the target?

### Two-Stage Filter Architecture (Final)

```
YouTube Data API results (~5 per channel, up to 70 raw per search)
        │
        ▼  Stage 1 — stage1_prefilter() — PRESENCE CHECK ONLY, NO PENALTIES
        │
        │  Rejects ~40 videos where combined title+description does NOT contain BOTH:
        │    (a) At least one brand alias for the target brand
        │    (b) The primary numeric token (e.g. "96" for G96) — OR, for number-free
        │        models, a series token / number-free identifier / noncritical token
        │
        │  No scoring. No penalties. Never raises.
        │
        ▼  Stage 2 — llm_filter_videos() — GEMINI SEMANTIC VERIFICATION
        │
        │  All Stage 1 survivors classified in parallel via asyncio.gather.
        │  One Gemini 2.0 Flash Lite call per video, temperature=0.0 (deterministic).
        │  Handles:
        │    • Description pollution ("After the G96, here comes the G100...")
        │    • Variant precision (G96 ≠ G85, Nothing Phone 3a ≠ 3a Pro)
        │    • Comparison videos (head-to-head counts as relevant for BOTH phones)
        │    • Successor framing ("Galaxy A55 is mentioned as predecessor for A56 video")
        │
        │  Failure behavior: fails OPEN. Any API error / JSON parse failure / timeout
        │  returns is_relevant=True with confidence=low. Infrastructure errors must
        │  never silently drop valid videos. Low confidence flags for manual review.
        │
        ▼  ~9–10 correct videos upserted into youtube_video_url_registry
```

**Why `video_relevance_filter.py` is preserved:** `score_video()` and `filter_videos()` remain in the codebase unchanged. `extract_search_tokens()`, `_normalize_text()`, `_matches()`, and `_match_series_token()` are still imported by both `youtube_search_orchestrator.py` (for connectivity prioritization) and `youtube_llm_filter.py` (for Stage 1 token extraction). The old single-stage `filter_videos()` function is no longer called in the live pipeline — it is superseded by the two-stage architecture.

### Stage 1 Detail — Token Extraction and Matching

`stage1_prefilter()` uses `extract_search_tokens()` from `video_relevance_filter.py` for numeric and series tokens to avoid duplicating normalization logic. It uses its own brand alias map (`_BRAND_ALIASES`) with two additions not present in the scoring system:
- `"iphone"` is listed as a brand alias for Apple (in the scoring system it's a series token, but for Stage 1 presence check it functions as the brand identifier)
- `"pixel"` is listed as a brand alias for Google (same reason)

For models without any numeric tokens (e.g. iPhone Air, Motorola Signature 5G, Google Pixel Fold), Stage 1 checks for series tokens OR a set of known number-free identifiers (`_NUMBER_FREE_IDENTIFIERS`): `air`, `signature`, `fold`, `master`, `nex`, `one`.

### Stage 2 Detail — LLM Classification

**Model:** `gemini-2.5-flash-lite`, `temperature=0.0`, `max_output_tokens=256`, `response_mime_type="application/json"`

**Five classification rules (in priority order):**

1. **Primary Subject Rule** — video must be *primarily* about the target phone, not just mention it.
2. **Description Pollution Rule** — if the target phone is introduced with "after", "unlike", "compared to", "successor to", "previous", "replacing", the video is about a *different* phone that uses the target as context.
3. **Variant Precision Rule** — variants are completely different products. `Realme 8 4G ≠ Realme 8 5G ≠ Realme 8i`. `Nothing Phone (3a) ≠ (3a) Pro`. `Galaxy S25 ≠ S25 FE ≠ S25 Ultra`.
4. **Comparison Rule** — a direct head-to-head is relevant for both phones compared. If the target appears among 3+ phones in a group test, it is not relevant.
5. **Uncertainty Rule** — fail open. If ambiguous, `is_relevant=true`, `confidence=low`.

**Response schema:** `{ "is_relevant": bool, "primary_subject": str, "confidence": "high"|"medium"|"low", "reason": str }`

### Connectivity Prioritization

After both filter stages, `prioritize_by_connectivity()` reorders videos to put connectivity-matched videos first. This runs only when both 4G and 5G variants exist in the registry for the phone (`check_connectivity_variants()` result). It uses an inline regex pattern against normalized text to match `\b5\s+g\b` or `\b4\s+g\b` (space-aware because `_normalize_text` expands `"5g"` → `"5 g"`). Runs on the final filtered set, after Stage 2.

### video_relevance_filter.py — Live vs Dead Code

`video_relevance_filter.py` contains more than what the live pipeline uses. The distinction matters:

**Live — actively imported and called:**
- `extract_search_tokens()` — imported by both `youtube_llm_filter.py` (Stage 1 token extraction) and `youtube_search_orchestrator.py` (connectivity prioritization pre-calculation)
- `_normalize_text()`, `_matches()`, `_match_series_token()` — imported by both of the above for text normalization and token matching

**Dead code — present in the file but not called anywhere in the live pipeline:**
- `score_video()` — the full scoring function with intruder penalties and threshold logic
- `filter_videos()` — the single-stage filter wrapper that called `score_video()`
- `RELEVANCE_THRESHOLD`, `_match_weak_token()`, `_match_weak_intruder()` — used only by `score_video()`

`score_video()` and `filter_videos()` are surfaced by the debug endpoint `POST /admin/youtube/debug/score-video`, which returns `scorer_score` alongside `passes_stage1` as an informational diagnostic. The endpoint note explicitly states that `scorer_score` is not used in the live pipeline.

---

## 4. Atomic Transcript Pipeline

### Why Atomic

Fetch, translation, and processing run as a single operation per video because:
- All three steps are automated and sequential with no human handoff between them.
- A transcript that is fetched but not processed is not useful. A Hindi transcript that is processed but not translated is not usable by LangExtract.
- Treating the three steps as atomic eliminates ambiguous intermediate states, simplifies the badge model to four honest values, and makes failure handling cleaner — either everything completes or derivative files are cleaned up.

The underlying DB columns (`processing_status`, `translation_status`) still exist and record granular state for backend tracking and debugging. The atomic model is an operational and UI-layer decision, not a schema collapse.

### Atomic Claim and Race Condition Prevention

`claim_video_for_fetching()` uses a single conditional UPDATE, not a SELECT + UPDATE:

```sql
UPDATE pipeline.youtube_video_url_registry
SET status = 'currently_fetching'
WHERE video_registry_id = {id}
  AND status != 'currently_fetching'
RETURNING video_registry_id
```

If `RETURNING` returns a row, the claim succeeded. If it returns nothing, another pipeline run already holds the claim — the operation returns HTTP 409. A two-step approach (read then write) has a race condition where two simultaneous requests both read `not_fetched`, both proceed, and both attempt to fetch the same video.

`not_fetched`, `fetched_raw`, and `failed` are all claimable. Re-fetching a `fetched_raw` or `failed` video is intentional — a better review may be published later, or the previous fetch may have had errors.

### SRT Immutability and Derivative File Cleanup

The raw SRT is the source of truth. Once uploaded, it is **never deleted** — not even on downstream failure. If the processing or translation logic changes in the future, the SRT can be reprocessed without re-fetching from YouTube.

Derivative files (processed TXT, translated TXT) are cleaned up on failure because they represent incomplete work. They are also pre-emptively deleted at the start of any re-fetch to ensure no stale TXT is present before a new run writes fresh content.

### Language Detection and Translation

| Channel Language | Fetch Priority | Translation Required |
|---|---|---|
| English | `['en', 'hi']` | No — if English transcript found |
| Hindi | `['hi', 'en']` | Yes — Hindi transcripts always translated |
| Hindi/English | `['en', 'hi']` | Only if fetched language is `'hi'` |

YouTube's built-in translation API is never used. Only the original language is fetched. `youtube-transcript-api` tries manual transcripts first, then falls back to auto-generated.

**Translation service:** Gemini (`gemini-2.5-flash-lite`). Input: full SRT string including sequence numbers, timestamps, and Hindi text. Output: plain English paragraphs with no SRT structure. `asyncio.to_thread()` wraps the synchronous Gemini SDK call. Timeout: 120 seconds.

`process_srt_to_txt()` runs on both English SRT (strips timestamps/sequence numbers) and translated text (plain text passes through with only empty lines removed). All file content encoded as UTF-8 explicitly — Hindi SRT contains Devanagari characters; implicit encoding on Windows defaults to `cp1252` and silently corrupts non-ASCII.

### Failure Classification

| Failure type | Exception | `status` set to | Retryable |
|---|---|---|---|
| No captions on video | `NoTranscriptFound` | `failed` | No |
| Captions disabled | `TranscriptsDisabled` | `failed` | No |
| Video private / unavailable / age-restricted | `VideoUnavailable` | `failed` | No |
| YouTube API network timeout | `httpx.TimeoutException` | `not_fetched` | Yes |
| Gemini translation API error | `GoogleAPIError` | `not_fetched` | Yes |
| Translation returned empty output | `ValueError` | `not_fetched` | Yes |
| Storage upload failure | `Exception` | `not_fetched` | Yes |
| DB insert failure | `Exception` | `not_fetched` | Yes |

### Pipeline Initialization Guards

`run_transcript_pipeline()` initializes all flags to `None` or `False` before the try block:

| Variable | Purpose |
|---|---|
| `exec_id = None` | Failure path never calls `finish_transcript_execution` on a non-existent row |
| `video_reg_id = None` | Status reset skipped entirely if video row fetch failed before an ID was available |
| `claimed = False` | `set_video_failed` / `set_video_not_fetched` only called if the pipeline owns the row |
| `srt_uploaded = False` | Derivative cleanup only runs if SRT was successfully uploaded |
| `started_at = None` | Execution log close only called if both `exec_id` and `started_at` are set |
| `paths = None` | Delete calls skipped if path building itself failed |

HTTPException (409) re-raises directly — it must not trigger any status reset because `claim_video_for_fetching` returned `False`, meaning we never owned the row.

---

## 5. Storage Path Conventions

### Scraping Paths

```
{brand_slug}/{model_slug}/{SiteName}/{brand_slug}-{model_slug}-{short_code}-{timestamp}.md
{brand_slug}/{model_slug}/{SiteName}/screenshot_before-{brand_slug}-{model_slug}-{short_code}-{timestamp}.webp
{brand_slug}/{model_slug}/{SiteName}/screenshot_after-{brand_slug}-{model_slug}-{short_code}-{timestamp}.webp
```

Timestamp format: `DD-MM-YY-HH-MM-SS-microseconds` (UTC). Generated once per scrape — all three files for the same scrape share the same timestamp.

### YouTube Transcript Paths

```
{brand_slug}/{model_slug}/raw_transcripts/{brand_slug}-{model_slug}-{channel_slug}-raw.srt
{brand_slug}/{model_slug}/processed_transcripts/{brand_slug}-{model_slug}-{channel_slug}-processed.txt
{brand_slug}/{model_slug}/processed_transcripts/{brand_slug}-{model_slug}-{channel_slug}-translated.txt
```

Paths are **stable** — no timestamp component. Re-fetching overwrites at the same path. This means the SRT path is a stable identity anchor: one path per phone-channel combination. All three paths are always returned by `build_youtube_storage_paths()`; the orchestrator decides whether to write to `translated_path` based on `language_code`.

**Slug rules:** `slugify()` lowercases, replaces non-alphanumeric with hyphens, collapses consecutive hyphens, strips leading/trailing hyphens. Examples: `"Galaxy S25 Ultra"` → `"galaxy-s25-ultra"`, `"iPhone 16 Pro+"` → `"iphone-16-pro"`. If `slugify(channel_name)` returns an empty string (e.g. a pure Devanagari channel name with no ASCII characters), `yt_channel_id` is used as the fallback channel slug to prevent broken double-hyphen paths.

---

## 6. Database Schema Overview

All tables are in the `pipeline` schema. No cross-schema foreign keys. The `mobile_specs` schema where final extracted data lands is entirely separate.

### Website Scraping Tables

**`pipeline.url_registry`** — master registry, one row per phone per source site. Carries the scrape lifecycle status per source. Also carries the canonical GSMArena anchor row that YouTube enrichment references, plus denormalized fast-access columns (`last_youtube_search_at`, `youtube_search_count`).

**`pipeline.scrape_executions`** — append-only event log of every scrape attempt. Never updated after creation.

**`pipeline.raw_scraped_data`** — one row per successful scrape, storing Storage paths and review lifecycle status (`review_pending`, `reviewed`, `forwarded_for_extraction`).

### YouTube Transcript Tables

**`pipeline.youtube_channels`** — curated registry of all included YouTube channels. Single source of `channel_name`, `channel_handle`, `language`. The `is_india_market` flag separates Indian channels from international ones. `is_active = FALSE` pauses channels without deleting history.

**`pipeline.youtube_search_log`** — append-only log of every search run per phone. One row per attempt. Records `search_status` (`success_zero`, `success_with_results`, `failed`), `triggered_by` (`initial`, `admin_manual`, `scheduled`), channel count, video count, and error detail.

**`pipeline.youtube_video_url_registry`** — one row per discovered video per phone. Phone identity via `url_registry_id` FK. Channel identity via `channel_id` FK. No brand, model name, or channel name stored here — all resolved via FK joins. Unique constraint on `(url_registry_id, yt_video_id)`. CHECK constraint: `yt_video_id` is exactly 11 characters. Valid status values: `not_fetched`, `currently_fetching`, `fetched_raw`, `failed`. `stored_mainDB` is **not used** in the YouTube pipeline — transcript enrichment is incremental, not terminal. Extraction does not change video status.

**`pipeline.youtube_transcript_executions`** — append-only event log of every transcript fetch attempt. Records `success` (BOOLEAN NOT NULL), `duration_ms`, `language_code`, `error_message`. `duration_ms` is computed from orchestrator-clock timestamps — never re-fetched from DB to avoid clock divergence.

**`pipeline.youtube_raw_transcript_data`** — one row per completed atomic pipeline run per video. Stores `srt_path`, `processed_transcript_path`, `translated_transcript_path` (nullable for English), `file_size_bytes` (SRT byte length only), `language_code`, `is_auto_generated`, `translation_status` (`not_required` or `translation_complete`). Presence of this row signals full pipeline completion. `transcript_exec_id` has a UNIQUE constraint — inserting twice for the same execution raises a DB error intentionally.

### Identity Flow

```
youtube_raw_transcript_data
  → video_registry_id  →  youtube_video_url_registry
      → url_registry_id    →  pipeline.url_registry      (brand, model_name)
      → channel_id         →  pipeline.youtube_channels  (channel_name, language)
  → transcript_exec_id →  youtube_transcript_executions
```

Nothing is duplicated. Full context of any transcript — phone brand, model, channel name, language, fetch outcome — resolves from a single JOIN chain.

### Canonical GSMArena Anchor Rule

`url_registry` contains multiple rows per phone (one per source site). YouTube enrichment must attach to exactly one stable row. The GSMArena row (`site_name = 'gsmarena'`) is the designated canonical anchor — it is always present, always unique per phone, and never deleted in normal operations. `get_gsmarena_anchor()` raises `ValueError` if zero or more than one GSMArena row is found, failing loudly rather than silently picking an ambiguous row.

The denorm RPC function `increment_youtube_search_count(_url_registry_id INT)` atomically increments `youtube_search_count` and sets `last_youtube_search_at = NOW()` in a single server-side `UPDATE`. This prevents the read-modify-write race condition that would lose increments under concurrent requests.

---

## 7. Admin UI Badge Model

### YouTube Tab — Search Status Badge (Phone Level)

| Color | Condition |
|---|---|
| Slate Gray | Phone has never been searched |
| Red | Most recent search run `failed` |
| Green + timestamp | `success_with_results` — videos found and registered |
| Green + "Not found" | `success_zero` — search completed, no videos on any active channel |

Both success states display Green because both represent a successfully completed operation. `success_zero` is a valid, non-terminal state — the phone is eligible for re-search at any time.

### YouTube Tab — Video Badge (Per Video)

One badge per video reflecting the full atomic transcript pipeline state.

| Color | Meaning | DB State |
|---|---|---|
| Slate Gray | Pipeline not yet started | `status = not_fetched` |
| Yellow | Pipeline actively running | `status = currently_fetching` |
| Green | Extraction-ready | `status = fetched_raw` |
| Red | Pipeline failed — operator retry required | `status = failed` |

Yellow resolves to Green or Red before the API request returns — it is never a resting state, only a live-run indicator.

Green means the full pipeline completed. For English: SRT stored + TXT processed. For Hindi/mixed: SRT stored + translation completed + TXT processed. There is no Green state where a Hindi transcript exists but is untranslated.

`stored_mainDB` is not a valid status in the YouTube pipeline and is not displayed.

### Website Scraping Tab

**Model-level color** (aggregated across all source sites):

| Color | Condition |
|---|---|
| Red | All source sites are `not_scraped` |
| Orange | Mixed — at least one site not done, at least one done |
| Yellow | All sites are `scraped_raw` |
| Green | All sites are `stored_mainDB` |

**Site-level badge** — both `scraped_raw` and `stored_mainDB` display Green at the site level.

---

## 8. Extraction Strategy — Future Phase

Extraction is a planned future phase. The schema and Storage design are built to support it.

### Map Stage

For each phone, extraction inputs are: 3–4 scraped markdown files (one per source site) and 4–5 processed transcript TXT files (one per channel). Each document is sent independently to LangExtract. LangExtract receives one document and returns one structured JSON covering all extractable fields — battery, camera, RAM, chipset, software features, real-world observations. No document is chunked. Each is treated as a single, complete unit. Phone review transcripts processed to plain text are typically 5,000–15,000 tokens — well within context window limits.

Chunking would fragment context that belongs together, complicate the reduce stage with partial extractions, and add infrastructure complexity with no benefit.

### Reduce Stage

Once all per-document JSONs are collected, the backend merges them field by field using explicit source priority:

1. Official website (India)
2. Smartprix (India)
3. Transcripts (Indian channels)
4. GSMArena
5. DeviceSpecifications

For each field, the backend iterates the priority list and takes the first non-null, non-empty value found. The final merged JSON is inserted into the `mobile_specs` schema.

Reconciliation is done in the backend, not the LLM, because it requires consistent, auditable, rule-based logic. An LLM merging values from five sources would produce non-deterministic output with no clear audit trail. The merge is predictable, testable, and reproducible. The LLM is used only for what it is reliable at: extracting structured data from a single unstructured document.

---

## 9. Full Data Flow Summary

```
Phone Added to url_registry
    │
Website Scrape (Firecrawl)
    → Markdown + screenshots stored in raw_files
    → scrape_executions log appended
    → raw_scraped_data row inserted
    → url_registry.status → scraped_raw
    │
YouTube Search (YouTube Data API v3)
    → GSMArena anchor row resolved from url_registry
    → All active channels queried
    → Per channel: search.list → descriptions fetch → Stage 1 → Stage 2 LLM → connectivity sort
    → Videos upserted into youtube_video_url_registry (status: not_fetched)
    → youtube_search_log row closed (success_zero or success_with_results)
    │
Atomic Transcript Pipeline — triggered per video
    → Video claimed (status: currently_fetching)
    → youtube_transcript_executions row opened

    Step 1 — Fetch
    → Transcript fetched via youtube-transcript-api (manual first, then auto-generated)
    → Formatted with SRTFormatter, encoded UTF-8
    → Raw SRT uploaded → raw_files/{brand}/{model}/raw_transcripts/
    → SRT is immutable artifact — never deleted after this point

    Step 2 — Translate (Hindi and mixed-language videos only)
    → Gemini translates SRT text to English plain paragraphs
    → Translated TXT uploaded → raw_files/{brand}/{model}/processed_transcripts/
    [Skipped for English videos]

    Step 3 — Process
    → Sequence numbers, timestamps, empty lines stripped
    → Processed TXT uploaded → raw_files/{brand}/{model}/processed_transcripts/

    → youtube_raw_transcript_data row inserted
    → Execution log closed (success = TRUE)
    → Video status → fetched_raw  ← terminal success state for YouTube pipeline

    On failure after SRT stored:
    → Derivative files deleted (TXT, translated TXT)
    → Status → not_fetched (infra failure) or failed (content failure)
    → SRT preserved regardless
    │
[Future Phase] Extraction — Map Stage
    → Each processed TXT → LangExtract → structured JSON
    → Each scraped markdown → LangExtract → structured JSON
    → Extraction does not change video status
    │
[Future Phase] Extraction — Reduce Stage
    → Per-document JSONs merged field by field
    → Priority: Official → Smartprix → Transcripts → GSMArena → DeviceSpecifications
    → Final structured JSON produced
    │
Final JSON inserted into mobile_specs schema
```

---

*Internal System Design Document — AI-Powered Mobile Comparison Platform — YouTube Transcript Mining Pipeline*
*Schema: `pipeline` | Storage: `raw_files` | Backend: FastAPI | Database: Supabase Postgres*
