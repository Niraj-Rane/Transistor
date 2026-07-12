# Transistor — Prototype → Product Launch Roadmap

**Owner:** Sanket (solo dev)
**Stack:** FastAPI (admin backend) · Next.js (admin "Jarvis" + user frontend) · Supabase (Postgres) · Gemini · YouTube Data API
**Doc created:** 2026-07-04
**Purpose:** One sequenced, opinionated plan from "working prototype" to "publicly launched product," covering the Gemini/pipeline problem first, then admin-side hardening, then the entire user-facing launch surface. Ordered by leverage-per-effort. Nothing here requires you to do everything — it's a menu with a recommended order and a clear "minimum to launch" line drawn near the end.

---

## How to read this document

Each item has a **Priority** tag:

- **P0 — Launch blocker.** The product should not go public without it.
- **P1 — Launch-week.** Do it right before or immediately after launch.
- **P2 — Fast follow.** Weeks 1–8 after launch.
- **P3 — Scale-driven.** Only when real usage forces it. Building it early is waste.

And an **Effort** tag: S (< 1 day), M (1–3 days), L (1–2 weeks), XL (multi-week).

A running principle throughout: **you are one person.** Every "add infra" decision is also an "add operational burden" decision. The plan deliberately prefers managed/free-tier/DB-native solutions over new moving parts until scale genuinely forces the upgrade. Where I recommend deferring something, that's not an oversight — it's the point.

---

# PART A — The Gemini / Pipeline Problem (admin side)

This is your most acute current pain, so it goes first. The full phased plan lives in your infra roadmap (already in memory); this section captures the decisions and adds the pieces specific to *quality* and *cost*, not just rate-limiting.

## A0. Instrument before optimizing — P0, Effort S

**Correction (verified 2026-07):** the original version of this step assumed the Gemini Developer API returns `x-ratelimit-*` response headers on every call. It doesn't. Confirmed against current sources: `generativelanguage.googleapis.com` (which is what `gemini_client.py` calls via `genai.Client(api_key=...)`, not Vertex) does **not** populate rate-limit headers on 2xx responses — this is a known, still-open gap versus providers like OpenAI. Building A0 as originally written would silently log `None` forever and give false confidence that instrumentation is "done." Corrected design below.

You have been tuning caps and semaphores by watching failures. That's guessing. Here's what Google actually gives you, and the design that uses it:

1. **On every call, capture `usage_metadata`.** The SDK reliably returns `response.usage_metadata.prompt_token_count` / `.candidates_token_count` on success — this already exists and is real, just not centralized. (Run B Stage 1 already writes it to `experience_extraction_runs`; nowhere else does.)
2. **On 429s, parse the structured error body, not headers.** Google returns `QuotaFailure.violations[]` — each with `quotaMetric`, `quotaId`, `quotaDimensions.model` — plus a separate `RetryInfo.retryDelay`. This tells you *which* limit (RPM/TPM/RPD) and for *which model*, which is strictly more useful than a bare countdown header would have been. The SDK's `errors.APIError` exposes `.code`/`.message`/`.details` as real attributes.
3. **Centralize all of this inside `_retry_with_backoff`** — every call site (`call_gemini_json`, `call_gemini_grounded`, the translation retry helper) already funnels through this one function, so it's the natural single choke point. Capture per attempt: model, label, latency, outcome (success/rate_limit/transient/non_retryable), tokens on success, `error.code` + best-effort parsed `quotaMetric` on failure. **Log the raw `error.details` shape at DEBUG on the first real 429** before locking the parser — the exact nesting isn't fully pinned down in Google's docs and is worth confirming against one live error first.
4. **Persist to a small table, not an in-memory dict.** A module-level counter resets every backend restart — and this project restarts often during active dev — so it can never accumulate "usage shape over a day," which is the actual deliverable. A `pipeline.gemini_call_log` table (called_at, model, label, latency_ms, outcome, prompt_tokens, output_tokens, error_code, quota_metric, retry_delay_s) costs almost nothing to write (fire-and-forget `asyncio.create_task`, same pattern the existing `_track()` helper uses) and doubles as the dataset for checking whether A3's governor later actually helped.
5. **YouTube side needs zero new infra.** `pipeline.youtube_search_log.channels_searched` already gives today's unit spend (`sum(channels_searched) * ~101`) with one query against a table you have — and it's the same query A1's freshness guard needs, so this step isn't wasted once you build A1.
6. **One diagnostics endpoint** (`GET /admin/diagnostics/usage`) aggregating both: Gemini calls/min per model over the last hour, today's YouTube unit estimate. Turns "learn your usage shape" into something you look at instead of grep.

**Deliverable:** you learn your real usage shape, durably (survives restarts). Everything below is validated against it.

**Why first:** every subsequent phase's "did it help?" question is unanswerable without this, and it's still Effort S — one migration, ~60–80 lines added to the already-shared `_retry_with_backoff`, one small repository file, one endpoint. No governor, no queue — purely observational, as intended.

## A1. YouTube search caching — P0, Effort S–M

Your single biggest quota bleed and easiest win. Each `run_youtube_search` spends ~100 units × active channels; at ~16 channels that's ~1,600 units/phone, exhausting 10K/day in ~6 phones — and re-searching the same phone re-spends all of it.

**Fix:** a freshness guard. Before calling `search.list`, check `youtube_search_log` for a successful search of this `url_registry_id` within the last N days (start at 30). If found, skip the API entirely and serve the existing `youtube_video_url_registry` rows. Add `force_refresh: bool = False` to the endpoint for the rare manual cache-bust.

This pairs naturally with your existing **YouTube key-rotation pool** (already built): rotation extends your daily ceiling across keys; caching stops you from spending against it on re-runs. Together they roughly multiply daily phone throughput by your current re-search frequency. No new infra — it's a read against a table you already have.

## A2. Get the pipeline off the HTTP request path — P1, Effort L

This is the structural fix that actually answers *"how does this behave with multiple admins?"* Today the work runs inside the HTTP request: the admin clicks, dozens of Gemini/YouTube calls fire synchronously while the connection hangs. One admin saturates the project because there's no queue — concurrent work is concurrent bursts.

**Do it with the database as the queue — you add nothing:**

- Create a `pipeline.pipeline_jobs` table: `(job_id, job_type, payload jsonb, status, priority, attempts, worker_id, created_at, started_at, finished_at, error)`. It slots next to your existing `pipeline_runs` status tracking.
- Endpoints like `fetch-transcripts-for-model` and Run B stop doing the work; they insert a job row and return instantly.
- A worker loop polls with `SELECT ... FOR UPDATE SKIP LOCKED` (Postgres's built-in safe job-claiming), processing one job (or a small fixed number) at a time.

**The property that matters:** because a *bounded pool of workers* drains the queue, total concurrency against Gemini/YouTube is capped by **worker count, not admin count.** Ten admins clicking becomes ten rows processed at a controlled rate. This is what makes the system multi-admin-safe, and it removes your `--workers 1` lock-in because job/progress state now lives in the DB, not in the in-memory `_yt_progress`/`_commit_progress` dicts.

`SKIP LOCKED` is a well-established pattern that's genuinely fine to moderate scale; you won't outgrow it until real user-facing volume.

**Migration note:** your commit/embedding progress trackers (`_commit_progress`, `embed_progress`) currently rely on single-process memory. When you move to the queue + multiple workers, those must move to the DB (a `progress` column on the job row) or they'll report blanks. Flag this during the port.

## A3. Single in-process rate governor — P1, Effort M

With workers as the concurrency cap, add a process-wide limiter so workers self-pace to your *real* RPM/TPM (from A0). One process → an in-process async token-bucket is enough; no Redis yet.

- One `GeminiGovernor` (RPM bucket + TPM bucket, rolling-window refill).
- One `YouTubeGovernor` (daily unit budget, aware of the key pool).
- Every call in `gemini_client.py`, `translation_service.py`, and the enrichment path acquires from the governor before firing.

This **replaces** the scattered `_RUN_B_SEMAPHORE`, `_search_semaphore`, `_TRANSCRIPT_CONCURRENCY` with one authority that sees the whole budget. Set buckets to ~80% of your AI Studio limits for headroom. Now the queue caps *how much* runs and the governor paces *how fast* it hits the APIs — once in, you can safely raise the transcript cap back to 14 and shorten the defensive backoff, because you're no longer fighting self-inflicted bursts.

## A4. Gemini Batch API for bulk catalog population — P2, Effort M

When you bulk-populate the catalog, do **not** push hundreds of phones through the real-time endpoint — it competes directly with live admin work for the same RPM. Route bulk Run A / Run B through Gemini's **Batch API**: asynchronous, ~half the cost, and drawn from a separate enqueued-token pool. Live admin work keeps its RPM; backfill runs underneath without collision. This directly serves your database-population launch goal.

## A5. Redis — P3, only when >1 process

You need Redis the moment you run more than one worker/API process, because the in-process governor no longer sees global usage and you're back to the coordination gap. At that point: move the token buckets to Redis (atomic `INCR`/`EXPIRE`, or a small Lua token-bucket), so every process shares one budget view. Optionally graduate the job queue from `SKIP LOCKED` to **Arq** (async-native, Redis-backed, fits FastAPI better than Celery). **Do not stand up Redis on day one** — A1–A3 buy correct single-process multi-admin behavior; Redis is purely the horizontal-scale unlock.

## A6. Pipeline quality refinements — P2, Effort M (ongoing)

Distinct from throughput — these reduce re-runs, which is itself a quota win:

- **Model routing is already sound** (Run A on `gemini-3.1-flash-lite` for grounding, Run B/enrichment on `2.5-flash-lite`). Keep the per-run decoupling; revisit only when a cheaper model demonstrably grounds on flagship payloads.
- **Truncation ceiling:** you already detect `finish_reason=MAX_TOKENS` in `call_gemini_json`. Make Run B Stage 2 adaptively split its input when it trips, rather than failing — turns a hard failure into a slower success.
- **Embedding content-hash short-circuit** is already in place; ensure the re-embed-on-recommit path (just wired) benefits from it so no-op recommits cost nothing.
- **Deferred TODO (from memory):** the generalized lookup-alias path in the staging resolver — register a mapped value as a *table-wide* alias so other phones with the same variant auto-match instead of re-staging. This is a quality-of-life + throughput win once you're populating in bulk.

---

# PART B — Admin-side hardening (Jarvis + backend)

## B1. Backend auth for the admin surface — P0, Effort M

Right now the admin backend is effectively trusted-network. Before anything user-facing exists on the same infra, the admin API needs real authentication:

- Use **Supabase Auth** for admin accounts (you already run Supabase). Gate every admin route behind a verified JWT with an `admin` role claim; enforce it in a FastAPI dependency.
- Keep the admin frontend on a **separate subdomain** (`admin.transistor...`) so you can firewall it (Cloudflare Access / IP allowlist) independently of the public site.
- **Never** expose the service-role key to any browser. All privileged Supabase access stays server-side in the FastAPI layer.

## B2. Row-Level Security posture — P0, Effort M

Supabase tables are reachable via PostgREST with the anon key if RLS is off. Decision to make explicit and enforce:

- The **user-facing** frontend should read phone data through **your FastAPI backend**, not directly via the Supabase anon client — so you control the query surface, caching, and rate limits.
- Turn **RLS on** for every table and write explicit policies. Public read only where you intend it (e.g. a `catalog.phone_spec_blobs` read policy), everything else server-only. Assume anything reachable by the anon key *will* be scraped.
- The `mobile_specs`, `pipeline`, `embeddings` schemas should have **no** anon access at all.

## B3. Error-surfacing system — DONE (baseline)

Your classified error-card system across all Jarvis surfaces is built (`apiError.ts`, `errorStore.ts`, `ErrorPanel.tsx`, global `adminApi.ts` guard). Remaining: run `npm run typecheck` in `Admin_frontend` once (you'll do this locally — I can't reach `D:\` from bash), and keep the catalog in sync as you add backend error classes.

## B4. Admin UI features still worth adding — P1–P2

- **Products page** (already flagged as the deletion surface for committed phones): the one place a committed phone's `model_id` can be retired. This closes the identity-lifecycle loop the commit system deliberately left to "a future Products page."
- **Embedding review tab** stays useful even with auto-re-embed on recommit: show "specs changed since last embed" and the assembled document preview for spot-checks.
- **Job queue dashboard** (once A2 lands): show `pipeline_jobs` by status/worker, with retry/cancel. This is your operational cockpit for the whole pipeline.

---

# PART C — User-facing product (the launch surface)

This is the bulk of "prototype → product." Grouped by concern, each ordered internally.

## C1. Authentication (user accounts) — P1, Effort M

- **Use Supabase Auth.** You already run it; it gives you email/password, OAuth (Google is the one Indian users will expect), magic links, session management, and JWTs that your FastAPI backend can verify with one dependency. Building your own is not worth it.
- **Decide what actually needs an account.** For a phone-recommendation/comparison site, most value (browsing, comparing, AI query) can be **anonymous**. Reserve accounts for: saving comparisons, chat history, subscription/donation status. Gating browsing behind login kills top-of-funnel — don't.
- **Password reset, email verification, rate-limited login** all come from Supabase Auth out of the box. Turn on email verification before launch.

## C2. AI chat — history, storage, caching, performance — P1, Effort L

Your recommendation engine already streams SSE (`/recommend/stream` with `cards` + `explain_*` frames) and has a user-side Qbit. To make it a real product feature:

### C2a. Chat history (DB storage) — P1
- Tables in the `user` schema: `chat_sessions (session_id, user_id, created_at, title)` and `chat_messages (message_id, session_id, role, content, created_at, token_count, model)`. Store the structured recommendation payload (cards) alongside the text so you can re-render a past session without re-running the model.
- **Anonymous users:** keep history client-side (localStorage) or in a short-lived server session keyed by an anon cookie; only persist to the DB once they have an account. This avoids a login wall while still offering "your recent chats" to signed-in users.

### C2b. AI chat caching — P1
Two layers, both high-ROI:
- **Semantic/result cache:** many users ask near-identical things ("best camera phone under 30k"). Cache the *parsed query → recommendation set* keyed by a normalized query signature (you already have `parse_open_query` slot extraction — hash the slot set). Serve cached cards instantly, only calling the model for the explanation layer if needed. This is your biggest AI-cost lever on the user side.
- **Embedding query cache:** identical/near-identical query strings reuse the query embedding. You already use `RETRIEVAL_QUERY` asymmetry; cache the query-vector by string hash.

### C2c. AI chat performance — P1
- You already stream (SSE) — keep that; perceived latency is dominated by time-to-first-token, and streaming wins there.
- **Precompute** what you can: the phone `phone_spec_blobs` are already baked at commit; make sure the explanation layer reads blobs, never re-assembles.
- **Cap and paginate** result sets server-side; don't stream 40 cards when 8 answer the question.

### C2d. AI API security (this is the big one) — P0
The public AI endpoint is your most abusable, most expensive surface. Before launch:
- **Never call Gemini from the browser.** All AI calls go through your FastAPI backend, which holds the key. (You already do this — keep it inviolable.)
- **Per-IP and per-account rate limits** specifically on the AI route (see C3), stricter than the rest of the site. A single scripted client can otherwise burn your entire Gemini budget in minutes.
- **Input caps:** max query length, max messages/minute, max tokens/request. Reject early, cheaply.
- **Abuse detection:** log per-IP AI spend; alert when one identity exceeds a daily ceiling. Consider a soft cap (e.g. N free AI queries/day for anon users, more for signed-in) — this doubles as a signup incentive.

## C3. Rate limiting (whole backend) — P0, Effort M

- **Two tiers:** a generous global limit on read/browse routes, a strict limit on the AI route and any write route.
- **Implementation:** start with `slowapi` (FastAPI-native, in-memory) for a single process. When you go multi-process (Part A5 / containerization), move the limiter store to Redis so limits are global. **Cloudflare rate-limiting rules** (below) sit in front as a coarse first line — cheap and offloads obvious floods before they reach your app.
- **Key by** account when authenticated, IP when not. Expect shared-IP false positives on Indian mobile networks (CGNAT) — keep anon limits lenient enough not to punish legitimate users, and lean on account-based limits for the strict AI ceiling.

## C4. Backend & frontend security — P0, Effort M

- **Secrets:** all keys server-side, in environment variables, never in the Next.js client bundle. Audit `NEXT_PUBLIC_*` vars — anything with that prefix ships to the browser.
- **CORS:** lock the FastAPI CORS allowlist to your actual domains.
- **Security headers:** CSP, HSTS, X-Frame-Options, Referrer-Policy on the frontend (Next.js middleware or Cloudflare Transform Rules).
- **Input validation:** you already use Pydantic on the backend — keep every public endpoint strictly typed and validated.
- **Dependency hygiene:** enable Dependabot/`npm audit` and `pip-audit` in CI. The npm supply-chain attacks referenced in current security news make this non-optional.
- **SQL:** you use PostgREST/Supabase client and parameterized RPCs — no raw string SQL on user input. Keep it that way.

## C5. CDN, DDoS shielding, load balancing — P0 (CDN/DDoS) / P3 (LB), Effort S

**Put Cloudflare in front of everything. Free tier, day one.** Current (2026) reality: the Cloudflare **Free plan** gives unmetered CDN bandwidth, always-on L3/4 DDoS mitigation, universal SSL, and a baseline WAF — genuinely enough for a small/solo project, with documented cases of free-tier sites absorbing very large attacks. Concretely:

- **Proxy your domain** through Cloudflare (orange-cloud). This alone gives you DDoS absorption, edge SSL, and global caching of static assets.
- **Cache** static/Next.js assets at the edge; set cache rules so the HTML/API stay dynamic but JS/CSS/images are edge-served.
- **WAF + rate-limiting rules** at the edge as the coarse first line in front of your app-level limits (C3).
- **Upgrade to Pro ($20/mo) only when** you actually need enhanced WAF rules or image optimization — not before. Bot management needs Business ($200/mo); you're nowhere near needing it.
- **Load balancing (P3):** you do not need app-level LB as a solo project on one origin. When you eventually run multiple backend instances, Cloudflare Load Balancing or your host's built-in LB covers it. Building this now is waste.

**Note on Cloudflare's AUP:** the free/standard CDN is for web content, not wholesale video/large-file delivery. Your phone images are fine; if you ever host lots of video, use R2/Images/Stream.

## C6. SEO, indexing, and discoverability — P0, Effort M

For a phone-comparison site, **organic search is your primary growth channel** — this is not optional polish, it's the business.

- **SSR/SSG the catalog.** Every phone page and comparison page must be server-rendered with real content in the initial HTML (Next.js App Router: static-generate phone pages, revalidate on recommit). Client-only rendering is invisible to crawlers and fatal here.
- **Structured data:** emit `Product` schema.org JSON-LD on phone pages (name, brand, specs, price, aggregateRating if/when you have reviews). This drives rich results.
- **`sitemap.xml`** (generated from committed phones, regenerated on commit/nightly) and **`robots.txt`**. Submit to Google Search Console before launch.
- **Canonical URLs, clean slugs** (`/phones/samsung-galaxy-s25-ultra`), unique `<title>`/`<meta description>` per page.
- **Core Web Vitals:** SSR + Cloudflare edge caching + image optimization (below) covers most of it. Google ranks on this.
- **Comparison pages are your SEO goldmine** — "X vs Y" is exactly what people search. Generate them for popular pairs and make them statically indexable.

## C7. Performance — lazy loading, images, bundle — P1, Effort M

- **Image optimization:** phone images are your heaviest asset. Use Next.js `<Image>` (automatic resize/format/lazy-load) served through Cloudflare. Serve WebP/AVIF.
- **Lazy-load** below-the-fold content, heavy comparison tables, and the AI chat widget (don't ship its JS until the user opens it).
- **Code-split** by route; keep the initial bundle lean. Audit with `next build` output.
- **Blob-first reads:** the user product page reads `phone_spec_blobs` (O(1), baked at commit) — never assemble specs on request. This is already your design; enforce it.

## C8. Phone image ingestion pipeline (HITL media system) — P1, Effort L

A separate, self-contained subsystem for sourcing, normalizing, and serving primary phone images, with a human-in-the-loop review gate. This is the design worked out with Gemini (schema, `rembg` normalization, Bunny CDN) plus the corrections below. It runs **alongside** the spec pipeline, not inside it — different compute profile (image ML), different storage (CDN not Postgres), so keep it decoupled.

### C8a. Architecture (approved)
- **Three-tier schema:** `Phones` (immutable hardware, one row per model) → `Phone_Variants` (colorway: `color_name`, `color_hex`, `slug`) → `Variant_Images` (`variant_id` FK, `angle` ENUM, `file_name`, `status`). This cleanly separates specs from colorways from asset endpoints. Map `Phones.id` to your existing `mobile_specs` `model_id` so the image system references the real phone, not a duplicate.
- **Compute:** `rembg` (U2-Net / ONNX) containerized with Docker, deployed serverless (Cloud Run / Lambda). The main backend hands off `(source_url, phone_slug, variant_slug, angle)` over an authenticated internal link; the container does the image work and pushes to CDN. This isolates the memory-heavy ML off your web server and keeps CDN keys server-side.
- **Sourcing:** Google Image Search (Serper.dev / SerpApi) with a strict query builder (`"{brand} {model}" "{color}" "press render" OR "official" {angle}`), returning a top-5 grid the admin picks from — a controlled quality gate, not blind automation.
- **Storage/CDN:** Bunny Edge Storage + pull zone, deterministic slug pathing `/{phone_slug}/{variant_slug}/{angle}.webp`, WebP q85 converted in-memory (no temp files), direct authenticated PUT.

### C8b. Decisions that are right — keep as-is
- **`rembg` alpha masking over Sobel/Prewitt edge kernels.** The edge-scan idea is cheap but fails on low-contrast cases (silver frame on white background, studio reflections on curved glass) — it scans past the true edge into the screen. Semantic foreground/background masking sidesteps this entirely; `getbbox()` on the binary alpha mask crops perfectly regardless of lighting, wallpaper, dropshadow, or watermark.
- **Baking `u2net.onnx` (~170MB) into the Docker image at build time.** This is the single most important perf decision here — downloading weights per invocation would add 5–10s cold-start every time. Bake it in the Dockerfile. (Even so, expect the *first* call after idle to be slow: onnxruntime still initializes. Set container memory to **1GB**, not 512MB — `rembg` + onnxruntime spikes past 512.)
- **Bunny over S3+CloudFront** for this volume — cheaper egress, simpler, per-folder purge.
- **Deterministic slug pathing** — the "delete phone → one API call wipes the exact folder, no orphans" property is the right reason to do it this way.

### C8c. Corrections to make before building
These are the things that bite during the first ~50 real phones:

1. **Don't physically move staging→production on approve — promote by DB status.** Bunny has no atomic move; a "move" is copy-then-delete (two calls that can partially fail) plus cache propagation. Instead keep the file in **one** storage zone and let the `Variant_Images.status` column (`staged` → `approved`) gate whether the frontend requests it. Promotion becomes one atomic DB update, no half-moved files. If you truly want physical isolation, copy-on-approve and delete-staging on a **delayed sweep**, never inline.
2. **Version staging objects so re-processing can't clobber a file under review.** Because paths are deterministic, re-running an angle overwrites the same CDN path — including one an admin is mid-review on. Write staging as `{angle}__{shorthash}.webp`; only the canonical `{angle}.webp` is written on promote.
3. **Robust front-and-back split, not blind `width // 2`.** A dead-center cut occasionally bisects a device (offset layouts, unequal whitespace, a third angle). Since you already have the alpha mask, split by the **gap in the alpha column-projection** between the two phone blobs (connected components); fall back to `width // 2` only when exactly one or more-than-two blobs are found.
4. **Fill internal holes in the alpha mask.** `rembg` sometimes marks a reflective/glass patch mid-device as background, leaving a transparent hole. Flood-fill from the image border; anything unreachable from outside is interior → force opaque. Cheap, fixes the most common artifact.
5. **Treat the picked search URL as untrusted.** Fetch it **server-side** through your backend, validate content-type and size **before** handing it to the container (a "`.png`" URL can return 40MB or HTML). Prefer official press-kit renders (safest copyright posture) over arbitrary search hits.
6. **Serve responsive widths, not one master.** Generate a few sizes (e.g. 640/1080/1600) at upload, or use **Bunny Optimizer** to derive them on the fly — otherwise you ship a large master to phone-sized viewports and waste the bandwidth Bunny was chosen to save.

### C8d. Data flow (final)
Ingest specs → admin "Auto-Source Images" → pick from 5-grid (or paste raw URL into Front / Back / Front&Back / Other bucket) → backend validates URL, hands off to container → container: alpha mask → hole-fill → (centerline slice if Front&Back) → `getbbox()` crop → uniform transparent pad → WebP q85 in-memory → PUT to staging path (versioned) → DB row `status=staged` → admin reviews render → **Approve** (`status=approved`, canonical path live) / **Deny-Reprocess** (delete or re-run) . Frontend only ever requests `approved` assets.

## C9. Price API + automated price-history cron — P1, Effort M

A comparison site lives or dies on **current prices**, and price *history* is a genuine differentiator.

- **Schema:** `catalog.price_history (id, model_id, variant_id, source, price, currency, captured_at)`. Append-only. This is your moat — historical price trends per variant.
- **Ingestion:** whatever your price source is (affiliate feed, retailer API, or scrape), normalize into that table. Keep the *source* column so you can show "lowest across N retailers."
- **Cron:** run price capture on a schedule. Options, cheapest-first:
  - **Supabase `pg_cron`** for pure-DB scheduled work (if the fetch can be done DB-side or via a Supabase Edge Function).
  - A **scheduled job in your worker** (Part A2's queue with a time trigger) — reuses infra you already built.
  - **GitHub Actions scheduled workflow** or a host cron hitting a protected endpoint — zero new infra.
- **Display:** a price-history sparkline/chart per phone is a strong, sticky feature and excellent SEO content ("price history of X").
- **Legal:** if prices come from affiliate programs, honor their T&Cs and disclosure requirements (see C11).

## C10. Payments — donations / subscriptions — P2, Effort L

**Recommendation for an India-first project: Razorpay.** Current (2026) research is consistent: for INR/India-first, Razorpay wins on UPI support, **UPI AutoPay for recurring** (critical — many Indian users have no credit card), 0% MDR on small UPI transactions, fast onboarding, and the best India developer experience. Stripe is the better choice only if your primary customers are international; you can add it later behind the same abstraction if you ever need global cards.

- **Donations (start here):** a Razorpay Payment Link or one-time checkout is the least-effort way to accept support. No recurring complexity. Ship this first.
- **Subscriptions (if you go there):** Razorpay Subscriptions with UPI AutoPay/e-mandate handles the RBI recurring-payment rules natively (Stripe's UPI AutoPay has historically lagged). Keep tiers simple (e.g. "supporter" removes AI daily caps / unlocks price alerts).
- **Never touch card data.** Use hosted checkout; store only the Razorpay customer/subscription IDs and status in your `user` schema. This keeps you out of PCI scope.
- **Webhooks:** verify Razorpay webhook signatures server-side; treat the webhook as the source of truth for subscription state, not the client redirect.

## C11. Cookies & consent — P1, Effort S

- **Minimize cookies.** Auth session (Supabase) and a strict-necessary set. Avoid third-party trackers if you can — it simplifies compliance enormously and speeds the site up.
- **Consent banner** only for non-essential cookies (analytics/ads). If you use privacy-first analytics (Plausible/self-hosted, cookieless), you may avoid the banner entirely — a real UX and compliance win.
- **India's DPDP Act** (Digital Personal Data Protection) applies — see C11.

## C12. Legal pages — P0 (basic set), Effort S–M

Minimum public set before launch:
- **Privacy Policy** — what you collect, why, retention, third parties (Supabase, Razorpay, Gemini, Cloudflare, Bunny, analytics), and user rights. Must reflect **India's DPDP Act 2023** obligations (consent, purpose limitation, grievance officer contact for larger scale).
- **Terms of Service** — usage rules, disclaimers (esp. "specs/prices provided as-is, verify before purchase"), limitation of liability.
- **Affiliate/advertising disclosure** — if you earn from price links, disclose it (legally required and trust-building).
- **Image/content attribution** — because the image pipeline (C8) reprocesses manufacturer press renders, add a line clarifying that product images are the property of their respective manufacturers, used for identification/comparison, with a takedown contact. This is the right posture for reprocessed press assets.
- **Contact / grievance** page.
- **Cookie Policy** — if you use non-essential cookies.

These don't need a lawyer to *start* (templated, then reviewed), but the affiliate disclosure, price-accuracy disclaimer, and image-attribution note are specifically important for your model. Don't launch without at least Privacy + Terms + disclaimer.

## C13. Crash reporting & error monitoring — P1, Effort S–M

You need to know when the user site breaks in production before a user emails you (or worse, silently leaves). Current (2026) landscape and recommendation:

- **Default: Sentry** (free tier: ~5K errors/mo, 1 user) — best-in-class SDKs for **both** FastAPI and Next.js, excellent stack traces, source maps, release tracking. For a solo dev the free tier is often enough at launch; one vendor covers backend + frontend.
- **If you want to self-host / avoid event-pricing: GlitchTip** — Sentry-SDK-compatible (drop-in, just change the DSN), runs in ~4 containers on a 2GB VPS, free and open-source. Ideal if you're already containerizing (C15) and want data control. **Bugsink** is an even lighter self-hosted option (~512MB) for core error tracking only.
- **Generous free hosted alternative: PostHog** — 100K errors/mo free, and bundles product analytics + session replay, which you'll want anyway.

**Recommendation:** launch with **Sentry free** (fastest, covers both stacks). The Sentry-compatible SDKs mean you can later move to **self-hosted GlitchTip** by changing a DSN — zero code rewrite.

**Concrete wiring (do all of these):**
- **Backend (FastAPI):** add the Sentry ASGI integration; it auto-captures unhandled exceptions with request context. Set `traces_sample_rate` low (0.05–0.1) so performance tracing doesn't blow the free quota. Scrub PII (user email, IP) in a `before_send` hook to stay DPDP-clean.
- **Frontend (Next.js):** the Sentry Next.js SDK captures both client and server-component errors and uploads **source maps** at build time (so stack traces point to your real code, not minified bundles) — wire the source-map upload into CI (C16), not local builds.
- **Tie into your existing error taxonomy.** You already built a classified error system (`apiError.ts` catalog, backend model-named errors). Send the **classification code** as a Sentry tag so you can filter by error class (e.g. "Run C FK", "embedding", "commit dry-run") — this turns your catalog into a live dashboard for free.
- **Releases:** tag each deploy with a release/version (git SHA) so Sentry shows "this error started after deploy X" — the single most useful debugging signal for a solo dev.
- **Guardrails:** set `sample_rate` and client-side dedup so one runaway error loop can't exhaust the quota in an hour; add a spike cap. Alert to email/Telegram, not just the dashboard.
- **The AI path specifically:** capture Gemini/YouTube failures with the model name and quota-header snapshot (from A0) attached as context, so a rate-limit incident is diagnosable from the error alone.

## C14. Monitoring interface — P1–P2, Effort M

Distinct from crash reporting (which is *errors*) — this is *is-it-up, is-it-healthy, is-it-spending-too-much*. Three layers, cheapest-first:

### C14a. Uptime (P1, do at launch)
- **`/health` and `/ready` endpoints** on FastAPI: `/health` = process alive (returns 200 instantly, no dependencies); `/ready` = can actually reach Supabase + Gemini (used for "should traffic come here"). Everything downstream — uptime monitors, Cloudflare, container restarts, future load balancers — keys off these.
- **Uptime monitor:** UptimeRobot (hosted, free, 5-min checks) or **Uptime Kuma** (self-hosted, free, nicer UI, status-page built in) hitting `/health`, the homepage, and one real phone page. Alert to Telegram/email. Add a **status page** (Kuma has one built in) so that when something's down you have a public URL instead of a flood of "is the site down?" messages.
- **Heartbeat for the cron/worker:** the price cron (C9) and the pipeline worker (A2) should emit a heartbeat (a ping to Kuma/UptimeRobot's push URL) each cycle. If the worker silently dies, a missed heartbeat pages you — otherwise a dead worker is invisible because nothing errors.

### C14b. Metrics & internal dashboard (P2)
- Surface the **A0 counters** (Gemini calls/min per model, YouTube units/day), **queue stats** (`pipeline_jobs` by status, oldest pending age, failure rate), and **AI spend** in a simple internal admin page in Jarvis. You already have the error-card UI patterns — reuse them. This is your operational cockpit; it doesn't need Grafana.
- Track **embedding queue depth** and **commit success/failure counts** here too — they're the health signals for the systems you just hardened.
- Full **Prometheus + Grafana** is **P3** — genuinely overkill until you have real, sustained traffic and multiple services. A DB-backed dashboard reading your own counters covers you far longer than people expect.

### C14c. Cost monitoring (P1 — this one protects you personally)
- A **daily automated report** (log line + Telegram) of Gemini tokens, YouTube units, Supabase usage (DB size, egress, edge function invocations), Bunny bandwidth/storage, and any serverless (Cloud Run) invocations — each against a budget threshold.
- **Hard billing alerts** at the provider level: Google Cloud billing budget alert, Supabase spend cap, Bunny low-balance alert. As a solo dev, a runaway loop or an abuse spike turning into a surprise bill is a real risk — make spend **visible daily and capped at the source**, not discovered at month-end.
- Tie this to the AI abuse detection in C2d: the same per-IP spend log that catches abuse also feeds the cost report.

## C15. Containerization — P2, Effort M

The goal is reproducible deploys and "one command brings the whole backend up," not a distributed-systems project.

- **Containerize the FastAPI backend + worker** with Docker. Same image, two entrypoints (web serves the API, worker runs the A2 queue loop) — this keeps them version-locked so a deploy can't leave the worker on old code. Removes "works on my machine" and makes rollback a tag change.
- **The `rembg` image container (C8) is already containerized** — keep it as its **own** image with the ONNX weights baked in, deployed separately to serverless (Cloud Run/Lambda), because its build (170MB model, ML deps) and scaling profile (spiky, memory-heavy, scale-to-zero) are completely different from the API. Don't fold it into the main backend image.
- **The Next.js frontend** is better deployed to a platform that does it natively — **Cloudflare Pages** (free, unlimited bandwidth, same edge you're already using for CDN/DDoS) or Vercel. You do **not** need to containerize the frontend to launch.
- **Compose topology (single VPS):** one `docker-compose.yml` with `api`, `worker`, and later `redis` (A5) and `glitchtip` (C13) — reverse-proxied by Caddy or the host, with Cloudflare in front. This is the right scale for launch and well beyond.
- **Image hygiene:** multi-stage builds (small final image), pinned base image digests, non-root user, `.dockerignore` to keep secrets/`.env` out of the image, healthcheck instruction wired to `/health` (C14a) so the orchestrator can auto-restart a wedged container.
- **Migrations:** run Supabase/Postgres migrations as a **separate one-shot step** in the deploy, gated by approval (C16) — never as a side effect of the container starting, or two starting replicas race the same migration.
- **Kubernetes is firmly P3+.** A solo project on one origin does not need it; Compose on a VPS + Cloudflare covers you until you have real multi-node scale. Building K8s now is the archetypal solo-founder time sink.

## C16. CI/CD pipeline — P1, Effort M

**GitHub Actions** (your repo is already private GitHub). The aim is: every push is checked, every deploy is reproducible, and schema changes can never happen by accident.

**Pipeline stages:**
- **On PR (fast feedback, blocks merge):**
  - Lint + type-check: `npm run typecheck` (this also clears the pending Admin_frontend typecheck from the error-surfacing work), `ruff` + `mypy` on the backend.
  - Tests: unit tests, and critically a **commit-path smoke test** — run `validate_commit_rows`/`commit_rows` against a throwaway Postgres (or a Supabase branch) with a fixture phone, asserting fresh-commit and recommit both behave. Your commit system is the highest-blast-radius code you have; it deserves a CI gate.
  - Security: `npm audit` + `pip-audit` (the 2026 npm supply-chain attacks make this non-optional), and a secret-scanner (gitleaks) so a key never lands in history.
- **On merge to main (deploy):**
  - Build the backend Docker image, tag with the git SHA, push to a registry (GHCR).
  - Build + push the `rembg` image only when its folder changed (path filter — no need to rebuild the 170MB-model image on every backend commit).
  - Upload Next.js **source maps** to Sentry (C13) as part of the frontend build.
  - Deploy: pull the new image on the VPS and `docker compose up -d` (or trigger the host), deploy frontend to Cloudflare Pages/Vercel.
  - Tag a **Sentry release** with the SHA so errors are attributed to the deploy that introduced them.

**Database migrations — treat as their own gated stage:**
- Migrations run as an **explicit, approval-gated job** (GitHub Environments with a required reviewer = you clicking approve), never auto-applied on merge and never as a container-start side effect. Your commit-system work shows how much correctness rides on exact schema; a silent auto-migration to production is the one thing that can corrupt committed data.
- Run migrations against a **Supabase preview branch** in CI first to prove they apply cleanly, then promote.
- Keep the three commit-function `.sql` files (migrations 076–078) in the repo and in sync — CI should fail if the deployed function definition drifts from the committed `.sql` (a `pg_get_functiondef` diff check).

**Ops details:**
- **Secrets** in GitHub Actions secrets / environment scopes, never in the repo; different scopes for staging vs production.
- **Rollback:** because images are SHA-tagged, rollback is re-deploying the previous tag — document the one-liner.
- **Self-hosted runner (P3):** if Actions minutes become a cost, a self-hosted runner on your VPS removes the limit and speeds Docker builds (warm cache) — but not worth the maintenance at launch.

---

# PART D — Launch readiness

## The minimum line to go public (all P0)

You can launch — responsibly — once these are true. Everything else is fast-follow.

1. **A0 + A1** — instrumented, and YouTube caching live (protects your quota the moment real usage hits).
2. **B1 + B2** — admin backend authenticated; RLS on; user site reads through your backend, not the anon key.
3. **C2d + C3** — AI endpoint is server-side only, with strict per-IP/per-account rate limits; whole-backend rate limiting in place.
4. **C4** — secrets audited (no keys in the client bundle), CORS locked, security headers set.
5. **C5** — Cloudflare in front (free tier): DDoS + edge SSL + caching.
6. **C6** — catalog SSR'd, sitemap + robots, Search Console submitted (or you get zero organic traffic).
7. **C12** — Privacy Policy + Terms + price/affiliate + image-attribution disclaimer published.

## Recommended sequence (leverage-ordered)

```
Week 0  : A0 (instrument) → A1 (YouTube cache)              [protect quota first]
Week 1  : B1 (admin auth) + B2 (RLS)                        [lock the doors]
Week 1-2: C6 (SSR/SEO) + C4 (secrets/CORS/headers)          [growth + safety]
Week 2  : C5 (Cloudflare) + C3 (rate limits) + C2d (AI security)
Week 2-3: C12 (legal) + C11 (cookies) + C13 (Sentry)        [compliance + visibility]
        : ── LAUNCH LINE ──
Week 3-4: A2 (job queue)  [multi-admin safety, removes --workers 1]
Week 4  : A3 (governor) + C2a/b/c (chat history+cache+perf)
Week 5  : C9 (price history + cron) + C7 (perf/images)
Week 5-6: C8 (image ingestion pipeline)  [rembg + Bunny, HITL review]
Week 6-7: C16 (CI/CD) + C15 (containerize) + C14 (monitoring)
Week 7-8: C1 (full user auth) + C10 (Razorpay donations)
Later   : A4 (Batch API for bulk populate), A5 (Redis, if >1 process),
          C10 subscriptions, B4 products/queue dashboards, LB, K8s
```

*Note on C8 (images): it's placed post-launch because you can launch with spec data and add polished images as a fast-follow — but if images are core to your launch story, pull it forward to Week 2-3. It's self-contained, so it slots wherever it fits without blocking anything else.*

## What NOT to build yet (deliberate deferrals)

- **Redis** — until you run more than one process. A DB queue + in-process governor is correct and simpler until then.
- **Kubernetes / load balancers** — solo project, one origin. Cloudflare + one VPS is right.
- **Full Prometheus/Grafana observability** — a health endpoint + uptime monitor + Sentry covers you until real traffic.
- **Subscriptions before donations** — ship one-time donations first; add recurring only if there's demand.
- **Bot management (Cloudflare Business)** — free-tier WAF + your rate limits are enough at launch.
- **Multi-gateway payments (Razorpay + Stripe)** — Razorpay alone covers India; add Stripe only if international revenue becomes real.
- **Physical staging→production file moves for images** — promote by DB `status` instead; no atomic move on Bunny, so don't build a fragile copy-delete-on-approve inline.
- **A custom crop CNN (Sobel/Prewitt) for images** — `rembg` alpha masking already solves this better; the edge-kernel approach fails on low-contrast frames. Don't build it.
- **S3 + CloudFront for images** — Bunny is cheaper and simpler at your volume; revisit only at large scale.

---

# Appendix — Decisions locked by current research (2026)

| Concern | Choice | Why (current, verified) |
|---|---|---|
| Payments (India-first) | **Razorpay** | UPI + UPI AutoPay recurring (RBI-compliant), 0% MDR on small UPI, fastest India onboarding, best India DX. Stripe only if primarily international. |
| CDN / DDoS | **Cloudflare Free** | Unmetered CDN bandwidth, always-on DDoS, free SSL, baseline WAF — genuinely sufficient for solo/small; upgrade to Pro only for advanced WAF. |
| Frontend hosting | **Cloudflare Pages** or Vercel | Pages: free, unlimited bandwidth, same edge you already use. |
| Crash reporting | **Sentry free → GlitchTip if scaling** | Sentry: best SDKs for FastAPI+Next.js, free tier fine at launch. GlitchTip: SDK-compatible drop-in, self-host on 2GB VPS to escape event pricing. |
| Uptime monitoring | **Uptime Kuma / UptimeRobot** | Free, simple, alerts to Telegram/email. |
| Job queue | **Postgres `SKIP LOCKED`** | No new infra; caps concurrency by worker count; fine to moderate scale. |
| Rate governor | **In-process token bucket → Redis at multi-process** | One process needs no Redis; Redis only when global coordination is required. |
| Bulk AI populate | **Gemini Batch API** | ~half cost, separate token pool, doesn't collide with live admin RPM. |
| Gemini usage instrumentation | **Parse 429 `QuotaFailure`/`RetryInfo` body + `usage_metadata` on success, persisted to a DB table** | `x-ratelimit-*` headers do NOT exist on Gemini Developer API 2xx responses (verified, still-open gap) — a header-reading design silently no-ops. The 429 body has richer per-model quota data anyway. A DB table (not an in-memory counter) survives frequent dev restarts. |
| Analytics (optional) | **Plausible / PostHog** | Cookieless option avoids consent-banner friction; PostHog also gives error tracking + replay. |
| Image background removal | **`rembg` (U2-Net/ONNX)** | Semantic foreground masking beats edge kernels on low-contrast frames/reflections; `getbbox()` crops the alpha mask perfectly. Bake weights into the Docker image. |
| Image storage/CDN | **Bunny Edge Storage + pull zone** | Cheaper egress + simpler than S3+CloudFront at this volume; deterministic slug paths give one-call folder purge (no orphans). |
| Image staging→prod | **Promote by DB `status`, one storage zone** | Bunny has no atomic move; a status flip is atomic and avoids half-moved files. Version staging objects to avoid clobbering under-review assets. |
| Image compute | **Separate serverless container (Cloud Run/Lambda)** | Memory-heavy ML kept off the web server; scale-to-zero; 1GB memory (rembg spikes past 512MB). |

---

*This document reflects the Transistor codebase as of 2026-07-04 (atomic commit path, embedding pipeline, Gemini client with retry/backoff, YouTube key-rotation, Supabase multi-schema design), the HITL phone-image ingestion design (rembg + Bunny CDN, with the staging/slicing/mask corrections in C8), and current 2026 research on India payments, CDN/DDoS, and error monitoring. Revisit the deferred (P3) items only when real usage forces them — premature infra is the most common solo-founder time sink.*
