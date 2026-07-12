# Transistor — Embeddings Schema (SQL Reference)

> **Purpose of this document.** Canonical reference for all SQL related to the
> `embeddings` schema. Contains every CREATE statement, every GRANT, every
> index, and every operational query (reaper, monitoring, recovery) the
> embedding pipeline needs. Other docs (system design, dev roadmap) link
> here rather than inlining DDL.
>
> **Audience.** Admins applying migrations; LLMs/agents (Antigravity, Claude)
> implementing or debugging the pipeline; future-Sanket six months from now
> trying to remember why a particular index exists.
>
> **Apply order.** Sections are numbered in the order they must be applied to
> a clean database. Re-running any section is safe (every statement uses
> `IF NOT EXISTS` or `ON CONFLICT`) — re-applies are idempotent.

---

## Schemas referenced in this file

- `embeddings` — owned here, fully defined below.
- `mobile_specs` — read-only references (foreign key to `phones.model_id`).
  Must exist before §3 is applied.
- `pipeline` — not referenced by FKs here, but the embedding pipeline reads
  Run B (`pipeline.phone_experiences`) and Run C (`pipeline.inference_entries`)
  data.

---

## 1. Prerequisites

### 1.1 Install pgvector

`pgvector` 0.8.0 is available on the Supabase project but not yet installed.
Install it before creating any table that uses the `vector` data type.

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

**Verify:**

```sql
SELECT extname, extversion
FROM pg_extension
WHERE extname = 'vector';
-- Expected: vector | 0.8.0
```

### 1.2 Create the embeddings schema

```sql
CREATE SCHEMA IF NOT EXISTS embeddings;
COMMENT ON SCHEMA embeddings IS
  'Per-phone semantic embeddings, pipeline audit log, and re-embedding queue. '
  'Owned by the admin backend (write); read-only-on-phone_embeddings for the '
  'user backend. See EMBEDDING_PIPELINE_SYSTEM_DESIGN.md.';
```

---

## 2. Tables

### 2.1 `embeddings.phone_embeddings`

Durable per-phone vector store. **The user backend reads from this table.**
One row per `model_id`. Re-running the pipeline upserts in place (no row
churn). The `embedding` column is L2-normalized at write time so the user
backend can use cosine distance directly without further normalization.

```sql
CREATE TABLE IF NOT EXISTS embeddings.phone_embeddings (
  model_id                BIGINT      PRIMARY KEY
                          REFERENCES mobile_specs.phones(model_id)
                          ON DELETE CASCADE,

  embedding               VECTOR(768) NOT NULL,
  embedding_model         TEXT        NOT NULL DEFAULT 'gemini-embedding-001',
  embedding_dim           INT         NOT NULL DEFAULT 768
                          CHECK (embedding_dim = 768),

  document_text           TEXT,
  document_hash           TEXT        NOT NULL,
  document_char_length    INT         NOT NULL,
  document_token_estimate INT,

  run_b_count             INT         NOT NULL DEFAULT 0,
  run_c_count             INT         NOT NULL DEFAULT 0,
  trimmed_entry_count     INT         NOT NULL DEFAULT 0,

  embedded_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE embeddings.phone_embeddings IS
  'One semantic vector per phone model. Built from Run B experiences + Run C '
  'narrative (emitted_to_embedding=TRUE rows only) + a deterministic [SPECS] tail. '
  'Read by the user backend recommendation engine via cosine KNN. '
  'embedding column is L2-normalized before storage.';

COMMENT ON COLUMN embeddings.phone_embeddings.document_hash IS
  'sha256 of document_text. Used by the pipeline to short-circuit re-embedding '
  'when the assembled document has not changed.';

COMMENT ON COLUMN embeddings.phone_embeddings.document_text IS
  'The exact text that was embedded. Optional in production (can be nulled to '
  'save storage), strongly recommended during development for audit + debugging.';

COMMENT ON COLUMN embeddings.phone_embeddings.trimmed_entry_count IS
  'Number of Run B entries dropped by the trim algorithm before embedding '
  '(token budget enforcement). >0 means the embedding represents a truncated '
  'view of available signal — see embedding_runs audit row for details.';
```

#### IVFFlat cosine index

```sql
CREATE INDEX IF NOT EXISTS phone_embeddings_ivfflat
  ON embeddings.phone_embeddings
  USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 32);
```

**Why these numbers:** `lists = sqrt(row_count)` — at ~1000 phones,
`sqrt(1000) ≈ 32`. Re-tune when the catalogue passes ~10k rows (rebuild the
index with a larger `lists` value). pgvector's `ivfflat` index has a hard
dimension limit of 2000, which is why dimensions are 768 (not 3072).

**Query-time setting** (must be applied per session/transaction, not at index
creation):

```sql
SET LOCAL ivfflat.probes = 10;
```

Higher `probes` = better recall, slower query. `10` is the recommended
balance for this catalogue size.

### 2.2 `embeddings.embedding_runs`

Append-only audit log. One row per pipeline invocation (including
short-circuits and failures). The user backend never reads this table.

```sql
CREATE TABLE IF NOT EXISTS embeddings.embedding_runs (
  embedding_run_id     BIGSERIAL   PRIMARY KEY,

  model_id             BIGINT      NOT NULL,
  url_registry_id      BIGINT,

  triggered_by         TEXT        NOT NULL
                       CHECK (triggered_by IN (
                         'first_embed',
                         'run_b_updated',
                         'run_c_updated',
                         'manual',
                         'model_change'
                       )),

  status               TEXT        NOT NULL DEFAULT 'running'
                       CHECK (status IN (
                         'running',
                         'completed',
                         'failed',
                         'skipped_unchanged',
                         'skipped_no_signal'
                       )),

  prior_document_hash  TEXT,
  new_document_hash    TEXT,
  prior_run_b_count    INT,
  new_run_b_count      INT,
  prior_run_c_count    INT,
  new_run_c_count      INT,
  trimmed_entry_count  INT,

  embedding_model      TEXT,
  embedding_dim        INT,

  error_message        TEXT,

  started_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at          TIMESTAMPTZ
);

COMMENT ON TABLE embeddings.embedding_runs IS
  'Audit log — one row per call to run_embedding_for_model. Captures every '
  'outcome including skipped-unchanged (hash match) and skipped-no-signal '
  '(empty Run B + Run C). Used for monitoring, debugging, and the Sutradhar '
  'console embeddings panel.';

CREATE INDEX IF NOT EXISTS embedding_runs_model_id_idx
  ON embeddings.embedding_runs (model_id, started_at DESC);

CREATE INDEX IF NOT EXISTS embedding_runs_status_idx
  ON embeddings.embedding_runs (status, started_at DESC);
```

### 2.3 `embeddings.embedding_queue`

Pending re-embedding jobs. First embeds bypass this and fire inline; every
re-embed flows through here. The queue is drained by `queue_worker_loop` in
the admin backend.

```sql
CREATE TABLE IF NOT EXISTS embeddings.embedding_queue (
  queue_id          BIGSERIAL   PRIMARY KEY,

  model_id          BIGINT      NOT NULL,
  url_registry_id   BIGINT,

  reason            TEXT        NOT NULL
                    CHECK (reason IN (
                      'run_b_updated',
                      'run_c_updated',
                      'manual',
                      'model_change'
                    )),

  status            TEXT        NOT NULL DEFAULT 'pending'
                    CHECK (status IN (
                      'pending',
                      'claimed',
                      'done',
                      'failed'
                    )),

  claimed_at        TIMESTAMPTZ,
  claimed_by        TEXT,

  queued_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at      TIMESTAMPTZ,
  error_message     TEXT
);

COMMENT ON TABLE embeddings.embedding_queue IS
  'Pending re-embedding jobs. First embeds fire inline from run_c_engine; '
  're-embeds enqueue here. The queue_worker_loop in the admin backend claims '
  'pending rows (FOR UPDATE SKIP LOCKED), runs run_embedding_for_model, and '
  'marks done/failed. Stale claimed rows are released by release_stale_claims '
  'after QUEUE_CLAIM_TIMEOUT_SECONDS.';
```

#### Indexes

```sql
-- Prevent duplicate active jobs for the same phone.
-- This is what makes enqueue_reembed safe to call from multiple triggers.
CREATE UNIQUE INDEX IF NOT EXISTS embedding_queue_active_per_model
  ON embeddings.embedding_queue (model_id)
  WHERE status IN ('pending', 'claimed');

-- Worker claim query (FIFO across pending).
CREATE INDEX IF NOT EXISTS embedding_queue_pending_idx
  ON embeddings.embedding_queue (queued_at)
  WHERE status = 'pending';

-- Reaper query (find stale claims).
CREATE INDEX IF NOT EXISTS embedding_queue_claimed_idx
  ON embeddings.embedding_queue (claimed_at)
  WHERE status = 'claimed';
```

---

## 3. Grants (the security boundary)

The grants are **what makes the pipeline architecturally safe**, regardless of
RLS. The user backend physically cannot write to `embeddings.*`; it cannot
even read the audit log or the queue.

> **Role assumptions.** This file assumes two database roles exist:
> `admin_backend` (admin pipeline service role, full write) and
> `user_backend_rw` (public service role, narrow read). If different names
> are used in your environment, substitute accordingly.

### 3.1 Admin backend (full read/write on `embeddings.*`)

```sql
GRANT USAGE ON SCHEMA embeddings TO admin_backend;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON ALL TABLES IN SCHEMA embeddings
  TO admin_backend;

GRANT USAGE, SELECT
  ON ALL SEQUENCES IN SCHEMA embeddings
  TO admin_backend;

-- Make future tables/sequences in this schema inherit the same grants
ALTER DEFAULT PRIVILEGES IN SCHEMA embeddings
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO admin_backend;

ALTER DEFAULT PRIVILEGES IN SCHEMA embeddings
  GRANT USAGE, SELECT ON SEQUENCES TO admin_backend;
```

### 3.2 User backend (read-only on `phone_embeddings` only)

```sql
GRANT USAGE ON SCHEMA embeddings TO user_backend_rw;

-- Read the vector + minimal metadata for retrieval
GRANT SELECT ON embeddings.phone_embeddings TO user_backend_rw;

-- EXPLICITLY NOT GRANTED:
--   embeddings.embedding_runs   (audit log is admin-only)
--   embeddings.embedding_queue  (pipeline internals are admin-only)
```

### 3.3 Verify the grants

After applying §3.1 and §3.2, verify with these queries:

```sql
-- What can user_backend_rw see in embeddings?
SELECT table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = 'user_backend_rw'
  AND table_schema = 'embeddings'
ORDER BY table_name, privilege_type;
-- Expected: ONLY phone_embeddings | SELECT

-- What can admin_backend see in embeddings?
SELECT table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = 'admin_backend'
  AND table_schema = 'embeddings'
ORDER BY table_name, privilege_type;
-- Expected: SELECT/INSERT/UPDATE/DELETE on all three tables
```

### 3.4 Negative tests (must FAIL)

Run these as `user_backend_rw`. **Every one must error out.** These tests
prove the grant boundary is enforced at the database level, not just by
application convention.

```sql
-- Reject: write to phone_embeddings
INSERT INTO embeddings.phone_embeddings (model_id, embedding, document_hash,
                                         document_char_length, run_b_count, run_c_count)
VALUES (1, '[0.1, 0.2, 0.3, ...]'::vector(768), 'hash', 100, 0, 0);
-- ERROR: permission denied for table phone_embeddings

-- Reject: read embedding_runs
SELECT * FROM embeddings.embedding_runs LIMIT 1;
-- ERROR: permission denied for table embedding_runs

-- Reject: read embedding_queue
SELECT * FROM embeddings.embedding_queue LIMIT 1;
-- ERROR: permission denied for table embedding_queue
```

---

## 4. Operational queries

Queries the embedding pipeline (and admin tooling) run during normal
operation. None of these create or modify schema — they are reference SQL
the pipeline code will execute.

### 4.1 Upsert a phone embedding (post Gemini call)

```sql
INSERT INTO embeddings.phone_embeddings (
  model_id, embedding, embedding_model, embedding_dim,
  document_text, document_hash, document_char_length, document_token_estimate,
  run_b_count, run_c_count, trimmed_entry_count, embedded_at
) VALUES (
  $1, $2::vector(768), $3, $4,
  $5, $6, $7, $8,
  $9, $10, $11, now()
)
ON CONFLICT (model_id) DO UPDATE SET
  embedding               = EXCLUDED.embedding,
  embedding_model         = EXCLUDED.embedding_model,
  embedding_dim           = EXCLUDED.embedding_dim,
  document_text           = EXCLUDED.document_text,
  document_hash           = EXCLUDED.document_hash,
  document_char_length    = EXCLUDED.document_char_length,
  document_token_estimate = EXCLUDED.document_token_estimate,
  run_b_count             = EXCLUDED.run_b_count,
  run_c_count             = EXCLUDED.run_c_count,
  trimmed_entry_count     = EXCLUDED.trimmed_entry_count,
  embedded_at             = EXCLUDED.embedded_at;
```

### 4.2 User-backend KNN query (the retrieval primitive)

Run within the hard-filtered candidate set produced by the recommendation
orchestrator. Set `probes` once per transaction.

```sql
SET LOCAL ivfflat.probes = 10;

SELECT
  pe.model_id,
  1 - (pe.embedding <=> $query_vector::vector(768)) AS similarity
FROM embeddings.phone_embeddings pe
WHERE pe.model_id = ANY($candidate_model_ids::bigint[])
ORDER BY pe.embedding <=> $query_vector::vector(768)
LIMIT 20;
```

> **Critical join path for Run B reads.** `pipeline.phone_experiences`
> has no `model_id` column. The link from `model_id` to experience rows
> goes through `pipeline.db_commit_runs`:
> `phone_experiences.url_registry_id = db_commit_runs.url_registry_id`
> where `db_commit_runs.model_id = $model_id AND status = 'completed'`.
> `pipeline.inference_entries` has `model_id` directly — no join needed.
> See `EMBEDDING_PIPELINE_DEV_ROADMAP.md` EM2 for the full query.

> **Note on `.rpc()` vs raw SQL.** The Supabase Python client does not
> express the `<=>` cosine-distance operator directly. The recommendation
> engine's `embeddings_repository.py` either calls a Postgres function
> (RPC) or uses the Supabase `postgrest` raw SQL path. The RPC wrapper
> can live in this file when defined — see §6 below for a placeholder.

### 4.3 Enqueue a re-embed job

```sql
-- Returns NULL if a pending/claimed row already exists for this model_id
-- (the partial UNIQUE index blocks the insert; the ON CONFLICT clause
-- swallows it).
INSERT INTO embeddings.embedding_queue
  (model_id, url_registry_id, reason)
VALUES
  ($1, $2, $3)
ON CONFLICT DO NOTHING
RETURNING queue_id;
```

### 4.4 Worker: claim the next pending row

```sql
WITH next_row AS (
  SELECT queue_id
  FROM   embeddings.embedding_queue
  WHERE  status = 'pending'
  ORDER  BY queued_at ASC
  LIMIT  1
  FOR UPDATE SKIP LOCKED
)
UPDATE embeddings.embedding_queue q
SET    status     = 'claimed',
       claimed_at = now(),
       claimed_by = $1
FROM   next_row
WHERE  q.queue_id = next_row.queue_id
RETURNING q.*;
```

`FOR UPDATE SKIP LOCKED` is what makes this safe under multiple concurrent
workers. Each worker claims a distinct row without blocking.

### 4.5 Worker: mark done / failed

```sql
-- Done
UPDATE embeddings.embedding_queue
SET    status       = 'done',
       processed_at = now()
WHERE  queue_id = $1;

-- Failed
UPDATE embeddings.embedding_queue
SET    status        = 'failed',
       processed_at  = now(),
       error_message = LEFT($2, 1000)
WHERE  queue_id = $1;
```

### 4.6 Reaper: release stale claims

Stuck `claimed` rows (a worker died mid-job) are released back to `pending`
after a configurable timeout. Run on a periodic tick.

```sql
UPDATE embeddings.embedding_queue
SET    status     = 'pending',
       claimed_at = NULL,
       claimed_by = NULL
WHERE  status     = 'claimed'
  AND  claimed_at < now() - interval '10 minutes'  -- QUEUE_CLAIM_TIMEOUT_SECONDS = 600
RETURNING queue_id, model_id;
```

### 4.7 Enqueue every phone (for a model change)

Used after upgrading the embedding model. Enqueues a row for every phone
that has either an existing embedding **or** committed Run B/Run C data.

```sql
INSERT INTO embeddings.embedding_queue (model_id, url_registry_id, reason)
SELECT p.model_id, NULL, 'model_change'
FROM   mobile_specs.phones p
WHERE  NOT EXISTS (
  -- Skip phones that already have a pending/claimed job
  SELECT 1 FROM embeddings.embedding_queue q
  WHERE  q.model_id = p.model_id
    AND  q.status IN ('pending', 'claimed')
);
```

---

## 5. Monitoring queries

Useful for the Sutradhar console "Embeddings" panel and for operational
dashboards.

### 5.1 Per-phone embedding state

```sql
SELECT
  p.model_id,
  b.brand_name,
  p.model_name,
  pe.embedded_at,
  pe.run_b_count,
  pe.run_c_count,
  pe.trimmed_entry_count,
  pe.embedding_model,
  q.status AS queue_status,
  q.reason AS queue_reason,
  q.queued_at,
  q.claimed_at
FROM   mobile_specs.phones p
JOIN   public.brands b USING (brand_id)
LEFT   JOIN embeddings.phone_embeddings pe USING (model_id)
LEFT   JOIN embeddings.embedding_queue   q  ON  q.model_id = p.model_id
                                            AND q.status   IN ('pending', 'claimed')
WHERE  p.model_id = $1;
```

### 5.2 Recent audit history for a phone

```sql
SELECT
  embedding_run_id,
  triggered_by,
  status,
  prior_document_hash, new_document_hash,
  prior_run_b_count,   new_run_b_count,
  prior_run_c_count,   new_run_c_count,
  trimmed_entry_count,
  error_message,
  started_at,
  finished_at,
  EXTRACT(EPOCH FROM (finished_at - started_at)) AS duration_seconds
FROM embeddings.embedding_runs
WHERE model_id = $1
ORDER BY started_at DESC
LIMIT 20;
```

### 5.3 Catalogue coverage report

```sql
SELECT
  COUNT(p.model_id)                                          AS total_phones,
  COUNT(pe.model_id)                                         AS phones_with_embedding,
  COUNT(p.model_id) - COUNT(pe.model_id)                     AS phones_without_embedding,
  ROUND(100.0 * COUNT(pe.model_id) / NULLIF(COUNT(p.model_id), 0), 2)
                                                             AS coverage_pct,
  AVG(pe.run_b_count)                                        AS avg_run_b_per_phone,
  AVG(pe.run_c_count)                                        AS avg_run_c_per_phone,
  SUM(CASE WHEN pe.trimmed_entry_count > 0 THEN 1 ELSE 0 END)
                                                             AS phones_with_trims
FROM   mobile_specs.phones p
LEFT   JOIN embeddings.phone_embeddings pe USING (model_id);
```

### 5.4 Queue depth and worker health

```sql
SELECT
  status,
  COUNT(*)                                                   AS row_count,
  MIN(queued_at)                                             AS oldest_queued_at,
  MIN(claimed_at)                                            AS oldest_claimed_at,
  MAX(EXTRACT(EPOCH FROM (now() - claimed_at)))::INT
                                                             AS oldest_claim_age_seconds
FROM embeddings.embedding_queue
GROUP BY status
ORDER BY status;
```

A healthy queue has `pending` rows < ~50 and no `claimed` row older than
`QUEUE_CLAIM_TIMEOUT_SECONDS` (the reaper hasn't fired).

### 5.5 Failed runs in the last 24h

```sql
SELECT
  er.model_id,
  b.brand_name,
  p.model_name,
  er.triggered_by,
  er.error_message,
  er.started_at
FROM   embeddings.embedding_runs er
JOIN   mobile_specs.phones      p  USING (model_id)
JOIN   public.brands            b  USING (brand_id)
WHERE  er.status     = 'failed'
  AND  er.started_at > now() - interval '24 hours'
ORDER  BY er.started_at DESC;
```

### 5.6 Vectors that don't look unit-normalized (safety check)

Every vector should have L2 norm ≈ 1.0. Anything outside `[0.99, 1.01]` is a
bug in the pipeline.

```sql
-- pgvector exposes the norm via the <#> negative-inner-product operator
-- against the same vector (a · a = ||a||²).
SELECT
  model_id,
  SQRT(ABS(embedding <#> embedding)) AS l2_norm
FROM   embeddings.phone_embeddings
WHERE  SQRT(ABS(embedding <#> embedding)) NOT BETWEEN 0.99 AND 1.01
LIMIT 50;
```

---

## 6. Optional — RPC wrapper for the user backend KNN query

The Supabase Python client cannot express the `<=>` operator directly. The
clean solution is a Postgres function the client invokes via `.rpc()`.

```sql
CREATE OR REPLACE FUNCTION embeddings.search_phones_by_vector(
  query_vector vector(768),
  candidate_ids bigint[],
  probes int DEFAULT 10,
  result_limit int DEFAULT 20
)
RETURNS TABLE (
  model_id   bigint,
  similarity double precision
)
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  -- Set probes for this transaction only; does not affect other queries.
  PERFORM set_config('ivfflat.probes', probes::text, true);

  RETURN QUERY
  SELECT
    pe.model_id,
    1 - (pe.embedding <=> query_vector)::double precision AS similarity
  FROM   embeddings.phone_embeddings pe
  WHERE  pe.model_id = ANY(candidate_ids)
  ORDER  BY pe.embedding <=> query_vector
  LIMIT  result_limit;
END;
$$;

GRANT EXECUTE ON FUNCTION embeddings.search_phones_by_vector(
  vector(768), bigint[], int, int
) TO user_backend_rw;
```

Then from Python:

```python
result = client.schema("embeddings").rpc(
    "search_phones_by_vector",
    {
        "query_vector":  query_vec_list,
        "candidate_ids": candidate_ids,
        "probes":        10,
        "result_limit":  20,
    },
).execute()
```

This isolates the SQL from the application code and keeps the `<=>` operator
out of the Python client. Add it when the recommendation engine's
`embeddings_repository.py` is built.

---

## 7. Rollback (developer-only — do not run in production)

If the embedding pipeline needs to be torn down during development (e.g. to
restart from a clean schema):

```sql
-- Drop in reverse dependency order
DROP FUNCTION IF EXISTS embeddings.search_phones_by_vector(vector(768), bigint[], int, int);
DROP TABLE    IF EXISTS embeddings.embedding_queue;
DROP TABLE    IF EXISTS embeddings.embedding_runs;
DROP TABLE    IF EXISTS embeddings.phone_embeddings;
DROP SCHEMA   IF EXISTS embeddings;
-- Optionally:
-- DROP EXTENSION IF EXISTS vector;   -- only if no other schema uses pgvector
```

**Do not run any of the above against production.** Once the user backend
depends on `embeddings.phone_embeddings`, dropping it is a catastrophic
operation.

---

## 8. Change log

Append every schema change to this section with date, author, and a one-line
description. Migrations applied to production must be reflected here.

| Date | Author | Change |
|------|--------|--------|
| 2026-05-29 | Antigravity / Sanket | EM0 — Applied §1 (pgvector + embeddings schema), §2 (phone_embeddings, embedding_runs, embedding_queue + all indexes incl. ivfflat lists=32 + partial UNIQUE on embedding_queue), §3 (grants: service_role=full, authenticated+anon=SELECT on phone_embeddings only), §6 (search_phones_by_vector RPC). Roles mapped: admin_backend→service_role, user_backend_rw→authenticated. Project: wpdnncabcyoelslhtqub (ap-south-1). |
