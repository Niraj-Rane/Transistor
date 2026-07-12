# Extraction Pipeline — System Design Document
## Version 5 — Custom Gemini Extraction Architecture

---

## What Changed From v4 and Why

Version 4 used LangExtract as the extraction engine. LangExtract uses Gemini's AFC (Automatic Function Calling) internally, chaining up to 10 sequential API calls per extraction. Because every LLM API is stateless, each round re-sends the full system prompt, examples, and tool definitions — multiplying token usage by 7–10×. In production this caused 200,000+ tokens per phone, systemic TimeoutErrors, 503s from Gemini, and ~₹15–30 cost per phone instead of ~₹0.05–0.10.

Version 5 replaces LangExtract entirely with a direct `call_gemini_json()` function — one Gemini call per extraction, JSON mode enforced, output validated by Pydantic immediately. Everything downstream of extraction is unchanged.

---

## What This Document Covers

Complete architecture of the v5 extraction pipeline: from raw scraped markdown and YouTube transcripts in Supabase Storage, through the custom Gemini JSON extraction engine, source assembly, normalisation, enrichment, human review, and atomic DB commit, to committed structured data in `mobile_specs`. Covers all features, data flows, component behaviour, source priority, evidence mapping (two-layer attribution with char offsets), the admin approval interface, all three validation layers, the commit gate, Run C inference, and vector readiness.

---

## Context: Where This Pipeline Sits

Two upstream pipelines feed this extraction pipeline:

1. **Web scraping pipeline**: Firecrawl scrapes OEM official sites, GSMArena, and Smartprix. Raw markdown stored in the `raw_files` private Supabase Storage bucket. Metadata in `pipeline.raw_scraped_data`.

2. **YouTube transcript pipeline**: Searches 15 curated channels, fetches transcripts, translates Hindi to English via Gemini, strips timestamps, stores clean `.txt` files in `raw_files`. Metadata in `pipeline.youtube_raw_transcript_data`.

The extraction pipeline turns these unstructured text files into clean, FK-resolved, human-reviewed structured data committed to `mobile_specs`.

---

## Technology Stack

| Component | Technology | Notes |
|---|---|---|
| Extraction — Run A + B | **Custom `call_gemini_json()`** | Direct Gemini JSON mode, one call per extraction |
| LLM — Extraction | `gemini-2.5-flash-lite` (`EXTRACTION_MODEL`) | Replaces LangExtract's internal `gemini-2.5-flash` calls. Flash-lite is sufficient for deterministic schema extraction and is 4× cheaper. Fallback to `gemini-2.5-flash` can be added via config if quality issues are observed on complex phones. |
| LLM — Enrichment | `gemini-2.5-flash-lite` with Google Search | `call_gemini_grounded()` — unchanged |
| LLM — YouTube filter | `gemini-2.5-flash-lite` | Stage 2 relevance classifier — unchanged |
| SDK | `google-genai` (new) | Already initialised as `_client` singleton in `gemini_client.py` |
| API framework | FastAPI | Async throughout |
| Rate limiting | `slowapi` | `/run-a`, `/run-b` at 10/min; `/run-all` at 5/min |
| Database | Supabase Postgres | `pipeline` schema for state; `mobile_specs` for committed data |
| File storage | Supabase Storage — private `raw_files` bucket | Signed URLs generated at access time (60s TTL), used once, discarded |
| Fuzzy matching | `python-Levenshtein` | Normaliser FK resolution |
| Schema validation | Pydantic v2 | Layer 1 (pre-UI) and Layer 3 (pre-commit) |

---

## Architecture Overview

```
                    ┌─────────────────────────────────────┐
                    │  Two upstream pipelines (existing)   │
                    │  Web scraper  │  YouTube transcripts │
                    └──────────────┬──────────────────────┘
                                   │ raw_files bucket (markdown + .txt)
                                   ▼
                    YouTube Transcript Cap (upstream)
                    (signal_strength ranking → soft cap applied
                     BEFORE transcript fetch, in youtube_search_orchestrator.py)
                                   │
                                   ▼
                    Auto Pre-Extraction Validation
                    (triggered automatically on EVERY run trigger)
                    (single check before asyncio.gather in run-all)
                           │ can_proceed=TRUE
                    ┌──────┴──────┐
                    ▼             ▼
                  Run A         Run B          ← parallel via asyncio.gather
              (custom JSON)  (custom JSON)
              1 call, top-3    N calls, semaphore(5)
              transcripts      all available transcripts
                    │             │
                    └──────┬──────┘
                           ▼
                     Normalisation
                           ▼
                     Gap Analysis
                           ▼
                     Enrichment
                           ▼
                     Conflict Resolution
                           ▼
                 [Layer 1] Pre-UI Validation (Pydantic)
                           ▼
                 final_merged_json assembled
                           ▼
               ┌───── Admin Approval Gate ─────┐
               │   Jarvis UI — Spec review      │
               │   Jarvis UI — Experience review│
               │   [Layer 2] Zod live validation│
               │   5-condition commit gate      │
               └───────────┬───────────────────┘
                           ▼
                 [Layer 3] Pre-Commit Validation
                           ▼
                  Atomic DB Commit
                  mobile_specs schema + pipeline.phone_experiences
                           ▼
                          Run C  ← fires asynchronously after commit
                           ▼
                  Vector Pipeline readiness endpoint
```

---

## YouTube Transcript Cap — Upstream Cost and Quality Control

### Why Upstream Control Is the Correct Design

The transcript cap is applied inside `youtube_search_orchestrator.py` **after Stage 2 LLM filtering and before videos are upserted into `youtube_video_url_registry`**. Videos beyond the cap are never registered, never fetched, and never reach extraction.

**Filtering vs extraction-time control:**
- Filtering (upstream, before upsert): videos are evaluated and ranked by content quality signals, then only top-N are registered. The rest are discarded permanently. Zero cost from transcript fetch or extraction for discarded videos.
- Extraction-time control (downstream, inside Run B): all transcripts are fetched and stored, then only top-N are passed to `call_gemini_json()`. Fetch cost and storage cost are paid for all transcripts even for the discarded ones.

Upstream is strictly better for this pipeline because Firecrawl proxy bandwidth, YouTube API quota, and Supabase Storage are all consumed before extraction. Wasting them on low-signal videos is pure cost with no quality benefit.

### signal_strength Field (Stage 2 LLM Enhancement)

The existing Stage 2 LLM filter (`youtube_llm_filter.py`) classifies each video for relevance. In v5, the output schema is extended with a `signal_strength` field:

```python
{
    "is_relevant":     True,
    "primary_subject": "Samsung Galaxy S25 Ultra",
    "confidence":      "high",
    "signal_strength": "high",   # NEW in v5
    "reason":          "Dedicated in-depth hands-on review"
}
```

**signal_strength values:**
- `high` — dedicated in-depth review, hands-on, unboxing, camera test, or long-term review of ONLY this phone
- `medium` — partial coverage: brief hands-on, first impressions, or head-to-head comparison with exactly one other phone
- `low` — passing mention, list video ("top 5 phones"), or group comparison with 3+ phones

### Cap Application

### YouTube Pre-Filter Cap (Before Stage 2)

```python
_PRE_FILTER_CAP = 20
all_videos = all_videos[:_PRE_FILTER_CAP]
```
Limits the number of LLM classification calls.
Prevents cost explosion on popular phones.

After the Stage 2 filter runs and before upsert, `_apply_transcript_cap()` sorts surviving videos by signal quality and retains only the top N:

```python
_SIGNAL_RANK:     {"high": 0, "medium": 1, "low": 2}
_CONFIDENCE_RANK: {"high": 0, "medium": 1, "low": 2}
Sort key: (signal_rank, confidence_rank)  # ascending = best first
```

**Suggested cap values by phone category (configurable via `_TRANSCRIPT_CAP_DEFAULT`):**
- Flagship: 10–12 transcripts
- Midrange: 8–10 transcripts
- Budget: 4–6 transcripts

The cap is configured as `_TRANSCRIPT_CAP_DEFAULT = 10` as a safe default until per-phone category tagging is implemented. Run B processes all capped transcripts without a further cap — the upstream limit controls volume.

---

## Supabase Storage Access Pattern

All raw files live in the `raw_files` private bucket. The pipeline schema stores only integer IDs — never file paths or signed URLs directly.

### File Naming (from `path_builder.py` — do not modify)

**Scraped markdown:**
```
{brand_slug}/{model_slug}/official/{brand_slug}-{model_slug}-official-{timestamp}.md
{brand_slug}/{model_slug}/GSMarena/{brand_slug}-{model_slug}-gsm-{timestamp}.md
{brand_slug}/{model_slug}/Smartprix/{brand_slug}-{model_slug}-smartprix-{timestamp}.md
```

**Transcript files:**
```
{brand_slug}/{model_slug}/processed_transcripts/{prefix}-processed.txt
{brand_slug}/{model_slug}/processed_transcripts/{prefix}-translated.txt  ← Hindi
```

### Access Pattern

1. Backend generates a 60-second signed URL from the stored path via `fetch_file_content()`
2. HTTP GETs the content; signed URL is discarded — never stored, never logged, never passed to frontend
3. Evidence tooltips resolve `raw_id` integers to signed URLs at render time only

---

## Custom Extraction Engine

### One Call Per Extraction

```python
EXTRACTION_MODEL = "gemini-2.5-flash-lite"

async def call_gemini_json(
    system_prompt: str,         # ECD (Run A) or experience system prompt (Run B)
    user_content: str,          # assembled sources (Run A) or single transcript (Run B)
    output_schema: type,        # response_schema must be a Pydantic model class (NOT a dict).
                                # The Gemini SDK requires a structured schema object (Pydantic or equivalent).
                                # Passing a raw dict will fail or disable schema enforcement.
    temperature: float = 0.1,   # 0.1 for Run A (deterministic); 0.3 for Run B
    max_retries: int = 3,
) -> dict:
```

`EXTRACTION_MODEL = "gemini-2.5-flash-lite"` is defined in `gemini_client.py`. This explicitly replaces LangExtract's internal `gemini-2.5-flash` calls. Flash-lite is sufficient for structured extraction and reduces cost ~4×. The model constant is the single source of truth — changing it here changes it for both Run A and Run B.

Retry schedule: 2s → 4s → 8s on 429 and transient 5xx.

### Timeout Settings

| Run | Timeout | Rationale |
|---|---|---|
| Run A | `asyncio.wait_for(..., timeout=60.0)` | Single call; 60s is generous for 8–15s typical latency |
| Run B | `asyncio.wait_for(..., timeout=45.0)` | Transcript-only input is smaller; 45s is safe |

The 300s timeout from v4 was needed for AFC chains (60–90s per chain). Single-call extraction does not need it.

---

## Run A — Spec Extraction

### Top-3 Transcripts

Run A uses the **top 3 transcripts** by `channel_reliability_score DESC`, then `file_size_bytes DESC` as tiebreaker. All three are appended LAST in the source concat order, after all scraped sources. All three share Priority 2 in conflict resolution. If transcripts conflict with each other, the most specific claim wins — the model records the `raw_transcript_id` of the winning value in `_source`.

The DB column is `raw_transcript_ids JSONB NOT NULL DEFAULT '[]'` (see Database_migration.md Migration 1).

### Source Assembly

`assemble_run_a_input()` concatenates sources in this order:

```
1. OEM official markdown       (raw_id=N, site_name='official')
2. GSMArena markdown           (raw_id=N, site_name='gsmarena')
3. Smartprix markdown          (raw_id=N, site_name='smartprix')
4. DeviceSpecifications        (raw_id=N, if available)
5. Any other aggregator
6. Transcript 1 (best)         (raw_transcript_id=N)
7. Transcript 2                (raw_transcript_id=N, if available)
8. Transcript 3                (raw_transcript_id=N, if available)
```

Each section is wrapped in exact-format headers:
```
--- SOURCE: {site_name} (raw_id={N}) ---

{file_content}

```
```
--- SOURCE: transcript (raw_transcript_id={N}) ---

{transcript_content}

```

The model reads these headers to understand which source each block came from, enabling correct `_source` attribution in its output. There is **no `_build_source_section_offsets()` function** in v5 — source attribution comes entirely from inline `_source` tags in the model's JSON output, not from character-offset mapping. `_build_source_section_offsets()` was a LangExtract-era construct and has been removed.

**Duplicate site_name guard:** If two `raw_scraped_data` rows share the same `site_name` for a phone, raise `ValueError` before fetching.

**Partial fetch tolerance:** Log warnings for failed individual sources; only raise if ALL sources fail.

**Translation check:** For each transcript, if `translation_status = 'translation_complete'`, use `translated_transcript_path`; otherwise use `processed_transcript_path`.

### Phone Type Detection

```python
_FLIPPABLE_KEYWORDS = frozenset({"flip", "razr"})
_FOLDABLE_KEYWORDS  = frozenset({"fold", "find n"})

def _detect_phone_type(model_name: str) -> str:
    lower = model_name.lower()
    if any(k in lower for k in _FLIPPABLE_KEYWORDS):
        return "flippable"
    if any(k in lower for k in _FOLDABLE_KEYWORDS):
        return "foldable"
    return "standard"
```

### Display Position Rule (v5 — Single Invariant)

All foldable and flippable phones use the same display position assignment. No conditional logic based on form factor:

| display_type | display_position | Applies to |
|---|---|---|
| `"Inner"` | `"Primary"` | All foldable and flippable types |
| `"Cover"` | `"Secondary"` | All foldable and flippable types |
| `"Main"` | `"Primary"` | Standard single-screen phones |

**Why a single rule:** "Inner" is always the screen the user primarily interacts with when the device is open. A single invariant prevents downstream bugs in the normaliser, commit orchestrator, and admin UI that would arise from conditional position logic. Eliminates the previous v4 behaviour where book-folds had Cover=Primary.

**display_type** describes what the screen physically is. **display_position** describes its role in the data model. Both are structural fields — no `_source` tag required.

### ECD (Extraction Context Document)

The ECD is the system prompt for Run A. Four-layer structure cached per `(phone_type, has_transcript)`:

```
Layer 1 — Base task statement (~150 chars, invariant)
Layer 2 — Source priority block + phone-type rules + disambiguation + 14 critical rules
Layer 3 — Reduced YAML rules (camera, AI, cellular, lookup matching, SAR, charger)
Layer 4 — Phone-type display rules:
          Standard:   1 display, no folded dimensions
          Foldable:   displays[0]=Inner/Primary, displays[1]=Cover/Secondary, folded dims required
          Flippable:  displays[0]=Inner/Primary, displays[1]=Cover/Secondary, folded dims required
```

The ECD explicitly forbids Run C calculated fields:
```
FORBIDDEN — NEVER EXTRACT:
  displays[*].ppi                      → computed: sqrt(h²+w²) / size_inch
  camera_lenses[*].sensor_size_decimal → computed: 1.0 / sensor_size_denominator
```

**ECD Admin Endpoints** (for managing the ECD cache without restarting the server):

- `POST /admin/ecd/refresh` — forces ECD regeneration from live `pg_description` comments. Use after updating schema column descriptions in Postgres.
- `GET /admin/ecd/preview` — returns the full current ECD as plain text. Use to debug extraction behaviour by seeing exactly what the model receives as its extraction guide.

Both endpoints require admin authentication (`X-API-Key` header).

### Evidence JSON Construction — Two-Layer Approach

**Layer 1 — LLM output:** For every non-null scalar field, the model returns an inline `_source` tag:

```json
"panel_type": {"value": "Dynamic AMOLED 2X", "_source": {"raw_id": 15, "evidence_text": "Dynamic AMOLED 2X display with 120Hz"}},
"charger_in_box": {"value": false, "_source": {"raw_transcript_id": 7, "evidence_text": "Samsung does not include a charger in the box with the Indian unit"}}
```

`evidence_text` must be a verbatim substring of the source document — not paraphrased. Junction table arrays (display_features, audio_codecs, bands_5g, etc.) are plain arrays without `_source` wrappers.

**Layer 2 — Backend enrichment (`spec_json_builder.py`):** After stripping `_source` tags to produce `partial_json`, the builder locates each `evidence_text` in the assembled source string.

```python
def _normalize_text(text: str) -> str:
    import re
    return re.sub(r'\s+', ' ', text).strip()
```

Before matching evidence_text, both the source string and evidence_text must be normalized by collapsing whitespace sequences. If exact match fails, attempt normalized matching. Without normalization, char_start/char_end will frequently be null for multi-line content.

```python
char_start = assembled_source_string.find(evidence_text)
char_end   = char_start + len(evidence_text) if char_start != -1 else None
```

If `str.find()` returns -1 (model paraphrased despite instructions), `char_start` and `char_end` are stored as `null`. The hover tooltip still works; the click-to-highlight feature is gracefully disabled for that field only.

**Final `evidence_json` entry stored in DB:**

```json
{
  "displays[0].panel_type": {
    "evidence_text":     "Dynamic AMOLED 2X display with 120Hz",
    "char_start":        1240,
    "char_end":          1278,
    "source_type":       "scraped",
    "raw_id":            15,
    "raw_transcript_id": null,
    "grounded":          true
  },
  "charging.charger_in_box": {
    "evidence_text":     "Samsung does not include a charger in the box with the Indian unit",
    "char_start":        8430,
    "char_end":          8496,
    "source_type":       "transcript",
    "raw_id":            null,
    "raw_transcript_id": 7,
    "grounded":          true
  }
}
```

**Admin UI behaviour:**
- **Hover over a field** → tooltip shows `evidence_text` + source label
- **Click on a field** → right pane scrolls to `char_start` and highlights characters `char_start`–`char_end` in the source document

**Ungrounded rate check:** If more than 20% of non-null field values lack a `_source` tag, log a warning recommending prompt quality review. Ungrounded fields appear in `partial_json` with no evidence entry — admin sees the value but with a greyed-out tooltip indicator.

### spec_json_builder Assembly Logic

**CRITICAL REWRITE NOTE:**
`spec_json_builder.py` must be **rewritten from scratch**.
Remove all references to:
- `lx.data.Extraction`
- `.char_interval`
- `.extraction_class`
- `.attributes`
- `.extraction_text`

The v5 pipeline operates on dict-based JSON output from Gemini, not LangExtract objects.
Therefore, spec_json_builder must be fully reimplemented using the new input format.
Only high-level concepts are retained (first-seen-wins, array grouping, dedup, Run C string matching),
not the original implementation.

1. **Strip `_source` tags** recursively — `partial_json` must contain plain values only
2. **Compute `char_start`/`char_end`** for each grounded field via `str.find(evidence_text, assembled_source_string)`
3. **Strip Run C fields** — `displays[*].ppi` and `camera_lenses[*].sensor_size_decimal`
4. **Single-entity sections** (`chipset`, `body`, `charging`, etc.): first-seen-wins
5. **Indexed array sections** (`variants[]`, `displays[]`, `camera_lenses[]`): group by index, sort arrays
6. **`extra_feature[]`**: append-all, deduplicate by `feature_name`
7. **`in_the_box_item[]`**: structured objects `{item_name, item_specification, quantity}`, deduplicate by `item_name`
8. **Array completeness monitor** (log-only, never blocking):

```python
_ARRAY_MINIMUMS = {
    "network.bands_4g":             6,
    "network.bands_5g":             4,
    "displays[0].display_features": 2,
    "camera_lenses":                1,
    "audio.audio_codecs":           3,
}
```

---

## Run B — Experience Extraction

### Purpose

Run B extracts subjective reviewer observations from YouTube transcripts. Each transcript produces a set of `phone_experiences` rows. Run B uses **all available transcripts** after the upstream cap is applied by `youtube_search_orchestrator.py` — no further cap inside extraction.

### Single-Call Per Transcript

```python
async with _RUN_B_SEMAPHORE:   # asyncio.Semaphore(5)
    result = await asyncio.wait_for(
        call_gemini_json(
            system_prompt=EXPERIENCE_SYSTEM_PROMPT,
            user_content=transcript_text,
            output_schema=RUN_B_OUTPUT_SCHEMA,
            temperature=0.3,
        ),
        timeout=45.0
    )
```

`call_gemini_json()` is natively async — no `asyncio.to_thread()` wrapper needed.

### Parallel Architecture

```python
import os
workers = int(os.environ.get("WEB_CONCURRENCY", 1))
if workers > 1:
    raise RuntimeError(
        "Extraction pipeline must run with --workers 1. "
        "Semaphore is process-local and not shared across workers."
    )
```
Multiple workers break concurrency limits and cause rate limit errors.

```
run_experience_extraction_batch()
    │
    ├── Mark existing active rows as superseded (see below)
    ├── Gate check ONCE for the whole batch
    │
    └── asyncio.gather(*[_run_single_transcript(t) for t in transcripts],
                       return_exceptions=True)
        Each task: async with _RUN_B_SEMAPHORE → call_gemini_json()
```

### Supersede Model (v5 — replaces append-only)

When Run B is re-triggered for a phone, the batch entry point **marks all existing active rows as superseded before inserting new ones**:

```python
async def run_experience_extraction_batch(url_registry_id, ...):
    # Step 1: Gate check FIRST — abort if can_proceed=FALSE
    # Step 2: Supersede existing active rows (only after gate passes)
    await db.execute(
        "UPDATE pipeline.phone_experiences "
        "SET is_superseded = TRUE "
        "WHERE url_registry_id = $1 AND is_superseded = FALSE",
        url_registry_id
    )
    # Step 3: Proceed with extraction batch
```

Supersede must never execute before gate validation.
Otherwise, valid approved data may be lost if the gate fails.

**Why supersede instead of delete:**
Old rows are retained for audit purposes. The `is_superseded = TRUE` flag makes them invisible to the admin, the commit orchestrator, and the vector pipeline — without losing historical run data.

**What resets after supersede:**
- `experience_human_approved` → `FALSE` (admin must re-review)
- `experience_entries_reviewed` → `FALSE`
- The admin sees only the new active rows in the experience review panel

### Experience Deduplication — Prompt-Level (v5)

**Problem:** Multiple transcripts often express the same meaning with different wording:
```
"Battery lasts all day"
"Battery easily lasts a full day"
"Battery backup is excellent"
```
or:
```
"Camera is good in daylight"
"Daylight photos are sharp"
"Photos come out crisp in good lighting"
```

Without deduplication, each of these becomes a separate row — polluting the DB, creating admin review fatigue, and degrading vector search quality.

**v5 approach — prompt-level dedup (ECD + system prompt instructions):**

The `EXPERIENCE_SYSTEM_PROMPT` includes explicit merge instructions:

```
DEDUPLICATION RULES:
- Merge semantically similar experiences into ONE statement.
- Do not repeat the same meaning using different wording.
- Prefer the most informative and complete phrasing when merging.
- Avoid redundant variations of the same observation.

EXAMPLES OF WHAT TO MERGE:
  "Battery lasts all day" + "Battery easily lasts a full day" → ONE entry
  "Camera is good in daylight" + "Daylight photos are sharp" → ONE entry
```

**Limitation:** LLM-level dedup is not perfect. Near-duplicates with slightly different framing may still pass through. The partial unique index on `(url_registry_id, experience_text) WHERE is_superseded = FALSE` (see Database_migration.md Migration 5) catches exact-text duplicates as a database-level backstop.

**Future enhancement (not in v5):** Backend semantic dedup using embedding similarity or heuristic text distance can be added as a post-processing step in `_parse_experiences()` if prompt-level dedup proves insufficient at scale.

### Post-Extraction Processing

1. Confidence filter — entries below 0.50 discarded
2. Category normalisation — lowercase input map prevents `.title()` bugs (`"In the Box"` not `"In The Box"`)
3. Exact-text deduplication on normalised `experience_text` (within a single run)
4. FK resolution — `category_id` from `phone_experience_categories`
5. Bulk insert to `pipeline.phone_experiences`

---

## Pre-Extraction Validation Gate

### Auto-Trigger Behaviour

The validation gate runs automatically at the start of every extraction trigger — `/run-a`, `/run-b`, `/run-all`. The admin does not need to manually validate first.

For `/run-all`, the gate runs once before `asyncio.gather()`. One clean 422 if it fails — not one error per run.

The DB writes `validated_by = 'auto_pre_run'` (see Database_migration.md Migration 2).

### Gate Rules

| Rule | Condition | Severity |
|---|---|---|
| No unattempted URLs | Every registered URL has been attempted | Hard blocker |
| At least one success | At least one source with status scraped | Hard blocker |
| YouTube search done | At least one `youtube_search_log` with success status | Hard blocker |
| OEM scrape failed | OEM URL registered but failed | Warning only |
| No transcript | No `fetched_raw` transcripts | Warning only |

---

## Extraction API Endpoints

### Unified Request Model

```python
class ExtractionRequest(BaseModel):
    model_config = {"protected_namespaces": ()}
    auto_resolve:        bool
    brand:               str
    model_name:          str
    raw_source_ids:      list[int] = []
    raw_transcript_ids:  list[int] = []
    schema_version:      str = "v2"
```

`canonical_url_id` is never accepted from callers — always resolved internally from `brand + model_name`.

---

## Normalisation

Operates entirely on `spec_extraction_output.partial_json`. Unchanged from v4.

1. Discard `RUN_C_CALCULATED_FIELDS`
2. Scalar FK resolution via `LOOKUP_CACHE` (exact → fuzzy → staging)
3. Array FK resolution — deduplicate by PK, sort alphabetically
4. Unit suffix stripping — `"5000mAh"` → `5000`, `"8GB"` → `8`, `"f/1.8"` → `1.8`
5. Boolean coercion — `"true"/"yes"` → `True`
6. Range constraint validation — out-of-range → NULL + issue logged

`LOOKUP_CACHE` is built once at startup from all lookup tables. `POST /extraction/cache/refresh` forces a full rebuild.

---

## Gap Analysis

Walks normalised JSON, creates `pipeline.missing_fields_log` rows for every null scalar and empty array. Unchanged from v4.

---

## Enrichment

One `call_gemini_grounded()` call per pending gap field. Unchanged from v4.

**Confidence adjustment:**
- URL contains brand slug + model slug → factor 1.00
- URL contains brand slug only → × 0.85
- URL contains neither → × 0.80
- No URL (parametric) → × 0.85

---

## Conflict Resolution

Unchanged from v4.

| Case | Action |
|---|---|
| Fill | Run A null, enrichment non-null — apply, no conflict row |
| Concordant | Both non-null, equal — no action |
| Genuine conflict | Both non-null, different — auto-resolution rules |

**Auto-resolution order:**
1. Enrichment `oem_official` conf >= 0.85 AND Run A not from OEM → `kept_enrichment`
2. Run A from OEM AND enrichment not OEM AND Run A conf >= 0.85 → `kept_run_a`
3. Confidence delta >= 0.20 → keep higher
4. All else → `flagged` for admin

---

## Three Validation Layers

### Layer 1 — Pre-UI (Pydantic, backend, post-conflict)

Hard gate before admin UI opens. Checks schema structure, required arrays, type correctness, secondary array indices. Zero API cost.

### Layer 2 — Live Human (Zod, frontend)

Fires inline as admin types. Range sanity, type coercion, referential consistency. Never blocks — warns and highlights.

### Layer 3 — Pre-Commit (Pydantic + live DB)

After approval, before transaction opens:
- Re-runs Layer 1 on post-edit `final_json`
- FK pre-resolution: every `SCALAR_FK_MAP` field must be NULL or a `LOOKUP_CACHE` value
- Five-condition gate re-read from live DB
- All non-superseded, non-suppressed `phone_experiences`: non-null `experience_text`, confidence >= 0.50

---

## Five-Condition Commit Gate

| Condition | Meaning |
|---|---|
| `has_unresolved_conflicts = FALSE` | All flagged conflicts resolved |
| `pending_staging_values = 0` | All unknown FK values resolved |
| `spec_human_approved = TRUE` | Admin approved spec data |
| `experience_human_approved = TRUE` | Admin approved experiences |
| `experience_entries_reviewed = TRUE` | Each experience entry reviewed |

Re-read from live DB in Layer 3 — UI state cannot bypass the gate.

### Staging Deadlock Prevention

If a staging entry remains unresolved, the phone is blocked indefinitely by condition 2. Two escape mechanisms:

**Normal resolution (preferred):** Admin resolves via `POST /approval/staging/resolve` — maps the unknown value to an existing lookup entry or inserts a new lookup row.

**Commit with NULL (override):** If a staging value is genuinely unresolvable (e.g. a non-standard sensor type with no valid lookup match), the admin can choose "Commit with NULL" from the staging queue UI. This writes the field as NULL in `final_merged_json`, clears the `pending_staging_values` counter for that entry, and allows the commit gate to proceed. NULL is the correct committed state for an unresolvable unknown — storing a raw string in a lookup FK column would violate schema integrity.

commit_as_null must be a first-class status.
Do NOT remap it to 'rejected', as it represents a different semantic meaning.

```sql
ALTER TABLE pipeline.lookup_value_staging
DROP CONSTRAINT IF EXISTS chk_staging_status;

ALTER TABLE pipeline.lookup_value_staging
ADD CONSTRAINT chk_staging_status CHECK (
    status IN (
        'pending_review',
        'inserted_new',
        'mapped_to_existing',
        'rejected',
        'committed_as_null'
    )
);
```

After 7 days without admin action on a staging entry, the "Commit with NULL" option becomes highlighted in the admin UI to prevent indefinite pipeline blocking.

---

## Admin Approval Interface

API key authentication (`X-API-Key` against `ADMIN_API_KEY`) on all `/approval/*` routes.

### Spec Review

- `GET /approval/phones` — phones ready for review
- `GET /approval/phone/{final_id}` — full approval package
- `GET /approval/evidence/{final_id}/{field_path}` — hover tooltip (graceful null if no grounding)
- `GET /approval/evidence-table/{final_id}` — all evidence entries as structured table
- `POST /approval/spec/override` — inline edit; logs to `admin_field_overrides`
- `POST /approval/resolve-conflict` — human conflict resolution
- `POST /approval/spec/approve`

### Evidence Hover and Click-to-Highlight

**`GET /approval/evidence/{final_id}/{field_path}`** returns:

```json
{
  "evidence_text": "Dynamic AMOLED 2X display with 120Hz",
  "char_start":    1240,
  "char_end":      1278,
  "source_type":   "scraped",
  "source_label":  "GSMArena (raw_id=15)",
  "raw_id":        15,
  "grounded":      true
}
```

**Admin UI behaviour:**
- **Hover** over any spec field → tooltip shows `evidence_text` + source label
- **Click** on any spec field → right pane scrolls to character position `char_start` in the source document and highlights characters `char_start`–`char_end`
- If `char_start = null` (model paraphrased): hover tooltip still shows evidence_text; click behaviour is disabled and a note says "Exact position unavailable"
- If `grounded = false`: greyed-out tooltip indicator, no hover content

### Experience Review

- `GET /approval/experiences/{url_registry_id}` — active (`is_superseded = FALSE`) experiences grouped by category
- `POST /approval/experience/edit` — edit `experience_text` or `sentiment` only; `evidence_quote` immutable
- `POST /approval/experience/suppress`
- `POST /approval/experiences/approve`

### Staging Queue

- `GET /approval/staging-queue?url_registry_id={id}`
- `POST /approval/staging/resolve`

**`POST /approval/staging/resolve` — Back-Propagation (Critical):**

When the admin resolves a staging entry, the resolution must propagate to ALL downstream JSON artifacts that contain the unresolved value. The entire operation runs inside a single Postgres transaction:

```python
async with db.transaction():
    if resolution == "inserted_new":
        new_id = await db.execute(f"INSERT INTO {target_lookup_table} ...")
        resolved_id = new_id
    elif resolution == "mapped_to_existing":
        resolved_id = existing_row_id
    elif resolution == "commit_as_null":
        resolved_id = None  # field will be NULL in final commit

    # Update staging row
    await db.execute("UPDATE pipeline.lookup_value_staging SET status=... WHERE staging_id=...")

    def _field_path_to_pg_list(field_path: str) -> list[str]:
        """
        Convert 'displays[0].panel_type' → ["displays", "0", "panel_type"]
        This must be passed directly to Postgres as a text[] parameter.
        """
        import re
        parts = re.split(r'[.\[\]]+', field_path)
        return [p for p in parts if p]

    # CRITICAL: Patch normalized_spec_json at the affected field path
    # jsonb_set must receive a native array (list[str]) parameter.
    # Do NOT pass a brace-formatted string with ::text[] casting.
    await db.execute(
        "UPDATE pipeline.spec_extraction_output "
        "SET normalized_spec_json = jsonb_set(normalized_spec_json, $field_path::text[], $resolved_value::jsonb) "
        "WHERE output_id = $output_id"
    )

    # CRITICAL: Patch final_merged_json at the affected field path
    await db.execute(
        "UPDATE pipeline.final_merged_json "
        "SET final_json = jsonb_set(final_json, $field_path::text[], $resolved_value::jsonb) "
        "WHERE final_id = $final_id"
    )

    # Update pending_staging_values counter on final_merged_json
    # Recomputing the counter from source-of-truth ensures correctness under concurrent updates.
    # This avoids lost updates and permanent commit blocking.
    await db.execute(
        "UPDATE pipeline.final_merged_json "
        "SET pending_staging_values = ("
        "    SELECT COUNT(*) "
        "    FROM pipeline.lookup_value_staging "
        "    WHERE final_id = $1 AND status = 'pending_review'"
        ") "
        "WHERE final_id = $final_id"
    )
    # COMMIT
```

**Why back-propagation is required:** Without it, the admin resolves the staging entry (e.g. maps an unknown `processor_id` to an existing lookup row), but `final_merged_json` still contains the raw unresolved string. The commit gate's `pending_staging_values = 0` condition would pass, but the Layer 3 FK pre-resolution check would fail because the raw string is not a valid LOOKUP_CACHE entry. The data committed to `mobile_specs` would be incorrect. Back-propagation ensures `final_merged_json` always reflects the current resolved state.

---

## Atomic DB Commit

One atomic Postgres `BEGIN/COMMIT` transaction. Any failure triggers full `ROLLBACK`.

Write order: `brands → chipsets → phones → variant[] → phone_displays[] + display_features[] → body_features → charging_specs + charger_technologies[] → audio + audio_codecs[] → sensors + phone_sensors[] → connectivity + wifi_technologies[] + location_services[] + usb_features[] → network + network_bands[] + cellular_features[] → camera_overview → camera_lens_specs[] + lens_stabilization[] + phone_camera_features[] → os_and_security + biometrics[] + unlock_methods[] + security_features[] → certifications + ip_ratings[] + video_certifications[] + audio_certifications[] → ai_capabilities + phone_ai_features[] → phone_extra_features[] → phone_box_contents[]`

**Experience rows committed:** `WHERE is_suppressed = FALSE AND is_superseded = FALSE`

### DATA CORRECTNESS: is_superseded Filter

All queries operating on phone_experiences MUST include:
`is_superseded = FALSE`

Specifically:
* commit step (`_mark_experiences_committed`)
* `fetch_experiences_for_phone`
* any admin or API queries

Superseded rows must never be treated as active data.
Failing to filter them leads to incorrect verification and UI inconsistencies.

Final write: `pipeline.url_registry.status = 'stored_mainDB'` ← commit marker

After successful commit: `asyncio.create_task(_run_inference_safely())` — non-blocking.

---

## Run C — Inference Engine

Zero LLM cost. Pure Python rules from `pipeline.lookup_inference_rules`. Idempotent (upserts on `(model_id, rule_id)`). Fired asynchronously after commit.

**Inverse metrics (always MIN for lower-is-better):**
- Aperture (f-number) → MIN
- SAR head/body → MIN
- Fabrication node → MIN
- Battery capacity → MAX
- PWM frequency → MAX

---

## Vector Pipeline Readiness

`GET /pipeline/embedding-payload/{url_registry_id}` — returns experiences (`confidence >= 0.75`, `is_suppressed = FALSE`, `is_superseded = FALSE`), inferences (`is_suppressed = FALSE`), and `specs_summary` from committed `mobile_specs` data.

---

## Startup Sequence

```
1. validate_config()
   ├── Check 6 required env vars (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
   │   FIRECRAWL_API_KEY, YOUTUBE_DATA_API_KEY, GEMINI_API_KEY, ADMIN_API_KEY)
   │   Note: LANGEXTRACT_API_KEY removed
   └── Run extraction examples coverage check (run_coverage_check())

2. pre_warm_ecd()
   ├── Load spec_template.yaml
   └── Load ecd_disambiguation.yaml (fail-fast on parse errors)

3. await build_lookup_cache()

4. Attach slowapi rate limiter
5. Include all routers
6. Server ready
```

---

## What Is Removed Versus v4

| Removed | Reason |
|---|---|
| `langextract` pip dependency | Replaced by custom `call_gemini_json()` |
| `LANGEXTRACT_API_KEY` env var | Not needed |
| `langextract_run_a.py` | Replaced by `extraction_run_a.py` |
| `langextract_run_b.py` | Replaced by `extraction_run_b.py` |
| `_build_source_section_offsets()` | LangExtract char-interval mapping removed; v5 uses inline `_source` tags |
| `lx.visualize()` visualization endpoint | Replaced by `evidence-table` + click-to-highlight |
| `asyncio.to_thread()` for extraction | Not needed — `call_gemini_json()` is native async |
| JSONL storage | Not needed |
| AFC timeout (300s) | Replaced by Run A=60s, Run B=45s |
| `append-only` Run B behaviour | Replaced by supersede model (`is_superseded` column) |

## What Is Unchanged From v4

- Normalisation, gap analysis, enrichment, conflict resolution
- All three validation layers
- Five-condition commit gate (with added staging deadlock / Commit with NULL)
- Admin approval interface (except visualization endpoint)
- Atomic DB commit (except experience row filter adds `is_superseded = FALSE`)
- Run C inference engine
- Vector readiness endpoint (adds `is_superseded = FALSE` filter)
- `brand + model_name` public API contract
- `auto_resolve` toggle
- Cross-phone contamination guard
- Structured error codes
- Rate limiting
- `path_builder.py` — do not modify
- `storage_service.py`
- `ecd_generator.py`
- `gemini_client.py` call_gemini_grounded()
