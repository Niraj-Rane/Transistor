# TechAdvisor — User Backend System Design Document

**Version:** 2.0 (Refined)
**Status:** Pre-Development (Design Complete, Implementation-Ready)
**Scope:** User-facing FastAPI backend + DB schema changes + Embedding system + Price intelligence
**Audience:** Backend engineers, AI coding assistants continuing this project
**Depends on:** `admin_backend_architectural_report.md` (Phase L7 Final)
**Last updated:** April 2026

---

## Table of Contents

1. [Foundation: Admin Backend Summary](#1-foundation-admin-backend-summary)
2. [User Backend Overview](#2-user-backend-overview)
3. [Modular Architecture](#3-modular-architecture)
4. [SEO Strategy](#4-seo-strategy)
5. [Data Modeling Decisions](#5-data-modeling-decisions)
6. [Database Schema Changes](#6-database-schema-changes)
7. [Search System Design](#7-search-system-design)
8. [Core Endpoints](#8-core-endpoints)
9. [Recommendation System](#9-recommendation-system)
10. [Embedding Generation System](#10-embedding-generation-system)
11. [Embedding Development Roadmap](#11-embedding-development-roadmap)
12. [Price Intelligence System](#12-price-intelligence-system)
13. [Security, Performance & Scalability](#13-security-performance--scalability)
14. [Build Order](#14-build-order)
15. [Key Decisions Log](#15-key-decisions-log)

---

## 1. Foundation: Admin Backend Summary

The admin backend (`admin_backend/`) is a FastAPI application that serves as the sole data ingestion and curation engine for the platform. It is operated exclusively by a human admin through the "Jarvis" admin UI. It has no public-facing surface. Everything it produces eventually lands in the `mobile_specs` PostgreSQL schema, which is the data source for the user backend.

### 1.1 What It Does

**Scraper Pipeline** — Triggers Firecrawl to scrape manufacturer pages, GSMArena, and Smartprix. Stores raw markdown and screenshots in Supabase Storage. Records URLs in `pipeline.url_registry`.

**YouTube Transcript Pipeline** — Searches 15 curated Indian YouTube channels per phone, fetches transcripts via residential proxy (Decodo/Smartproxy), translates Hindi transcripts to English via Gemini, stores processed `.txt` files in Supabase Storage.

**Extraction + Normalisation + Commit Pipeline** — Runs LangExtract (`lx.extract()`) in two modes:
- **Run A**: Extracts structured specs from scraped markdown + one best transcript → `partial_json` with character-level evidence grounding
- **Run B**: Extracts subjective reviewer experiences from all transcripts → `phone_experiences` rows with sentiment, confidence, and evidence quotes

After extraction: normalisation (FK resolution, unit stripping), gap analysis, Gemini enrichment, conflict resolution. Human admin reviews in Jarvis UI before three-layer validation gate. Commit writes to 19 `mobile_specs` tables in dependency order.

**Run C (Post-Commit Inference)** — Zero-LLM deterministic Python rule engine. Derives India-specific inferences: Jio/Airtel 5G band compatibility, charger-in-box value, battery tier, software update policy, camera-centric designation. Writes to `pipeline.phone_spec_inferences`.

### 1.2 Architecture Invariants Relevant to User Backend

- **Write-only to `mobile_specs`**: Admin backend only writes. User backend only reads.
- **`pipeline` schema is private**: User backend must never read from `pipeline` schema directly. The exception is the embedding pipeline, which reads `pipeline.phone_experiences` and `pipeline.phone_spec_inferences` to build embedding documents — but this read happens in the admin backend's embedding service, not in the user backend.
- **`mobile_specs.phones`** = one row per model. **`mobile_specs.variant`** = one or more rows per model (RAM/storage SKUs).
- **`is_base_variant`** flag: enforced unique per model via partial unique index. Used as default variant selection.

### 1.3 Embedding Source Data

Three data types exist, each with a distinct role:

| Run | Where Stored | Nature | User-Facing? | Embedding Role |
|-----|-------------|--------|--------------|----------------|
| Run A | `mobile_specs.*` (committed specs) | Structured, measurable | Yes — displayed on pages | Selective summary only |
| Run B | `pipeline.phone_experiences` | Subjective reviewer observations | No | Primary embedding source |
| Run C | `pipeline.phone_spec_inferences` | Derived India-specific inferences | No | Secondary embedding source |

---

## 2. User Backend Overview

### 2.1 What It Is

The user backend is a separate FastAPI application (`user_backend/`) deployed independently from the admin backend. It exposes a public-facing read-only API consumed by the Next.js frontend. It has no write access to any schema.

### 2.2 How It Differs from the Admin Backend

| Dimension | Admin Backend | User Backend |
|-----------|--------------|--------------|
| Trigger model | Pipeline-triggered, admin-initiated | Request-driven, user-initiated |
| Data flow | Write-heavy (commit to DB) | Read-only |
| Boundaries | Clear pipeline stages | Data domain boundaries |
| Latency profile | Tolerates 30–300s operations | Must respond in < 500ms for most endpoints |
| Auth model | `X-API-Key` header, single admin | JWT, tiered public users |
| Deployment | Local or private server | Public-facing, horizontally scalable |
| Schema access | `pipeline.*` + `mobile_specs.*` | `mobile_specs.*` only |

### 2.3 Technology Choice

**FastAPI (Python).** Not Next.js API routes.

- All AI/ML operations (KNN, embeddings, Gemini SDK) are Python-native. Replicating these in TypeScript/Node requires an additional Python service anyway, adding a network hop.
- The existing `supabase-py` + `asyncio.to_thread()` DB access pattern is proven in the admin backend. The user backend reuses it exactly.
- `StreamingResponse` with async generators handles the SSE streaming chat endpoint cleanly.
- `slowapi` rate limiting, Pydantic validation, and FastAPI dependency injection are established patterns in the codebase.

### 2.4 Deployment Separation

```
admin_backend/   → local or private VPS (admin-only, never public)
user_backend/    → Railway / Fly.io / Cloud Run (public, autoscalable)
```

They share the same Supabase project but run as completely separate processes with separate env configs and separate DB credentials (service role for admin, read-only role for user).

---

## 3. Modular Architecture

The admin backend's modules are defined by **pipeline stages**. The user backend's modules are defined by **data domains**. The separation is less visually obvious but equally real.

### 3.1 Module Definitions

```
user_backend/
└── app/
    ├── main.py                         # FastAPI entry, lifespan, startup
    ├── api/                            # HTTP layer — thin, no business logic
    │   ├── products.py                 # /products/*
    │   ├── search.py                   # /search
    │   ├── compare.py                  # /products/compare
    │   ├── chat.py                     # /chat/*
    │   └── auth.py                     # /auth/*
    ├── services/                       # Business logic
    │   ├── product_service.py          # Single phone data assembly
    │   ├── search_service.py           # Query → results pipeline
    │   ├── compare_service.py          # Multi-phone diff assembly
    │   ├── recommendation_service.py   # Intent → context → KNN → scoring → LLM
    │   ├── embedding_service.py        # Query embedding + pgvector KNN
    │   └── auth_service.py             # JWT, OTP, tier resolution
    ├── repositories/                   # DB access — synchronous, wrapped in asyncio.to_thread
    │   ├── product_repository.py       # Reads from mobile_specs.*
    │   ├── search_repository.py        # Full-text + filter queries
    │   ├── price_repository.py         # pipeline.price_snapshots reads (via cross-schema read)
    │   └── auth_repository.py          # User/session DB ops
    ├── core/
    │   ├── config.py                   # .env loader
    │   ├── supabase_client.py          # Lazy singleton (same pattern as admin)
    │   ├── constants.py                # Tier definitions, sale windows, score weights
    │   └── dependencies.py            # FastAPI Depends: auth gate, tier gate
    └── utils/
        ├── slugify.py                  # Identical logic to admin's path_builder.slugify()
        ├── diff.py                     # Diff computation for comparison endpoint
        └── scoring.py                  # Recency + support scoring functions
```

### 3.2 Module Responsibilities

**`products` module** — Owns the canonical response shape for a single phone. All other modules call `product_service.get_phone_by_slug()` or `product_service.get_phone_by_variant_slug()` to enrich their results. This is the only module that directly queries the `mobile_specs` spec tables.

**`search` module** — Owns the query → matched model IDs flow. Applies filters, collapses variants to model-level results. Calls product service for enrichment.

**`compare` module** — Accepts N variant slugs. Calls product service as a batch, adds diff layer on top. The only module that handles same-model variant pairs as a special display case.

**`chat` module** — Owns the streaming recommendation endpoint. Runs the full pipeline: collect user intent → gather context → embed → pre-filter → KNN → rank → LLM synthesis → stream.

**`auth` module** — Owns JWT issuance, OTP flow, and tier resolution. Every other module depends on auth for gating but auth depends on nothing else.

### 3.3 Module Interaction Pattern

```
Request
  ↓
api/ layer (HTTP parsing, Pydantic validation)
  ↓
services/ layer
  │
  ├── auth service ←──────────── all modules check tier gate here
  │
  ├── product_service ←────────── search, compare, chat all call this
  │       ↓
  │   product_repository ←────── only module that reads mobile_specs spec tables directly
  │
  ├── search_service
  │       ↓
  │   search_repository → SQL filter query → product_service enrichment
  │
  ├── compare_service
  │       ↓
  │   product_service (batch) + diff.py
  │
  └── recommendation_service
          ↓
      context collection (multi-turn conversation)
          ↓
      embedding_service → pgvector KNN
          ↓
      product_service (candidate enrichment)
          ↓
      scoring.py (recency + support + price-fit)
          ↓
      Gemini API (LLM synthesis, streaming)
```

**Key invariant**: Only `product_service` and its repository query `mobile_specs` spec tables directly. All other services build lists of identifiers, then call product service for full payloads. Schema changes propagate through exactly one place.

---

## 4. SEO Strategy

This section defines how the platform achieves full Google indexing of spec data while maintaining the user-facing spec gate (free users see 6 of 47 specs).

### 4.1 The Core Tension

The business requires: guests see limited specs (drives sign-ups). SEO requires: Google indexes full specs (drives organic traffic). These are not in conflict — they require a specific implementation.

**The wrong approach**: Put full specs in the HTML DOM and blur/hide them with CSS. Google indexes the full HTML. Users can remove the blur in DevTools. Spec gate is bypassed.

**The correct approach**: Full specs in `<script type="application/ld+json">` (JSON-LD), never in the visible DOM for guests. Partial specs in the visible HTML. Full specs fetched client-side via authenticated API call after login.

### 4.2 Build-Time Data Fetch Requirement

**Critical**: The Next.js SSG build must fetch FULL specs — not partial specs — to construct the JSON-LD block. This requires a service-level token that bypasses the user-facing auth gate.

```typescript
// app/(seo)/product/[slug]/page.tsx

export async function generateStaticParams() {
  // Calls GET /products/slugs — no auth required
  const res = await fetch(`${INTERNAL_API_URL}/products/slugs`)
  const { slugs } = await res.json()
  return slugs.map((slug: string) => ({ slug }))
}

export const revalidate = 86400 // ISR: revalidate every 24 hours

export default async function ProductPage({ params }) {
  // Service-level token — bypasses spec gate entirely
  // This token is NEVER exposed to the browser (server component only)
  const res = await fetch(`${INTERNAL_API_URL}/products/${params.slug}`, {
    headers: { 'Authorization': `Bearer ${process.env.SERVICE_TOKEN}` }
  })
  const product = await res.json()
  // product.specs.full is populated here at build time
  // It goes into JSON-LD only — never rendered in the visible DOM
}
```

**`SERVICE_TOKEN`**: A long-lived JWT with a special `tier: "service"` claim. This claim causes the user backend to return full specs unconditionally. It is set as a Next.js server-side environment variable (not `NEXT_PUBLIC_`) so it is never exposed to the browser. The user backend validates it on `GET /products/{slug}`.

**Why ISR of 86400s (24 hours)**: Spec data for a committed phone changes rarely (only when the admin runs a re-commit). 24-hour revalidation is acceptable. Price data changes more frequently — but `price_current` is returned in the API response and fetched client-side on page load, so it reflects the latest value independently of the SSG cache.

### 4.3 Correct JSON-LD Structure

Every SSG-rendered product page must include this structured data for Google:

```typescript
// Constructed in the Next.js server component from product.specs.full
// Never visible to users — only in the <script> tag
const jsonLd = {
  "@context": "https://schema.org",
  "@type": "Product",
  "name": product.model_name,
  "brand": { "@type": "Brand", "name": product.brand },
  "description": `${product.model_name} specifications, price, and reviews.`,
  "image": product.image_url,
  "offers": {
    "@type": "AggregateOffer",
    "lowPrice": product.variants[0].price_current.toString(),
    "highPrice": product.variants[product.variants.length - 1].price_current.toString(),
    "priceCurrency": "INR",
    "offerCount": product.variants.length.toString()
  },
  "additionalProperty": [
    // Full spec list — ALL 47 fields from specs.full
    { "@type": "PropertyValue", "name": "Processor", "value": product.specs.full.chipset_name },
    { "@type": "PropertyValue", "name": "Display", "value": `${product.specs.full.display_size_inches}" ${product.specs.full.panel_type}` },
    { "@type": "PropertyValue", "name": "Battery", "value": `${product.specs.full.battery_capacity_mah}mAh` },
    { "@type": "PropertyValue", "name": "Main Camera", "value": `${product.specs.full.main_camera_mp}MP` },
    { "@type": "PropertyValue", "name": "RAM", "value": `${product.variants[0].ram_capacity}GB` },
    // ... all 47 fields
  ]
}
```

This JSON-LD is in the SSG HTML. Google reads it. Users never see it. The visible `<div>` DOM only contains essential specs (6 fields) for guests.

### 4.4 Minimum Visible Content Rules

Google penalises "thin content" pages — pages with little visible text. Every product page must have the following in the visible HTML regardless of auth state:

- Model name and brand (H1)
- Launch date
- Essential specs (6 fields: chipset, display, camera, battery, 5G, OS)
- Price (current lowest across variants)
- "Sign up to see full specs" CTA text (this itself is visible content)
- YouTube video section (channel names, video titles — not the transcripts)

This provides sufficient visible content to avoid thin content penalties even before a user authenticates.

### 4.5 URL Indexing Rules

| URL Pattern | Rendering | Indexed? | Notes |
|------------|-----------|----------|-------|
| `/product/{model-slug}` | SSG + ISR | ✅ Yes — primary product page | Full JSON-LD, essential visible specs |
| `/product/{model-slug}?variant=12gb-256gb` | CSR (hydration) | ⚠️ Optionally | Googlebot may follow, not primary target |
| `/compare/{slug-vs-slug}` | SSG | ✅ Yes — versus SEO pages | Top 500 pre-generated |
| `/compare?ids=...` | SSR | ❌ No — user tool | `noindex` tag required |
| `/search?q=...` | SSR | ❌ No | `noindex` tag required |
| `/phones/{brand}` | ISR (weekly) | ✅ Yes — brand pages | |
| `/phones/best-under-{price}` | ISR (weekly) | ✅ Yes — category pages | |

**Critical**: `/compare?ids=...` and `/search?q=...` pages must have `<meta name="robots" content="noindex">`. These are user tools, not SEO targets. Indexing them creates duplicate content and crawl budget waste.

### 4.6 Comparison SEO Pages (`/compare/{slug-vs-slug}`)

Pre-generated for the top 500 comparison pairs. These pages need:

- Canonical URL in `<link rel="canonical">` — prevents duplicate indexing if the same phones are in a different order in the `?ids=` URL
- Separate `generateStaticParams()` that reads a curated top-500 pairs list
- Full JSON-LD for both phones on the page
- An H1 of the form "Samsung Galaxy S25 Ultra vs iPhone 17 Pro Max — Full Comparison"

The backend provides the same `GET /products/compare` endpoint for both SSG versus pages and dynamic user comparisons — no separate endpoint needed.

---

## 5. Data Modeling Decisions

### 5.1 Model-Level Identity + Variant-Level Specificity

The schema already has the correct two-tier structure:

```
mobile_specs.phones   → one row per model (identity anchor)
mobile_specs.variant  → one or more rows per model (SKU-level specificity)
```

| Level | Owns |
|-------|------|
| Model | Identity, chipset, display, cameras, battery specs, software, body dimensions, connectivity |
| Variant | RAM capacity, storage capacity, `price_current`, `launch_price`, `price_atl`, color |

### 5.2 API Contract: Model vs Variant Rules

These rules govern every endpoint in the user backend. They are not guidelines — they are invariants.

| Situation | Rule |
|-----------|------|
| Search results | Always return model-level. `price_starts_at` shown as "from ₹X". |
| Product page URL | Always model slug: `/product/{model-slug}` |
| Variant selection on product page | Radio buttons. URL updates via `?variant={variant-slug}` param. No page reload. |
| Comparison URL | Always variant slugs: `/compare?ids={variant-slug},{variant-slug}` |
| Recommendation output | Returns model data + specific recommended variant |
| Default variant | `is_base_variant = TRUE`. Applied when no `?variant=` param present. |
| Model slug passed to compare endpoint | Resolves to base variant automatically |

### 5.3 Slug System

**Model slug** (`phones.slug`): Identifies the product page.
```
samsung-galaxy-s25-ultra
iphone-17-pro-max
oneplus-13
```

**Variant slug** (`variant.variant_slug`): Identifies a specific SKU.
```
samsung-galaxy-s25-ultra-12gb-256gb
iphone-17-pro-max-12gb-256gb
```

**Generation logic** in `commit_orchestrator.py`:
```python
phones_row["slug"] = slugify(f"{brand_name}-{model_name}")

variant_row["variant_slug"] = slugify(
    f"{phones_row['slug']}-{variant_row['ram_capacity']}gb-{variant_row['storage_capacity']}gb"
)
```

`slugify()` in user backend is identical to `path_builder.slugify()` in admin backend.

**Slug stability**: Slugs are stored at commit time. They never change unless a human admin manually runs an `UPDATE`. `generateStaticParams()` in Next.js depends on this stability — slug drift causes broken SSG pages.

**Slug conflict handling**: The `UNIQUE` constraint on `phones.slug` catches conflicts at the DB level. If a conflict occurs (two phones producing the same slug), `commit_orchestrator.py` must append a disambiguating suffix, e.g., `-2025`, before retrying.

### 5.4 Variant Selection: Radio Buttons + URL Params

Radio buttons are the correct UI for variant selection in the Indian market context. Reasoning: dropdowns hide all options behind an interaction. Radio buttons show all variant prices simultaneously, which is critical when the ₹5,000–₹15,000 price gap between storage tiers is itself a decision point.

**Shareable variant state**:
```
/product/samsung-galaxy-s25-ultra?variant=12gb-256gb
```

On page load: read `?variant=` param client-side, find matching variant in the already-loaded variants array, render its price and specs. No additional API call. The base page SSG loads instantly from CDN — variant selection is a pure client-side state operation.

**Comparison default variant logic**: When a user adds a model to the comparison cart (e.g., clicks "Add to Compare" on a search result card), the base variant (`is_base_variant = TRUE`) is used as the default. The comparison page shows an inline variant switcher so the user can change it. The comparison URL updates to reflect the chosen variant slug.

### 5.5 Same-Model Variant Comparison

The comparison endpoint handles this transparently. When two variant slugs from the same `model_id` are passed:

```
/products/compare?ids=iphone-17-256gb,iphone-17-512gb,samsung-s25-ultra-12gb-256gb
```

The backend identifies the same-model pair via `model_id` equality and returns:
```json
"same_model_pairs": [["iphone-17-256gb", "iphone-17-512gb"]]
```

The frontend uses this to render a grouping header: "Comparing iPhone 17 variants". The diff algorithm runs identically regardless — no special case needed in the diff logic.

---

## 6. Database Schema Changes

All changes are additive. No existing columns, constraints, or indexes are modified. Safe to apply on live DB.

### 6.1 `mobile_specs.phones` — New Columns

```sql
ALTER TABLE mobile_specs.phones
  ADD COLUMN slug                   TEXT UNIQUE,
  ADD COLUMN price_starts_at        DECIMAL(10,2),
  ADD COLUMN price_range_max        DECIMAL(10,2),
  ADD COLUMN software_support_years SMALLINT,
  ADD COLUMN security_support_years SMALLINT;

CREATE INDEX idx_phones_slug        ON mobile_specs.phones(slug);
CREATE INDEX idx_phones_price_start ON mobile_specs.phones(price_starts_at);
CREATE INDEX idx_phones_brand_price ON mobile_specs.phones(brand_id, price_starts_at);
```

| Column | Populated By | Used By |
|--------|-------------|---------|
| `slug` | `commit_orchestrator.py` at commit | All product endpoints, `generateStaticParams()` |
| `price_starts_at` | Commit + price cron | Search pre-filter, search result cards |
| `price_range_max` | Commit + price cron | Search pre-filter (exclude all-too-expensive models) |
| `software_support_years` | `inference_engine.py` Run C | Recency scoring modifier |
| `security_support_years` | `inference_engine.py` Run C | Recency scoring modifier |

**Stale denormalized price fields**: `price_starts_at` and `price_range_max` can become stale if a variant's `price_current` changes between cron runs. The acceptable staleness window is 24 hours (daily cron cadence). The post-filter in the recommendation pipeline (Step 4, Section 9.2) catches cases where a model passed pre-filter but no qualifying variant remains — this is the safety net for stale denorm data. For search results, a stale `price_starts_at` may occasionally show a model that just moved above the user's filter — acceptable at MVP, corrected by the next cron run.

### 6.2 `mobile_specs.variant` — New Columns

```sql
ALTER TABLE mobile_specs.variant
  ADD COLUMN variant_slug   TEXT UNIQUE,
  ADD COLUMN price_current  DECIMAL(10,2),
  ADD COLUMN price_atl      DECIMAL(10,2),
  ADD COLUMN price_atl_date DATE;

CREATE INDEX idx_variant_slug          ON mobile_specs.variant(variant_slug);
CREATE INDEX idx_variant_price_current ON mobile_specs.variant(price_current);
CREATE INDEX idx_variant_model_price   ON mobile_specs.variant(model_id, price_current);
```

| Column | Populated By | Used By |
|--------|-------------|---------|
| `variant_slug` | `commit_orchestrator.py` | Comparison endpoint, shareable links |
| `price_current` | Commit (initial = `launch_price`), then price cron | Filtering, recommendation, product page |
| `price_atl` | Price cron (only when new low reached) | Product page price display |
| `price_atl_date` | Price cron | Product page "ATL: ₹X on Month YYYY" display |

**Initialisation at deploy time**:
```sql
UPDATE mobile_specs.variant
SET price_current = launch_price
WHERE price_current IS NULL AND launch_price IS NOT NULL;
```

### 6.3 New Table: `pipeline.price_snapshots`

**Schema placement rationale**: `pipeline.price_snapshots` belongs in the `pipeline` schema, not `mobile_specs`. This is intentional:

| Schema | Purpose |
|--------|---------|
| `pipeline` | Raw, intermediate, time-series data. High volume. Admin-internal. |
| `mobile_specs` | Clean, structured, user-facing production data. |

Price snapshots are raw time-series records — high volume (hundreds of inserts per day), append-only, never directly queried by the user backend. The user backend reads only the derived `price_current` and `price_atl` columns on `mobile_specs.variant`. The snapshot log itself stays in `pipeline` — it is an internal audit/history artifact, not a user-facing data source.

```sql
CREATE TABLE pipeline.price_snapshots (
    snapshot_id   BIGSERIAL PRIMARY KEY,
    variant_id    INTEGER NOT NULL REFERENCES mobile_specs.variant(variant_id),
    source        VARCHAR(50) NOT NULL,   -- 'amazon', 'flipkart', 'croma', 'samsung_shop'
    price         DECIMAL(10,2) NOT NULL,
    in_stock      BOOLEAN DEFAULT TRUE,
    url           TEXT,
    captured_at   TIMESTAMPTZ DEFAULT NOW() NOT NULL
    -- Append-only. Never UPDATE or DELETE rows.
);

CREATE INDEX idx_price_snapshots_variant ON pipeline.price_snapshots(variant_id, captured_at DESC);
CREATE INDEX idx_price_snapshots_source  ON pipeline.price_snapshots(source, captured_at DESC);
CREATE INDEX idx_price_snapshots_time    ON pipeline.price_snapshots(captured_at DESC);
```

**User backend access to price history**: The `/prices/{slug}/history` endpoint (post-MVP) reads `pipeline.price_snapshots` via the `price_repository`. This is the one case where the user backend reads from `pipeline` — acceptable because it is a read-only, indexed query on a specific `variant_id`, and the data is non-sensitive.

### 6.4 New Table: `pipeline.phone_embeddings`

Defined here alongside other schema changes for completeness. Full details in Section 10.

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE pipeline.phone_embeddings (
    embedding_id   SERIAL PRIMARY KEY,
    model_id       INTEGER NOT NULL UNIQUE REFERENCES mobile_specs.phones(model_id),
    embedding      vector(768),
    embedding_text TEXT,
    generated_at   TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

CREATE INDEX idx_phone_embeddings_vector
    ON pipeline.phone_embeddings
    USING ivfflat (embedding vector_cosine_ops)
    WITH (lists = 100);
```

### 6.5 Changes to `commit_orchestrator.py`

```python
# When upserting phones row:
phones_row["slug"] = slugify(f"{brand_name}-{model_name}")
phones_row["price_starts_at"] = min(
    v["launch_price"] for v in variants if v.get("launch_price")
)
phones_row["price_range_max"] = max(
    v["launch_price"] for v in variants if v.get("launch_price")
)

# When upserting each variant row:
variant_row["variant_slug"] = slugify(
    f"{phones_row['slug']}-{variant_row['ram_capacity']}gb-{variant_row['storage_capacity']}gb"
)
variant_row["price_current"] = variant_row["launch_price"]
```

### 6.6 Changes to `inference_engine.py` (Run C)

Add two new deterministic inference rules:

```python
# Rule: software_support_years
# Data: brand_id + model tier (derived from model_name keywords: Ultra, Pro, flagship vs budget)
# Known brand policies:
#   Samsung (flagship/Ultra/S series): 7 years
#   Samsung (A series mid-range): 4 years
#   Google Pixel: 7 years
#   OnePlus (flagship): 4 years OS / 5 years security
#   Xiaomi (flagship): 4 years
#   Xiaomi (budget): 2–3 years
#   Apple: 6+ years (iOS historically)
# Output: UPDATE mobile_specs.phones SET software_support_years = N

# Rule: security_support_years
# Same data source, slightly higher values than software for most brands
# Output: UPDATE mobile_specs.phones SET security_support_years = N
```

These are deterministic rules with no LLM calls — appropriate for Run C.

---

## 7. Search System Design

### 7.1 Architecture Overview

One endpoint, one backend implementation, two frontend behavioral modes. The backend is unaware of which mode the frontend is in.

```
GET /search?q={query}&{filters}
```

**Mode 1 — Main search bar**: Results navigate to `/product/{model-slug}`. User selects variant on the product page.

**Mode 2 — Comparison search widget**: Results show an inline variant picker before adding to comparison cart. The frontend intercepts the click and shows variant radio buttons in a popover instead of navigating.

The backend returns identical model-level data in both cases.

### 7.2 Debouncing

Debouncing is a **frontend responsibility only**. The backend has no debouncing logic. The frontend debounces keystrokes at 300ms before sending the first search request. The backend rate-limits at 30 requests/minute per IP to protect against debounce failures or direct API abuse.

### 7.3 Instant Suggestions (Prefix Search)

A lightweight typeahead endpoint returns model name suggestions as the user types:

```
GET /search/suggestions?q=sams
```

Response:
```json
{
  "suggestions": [
    { "slug": "samsung-galaxy-s25-ultra", "label": "Samsung Galaxy S25 Ultra", "price_starts_at": 109999 },
    { "slug": "samsung-galaxy-s25-plus",  "label": "Samsung Galaxy S25+",       "price_starts_at": 79999 }
  ]
}
```

**Implementation**: Uses PostgreSQL prefix matching on `model_name_lower` (the generated column that already exists on `phones`):

```sql
SELECT p.slug, p.model_name, p.price_starts_at, b.brand_name
FROM mobile_specs.phones p
JOIN public.brands b ON b.brand_id = p.brand_id
WHERE p.model_name_lower LIKE :prefix_pattern   -- e.g. 'sams%'
   OR b.brand_name ILIKE :prefix_pattern
ORDER BY p.launch_date DESC
LIMIT 8;
```

The `idx_phones_model_name_lower` index already exists on `phones(LOWER(model_name))`. This query is O(log n) with the index. No external search engine needed for suggestions.

### 7.4 Fuzzy Matching (Typo Tolerance)

For the full `GET /search` endpoint, typo tolerance is implemented via `pg_trgm` (PostgreSQL trigram similarity). This extension is available in Supabase by default.

```sql
-- Enable extension (run once)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Add trigram index for fuzzy model name search
CREATE INDEX idx_phones_model_trgm ON mobile_specs.phones
    USING gin (model_name_lower gin_trgm_ops);
```

Search query with fuzzy fallback:
```sql
SELECT p.model_id, p.slug, p.model_name, p.price_starts_at,
       similarity(p.model_name_lower, :query) AS sim_score
FROM mobile_specs.phones p
WHERE p.model_name_lower % :query            -- trigram similarity threshold (default 0.3)
   OR p.model_name_lower LIKE :prefix        -- prefix exact match
ORDER BY
    CASE WHEN p.model_name_lower = :query           THEN 0 END,  -- exact match
    CASE WHEN p.model_name_lower LIKE :prefix       THEN 1 END,  -- prefix match
    similarity(p.model_name_lower, :query) DESC,                  -- fuzzy match
    p.launch_date DESC                                            -- recency tiebreak
LIMIT 20;
```

### 7.5 Search Ranking Logic

Results are ranked in this strict priority order:

| Rank | Condition | Example |
|------|-----------|---------|
| 1 | Exact model name match | "Galaxy S25 Ultra" → Galaxy S25 Ultra |
| 2 | Exact brand match + prefix | "samsung s25" → Samsung Galaxy S25 series |
| 3 | Prefix match | "galaxy s2" → Galaxy S25, S24, S23... |
| 4 | Trigram fuzzy match | "galxy s25" → Galaxy S25 (typo corrected) |
| 5 | Recency tiebreak | Among equal matches, newer phones first |

### 7.6 Variant-Aware Filter Results

When price filters are active, results collapse to model level but reflect qualifying variants:

```sql
SELECT DISTINCT p.model_id, p.slug, p.model_name, b.brand_name,
    MIN(v.price_current) FILTER (WHERE v.price_current BETWEEN :min AND :max) AS price_starts_at,
    COUNT(DISTINCT v.variant_id) FILTER (WHERE v.price_current BETWEEN :min AND :max) AS matching_variant_count
FROM mobile_specs.phones p
JOIN public.brands b ON b.brand_id = p.brand_id
JOIN mobile_specs.variant v ON v.model_id = p.model_id
WHERE v.price_current BETWEEN :min_price AND :max_price
  AND p.price_starts_at <= :max_price      -- fast denorm pre-exclusion
  AND p.price_range_max >= :min_price      -- fast denorm pre-exclusion
  AND (:storage_min IS NULL OR v.storage_capacity >= :storage_min)
  AND (:ram_min IS NULL OR v.ram_capacity >= :ram_min)
GROUP BY p.model_id, p.slug, p.model_name, b.brand_name
```

`matching_variant_count` tells the frontend how many variants qualify — displayed as "2 variants in your price range" on the search card.

### 7.7 When to Use pg_trgm vs Elasticsearch

**Use pg_trgm (current design)**: Correct for MVP. The phone database is small (hundreds, not millions of records). pg_trgm handles typo tolerance and prefix matching with acceptable performance on this scale.

**Introduce Elasticsearch when**:
- Full-text search across spec descriptions (not just model names) is needed
- Synonyms require handling ("Snapdragon" → "SD", "AMOLED" → "Super AMOLED")
- Search volume exceeds 1,000 concurrent queries/minute
- Multi-language search (Hindi model names) becomes a requirement

For the current scope, pg_trgm is sufficient and avoids the operational overhead of an additional service.

---

## 8. Core Endpoints

### 8.1 `GET /products/slugs`

**Purpose**: All valid model slugs for Next.js `generateStaticParams()`.
**Auth**: None.
**Response**:
```json
{ "slugs": ["samsung-galaxy-s25-ultra", "iphone-17-pro-max", "..."] }
```
**Implementation**: `SELECT slug FROM mobile_specs.phones WHERE slug IS NOT NULL`
**Cache**: In-memory LRU, 10-minute TTL. Invalidated when admin triggers a new commit.

---

### 8.2 `GET /products/{slug}`

**Purpose**: Full product data for one model. SSG-compatible.
**Auth**: Optional JWT. Service token returns full specs. User JWT returns full specs (free tier and above). No token returns essential specs only.

**Request variants**:
```
GET /products/samsung-galaxy-s25-ultra                          → essential specs only
GET /products/samsung-galaxy-s25-ultra + Authorization: Bearer {user_jwt}     → full specs
GET /products/samsung-galaxy-s25-ultra + Authorization: Bearer {service_token} → full specs (SSG build)
```

**Full response**:
```json
{
  "model_id": 42,
  "slug": "samsung-galaxy-s25-ultra",
  "brand": "Samsung",
  "model_name": "Galaxy S25 Ultra",
  "launch_date": "2025-01-22",
  "image_url": "...",
  "specs": {
    "essential": {
      "chipset": "Snapdragon 8 Elite",
      "display_size": "6.9\"",
      "main_camera_mp": 200,
      "battery_mah": 5000,
      "has_5g": true,
      "os": "Android 15"
    },
    "full": {
      // null for unauthenticated guests
      // all 47 spec fields for authenticated users and service token
      "panel_type": "Dynamic AMOLED 2X",
      "refresh_rate_hz": 120,
      "peak_brightness_nits": 2600,
      "wired_charging_watts": 45,
      "wireless_charging_watts": 15,
      "has_navic": true,
      "has_ufs_40": true,
      // ...
    }
  },
  "variants": [
    {
      "variant_id": 101,
      "variant_slug": "samsung-galaxy-s25-ultra-12gb-256gb",
      "label": "12GB / 256GB",
      "ram_capacity": 12,
      "storage_capacity": 256,
      "launch_price": 129999,
      "price_current": 109999,
      "price_atl": 99999,
      "price_atl_date": "2025-10-15",
      "is_base_variant": true
    },
    {
      "variant_id": 102,
      "variant_slug": "samsung-galaxy-s25-ultra-12gb-512gb",
      "label": "12GB / 512GB",
      "ram_capacity": 12,
      "storage_capacity": 512,
      "launch_price": 149999,
      "price_current": 129999,
      "price_atl": null,
      "price_atl_date": null,
      "is_base_variant": false
    }
  ],
  "youtube_videos": [
    {
      "youtube_video_id": "dQw4w9WgXcQ",
      "title": "Samsung Galaxy S25 Ultra Full Review",
      "channel_name": "Trakin Tech",
      "channel_country": "India",
      "published_date": "2025-02-10",
      "is_featured": true
    }
  ],
  "similar_phones": [
    {
      "slug": "iphone-17-pro-max",
      "model_name": "iPhone 17 Pro Max",
      "brand": "Apple",
      "price_starts_at": 164900,
      "image_url": "..."
    }
  ]
}
```

**`similar_phones`**: Same brand + ±30% price range, ordered by `launch_date DESC`, limit 4. Simple query — KNN-based similarity is reserved for the recommendation endpoint. This is a fast, always-available fallback.

**`youtube_videos`**: Pulled from `mobile_specs.youtube_videos` — metadata only (video ID, title, channel). Transcripts are never returned to the user; they are internal embedding inputs only.

---

### 8.3 `GET /products/{slug}/specs/full`

**Purpose**: Auth-gated full spec object. Called client-side after login confirmation. Complements the SSG product page.
**Auth**: JWT required. HTTP 401 if missing. HTTP 403 if tier is `guest`.

**Why this is separate from 8.2**: At SSG build time, `GET /products/{slug}` is called with a service token — but the resulting HTML only includes essential specs in the visible DOM. `specs.full` from the SSG build populates JSON-LD only. After a user logs in, the frontend calls this endpoint, receives `specs.full`, and renders it into the DOM client-side. This ensures full spec data never appears in the static HTML for unauthenticated users.

---

### 8.4 `GET /products/compare`

**Purpose**: Multi-phone comparison with diff. Used by both SSG versus pages and SSR dynamic compare.
**Auth**: None required.

**Request**: Up to 4 variant slugs, comma-separated:
```
GET /products/compare?ids=samsung-galaxy-s25-ultra-12gb-256gb,iphone-17-pro-max-12gb-256gb
```

If a model slug (not a variant slug) is passed, the endpoint silently resolves to the model's `is_base_variant = TRUE` variant.

**Response**:
```json
{
  "phones": [
    {
      "variant_slug": "samsung-galaxy-s25-ultra-12gb-256gb",
      "model_slug": "samsung-galaxy-s25-ultra",
      "brand": "Samsung",
      "model_name": "Galaxy S25 Ultra",
      "variant_label": "12GB / 256GB",
      "price_current": 109999,
      "launch_price": 129999,
      "specs": {
        // Merged object: all model-level spec fields + this variant's RAM/storage
        // Full specs always returned for comparison (no auth gate — comparison is public)
        "chipset_name": "Snapdragon 8 Elite",
        "battery_mah": 5000,
        "ram_capacity": 12,
        "storage_capacity": 256
        // ...
      }
    }
  ],
  "diff": {
    "chipset_name":      { "differs": true,  "values": ["Snapdragon 8 Elite", "Apple A19 Pro"] },
    "battery_mah":       { "differs": true,  "values": [5000, 4685] },
    "price_current":     { "differs": true,  "values": [109999, 164900] },
    "has_5g":            { "differs": false, "values": [true, true] },
    "ram_capacity":      { "differs": false, "values": [12, 12] }
  },
  "same_model_pairs": []
}
```

**Auth note on comparison**: Full specs are always returned for the comparison endpoint — no auth gate. Rationale: the comparison page is a core SEO and conversion surface (versus pages). Blocking specs behind auth on comparison pages would hurt both SEO (thin content on versus pages) and conversion (users bounce instead of signing up). The spec gate applies only to the product detail page.

**No N+1 queries**: Implementation fetches all variant rows in one `WHERE variant_slug IN (...)` query, then all parent model data in one `WHERE model_id IN (...)` query.

---

### 8.5 `GET /search`

See Section 7 for complete search system design. Endpoint signature:

```
GET /search?q={text}&brand={brand}&min_price={n}&max_price={n}&has_5g={bool}&storage_min={n}&ram_min={n}&page={n}&per_page={n}
```

Response structure: model-level cards with `price_starts_at`, `matching_variant_count`, and `quick_specs`. No full spec objects in search results.

---

### 8.6 `GET /search/suggestions`

```
GET /search/suggestions?q={prefix}
```

Returns up to 8 model name suggestions. Prefix match on `model_name_lower`. No filters. Used for typeahead/autocomplete. Rate-limited at 60/minute per IP (higher than full search because debouncing happens client-side).

---

### 8.7 `POST /chat/recommend`

Streaming recommendation endpoint. See Section 9 for complete specification.

---

## 9. Recommendation System

### 9.1 Corrected User Interaction Flow

The recommendation flow is **context-first, not quiz-first**. The quiz is offered as an optional path when the user is unsure, not as a mandatory step.

```
Step 1: System asks for intent
  ─────────────────────────────────────────────────────────
  "What are you looking for in your next phone?"
  
  [Optional shortcut offered in the same message:]
  "Not sure where to start? I can walk you through a few questions →"
  ─────────────────────────────────────────────────────────

Step 2A: User provides context (direct path)
  → System asks 4–5 intelligent follow-up questions
  → Questions are adaptive — determined by the initial answer
  → Examples:
      If user says "camera": ask about lighting, style (portrait/landscape/video)
      If user says "gaming": ask about sustained performance vs battery
      If user says "business": ask about security features, battery life

Step 2B: User takes quiz (guided path)
  → 8–10 structured AI-driven questions
  → NOT a static form — questions adapt based on prior answers
  → Budget is always asked; other questions depend on use case
  → Claude-style adaptive interaction: concise, non-robotic

Step 3: Final trigger
  → Last answer in either path triggers the recommendation pipeline
  → No explicit "Search" button — the AI recognizes when sufficient context exists

Step 4: Pipeline execution (backend, not visible to user)
  Pre-filter → KNN → Recency + Support scoring → Post-filter → Variant selection

Step 5: Recommendation output
  → 4–5 phone recommendations with reasoning
  → Each shows: phone name, key specs, price, "why this phone"
  → "Add to Compare" button on each recommendation card
```

**Why context-first matters**: More context produces better recommendations. A user who types "I need a phone for YouTube and Instagram, battery is important, budget ₹25,000" gives the system more signal than any quiz can extract. The quiz is a fallback for users who don't know where to start — not the primary path.

### 9.2 Recommendation Pipeline

```
User's final message (text intent)
      ↓
Step 1: Build semantic query string from collected context
      ↓
Step 2: Hard pre-filter (SQL — cheap, no vector ops)
      ↓
Step 3: KNN similarity search against pre-filtered set
      ↓
Step 4: Recency + software support scoring  ← IN RANKING, NOT PRE-FILTER
      ↓
Step 5: Post-filter — variant correctness check
      ↓
Step 6: Variant selection per candidate
      ↓
Step 7: Final ranking and top-5 selection
      ↓
Step 8: LLM synthesis + streaming response
```

**Critical correction from earlier design**: Recency scoring and software support scoring are applied **in Step 4 (ranking layer)**, not as SQL pre-filters. The only hard pre-filter criteria are:
- Age > 48 months (categorical exclusion — no phone older than 4 years)
- Price range (hard budget constraint)
- Brand (if user specified one)
- Connectivity (5G/4G if user specified)

Everything else — recency preference, support policy — is a scoring modifier that influences ranking. This ensures older phones with exceptional value can still appear if they score high enough semantically, while still being down-ranked relative to newer alternatives.

**Step 1 — Semantic query construction**:
```python
def build_semantic_query(context: ConversationContext) -> str:
    """
    Converts multi-turn conversation context into a single embedding query string.
    Emphasises use case and experience signals over spec requirements.
    
    Example output:
    "Smartphone with excellent camera system for YouTube and Instagram content.
    Long battery life for all-day use. Smooth performance for social media.
    Good value under budget."
    """
```

**Step 2 — Hard pre-filter SQL**:
```sql
SELECT p.model_id, p.slug, p.launch_date,
       p.software_support_years, p.security_support_years,
       p.price_starts_at
FROM mobile_specs.phones p
WHERE p.launch_date >= CURRENT_DATE - INTERVAL '48 months'   -- hard age cutoff
  AND p.price_starts_at <= :max_price                          -- at least one affordable variant
  AND p.price_range_max >= :min_price                          -- at least one variant in range
  AND (:brand_id IS NULL OR p.brand_id = :brand_id)
  AND (:has_5g IS NULL OR p.model_id IN (
      SELECT model_id FROM mobile_specs.network_connectivity WHERE has_5g = TRUE
  ))
```

**Step 3 — KNN**:
```python
query_embedding = await embedding_service.embed_text(semantic_query)

candidates = await embedding_service.knn_search(
    query_embedding=query_embedding,
    model_ids=prefiltered_model_ids,   # restrict KNN to pre-filtered set
    limit=20                            # over-fetch; scoring + post-filter will trim
)
# Returns: list of (model_id, cosine_similarity) sorted by similarity DESC
```

**Step 4 — Recency + support scoring** (see Section 9.3 for full scoring):
```python
for candidate in candidates:
    candidate.recency_score = compute_recency_score(candidate.launch_date)
    candidate.support_score = apply_support_modifier(
        candidate.recency_score,
        candidate.launch_date,
        candidate.software_support_years
    )
    candidate.final_score = (
        candidate.cosine_similarity * 0.65 +
        candidate.recency_score    * 0.20 +
        candidate.price_fit_score  * 0.10 +   # computed in Step 5
        candidate.support_score    * 0.05
    )
```

**Step 5 — Post-filter and variant selection**:
```python
valid_candidates = []
for candidate in sorted(candidates, key=lambda c: c.final_score, reverse=True):
    qualifying_variants = [
        v for v in candidate.variants
        if user_context.min_price <= v.price_current <= user_context.max_price
    ]
    if not qualifying_variants:
        continue  # stale denorm edge case — skip this candidate

    # Select best variant: cheapest qualifying (value-hunter default)
    # Override: if user_segment is 'early_adopter', prefer highest storage
    recommended_variant = select_variant(qualifying_variants, user_context.segment)
    
    # Compute price-fit score: how close is this variant to the user's ideal price point
    ideal_price = user_context.max_price * 0.85  # 85% of budget is the ideal
    candidate.price_fit_score = 1.0 - abs(recommended_variant.price_current - ideal_price) / ideal_price
    candidate.price_fit_score = max(0.0, min(1.0, candidate.price_fit_score))
    
    candidate.recommended_variant = recommended_variant
    valid_candidates.append(candidate)

    if len(valid_candidates) == 5:
        break
```

**Price-fit score definition**: Measures how well the recommended variant price fits the user's stated budget. The ideal is 85% of max budget — most users don't want to spend their entire stated budget, but they also don't want the cheapest thing available. Score is 1.0 at the ideal point and decreases linearly in both directions, floored at 0.0.

**Cold-start handling** (no embeddings exist): If `pipeline.phone_embeddings` is empty or the phone has no embedding yet, the KNN step returns zero results. The system falls back to a pure SQL-ranked result using recency score, launch date, and price fit — no semantic similarity. The response includes a flag `"semantic_search": false` so the frontend can optionally display "Based on specs only — AI recommendations coming soon."

**Step 7 — Final ranking**: `valid_candidates` are already sorted by `final_score` from Step 4. Top 4–5 are selected. Deduplication: if two candidates are from the same model (can't happen with model-level embeddings — each model_id is unique in the embedding table).

**Step 8 — LLM synthesis and streaming**:
```python
async def synthesize_recommendation(
    candidates: list[ScoredCandidate],
    context: ConversationContext
) -> AsyncGenerator[str, None]:
    """
    Calls Gemini 2.5 Flash (consistent with existing admin backend model choice).
    Streams markdown. Uses Run B experience quotes as supporting evidence in the prompt.
    System prompt instructs: explain each recommendation in 2-3 sentences,
    reference specific reviewer observations from the experience data,
    end with a direct "My top pick for you is X because..." conclusion.
    """
```

**Final recommendation response structure**:
```json
{
  "recommendations": [
    {
      "rank": 1,
      "model_slug": "samsung-galaxy-s25-fe",
      "model_name": "Samsung Galaxy S25 FE",
      "brand": "Samsung",
      "recommended_variant": {
        "variant_slug": "samsung-galaxy-s25-fe-8gb-256gb",
        "label": "8GB / 256GB",
        "price_current": 49999,
        "launch_price": 54999
      },
      "scores": {
        "semantic_similarity": 0.87,
        "recency_score": 0.90,
        "price_fit_score": 0.82,
        "support_score": 0.90,
        "final_score": 0.88
      },
      "key_specs": {
        "chipset": "Snapdragon 8 Gen 3",
        "main_camera_mp": 50,
        "battery_mah": 4900,
        "has_5g": true
      }
    }
  ],
  "reasoning_stream_url": "/chat/stream/{session_id}",
  "semantic_search": true,
  "user_segment": "value_hunter"
}
```

The `reasoning_stream_url` is what the frontend connects to for the streaming LLM synthesis text. The structured `recommendations` array arrives first (fast, non-streaming), then the LLM reasoning streams separately — this lets the frontend show phone cards immediately without waiting for the full LLM response.

### 9.3 Recency Scoring

Two-peak India buying model:

```
Phone age               Score    Reasoning
──────────────────────────────────────────────────────────────────────────────
< 6 weeks               0.65     Launch price, fewer than 3 mature reviews
6 weeks – 3 months      0.85     PEAK 1: Early adopter window, full reviews
3 – 9 months            0.75     Silent valley: mass market consciously waiting
9 – 15 months           0.90     PEAK 2: Price drop 30-50%, mature review ecosystem
15 – 24 months          0.70     Solid value, especially long-support flagships
24 – 36 months          0.50     Declining, support modifier becomes dominant
36 – 48 months          0.35     Low — strong support policy needed to remain viable
> 48 months             EXCLUDED Hard SQL pre-filter in Step 2
```

```python
def compute_recency_score(launch_date: date) -> float:
    age_days = (date.today() - launch_date).days

    if age_days > 36 * 30:   return 0.35
    elif age_days > 24 * 30: return 0.50
    elif age_days > 15 * 30: return 0.70
    elif age_days > 9 * 30:  return 0.90   # PEAK 2
    elif age_days > 3 * 30:  return 0.75   # silent valley
    elif age_days > 42:      return 0.85   # PEAK 1
    else:                    return 0.65
```

**Peak 2 (0.90) > Peak 1 (0.85)**: India's mass market buys in the 9–15 month window after prices drop. The early adopter segment is 4–5% of buyers. The platform must serve the majority user well. The narrow gap (0.05) ensures early adopters still get Peak 1 phones when their quiz signals indicate budget and preference for new hardware.

**No score reaches 1.0**: Intentional ceiling. Ensures other scoring dimensions have meaningful weight in the final ranking.

### 9.4 Software Support Modifier

```python
def apply_support_modifier(base_score: float, launch_date: date,
                            software_support_years: int | None) -> float:
    if software_support_years is None:
        return base_score

    support_end = launch_date + timedelta(days=software_support_years * 365)
    years_remaining = (support_end - date.today()).days / 365

    if years_remaining < 1:     modifier = 0.50   # near end-of-life — heavy penalty
    elif years_remaining < 2:   modifier = 0.75
    elif years_remaining < 3:   modifier = 1.0    # no change
    elif years_remaining >= 3:  modifier = 1.15   # meaningful boost

    return min(base_score * modifier, 1.0)
```

### 9.5 Sale Season Adjustment

```python
INDIA_SALE_WINDOWS = [
    (10, 1,  10, 31),   # Diwali / Big Billion Days (October)
    (12, 20,  1, 10),   # Christmas / New Year (Dec 20 – Jan 10, year-wrap)
    (1,  20,  1, 31),   # Republic Day (late January)
    (8,  10,  8, 20),   # Independence Day (mid August)
]

# If current date is within a sale window:
recency_score = min(recency_score * 1.15, 1.0)
```

### 9.6 User Segment Adjustment

Derived from conversation context — primarily budget range and stated intent:

| Segment | Detection heuristic | Peak 1 multiplier | Peak 2 multiplier |
|---------|--------------------|--------------------|-------------------|
| `early_adopter` | Budget > ₹80k + "latest" language | 1.10 | 0.95 |
| `value_hunter` | "best value", mid budget | 0.90 | 1.05 |
| `budget_conscious` | Budget < ₹20k | 0.80 | 1.05 |
| default | All other cases | 1.0 | 1.0 |

---

## 10. Embedding Generation System

### 10.1 Overview

Embeddings are model-level vector representations of each phone's real-world experience profile. They power the KNN similarity search in the recommendation pipeline.

**Key design decisions**:
- **Model-level only** (not variant-level): Variants of the same model share the same experience. Embedding at variant level would return the same phone multiple times in KNN results.
- **Price is never included in embeddings**: Price changes constantly. Embedding price would require regenerating vectors every time a price changes, and would make semantically similar phones appear distant simply because of price tier differences. Price is a hard filter constraint, applied before and after KNN — not a similarity dimension.
- **Embeddings encode experience, not specifications**: Run B and Run C are the primary sources because they encode *what it feels like to use the phone*. Run A contributes only a brief human-readable summary.

### 10.2 Embedding Document Construction

One document per model, assembled from three sources:

```
══════════════════════════════════════════════════════════════════
EMBEDDING DOCUMENT: {model_name}
══════════════════════════════════════════════════════════════════

[RUN B — REVIEWER EXPERIENCES — PRIMARY SOURCE]
Filter: confidence >= 0.75, is_suppressed = FALSE
Format: plain sentences as extracted by LangExtract

"{experience_text_1}"
"{experience_text_2}"
...all qualifying experiences...

[RUN C — DERIVED INFERENCES — SECONDARY SOURCE]
Filter: is_suppressed = FALSE
Format: plain sentences as generated by inference_engine.py

"{inference_text_1}"
"{inference_text_2}"
...all inferences...

[RUN A SELECTIVE SUMMARY — STRUCTURAL ANCHOR]
Generated from mobile_specs.* — 3-5 sentences only
DO NOT include raw numeric dumps or lookup table IDs

Processor: {chipset_name} on {fabrication_node}nm, {npu_tops} TOPS NPU.
Battery: {battery_capacity_mah}mAh with {wired_charging_watts}W wired charging.
Camera: {main_camera_mp}MP main sensor, {optical_zoom}x optical zoom.
Display: {display_size_inches}" {panel_type}, {refresh_rate_hz}Hz, {peak_brightness_nits}nits peak.
Storage: Up to {max_storage_gb}GB UFS storage.
══════════════════════════════════════════════════════════════════
```

### 10.3 Inclusion/Exclusion Rules

**Include from Run B**:
- All `experience_text` where `confidence >= 0.75` AND `is_suppressed = FALSE`
- All categories: camera, battery, performance, display, build, software, audio

**Exclude from Run B**:
- Experiences with `confidence < 0.75` — low confidence = potentially hallucinated
- Suppressed experiences (`is_suppressed = TRUE`) — admin-flagged as incorrect
- Duplicate experience text (dedup within the document)

**Include from Run C**:
- All `inference_text` where `is_suppressed = FALSE`
- Particularly valuable: 5G band compatibility (Jio/Airtel), charger-in-box verdict, battery tier

**Exclude from Run C**:
- Suppressed inferences

**Include from Run A**:
- Chipset name + fabrication node + NPU TOPS → performance proxy
- Battery capacity + wired charging speed → battery proxy
- Main camera MP + optical zoom → camera proxy
- Display size + panel type + refresh rate + peak brightness → display proxy
- Max storage option → storage proxy

**Absolutely exclude from Run A**:
- `launch_price`, `price_current` — price must never be in the embedding
- Raw FK IDs (`chipset_id`, `panel_type_id`, etc.) — meaningless to embedding model
- Benchmark scores (AnTuTu, Geekbench) — these are already encoded in Run B experiences
- Boolean flags without context (`has_5g: true`) — use Run C inferences instead for richer context

**Why price must never be in embeddings**:
1. Price changes constantly — a single price update would invalidate the embedding
2. Two phones with identical experience profiles but different price tiers would appear semantically distant, making KNN retrieve the wrong candidates
3. Price is a hard constraint handled by SQL pre-filter and post-filter — it has no place as a similarity dimension

### 10.4 Storage Structure

```sql
CREATE TABLE pipeline.phone_embeddings (
    embedding_id   SERIAL PRIMARY KEY,
    model_id       INTEGER NOT NULL UNIQUE
                   REFERENCES mobile_specs.phones(model_id)
                   ON DELETE CASCADE ON UPDATE CASCADE,
    embedding      vector(768),          -- dimension matches the embedding model
    embedding_text TEXT,                 -- full assembled document (for debugging, reuse)
    model_version  VARCHAR(50),          -- embedding model name/version that generated this
    run_b_count    SMALLINT,             -- number of Run B experiences included
    run_c_count    SMALLINT,             -- number of Run C inferences included
    generated_at   TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

CREATE INDEX idx_phone_embeddings_vector
    ON pipeline.phone_embeddings
    USING ivfflat (embedding vector_cosine_ops)
    WITH (lists = 100);
-- ivfflat is appropriate for < 1 million vectors
-- Increase 'lists' as the catalog grows: lists ≈ sqrt(n_vectors)
```

**Schema placement**: `pipeline.phone_embeddings` is in the `pipeline` schema. Embeddings are generated by the admin backend's embedding pipeline (triggered post-Run C). They are read by the user backend's `embedding_service.py` via a cross-schema read. This is acceptable — the embedding table is not a user-facing data table, it is infrastructure that the user backend depends on.

### 10.5 Update Strategy

Embeddings are regenerated whenever the underlying data changes:

| Trigger | Action |
|---------|--------|
| New phone committed (post-Run C) | Generate embedding for the new model |
| Run B re-run adds new experiences | Regenerate embedding for affected model |
| Run C re-run changes inferences | Regenerate embedding for affected model |
| Admin suppresses/unsuppresses an experience | Regenerate embedding for affected model |
| Embedding model version change | Regenerate ALL embeddings in batch |

**Regeneration is not triggered by**: price changes, admin field overrides to specs (Run A data changes), or YouTube video additions.

**Version tracking**: The `model_version` column records which embedding model generated each vector. When the embedding model is upgraded, all vectors must be regenerated before KNN queries can run correctly — mixed-version embeddings are not comparable.

### 10.6 KNN Query

```python
async def knn_search(
    query_embedding: list[float],
    model_ids: list[int],        # pre-filtered set from SQL Step 2
    limit: int = 20
) -> list[tuple[int, float]]:    # (model_id, cosine_similarity)
    """
    Queries pgvector using cosine distance (<=>).
    Restricts to pre-filtered model_ids for correctness.
    Returns top-limit results sorted by similarity DESC.
    """
    result = await asyncio.to_thread(
        get_client()
        .schema("pipeline")
        .table("phone_embeddings")
        .select("model_id, embedding")
        .in_("model_id", model_ids)
        .execute
    )
    # pgvector cosine similarity computed in Python for the filtered set
    # For production scale, use pgvector's native ORDER BY embedding <=> $1 LIMIT n
    # with model_id filter pushed into the WHERE clause
```

---

## 11. Embedding Development Roadmap

This section is the step-by-step implementation plan for the embedding pipeline. It is a separate admin backend module added post-MVP.

### 11.1 Prerequisites

Before starting:
- [ ] Schema migrations from Section 6 applied (`phone_embeddings` table created)
- [ ] `pgvector` extension enabled in Supabase
- [ ] At least 10 phones committed with Run B and Run C data (for testing)
- [ ] Gemini embedding API access confirmed (same `GEMINI_API_KEY` used for extraction)

### 11.2 Admin Backend Addition: Embedding Service

**New files in `admin_backend/`**:
```
admin_backend/app/
├── api/
│   └── embeddings.py          # POST /admin/embeddings/generate/{model_id}
│                              # POST /admin/embeddings/generate-all
│                              # GET  /admin/embeddings/status
├── services/
│   └── embedding_orchestrator.py  # Assembles document, calls Gemini, stores result
└── repositories/
    └── embedding_repository.py    # upsert_embedding(), get_embedding_status()
```

### 11.3 Step-by-Step Implementation

**Step 1 — Document assembler** (`embedding_orchestrator.py`):
```python
async def assemble_embedding_document(model_id: int) -> str:
    """
    Fetches Run B experiences, Run C inferences, and selective Run A specs.
    Returns the assembled plain-text document.
    """
    # Fetch Run B
    experiences = get_client().schema("pipeline").table("phone_experiences") \
        .select("experience_text") \
        .eq("url_registry_id", url_registry_id_for_model) \
        .gte("confidence", 0.75) \
        .eq("is_suppressed", False) \
        .execute()

    # Fetch Run C
    inferences = get_client().schema("pipeline").table("phone_spec_inferences") \
        .select("inference_text") \
        .eq("model_id", model_id) \
        .eq("is_suppressed", False) \
        .execute()

    # Fetch Run A selective summary fields from mobile_specs
    phone = get_client().schema("mobile_specs").table("phones") \
        .select("model_name, chipset:chipsets(chipset_name, fabrication_node, npu_tops)") \
        .eq("model_id", model_id) \
        .single() \
        .execute()

    return build_document(experiences.data, inferences.data, phone.data)
```

**Step 2 — Embedding generation**:
```python
import google.generativeai as genai

async def generate_embedding(document: str) -> list[float]:
    result = await asyncio.to_thread(
        genai.embed_content,
        model="models/text-embedding-004",
        content=document,
        task_type="RETRIEVAL_DOCUMENT"
    )
    return result["embedding"]
```

**Step 3 — Storage**:
```python
async def store_embedding(model_id: int, embedding: list[float],
                           document: str, run_b_count: int, run_c_count: int):
    get_client().schema("pipeline").table("phone_embeddings").upsert({
        "model_id": model_id,
        "embedding": embedding,          # pgvector accepts list[float] directly
        "embedding_text": document,
        "model_version": "text-embedding-004",
        "run_b_count": run_b_count,
        "run_c_count": run_c_count,
        "generated_at": datetime.utcnow().isoformat()
    }).execute()
```

**Step 4 — Wire into post-Run C hook** (`inference_engine.py`):
```python
# At the end of run_inference_engine(), after update_inference_run(completed):
asyncio.create_task(
    embedding_orchestrator.generate_and_store_embedding(model_id)
)
# Non-blocking — same pattern as how Run C is fired after commit
```

**Step 5 — Bulk generation endpoint** for existing phones:
```
POST /admin/embeddings/generate-all
```
Iterates all `model_id` values in `mobile_specs.phones` that have no entry in `pipeline.phone_embeddings`. Rate-limited at 2 embeddings/second (Gemini embedding API limit). Runs as a background task with progress stored in a `pipeline.embedding_jobs` table.

**Step 6 — User backend integration** (`embedding_service.py`):
```python
async def embed_query(text: str) -> list[float]:
    """Embeds a user query for KNN search. Uses RETRIEVAL_QUERY task type."""
    result = await asyncio.to_thread(
        genai.embed_content,
        model="models/text-embedding-004",
        content=text,
        task_type="RETRIEVAL_QUERY"
    )
    return result["embedding"]
```

**Step 7 — Test the full pipeline** with 10 phones:
- Run `POST /admin/embeddings/generate-all`
- Verify embeddings stored in `pipeline.phone_embeddings`
- Test KNN query: embed "good camera phone under 30000" → verify top results make sense
- Test cold-start fallback: temporarily empty the table, verify graceful SQL fallback

### 11.4 Timeline

| Phase | Work | When |
|-------|------|------|
| Phase 1 | Schema migrations (Section 6) | Before user backend build starts |
| Phase 2 | User backend core endpoints (Sections 8.1–8.5) | MVP build |
| Phase 3 | Embedding pipeline (admin backend addition) | Post-MVP, before recommendation feature |
| Phase 4 | `POST /chat/recommend` (user backend) | After Phase 3 complete |
| Phase 5 | Price tracking module | Before production launch |

---

## 12. Price Intelligence System

### 12.1 Development Timeline

The price tracking system is built **after the user backend MVP** and **integrated before production launch**. During the college build phase, `price_current` on variants is initialized to `launch_price` — this is sufficient for MVP filtering and recommendations. The price tracking module fills in real market prices when built.

**Timeline**:
- MVP: `price_current = launch_price` (commit-time initialization)
- Pre-production: Price tracking module built, `price_current` reflects actual market prices

### 12.2 Architecture

New admin backend module. Same structural pattern as `scrape_orchestrator.py`:

```
admin_backend/app/
├── api/
│   └── prices.py               # POST /admin/prices/refresh
│                               # GET  /admin/prices/history/{variant_id}
├── services/
│   ├── amazon_client.py        # Amazon PA API 5.0 wrapper
│   ├── flipkart_client.py      # Flipkart Affiliate API wrapper
│   ├── price_scraper.py        # Firecrawl-based (brand stores + aggregators)
│   └── price_orchestrator.py  # coordinates, deduplicates, updates variant
└── repositories/
    └── price_repository.py     # insert_snapshot(), update_variant_prices()
                                # get_price_history() — reads pipeline.price_snapshots
```

### 12.3 Data Sources

**Tier 1 — Affiliate APIs** (primary, most reliable):
- Amazon PA API 5.0: real-time price + stock, 1 req/sec rate limit. Requires active Associates account.
- Flipkart Affiliate API: ~15–30 min cache, requires Flipkart affiliate registration.

**Tier 2 — Aggregators** (ATL history + cross-validation):
- Smartprix: already scraped via Firecrawl for specs — price data extractable from same scrape at no added cost.
- PriceHistory.in: covers Amazon/Flipkart history going back years — backfills `price_atl` for existing phones.

**Tier 3 — Custom scrapers** (no API):
- Samsung Shop India, Apple India Store, OnePlus Store (Firecrawl handles these).
- Croma, Reliance Digital for offline price benchmarking.

### 12.4 Cron Schedule

```
Daily (9:00 AM IST):      Amazon PA API + Flipkart API → all variants
Weekly (Sunday 2:00 AM):  Smartprix + aggregator scrape → cross-validation + ATL update
Monthly (1st, 3:00 AM):   Brand store scrapes → official MRP verification
During sale windows:      Amazon + Flipkart polling 3× per day (9 AM, 2 PM, 8 PM)
On-demand:                POST /admin/prices/refresh-variant/{variant_id}
```

### 12.5 Update Logic

```python
async def update_variant_prices(variant_id: int, new_snapshots: list[PriceSnapshot]):
    # 1. Bulk insert snapshots (append-only)
    await price_repository.bulk_insert_snapshots(new_snapshots)

    # 2. Compute new price_current = min in-stock price across all sources today
    new_current = min(s.price for s in new_snapshots if s.in_stock)

    # 3. Update ATL if new current is lower
    existing_atl, existing_atl_date = await price_repository.get_current_atl(variant_id)
    if existing_atl is None or new_current < existing_atl:
        new_atl = new_current
        new_atl_date = date.today()
    else:
        new_atl, new_atl_date = existing_atl, existing_atl_date

    # 4. Update variant columns
    await price_repository.update_variant_prices(
        variant_id, price_current=new_current,
        price_atl=new_atl, price_atl_date=new_atl_date
    )

    # 5. Refresh denorm columns on phones table
    await price_repository.refresh_phone_price_range(model_id)
```

---

## 13. Security, Performance & Scalability

### 13.1 Auth and Tier Gating

JWT tokens contain: `user_id`, `tier`, `search_credits_remaining`, `exp`. Tiers: `service`, `guest` (implicit — no token), `free`, `lite`, `pro`, `ultra`.

The `service` tier is used exclusively by the Next.js server-side build process. It is issued as a long-lived token (90-day expiry), stored in `process.env.SERVICE_TOKEN` (server-side only, never `NEXT_PUBLIC_`), and grants unconditional access to `specs.full`. It is never distributed to end users.

Search credit deduction is atomic:
```sql
UPDATE users SET search_credits = search_credits - 1
WHERE user_id = :user_id AND search_credits > 0
RETURNING search_credits;
-- If 0 rows returned: credits exhausted → HTTP 402
```

### 13.2 Rate Limiting

```python
# Applied via slowapi, same as admin backend
@limiter.limit("120/minute")  # GET /products/{slug} — ISR revalidation + user traffic
@limiter.limit("60/minute")   # GET /search/suggestions — debounced frontend
@limiter.limit("30/minute")   # GET /search — full search with filters
@limiter.limit("10/minute")   # POST /chat/recommend — per IP; per-user via credits
@limiter.limit("20/minute")   # GET /products/compare
```

### 13.3 Read-Only Guarantee

The user backend's Supabase client uses a read-only DB role:
```python
supabase = create_client(SUPABASE_URL, SUPABASE_READONLY_KEY)
```

Enforced at infrastructure level. Write queries fail at the DB, not application level. `SUPABASE_READONLY_KEY` is a custom Postgres role created in Supabase with `GRANT SELECT` only on `mobile_specs.*` and specific `pipeline.*` tables (phone_embeddings, price_snapshots).

### 13.4 Caching Strategy

| Layer | Cache Type | TTL | What |
|-------|-----------|-----|------|
| CDN (Vercel Edge) | SSG static | Until ISR | `/products/{slug}` HTML + JSON-LD |
| ISR | Daily revalidation | 86400s | Product page content |
| Application (in-memory LRU) | 10 min | `GET /products/slugs` |
| Application (in-memory LRU) | 5 min | Popular search results |
| Application (in-memory LRU) | 1 min | `GET /search/suggestions` — high frequency |
| DB | Index | — | All slug, price, and variant columns |

`price_current` is not cached aggressively — it is re-fetched on every product page load (client-side, not SSG) to ensure the displayed price reflects the latest value.

### 13.5 Query Performance

All hot-path queries use indexed columns:
- Product lookup: `WHERE slug = ?` → unique index, O(log n)
- Variant lookup: `WHERE variant_slug = ?` → unique index, O(log n)
- Price pre-filter: `WHERE price_starts_at <= ?` → composite index
- Comparison batch: `WHERE variant_slug IN (?, ?, ?, ?)` → unique index, 4 lookups
- KNN search: `ORDER BY embedding <=> ?` → `ivfflat` approximate index

`price_starts_at` + `price_range_max` denormalized columns are the most important performance optimization in the system. Without them, every price-filtered search requires `MIN(variant.price_current) GROUP BY model_id` — a full aggregation scan on every query.

### 13.6 Scraping and Abuse Protection

- Rate limiting per IP (Section 13.2)
- `robots.txt` disallows `/api/*`
- Recommendation endpoint requires both valid JWT and search credits — prevents bulk AI abuse even for authenticated users
- `noindex` on `/search?q=` and `/compare?ids=` pages prevents crawl budget waste

---

## 14. Build Order

Each step in this table unblocks the next. Do not begin a step until its prerequisites are complete.

| Step | Component | Prerequisites | Unblocks |
|------|-----------|--------------|---------|
| 1 | Schema migrations (Section 6) | DB access | Everything |
| 2 | `commit_orchestrator.py` additions (slugs + price init) | Step 1 | All slug-based endpoints |
| 3 | `inference_engine.py` additions (Run C support rules) | Step 1 | Scoring modifier |
| 4 | `GET /products/slugs` | Step 2 | `generateStaticParams()`, frontend build |
| 5 | `GET /products/{slug}` (service token + user JWT auth) | Steps 2, 4 | Product pages, SSG |
| 6 | `GET /products/{slug}/specs/full` | Step 5 | Spec gate UX |
| 7 | `GET /products/compare` | Step 5 | Comparison pages |
| 8 | Auth endpoints (OTP, JWT issue, verify, refresh) | Step 1 | All authenticated features |
| 9 | `GET /search` + `GET /search/suggestions` + pg_trgm index | Steps 2, 8 | Search bar |
| 10 | Embedding pipeline (admin backend addition) | Steps 1, 3 + Run B/C data | Recommendations |
| 11 | `POST /chat/recommend` | Steps 8, 9, 10 | AI recommendations |
| 12 | Price tracking module (admin backend) | Step 1 + affiliate API accounts | Real-time pricing |
| 13 | `GET /prices/{slug}/history` | Step 12 | Price history graph |

**Steps 1–7**: Minimum viable state for frontend to build product pages.
**Steps 1–9**: Complete MVP backend (no AI recommendations).
**Steps 10–11**: AI recommendation feature.
**Steps 12–13**: Production price accuracy (post-MVP, pre-launch).

---

## 15. Key Decisions Log

Every significant architectural decision and its complete justification.

### 15.1 Model-Level Identity + Variant-Level Specificity

**Decision**: Product pages and search operate at model level. Comparison and shareable links operate at variant level.

**Why**: Indian users search for "Samsung S25 Ultra" — not "Samsung S25 Ultra 12GB 256GB". Showing variant-level results in search pollutes results with 3-4 identical entries for one phone. Variant-level identity is needed only when the user is making a purchase decision (comparison page) or sharing a specific configuration. The two-tier approach matches the actual mental model of both users and the admin pipeline.

### 15.2 Single Search System, Dual Frontend Behavior

**Decision**: One `GET /search` endpoint, one `GET /search/suggestions` endpoint. Frontend determines navigation behavior.

**Why**: The data returned is identical in both cases — model-level cards. Building two endpoints would duplicate SQL queries and filter logic with zero backend benefit. The frontend comparison search widget adds an inline variant picker on top of the same search results — a UI concern, not a backend concern.

### 15.3 Variant Selection via Radio Buttons + URL Params

**Decision**: Radio buttons on product page, `?variant={variant-slug}` URL parameter for state.

**Why**: In India's market, the ₹5,000–₹15,000 gap between storage variants is a real decision point — users need to compare prices simultaneously, not serially. Dropdowns hide all options behind two taps. Radio buttons expose all variant prices in a single visual scan. URL params make the variant state shareable and optionally crawlable without requiring separate SSG pages for each variant.

### 15.4 JSON-LD for SEO with Gated UI

**Decision**: Full specs in JSON-LD `<script>` tag (built at SSG time with service token). Partial specs only in the visible DOM for guests.

**Why**: CSS blur on visible HTML is trivially bypassable with DevTools — the spec gate is defeated. JSON-LD is invisible to users, indexed by Google, and cannot be manipulated by users. The SSG build uses a `SERVICE_TOKEN` (server-side only, never `NEXT_PUBLIC_`) to fetch full specs and embed them in JSON-LD. This approach satisfies both business (spec gate drives sign-ups) and SEO (Google indexes full specs) without contradiction. Explicitly permitted by Google's structured data guidelines.

### 15.5 Embeddings = Run B + Run C + Selective Run A

**Decision**: Primary source is Run B reviewer experiences (confidence ≥ 0.75, not suppressed). Secondary source is Run C inferences. Run A contributes only 3–5 generated summary sentences.

**Why**: Embeddings encode what a phone *feels like to use* — not what its spec sheet says. Run B is the richest signal for experience similarity. Run C fills gaps Run B misses (explicit 5G band compatibility, battery tier derivations). Run A anchors the embedding to core hardware facts (chipset, camera, battery size) so a query for "Snapdragon processor with great camera" finds relevant results. Raw spec dumps from Run A would pollute the embedding with noise — only meaningful summary sentences are included.

**Why price is never in embeddings**: Price changes constantly; embedding regeneration would be triggered by every price cron run. Price is a hard constraint, not a similarity dimension — two identical-experience phones at different price points should appear equally similar to a query about camera quality, regardless of their prices. Price filtering is handled by SQL pre-filter and post-filter.

### 15.6 Recency Model: India-Specific Two-Peak Behavior

**Decision**: Peak 2 (9–15 months, 0.90) > Peak 1 (6 weeks–3 months, 0.85). Silent valley (3–9 months, 0.75) between peaks. Hard exclusion > 48 months.

**Why**: India has a structurally different buying pattern than Western markets. Prices drop 30–50% at the 9–15 month mark, which is when the mass market buys. Early adopters (Peak 1, 4–5% of buyers) are served by the narrow gap between the two peaks. The silent valley is real — actual buying drops between the early adopter window and the price-drop window. The 48-month hard cutoff reflects the reality that Android phones older than 4 years have expired security patches, declining app support, and genuinely degraded hardware experience — no scoring adjustment can fix this.

### 15.7 Recommendation Flow: Context-First, Quiz-Assisted

**Decision**: Always ask user intent first. Offer quiz as an optional path. AI-driven follow-up questions (4–5 direct, 8–10 guided). Recency and support scoring in ranking layer, not pre-filter.

**Why**: More context = better recommendations. A user who describes their needs in one sentence gives more actionable signal than a rigid 5-question quiz. The quiz is the right fallback for users who don't know where to start — not a mandatory step that forces all users through an identical flow. Recency and support scoring belong in ranking (not pre-filter) because they are preference signals, not hard constraints. A 30-month-old phone with exceptional software support and low current price can legitimately be the best recommendation for a value-conscious buyer — hard-filtering by age would eliminate it incorrectly.

### 15.8 Price System: Separate Pipeline Module, Append-Only Snapshots

**Decision**: `pipeline.price_snapshots` for raw time-series, `mobile_specs.variant.price_current` for derived current price. Price module built post-MVP, before production launch.

**Why**: Raw price snapshots are high-volume, append-only audit records — they belong in `pipeline` alongside other raw/intermediate data. `price_current` on `mobile_specs.variant` is a clean derived summary, user-facing, and should live in `mobile_specs`. Append-only semantics for snapshots preserves full price history for the history graph without any extra effort. The column structure is defined now (Section 6) so the schema requires no migration when the price module is built.

### 15.9 Backend Separation: Admin vs User

**Decision**: `user_backend/` is a separate FastAPI application, deployed independently.

**Why**: Completely different auth models (private API key vs public JWT), different data access patterns (write pipeline vs read-only), different deployment requirements (private server vs public autoscaling), different consumers (human admin via Jarvis UI vs end users via Next.js). Coupling them would contaminate a private internal tool with public-facing rate limits, JWT auth middleware, and horizontal scaling configuration — and vice versa, contaminate the user-facing API with admin pipeline endpoints that should never be publicly accessible.

### 15.10 FastAPI (Python) Over Next.js API Routes

**Decision**: FastAPI for user backend.

**Why**: All AI/ML operations (KNN via pgvector, embedding generation, Gemini SDK) are Python-native. The `supabase-py` + `asyncio.to_thread()` DB access pattern is already proven in the admin backend. `StreamingResponse` with async generators handles SSE streaming cleanly. Next.js API routes would require either a Python subprocess for AI operations (adds latency and complexity) or replicating the entire embedding/KNN logic in TypeScript (no equivalent libraries, significant maintenance overhead).

---

*Document Version 2.0 — April 2026*
*Refined from v1.0 based on full architectural review.*
*Source documents: `admin_backend_architectural_report.md` (Phase L7 Final), `FRONTEND_SYSTEM_DESIGN.md` (v1.0), `Mobile_schema_SQL_queries.md`.*

*For admin backend details: `admin_backend_architectural_report.md`*
*For frontend component specs: `FRONTEND_SYSTEM_DESIGN.md`*

*Companion documents:*
*— Embedding system design and roadmap are integrated in Sections 10–11 of this document.*
*— Begin implementation with Step 1 (schema migrations) before writing any user_backend/ code.*
