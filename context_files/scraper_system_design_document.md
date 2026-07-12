# Phone Specs Raw Data Pipeline — Backend Handoff Summary

## What Has Already Been Built

The database schema and all seed data are **fully deployed** in Supabase (Postgres).
The import script has been run. All phone URLs are in the database.
The next task is building the **FastAPI backend** for the raw data pipeline.

---

## Architecture Overview

**Goal:** Admin selects a phone and source from the Admin UI → backend calls Firecrawl → converts and stores raw markdown + WebP screenshots in Supabase Storage → logs every attempt for auditability.

**Scraping tool:** Firecrawl API exclusively.
**Fallback:** Playwright — exists as an ad-hoc option in the Admin UI (admin writes a prompt on the spot using BrowserUse). **Do not build Playwright into the backend. Mention it in the UI as a fallback tab only.**
**Database:** Supabase Postgres (`pipeline` schema).
**File storage:** Supabase Storage (private bucket: `raw_files`).

---

## Database Schema — `pipeline` Schema (5 tables)

### Table 1: `pipeline.scraper_config_templates`

Stores 11 reusable Firecrawl JSON configs. Each config is a JSONB template with placeholders.

```sql
template_id     SERIAL PK
template_name   TEXT
version         INTEGER  -- UNIQUE(template_name, version)
config_template JSONB
created_at, updated_at TIMESTAMPTZ
```

**Placeholders in templates:**

- `{{URL}}` — used by all standard brands
- `{{PHONE_ID}}` — Pixel newer only (spaces stripped from model name, e.g. `Pixel9proXL`)
- `{{PHONE_NAME}}` — Pixel older only (exact model name, e.g. `Pixel 5a`)

**The 11 templates:**
| template_name | Placeholder |
|---|---|
| apple_config_template | {{URL}} |
| gsmarena_config_template | {{URL}} |
| motorola_config_template | {{URL}} |
| nothing_config_template | {{URL}} |
| pixel_newer_config_template | {{PHONE_ID}} |
| pixel_older_config_template | {{PHONE_NAME}} |
| poco_config_template | {{URL}} |
| samsung_midrange_and_budget_config_template | {{URL}} |
| samsung_s_plus_config_template | {{URL}} |
| simple_config_template | {{URL}} |
| smartprix_config_template | {{URL}} |

---

### Table 2: `pipeline.lookup_source_registry`

Maps each source site to its template.

```sql
site_name    TEXT PK   -- stable slug, used as FK everywhere
display_name TEXT
is_active    BOOLEAN
template_id  INTEGER FK → scraper_config_templates
created_at   TIMESTAMPTZ
```

**All 18 site_name values (seeded):**

```
apple_official, gsmarena, motorola_official, nothing_official,
google_pixel_newer, google_pixel_older, poco_official,
samsung_midrange, samsung_s_plus, smartprix,
samsung_flagship, iqoo_official, oneplus_official, oppo_official,
realme_official, redmi_official, vivo_official, xiaomi_official
```

Note: `nothing_official` is used for **both** Nothing phones and CMF phones (same website, same template). The `brand` column (`"Nothing"` vs `"CMF"`) is what distinguishes them.

---

### Table 3: `pipeline.url_registry`

One row per (brand, model, source site). All URLs are populated.

```sql
url_id            SERIAL PK
brand             TEXT NOT NULL
model_name        TEXT NOT NULL
url               TEXT NOT NULL           -- always present, even for Pixel phones
site_name         TEXT FK → lookup_source_registry
scrape_identifier TEXT                    -- Pixel phones only, NULL for everyone else
status            TEXT DEFAULT 'not_scraped'
                  CHECK IN ('not_scraped','currently_scraping','scraped_raw','stored_mainDB')
created_at, updated_at TIMESTAMPTZ
```

**Unique index:** `(brand, model_name, site_name)`

**scrape_identifier logic (Pixel only):**

- `google_pixel_newer` → `model_name.replace(' ', '')` e.g. `Pixel9proXL` → injected as `{{PHONE_ID}}`
- `google_pixel_older` → `model_name` as-is e.g. `Pixel 5a` → injected as `{{PHONE_NAME}}`
- All other brands → `NULL`

**Status flow:** `not_scraped → currently_scraping → scraped_raw → stored_mainDB`

---

### Table 4: `pipeline.scrape_executions`

**Append-only** event log. Every Firecrawl call gets a row — success or failure. Never updated after `finished_at` is set.

```sql
execution_id    SERIAL PK
url_registry_id INTEGER FK → url_registry (ON DELETE CASCADE)
template_id     INTEGER FK → scraper_config_templates
success         BOOLEAN NOT NULL
duration_ms     INTEGER       -- backend computes: (finished_at - started_at) in ms
error_message   TEXT          -- NULL on success, Firecrawl/backend error on failure
started_at      TIMESTAMPTZ DEFAULT NOW()
finished_at     TIMESTAMPTZ   -- NULL if crashed mid-flight
```

**Purpose:** When a template breaks after a site redesign, this table tells you exactly when failures started and which template version was active.

---

### Table 5: `pipeline.raw_scraped_data`

One row per **successful** scrape. Stores Supabase Storage URLs — no inline content.

```sql
raw_id                SERIAL PK
url_registry_id       INTEGER FK → url_registry (ON DELETE CASCADE)
execution_id          INTEGER FK UNIQUE → scrape_executions (ON DELETE RESTRICT)
template_id           INTEGER FK → scraper_config_templates
phone_brand           TEXT NOT NULL   -- denormalized for fast filtering
phone_model           TEXT NOT NULL   -- denormalized for fast filtering
markdown_path         TEXT NOT NULL   -- Supabase Storage path for .md file
screenshot_before_path TEXT            -- NULL if site has no before screenshot
screenshot_after_path TEXT            -- NULL for simple_config (no DOM manipulation)
file_size_bytes       INTEGER
status                TEXT DEFAULT 'review_pending'
                      CHECK IN ('review_pending','reviewed','forwarded_for_extraction')
scraped_at            TIMESTAMPTZ DEFAULT NOW()
```

**Status flow:** `review_pending → reviewed → forwarded_for_extraction`

Note on the two pipelines:

- `scraped_raw` in `url_registry` = raw file exists in Supabase Storage. Raw data pipeline job done.
- `stored_mainDB` = structured data has been extracted from the markdown and written to the main end-user database. This belongs to the **extraction pipeline, built later**.

---

## Supabase Storage Structure

**Bucket:** `raw_files` (private, service role only)

**File format: WebP for all screenshots** (not PNG). WebP gives ~25-35% smaller file size than PNG for screenshots with no visible quality loss.

```
raw_files/
  {brand}/
    {model}/
      official/
        {brand}-{model}-official-{DD-MM-YY-HH-MM-SS}.md
        screenshot_before-{brand}-{model}-official-{DD-MM-YY-HH-MM-SS}.webp
        screenshot_after-{brand}-{model}-official-{DD-MM-YY-HH-MM-SS}.webp
      GSMarena/
        {brand}-{model}-gsm-{DD-MM-YY-HH-MM-SS}.md
        screenshot_before-{brand}-{model}-gsm-{DD-MM-YY-HH-MM-SS}.webp
        screenshot_after-{brand}-{model}-gsm-{DD-MM-YY-HH-MM-SS}.webp
      Smartprix/
        {brand}-{model}-smartprix-{DD-MM-YY-HH-MM-SS}.md
        screenshot_before-{brand}-{model}-smartprix-{DD-MM-YY-HH-MM-SS}.webp
        screenshot_after-{brand}-{model}-smartprix-{DD-MM-YY-HH-MM-SS}.webp
```

**Storage folder labels:**

- All brand official sites → `official/`
- GSMArena → `GSMarena/`
- Smartprix → `Smartprix/`

**Source short codes in filenames:**

- Official sites → `official`
- GSMArena → `gsm`
- Smartprix → `smartprix`

---

## Image Assembler (base64 → WebP)

Firecrawl returns screenshots as **base64-encoded strings**. The backend must decode and convert them to WebP before uploading to Supabase Storage. Use **Pillow** for this.

```python
import base64
import io
from PIL import Image

def assemble_screenshot(base64_string: str) -> bytes:
    """
    Converts a Firecrawl base64 screenshot string into WebP bytes
    ready for upload to Supabase Storage.
    """
    # Strip data URI prefix if present (e.g. "data:image/png;base64,...")
    if ',' in base64_string:
        base64_string = base64_string.split(',', 1)[1]

    image_bytes = base64.b64decode(base64_string)
    image = Image.open(io.BytesIO(image_bytes))

    webp_buffer = io.BytesIO()
    image.save(webp_buffer, format='WEBP', quality=85)
    webp_buffer.seek(0)

    return webp_buffer.read()
```

Call `assemble_screenshot()` for each base64 screenshot string returned by Firecrawl, then upload the resulting bytes to Supabase Storage with `content_type='image/webp'`.

**Dependency to add:** `Pillow`

---

## Screenshot Rules Per Template

| Template                                    | screenshot_before | screenshot_after |
| ------------------------------------------- | ----------------- | ---------------- |
| gsmarena_config_template                    | YES               | YES              |
| motorola_config_template                    | YES               | YES              |
| nothing_config_template                     | NO                | YES              |
| pixel_newer_config_template                 | YES               | YES              |
| pixel_older_config_template                 | YES               | YES              |
| samsung_midrange_and_budget_config_template | YES               | YES              |
| samsung_s_plus_config_template              | YES               | NO               |
| smartprix_config_template                   | YES               | YES              |
| apple_config_template                       | NO                | YES              |
| poco_config_template                        | YES               | YES              |
| simple_config_template                      | YES               | NO               |

---

## Backend Injection Logic

```python
def resolve_config(template_jsonb: dict, site_name: str, url: str, scrape_identifier: str | None) -> dict:
    import json
    config_str = json.dumps(template_jsonb)

    if site_name == 'google_pixel_newer':
        config_str = config_str.replace('{{PHONE_ID}}', scrape_identifier)
    elif site_name == 'google_pixel_older':
        config_str = config_str.replace('{{PHONE_NAME}}', scrape_identifier)
    else:
        config_str = config_str.replace('{{URL}}', url)

    return json.loads(config_str)
```

---

## End-to-End Scrape Flow (what the backend must implement)

The scrape is **always triggered by the admin** from the Admin UI. The backend never auto-picks from `url_registry`. The admin selects brand → model → source site and clicks Scrape.

1. Admin selects brand, model, and source site from the Admin UI dropdowns
2. Admin clicks Scrape — if the source is already green, the UI shows a warning popup first (see Admin UI section)
3. Backend receives `(brand, model_name, site_name)` via API request
4. Backend fetches the matching `url_registry` row
5. Set `url_registry.status = 'currently_scraping'`
6. Fetch `site_name` → `lookup_source_registry` → `template_id` → `scraper_config_templates`
7. Insert a `scrape_executions` row with `started_at` and `template_id`
8. Resolve the config: inject placeholders into the template JSONB
9. Call Firecrawl `/scrape` API with the resolved config
10. **On success:**
    - For each base64 screenshot string: call `assemble_screenshot()` → WebP bytes
    - Upload `.md` file and `.webp` screenshots to Supabase Storage under the correct folder path
    - Update `scrape_executions`: `success=True`, `finished_at=NOW()`, `duration_ms`
    - Insert `raw_scraped_data` row with the Storage URLs
    - Set `url_registry.status = 'scraped_raw'`
11. **On failure:**
    - Update `scrape_executions`: `success=False`, `error_message`, `finished_at=NOW()`, `duration_ms`
    - Reset `url_registry.status = 'not_scraped'` (eligible for retry)

---

## Firecrawl API Response Structure

Firecrawl `/scrape` returns:

```json
{
  "success": true,
  "data": {
    "markdown": "...",
    "screenshot": "data:image/png;base64,...",
    "actions": {
      "screenshots": ["data:image/png;base64,...", "data:image/png;base64,..."]
    }
  }
}
```

- `data.markdown` — the scraped markdown content
- `data.actions.screenshots` — ordered list of base64 strings from explicit `screenshot` actions in the template
  - Templates with 2 screenshots: index `0` = before, index `1` = after
  - Templates with 1 screenshot: index `0` = the only screenshot
- `data.screenshot` — used **only** by `simple_config_template` (screenshot requested via `formats: ["screenshot"]`, not via actions)

All screenshots arrive as base64 strings regardless of source. Pass all of them through `assemble_screenshot()` before uploading.

---

## Admin UI — Scrape Trigger with Color-Coded Status

The Admin UI drives all scraping. The backend exposes API endpoints; the UI calls them. Build the UI as a three-level cascading dropdown: Brand → Model → Source Site.

### Step 1 — Brand Dropdown

- Lists all distinct brands from `url_registry`
- Brand labels are always **white** — brand is a grouping label only, carries no status meaning

### Step 2 — Model Dropdown (dynamic, filters by selected brand)

Model names are color-coded based on the **aggregate status** of all their source sites:

| Color     | Condition                                                                      |
| --------- | ------------------------------------------------------------------------------ |
| 🔴 Red    | All source sites are `not_scraped`                                             |
| 🟠 Orange | Mixed — at least one site `not_scraped`, at least one done                     |
| 🟡 Yellow | All source sites are `scraped_raw` (files in Storage, extraction not done yet) |
| 🟢 Green  | All source sites are `stored_mainDB` (structured data in main DB)              |

### Step 3 — Source Site Dropdown (dynamic, filters by selected brand + model)

Shows the source sites for that model (Official, GSMArena, Smartprix). Each site has its own badge:

| Color / Indicator | Status                                                         |
| ----------------- | -------------------------------------------------------------- |
| 🔴 Red            | `not_scraped`                                                  |
| 🔵 Blue spinner   | `currently_scraping` — scrape is running, do not trigger again |
| 🟢 Green          | `scraped_raw` or `stored_mainDB` — raw file exists in Storage  |

At the site level, both `scraped_raw` and `stored_mainDB` show green. Once the raw file is in Storage, that source's scraping job is complete regardless of whether extraction has happened yet.

### Re-scrape Warning Popup

If the admin selects a source site that is already 🟢 green and clicks Scrape, the UI must show a blocking warning popup **before** sending the request to the backend:

> **"This source has already been scraped. Re-scraping will overwrite the existing raw file. Only do this if the previous scrape was corrupted or incorrect. Continue?"**

Two buttons: **Cancel** and **Re-scrape anyway**.

The backend does **not** block re-scraping — the popup is the only gate. If the admin confirms, the request proceeds through the normal flow.

### Currently Scraping State

When `status = 'currently_scraping'`, the site badge shows a **blue circular loading indicator (spinner)**. This communicates that a scrape is actively running and prevents the admin from accidentally triggering a duplicate on the same source.

---

## Tech Stack for Backend

- **Framework:** FastAPI (Python)
- **Database client:** `supabase-py` with service role key
- **HTTP client:** `httpx` (for Firecrawl API calls)
- **Image processing:** `Pillow` (base64 → WebP conversion)
- **Environment:** `.env` with `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FIRECRAWL_API_KEY`
- **Schema:** All DB operations use `.schema('pipeline')` prefix

---

## What Is NOT in the Backend (Current Phase)

- **No Playwright code** — Playwright fallback is ad-hoc only. In the Admin UI, mention it as a separate fallback tab where the admin can write a BrowserUse prompt on the spot. Do not build this now.
- **No auto-queue or auto-pick** — scrapes are always admin-triggered, never automatic
- **No LLM calls** — structured data extraction is a separate later pipeline
- **No inline markdown storage** — markdown files go to Supabase Storage only, URL stored in DB
- **No scraper generation** — templates are pre-built and stored in `scraper_config_templates`
