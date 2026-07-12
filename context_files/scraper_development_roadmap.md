# Raw Data Pipeline — Backend Build System Prompt

You are building the FastAPI backend for a phone specifications raw data pipeline.
Build one task at a time. Do not proceed to the next task until the current one is implemented and tested.
Each phase is isolated by design. Do not combine phases.

---

## Project Context (Read First)

- **Database:** Supabase Postgres, schema name `pipeline`. All DB calls use `.schema("pipeline")`.
- **Storage:** Supabase Storage, private bucket named `raw_files`.
- **Scraping tool:** Firecrawl API only. No Playwright in the backend.
- **Trigger:** Every scrape is admin-triggered via API. The backend never auto-picks records.
- **Screenshots:** Firecrawl returns base64 strings. Convert all of them to WebP using Pillow before uploading.
- **Environment variables required:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FIRECRAWL_API_KEY`

---

## PHASE 0 — Project Skeleton (No Business Logic)

### Task 0.1 — FastAPI Project Structure

Create the following folder structure. No logic yet, just files with empty stubs.

```
app/
  main.py
  core/
    config.py
    supabase_client.py
  services/
    firecrawl_client.py
    config_resolver.py
    scrape_orchestrator.py
    storage_service.py
  repositories/
    url_registry_repository.py
    execution_repository.py
    raw_data_repository.py
  utils/
    image_utils.py
    path_builder.py
  api/
    admin.py
```

`main.py` should create the FastAPI app and include the admin router.

---

### Task 0.2 — Environment Config Loader

File: `app/core/config.py`

- Use `python-dotenv` to load `.env`
- Expose `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FIRECRAWL_API_KEY` as settings
- On startup, log that config loaded successfully. Do NOT print secret values.

---

### Task 0.3 — Supabase Client Initialization

File: `app/core/supabase_client.py`

- Initialize `supabase-py` client using `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`
- Expose a single `supabase` client instance imported by all other modules
- All queries must use `.schema("pipeline")` before `.table(...)`

Test endpoint to add in `api/admin.py`:
```
GET /health/db
→ Run: SELECT url_id FROM pipeline.url_registry LIMIT 1
→ Return: { "status": "ok" } if successful
```

---

### Task 0.4 — Firecrawl HTTP Client Wrapper

File: `app/services/firecrawl_client.py`

- Use `httpx` (async)
- Set an explicit timeout — Firecrawl scrapes can take time but a hanging request with no timeout will freeze the pipeline permanently and leave `url_registry.status` stuck at `currently_scraping`:

```python
FIRECRAWL_TIMEOUT = httpx.Timeout(120.0)  # 120 seconds total
```

- Implement:

```python
async def scrape_with_firecrawl(resolved_config: dict) -> dict:
    """
    Posts resolved_config to the Firecrawl /scrape endpoint.
    Returns the raw JSON response as a dict.

    Raises a descriptive exception if:
      - HTTP request fails or times out
      - Response JSON has success=False (includes Firecrawl's own error message)
      - Response is missing expected top-level structure
    """
    async with httpx.AsyncClient(timeout=FIRECRAWL_TIMEOUT) as client:
        response = await client.post(
            "https://api.firecrawl.dev/v1/scrape",
            headers={"Authorization": f"Bearer {FIRECRAWL_API_KEY}"},
            json=resolved_config
        )
        response.raise_for_status()
        data = response.json()
        if not data.get("success"):
            raise ValueError(f"Firecrawl returned success=False: {data.get('error', 'no error message')}")
        return data
```

- No DB. No storage. Just the HTTP call.
- Test with a hardcoded minimal config to confirm connectivity.
- Test timeout handling with a mock that hangs — confirm `httpx.TimeoutException` is raised.

---

## PHASE 1 — Read-Only Admin Data APIs

These endpoints feed the Admin UI dropdowns. Build and test all three before moving to Phase 2.

---

### Task 1.1 — Get Distinct Brands

File: `app/api/admin.py`

```
GET /admin/brands
```

Query `pipeline.url_registry` for all distinct `brand` values, sorted alphabetically.

Response:
```json
{ "brands": ["Apple", "CMF", "Google", "iQOO", ...] }
```

---

### Task 1.2 — Get Models By Brand

```
GET /admin/models?brand=Samsung
```

Query all rows from `pipeline.url_registry` where `brand = {brand}`.
Group by `model_name`. For each model, aggregate the statuses of all its source sites and compute a `color` field using **exactly** this logic:

| Condition | color value |
|---|---|
| All source sites are `not_scraped` | `"red"` |
| Mix — at least one `not_scraped` or `currently_scraping`, at least one is `scraped_raw` or `stored_mainDB` | `"orange"` |
| All source sites are `scraped_raw` | `"yellow"` |
| All source sites are `stored_mainDB` | `"green"` |

Note: `currently_scraping` counts as "not done" for the orange condition.

Response:
```json
{
  "models": [
    { "model_name": "Galaxy S25", "color": "red" },
    { "model_name": "Galaxy S25 Ultra", "color": "orange" },
    { "model_name": "Galaxy A55", "color": "green" }
  ]
}
```

---

### Task 1.3 — Get Source Sites For a Model

```
GET /admin/sites?brand=Samsung&model=Galaxy S25
```

Query all rows from `pipeline.url_registry` where `brand = {brand}` AND `model_name = {model}`.
Return each source site with its status and badge color using **exactly** this logic:

| status value | badge_color |
|---|---|
| `not_scraped` | `"red"` |
| `currently_scraping` | `"blue"` |
| `scraped_raw` | `"green"` |
| `stored_mainDB` | `"green"` |

Both `scraped_raw` and `stored_mainDB` return green at the site level — once the raw file is in Storage, that source's scraping job is complete.

Response:
```json
{
  "sites": [
    { "site_name": "samsung_flagship", "display_name": "Samsung Flagship", "status": "not_scraped", "badge_color": "red" },
    { "site_name": "gsmarena", "display_name": "GSMArena", "status": "scraped_raw", "badge_color": "green" },
    { "site_name": "smartprix", "display_name": "Smartprix", "status": "currently_scraping", "badge_color": "blue" }
  ]
}
```

---

## PHASE 2 — Screenshot Assembly Utility

Independent utility. No DB or storage integration yet.

### Task 2.1 — Implement assemble_screenshot()

File: `app/utils/image_utils.py`

```python
import base64
import io
from PIL import Image

def assemble_screenshot(base64_string: str) -> bytes:
    """
    Converts a Firecrawl base64 screenshot string into WebP bytes
    ready for upload to Supabase Storage.

    Firecrawl may return a data URI prefix like "data:image/png;base64,..."
    This function strips the prefix before decoding.
    """
    if ',' in base64_string:
        base64_string = base64_string.split(',', 1)[1]

    image_bytes = base64.b64decode(base64_string)
    image = Image.open(io.BytesIO(image_bytes))

    webp_buffer = io.BytesIO()
    image.save(webp_buffer, format='WEBP', quality=85)
    webp_buffer.seek(0)

    return webp_buffer.read()
```

Test:
- Pass a real or synthetically generated base64 PNG string
- Confirm returned bytes are non-empty
- Confirm `Image.open(io.BytesIO(result)).format == 'WEBP'`

Dependency: `Pillow`

---

## PHASE 3 — Config Resolution Engine

### Task 3.1 — Template Resolver

File: `app/services/config_resolver.py`

```python
import json

def resolve_config(
    template_jsonb: dict,
    site_name: str,
    url: str,
    scrape_identifier: str | None
) -> dict:
    """
    Substitutes placeholders in the Firecrawl config template.

    Placeholder rules:
    - google_pixel_newer  → replaces {{PHONE_ID}} with scrape_identifier
                            (model name with spaces stripped, e.g. "Pixel9proXL")
    - google_pixel_older  → replaces {{PHONE_NAME}} with scrape_identifier
                            (exact model name, e.g. "Pixel 5a")
    - all other sites     → replaces {{URL}} with url
    """
    # Guard: Pixel sites require scrape_identifier — fail loudly with a clear message.
    # Without this guard, Python's str.replace() would silently inject the string "None"
    # into the config, causing Firecrawl to receive a broken identifier with no obvious error.
    if site_name in ('google_pixel_newer', 'google_pixel_older'):
        if not scrape_identifier:
            raise ValueError(
                f"scrape_identifier is required for site_name='{site_name}' "
                f"but got None. Check the url_registry row for this phone."
            )

    config_str = json.dumps(template_jsonb)

    if site_name == 'google_pixel_newer':
        config_str = config_str.replace('{{PHONE_ID}}', scrape_identifier)
    elif site_name == 'google_pixel_older':
        config_str = config_str.replace('{{PHONE_NAME}}', scrape_identifier)
    else:
        config_str = config_str.replace('{{URL}}', url)

    return json.loads(config_str)
```

Test all four cases:
1. `site_name='google_pixel_newer'`, `scrape_identifier='Pixel9proXL'` → success
2. `site_name='google_pixel_older'`, `scrape_identifier='Pixel 5a'` → success
3. `site_name='gsmarena'`, `url='https://gsmarena.com/...'` → success
4. `site_name='google_pixel_newer'`, `scrape_identifier=None` → must raise `ValueError` with a clear message

No scraping yet.

---

## PHASE 4 — Storage Layer

Build and test file uploads before connecting to scraping logic.

### Task 4.1 — Supabase Storage Upload + Delete Helpers

File: `app/services/storage_service.py`

```python
async def upload_file(path: str, file_bytes: bytes, content_type: str) -> str:
    """
    Uploads file_bytes to the raw_files bucket at the given path.
    Returns the storage path string.
    Raises an exception on upload failure.
    """

async def delete_file(path: str) -> None:
    """
    Deletes a file from the raw_files bucket at the given path.
    Used by the orchestrator to clean up orphaned files when a partial
    upload succeeds but a later step (DB insert, etc.) fails.
    Does NOT raise if the file does not exist — silent no-op is correct here.
    """
```

- Bucket name: `raw_files`
- Use service role client (bypasses RLS)
- Test `upload_file` by uploading a dummy `.md` and a dummy `.webp`, confirm they appear in the bucket
- Test `delete_file` by deleting one of the test uploads and confirming it is gone
- Test `delete_file` on a non-existent path — confirm it does not raise

---

### Task 4.2 — File Path Generator

File: `app/utils/path_builder.py`

**Slug normalization — apply to both brand and model:**
1. Lowercase
2. Replace any character that is not a letter or digit with a hyphen
3. Collapse consecutive hyphens into one
4. Strip leading and trailing hyphens

Examples:
- `"Galaxy S25 Ultra"` → `"galaxy-s25-ultra"`
- `"iPhone 16 Pro+"` → `"iphone-16-pro"`
- `"Pixel 9 Pro Fold"` → `"pixel-9-pro-fold"`
- `"CMF Phone (2) Pro"` → `"cmf-phone-2-pro"`

**Folder and short code mapping:**

| site_name | Storage folder | Filename short code |
|---|---|---|
| `gsmarena` | `GSMarena/` | `gsm` |
| `smartprix` | `Smartprix/` | `smartprix` |
| anything else | `official/` | `official` |

Timestamp format: `DD-MM-YY-HH-MM-SS`

**Full path pattern:**
```
{brand_slug}/{model_slug}/{folder}/{brand_slug}-{model_slug}-{short_code}-{timestamp}.md
{brand_slug}/{model_slug}/{folder}/screenshot_before-{brand_slug}-{model_slug}-{short_code}-{timestamp}.webp
{brand_slug}/{model_slug}/{folder}/screenshot_after-{brand_slug}-{model_slug}-{short_code}-{timestamp}.webp
```

```python
import re
from datetime import datetime

def slugify(text: str) -> str:
    text = text.lower()
    text = re.sub(r'[^a-z0-9]+', '-', text)
    text = re.sub(r'-+', '-', text)
    return text.strip('-')

def build_storage_paths(brand: str, model: str, site_name: str) -> dict:
    """
    Returns a dict with keys:
        markdown_path, screenshot_before_path, screenshot_after_path, timestamp
    All paths are relative to the raw_files bucket root.
    timestamp is returned so the orchestrator can use the same value for all files
    in the same scrape run — do not call this function twice for one scrape.
    """
```

Test with `brand="Samsung"`, `model="Galaxy S24"`, `site_name="gsmarena"`:
- Expected folder: `samsung/galaxy-s24/GSMarena/`
- Expected filename prefix: `samsung-galaxy-s24-gsm-{timestamp}`

Test with `brand="Apple"`, `model="iPhone 16 Pro+"`, `site_name="apple_official"`:
- Expected folder: `apple/iphone-16-pro/official/`

---

## PHASE 5 — Execution Logging Layer

### Task 5.1 — Create Execution Row

File: `app/repositories/execution_repository.py`

```python
from datetime import datetime

async def create_execution(
    url_registry_id: int,
    template_id: int,
    started_at: datetime
) -> int:
    """
    Inserts a new row into pipeline.scrape_executions.

    started_at is passed explicitly from the orchestrator — do NOT rely on DB DEFAULT NOW().
    Reason: if the DB generates its own timestamp and the orchestrator uses datetime.utcnow(),
    the two clocks can diverge due to timezone differences or network latency, producing
    incorrect or negative duration_ms values. Both timestamps must come from the same clock.

    Returns the new execution_id.
    """
```

---

### Task 5.2 — Finish Execution Row

```python
async def finish_execution(
    execution_id: int,
    success: bool,
    started_at: datetime,
    finished_at: datetime,
    error_message: str | None = None
) -> None:
    """
    Updates the scrape_executions row: success, finished_at, duration_ms, error_message.

    duration_ms is computed here from the two datetime objects:
        duration_ms = int((finished_at - started_at).total_seconds() * 1000)

    Both started_at and finished_at must come from the orchestrator — do not re-fetch
    from DB. This guarantees they are on the same clock.
    """
```

Test both functions manually against the real DB.

---

## PHASE 6 — Raw Scraped Data Insert Layer

### Task 6.1 — Insert raw_scraped_data Row

File: `app/repositories/raw_data_repository.py`

```python
async def insert_raw_scraped_data(
    url_registry_id: int,
    execution_id: int,
    template_id: int,
    phone_brand: str,
    phone_model: str,
    markdown_url: str,
    screenshot_before_url: str | None,
    screenshot_after_url: str | None,
    file_size_bytes: int | None
) -> int:
    """
    Inserts into pipeline.raw_scraped_data.
    status defaults to 'review_pending'.
    Returns raw_id.
    """
```

**`file_size_bytes` definition:** This represents the size of the markdown file only, in bytes — `len(markdown_bytes)` where `markdown_bytes = markdown_content.encode("utf-8")`. Screenshots are already represented by their presence/absence via the URL columns. Do not include screenshot sizes.

- `execution_id` has a UNIQUE constraint — inserting twice for the same execution will raise a DB error. This is intentional.
- `screenshot_before_url` and `screenshot_after_url` may be NULL depending on the template. Pass `None` if not applicable.

Test with dummy storage paths.

---

## PHASE 7 — URL Registry Status Updates

### Task 7.1 — Atomic Status Claim + Helpers

File: `app/repositories/url_registry_repository.py`

```python
async def get_url_registry_row(brand: str, model_name: str, site_name: str) -> dict:
    """
    Fetches the full url_registry row matching (brand, model_name, site_name).
    Raises ValueError if no row found.
    """

async def claim_for_scraping(url_id: int) -> bool:
    """
    Atomically sets status = 'currently_scraping' ONLY IF the current status
    is NOT already 'currently_scraping'.

    Implementation must use a single UPDATE with a WHERE clause — NOT a
    separate SELECT followed by UPDATE. The two-step approach has a race
    condition where two simultaneous requests can both read 'not_scraped'
    and both proceed.

    Correct pattern:
        UPDATE pipeline.url_registry
        SET status = 'currently_scraping', updated_at = NOW()
        WHERE url_id = {url_id}
          AND status != 'currently_scraping'
        RETURNING url_id

    Returns True if the row was claimed (RETURNING returned a row).
    Returns False if no row was updated (already currently_scraping).

    Note: statuses 'scraped_raw' and 'stored_mainDB' ARE allowed to be
    claimed — re-scraping is permitted. The Admin UI shows a warning popup
    before the request is sent, but the backend does not block it.
    """

async def set_status_scraped_raw(url_id: int) -> None:
    """Sets status = 'scraped_raw'"""

async def set_status_not_scraped(url_id: int) -> None:
    """Sets status = 'not_scraped'. Used on failure to release the lock and allow retry."""
```

Test `claim_for_scraping` for the race condition:
- Set a row to `not_scraped`
- Call `claim_for_scraping` twice in rapid succession
- Confirm only one returns `True`, the other returns `False`

---

## PHASE 8 — Orchestrator: Full Scrape Flow

### Task 8.1 — Firecrawl Response Validator

Add to `app/services/firecrawl_client.py`:

```python
def validate_firecrawl_response(response: dict, template_name: str) -> None:
    """
    Validates the Firecrawl response structure before the orchestrator
    attempts to access any fields. Raises ValueError with a descriptive
    message on any structural problem.

    Checks:
    1. response["success"] is True (already checked in scrape_with_firecrawl, but double-check)
    2. response["data"] exists and is a dict
    3. response["data"]["markdown"] exists and is a non-empty string
    4. For simple_config_template: response["data"]["screenshot"] exists and is a non-empty string
    5. For all other templates: response["data"]["actions"]["screenshots"] exists,
       is a list, and has at least one item
    """
```

---

### Task 8.2 — Screenshot Extractor

Add to `app/utils/image_utils.py`:

```python
def extract_screenshots(response: dict, template_name: str) -> dict:
    """
    Extracts and converts screenshots from the Firecrawl response.
    Returns: {"before": webp_bytes_or_None, "after": webp_bytes_or_None}

    For simple_config_template: reads from response["data"]["screenshot"]
    For all others: reads from response["data"]["actions"]["screenshots"] by index.

    Calls assemble_screenshot() on each base64 string to produce WebP bytes.
    """
```

Use this table for index and slot mapping:

| template_name | screenshot_before | screenshot_after |
|---|---|---|
| gsmarena_config_template | YES (index 0) | YES (index 1) |
| motorola_config_template | YES (index 0) | YES (index 1) |
| nothing_config_template | NO | YES (index 0) |
| pixel_newer_config_template | YES (index 0) | YES (index 1) |
| pixel_older_config_template | YES (index 0) | YES (index 1) |
| samsung_midrange_and_budget_config_template | YES (index 0) | YES (index 1) |
| samsung_s_plus_config_template | YES (index 0) | NO |
| smartprix_config_template | YES (index 0) | YES (index 1) |
| apple_config_template | NO | YES (index 0) |
| poco_config_template | YES (index 0) | YES (index 1) |
| simple_config_template | YES (from `data.screenshot`) | NO |

---

### Task 8.3 — Scrape Orchestrator

File: `app/services/scrape_orchestrator.py`

```python
async def run_scrape(brand: str, model_name: str, site_name: str) -> dict:
    """
    Full scrape flow. Returns dict with success, execution_id, message.
    """
```

Implement with this exact structure, including the initialization guards:

```python
async def run_scrape(brand: str, model_name: str, site_name: str) -> dict:
    # Initialize to None — failure path must never assume these were set
    execution_id = None
    url_id = None
    claimed = False

    try:
        # 1. Fetch registry row
        row = await get_url_registry_row(brand, model_name, site_name)
        url_id = row["url_id"]

        # 2. Atomically claim the row
        claimed = await claim_for_scraping(url_id)
        if not claimed:
            raise HTTPException(status_code=409, detail="Scrape already in progress for this source.")

        # 3. Capture started_at on the orchestrator clock
        started_at = datetime.utcnow()

        # 4. Fetch template
        source = await get_lookup_source(site_name)           # → template_id
        template = await get_config_template(source["template_id"])  # → config_template, template_name

        # 5. Insert execution row with explicit started_at
        execution_id = await create_execution(url_id, source["template_id"], started_at)

        # 6. Resolve config
        resolved = resolve_config(
            template["config_template"],
            site_name,
            row["url"],
            row.get("scrape_identifier")
        )

        # 7. Call Firecrawl
        response = await scrape_with_firecrawl(resolved)

        # 8. Validate response structure before touching any data
        validate_firecrawl_response(response, template["template_name"])

        # 9. Success block — track uploads for cleanup on partial failure
        uploaded_paths = []
        try:
            markdown_content = response["data"]["markdown"]
            markdown_bytes = markdown_content.encode("utf-8")
            screenshots = extract_screenshots(response, template["template_name"])
            paths = build_storage_paths(brand, model_name, site_name)

            await upload_file(paths["markdown_path"], markdown_bytes, "text/markdown")
            uploaded_paths.append(paths["markdown_path"])

            if screenshots["before"]:
                await upload_file(paths["screenshot_before_path"], screenshots["before"], "image/webp")
                uploaded_paths.append(paths["screenshot_before_path"])

            if screenshots["after"]:
                await upload_file(paths["screenshot_after_path"], screenshots["after"], "image/webp")
                uploaded_paths.append(paths["screenshot_after_path"])

            # Insert raw_scraped_data BEFORE updating url_registry status
            finished_at = datetime.utcnow()
            await insert_raw_scraped_data(
                url_registry_id=url_id,
                execution_id=execution_id,
                template_id=source["template_id"],
                phone_brand=brand,
                phone_model=model_name,
                markdown_url=paths["markdown_path"],
                screenshot_before_url=paths["screenshot_before_path"] if screenshots["before"] else None,
                screenshot_after_url=paths["screenshot_after_path"] if screenshots["after"] else None,
                file_size_bytes=len(markdown_bytes)
            )

            await finish_execution(execution_id, True, started_at, finished_at)
            await set_status_scraped_raw(url_id)

            return {"success": True, "execution_id": execution_id, "message": "Scrape completed successfully"}

        except Exception as upload_or_db_error:
            # Clean up any files already uploaded to avoid orphans in Storage
            for path in uploaded_paths:
                await delete_file(path)
            raise  # re-raise so outer except handles logging

    except HTTPException:
        raise  # 409 passes through unchanged — do not reset status for this case

    except Exception as e:
        finished_at = datetime.utcnow()

        # Log the execution if it was created
        if execution_id is not None:
            await finish_execution(execution_id, False, started_at, finished_at, error_message=str(e))

        # Always reset status if the row was claimed — prevents permanent stuck state.
        # This runs even if execution row creation failed, template fetch failed,
        # config resolution failed, or any upload/DB step failed.
        if claimed and url_id is not None:
            await set_status_not_scraped(url_id)

        return {"success": False, "execution_id": execution_id, "message": str(e)}
```

**Key invariants enforced by this structure:**

1. `execution_id = None` init means the failure path never crashes calling `finish_execution` on a non-existent row.
2. `claimed` flag means `set_status_not_scraped` is only called if `claim_for_scraping` actually succeeded — never called on a row we don't own.
3. `url_id = None` init means status reset is skipped entirely if we failed before even fetching the row.
4. The inner `try/except` on the success block triggers file cleanup before the outer `except` handles execution logging and status reset.
5. `HTTPException` (409) is re-raised directly — it must not reset status because `claim_for_scraping` returned `False`, meaning we never owned the row.

---

## PHASE 9 — Scrape API Endpoint

### Task 9.1 — POST /admin/scrape

File: `app/api/admin.py`

```
POST /admin/scrape
Body: { "brand": str, "model_name": str, "site_name": str }
```

- Call `run_scrape(brand, model_name, site_name)`
- On success return HTTP 200:
```json
{ "success": true, "execution_id": 42, "message": "Scrape completed successfully" }
```
- On 409 (already scraping) return HTTP 409 with message
- On any other failure return HTTP 500 with the error message
- No UI logic inside the backend

---

## PHASE 10 — Edge Cases & Safety

### Task 10.1 — Status Guard Behaviour Reference

| Current status | Backend behaviour |
|---|---|
| `not_scraped` | `claim_for_scraping` returns True — proceed normally |
| `currently_scraping` | `claim_for_scraping` returns False — return HTTP 409, do not proceed |
| `scraped_raw` | `claim_for_scraping` returns True — re-scraping is allowed, proceed normally |
| `stored_mainDB` | `claim_for_scraping` returns True — re-scraping is allowed, proceed normally |

Re-scraping `scraped_raw` and `stored_mainDB` is intentional — the Admin UI shows a warning popup before sending the request, but the backend does not block it. Corrupted or incorrect data must be re-scrapeable.

### Task 10.2 — Duration and Encoding Reference

Duration calculation (inside `finish_execution`):
```python
duration_ms = int((finished_at - started_at).total_seconds() * 1000)
```

Markdown encoding (inside orchestrator success block):
```python
markdown_bytes = markdown_content.encode("utf-8")
```

Always explicit UTF-8. Phone spec pages may contain unicode characters (trademark symbols, non-Latin characters in model names, etc.).

---

## PHASE 11 — Manual Test Checklist

Run these in order after all phases are complete:

1. `GET /health/db` — confirm DB connectivity
2. `GET /admin/brands` — confirm all brands returned alphabetically
3. `GET /admin/models?brand=Samsung` — confirm all four color states work correctly (red, orange, yellow, green)
4. `GET /admin/sites?brand=Samsung&model=Galaxy S25` — confirm badge colors match status values
5. Scrape a simple official brand (e.g. `oneplus_official`) — verify end-to-end: DB rows inserted, Storage files present, execution log correct
6. Scrape a Pixel newer model — verify `{{PHONE_ID}}` injection and correct Storage path
7. Scrape a template with 2 screenshots (e.g. `gsmarena`) — verify both before and after WebP files uploaded, both URLs in DB
8. Scrape a template with only after screenshot (e.g. `apple_official`) — verify only after uploaded, `screenshot_before_url` is NULL in DB
9. Scrape `simple_config_template` — verify screenshot comes from `data.screenshot` not `data.actions.screenshots`
10. Force a Firecrawl failure (bad URL) — confirm `scrape_executions` logs failure with `success=False`, `url_registry` resets to `not_scraped`, no orphan files in Storage
11. Trigger two simultaneous scrape requests for the same phone/source — confirm only one gets claimed, the other returns 409
12. Scrape an already `scraped_raw` record — confirm it proceeds without 409 (re-scrape allowed)
13. Scrape a model with special characters in name (e.g. `iPhone 16 Pro+`) — confirm Storage path is clean with no `+` or special chars
14. Force failure after file upload but before DB insert — confirm uploaded files are deleted from Storage (no orphans)
15. Force failure before `create_execution` runs (e.g. bad template_id) — confirm no crash in failure path, status resets to `not_scraped`

---

## Dependencies (requirements.txt)

```
fastapi
uvicorn
supabase
python-dotenv
httpx
Pillow
```
