-- =====================================================================
-- Migration 79 - pipeline.pipeline_jobs  (A2 job queue)
-- Status: APPLIED (079_pipeline_jobs).
-- =====================================================================
-- PURPOSE
--   Get the pipeline OFF the HTTP request path. Today POST /extraction/run-all
--   (and run-a, run-b) executes the entire pipeline synchronously inside the
--   request, which forces --workers 1 and means multiple admins triggering runs
--   at once produce uncontrolled parallel Gemini load.
--
--   A2 replaces "do the work in the request" with:
--     1. API resolves + gate-validates inputs (immediate 400/404/422 feedback),
--        then INSERTs a 'queued' row here and returns instantly.
--     2. A single worker process claims rows atomically (see migration 080's
--        claim_next_job) and runs the pipeline, writing live status to `progress`.
--   Concurrency is now capped by WORKER COUNT, not admin count -- the real
--   multi-admin-safety fix -- and --workers 1 is no longer load-bearing.
--
-- KEY COLUMNS
--   status         queued -> claimed -> running -> succeeded/failed/cancelled.
--                  'claimed' is separated from 'running' so the atomic claim is a
--                  clean transition distinct from "work actually started".
--   priority       lower = sooner. A quick normalise (50) can jump a long
--                  run_all (100) without waiting behind it.
--   payload        already-RESOLVED, already-gate-VALIDATED inputs (brand, model,
--                  resolved source/transcript ids, schema_version). The worker
--                  just executes; it never re-resolves or re-gates.
--   pipeline_run_id FK to pipeline_runs -> the existing Admin UI /run-status
--                  polling keeps working unchanged. This is the bridge that makes
--                  the frontend migration nearly free.
--   progress       jsonb home for the former in-memory trackers
--                  (_commit_progress / embed_progress / _yt_progress). Under a
--                  separate worker process, in-memory progress is invisible to the
--                  API; it must live on the row. (Roadmap A2 migration caveat.)
--   attempts/max_attempts  retry budget, consumed by claim + enforced by the reaper.
--   worker_id/locked_at    for the atomic claim and stale-lock recovery.
--   enqueued_by    which admin queued it. Key-agnostic: the future per-key pooling
--                  layer picks a Gemini/YouTube key per-CALL inside the worker,
--                  one level below the queue -- the job schema stays key-free.
--
-- Keys/tiers are deliberately NOT modelled here. The queue controls how many jobs
-- run; key selection is a separate lower layer (future A3.5 key-registry).
-- =====================================================================

CREATE TABLE IF NOT EXISTS pipeline.pipeline_jobs (
    job_id           bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    job_type         text         NOT NULL,   -- run_a | run_b | run_all | youtube_search | normalise | enrich | ...
    payload          jsonb        NOT NULL DEFAULT '{}'::jsonb,

    status           text         NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued','claimed','running','succeeded','failed','cancelled')),
    priority         smallint     NOT NULL DEFAULT 100,

    url_registry_id  integer      REFERENCES pipeline.url_registry(url_id) ON DELETE SET NULL,
    pipeline_run_id  uuid         REFERENCES pipeline.pipeline_runs(run_id) ON DELETE SET NULL,

    attempts         smallint     NOT NULL DEFAULT 0,
    max_attempts     smallint     NOT NULL DEFAULT 1,

    worker_id        text,
    locked_at        timestamptz,

    progress         jsonb,       -- live per-job progress (moved off in-memory trackers)
    result           jsonb,       -- terminal success payload
    error            text,        -- terminal failure message

    enqueued_by      text,        -- admin identity (for future per-key pooling / audit)

    created_at       timestamptz  NOT NULL DEFAULT now(),
    updated_at       timestamptz  NOT NULL DEFAULT now(),
    started_at       timestamptz,
    finished_at      timestamptz
);

-- Partial index on the claim hot-path: only queued rows, in claim order.
CREATE INDEX IF NOT EXISTS idx_pipeline_jobs_claim
    ON pipeline.pipeline_jobs (priority ASC, created_at ASC)
    WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS idx_pipeline_jobs_status
    ON pipeline.pipeline_jobs (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_pipeline_jobs_phone
    ON pipeline.pipeline_jobs (url_registry_id, created_at DESC);

-- updated_at auto-touch on every UPDATE.
CREATE OR REPLACE FUNCTION pipeline.trg_pipeline_jobs_touch()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_pipeline_jobs_updated_at ON pipeline.pipeline_jobs;
CREATE TRIGGER trg_pipeline_jobs_updated_at
    BEFORE UPDATE ON pipeline.pipeline_jobs
    FOR EACH ROW EXECUTE FUNCTION pipeline.trg_pipeline_jobs_touch();

COMMENT ON TABLE pipeline.pipeline_jobs IS
    'A2 job queue. API endpoints resolve+gate-validate inputs then INSERT a queued row and return instantly. A single worker process claims rows via claim_next_job (UPDATE ... FOR UPDATE SKIP LOCKED), runs the pipeline, and writes live status to the progress column. pipeline_run_id bridges to pipeline_runs so the existing /run-status polling keeps working. payload carries already-resolved, already-validated inputs plus enqueued_by (for the future per-key pooling layer).';
