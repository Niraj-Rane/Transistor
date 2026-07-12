# Extraction Pipeline — Backend Development Roadmap
## Version 5 — Custom Gemini Extraction Architecture

You are building the FastAPI backend for the Antigravity phone specifications extraction pipeline.
**This is a migration from LangExtract (v4) to a custom Gemini JSON extraction pipeline (v5).**
Build one task at a time. Do not proceed to the next task until the current one is complete.
Each phase is isolated by design. Do not combine phases.

---

## Using Obsidian MCP

You have access to the Obsidian MCP. Use it to read existing backend files when you need to check current implementations.

**When to use Obsidian MCP:**
- Checking a specific function signature before calling it: use `obsidian_get_file_contents` on the relevant service file
- Verifying a DB column name before writing a query: use `obsidian_get_file_contents` on `Pipeline_schema_SQL_queries.md` or `Mobile_schema_SQL_queries.md`
- Checking if a repository function exists: use `obsidian_get_file_contents` on `extraction_repository.py`

**When NOT to use:** When you already have the file in context, or for lookup table values inferable from schema.

---

## Project Context (Read First)

- **Database:** Supabase Postgres. Extraction state: `.schema("pipeline")`. Committed data: `.schema("mobile_specs")`.
- **Storage:** Supabase Storage, private bucket `raw_files`. Never store signed URLs. 60s TTL, generate at access time, use once, discard.
- **Extraction Engine (v5):** Custom `call_gemini_json()` in `gemini_client.py`. One Gemini call per extraction. JSON mode + Pydantic validation. Replaces LangExtract entirely.
- **Model:** `EXTRACTION_MODEL = "gemini-2.5-flash-lite"` defined in `gemini_client.py`. This replaces LangExtract's internal `gemini-2.5-flash`. Flash-lite is sufficient for deterministic structured extraction and is 4× cheaper. Fallback to flash can be added via config flag if needed.
- **Enrichment model:** `gemini-2.5-flash-lite` via `call_gemini_grounded()` — unchanged.
- **SDK:** `google-genai` (new SDK). Already initialised as `_client` singleton in `gemini_client.py`.
- **Run A transcripts:** Top 3 by `channel_reliability_score DESC`, then `file_size_bytes DESC`. Stored as JSONB array `raw_transcript_ids`. Fewer if unavailable.
- **Run B transcripts:** ALL available transcripts after upstream cap. No per-extraction cap.
- **ECD:** Built at startup from `spec_template.yaml` + `ecd_disambiguation.yaml`. Cached per `(phone_type, has_transcript)`. Passed as `system_prompt` to `call_gemini_json()`.
- **Evidence (v5 — two-layer):** LLM returns `_source: {raw_id, evidence_text}`. Backend (`spec_json_builder.py`) computes `char_start`/`char_end` via `str.find()`. Final `evidence_json` contains both layers. `evidence_text` must be verbatim — no paraphrasing.
- **Display position rule (v5 — single invariant):** Inner=Primary, Cover=Secondary for ALL foldable/flippable types. No conditional logic based on form factor. `display_type` stays as physical descriptor.
- **Run B supersede:** New `is_superseded BOOLEAN NOT NULL DEFAULT FALSE` column on `phone_experiences`. Re-runs mark old active rows `is_superseded=TRUE` before inserting new ones. All queries operating on phone_experiences MUST include: `is_superseded = FALSE`. Specifically mention: commit step (`_mark_experiences_committed`), `fetch_experiences_for_phone`, any admin or API queries. Superseded rows must never be treated as active data. Failing to filter them leads to incorrect verification and UI inconsistencies.
- **Dedup:** Run B prompt-level dedup via ECD instructions. Partial unique index `(url_registry_id, experience_text) WHERE is_superseded=FALSE` as DB backstop.
- **Staging back-propagation:** `POST /approval/staging/resolve` must patch both `normalized_spec_json` AND `final_merged_json` via `jsonb_set` in one transaction.
- **Staging deadlock:** "Commit with NULL" option available for unresolvable staging entries.
- **Timeouts:** Run A=60s, Run B=45s. (Was 300s in v4 for AFC chains.)
- **JSON structure:** Array notation for multi-row entities: `displays[]`, `variants[]`, `camera_lenses[]`.
- **Pre-extraction validation:** Auto-triggered at the start of every `/run-a`, `/run-b`, `/run-all` call. Writes `validated_by='auto_pre_run'`.
- **API contract:** `brand + model_name` as public inputs. `auto_resolve` toggle. Cross-phone contamination guard. Structured error codes.
- **Triggers:** All extraction runs are admin-triggered.
- **Schema versioning:** `extraction_schema_version` on run tables. Default `'v2'`.
- **Rate limiting:** `slowapi`. `/run-a` and `/run-b` at 10/minute. `/run-all` at 5/minute.
- **Environment vars:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `ADMIN_API_KEY`, `FIRECRAWL_API_KEY`, `YOUTUBE_DATA_API_KEY`. `LANGEXTRACT_API_KEY` is removed.
- **File naming:** Import `slugify`, `build_storage_paths`, `build_youtube_storage_paths`, `get_concat_order` from existing `path_builder.py`. Do not modify it.
- **`GATE_ERROR_PREFIX`** defined in `core/constants.py`.

---

## Project Folder Structure (v5)

```
app/
  main.py
  core/
    config.py
    constants.py
    supabase_client.py
  services/
    storage_service.py               # EXISTING — unchanged
    gemini_client.py                 # EXISTING — extend with call_gemini_json()
    ecd_generator.py                 # EXISTING — unchanged (ECD = system_prompt now)
    extraction_run_a.py              # NEW — replaces langextract_run_a.py
    extraction_run_b.py              # NEW — replaces langextract_run_b.py
    spec_json_builder.py             # MODIFY — two-layer evidence, char offsets
    normalizer.py                    # EXISTING — unchanged
    gap_analyzer.py                  # EXISTING — unchanged
    enrichment_orchestrator.py       # EXISTING — unchanged
    conflict_resolver.py             # EXISTING — unchanged
    validation_service.py            # EXISTING — minor update (remove lx dependency)
    inference_engine.py              # EXISTING — unchanged
    commit_orchestrator.py           # EXISTING — update experience row filter
  repositories/
    extraction_repository.py         # MODIFY — raw_transcript_ids, supersede
    mobile_specs_repository.py       # EXISTING — unchanged
  utils/
    path_builder.py                  # EXISTING — do not modify
  api/
    extraction.py                    # MODIFY — orchestrator calls, startup
    approval.py                      # MODIFY — staging back-propagation, deadlock, evidence-table, ECD endpoints
    admin_lookup.py                  # EXISTING — unchanged
    inference.py                     # EXISTING — unchanged
    scraper.py                       # EXISTING — unchanged
    youtube.py                       # EXISTING — unchanged
  config/
    spec_template.yaml               # EXISTING — unchanged
    ecd_disambiguation.yaml          # EXISTING — update dedup instructions
    field_mapping.py                 # EXISTING — unchanged
    extraction_examples_run_a_v2.py  # NEW — replaces langextract_examples_run_a_v2.py
    extraction_examples_run_b_v1.py  # NEW — replaces langextract_examples_run_b_v1.py
```

---

## DB Migration Required

Apply `Database_migration.md` before any v5 code changes. All 5 migrations must be applied:

1. `raw_transcript_ids JSONB` on `spec_extraction_runs` (replaces single FK)
2. `validated_by` constraint adds `'auto_pre_run'`
3. `jsonl_path` deprecation comment (optional)
4. `is_superseded BOOLEAN NOT NULL DEFAULT FALSE` on `phone_experiences` + index
5. Partial unique index `(url_registry_id, experience_text) WHERE is_superseded = FALSE`

Use Obsidian MCP to verify schema before writing queries:
```
obsidian_get_file_contents("raw_pipeline_dev/context_files/Pipeline_schema_SQL_queries.md")
```

---

## PHASE 0 — Gemini JSON Client Extension

### Task 0.1 — Extend gemini_client.py with call_gemini_json()

File: `app/services/gemini_client.py`

The existing file already has `_client`, `EXTRACTION_MODEL = "gemini-2.5-flash-lite"`, all exception classes, `_retry_with_backoff()`, and `call_gemini_grounded()`. Do NOT modify any of that. Add only `call_gemini_json()` below `call_gemini_grounded`.

**Note on `EXTRACTION_MODEL`:** If the existing file does not already have this constant defined, add `EXTRACTION_MODEL = "gemini-2.5-flash-lite"` near the top. This replaces the model that LangExtract was calling internally (`gemini-2.5-flash`). Flash-lite is sufficient for structured extraction and is the single source of truth for both Run A and Run B model selection.

```python
async def call_gemini_json(
    system_prompt: str,
    user_content: str,
    output_schema: type,
    temperature: float = 0.1,
    max_retries: int = 3,
) -> dict[str, Any]:
    """
    Calls Gemini with JSON mode enforced (response_mime_type="application/json").
    Used for all extraction calls: Run A (spec) and Run B (experience).

    One API call per extraction. No chaining, no AFC, no tool calling.

    Args:
        system_prompt:  ECD for Run A; experience system prompt for Run B.
        user_content:   Assembled sources string (Run A) or transcript text (Run B).
        output_schema:  response_schema must be a Pydantic model class (NOT a dict). 
                        The Gemini SDK requires a structured schema object (Pydantic or equivalent). 
                        Passing a raw dict will fail or disable schema enforcement.
        temperature:    0.1 for Run A (deterministic); 0.3 for Run B (expressive).
        max_retries:    Maximum retry attempts (backoff: 2s → 4s → 8s).

    Returns:
        Parsed dict matching output_schema structure.

    Raises:
        GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError.
    """

    async def _call():
        try:
            response = await _client.aio.models.generate_content(
                model=EXTRACTION_MODEL,
                contents=[
                    types.Content(
                        role="user",
                        parts=[types.Part(text=user_content)],
                    )
                ],
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    temperature=temperature,
                    response_mime_type="application/json",
                    response_schema=output_schema,
                ),
            )

            raw_text = response.text
            if raw_text is None:
                raise GeminiNonRetryableError(
                    "call_gemini_json: empty response (text=None)."
                )

            try:
                return json.loads(raw_text)
            except json.JSONDecodeError as exc:
                cleaned = _extract_json_object(raw_text)
                try:
                    return json.loads(cleaned)
                except json.JSONDecodeError:
                    raise GeminiNonRetryableError(
                        f"call_gemini_json: JSON decode failed: {exc}. "
                        f"Raw (first 300): {raw_text[:300]}"
                    ) from exc

        except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError):
            raise
        except Exception as exc:
            error_class = _classify_gemini_exception(exc)
            raise error_class(f"call_gemini_json error: {exc}") from exc

    return await _retry_with_backoff(_call, max_retries=max_retries)
```

---

## PHASE 1 — YouTube Transcript Cap

### Task 1.1 — Add signal_strength to youtube_llm_filter.py

File: `app/services/youtube_llm_filter.py`

**Why:** The cap in Task 1.2 ranks videos by signal quality. The existing Stage 2 classifier does not return signal_strength. This is a minimal targeted extension — do NOT change classification logic, retry logic, or concurrency.

**Step 1.1a — Update `_SYSTEM_PROMPT`** to add `signal_strength` to the JSON response schema at the end of the prompt:

```
Respond ONLY with a JSON object. No preamble. No markdown fences. No explanation outside JSON:
{
  "is_relevant": true or false,
  "primary_subject": "the phone this video is primarily about",
  "confidence": "high" or "medium" or "low",
  "signal_strength": "high" or "medium" or "low",
  "reason": "one sentence, plain English"
}

SIGNAL STRENGTH RULES:
  high   — dedicated in-depth review, hands-on, unboxing, camera test, or long-term
            review of ONLY this phone. Reviewer spent significant time with the device.
  medium — partial coverage: brief hands-on, first impressions, quick look, or
            comparison where this phone is one of exactly two phones tested.
  low    — passing mention, list video ("top 5 phones"), or group comparison with
            3+ phones. Limited real-world data on this phone.

Assign signal_strength even if is_relevant=false.
```

**Step 1.1b — Update `_classify_one` return:** Add `"signal_strength": str(result.get("signal_strength", "medium"))` to the return dict and to the fail-open return.

**Step 1.1c — Propagate in `llm_filter_videos`:** When `is_relevant` is True, attach to the video dict before appending to `final`:
```python
video["_llm_signal_strength"] = llm_result["signal_strength"]
video["_llm_confidence"]      = llm_result["confidence"]
final.append(video)
```

### Task 1.2 — YouTube Pre-Filter Cap (Before Stage 2)

**Why:** Stage 2 LLM runs on too many videos before the cap is applied. This prevents cost explosion on popular phones.

**Add BEFORE Stage 2 (`llm_filter_videos`):**
```python
_PRE_FILTER_CAP = 20
all_videos = all_videos[:_PRE_FILTER_CAP]
```

### Task 1.3 — Add transcript cap to youtube_search_orchestrator.py

File: `app/services/youtube_search_orchestrator.py`

**Why:** Without a cap, popular phones accumulate 25–35 transcripts. Every transcript means one `call_gemini_json()` call in Run B. The cap limits Run B to the highest-signal videos, controlling cost and admin review load. Applied **before upsert** — videos beyond the cap are never registered, never fetched, and never extracted.

**Step 1.2a — Add constants and helper after `prioritize_by_connectivity`:**

```python
_SIGNAL_RANK:     dict[str, int] = {"high": 0, "medium": 1, "low": 2}
_CONFIDENCE_RANK: dict[str, int] = {"high": 0, "medium": 1, "low": 2}

# Maximum transcripts to register per phone.
# Applied AFTER Stage 2 LLM filter, BEFORE upsert.
# Videos beyond the cap are never registered, fetched, or extracted.
# Extend with per-phone category logic once category tagging is added.
# Suggested values: flagship=12, midrange=10, budget=5.
_TRANSCRIPT_CAP_DEFAULT: int = 10


def _apply_transcript_cap(videos: list[dict], cap: int) -> list[dict]:
    """
    Sorts passing videos by LLM signal quality and keeps the top `cap` videos.
    Sort key: (signal_strength rank, confidence rank) — ascending = best first.
    Videos without _llm_* keys (e.g. no description available) default to medium/medium.
    Returns the full list unchanged if len(videos) <= cap.
    """
    if len(videos) <= cap:
        return videos

    def _sort_key(v: dict) -> tuple[int, int]:
        sig  = _SIGNAL_RANK.get(v.get("_llm_signal_strength", "medium"), 1)
        conf = _CONFIDENCE_RANK.get(v.get("_llm_confidence", "medium"), 1)
        return (sig, conf)

    sorted_videos = sorted(videos, key=_sort_key)
    capped = sorted_videos[:cap]
    logger.info(
        "_apply_transcript_cap: %d videos → capped to %d (dropped %d lower-signal videos)",
        len(videos), len(capped), len(videos) - len(capped),
    )
    return capped
```

**Step 1.2b — Apply the cap inside `run_youtube_search`**, immediately before the upsert loop:

```python
# 4.5. Apply transcript cap — rank by signal quality and keep top N.
# Applied BEFORE upsert: videos beyond the cap are never registered and
# therefore never fetched or extracted. Primary cost and review-load lever.
all_videos = _apply_transcript_cap(all_videos, _TRANSCRIPT_CAP_DEFAULT)
```

**Step 1.2c — Verify** that `upsert_video` uses named kwargs (not `**v`). The `_llm_*` keys on the dict are ignored because they are not passed as named arguments. No cleanup needed.

---

## PHASE 2 — Prompt Examples (v5 Format)

### Task 2.1 — Run A Examples

File: `app/config/extraction_examples_run_a_v2.py`

Examples are few-shot JSON pairs embedded in the system prompt. Each example has `input_excerpt` (real Firecrawl markdown) and `expected_output` (correctly extracted JSON with `_source` tags).

**`_source` tag format in `expected_output` (v5 — two-field format):**
```json
{
  "panel_type": {"value": "Dynamic AMOLED 2X", "_source": {"raw_id": 15, "evidence_text": "Dynamic AMOLED 2X display"}}
}
```
Note: `expected_output` uses only `raw_id + evidence_text` in `_source` — the backend computes `char_start`/`char_end`. Do NOT include `char_start`/`char_end` in example `_source` tags.

**Display examples must use the single-invariant position rule:**
- Foldable example: `displays[0] = {display_type: "Inner", display_position: "Primary", ...}`, `displays[1] = {display_type: "Cover", display_position: "Secondary", ...}`
- Flippable example (if included): same assignment — Inner=Primary, Cover=Secondary

Three examples required: flagship, foldable, budget. Phone type detection maps:
- `standard` → [EXAMPLE_FLAGSHIP, EXAMPLE_BUDGET]
- `foldable` → [EXAMPLE_FOLDABLE]
- `flippable` → [EXAMPLE_FOLDABLE] (same example — ECD Layer 4 handles nuances)

### Task 2.2 — Run B Examples

File: `app/config/extraction_examples_run_b_v1.py`

**`expected_output` must include deduplication examples showing merged semantically-similar observations:**

```python
{
    "description": "Shows how semantically similar battery observations are merged",
    "input_excerpt": "...",  # transcript mentioning battery multiple times
    "expected_output": [
        {
            "experience_text": "Battery lasts a full day of heavy use with screen-on time exceeding 6 hours.",
            # ONE merged entry — not three separate "battery lasts all day" entries
            "sentiment": "Positive",
            "evidence_quote": "easily lasts a full day, I got around 6 hours of screen on time",
            "category": "Battery Life",
            "confidence": 0.90
        }
    ]
}
```

---

## PHASE 2.5 — Output Schema Definition

Create `extraction_schema_run_a.py`

- Define full Pydantic model for Run A output
- Must match `spec_template.yaml` structure
- Each field must include:
  - `value`
  - `_source` (with `raw_id` + `evidence_text`)
- This schema is used in Gemini JSON mode for strict output validation

---

## PHASE 3 — spec_json_builder Update

### Task 3.1 — spec_json_builder.py (Two-Layer Evidence)

File: `app/services/spec_json_builder.py`

Use Obsidian MCP to read current file before modifying:
```
obsidian_get_file_contents("raw_pipeline_dev/admin_backend/app/services/spec_json_builder.py")
```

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
Only high-level concepts are retained (first-seen-wins, array grouping, dedup, Run C string matching).

**What changes:**
- Remove all references to `lx.data.Extraction`, `.char_interval`, `.extraction_class`, `.attributes`, and `.extraction_text`. No `_build_source_section_offsets()` anywhere — that function belonged to LangExtract.
- Replace with two-layer evidence: parse inline `_source` tags from the raw dict, then compute `char_start`/`char_end` via `str.find()`.
  
  ```python
  def _normalize_text(text: str) -> str:
      import re
      return re.sub(r'\s+', ' ', text).strip()
  ```
  Before matching evidence_text, both the source string and evidence_text must be normalized
  by collapsing whitespace sequences. If exact match fails, attempt normalized matching.
  Without normalization, char_start/char_end will frequently be null for multi-line content.

- Add `assembled_source_string` parameter to `build_spec_json()`.

**What stays:** All assembly logic — first-seen-wins, indexed array grouping, dedup, `RUN_C_CALCULATED_FIELDS` stripping, array completeness monitor.

**New input signature:**
```python
def build_spec_json(
    raw_output: dict,
    raw_source_ids: list[int],
    raw_transcript_ids: list[int],
    assembled_source_string: str,    # NEW — needed for str.find() char offset computation
) -> tuple[dict, dict]:
    """Returns: (partial_json, evidence_json)"""
```

**`_extract_value_and_source()`:**
```python
def _extract_value_and_source(field_value: Any) -> tuple[Any, dict | None]:
    """
    If field_value is {"value": X, "_source": {...}}, extract both.
    Otherwise treat the whole value as the value.
    Returns: (actual_value, source_dict | None)
    source_dict example: {"raw_id": 15, "evidence_text": "..."} or
                         {"raw_transcript_id": 7, "evidence_text": "..."}
    """
    if isinstance(field_value, dict) and "value" in field_value:
        return field_value["value"], field_value.get("_source")
    return field_value, None
```

**`_build_evidence_entry()` (two-layer):**
```python
def _build_evidence_entry(
    source_dict: dict | None,
    assembled_source_string: str,
) -> dict | None:
    """
    Builds the final evidence_json entry including char offsets.
    Layer 1: parse raw_id/raw_transcript_id + evidence_text from source_dict.
    Layer 2: locate evidence_text in assembled_source_string via str.find().
    If str.find() returns -1 (model paraphrased), char_start and char_end are None.
    Hover tooltip still works; click-to-highlight disabled gracefully.
    """
    if source_dict is None:
        return None  # ungrounded — excluded from evidence_json

    evidence_text = source_dict.get("evidence_text")
    char_start = None
    char_end   = None

    if evidence_text and assembled_source_string:
        idx = assembled_source_string.find(evidence_text)
        if idx != -1:
            char_start = idx
            char_end   = idx + len(evidence_text)
        else:
            logger.warning(
                "_build_evidence_entry: str.find() returned -1 for evidence_text=%r. "
                "Model may have paraphrased. char_start/char_end set to None. "
                "Hover tooltip will work; click-to-highlight disabled for this field.",
                evidence_text[:80] if evidence_text else ""
            )

    if "raw_id" in source_dict:
        return {
            "evidence_text":     evidence_text,
            "char_start":        char_start,
            "char_end":          char_end,
            "source_type":       "scraped",
            "raw_id":            source_dict["raw_id"],
            "raw_transcript_id": None,
            "grounded":          True,
        }
    if "raw_transcript_id" in source_dict:
        return {
            "evidence_text":     evidence_text,
            "char_start":        char_start,
            "char_end":          char_end,
            "source_type":       "transcript",
            "raw_id":            None,
            "raw_transcript_id": source_dict["raw_transcript_id"],
            "grounded":          True,
        }
    return None
```

**Ungrounded rate check:** If more than 20% of non-null scalar values are ungrounded, log a warning recommending prompt/example quality review.

**Strip `_source` tags before producing `partial_json`:** Final `partial_json` must contain plain values only.

---

## PHASE 5 — Run A Orchestrator

### Task 5.1 — extraction_run_a.py (NEW FILE)

Run A implementation depends on repository updates (raw_transcript_ids support).
Do NOT implement extraction_run_a.py before updating extraction_repository.py.

File: `app/services/extraction_run_a.py`

Read current orchestrator for DB call patterns:
```
obsidian_get_file_contents("raw_pipeline_dev/admin_backend/app/services/langextract_run_a.py")
```

**Phone type detection:** (see Project Context — `_detect_phone_type`)

**Top-3 transcript selection:**
```python
async def _fetch_top3_transcripts(url_registry_id: int, ...) -> list[int]:
    """
    Returns up to 3 raw_transcript_ids, ordered by channel_reliability_score DESC,
    file_size_bytes DESC. Uses translated_transcript_path for Hindi if available.
    """
```

SQL for top-3:
```sql
SELECT t.raw_transcript_id
FROM pipeline.youtube_raw_transcript_data t
JOIN pipeline.youtube_video_url_registry v ON t.video_registry_id = v.video_registry_id
JOIN pipeline.youtube_channels c ON v.channel_id = c.channel_id
WHERE v.url_registry_id = $url_registry_id
  AND v.status = 'fetched_raw'
ORDER BY c.channel_reliability_score DESC NULLS LAST,
         t.file_size_bytes DESC NULLS LAST
LIMIT 3;
```

**Full `run_spec_extraction()` flow:**
```
Step 0:  Gate check — fetch_latest_validation(url_registry_id) → must have can_proceed=TRUE
Step 1:  Load examples for schema_version
Step 2:  Detect phone_type from model_name
Step 3:  Fetch top-3 transcript IDs
Step 4:  insert_extraction_run(raw_transcript_ids=top3_ids, ...)
Step 5:  assemble_run_a_input() → (combined_content, file_map, failed_ids)
         combined_content is also stored as assembled_source_string for char offset computation
Step 6:  build_ecd(phone_type, has_transcript=len(top3_ids)>0)
Step 7:  Build few-shot examples block
Step 8:  asyncio.wait_for(call_gemini_json(...), timeout=60.0)
Step 9:  Log ungrounded rate; warn if >20%
Step 10: build_spec_json(raw_output, raw_source_ids, top3_ids, assembled_source_string)
         → (partial_json, evidence_json)
Step 11: _count_fields(partial_json) → (null_count, filled_count)
Step 12: insert_extraction_output({partial_json, evidence_json, null_count, filled_count})
Step 13: update_extraction_run(status='completed', finished_at=NOW())
```

On any exception between steps 4–13: `update_extraction_run(status='failed', error_message=str(exc))`, re-raise.

---

## PHASE 6 — Run B Orchestrator

### Task 6.1 — extraction_run_b.py (NEW FILE)

File: `app/services/extraction_run_b.py`

Read current Run B for DB call patterns:
```
obsidian_get_file_contents("raw_pipeline_dev/admin_backend/app/services/langextract_run_b.py")
```

**Semaphore:**
```python
_RUN_B_SEMAPHORE = asyncio.Semaphore(5)
# Acquired only around call_gemini_json(), not around DB operations
```

**`run_experience_extraction_batch()` — public entry point:**

```python
async def run_experience_extraction_batch(url_registry_id, raw_transcript_ids, ...):
    """
    Step 1: Gate check FIRST — abort if can_proceed=FALSE
    Step 2: Supersede existing active rows (only after gate passes)
    Step 3: Proceed with extraction batch

    Supersede must never execute before gate validation.
    Otherwise, valid approved data may be lost if the gate fails.

    Step 3: Launch all _run_single_transcript() tasks via asyncio.gather.

    Step 4: Log batch summary.
    """
    # Step 1 — Gate check
    validation = await fetch_latest_validation(url_registry_id)
    if not validation or not validation["can_proceed"]:
        raise ExtractionGateError(...)

    # Step 2 — Supersede
    await db.execute(
        "UPDATE pipeline.phone_experiences "
        "SET is_superseded = TRUE "
        "WHERE url_registry_id = $1 AND is_superseded = FALSE",
        url_registry_id
    )

    # Step 3 — Batch
    tasks = [_run_single_transcript(t, ...) for t in raw_transcript_ids]
    results = await asyncio.gather(*tasks, return_exceptions=True)
```

**`_run_single_transcript()` flow:**
```
Step 1:  Load examples for schema_version
Step 2:  insert_experience_run(status='running')
Step 3:  fetch_transcript_row(raw_transcript_id)
         → use translated_transcript_path if translation_status='translation_complete'
         → raise ValueError if no usable path
Step 4:  fetch_file_content(transcript_path)
         → truncate to _MAX_TRANSCRIPT_CHARS (120,000) with warning if exceeded
Step 5:  async with _RUN_B_SEMAPHORE:
             asyncio.wait_for(
                 call_gemini_json(
                     system_prompt=EXPERIENCE_SYSTEM_PROMPT,
                     user_content=transcript_text,
                     output_schema=RUN_B_OUTPUT_SCHEMA,
                     temperature=0.3,
                 ),
                 timeout=45.0
             )
Step 6:  _parse_experiences(raw_output) → (passing, filtered_count)
         Confidence filter: < 0.50 discarded
         Category normalisation via lowercase map
         Exact-text deduplication on normalised experience_text (within this single run)
Step 7:  fetch_experience_category_map()
Step 8:  bulk_insert_phone_experiences(experience_rows)
         evidence_quote: empty string → NULL
         category_id: FK from category_map, fallback to "Overall"
         is_superseded: FALSE (default — new rows are always active)
Step 9:  update_experience_run(status='completed')
```

On exception: `update_experience_run(status='failed', error_message=str(exc))`, re-raise.

**`EXPERIENCE_SYSTEM_PROMPT` must include deduplication instructions (Change 3):**

```
DEDUPLICATION RULES:
- Merge semantically similar experiences into ONE statement.
  Examples of what to MERGE:
    "Battery lasts all day" + "Battery easily lasts a full day"
    → produce ONE entry with the most informative phrasing
    "Camera is good in daylight" + "Daylight photos are sharp"
    → produce ONE entry with the most complete description
- Do NOT repeat the same meaning using different wording.
- Prefer the most informative and complete phrasing when merging.
- Avoid redundant variations of the same observation.

LIMITATION: LLM deduplication is not perfect. Near-duplicates with different
framing may still pass through. A database partial unique index enforces
exact-text uniqueness as a backstop.
```

---

## PHASE 4 — Repository Updates

### Task 6.1 — extraction_repository.py (UPDATE)

File: `app/repositories/extraction_repository.py`

Read current file:
```
obsidian_get_file_contents("raw_pipeline_dev/admin_backend/app/repositories/extraction_repository.py")
```

**Changes required:**

**1. `insert_extraction_run()` — `raw_transcript_ids` (JSONB array):**

All raw_transcript_ids must be validated to belong to the same url_registry_id.
Reject any IDs that do not match the phone.
```sql
SELECT raw_transcript_id
FROM pipeline.youtube_raw_transcript_data
WHERE url_registry_id = $url_registry_id
```

```python
def insert_extraction_run(
    url_registry_id: int,
    raw_source_ids: list[int],
    raw_transcript_ids: list[int],   # JSONB array — NOT single FK
    ...
) -> int:
    data = {
        "raw_transcript_ids": raw_transcript_ids,  # list serialised to JSONB
        ...
    }
```

**2. `fetch_sources_for_run_phone()` — return `top3_transcript_ids`:**
```python
def fetch_sources_for_run_phone(url_registry_id: int) -> dict:
    """
    Returns:
    {
        "raw_source_ids":       list[int],
        "top3_transcript_ids":  list[int],  # up to 3, ordered by reliability
        "brand":                str,
        "model_name":           str,
    }
    """
```

**3. Add `supersede_experiences()` function:**
```python
async def supersede_experiences(url_registry_id: int) -> int:
    """
    Marks all current active phone_experiences rows for this phone as superseded.
    Called at the start of run_experience_extraction_batch() before inserting new rows.
    Returns: count of rows superseded.
    """
    result = await db.execute(
        "UPDATE pipeline.phone_experiences "
        "SET is_superseded = TRUE "
        "WHERE url_registry_id = $1 AND is_superseded = FALSE "
        "RETURNING experience_id",
        url_registry_id
    )
    return len(result)
```

**Do not remove** any other existing functions.

---

## PHASE 7 — Extraction API Updates

### Task 7.1 — extraction.py (UPDATE)

File: `app/api/extraction.py`

Read current file:
```
obsidian_get_file_contents("raw_pipeline_dev/admin_backend/app/api/extraction.py")
```

**Changes:**

1. Replace `langextract_run_a` import with `extraction_run_a`
2. Replace `langextract_run_b` import with `extraction_run_b`
3. Update trigger handlers to use `top3_transcript_ids` from updated `fetch_sources_for_run_phone()`
4. Change `validated_by="admin_manual"` to `validated_by="auto_pre_run"` in all three trigger handlers

**Keep unchanged:** All `ExtractionRequest` model logic, `_validate_extraction_request()`, `_normalize_brand_model()`, `validate_source_ids_belong_to_phone()`, all error codes, rate limiter decorators, all downstream pipeline endpoints.

---

## PHASE 8 — Approval Router Updates

### Task 8.1 — approval.py: Staging Back-Propagation + Deadlock + Evidence Endpoints + ECD

File: `app/api/approval.py`

Read current file:
```
obsidian_get_file_contents("raw_pipeline_dev/admin_backend/app/api/approval.py")
```

**Change 8.1a — Fix `POST /approval/staging/resolve` (back-propagation):**

The current implementation updates the staging row but does NOT patch `normalized_spec_json` or `final_merged_json`. This must be fixed. The entire operation runs in one Postgres transaction:

```python
@router.post("/staging/resolve")
async def resolve_staging_entry(
    request: StagingResolveRequest,
    _: None = Depends(_require_admin_auth),
):
    """
    Resolves a pending staging entry and propagates the resolution to
    normalized_spec_json and final_merged_json via jsonb_set.

    All four operations run in one atomic transaction:
      1. Update lookup_value_staging row (status, resolved_id or null)
      2. jsonb_set patch on spec_extraction_output.normalized_spec_json
      3. jsonb_set patch on pipeline.final_merged_json.final_json
      4. Decrement pending_staging_values on final_merged_json

    Without steps 2 and 3, the admin resolves the staging entry but the
    final JSON still contains the raw unresolved string. The Layer 3 FK
    pre-resolution check would then fail at commit time even though the
    staging queue shows zero pending entries.
    """
    async with db.transaction():
        # Step 1: Determine resolved_id
        if request.resolution == "inserted_new":
            resolved_id = await db.execute(
                f"INSERT INTO {request.target_lookup_table} (...) VALUES (...) RETURNING id"
            )
        elif request.resolution == "mapped_to_existing":
            resolved_id = request.existing_row_id
        elif request.resolution == "commit_as_null":
            resolved_id = None

        # Step 2: Update staging row
        await db.execute(
            "UPDATE pipeline.lookup_value_staging "
            "SET status=$status, resolved_id=$resolved_id, resolved_at=NOW() "
            "WHERE staging_id=$staging_id",
        )

        def _field_path_to_pg_list(field_path: str) -> list[str]:
            """
            Convert 'displays[0].panel_type' → ["displays", "0", "panel_type"]
            This must be passed directly to Postgres as a text[] parameter.
            """
            import re
            parts = re.split(r'[.\[\]]+', field_path)
            return [p for p in parts if p]

        # Step 3: Patch normalized_spec_json
        resolved_value = str(resolved_id) if resolved_id else "null"
        # jsonb_set must receive a native array (list[str]) parameter.
        # Do NOT pass a brace-formatted string with ::text[] casting.
        await db.execute(
            "UPDATE pipeline.spec_extraction_output "
            "SET normalized_spec_json = jsonb_set(normalized_spec_json, $field_path::text[], $value::jsonb) "
            "WHERE output_id = $output_id",
            field_path=_field_path_to_pg_list(request.field_path),
            value=resolved_value,
            output_id=request.output_id
        )

        # Step 4: Patch final_merged_json
        await db.execute(
            "UPDATE pipeline.final_merged_json "
            "SET final_json = jsonb_set(final_json, $field_path::text[], $value::jsonb) "
            "WHERE final_id = $final_id"
        )

        # Step 5: Decrement counter (Atomic via subquery)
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
```

**Change 8.1b — Add "Commit with NULL" to staging resolution:**

The `StagingResolveRequest` model must accept `resolution = "commit_as_null"` in addition to `"inserted_new"` and `"mapped_to_existing"`. When `commit_as_null` is chosen:
- `resolved_id = None`
- The field is patched to `null` in both JSON blobs
- The staging entry is marked `status='committed_as_null'`
- `pending_staging_values` is decremented

This prevents pipeline deadlock when a staging value is genuinely unresolvable. The admin UI must expose this option. After 7 days without resolution, the UI highlights it.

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

**Change 8.1c — Remove visualization endpoint, add evidence-table:**

```python
# REMOVE:
# @router.get("/visualization/{run_type}/{run_id}")

# ADD:
@router.get("/evidence-table/{final_id}")
async def get_evidence_table(
    final_id: int,
    _: None = Depends(_require_admin_auth),
):
    """
    Returns all evidence_json entries for a phone as a structured table.
    Each entry includes field_path, source_label, evidence_text, char_start,
    char_end, raw_id, raw_transcript_id, and grounded flag.

    char_start and char_end enable the admin UI click-to-highlight feature:
    clicking a field in the left pane scrolls the right pane to char_start
    and highlights characters char_start–char_end in the source document.
    """
    row = await asyncio.to_thread(fetch_final_merged_json_row, final_id)
    if not row:
        raise HTTPException(status_code=404, detail={"error": "NOT_FOUND"})

    evidence_json = await asyncio.to_thread(fetch_evidence_json_for_final, final_id)

    entries, ungrounded = [], []
    for field_path, ev in (evidence_json or {}).items():
        if ev.get("grounded"):
            label = (
                f"scraped (raw_id={ev['raw_id']})"
                if ev.get("raw_id")
                else f"transcript (raw_transcript_id={ev.get('raw_transcript_id')})"
            )
            entries.append({
                "field_path":        field_path,
                "source_type":       ev.get("source_type"),
                "source_label":      label,
                "evidence_text":     ev.get("evidence_text", ""),
                "char_start":        ev.get("char_start"),
                "char_end":          ev.get("char_end"),
                "raw_id":            ev.get("raw_id"),
                "raw_transcript_id": ev.get("raw_transcript_id"),
                "grounded":          True,
            })
        else:
            ungrounded.append(field_path)

    return {
        "final_id":          final_id,
        "url_registry_id":   row["url_registry_id"],
        "entries":           entries,
        "ungrounded_fields": ungrounded,
        "total_fields":      len(entries) + len(ungrounded),
        "grounded_count":    len(entries),
        "ungrounded_count":  len(ungrounded),
    }
```

**Change 8.1d — Add ECD admin endpoints:**

```python
@router.post("/admin/ecd/refresh")
async def refresh_ecd_endpoint(_: None = Depends(_require_admin_auth)):
    """
    Forces ECD regeneration from live pg_description comments.
    Use after updating column descriptions in Postgres.
    Does not require server restart.
    """
    from app.services.ecd_generator import refresh_ecd
    new_ecd = await refresh_ecd()
    token_estimate = int(len(new_ecd.split()) * 1.33)  # This provides a more accurate approximation of token count.
    return {"status": "refreshed", "estimated_tokens": int(token_estimate)}


@router.get("/admin/ecd/preview")
async def preview_ecd_endpoint(_: None = Depends(_require_admin_auth)):
    """
    Returns the full current ECD as plain text.
    Use to debug extraction behaviour — see exactly what the model receives
    as its extraction context guide.
    """
    from app.services.ecd_generator import get_ecd
    ecd = await get_ecd()
    return {"ecd": ecd, "char_count": len(ecd)}
```

---

## PHASE 9 — Config and Startup Updates

### Task 9.1 — config.py

Remove `LANGEXTRACT_API_KEY` and the `lx.visualize` callable guard.

```python
REQUIRED_VARS = [
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "FIRECRAWL_API_KEY",
    "YOUTUBE_DATA_API_KEY",
    "GEMINI_API_KEY",
    "ADMIN_API_KEY",
]
# LANGEXTRACT_API_KEY removed from this list
```

Call `run_coverage_check()` from `app.config.extraction_examples_run_a_v2` in `validate_config()`.

### Task 9.2 — main.py

Remove LangExtract lifespan checks. Lifespan after changes:

```python
@asynccontextmanager
async def lifespan(app: FastAPI):
    validate_config()     # includes coverage check
    pre_warm_ecd()
    await build_lookup_cache()
    logger.info("Extraction pipeline backend (v5) started.")
    yield
    logger.info("Extraction pipeline backend shut down.")
```

### Task 9.3 — requirements.txt

Remove `langextract>=1.2.1`. Confirm present: `fastapi`, `uvicorn`, `supabase`, `python-dotenv`, `httpx`, `pydantic>=2.0`, `pyyaml`, `python-Levenshtein`, `google-genai`, `slowapi>=0.1.9`.

### Task 9.4 — ecd_disambiguation.yaml (Update for Dedup)

Add the following section to `ecd_disambiguation.yaml` under Run B instructions:

```yaml
run_b_deduplication:
  description: >
    When extracting experience observations from a transcript, multiple similar
    observations about the same topic must be merged into one.
  rules:
    - Merge semantically similar experiences into ONE statement.
    - Do not repeat the same meaning using different wording.
    - Prefer the most informative and complete phrasing when merging.
    - Avoid redundant variations of the same idea.
  examples_of_merge:
    - inputs: ["Battery lasts all day", "Battery easily lasts a full day", "Battery backup is excellent"]
      output: "Battery lasts a full day of normal use with comfortable screen-on time."
    - inputs: ["Camera is good in daylight", "Daylight photos are sharp", "Photos come out crisp in good lighting"]
      output: "Camera captures sharp, detailed photos in good lighting conditions."
  limitation: >
    LLM deduplication is not perfect. Near-duplicates with different framing
    may still pass through. A database partial unique index enforces exact-text
    uniqueness as a backstop.
```

---

## PHASE 10 — Cleanup

### Task 10.1 — Archive LangExtract Files

After all new files are verified working end-to-end:

1. Rename `langextract_run_a.py` → `_archive_langextract_run_a.py`
2. Rename `langextract_run_b.py` → `_archive_langextract_run_b.py`
3. Rename `langextract_examples_run_a_v2.py` → `_archive_langextract_examples_run_a_v2.py`
4. Rename `langextract_examples_run_b_v1.py` → `_archive_langextract_examples_run_b_v1.py`

Do NOT delete until at least 10 full pipeline runs are verified. Archive prefix prevents import.

---

## Manual Test Checklist

### YouTube Transcript Cap
1. Trigger YouTube search for a popular phone (22 relevant videos) → confirm only top 10 registered in `youtube_video_url_registry`
2. Confirm dropped videos are the lowest signal_strength/confidence ones
3. Trigger for a phone with only 6 relevant videos → all 6 registered (below cap)
4. Verify `_llm_signal_strength` and `_llm_confidence` are NOT columns in `youtube_video_url_registry` (upsert uses named kwargs, not `**v`)

### Pre-Extraction Validation (Auto-Triggered)
5. Trigger `/run-a` → confirm `validated_by='auto_pre_run'` in DB
6. Trigger `/run-a` for a phone with unattempted URL → HTTP 422 with `PRE_VALIDATION_FAILED`
7. Trigger `/run-all` → single gate check log before gather fires (not two)

### Run A — Custom Extraction + Evidence
8. Trigger `/run-a` (auto mode) → confirm `raw_transcript_ids` is a JSONB array in DB run record
9. Trigger for phone with 0 transcripts → `raw_transcript_ids=[]`, extraction proceeds on scraped sources
10. Confirm `partial_json` has no `_source` tags (stripped by spec_json_builder)
11. Confirm `evidence_json` has `char_start`, `char_end`, `evidence_text` populated for grounded fields
12. Confirm `char_start` = null when model paraphrased (test by injecting a summary instead of verbatim)
13. Confirm `ppi` and `sensor_size_decimal` absent from `partial_json`
14. Foldable phone: `displays[0].display_type="Inner"`, `display_position="Primary"` — Inner always Primary
15. Foldable phone: `displays[1].display_type="Cover"`, `display_position="Secondary"`
16. Flippable phone: same rule — Inner=Primary, Cover=Secondary
17. Transcript: "charger included" / GSMArena: "no charger" → transcript wins (India-specific field)
18. Transcript: "5000mAh" / GSMArena: "4700mAh" → aggregator wins (numeric precision)

### Admin UI Evidence (Hover + Click)
19. `GET /approval/evidence/{final_id}/{field_path}` → returns `evidence_text`, `char_start`, `char_end`
20. Field with paraphrased evidence → returns `char_start=null`, `char_end=null`; hover works, click disabled
21. `GET /approval/evidence-table/{final_id}` → grounded fields listed with char offsets; ungrounded listed separately

### Run B — Supersede + Dedup
22. Trigger `/run-b` → confirm `is_superseded=FALSE` on new rows
23. Trigger `/run-b` again for same phone → old rows marked `is_superseded=TRUE` first, then new rows inserted
24. Confirm `experience_human_approved=FALSE` and `experience_entries_reviewed=FALSE` after re-run
25. Verify no active duplicates: SELECT on `(url_registry_id, experience_text) WHERE is_superseded=FALSE` → no duplicates
26. Confidence 0.45 → filtered out before insert
27. Two transcripts say "Battery lasts all day" and "Battery easily lasts a full day" → ONE merged entry in output
28. `GET /approval/experiences/{url_registry_id}` → shows only `is_superseded=FALSE` rows

### Staging Queue — Back-Propagation + Deadlock
29. Resolve staging entry via `POST /approval/staging/resolve` → confirm `normalized_spec_json` AND `final_merged_json` are both patched
30. Confirm `pending_staging_values` decremented on `final_merged_json`
31. Use `commit_as_null` resolution → field becomes NULL in final_merged_json, staging status='committed_as_null'
32. After `commit_as_null`: `pending_staging_values=0`, commit gate unlocks

### ECD Admin Endpoints
33. `POST /admin/ecd/refresh` → returns `{"status": "refreshed", "estimated_tokens": N}`
34. `GET /admin/ecd/preview` → returns full ECD text
35. Update a pg_description in Postgres, call refresh, preview → confirm update reflected

### Timeouts
36. Run A timeout = 60s (verify `asyncio.wait_for(..., timeout=60.0)` in extraction_run_a.py)
37. Run B timeout = 45s (verify `asyncio.wait_for(..., timeout=45.0)` in extraction_run_b.py)

### Normalisation (Regression)
38. `"Super-AMOLED"` → fuzzy match to `"Super AMOLED"`, issue logged
39. `"5000mAh"` → `5000` (int)
40. Empty `LOOKUP_CACHE` → `RuntimeError` raised immediately

### Commit Gate (Regression)
41. Commit with `has_unresolved_conflicts=TRUE` → Layer 3 blocks
42. Commit with all 5 conditions TRUE → commit proceeds
43. Experience filter: `is_suppressed=FALSE AND is_superseded=FALSE` only

### Run C (Regression)
44. `aperture_low_light` uses MIN(aperture), not MAX

---

## Dependency Changes Summary

### Removed
```
langextract>=1.2.1        # entire LangExtract library removed
LANGEXTRACT_API_KEY       # env var no longer needed
lx.visualize check        # startup guard removed
asyncio.to_thread()       # no longer needed for extraction
_build_source_section_offsets()  # LangExtract char-interval mapping removed
AFC timeout (300s)        # replaced by Run A=60s, Run B=45s
Append-only Run B         # replaced by supersede model
```

### Added
```
call_gemini_json()             # in gemini_client.py
extraction_run_a.py            # new orchestrator
extraction_run_b.py            # new orchestrator
extraction_examples_run_a_v2.py
extraction_examples_run_b_v1.py
extraction_schema_run_a.py     # Pydantic model for JSON mode schema
is_superseded column           # on phone_experiences (Database_migration.md)
Partial unique index           # on phone_experiences (Database_migration.md)
signal_strength field          # YouTube LLM filter output
_apply_transcript_cap()        # in youtube_search_orchestrator.py
char_start / char_end          # in evidence_json (computed by spec_json_builder)
/approval/evidence-table/{id}  # replaces visualization endpoint
/admin/ecd/refresh             # ECD cache management
/admin/ecd/preview             # ECD debug inspection
Staging back-propagation       # jsonb_set in /approval/staging/resolve
Commit with NULL               # staging deadlock escape
```

### Unchanged
```
gemini_client.py call_gemini_grounded()
ecd_generator.py
normalizer.py
gap_analyzer.py
enrichment_orchestrator.py
conflict_resolver.py
validation_service.py (minor: remove lx dependency)
inference_engine.py
commit_orchestrator.py (minor: add is_superseded=FALSE filter)
storage_service.py
path_builder.py — do not modify
approval.py (minus visualization, plus back-propagation, deadlock, evidence-table, ECD endpoints)
admin_lookup.py
field_mapping.py
spec_template.yaml
ecd_disambiguation.yaml (minor: add dedup instructions section)
All normalisation / enrichment / commit logic
```
