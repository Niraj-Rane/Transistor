# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Project Is

**Transistor (SpecAI)** — A full-stack pipeline for scraping, extracting, curating, and serving structured mobile phone specifications (India-focused). All pipeline operations are admin-triggered, never autonomous.

Four services:
- **Admin Backend** (`Backends/admin_backend/`) — FastAPI data pipeline (scraping → extraction → enrichment → approval)
- **User Backend** (`Backends/user_backend/`) — FastAPI recommendation engine and Q&A service
- **Admin Frontend** (`Frontends/Admin_frontend/`) — Next.js UI for pipeline operations ("Jarvis")
- **User Frontend** (`Frontends/User_frontend/`) — Next.js UI for end-user phone recommendations

## Commands

### Python Backends

```bash
# Install dependencies
cd Backends/admin_backend && pip install -r requirements.txt
cd Backends/user_backend  && pip install -r requirements.txt

# Run dev servers
cd Backends/admin_backend && uvicorn app.main:app --reload --port 8000
cd Backends/user_backend  && uvicorn app.main:app --reload --port 8001

# API docs (once running)
# http://localhost:8000/docs  (admin)
# http://localhost:8001/docs  (user)
```

No test suite is currently configured for the backends.

### Next.js Frontends

Both frontends use `pnpm`. Admin runs on port 3000, User on port 3001.

```bash
cd Frontends/Admin_frontend   # or Frontends/User_frontend
pnpm install
pnpm dev          # hot-reload dev server
pnpm build        # production build
pnpm lint         # ESLint
pnpm typecheck    # tsc --noEmit
```

## Architecture

### Admin Pipeline (Three-Stage Extraction)

Data flows: **Scrape → Extract → Enrich → Human Review → Commit to production**

1. **Run A** — LangExtract spec extraction. Inputs: scraped markdown + one best transcript per phone. Outputs: `partial_json` (specs) + `evidence_json` (field attribution).
2. **Run B** — LangExtract experience extraction. Runs one call per transcript (parallel, semaphore-capped at 5). Outputs: `phone_experiences` rows.
3. **Run C / Enrichment** — Gemini-powered gap filling, conflict resolution, calculated fields.

Three validation gates protect production: (1) startup + per-extraction validation, (2) human approval queue, (3) pre-commit schema + FK checks.

### User Recommendation Funnel

`Conversation → Recommendation → Q&A`

- Funnel gathers preferences (budget, brand, use case) up to `FUNNEL_MAX_QUESTIONS` turns, then returns ranked recommendations filtered by `SIGNAL_THRESHOLD`.
- Q&A allows follow-up about selected phones; soft cap at `QA_SOFT_CAP` turns (warning), hard cap at `QA_HARD_CAP` (forced new session).

### Database Access Pattern

Admin backend: read + write access to all tables (`mobile_specs`, `pipeline`, `raw_data`, `phone_experiences`, `embeddings`, `approval_staging`).  
User backend: read-only access to `mobile_specs`, `embeddings`, and conversation tables.  
Both use Supabase (PostgreSQL) via the `postgrest` client — see `app/core/supabase_client.py` in each backend.

### Key Files

| File | Why it matters |
|---|---|
| `admin_backend/app/api/extraction.py` | ~1,900 LOC — core extraction orchestration for all three runs |
| `admin_backend/app/services/extraction_run_a.py` | Run A LangExtract spec extraction logic |
| `admin_backend/app/services/extraction_run_b.py` | Run B experience extraction (per-transcript) |
| `admin_backend/app/services/normalizer.py` | JSON field validation + FK resolution |
| `admin_backend/app/services/gemini_client.py` | Gemini API wrapper used across enrichment |
| `admin_backend/app/services/conflict_resolver.py` | Conflict resolution between extraction sources |
| `admin_backend/app/config/ecd_disambiguation.yaml` | ECD prompt rules (loaded at startup) |
| `user_backend/app/api/conversation.py` | ~455 LOC — funnel orchestration |
| `user_backend/app/core/config.py` | All tunables (signal threshold, caps, feature flags) |
| `context_files/admin_backend_architectural_report.md` | ~79KB comprehensive system design — read this first for deep context |
| `context_files/api_reference.md` | All API endpoints + auth headers |

## Environment Variables

Both backends require a `.env` file in their respective directories.

**Admin Backend** — key vars:
```
SUPABASE_URL, SUPABASE_ADMIN_KEY
GEMINI_API_KEY, GEMINI_REASONING_MODEL
FIRECRAWL_API_KEY
YOUTUBE_API_KEY
ADMIN_FRONTEND_ORIGIN=http://localhost:3000
# Optional: PROXY_ENABLED, PROXY_HOST, PROXY_PORT, PROXY_USERNAME, PROXY_PASSWORD
```

**User Backend** — key vars:
```
SUPABASE_URL, SUPABASE_USER_BACKEND_KEY
GEMINI_API_KEY, GEMINI_REASONING_MODEL
FRONTEND_ORIGIN=http://localhost:3001
# Tunables with defaults:
SIGNAL_THRESHOLD=60, BUDGET_HEADROOM=0.15
QA_SOFT_CAP=10, QA_HARD_CAP=15, FUNNEL_MAX_QUESTIONS=8
MESSAGE_MAX_LEN=2000, REPHRASE_ENABLED=true
# Optional: REDIS_URL (required if WEB_CONCURRENCY > 1)
```

## Tech Stack Summary

- **Backends:** FastAPI 0.136 + Uvicorn, Python, Pydantic v2, Supabase/postgrest, Gemini API, LangExtract, Firecrawl, slowapi (rate limiting)
- **Frontends:** Next.js 14 App Router, React 18, TypeScript 5, Tailwind CSS 3, Radix UI / shadcn-ui, Zustand (state), TanStack Query (admin only), pnpm

## In-Repo Documentation

For deeper context, `context_files/` contains design docs covering every subsystem:
- `admin_backend_architectural_report.md` — full system handoff document
- `RECOMMENDATION_ENGINE_SYSTEM_DESIGN.md`
- `EMBEDDING_PIPELINE_SYSTEM_DESIGN.md`
- `Database_migration.md` + `DB_files/` (SQL schemas)
- `api_reference.md` — endpoint reference including auth (`X-API-Key` header)
