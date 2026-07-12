-- =====================================================================
-- Migration 80 - pipeline.claim_next_job + reap_stale_jobs  (A2 worker primitives)
-- Status: APPLIED (080_pipeline_jobs_claim_fn).
-- =====================================================================
-- claim_next_job(worker_id):
--   The heart of A2. Atomically claims the single highest-priority queued job.
--   FOR UPDATE SKIP LOCKED is what makes this race-free across ANY number of
--   concurrent workers: each caller locks and claims a DIFFERENT row, and never
--   blocks waiting on another caller's lock. Returns the claimed row (status now
--   'claimed', worker_id set, attempts incremented), or zero rows if the queue is
--   empty (the worker then sleeps and polls again).
--
--   Single worker today, but the primitive is already multi-worker-correct, so
--   adding a second worker later needs no change here.
--
-- reap_stale_jobs(stale_seconds):
--   Crash recovery. A worker that dies mid-run leaves a row stuck in
--   'claimed'/'running' with an old locked_at. This resets such rows with retry
--   budget left back to 'queued' (another worker picks them up) and marks
--   out-of-retries rows 'failed'. Run periodically (e.g. from the worker loop or a
--   scheduled task). Returns (requeued, failed) counts for observability.
-- =====================================================================

CREATE OR REPLACE FUNCTION pipeline.claim_next_job(p_worker_id text)
RETURNS SETOF pipeline.pipeline_jobs
LANGUAGE sql
AS $$
    UPDATE pipeline.pipeline_jobs
       SET status     = 'claimed',
           worker_id  = p_worker_id,
           locked_at  = now(),
           attempts   = attempts + 1
     WHERE job_id = (
             SELECT job_id
               FROM pipeline.pipeline_jobs
              WHERE status = 'queued'
              ORDER BY priority ASC, created_at ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
           )
    RETURNING *;
$$;

CREATE OR REPLACE FUNCTION pipeline.reap_stale_jobs(p_stale_seconds integer DEFAULT 900)
RETURNS TABLE(requeued int, failed int)
LANGUAGE plpgsql
AS $$
DECLARE
    v_requeued int;
    v_failed   int;
BEGIN
    WITH stale AS (
        SELECT job_id, attempts, max_attempts
          FROM pipeline.pipeline_jobs
         WHERE status IN ('claimed','running')
           AND locked_at < now() - make_interval(secs => p_stale_seconds)
    ),
    requeue AS (
        UPDATE pipeline.pipeline_jobs j
           SET status = 'queued', worker_id = NULL, locked_at = NULL
          FROM stale s
         WHERE j.job_id = s.job_id
           AND s.attempts < s.max_attempts
        RETURNING j.job_id
    ),
    fail AS (
        UPDATE pipeline.pipeline_jobs j
           SET status = 'failed', finished_at = now(),
               error = COALESCE(j.error, 'reaped: worker died and retries exhausted')
          FROM stale s
         WHERE j.job_id = s.job_id
           AND s.attempts >= s.max_attempts
        RETURNING j.job_id
    )
    SELECT (SELECT count(*) FROM requeue), (SELECT count(*) FROM fail)
      INTO v_requeued, v_failed;

    requeued := v_requeued;
    failed   := v_failed;
    RETURN NEXT;
END $$;
