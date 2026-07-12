# YouTube Transcript Pipeline — Dev Roadmap

> Build one task at a time. Do not proceed until the current task is implemented and tested.
> Each phase is isolated by design. Do not combine phases.
> This is an extension of an existing FastAPI backend. Do not touch or modify existing files unless explicitly stated.

---

## Project Context

- **Backend:** FastAPI. Supabase client, storage service, and path builder already exist.
- **Database:** Supabase Postgres, schema `pipeline`. All DB calls use `.schema("pipeline")`.
- **Storage:** Supabase Storage, private bucket `raw_files`. `upload_file()` and `delete_file()` helpers exist in `app/services/storage_service.py`.
- **YouTube search:** YouTube Data API v3 via direct `httpx` HTTP calls.
- **Transcript fetch:** `youtube-transcript-api` Python library. No Playwright. No Selenium.
- **Translation:** Gemini API (`google-generativeai`). Called only for non-English transcripts.
- **LLM filter:** Gemini API (`google-generativeai`). Used for Stage 2 semantic video relevance classification.
- **Trigger model:** Every operation is admin-triggered via API. The backend never auto-picks or auto-processes records.
- **Atomic pipeline:** For each video, fetch + translate (if Hindi/mixed) + process all run as a single operation. Either all succeed and the video reaches `fetched_raw`, or the pipeline fails, derivative files are cleaned up, and the video returns to `not_fetched` or `failed`.
- **SRT immutability:** Once the raw SRT is uploaded to Storage, it is never deleted — not even on downstream failure. Only derivative files (processed TXT, translated TXT) are cleaned up on failure.
- **Required env vars (add to `.env`):** `YOUTUBE_DATA_API_KEY`, `GEMINI_API_KEY`. The existing `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are already loaded.

---

## New Files to Create

```
app/
  services/
    youtube_api_client.py               ← YouTube Data API v3 HTTP calls
    video_relevance_filter.py           ← Scoring-based filter (still used by debug endpoint and connectivity logic)
    youtube_llm_filter.py               ← Two-stage filter: Stage 1 presence check + Stage 2 LLM
    youtube_search_orchestrator.py      ← Full search flow per phone
    youtube_transcript_client.py        ← youtube-transcript-api wrapper + SRTFormatter
    translation_service.py              ← Gemini LLM translation (Hindi/mixed → English)
    srt_processor.py                    ← SRT → plain TXT stripping utility
    youtube_transcript_orchestrator.py  ← Full atomic pipeline per video
  repositories/
    youtube_channel_repository.py       ← get_active_channels()
    youtube_search_log_repository.py    ← search log open/close
    youtube_video_registry_repository.py ← video upsert + status helpers
    youtube_execution_repository.py     ← transcript execution log open/close
    youtube_raw_transcript_repository.py ← raw transcript data insert + fetch
```

Files to **extend** (add new functions, do not remove existing ones):

```
app/core/config.py                           ← Add YOUTUBE_DATA_API_KEY, GEMINI_API_KEY
app/utils/path_builder.py                    ← Add build_youtube_storage_paths()
app/repositories/url_registry_repository.py ← Add get_gsmarena_anchor(), check_connectivity_variants()
app/api/admin.py                             ← Add all YouTube API endpoints
```

---

## DO NOT TOUCH

- Any existing scraping pipeline files
- `video_relevance_filter.py` once created — scoring constants, token extraction logic, intruder detection are all final
- All SQL migration files
- `youtube_transcript_orchestrator.py` once created
- `youtube_video_registry_repository.py` status transition functions once created
- `path_builder.py` existing `build_storage_paths()` and `slugify()` functions
- `search_videos_for_channel()` function signature
- `run_youtube_search()` function signature, initialization guards, search log lifecycle, upsert logic, status determination, or denorm update

---

## Dependencies

Add to `requirements.txt`:

```
youtube-transcript-api
google-generativeai
```

Already present — do not duplicate:

```
fastapi
uvicorn
supabase
python-dotenv
httpx
Pillow
```

---

## PHASE 0 — Config and Skeleton

### Task 0.1 — Extend Config

File: `app/core/config.py`

Add alongside existing settings:

```python
YOUTUBE_DATA_API_KEY: str = os.getenv("YOUTUBE_DATA_API_KEY", "")
GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
```

Add to the startup log that both keys loaded (do NOT print their values). Raise a clear error on startup if either value is empty, identifying which key is missing.

**Test:** Start server with both keys present → confirm startup log. Remove one key → confirm startup error with clear message.

---

### Task 0.2 — Create All New Files as Empty Stubs

Create every file listed in "New Files to Create" above. Each file should contain only the module docstring, a `pass` or empty function shells, and necessary imports. Do not implement any logic yet. This ensures the import graph is valid before any phase begins.

**Test:** Start the server. Confirm it starts without import errors.

---

## PHASE 1 — YouTube Channel Repository

### Task 1.1 — get_active_channels()

File: `app/repositories/youtube_channel_repository.py`

```python
async def get_active_channels() -> list[dict]:
    """
    Fetches all rows from pipeline.youtube_channels where is_active = TRUE.
    Returns list of dicts. Each dict includes at minimum:
        channel_id, yt_channel_id, channel_name, channel_handle, language, is_india_market
    Returns empty list if no active channels exist — do not raise.
    The orchestrator is responsible for handling the zero-channel case.
    """
```

**Test:** Confirm it returns all seeded active channels including both English and Hindi channels. Confirm `is_active = FALSE` rows are excluded.

---

## PHASE 2 — Canonical Anchor Resolver

### Task 2.1 — get_gsmarena_anchor()

File: `app/repositories/url_registry_repository.py` (add to existing file)

```python
async def get_gsmarena_anchor(brand: str, model_name: str) -> dict:
    """
    Fetches the single url_registry row for this phone where site_name = 'gsmarena'.
    This row is the canonical anchor for all YouTube enrichment for this phone.

    Raises ValueError with a clear message if:
      - Zero rows found (phone not in pipeline, or gsmarena row missing)
      - More than one row found (data integrity violation)

    Returns the full row dict on success.
    """
```

**Why strict:** The entire YouTube pipeline for a phone anchors to a single `url_registry` row. Ambiguous anchor → video registrations fragmented across multiple rows → duplicates. Fail loudly rather than silently pick one.

**Test:**
- Call with a brand/model that has a GSMArena row → confirm correct row returned.
- Call with a brand/model that has no GSMArena row → confirm `ValueError` raised with message identifying the phone.

---

### Task 2.2 — check_connectivity_variants()

File: `app/repositories/url_registry_repository.py` (add to existing file)

```python
async def check_connectivity_variants(brand: str, model_name: str) -> dict:
    """
    Checks whether both 4G and 5G variants of this phone exist in url_registry.
    Returns: { "has_4g": bool, "has_5g": bool }

    Used by the search orchestrator's connectivity prioritization step.
    A phone with both variants means the prioritize_by_connectivity() step
    should reorder results to prefer videos that match the queried variant.
    """
```

**Test:** Call for a phone known to have both variants → confirm `has_4g=True, has_5g=True`. Call for a 5G-only phone → confirm `has_4g=False, has_5g=True`.

---

## PHASE 3 — YouTube Search Log Repository

### Task 3.1 — create_search_log()

File: `app/repositories/youtube_search_log_repository.py`

```python
async def create_search_log(url_registry_id: int, triggered_by: str) -> int:
    """
    Inserts a new row into pipeline.youtube_search_log with:
        url_registry_id, triggered_by
        search_status = 'failed'   ← safe default; updated by close_search_log()
        videos_found = 0
        channels_searched = 0
        searched_at = NOW()        ← set by DB default

    Returns the new search_log_id.

    Why 'failed' as default: if the process crashes before close_search_log() is called,
    the log row correctly reflects an incomplete run rather than falsely showing success.
    """
```

---

### Task 3.2 — close_search_log()

```python
async def close_search_log(
    search_log_id: int,
    search_status: str,
    videos_found: int,
    channels_searched: int,
    error_message: str | None,
) -> None:
    """
    Updates the search log row with final outcome values.
    search_status must be one of: 'success_zero', 'success_with_results', 'failed'
    Raises RuntimeError if row not found.
    """
```

---

### Task 3.3 — update_url_registry_search_denorm()

```python
async def update_url_registry_search_denorm(url_registry_id: int) -> None:
    """
    Atomically increments youtube_search_count and sets last_youtube_search_at = NOW()
    on the url_registry row via server-side Postgres RPC:
        increment_youtube_search_count(_url_registry_id INT)

    Why RPC: prevents the read-modify-write race condition where two concurrent calls
    both read the same count, both compute count+1, and write the same value — losing
    one increment permanently. The RPC is a single atomic UPDATE statement server-side.

    Requires: increment_youtube_search_count() Postgres function.
    See: migrations/add_increment_youtube_search_count.sql
    """
```

**Test all three:** `create_search_log` → confirm row with `search_status='failed'`. `close_search_log` with `success_with_results` → confirm update. `update_url_registry_search_denorm` → confirm `last_youtube_search_at` and `youtube_search_count` updated.

---

## PHASE 4 — YouTube Video Registry Repository

### Task 4.1 — upsert_video()

File: `app/repositories/youtube_video_registry_repository.py`

```python
async def upsert_video(
    url_registry_id: int,
    channel_id: int,
    yt_video_id: str,
    video_url: str,
    video_title: str | None,
    published_at: str | None,
) -> bool:
    """
    Inserts a new row into pipeline.youtube_video_url_registry.
    Uses ON CONFLICT (url_registry_id, yt_video_id) DO NOTHING.

    Returns True if a new row was inserted.
    Returns False if the row already existed (conflict, no update).

    Never overwrites an existing row — not its status, not its title, not anything.
    A video already at fetched_raw or failed must remain untouched by re-search.
    New rows default to status = 'not_fetched' (DB default).
    """
```

---

### Task 4.2 — get_videos_for_phone()

```python
async def get_videos_for_phone(url_registry_id: int) -> list[dict]:
    """
    Returns all video rows for the given url_registry_id.
    JOINs youtube_channels to include: channel_name, channel_handle, language, yt_channel_id.
    Each row includes at minimum:
        video_registry_id, yt_video_id, video_url, video_title, published_at,
        status, channel_name, channel_handle, language, yt_channel_id, created_at
    Returns empty list if no videos registered for this phone.
    """
```

---

### Task 4.3 — get_video_row()

```python
async def get_video_row(video_registry_id: int) -> dict:
    """
    Fetches a single video row by video_registry_id.
    JOINs youtube_channels to include: channel_name, language, yt_channel_id.
    Raises ValueError if not found.
    """
```

---

### Task 4.4 — get_phone_info_for_video()

```python
async def get_phone_info_for_video(video_registry_id: int) -> dict:
    """
    Resolves brand and model_name for the phone linked to this video.
    Chain: youtube_video_url_registry → url_registry → brand, model_name.
    Returns dict with: brand, model_name.
    Raises ValueError if the chain is broken (video not found or url_registry row missing).
    """
```

**Test:** Manually insert a video row, call `upsert_video` again with same `yt_video_id` → confirm `False` returned and no DB update. Call `get_videos_for_phone` → confirm channel fields present. Call `get_phone_info_for_video` → confirm brand/model_name resolve.

---

## PHASE 5 — YouTube Data API Client

### Task 5.1 — search_videos_for_channel()

File: `app/services/youtube_api_client.py`

```python
YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3"
YOUTUBE_TIMEOUT = httpx.Timeout(30.0)

async def search_videos_for_channel(
    yt_channel_id: str,
    query: str,
    max_results: int = 5,  # one channel rarely posts more than 3–5 videos on the same phone
) -> list[dict]:
    """
    Calls YouTube Data API v3 search.list.
    Filters by channelId={yt_channel_id}, type=video, order=relevance.
    Includes videoDuration=medium — excludes Shorts (<4min); adjust to "long" if deep-dives needed.

    Returns list of dicts, each with:
        yt_video_id    (str, 11 chars)
        video_url      (str, https://www.youtube.com/watch?v={id})
        video_title    (str or None)
        published_at   (str ISO timestamp or None)

    Returns empty list if no results — NOT an error.
    Raises ValueError on YouTube API error (quota exceeded, invalid key, etc.).
    Raises httpx.TimeoutException on timeout.
    YouTube API quota is finite — do not retry automatically on quotaExceeded.
    """
```

**Test:** Call with known channel and query → confirm correct structure. Call with invalid API key → confirm `ValueError`. Confirm each `yt_video_id` is 11 characters.

---

### Task 5.2 — fetch_video_descriptions()

File: `app/services/youtube_api_client.py` (add to existing file)

```python
async def fetch_video_descriptions(video_ids: list[str]) -> dict[str, str]:
    """
    Calls YouTube Data API v3 videos.list to fetch snippet descriptions.
    Batches all IDs in a single request — costs 1 quota unit total regardless
    of how many IDs are included (max 50 per call, well within usage).

    Returns dict mapping yt_video_id → description string.
    Returns empty string for any video with missing/blank description.

    Returns empty dict on API error — do NOT raise. The caller (relevance filter)
    treats missing description as empty string and runs on title alone.
    Raising here would abort the entire per-channel search for a non-critical step.

    Args:
        video_ids: list of 11-character YouTube video ID strings.
                   Must not be empty — check before calling.
    """
```

**Test:** Call with 3 known video IDs → confirm dict with all 3 keys. Call with empty list → confirm empty dict, no API call. Call with invalid API key → confirm empty dict returned (no exception propagated). Confirm exactly one HTTP request for any list length.

---

## PHASE 6 — Relevance Scoring Filter

### Task 6.1 — video_relevance_filter.py (constants, normalization, extract_search_tokens)

File: `app/services/video_relevance_filter.py` (new file)

Create with the following constants and functions. These are final — do not change after creation.

Create `video_relevance_filter.py` with the following. Note which parts are live vs dead code:

**Live — imported and used by `youtube_llm_filter.py` and `youtube_search_orchestrator.py`:**
- `extract_search_tokens(brand, model_name)` — extracts brand aliases, primary numeric tokens, primary series tokens, strong/weak secondary tokens, connectivity, competing aliases, dictionary variants, and `model_token_set` from a brand + model name. Uses `_normalize_text()` and `_split_alphanumeric()` internally.
- `_normalize_text(text)` — 6-step normalization: lowercase → `"+"` → `" plus "` → Samsung compound series (`"z fold"` → `"zfold"`) → alphanumeric expansion (`"reno15"` → `"reno 15"`) → non-alphanumeric to spaces → collapse spaces.
- `_matches(text, token)` — word-boundary regex match. Prevents `"mi"` matching inside `"premium"`.
- `_match_series_token(text, token)` — for single-char series tokens, requires the token followed by a space and digit (`\b{token}\s+\d`). Prevents `"5g"` → `"5 g"` causing `"g"` to falsely match as Motorola G-series.

**Dead code — present but not called in the live pipeline:**
- `score_video()`, `filter_videos()`, `RELEVANCE_THRESHOLD`, `_match_weak_token()`, `_match_weak_intruder()` — these are the scoring system superseded by the two-stage LLM filter. They are retained in the file and surfaced only by the debug endpoint (`POST /admin/youtube/debug/score-video`).

Implement all of the above. The scoring system (`score_video`, `filter_videos`) must be implemented correctly and completely — it is the same code that was prototyped and tested before the two-stage architecture replaced it. It must not be stubbed out.

**Test `extract_search_tokens` (the live function):**
- `brand="Motorola"`, `model_name="G96 5G"` → `primary_numeric_tokens=["96"]`, `primary_series_tokens=["g"]`, `connectivity="5g"`. `"5g"` NOT in `primary_numeric_tokens`.
- `brand="Apple"`, `model_name="iPhone 17 Pro Max"` → `brand_aliases=["apple"]`, `primary_series_tokens=["iphone"]`, `primary_numeric_tokens=["17"]`, `strong_secondary_tokens=["pro","max"]`. `"iphone"` is series, NOT brand alias.
- `brand="Motorola"`, `model_name="Edge 50 Neo"` → `primary_series_tokens=["edge"]`, `primary_numeric_tokens=["50"]`, `strong_secondary_tokens=["neo"]`. `"neo"` is NOT in motorola's series list — falls through to strong secondary.
- `brand="iQOO"`, `model_name="iQOO Neo 10R"` → `primary_series_tokens=["neo"]`, `primary_numeric_tokens=["10"]`. `"neo"` claimed by series-first rule.
- `brand="Samsung"`, `model_name="Galaxy Z Fold 6"` → after normalization step 3: `primary_series_tokens=["galaxy","zfold"]`, `primary_numeric_tokens=["6"]`.
- `brand="Google"`, `model_name="Pixel 9a"` → `primary_series_tokens=["pixel"]`, `primary_numeric_tokens=["9"]`, `weak_secondary_tokens=["a"]`. `"a"` is weak secondary — included because it's in the model token set.
- `brand="Redmi"`, `model_name="Redmi Note 13 Pro+"` → after `"+"` normalization: `primary_series_tokens=["note"]`, `primary_numeric_tokens=["13"]`, `strong_secondary_tokens=["pro","plus"]`.

---

### Task 6.2 — score_video() and filter_videos()

File: `app/services/video_relevance_filter.py` (add to existing file)

Implement `score_video()` and `filter_videos()` as the original single-stage scoring system. These are **dead code in the live pipeline** — they are not called by `youtube_search_orchestrator.py` and are only surfaced by the debug endpoint. They must still be implemented correctly since the debug endpoint uses them.

`score_video()` returns 999 on any exception (safe fallback). `filter_videos()` calls `score_video()` per video and keeps those scoring `>= RELEVANCE_THRESHOLD`. Never raises.

---

## PHASE 7 — Search Orchestrator (Base Version)

### Task 7.1 — run_youtube_search() — initial implementation

File: `app/services/youtube_search_orchestrator.py`

Implement with exact structure including all initialization guards:

```python
async def run_youtube_search(brand: str, model_name: str, triggered_by: str) -> dict:
    """
    Full search flow for one phone.
    Returns dict with: success, search_log_id, videos_found,
                       new_videos_registered, channels_searched, message
    """
    search_log_id = None
    url_registry_id = None

    try:
        anchor = await get_gsmarena_anchor(brand, model_name)
        url_registry_id = anchor["url_id"]
        search_log_id = await create_search_log(url_registry_id, triggered_by)
        channels = await get_active_channels()
        if not channels:
            raise ValueError("No active channels in youtube_channels.")

        query = f"{brand} {model_name}"
        all_videos = []
        failed_channels = 0

        for channel in channels:
            try:
                videos = await search_videos_for_channel(channel["yt_channel_id"], query)
                for v in videos:
                    v["channel_id"] = channel["channel_id"]
                all_videos.extend(videos)
            except Exception as e:
                failed_channels += 1
                logger.warning("Channel %r failed: %s", channel.get("channel_name"), e)
                continue

        new_count = 0
        for v in all_videos:
            inserted = await upsert_video(...)
            if inserted:
                new_count += 1

        if failed_channels == len(channels):
            search_status = "failed"
        elif all_videos:
            search_status = "success_with_results"
        else:
            search_status = "success_zero"

        await close_search_log(search_log_id, search_status, len(all_videos), len(channels), None)
        if search_status != "failed":
            await update_url_registry_search_denorm(url_registry_id)

        return { "success": True, "search_log_id": search_log_id,
                 "videos_found": len(all_videos), "new_videos_registered": new_count,
                 "channels_searched": len(channels), "message": search_status }

    except Exception as e:
        if search_log_id is not None:
            await close_search_log(search_log_id, "failed", 0, 0, str(e))
        return { "success": False, "search_log_id": search_log_id,
                 "videos_found": 0, "new_videos_registered": 0,
                 "channels_searched": 0, "message": str(e) }
```

**Key invariants:**
1. `search_log_id = None` init — failure path never crashes calling `close_search_log` on a non-existent row.
2. `url_registry_id = None` init — `update_url_registry_search_denorm` never called if anchor resolution failed.
3. Per-channel failures caught and skipped — one quota error does not wipe all other results.
4. `success_zero` is a valid terminal state, not a failure.
5. `upsert_video` uses `ON CONFLICT DO NOTHING` — re-searching never overwrites `fetched_raw` or `failed` rows.

**Test:** `POST /admin/youtube/search` for a real phone → confirm `success_with_results`, rows in `youtube_video_url_registry` with `status='not_fetched'`. Re-run → confirm no duplicate rows, `new_videos_registered=0` for existing videos.

---

## PHASE 8 — Two-Stage Video Relevance Filter

### Task 8.1 — Create youtube_llm_filter.py

File: `app/services/youtube_llm_filter.py` (new file)

This file implements both filter stages. `video_relevance_filter.py` is NOT changed.

**Stage 1 — `stage1_prefilter(videos, descriptions, brand, model_name)`**

Pure presence check. No scoring. No penalties. A video passes if combined title+description contains BOTH:
1. At least one brand alias for this brand
2. For models with numeric tokens: the primary numeric token is present. For number-free models: a series token OR a `_NUMBER_FREE_IDENTIFIERS` member OR a noncritical token.

`_BRAND_ALIASES` in this file includes `"iphone"` as an alias for Apple and `"pixel"` as an alias for Google (unlike the scoring system where they are series tokens — for Stage 1 presence check they function as brand identifiers).

`_NUMBER_FREE_IDENTIFIERS`: `{ "air", "signature", "fold", "master", "nex", "one" }` — for models without any numeric tokens.

Uses `extract_search_tokens()` from `video_relevance_filter.py` for numeric and series tokens. Uses `_normalize_text()` and `_match_series_token()` from the same module.

Never raises. Returns empty list if no videos pass. Logs Stage 1 rejects at DEBUG level.

**Stage 2 — `llm_filter_videos(videos, descriptions, brand, model_name)` (async)**

Classifies all Stage 1 survivors in parallel via `asyncio.gather`. One Gemini call per video.

- **Model:** `gemini-2.5-flash-lite`
- **Config:** `temperature=0.0`, `max_output_tokens=256`, `response_mime_type="application/json"`
- **Lazy initialization** — `_gemini_model` global, initialized on first call.
- **Description truncated to 500 chars** — sufficient to detect description pollution (always in opening sentence). Tail content (hashtags, equipment lists) is irrelevant.
- **Failure behavior: fails OPEN.** JSON parse error, API error, timeout → `is_relevant=True`, `confidence=low`. Infrastructure errors must never silently drop valid videos.

**System prompt rules (5 rules, applied in order):**

1. **Primary Subject Rule** — video must be *primarily* about the target phone, not just mention it.
2. **Description Pollution Rule** — target phone introduced as backdrop with phrases like "after", "unlike", "compared to", "successor to", "previous", "following", "replacing" → `is_relevant=false`.
3. **Variant Precision Rule** — variants are different products. `Realme 8 4G ≠ Realme 8 5G ≠ Realme 8i`. `Nothing Phone (3a) ≠ (3a) Pro`. `Galaxy S25 ≠ S25 FE ≠ S25 Ultra`. `Motorola G96 ≠ G85 ≠ G86 Power`. `OnePlus Nord CE 4 ≠ Nord CE 4 Lite`. `iQOO Z9 ≠ Z9s ≠ Z9s Pro ≠ Z9x`.
4. **Comparison Rule** — direct head-to-head counts as relevant for BOTH phones. Target among 3+ phones in a group test → not relevant.
5. **Uncertainty Rule** — fail open on ambiguity. `is_relevant=true`, `confidence=low`.

**JSON response schema:** `{ "is_relevant": bool, "primary_subject": str, "confidence": "high"|"medium"|"low", "reason": str }`

**Test Stage 1:**
```python
from app.services.youtube_llm_filter import stage1_prefilter

# Motorola G96 5G
videos = [
    {"yt_video_id": "v1", "video_title": "Motorola G96 5G Full Review"},           # pass
    {"yt_video_id": "v2", "video_title": "Moto G96 Camera Test 2024"},              # pass (alias)
    {"yt_video_id": "v3", "video_title": "G96 5G — Ultra Smooth Display"},          # pass (brand in desc)
    {"yt_video_id": "v4", "video_title": "Motorola G85 5G Review"},                 # FAIL (wrong number)
    {"yt_video_id": "v5", "video_title": "Samsung Galaxy A96 5G Full Review"},      # FAIL (wrong brand)
    {"yt_video_id": "v6", "video_title": "Motorola G96 vs G85 — Which to Buy?"},    # pass (comparison)
]
descriptions = {
    "v1": "Motorola G96 5G has amazing features. Ultra smooth 120Hz display.",
    "v2": "Moto G96 camera beats pro-grade competitors. Power packed chipset.",
    "v3": "The G96 5G Motorola phone has ultra performance.",
    "v4": "Motorola G85 5G comes with power and performance.",
    "v5": "Samsung Galaxy A96 5G camera review.",
    "v6": "Motorola G96 5G vs G85 5G — full comparison.",
}
result = stage1_prefilter(videos, descriptions, "Motorola", "G96 5G")
passed_ids = [v["yt_video_id"] for v in result]
assert "v1" in passed_ids and "v2" in passed_ids and "v3" in passed_ids
assert "v4" not in passed_ids and "v5" not in passed_ids
assert "v6" in passed_ids
```

**Syntax checks after implementation:**
```bash
python -m py_compile app/services/youtube_llm_filter.py
python -c "from app.services.youtube_llm_filter import stage1_prefilter, llm_filter_videos; print('OK')"
```

---

### Task 8.2 — Update youtube_search_orchestrator.py to use two-stage filter

File: `app/services/youtube_search_orchestrator.py`

**Change 1 — Update imports:**

Remove `filter_videos` from imports (no longer used in the live pipeline). Keep `extract_search_tokens`, `_normalize_text`, `_matches` (still used by `prioritize_by_connectivity()`). Add new imports:

```python
from app.services.video_relevance_filter import (
    extract_search_tokens, _normalize_text, _matches
)
from app.services.youtube_llm_filter import stage1_prefilter, llm_filter_videos
```

**Change 2 — Add `prioritize_by_connectivity()` function** (if not already present):

```python
def prioritize_by_connectivity(
    videos: list[dict],
    descriptions: dict[str, str],
    target_connectivity: str | None,
    has_4g: bool,
    has_5g: bool,
) -> list[dict]:
    """
    Reorders videos to put connectivity-matched videos first.
    Only applies if BOTH 4G and 5G variants exist in the registry for this phone.
    Uses space-aware pattern against normalized text:
        target_connectivity == "5g" → pattern r'\b5\s+g\b'
        target_connectivity == "4g" → pattern r'\b4\s+g\b'
    (Space-aware because _normalize_text expands "5g" → "5 g".)
    Returns original order if no preferred videos found.
    """
```

**Change 3 — Replace filtering call inside per-channel loop:**

Replace the single `filter_videos(...)` call with:

```python
if videos:
    video_ids = [v["yt_video_id"] for v in videos]
    descriptions = await fetch_video_descriptions(video_ids)

    # Stage 1: Pure presence check — no scoring, no penalties.
    # Eliminates videos with no brand/number relationship to the target.
    videos = stage1_prefilter(videos, descriptions, brand, model_name)

    # Stage 2: LLM semantic verification of Stage 1 survivors.
    # Handles description pollution, comparison videos, variant disambiguation,
    # successor-framing. All survivors classified in parallel via asyncio.gather.
    videos = await llm_filter_videos(videos, descriptions, brand, model_name)

    # Connectivity prioritization — runs on final filtered set.
    videos = prioritize_by_connectivity(
        videos=videos,
        descriptions=descriptions,
        target_connectivity=target_conn,
        has_4g=variant_info["has_4g"],
        has_5g=variant_info["has_5g"],
    )
```

Also add before the channel loop (pre-calculate outside for performance):
```python
tokens = extract_search_tokens(brand, model_name)
target_conn = tokens["connectivity"]  # already "5g" or "4g" or None — do NOT re-normalize
variant_info = await check_connectivity_variants(brand, model_name)
```

**What does NOT change:** function signature, initialization guards (`search_log_id = None`, `url_registry_id = None`), search log lifecycle, upsert loop, status determination (`failed`/`success_with_results`/`success_zero`), denorm update, outer exception handler.

**Syntax check:**
```bash
python -m py_compile app/services/youtube_search_orchestrator.py
python -c "from app.services.youtube_search_orchestrator import run_youtube_search; print('OK')"
```

---

## PHASE 9 — Search API Endpoint

### Task 9.1 — POST /admin/youtube/search

File: `app/api/admin.py`

```
POST /admin/youtube/search
Body: { "brand": str, "model_name": str, "triggered_by": str }
```

- `triggered_by` must be one of: `"initial"`, `"admin_manual"`, `"scheduled"`. Reject any other value with HTTP 400.
- Call `run_youtube_search(brand, model_name, triggered_by)`.
- On success return HTTP 200:
```json
{ "success": true, "search_log_id": 12, "videos_found": 8,
  "new_videos_registered": 3, "channels_searched": 12, "message": "success_with_results" }
```
- On failure return HTTP 500 with the error message. Do not surface internal stack traces.

---

## PHASE 10 — Admin Read Endpoints (YouTube Tab)

### Task 10.1 — GET /admin/youtube/phones

```
GET /admin/youtube/phones?brand=Samsung
```

Query `pipeline.url_registry` for all distinct models where `brand={brand}` and `site_name='gsmarena'`. LEFT JOIN `pipeline.youtube_search_log` for the most recent search run per phone.

Response:
```json
{
  "phones": [
    { "brand": "Samsung", "model_name": "Galaxy S25", "url_registry_id": 42,
      "last_searched_at": "2025-01-15T10:30:00Z", "search_count": 3,
      "last_search_status": "success_with_results",
      "videos_total": 8, "videos_fetched_raw": 5, "videos_failed": 1, "videos_not_fetched": 2 }
  ]
}
```

`last_search_status` is `null` if phone has never been searched. Video counts require COUNT aggregation on `youtube_video_url_registry` grouped by status.

---

### Task 10.2 — GET /admin/youtube/videos

```
GET /admin/youtube/videos?brand=Samsung&model=Galaxy S25
```

Resolve the GSMArena anchor, call `get_videos_for_phone()`. Compute `badge_color`:

| `status` | `badge_color` |
|---|---|
| `not_fetched` | `"gray"` |
| `currently_fetching` | `"yellow"` |
| `fetched_raw` | `"green"` |
| `failed` | `"red"` |

---

## PHASE 11 — YouTube Storage Path Builder

### Task 11.1 — build_youtube_storage_paths()

File: `app/utils/path_builder.py` (add to existing file, do not modify `build_storage_paths()` or `slugify()`)

```python
def build_youtube_storage_paths(
    brand: str,
    model: str,
    channel_name: str,
    yt_channel_id: str,
) -> dict:
    """
    Returns dict with keys: srt_path, processed_path, translated_path.

    Path format:
        {brand_slug}/{model_slug}/raw_transcripts/{brand_slug}-{model_slug}-{channel_slug}-raw.srt
        {brand_slug}/{model_slug}/processed_transcripts/{brand_slug}-{model_slug}-{channel_slug}-processed.txt
        {brand_slug}/{model_slug}/processed_transcripts/{brand_slug}-{model_slug}-{channel_slug}-translated.txt

    Channel slug: slugify(channel_name).
    If the slug is empty after slugification (pure Devanagari/Hindi name with no ASCII),
    fall back to yt_channel_id. Prevents broken double-hyphen paths like:
        samsung/galaxy-s25/raw_transcripts/samsung-galaxy-s25--raw.srt

    All three paths always returned. Orchestrator decides whether to write translated_path
    based on language_code.
    """
```

**Test:**
- `brand="Samsung"`, `model="Galaxy S25"`, `channel_name="Trakin Tech English"` → `srt_path` = `samsung/galaxy-s25/raw_transcripts/samsung-galaxy-s25-trakin-tech-english-raw.srt`
- `brand="Nothing"`, `model="Phone (2a)"` → model slug = `phone-2a` (parentheses stripped)
- `channel_name="टेकबार"` (pure Devanagari) → confirm fallback to `yt_channel_id`, no empty segment in path.

---

## PHASE 12 — Transcript Execution Repository

### Task 12.1 — create_transcript_execution()

File: `app/repositories/youtube_execution_repository.py`

```python
async def create_transcript_execution(
    video_registry_id: int,
    started_at: datetime,
) -> int:
    """
    Inserts a new row into pipeline.youtube_transcript_executions with:
        video_registry_id, started_at
        success = False    ← safe default; updated on close
        finished_at = NULL, language_code = NULL, error_message = NULL, duration_ms = NULL

    started_at is passed explicitly from the orchestrator — do NOT use DB DEFAULT NOW().
    Reason: the orchestrator uses datetime.utcnow() for duration calculation. Clock
    divergence between DB and app produces incorrect duration_ms.

    Returns the new transcript_exec_id.
    """
```

---

### Task 12.2 — finish_transcript_execution()

```python
async def finish_transcript_execution(
    exec_id: int,
    success: bool,
    started_at: datetime,
    finished_at: datetime,
    language_code: str | None = None,
    error_message: str | None = None,
) -> None:
    """
    Updates the execution row: success, finished_at, duration_ms, language_code, error_message.

    duration_ms computed here:
        duration_ms = int((finished_at - started_at).total_seconds() * 1000)

    Both timestamps must come from the orchestrator clock. Never re-fetch from DB.
    Use datetime.utcnow() — never datetime.now() (timezone-aware vs naive mismatch).
    """
```

**Test:** Confirm `duration_ms` is positive and matches elapsed time.

---

## PHASE 13 — Video Status Helpers

### Task 13.1 — Video Status Functions

File: `app/repositories/youtube_video_registry_repository.py` (add to existing file from Phase 4)

```python
async def claim_video_for_fetching(video_registry_id: int) -> bool:
    """
    Atomically sets status = 'currently_fetching' ONLY IF current status != 'currently_fetching'.
    Must use a single UPDATE with WHERE clause — NOT a SELECT + UPDATE.
    The two-step approach has a race condition.

    Correct implementation:
        UPDATE pipeline.youtube_video_url_registry
        SET status = 'currently_fetching'
        WHERE video_registry_id = {id}
          AND status != 'currently_fetching'
        RETURNING video_registry_id

    Returns True if claimed. Returns False if already currently_fetching (another run active).
    not_fetched, fetched_raw, and failed are all claimable — re-fetching is intentional.
    """

async def set_video_fetched_raw(video_registry_id: int) -> None:
    """Sets status = 'fetched_raw'. Terminal success state."""

async def set_video_failed(video_registry_id: int) -> None:
    """Sets status = 'failed'. Terminal content failure. Not retried automatically."""

async def set_video_not_fetched(video_registry_id: int) -> None:
    """Sets status = 'not_fetched'. Releases claim on infrastructure failure. Allows retry."""
```

**Test `claim_video_for_fetching` for race condition:** Set a video to `not_fetched`. Call `claim_video_for_fetching` twice in rapid succession. Confirm only one returns `True`, the other returns `False`.

---

## PHASE 14 — Transcript Fetch Client

### Task 14.1 — fetch_transcript_srt() and get_language_priority()

File: `app/services/youtube_transcript_client.py`

**Important — breaking change in youtube-transcript-api v1.2.4:** `YouTubeTranscriptApi.list_transcripts()` was replaced with an instance-based API. `fetch_transcript_srt()` must use `http.cookiejar.MozillaCookieJar` + `requests.Session` passed as `http_client=` parameter:

```python
import http.cookiejar, os, requests
from youtube_transcript_api import YouTubeTranscriptApi, NoTranscriptFound, TranscriptsDisabled, VideoUnavailable
from youtube_transcript_api.formatters import SRTFormatter

def _fetch_sync(yt_video_id, language_priority):
    COOKIES_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "cookies.txt")
    cookie_jar = http.cookiejar.MozillaCookieJar(COOKIES_PATH)
    cookie_jar.load(ignore_discard=True, ignore_expires=True)
    session = requests.Session()
    session.cookies = cookie_jar
    api = YouTubeTranscriptApi(http_client=session)
    transcript_list = api.list(yt_video_id)
    # ... (manual first, then auto-generated fallback)
```

YouTubeTranscriptApi calls are synchronous/blocking. Wrap with `asyncio.to_thread(_fetch_sync)`.

`get_language_priority(channel_language)` returns:
- Hindi channels: `["hi", "en"]`
- English and Hindi/English channels: `["en", "hi"]`

`fetch_transcript_srt(yt_video_id, language_priority)` returns `(srt_content, language_code, is_auto_generated)`. Tries manual transcripts first, falls back to auto-generated. Never uses YouTube's built-in translation. Raises `NoTranscriptFound`, `TranscriptsDisabled`, `VideoUnavailable` as terminal content failures; all others as retryable infrastructure failures.

The `cookies.txt` file must be in `.gitignore`. Use a dedicated non-personal Google account — never use personal session cookies.

**Test:** English video → `language_code='en'`. Hindi video with Hindi priority → `language_code='hi'`. Private/unavailable video → `VideoUnavailable` raised. Video with auto-captions only → `is_auto_generated=True`.

---

## PHASE 15 — Translation Service

### Task 15.1 — translate_to_english()

File: `app/services/translation_service.py`

```python
async def translate_to_english(srt_content: str) -> str:
    """
    Translates Hindi (or mixed) SRT transcript to English plain text.
    Model: gemini-2.5-flash-lite
    Output: Plain English paragraphs — no SRT structure, no timestamps

    Uses asyncio.to_thread() — Gemini SDK is synchronous.
    Timeout: 120 seconds.

    Raises GoogleAPIError on infrastructure/quota failure (retryable).
    Raises ValueError if model returns empty output (retryable).
    """
```

Output is passed directly to `process_srt_to_txt()`. Plain text passes through unchanged — only empty lines are removed. SRT structure stripping only applies to actual SRT input.

**System instruction:** translate all spoken content to clear, natural English. Return ONLY translated spoken text as plain paragraphs. No sequence numbers, timestamps, or SRT formatting. No preamble or commentary.

---

## PHASE 16 — SRT Processor

### Task 16.1 — process_srt_to_txt()

File: `app/services/srt_processor.py`

```python
def process_srt_to_txt(content: str) -> str:
    """
    Converts SRT content (or plain text) to clean plain text for LangExtract.

    For SRT input, removes:
      - Sequence number lines (purely numeric, e.g. '1', '42')
      - Timestamp lines (matching HH:MM:SS,mmm --> HH:MM:SS,mmm)
      - Empty lines

    For plain text (translated Hindi content), the same function passes it through
    correctly — no sequence numbers or timestamps to strip, only empty lines removed.

    Returns empty string if all lines stripped — valid edge case, no crash.
    """
```

---

## PHASE 17 — Raw Transcript Data Repository

### Task 17.1 — insert_raw_transcript_data()

File: `app/repositories/youtube_raw_transcript_repository.py`

```python
async def insert_raw_transcript_data(
    video_registry_id: int,
    transcript_exec_id: int,
    srt_path: str,
    processed_transcript_path: str,
    translated_transcript_path: str | None,
    file_size_bytes: int,
    language_code: str | None,
    is_auto_generated: bool,
    translation_status: str,
    translation_language_code: str | None,
) -> int:
    """
    Inserts into pipeline.youtube_raw_transcript_data.

    translation_status must be one of: 'not_required', 'translation_complete'
    In-progress states are never inserted — a row only exists when the full
    atomic pipeline completed.

    processed_transcript_path is NOT NULL — the pipeline guarantees the TXT
    was created before this insert is called.

    transcript_exec_id has a UNIQUE constraint — inserting twice raises DB error intentionally.

    file_size_bytes is the SRT byte length only.

    Returns raw_transcript_id.
    """
```

---

### Task 17.2 — get_raw_transcript_data()

```python
async def get_raw_transcript_data(video_registry_id: int) -> dict | None:
    """
    Fetches the raw transcript data row for the given video.
    Returns None if no row exists. Returns row dict if found.
    """
```

**Test:** Insert with `translation_status='not_required'` → success. Insert same `transcript_exec_id` again → confirm unique constraint error. `get_raw_transcript_data` for video with no row → confirm `None` returned.

---

## PHASE 18 — Transcript Pipeline Orchestrator

### Task 18.1 — run_transcript_pipeline()

File: `app/services/youtube_transcript_orchestrator.py`

This is the most critical function. Implement exactly as specified, including all initialization guards.

```python
CONTENT_FAILURE_TYPES = (NoTranscriptFound, TranscriptsDisabled, VideoUnavailable)

async def run_transcript_pipeline(video_registry_id: int) -> dict:
    """
    Full atomic transcript pipeline for one video.
    Fetch SRT → Translate (if non-English) → Process to TXT → Insert DB row → Mark fetched_raw.
    Returns dict with: success, exec_id, message.
    """
    exec_id = None
    video_reg_id = None
    claimed = False
    srt_uploaded = False
    paths = None
    started_at = None
    language_code = None

    try:
        video_row = await get_video_row(video_registry_id)
        video_reg_id = video_row["video_registry_id"]
        phone_info = await get_phone_info_for_video(video_registry_id)

        paths = build_youtube_storage_paths(
            brand=phone_info["brand"], model=phone_info["model_name"],
            channel_name=video_row["channel_name"], yt_channel_id=video_row["yt_channel_id"],
        )

        # Pre-emptively delete derivative files from any previous failed run.
        # SRT is NOT deleted — it is overwritten at Step 1.
        await delete_file(paths["processed_path"])
        await delete_file(paths["translated_path"])

        claimed = await claim_video_for_fetching(video_reg_id)
        if not claimed:
            raise HTTPException(status_code=409, detail="Pipeline already running for this video.")

        started_at = datetime.utcnow()
        exec_id = await create_transcript_execution(video_reg_id, started_at)

        lang_priority = get_language_priority(video_row["language"])

        # STEP 1: FETCH AND STORE SRT
        srt_content, language_code, is_auto_generated = await fetch_transcript_srt(
            video_row["yt_video_id"], lang_priority
        )
        srt_bytes = srt_content.encode("utf-8")
        await upload_file(paths["srt_path"], srt_bytes, "text/plain")
        srt_uploaded = True
        # SRT is now immutable — never deleted from this point, even on failure.

        # STEP 2: TRANSLATE (non-English only)
        needs_translation = language_code != "en"
        translated_path = None
        if needs_translation:
            translated_text = await translate_to_english(srt_content)
            await upload_file(paths["translated_path"], translated_text.encode("utf-8"), "text/plain")
            translated_path = paths["translated_path"]
            text_for_processing = translated_text
        else:
            text_for_processing = srt_content

        # STEP 3: PROCESS TO TXT
        processed_text = process_srt_to_txt(text_for_processing)
        if not processed_text.strip():
            raise ValueError("Processed transcript is empty after cleaning.")
        await upload_file(paths["processed_path"], processed_text.encode("utf-8"), "text/plain")

        # STEP 4: COMPLETE
        await insert_raw_transcript_data(
            video_registry_id=video_reg_id, transcript_exec_id=exec_id,
            srt_path=paths["srt_path"], processed_transcript_path=paths["processed_path"],
            translated_transcript_path=translated_path,
            file_size_bytes=len(srt_bytes), language_code=language_code,
            is_auto_generated=is_auto_generated,
            translation_status="translation_complete" if needs_translation else "not_required",
            translation_language_code="en" if needs_translation else None,
        )
        finished_at = datetime.utcnow()
        await finish_transcript_execution(exec_id, True, started_at, finished_at, language_code=language_code)
        await set_video_fetched_raw(video_reg_id)

        return { "success": True, "exec_id": exec_id, "message": "Pipeline completed successfully" }

    except HTTPException:
        raise  # 409 passes through unchanged — do not reset status

    except Exception as e:
        finished_at = datetime.utcnow()
        is_content_failure = isinstance(e, CONTENT_FAILURE_TYPES)

        if srt_uploaded and paths is not None:
            await delete_file(paths["processed_path"])
            await delete_file(paths["translated_path"])

        if exec_id is not None and started_at is not None:
            await finish_transcript_execution(exec_id, False, started_at, finished_at,
                                              language_code=language_code, error_message=str(e))

        if claimed and video_reg_id is not None:
            if is_content_failure:
                await set_video_failed(video_reg_id)     # terminal
            else:
                await set_video_not_fetched(video_reg_id)  # retryable

        return { "success": False, "exec_id": exec_id, "message": str(e) }
```

**All file content encoded explicitly as UTF-8.** Never use implicit encoding — Hindi SRT contains Devanagari characters. Implicit encoding on Windows defaults to `cp1252` and silently corrupts non-ASCII.

---

## PHASE 19 — Transcript Pipeline API Endpoints

### Task 19.1 — POST /admin/youtube/fetch-transcript

File: `app/api/admin.py`

```
POST /admin/youtube/fetch-transcript
Body: { "video_registry_id": int }
```

Call `run_transcript_pipeline(video_registry_id)`. HTTP 200 on success, HTTP 409 on pipeline-already-running, HTTP 500 on any other failure.

---

### Task 19.2 — GET /admin/youtube/transcript/{video_registry_id}/srt

```
GET /admin/youtube/transcript/{video_registry_id}/srt
```

Call `get_raw_transcript_data(video_registry_id)`. If no row: HTTP 404. If row exists: generate a signed URL from Supabase Storage for `srt_path` with 3600-second expiry. Return `{ "signed_url": ..., "expires_in": 3600, "srt_path": ... }`. The backend returns a signed URL only — never streams file bytes directly.

---

### Task 19.3 — POST /admin/youtube/debug/score-video

```
POST /admin/youtube/debug/score-video
Body: { "brand": str, "model_name": str, "yt_video_id": str, "video_title": str }
```

Fetches the video description live from YouTube, runs `score_video()` for diagnostic purposes, and runs `stage1_prefilter()` to show the live pipeline result.

```python
from app.services.video_relevance_filter import extract_search_tokens, score_video
from app.services.youtube_llm_filter import stage1_prefilter

descriptions = await fetch_video_descriptions([body.yt_video_id])
description = descriptions.get(body.yt_video_id, "")
tokens = extract_search_tokens(body.brand, body.model_name)
score = score_video(body.video_title, description, body.brand, body.model_name)

video_dict = {"yt_video_id": body.yt_video_id, "video_title": body.video_title}
passes_stage1 = bool(stage1_prefilter([video_dict], {body.yt_video_id: description}, body.brand, body.model_name))

return {
    "yt_video_id":         body.yt_video_id,
    "video_title":         body.video_title,
    "description_preview": description[:300] if description else "",
    "tokens":              tokens,
    "scorer_score":        score,
    "passes_stage1":       passes_stage1,
    "stage1_method":       "presence_check (brand alias + model number in text)",
    "note": (
        "passes_stage1=true means this video goes to LLM Stage 2 verification. "
        "It does not mean the video will be stored — LLM may still reject it. "
        "scorer_score is informational only; it is NOT used in the live pipeline."
    ),
}
```

---

## PHASE 20 — Edge Case Reference

### Video Status Guard

| Current `status` | `claim_video_for_fetching` returns | Behaviour |
|---|---|---|
| `not_fetched` | `True` | Normal first-time fetch — proceed |
| `currently_fetching` | `False` | Another run active — return HTTP 409, do not proceed |
| `fetched_raw` | `True` | Re-fetch allowed — derivative files cleaned first |
| `failed` | `True` | Retry allowed — derivative files cleaned first |

### Failure Type Reference

| Failure | Exception | `status` set to | Retryable |
|---|---|---|---|
| No captions on video | `NoTranscriptFound` | `failed` | No |
| Captions disabled | `TranscriptsDisabled` | `failed` | No |
| Video private / unavailable / age-restricted | `VideoUnavailable` | `failed` | No |
| YouTube API network timeout | `httpx.TimeoutException` | `not_fetched` | Yes |
| Gemini translation API error | `GoogleAPIError` | `not_fetched` | Yes |
| Translation returned empty output | `ValueError` | `not_fetched` | Yes |
| Storage upload failure | `Exception` | `not_fetched` | Yes |
| DB insert failure | `Exception` | `not_fetched` | Yes |

---

## PHASE 21 — Manual Test Checklist

Run in order after all phases are complete.

**Search flow:**

1. `POST /admin/youtube/search` for a real phone → confirm `success_with_results`, rows in `youtube_video_url_registry` with `status='not_fetched'`
2. Re-run same search → confirm no duplicate rows, `new_videos_registered=0` for already-known videos, existing rows untouched
3. Search for a phone with no reviews → confirm `success_zero`, search log records it, no error raised
4. `POST /admin/youtube/search` with invalid `triggered_by="auto"` → confirm HTTP 400
5. `GET /admin/youtube/phones?brand=Samsung` → confirm correct search timestamp and video counts

**Two-stage filter:**

6. `POST /admin/youtube/search` for `brand="Motorola"`, `model_name="G96 5G"` → confirm `videos_found` significantly lower than raw search results, all registered videos are actually about the Motorola G96 5G
7. `POST /admin/youtube/search` for `brand="Samsung"`, `model_name="Galaxy A55 5G"` → confirm no Galaxy A56 videos registered (Stage 2 LLM rejects description-pollution videos)
8. `POST /admin/youtube/search` for `brand="Apple"`, `model_name="iPhone 17 Pro Max"` → confirm Xiaomi 17 Pro Max videos rejected by Stage 1 (brand alias fails)

**English video pipeline:**

9. Pick `video_registry_id` for an English channel video. `POST /admin/youtube/fetch-transcript` → confirm HTTP 200, `status='fetched_raw'`
10. Confirm `youtube_raw_transcript_data` row with `translation_status='not_required'`, `translated_transcript_path=NULL`
11. Confirm SRT file at `{brand}/{model}/raw_transcripts/` in Supabase Storage
12. Confirm processed TXT at `{brand}/{model}/processed_transcripts/`
13. `GET /admin/youtube/transcript/{video_registry_id}/srt` → confirm signed URL returned and resolves to readable SRT

**Hindi video pipeline:**

14. Pick `video_registry_id` for a Hindi channel video → confirm HTTP 200
15. Confirm `translation_status='translation_complete'`, `translation_language_code='en'`
16. Confirm both translated TXT and processed TXT files exist in Storage
17. Open processed TXT → confirm clean English text with no timestamps or sequence numbers

**Failure and retry:**

18. Pick a private/unavailable video → confirm `status='failed'`, execution log `success=FALSE`, no files in Storage
19. Re-trigger on the same `failed` video → confirm it is not blocked, pipeline attempts again
20. Trigger two simultaneous pipeline requests for the same video → confirm only one proceeds, other returns HTTP 409, DB in consistent state
21. Re-trigger on an already `fetched_raw` video → confirm it proceeds (no 409), old derivative files deleted, SRT overwritten at same path

**Badge and UI data:**

22. `GET /admin/youtube/videos?brand=Samsung&model=Galaxy S25` → confirm `badge_color='green'` for `fetched_raw`, `'gray'` for `not_fetched`, `'red'` for `failed`
23. `GET /admin/youtube/phones?brand=Samsung` → confirm video counts match actual DB state

**Path correctness:**

24. Fetch transcript for `Nothing Phone (2a)` → confirm Storage path has `nothing-phone-2a` (no parentheses)
25. Fetch transcript for a Hindi channel with Devanagari name → confirm `yt_channel_id` fallback used, no empty segment in path

**Anchor resolution:**

26. `POST /admin/youtube/search` for a phone with no `gsmarena` row → confirm clear error surfaced, no search log created, no crash

**Debug endpoint:**

27. `POST /admin/youtube/debug/score-video` with a known correct video → confirm `passes_stage1=true` and `scorer_score` is informational
28. `POST /admin/youtube/debug/score-video` with a known wrong video (different brand) → confirm `passes_stage1=false`
