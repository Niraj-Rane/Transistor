-- =====================================================================
-- Migration 91 - proxy_usage_log (B4)   Status: APPLIED (via Supabase MCP).
-- =====================================================================
-- One row per residential-proxy transcript-fetch ATTEMPT. Written fire-and-
-- forget from youtube_transcript_client.fetch_transcript_srt. No key/credential
-- material is ever stored - only host, sticky session id, and outcome.
--
-- Before this, proxy usage was completely unobserved: the transcript client used
-- the Decodo/Smartproxy residential proxy but recorded nothing. B4's dashboard
-- reads this table for request counts, success/failure rates, and sticky-session
-- reuse.
-- =====================================================================

CREATE TABLE IF NOT EXISTS pipeline.proxy_usage_log (
    usage_id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    requested_at    timestamptz NOT NULL DEFAULT now(),
    yt_video_id     text,
    proxy_host      text,
    session_id      text,               -- sticky session id (not a secret)
    attempt_number  smallint NOT NULL DEFAULT 1,
    outcome         text NOT NULL,      -- success | transient_error | content_failure | disabled
    error_class     text,               -- ProxyError | ConnectionError | Timeout | ...
    latency_ms      integer,
    language_code   text,               -- fetched transcript language, on success
    is_auto         boolean,            -- auto-generated captions, on success
    proxy_enabled   boolean NOT NULL DEFAULT true,  -- false = dev/no-proxy fallback
    CONSTRAINT chk_proxy_outcome CHECK (outcome IN (
        'success', 'transient_error', 'content_failure', 'disabled'
    ))
);

CREATE INDEX IF NOT EXISTS idx_proxy_usage_requested_at
    ON pipeline.proxy_usage_log (requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_proxy_usage_outcome
    ON pipeline.proxy_usage_log (outcome, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_proxy_usage_session
    ON pipeline.proxy_usage_log (session_id, requested_at DESC);

COMMENT ON TABLE pipeline.proxy_usage_log IS
    'B4: per-attempt residential-proxy usage for transcript fetching. Fire-and-forget writes from youtube_transcript_client. No credentials stored.';

-- Grants (service_role is the admin backend connection role).
GRANT INSERT, SELECT, UPDATE, DELETE ON pipeline.proxy_usage_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE pipeline.proxy_usage_log_usage_id_seq TO service_role;
