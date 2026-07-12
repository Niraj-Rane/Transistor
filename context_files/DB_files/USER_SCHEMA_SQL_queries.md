# Transistor — `user` Schema SQL Queries

> **Version:** 1.0
> **Module:** User Backend — Recommendation Engine
> **Purpose:** Canonical DDL for the new `user` schema (conversations, profiles,
> messages, recommendation results, and analytics), plus the **additions
> required in existing schemas** (`mobile_specs`, `pipeline`) to support
> semantic search and dynamic pricing.
> **Audience:** Sanket (applies migrations) + Antigravity (reads before writing
> any query) + Claude (auditor).

---

## 0. How to read this file

The database currently has **two** schemas in use:

- `mobile_specs` — clean committed phone data (read-only for the user backend).
- `pipeline` — Sutradhar working state, audit, Run B (`phone_experiences`) and
  Run C output (`inferred_specs`, `inference_entries`).

This document introduces a **third schema, `user`**, owned entirely by the user
backend. It also specifies a small number of **new objects in `mobile_specs` and
`pipeline`** needed by the engine. Those are in §3 and §4 — apply them into the
existing schema files, do not duplicate them.

**Migration discipline (standing rule):** Do not apply any statement in this
file until Sanket has reviewed it. Each block is labelled with its target schema
and whether it is additive or destructive. All are additive.

**Conventions confirmed against the live DB (2026-05):**
- `gen_random_uuid()` is available (`pgcrypto` installed in `extensions`).
- `vector` (pgvector 0.8.0) is **available but not yet installed** — §3 installs it.
- `pg_cron` is available for the pricing scheduler (§4.3, optional).
- Price is stored on `mobile_specs.variant.launch_price` (numeric). There is no
  current/street price column yet — §4 adds the pricing layer.
- Run C already writes rich structured signals to `pipeline.inferred_specs`
  (e.g. `price_segment`, `gaming_tier_in_segment`, `endurance_tier_in_segment`,
  `jio_5g_tier`, `target_audience[]`, `use_case_fitness` jsonb, `value_verdict`).
  The engine consumes these directly — do not recompute them.

---

## 1. Schema creation and roles

```sql
-- ── Create the user schema ────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS "user";

COMMENT ON SCHEMA "user" IS
  'User-facing backend state: conversations, buyer profiles, messages,
   recommendation results, and analytics. Written only by the user backend.
   Never written by Sutradhar. Reads phone data from mobile_specs (read-only)
   and Run B/Run C data from pipeline (read-only).';
```

> **Note on the name `user`.** `user` is a reserved word in SQL. It works as a
> schema name but **must always be double-quoted**: `"user".conversations`.
> In the Supabase Python client use `.schema("user")` (no quoting needed there).
> If you would rather avoid quoting everywhere, name it `app_user` or `userside`
> instead — decide before applying. This file uses `"user"` throughout.

```sql
-- ── Read-only role for the public user backend (defence in depth) ──────────
-- The public service connects with THIS role, not the service_role key.
-- It can read mobile_specs + the read-only parts of pipeline, and read/write
-- only the user schema. It physically cannot write to mobile_specs or pipeline.
CREATE ROLE user_backend_rw NOLOGIN;

GRANT USAGE ON SCHEMA "user" TO user_backend_rw;
GRANT USAGE ON SCHEMA mobile_specs TO user_backend_rw;
GRANT USAGE ON SCHEMA pipeline TO user_backend_rw;
GRANT USAGE ON SCHEMA public TO user_backend_rw;

-- Full read/write on the user schema
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "user" TO user_backend_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA "user"
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO user_backend_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "user" TO user_backend_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA "user"
  GRANT USAGE, SELECT ON SEQUENCES TO user_backend_rw;

-- Read-only on committed phone data
GRANT SELECT ON ALL TABLES IN SCHEMA mobile_specs TO user_backend_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA mobile_specs
  GRANT SELECT ON TABLES TO user_backend_rw;
GRANT SELECT ON public.brands TO user_backend_rw;

-- Read-only on the specific pipeline tables the engine needs
-- (Run B experiences, Run C structured signals, Run C narrative, categories)
GRANT SELECT ON pipeline.phone_experiences           TO user_backend_rw;
GRANT SELECT ON pipeline.inferred_specs              TO user_backend_rw;
GRANT SELECT ON pipeline.inference_entries           TO user_backend_rw;
GRANT SELECT ON pipeline.lookup_experience_categories TO user_backend_rw;

-- Read-only on the embeddings schema (already implemented; see §3)
GRANT USAGE  ON SCHEMA embeddings TO user_backend_rw;
GRANT SELECT ON ALL TABLES IN SCHEMA embeddings TO user_backend_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA embeddings
  GRANT SELECT ON TABLES TO user_backend_rw;
```

> **SECURITY FINDING (surfaced from the live DB advisor):** RLS is currently
> **disabled on all 137 existing tables**, so the Supabase `anon` key can read
> and write everything. For a public user backend this matters. Two options,
> decide before launch: (a) connect the public backend with `user_backend_rw`
> above and never expose the anon key to it — the role grants make writes to
> `mobile_specs`/`pipeline` impossible regardless of RLS; or (b) additionally
> enable RLS with read policies on the `mobile_specs` tables the frontend reads.
> Do **not** blanket-enable RLS without policies — it will block all access. The
> role-based approach (a) is the minimum and is assumed by this file.

---

## 2. The `user` schema tables

### 2.1 `user.conversations`

One row per chat thread. A buyer (anonymous, identified by cookie UUID) may have
many conversations over time.

```sql
CREATE TABLE "user".conversations (
    conversation_id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_uuid        UUID NOT NULL,          -- anonymous buyer id (cookie); not an FK in v1
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_active_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    status              TEXT NOT NULL DEFAULT 'active'
                          CHECK (status IN ('active','completed','abandoned')),
    phase               TEXT NOT NULL DEFAULT 'funnel'
                          CHECK (phase IN ('funnel','recommendation','qa')),
    conversation_type   TEXT NOT NULL DEFAULT 'preference'
                          CHECK (conversation_type IN ('preference','query')),
    turn_count          INTEGER NOT NULL DEFAULT 0,   -- total turns (deterministic cap source)
    post_reco_turns     INTEGER NOT NULL DEFAULT 0,   -- Phase 3 turn counter (cap source)
    parent_conversation_id UUID REFERENCES "user".conversations(conversation_id),
                          -- set when this chat was spawned by a forced reset; carries profile forward
    conversation_json   JSONB,                  -- denormalized snapshot (resumption cache only)
    created_from_ip     INET                    -- for per-IP abuse correlation (optional)
);

CREATE INDEX idx_conversations_session ON "user".conversations (session_uuid, last_active_at DESC);
CREATE INDEX idx_conversations_status  ON "user".conversations (status);

COMMENT ON TABLE "user".conversations IS
  'One row per chat thread. turn_count and post_reco_turns are the deterministic
   sources for conversation caps — never ask the LLM to track length.
   conversation_json is a denormalized snapshot for fast resumption ONLY; the
   user.messages table is the source of truth. On a forced reset, a new row is
   created with parent_conversation_id set and the BuyerProfile carried forward.';
```

### 2.2 `user.buyer_profiles`

One row per conversation. The structured slot-fill produced by the funnel and
handed to the recommendation orchestrator. Field values are constrained enums so
a hallucinated LLM value is rejected at write time.

```sql
CREATE TABLE "user".buyer_profiles (
    profile_id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id     UUID NOT NULL UNIQUE
                          REFERENCES "user".conversations(conversation_id) ON DELETE CASCADE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

    open_query_text     TEXT,                   -- raw free-text opener, verbatim
    intent_summary      TEXT,                   -- LLM 1-2 sentence summary

    budget_min          INTEGER,                -- INR; null if not stated
    budget_max          INTEGER,                -- INR; null if not stated
    budget_band         TEXT CHECK (budget_band IN
                          ('affordable','budget','mid','flagship_killer','flagship')),

    primary_use         TEXT CHECK (primary_use IN
                          ('gaming','camera','social','work','general','student')),
    performance_priority TEXT CHECK (performance_priority IN
                          ('performance','battery','balanced')),
    camera_importance   TEXT CHECK (camera_importance IN
                          ('critical','important','not_priority')),

    brand_include       TEXT[] NOT NULL DEFAULT '{}',
    brand_exclude       TEXT[] NOT NULL DEFAULT '{}',
    form_factor         TEXT CHECK (form_factor IN ('standard','fold','flip')),

    questions_asked     TEXT[] NOT NULL DEFAULT '{}',
    signal_score        INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_buyer_profiles_conversation ON "user".buyer_profiles (conversation_id);

COMMENT ON TABLE "user".buyer_profiles IS
  'Structured slot-fill per conversation. Enum CHECK constraints mean the schema
   owns the shape — a hallucinated LLM value (budget_band="banana") is rejected.
   budget_band maps to mobile_specs price bands; budget_min/max in INR drive the
   hard filter with headroom. This object (not the transcript) is what is handed
   to the recommendation orchestrator.';
```

### 2.3 `user.messages`

Message-per-row (the canonical store). Carries per-turn metadata for analytics,
cost tracking, and the funnel.

```sql
CREATE TABLE "user".messages (
    message_id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id     UUID NOT NULL
                          REFERENCES "user".conversations(conversation_id) ON DELETE CASCADE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    turn_index          INTEGER NOT NULL,       -- ordering within the conversation
    role                TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
    content             TEXT,                   -- chat-stream text (acknowledgement / user answer / qa answer)

    -- Funnel-specific metadata (null for non-funnel turns)
    question_id         TEXT,                   -- which bank question was asked
    answer_option       TEXT,                   -- which option the user tapped (or 'custom')
    profile_delta       JSONB,                  -- what changed in BuyerProfile this turn
    signal_score_after  INTEGER,                -- score after applying this turn

    -- Phase 3 routing metadata (null for funnel turns)
    qa_intent           TEXT CHECK (qa_intent IN ('followup','new_search')),

    -- Cost tracking
    tokens_in           INTEGER,
    tokens_out          INTEGER,
    llm_model           TEXT,                   -- e.g. 'gemini-2.5-flash' / flash-lite
    UNIQUE (conversation_id, turn_index)
);

CREATE INDEX idx_messages_conversation ON "user".messages (conversation_id, turn_index);
CREATE INDEX idx_messages_qa_intent    ON "user".messages (qa_intent) WHERE qa_intent IS NOT NULL;

COMMENT ON TABLE "user".messages IS
  'Canonical message store, one row per turn. Message-per-row (not a JSON blob)
   so per-turn metadata is queryable for analytics (which questions get skipped,
   drop-off points, budget-band distribution) and cost (tokens per turn).
   The LLM array sent to Gemini is reconstructed as SELECT role, content
   WHERE conversation_id=? ORDER BY turn_index.';
```

### 2.4 `user.recommendation_results`

One row per recommendation produced (Phase 2). Stores the shortlist and the
compact per-phone grounding so Phase 3 Q&A can answer without recomputing.

```sql
CREATE TABLE "user".recommendation_results (
    recommendation_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id     UUID NOT NULL
                          REFERENCES "user".conversations(conversation_id) ON DELETE CASCADE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    profile_snapshot    JSONB NOT NULL,         -- the BuyerProfile used for this run
    mode                TEXT NOT NULL DEFAULT 'semantic'
                          CHECK (mode IN ('semantic','cold_start')),
    query_string        TEXT,                   -- the composed semantic query (audit)
    candidate_count     INTEGER,                -- how many survived hard filtering
    shortlist           JSONB NOT NULL,         -- ordered array: [{model_id, score, components, over_budget, explanation}]
    compact_grounding   JSONB,                  -- per-phone compact summary for Phase 3 baseline context
    total_tokens        INTEGER
);

CREATE INDEX idx_reco_conversation ON "user".recommendation_results (conversation_id, created_at DESC);

COMMENT ON TABLE "user".recommendation_results IS
  'One row per recommendation run. shortlist holds the final 3-4 with scores and
   explanations. compact_grounding is the per-phone summary (key specs + top
   experiences + inferences) loaded as the always-present baseline for Phase 3
   Q&A; deeper detail is fetched on demand from pipeline/mobile_specs.
   A new_search in Phase 3 inserts a NEW row here and resets post_reco_turns.';
```

### 2.5 `user.analytics_events` (optional but recommended)

Lightweight event log for funnel analytics beyond what `messages` captures.

```sql
CREATE TABLE "user".analytics_events (
    event_id            BIGSERIAL PRIMARY KEY,
    conversation_id     UUID REFERENCES "user".conversations(conversation_id) ON DELETE SET NULL,
    session_uuid        UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    event_type          TEXT NOT NULL,          -- 'funnel_start','question_shown','option_tapped',
                                                --  'custom_entered','recommend_shown','qa_asked',
                                                --  'new_search','forced_reset','off_topic_refused'
    event_payload       JSONB
);

CREATE INDEX idx_analytics_type ON "user".analytics_events (event_type, created_at DESC);

COMMENT ON TABLE "user".analytics_events IS
  'Append-only product analytics. Distinct from user.messages (which is the
   conversation record). Use for funnel metrics and abuse monitoring.';
```

### 2.6 `user.rate_limit_counters` (only if NOT using Redis)

If a Redis layer is used for rate limiting (recommended), skip this table. If you
prefer a DB-only limiter for v1, this supports the per-IP / per-session / global
spend caps.

```sql
CREATE TABLE "user".rate_limit_counters (
    counter_key         TEXT PRIMARY KEY,       -- e.g. 'ip:1.2.3.4:min', 'session:<uuid>:hr', 'global:llm:2026-05-28'
    window_started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    count               INTEGER NOT NULL DEFAULT 0,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE "user".rate_limit_counters IS
  'DB-backed fallback for rate limiting and the global daily LLM-spend cap when
   Redis is not used. Redis is preferred for multi-instance correctness — the
   same process-local lesson as _RUN_B_SEMAPHORE in the admin backend.';
```

---

## 3. The `embeddings` schema (ALREADY IMPLEMENTED — verification + grants only)

The semantic embedding pipeline is **already built and deployed** in its own
dedicated `embeddings` schema. The user backend only consumes it (read-only).
This section documents what exists, what the user backend must know about its
conventions, and the small operational checks to run.

> **Do NOT re-create these tables.** They exist. Re-issuing `CREATE TABLE` will
> error. The grants in §1 are the only DDL the user backend needs.

### 3.1 What is already built

Three tables in schema `embeddings`, owned by the admin backend:

**`embeddings.phone_embeddings`** — one row per `model_id` (FK to
`mobile_specs.phones`).
- `embedding` `vector(768)` — **L2-normalized before storage** (so cosine and
  inner product give identical rankings).
- `embedding_model` defaults to `'gemini-embedding-001'`.
- `embedding_dim` is enforced at 768 by a CHECK constraint.
- `document_text` — the exact text that was embedded (may be nulled in
  production to save storage; useful for debugging).
- `document_hash` (sha256), `document_char_length`, `document_token_estimate` —
  for idempotency and audit.
- `run_b_count`, `run_c_count`, `trimmed_entry_count` — how much signal went in,
  and how much was dropped by the token-budget trimmer.
- `embedded_at` timestamp.

**`embeddings.embedding_runs`** — append-only audit, one row per
`run_embedding_for_model` call. Status enum: `running`, `completed`, `failed`,
`skipped_unchanged` (hash match → no re-embed), `skipped_no_signal` (empty
Run B + Run C). Triggers: `first_embed`, `run_b_updated`, `run_c_updated`,
`manual`, `model_change`. Tracks prior/new document hashes and counts.

**`embeddings.embedding_queue`** — pending re-embed jobs. First embeds fire
inline from `run_c_engine`; re-embeds enqueue here. An admin-side worker loop
claims with `FOR UPDATE SKIP LOCKED`, processes, marks `done`/`failed`. Stale
claims are released after `QUEUE_CLAIM_TIMEOUT_SECONDS`.

### 3.2 Document assembly convention (what is embedded per phone)

The embedding document combines:
- **Run B** — `phone_experiences.experience_text` rows where
  `is_suppressed=FALSE AND is_superseded=FALSE AND confidence>=0.75`.
- **Run C narrative** — `inference_entries.inference_text` rows where
  `emitted_to_embedding=TRUE` only.
- **Run A summary** — a **deterministic `[SPECS]` tail** assembled from
  `mobile_specs` (chipset, battery, camera, display, storage). **Not LLM
  generated.** Faster, cheaper, no hallucination surface.
- **Price excluded by design.**

A token-budget trimmer may drop Run B entries; the dropped count is recorded in
`trimmed_entry_count` on the embedding row and in the audit run row.

### 3.3 Conventions the user backend MUST respect

1. **Schema name is `embeddings`.** Query as `.schema("embeddings").table(...)`.
2. **Embedding model is `gemini-embedding-001`** (NOT `text-embedding-004`).
   The user backend's query-embedding call MUST use the same model — vectors
   from different models live in different spaces and cosine becomes meaningless.
3. **Output dimensionality is 768.** `gemini-embedding-001` natively outputs
   3072 dims; the user backend MUST pass `output_dimensionality=768` when
   embedding the query string. Default would produce a 3072-vector that cannot
   be compared against the stored 768-vector. Silent failure mode — verify in
   tests.
4. **Vectors are L2-normalized at write time.** L2-normalize the query vector
   too for clean cosine semantics, and **do NOT re-normalize** results. Either
   `<=>` (cosine distance) or `<#>` (negative inner product) operator gives the
   same ranking on normalized vectors.
5. **Not every committed phone has an embedding.** Phones with empty Run B and
   empty Run C are recorded as `skipped_no_signal` in `embedding_runs` and have
   no `phone_embeddings` row. The orchestrator must filter the candidate set
   against existing embeddings before vector search; surviving non-embedded
   candidates fall through to the cold-start ranking (see roadmap U4/U5).

### 3.4 Operational checks (run once before launch)

```sql
-- A. Confirm pgvector is installed (the column type is 'vector', so it must be).
SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';

-- B. Confirm an HNSW cosine index exists on the embedding column.
-- At 0 rows it does not matter; before the engine queries at scale it must.
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'embeddings'
  AND tablename  = 'phone_embeddings';

-- If no HNSW cosine index appears above, add one (inform Sanket first):
-- CREATE INDEX idx_phone_embeddings_hnsw
--   ON embeddings.phone_embeddings
--   USING hnsw (embedding vector_cosine_ops);

-- C. Verify the role grants from §1 took effect.
SELECT has_schema_privilege('user_backend_rw', 'embeddings', 'USAGE') AS usage_ok,
       has_table_privilege ('user_backend_rw', 'embeddings.phone_embeddings', 'SELECT') AS select_ok;
```

### 3.5 Triggering the first embeddings on the existing committed phones

As of this writing, `embeddings.phone_embeddings` has 0 rows, because Run C
(`pipeline.inferred_specs` / `inference_entries`) has not yet run on the
existing 5 committed phones. The first embed fires inline from `run_c_engine`,
so triggering Run C on those phones is what populates the embeddings table.
This is an operational task, not a code task — done by hitting the admin Run C
batch endpoint, not by the user backend.

---

## 4. Additions required in `mobile_specs` (Dynamic Pricing Layer)

Price is currently only `mobile_specs.variant.launch_price`. The pricing layer
adds current/street price tracking. **Append to `Mobile_schema_SQL_queries.md`
after applying.** This is needed by Phase 2 hard filtering (budget) to be
accurate; until built, the engine falls back to `launch_price` (see roadmap U5).

### 4.1 `mobile_specs.variant_pricing` (current + all-time-low per variant)

```sql
CREATE TABLE mobile_specs.variant_pricing (
    variant_id          INTEGER PRIMARY KEY
                          REFERENCES mobile_specs.variant(variant_id) ON DELETE CASCADE,
    current_price       NUMERIC,                -- latest observed street price (INR)
    all_time_low        NUMERIC,                -- lowest observed (INR)
    currency            TEXT NOT NULL DEFAULT 'INR',
    last_updated_at     TIMESTAMPTZ,
    primary_source      TEXT                    -- e.g. 'amazon_affiliate','flipkart','manual'
);

GRANT SELECT ON mobile_specs.variant_pricing TO user_backend_rw;

COMMENT ON TABLE mobile_specs.variant_pricing IS
  'Current and all-time-low street price per variant. Until populated, hard
   filtering uses variant.launch_price. current_price is the value used by budget
   hard filters and the budget_fit_score re-ranking signal.';
```

### 4.2 `mobile_specs.price_snapshots` (append-only history)

```sql
CREATE TABLE mobile_specs.price_snapshots (
    snapshot_id         BIGSERIAL PRIMARY KEY,
    variant_id          INTEGER NOT NULL
                          REFERENCES mobile_specs.variant(variant_id) ON DELETE CASCADE,
    observed_price      NUMERIC NOT NULL,
    currency            TEXT NOT NULL DEFAULT 'INR',
    source              TEXT,                   -- store/api/aggregator identifier
    observed_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_price_snapshots_variant ON mobile_specs.price_snapshots (variant_id, observed_at DESC);

GRANT SELECT ON mobile_specs.price_snapshots TO user_backend_rw;

COMMENT ON TABLE mobile_specs.price_snapshots IS
  'Append-only price observation log. Each poll writes one row per variant.
   variant_pricing.current_price and all_time_low are derived from this table.
   Written by the admin-side pricing module, not the public user backend.';
```

### 4.3 Optional scheduler

`pg_cron` is available if you want DB-scheduled price polling; otherwise schedule
from the admin backend. Decide during the pricing phase (roadmap U-Pricing).

---

## 5. Reference — existing objects the engine READS (do not modify)

For Antigravity's convenience, the exact columns the engine depends on (verified
against the live DB). All read-only.

```
mobile_specs.phones(model_id PK, brand_id, chipset_id, model_name,
                    model_name_lower, launch_date, cpu_clock_speed, gpu_clock_speed)
mobile_specs.variant(variant_id PK, model_id, ram_capacity, storage_capacity,
                    launch_price, is_base_variant, ...)
public.brands(brand_id PK, brand_name, country, logo_url, ...)

pipeline.phone_experiences(experience_id PK, url_registry_id, category_id,
                    experience_text, sentiment, evidence_quote, confidence,
                    is_suppressed, is_superseded, ...)
        -- READ FILTER ALWAYS: is_suppressed=FALSE AND is_superseded=FALSE
        --                     AND confidence>=0.75
pipeline.lookup_experience_categories(category_id PK, category_name, description)

pipeline.inferred_specs(model_id, url_registry_id, price_segment,
                    gaming_tier_absolute, gaming_tier_in_segment,
                    endurance_tier_absolute, endurance_tier_in_segment,
                    jio_5g_tier, airtel_5g_tier, charging_speed_tier,
                    main_camera_hw, zoom_capability, camera_versatility(jsonb),
                    target_audience[], strengths[], compromises[],
                    use_case_fitness(jsonb), value_verdict, ...)
        -- Structured Run C signals for hard filters + re-ranking. Consumed directly.
pipeline.inference_entries(model_id, url_registry_id, rule_key, inference_text,
                    sentiment, confidence, emitted_to_embedding, ...)
        -- Narrative Run C text for the embedding. EMBED FILTER: emitted_to_embedding=TRUE

embeddings.phone_embeddings(model_id PK FK, embedding vector(768),
                    embedding_model='gemini-embedding-001', embedding_dim=768,
                    document_text, document_hash, run_b_count, run_c_count,
                    trimmed_entry_count, embedded_at)
        -- L2-NORMALIZED before storage. Use <=> (cosine) or <#> (inner product) —
        -- identical ranking on normalized vectors. Query vector MUST also be 768-dim
        -- from gemini-embedding-001 (output_dimensionality=768).
```

> **Key design fact:** `pipeline.inferred_specs` already contains
> `price_segment`, in-segment tiers, operator-5G tiers, `target_audience[]`, and
> `use_case_fitness` — the exact structured signals the recommendation engine
> needs. The orchestrator reads them for hard filtering and re-ranking; it does
> not recompute any of it. This is the deterministic Run C layer doing its job.

---

## 6. Apply order

1. §1 schema + role (apply first; everything depends on it).
   The §1 grants include `embeddings` (the already-built schema) — make sure
   those are applied at the same time as the others.
2. §2 `user` tables (in listed order — `conversations` before its children).
3. §3 is grants + verification only — **no `CREATE TABLE`**. The embedding
   pipeline is already implemented. Run the operational checks in §3.4.
4. §4 pricing tables (before/at the pricing phase; engine works on `launch_price`
   until then).
5. After applying §4, append it to `Mobile_schema_SQL_queries.md`. §3 does not
   need appending anywhere — it documents an existing schema.

Every block here is additive — no existing object is altered or dropped.
