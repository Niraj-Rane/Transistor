-- =====================================================================
-- Migration 76 - pipeline.gemini_call_log
-- A0 INSTRUMENTATION: durable per-attempt log of every Gemini API call.
-- Status: APPLIED (076_gemini_call_log).
-- =====================================================================
-- PURPOSE
--   "Instrument before optimizing." Every semaphore/backoff/timeout value in
--   the pipeline was tuned by watching failures, not by measuring. This table
--   is the measurement. It records ONE ROW PER ATTEMPT (not per logical call)
--   funnelled through gemini_client._retry_with_backoff, so the real usage
--   shape survives the frequent dev-time backend restarts that an in-memory
--   counter cannot.
--
-- WHY PER-ATTEMPT (not per final outcome)
--   The single most valuable unknown is retry PRESSURE: how often retries fire
--   and how deep 503 spikes go. That is exactly what drove the 3->5 attempt and
--   45->180s timeout changes, all guessed. Per-attempt rows with a shared
--   call_group_id + attempt_number reconstruct spike depth and duration
--   directly, and make A3's governor before/after comparison quantitative.
--   A logical call = all rows sharing one call_group_id; its final outcome is
--   the outcome of its highest attempt_number row.
--
-- WHY DEDICATED TABLE (not extend experience_extraction_runs)
--   experience_extraction_runs only covers Run B Stage 1. Run A, Stage 2,
--   enrichment, and translation are entirely uninstrumented today. This table
--   is call-site-agnostic: the `label` column carries the caller identity
--   (call_gemini_json / call_gemini_grounded / translate_to_english).
--
-- WRITE PATH
--   Fire-and-forget async insert (asyncio.create_task), same swallow-all
--   pattern as extraction_run_b._track(). A logging failure must NEVER crash
--   or slow an extraction call. All columns except call_group_id / attempt_number
--   / model / label / outcome are nullable by design: on a bare 429 with only a
--   google.rpc.Help detail (observed in the wild), quota fields stay NULL and
--   raw_error preserves the body so nothing is lost.
--
-- 429 PARSE NOTES (verified against live google-genai error bodies, 2026)
--   errors.ClientError.details -> {"error":{"code","message","status","details":[...]}}
--   The RPC details array lives at .details["error"]["details"] (double-nested).
--   Typed entries keyed by "@type":
--     google.rpc.QuotaFailure -> violations[]: quotaMetric, quotaId,
--                                quotaDimensions.model (key order NOT stable)
--     google.rpc.RetryInfo    -> retryDelay e.g. "34s" (string, trailing s)
--     google.rpc.Help         -> may be the ONLY detail present
--   QuotaFailure and RetryInfo may both be present, either, or neither.
--   Parser must be fully defensive; first live 429 logs raw_error at DEBUG.
--
-- OUTPUT: table only. Aggregated by GET /admin/diagnostics/usage.
-- =====================================================================

CREATE TABLE IF NOT EXISTS pipeline.gemini_call_log (
    call_log_id      bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- Groups all attempts of ONE logical call. Assigned in _retry_with_backoff
    -- before the first attempt. Final outcome = row with max(attempt_number).
    call_group_id    uuid         NOT NULL,
    attempt_number   smallint     NOT NULL,          -- 1-based

    called_at        timestamptz  NOT NULL DEFAULT now(),

    -- Call identity (both already available inside _retry_with_backoff).
    model            text         NOT NULL,          -- e.g. gemini-3.1-flash-lite
    label            text         NOT NULL,          -- caller: call_gemini_json / call_gemini_grounded / translate_to_english

    -- Outcome of THIS attempt.
    --   success        -> attempt returned normally
    --   rate_limit     -> 429 / GeminiRateLimitError
    --   transient      -> 5xx / timeout / GeminiTransientError
    --   non_retryable  -> 4xx / bad prompt / GeminiNonRetryableError
    outcome          text         NOT NULL
                     CHECK (outcome IN ('success','rate_limit','transient','non_retryable')),

    latency_ms       integer,                        -- wall time of this attempt (excludes pre-attempt backoff sleep)

    -- Token usage: populated on success only, extracted from
    -- response.usage_metadata. Nullable everywhere else.
    prompt_tokens    integer,
    output_tokens    integer,

    -- Failure detail: populated on rate_limit / transient / non_retryable.
    error_code       integer,                        -- HTTP-ish code (429/503/400...)
    quota_metric     text,                           -- e.g. .../generate_content_free_tier_requests
    quota_id         text,                           -- e.g. GenerateRequestsPerMinutePerProjectPerModel-FreeTier
    quota_model      text,                           -- quotaDimensions.model from the violation
    retry_delay_s    numeric,                        -- parsed from RetryInfo.retryDelay ("34s" -> 34)
    raw_error        text                            -- first ~500 chars of the raw error body (safety net)
);

-- Diagnostics queries filter by time and by (model, time). Two focused indexes.
CREATE INDEX IF NOT EXISTS idx_gemini_call_log_called_at
    ON pipeline.gemini_call_log (called_at DESC);

CREATE INDEX IF NOT EXISTS idx_gemini_call_log_model_called_at
    ON pipeline.gemini_call_log (model, called_at DESC);

-- Reconstruct a single logical call's attempt chain cheaply.
CREATE INDEX IF NOT EXISTS idx_gemini_call_log_group
    ON pipeline.gemini_call_log (call_group_id, attempt_number);

COMMENT ON TABLE pipeline.gemini_call_log IS
    'A0 instrumentation: one row per Gemini API attempt (grouped by call_group_id). '
    'Written fire-and-forget from gemini_client._retry_with_backoff. Feeds '
    'GET /admin/diagnostics/usage. Safe to truncate; purely observational.';
