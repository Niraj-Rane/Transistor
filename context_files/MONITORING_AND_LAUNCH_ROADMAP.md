# Transistor — Monitoring, Dashboards & Pre-Launch Roadmap

> **Purpose of this file.** A single build backlog for everything discussed but not yet built:
> the two admin monitoring dashboards, the wider admin monitoring suite, user-side monitoring,
> and the non-dashboard pre-launch work (Redis, security, dark mode, performance).
>
> **How to use it.** Pick ONE numbered item per chat. Each item lists: what it is, the data
> source, the backend surface, the frontend surface, and the "done when" bar. Items are ordered
> roughly by dependency, not priority — read the Dependency Notes at the top of each section.
>
> **Status legend:** `[ ]` not started · `[~]` partially built · `[x]` done
>
> **Ground truth already in place (do NOT rebuild):**
> - `pipeline.phone_lifecycle` — per-phone status spine, 10 authoritative + 2 derived tracks, populated by the wiring done in the lifecycle-status turn.
> - `pipeline.gemini_call_log` — table EXISTS (created earlier). Confirm columns before building the Gemini dashboard.
> - `pipeline.pipeline_runs` / `pipeline.pipeline_jobs` — both carry `phone_id`, `current_stage`, `current_step`, `status`, progress counts.
> - `admin.admins`, `admin.admin_sessions` (has `last_seen_at`, `ip_address`, `revoked_at`, `expires_at`), `admin.admin_api_keys`.
> - `pipeline.youtube_search_log`, `pipeline.spec_extraction_runs`, `pipeline.experience_extraction_runs`, `pipeline.enrichment_runs`, `pipeline.embedding_runs`, `pipeline.inference_runs` — per-stage run audit rows.
> - Frontend conventions: `adminApi<T>()` (Bearer auth, in `lib/adminApi.ts`), `@tanstack/react-query` via `QueryProvider`, `lp-scene` design system (sapphire `--lp-blue-deep` / gold `--lp-gold`, Fraunces serif via `lp-serif-bold`), nav registered in `components/admin/shared/AdminNavbar.tsx` `NAV_LINKS`.
> - Backend conventions: routers in `app/api/*.py`, registered in `app/main.py` under `_auth=[Depends(require_admin)]`; `require_leader` = level 0, `require_admin` = level 0 or 1. Repos are sync Supabase, callers wrap in `asyncio.to_thread`.

---

## SECTION A — The two dashboards you asked for first

> **Dependency note.** A1 and A2 are independent of each other. A0 (activity-log table + writer)
> must exist before A2 shows any data. If the lifecycle-status build already created
> `admin.admin_activity_log` (migration 087), `monitoring_repository.py`, `app/api/monitoring.py`,
> `lib/monitoringApi.ts`, and the two pages, then A0–A2 are largely `[~]`/`[x]` — verify against
> the "done when" bars rather than rebuilding.

### A0 — Admin activity log: schema + writer  `[ ]`
- **What:** append-only `admin.admin_activity_log` (the timeline data source for A2). No such table existed before; admin actions were scattered across `admin_field_overrides` / `admin_experience_overrides` / `admin_review_sessions`.
- **Schema (migration 087):** `activity_id` PK, `admin_id` (uuid FK → admins, nullable for system), `admin_username` (denormalised snapshot), `action_type` (text + CHECK enum of verbs), `target_kind`/`target_id`/`target_label` (denormalised so the dashboard renders without joins), `phone_id` (FK → phone_lifecycle, nullable), `metadata` jsonb, `ip_address` inet, `created_at`. Indexes on `created_at DESC`, `(admin_id, created_at)`, `(phone_id, created_at)`, `(action_type, created_at)`.
- **Writer:** `monitoring_repository.log_admin_action(...)` — never raises (swallows all errors), returns `activity_id | None`. Callers schedule it fire-and-forget via `asyncio.create_task`.
- **Wiring (do incrementally, highest-signal first):** commit, spec_approve, experience_approve, review_session_start are the minimum. Then: spec_override, conflict_resolve, staging_resolve/reset/manual, experience_edit/suppress/restore, all pipeline triggers (scrape/youtube/run_a/run_b/run_c/normalize/enrich/embed), image ingest/assign/approve/deny, phone_register, admin_create/update/deactivate, api_key_set/delete, login/logout/password_change.
- **Done when:** a commit + an approve produce two rows in `admin.admin_activity_log` with correct `phone_id`, `admin_username`, `target_label`.

### A1 — Phone Status dashboard  `[ ]`
- **What:** one row per phone, all 10+1 tracks as colored pills, plus a live-stage badge (from `pipeline_runs`) and a "last touched by" column (from the activity log).
- **Backend:** `GET /admin/monitoring/phones` (rows + live_stage + last_action), `/phones/counts` (per-track value tallies for the summary strip), `/phones/brands` (filter dropdown). Any admin.
- **Frontend:** `/admin/monitoring/phones` page — filter by brand + model search, summary strip for review/commit/embedding/images, dense grid with sticky first column, auto-refresh 15s. Shared `StatusPill`/`StatusDot` component maps track VALUE→color (green terminal-good, blue in-flight, amber blocked, red failed, grey neutral).
- **Done when:** grid renders every phone with correct pills; a phone mid-Run-A shows a live blue pulsing badge; filters work.

### A2 — Admin Action History dashboard  `[ ]`
- **What:** the activity timeline + "online now" strip + 24h summary cards (by action, by admin). Field-Marshal-only (level 0).
- **Backend:** `GET /admin/monitoring/activity` (filter + cursor paginate via `before`), `/activity/summary?since=`, `/online?stale_minutes=` (derived from `admin_sessions`, no new heartbeat needed). All `require_leader`.
- **Frontend:** `/admin/monitoring/activity` page — action-type filter, infinite scroll, online-admins pills (green dot + last-seen), summary cards. Auto-refresh 20s.
- **Done when:** timeline shows the rows A0 writes; online strip lists an admin who is currently logged in; leader-only gate returns 403 for a level-1 admin.

---

## SECTION B — Wider admin monitoring suite

> **Dependency note.** B1 (phone_lifecycle backfill) should come early — it makes A1 show ALL
> phones, not just ones touched since the wiring. B2 (Gemini dashboard) depends on confirming
> `gemini_call_log` columns. B3–B9 are independent; build in any order.

### B1 — phone_lifecycle backfill from url_registry  `[ ]`
- **What:** most phones in `url_registry` predate `phone_lifecycle`. Backfill a lifecycle row per distinct registry phone, deriving each track's current value from existing audit tables (scrape from `url_registry.status`, run_a/b from extraction-run tables, review from `final_merged_json` gates, commit from `db_commit_runs`, embedding from `phone_embeddings`, etc.).
- **Why it matters:** without this, the Phone Status dashboard only shows phones touched after the wiring went live. This makes it show the whole catalog truthfully.
- **Approach:** one migration or a one-shot admin endpoint. `resolve_or_create_phone` per registry phone, then a per-track derivation query. The two committed phones (145, 872) were already hand-backfilled — generalise that logic.
- **Done when:** `SELECT count(*) FROM phone_lifecycle` ≈ distinct phones in `url_registry`, and spot-checked phones show plausible track values.

### B2 — Gemini usage dashboard  `[ ]`
- **What:** the big one. Per-call log view + aggregate charts: RPM, TPM, latency (p50/p95/p99), retry counts, input/output token consumption, and cost (₹). Reads `pipeline.gemini_call_log`.
- **PRE-WORK:** `SELECT column_name FROM information_schema.columns WHERE table_schema='pipeline' AND table_name='gemini_call_log'`. The A0-corrected instrumentation design (from earlier notes) captures `usage_metadata` token counts on 2xx and parses `QuotaFailure.violations[]` + `RetryInfo.retryDelay` on 429s — confirm the table actually has: model, endpoint, input_tokens, output_tokens, latency_ms, http_status, retry_count/attempt, error_class, created_at. If instrumentation isn't fully wired into `_retry_with_backoff` yet, that's a prerequisite sub-task (A0–A3 governor/instrumentation gap from the infra roadmap).
- **Cost model:** per-model ₹ rates (input vs output token pricing differ; grounded queries have a flat ₹2.94 already used in enrichment). Store rates in a small config/lookup so they're editable.
- **Backend:** `GET /admin/monitoring/gemini/calls` (paginated log), `/gemini/metrics?window=` (time-bucketed RPM/TPM/latency/cost), `/gemini/summary` (today's totals). Leader-only.
- **Frontend:** `/admin/monitoring/gemini` — headline cards (calls today, tokens today, ₹ today, retry rate), time-series charts (recharts is available), a filterable call log table. Interleave: this is the page most worth polishing.
- **Done when:** a real Run A fires and shows up as a call with token counts, latency, and a computed ₹ cost; charts bucket correctly over a 24h window.

### B3 — Per-key YouTube Data API dashboard  `[ ]`
- **What:** per-API-key daily unit consumption, remaining budget, exhausted-until reset time, usable/parked status. Data from `youtube_key_manager` (in-memory `status_snapshot()`, already exposed at `GET /admin/youtube/key-pool`) plus `pipeline.youtube_search_log` for historical spend.
- **Backend:** extend/wrap the existing key-pool endpoint + add historical spend aggregation from the search log. Leader-only.
- **Frontend:** `/admin/monitoring/youtube-keys` — one card per key (last-4 suffix only, never the key), unit gauge, reset countdown, 7-day spend sparkline.
- **Done when:** each configured key shows its live remaining daily units and a spend history.

### B4 — Proxy usage dashboard  `[ ]`
- **What:** residential-proxy usage for transcript fetching — requests, success/failure rate, sticky-session reuse, bandwidth if available.
- **PRE-WORK:** check whether proxy usage is logged anywhere. If not, this needs a small `pipeline.proxy_usage_log` table + writes from `youtube_transcript_client.py` first.
- **Done when:** transcript batches show proxy request counts and failure rates.

### B5 — Full pipeline trigger attribution (whole-pipeline, not per-admin)  `[ ]`
- **What:** for each pipeline RUN (a phone going through scrape→…→embed), show what triggered it, when, current stage, elapsed time, and outcome — a run-centric view distinct from A1's phone-centric grid. Data from `pipeline_runs` + `pipeline_jobs`.
- **Frontend:** `/admin/monitoring/runs` — a list of recent/active runs with a progress bar per run, drill-in to the per-stage timeline.
- **Done when:** an in-flight pipeline shows a live run row advancing through stages.

### B6 — Per-phone current stage (live)  `[~]`
- **What:** the live-stage badge in A1 already covers the grid view. This item is the DEEPER per-phone drill-in: click a phone → see its full stage-by-stage timeline with timestamps, durations, retry counts, and any error summaries. Data from `pipeline_runs` (per-stage run-ids: `spec_extraction_run_id`, `normalization_run_id`, `enrichment_run_id`) joined to each stage's audit table.
- **Done when:** clicking a phone opens a timeline showing when each stage started/finished and how long it took.

### B7 — Admin online status  `[~]`
- **What:** already delivered as the "online now" strip in A2 (derived from `admin_sessions.last_seen_at`). Promote to a reusable presence indicator (e.g. a green dot next to admin names anywhere they appear, plus a "last active" tooltip). Optional: a lightweight WebSocket/SSE heartbeat if 20s polling feels stale.
- **Done when:** presence is visible beyond the A2 strip; last-active is accurate to within the poll window.

### B8 — Alerting / thresholds  `[ ]`
- **What:** configurable thresholds that fire a visible alert (and optionally email/Slack) — e.g. Gemini daily ₹ over budget, YouTube key exhausted, error rate spike, a phone stuck in `running` > N minutes, RPM approaching the governor cap.
- **Backend:** a `admin.alert_rules` table + an evaluator (cron/background task) writing to `admin.alert_events`; or evaluate on-read for a v1.
- **Frontend:** an alerts bell in the navbar + `/admin/monitoring/alerts` config page. Leader-only for config.
- **Done when:** crossing a threshold produces a visible alert; rules are editable.

### B9 — Throughput over time / historical trends  `[ ]`
- **What:** phones committed per day/week, avg time-per-stage over time, Gemini cost trend, extraction success-rate trend. Aggregate reads over the run/audit tables, time-bucketed.
- **Frontend:** `/admin/monitoring/trends` — a few well-chosen line/bar charts. Consider a nightly materialised rollup table if live aggregation gets slow.
- **Done when:** trends render over a selectable window (7d/30d/90d).

---

## SECTION C — Rate limiting everywhere (admin + user)  `[~]`

> **Dependency note.** The Gemini governor (RPM+TPM dual-bucket) and YouTube daily-unit governor
> already exist in `rate_governor.py` (A3 from the infra roadmap) and are wired into
> `_retry_with_backoff`. Extraction endpoints already use `slowapi` `@limiter.limit()`.
> This section is about COMPLETING coverage and adding the Redis-backed layers.

### C1 — Redis foundation (shared)  `[ ]`
- **What:** stand up Redis (managed or self-hosted), a shared async client, and connection config in `app/core/config.py`. This is the substrate for C2, C3, and D-side rate limiting + caching.
- **Done when:** backend connects to Redis on startup with a health check; a smoke-test set/get works.

### C2 — Redis-backed rate limiting (admin side)  `[ ]`
- **What:** move `slowapi` limits from in-memory to Redis (survives restarts, correct under multiple workers), and extend coverage to ALL mutating admin endpoints, not just extraction. Per-admin and per-endpoint limits.
- **Done when:** limits enforced across a restart and across workers; every write endpoint has a sane limit.

### C3 — Redis rate limiting + governor + caches (user side)  `[ ]`
- **What:** the user-facing backend needs: per-IP / per-user request rate limiting; the Gemini governor shared with admin (so both sides respect one RPM/TPM budget); a scrape/result cache with soft-lock (dedupe concurrent identical work); and a semantic result cache for recommendation queries.
- **Sub-items:** (a) rate limiter, (b) shared governor, (c) scrape-cache with soft-lock, (d) semantic result cache.
- **Done when:** a burst of identical user queries hits the cache/soft-lock instead of N Gemini calls; user rate limits return 429 cleanly.

---

## SECTION D — User-side monitoring

> **Dependency note.** Requires the user backend + user auth to exist. Most of these need new
> logging tables written from the user backend before a dashboard can read them.

### D1 — Website traffic  `[ ]`
- **What:** page views, unique visitors, top pages, referrers, sessions. Decide: self-hosted (a `user.page_views` table + middleware) vs. a privacy-friendly analytics tool (Plausible/Umami). Self-host keeps data in Supabase and avoids a third party.
- **Done when:** a traffic overview renders for a selectable window.

### D2 — Daily signups  `[ ]`
- **What:** new user registrations per day, activation funnel (signed up → first query → returning). Reads the user table's `created_at` + activity.
- **Done when:** a signups chart + basic funnel render.

### D3 — System health  `[ ]`
- **What:** uptime, error rates (4xx/5xx), latency of user endpoints, DB connection health, background-worker liveness, Redis health. A status page for the whole system (admin + user backends).
- **Done when:** a single health page shows green/red per subsystem with latency and error-rate numbers.

### D4 — Per-user monitoring  `[ ]`
- **What:** drill into a single user — their queries, sessions, token usage, recommendations served, last active. Leader-only (privacy-sensitive).
- **Done when:** searching a user shows their activity summary.

### D5 — User activity logs  `[ ]`
- **What:** the user-side analogue of A0 — an append-only `user.user_activity_log` written from the user backend (queries run, recommendations viewed, profile changes). Powers D4 and abuse detection.
- **Done when:** a user query produces an activity row; D4 reads from it.

### D6 — User token usage  `[ ]`
- **What:** per-user Gemini token consumption (query embeddings + any chat/recommendation LLM calls), for cost attribution and abuse detection. Shares the Gemini instrumentation from B2 but tagged with `user_id`.
- **Done when:** per-user token totals render; a heavy user is identifiable.

---

## SECTION E — Non-dashboard pre-launch features

> **Dependency note.** E4 (user-side Gemini security) is the single most important pre-launch item —
> do it before any public exposure. E1–E3 are independent.

### E1 — Dark mode  `[ ]`
- **What:** dark theme for Jarvis (admin) and the user site. The `lp-scene` system already uses CSS variables (`--color-bg-*`, `--color-text-*`, `--lp-*`) — add a `[data-theme="dark"]` variable set and a toggle (persisted to `localStorage`, respecting `prefers-color-scheme`).
- **Done when:** toggling flips the whole UI cleanly with no hardcoded-color leaks; preference persists.

### E2 — Performance increases  `[ ]`
- **What:** a pass over both frontends and backends. Frontend: code-splitting, lazy-loading heavy Jarvis panels, memoising expensive renders, image optimisation, bundle analysis. Backend: N+1 query elimination, response caching (ties to Redis, C1), DB index review, connection pooling, moving heavy aggregations to materialised views. User site: CDN, SSR/ISR where it helps, Core Web Vitals.
- **Done when:** measured improvement (Lighthouse on user pages; p95 latency on hot endpoints; bundle size).

### E3 — Security checks (admin + user side, general)  `[ ]`
- **What:** a hardening pass. RLS on all `pipeline`/`admin` tables (roadmap item B2 flagged RLS is currently DISABLED — this is a real gap). Input validation/sanitisation everywhere. CSRF/CORS review. Secrets management (no keys in code/env leaks). SQL-injection review (parameterised everywhere). Rate limiting (Section C). Auth session hardening (already argon2id + JWT + server-side session revocation — audit it). Dependency vulnerability scan. Security headers (CSP, HSTS, etc.).
- **Done when:** a written checklist is fully ticked; RLS enabled and tested; a basic pentest/lint (e.g. `bandit`, `npm audit`, headers scan) passes.

### E4 — User-side Gemini API security  `[ ~ CRITICAL ~ ]`  `[ ]`
- **What:** the user site calls Gemini (query embeddings, recommendations, any chat). This is the highest-risk surface: prompt injection, key exposure, cost-abuse (a malicious user driving your ₹ bill), jailbreaks, and data exfiltration via the model.
- **Must-haves before launch:** (a) the Gemini key NEVER reaches the client — all calls server-side only; (b) strict per-user + per-IP rate limits and token caps (ties to C3/D6); (c) input sanitisation + prompt-injection defenses on user-supplied query text; (d) output filtering; (e) a hard daily ₹ ceiling with auto-cutoff (ties to B8 alerting); (f) abuse detection (D5/D6) with auto-throttle/ban; (g) separate, least-privilege key for the user side vs. admin side.
- **Done when:** a red-team attempt (injection, key-fishing, cost-bomb) is blocked; per-user token cap enforced; daily ₹ ceiling cuts off cleanly.

---

## SECTION F — Deferred cleanups carried over from the lifecycle-status build

These are small and were explicitly deferred. Knock them out whenever convenient.

- `[ ]` **F1** — `embedding_status='stale'` on re-embed enqueue. Currently the re-embed path goes straight `pending`→`running`; set `stale` when a re-embed is queued (in `enqueue_or_first_embed`, existing-row branch) so the dashboard distinguishes "queued to refresh" from "never embedded".
- `[ ]` **F2** — Remove the dead `experience_entries_reviewed=TRUE` write from `approval.py` `experiences/approve` + the repo `approve_experiences` signature (the removed 5th gate). Dead but harmless; cleanup touches the repo signature.
- `[ ]` **F3** — Wire real `working_admin_id` (uuid) in `start_review_session` once the endpoint reads `admin_id` from the JWT instead of the `X-Admin-User` username header. Currently `in_review` is set without stamping the admin.
- `[x]` **F4** — Migrations 086 (review_status trigger) and 087 (activity log) written to disk. *(If not yet on disk, do this.)*
- `[ ]` **F5** — Runtime test the whole status mechanism: boot `uvicorn app.main:app --reload`, run one phone through a stage, confirm `phone_lifecycle` updates. Send any import/traceback errors. **This is the gate before trusting any of the status data the dashboards display.**

---

## Suggested build order (one item per chat)

1. **F5** — runtime-test the status wiring (nothing downstream is trustworthy until this passes).
2. **A0** → **A1** → **A2** — the two dashboards you asked for.
3. **B1** — backfill so A1 shows the whole catalog.
4. **C1** — Redis foundation (unblocks C2, C3, E2 caching).
5. **B2** — Gemini dashboard (confirm `gemini_call_log` columns first).
6. **E4** — user-side Gemini security (before any public exposure).
7. Everything else (B3–B9, C2–C3, D1–D6, E1–E3, F1–F3) in any order as needed.

---

*Generated from the monitoring/pre-launch planning discussion. Each item is sized to be a
self-contained chat. Start a new chat, name the item (e.g. "build B2 — Gemini dashboard"),
and paste the relevant sub-section.*
