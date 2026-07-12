-- =====================================================================
-- Migration 95 - user.user_activity_log (D5 — user-side analogue of A0)   Status: APPLIED (via Supabase MCP).
-- =====================================================================
-- The user-side counterpart to admin.admin_activity_log. One append-only row per
-- meaningful user action (a query run, a recommendation viewed, a profile/mode
-- change), written fire-and-forget from the user backend. This is the D4/D6
-- source of truth for "what did THIS user do", which analytics_events cannot be:
-- analytics_events is keyed by conversation/session, not user_id, so it can't
-- answer per-user questions or drive abuse detection. This table is keyed by
-- user_id (the resolved conversation owner, anonymous or registered).
--
-- Design (mirrors A0):
--   * append-only (no updates/deletes in normal operation)
--   * user_id: the resolved app_users.user_id (NOT null — every action has an
--     owner; anonymous conversations get an anon-resolved owner)
--   * action_type: coarse verb enum (text+CHECK, easy to extend)
--   * conversation_id / target_kind / target_label: what the action touched,
--     denormalised so D4 renders without extra joins
--   * tokens_in / tokens_out: OPTIONAL per-action token cost (D6). Most actions
--     leave these null; LLM/embedding-bearing actions stamp them so per-user
--     token totals can be summed straight from this one table.
--   * model: which Gemini model the tokens were spent on (D6 cost attribution)
--   * metadata jsonb: free-form extra context
--   * created_at: timeline sort key (indexed desc)
-- =====================================================================

CREATE TABLE IF NOT EXISTS "user".user_activity_log (
    activity_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id         uuid NOT NULL,
    conversation_id uuid,
    action_type     text NOT NULL,
    target_kind     text,
    target_id       text,
    target_label    text,
    tokens_in       integer,          -- D6: optional per-action prompt tokens
    tokens_out      integer,          -- D6: optional per-action output tokens
    model           text,             -- D6: model the tokens were spent on
    metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at      timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_user_activity_action_type CHECK (action_type IN (
        'funnel_start',          -- user began the phone-finder funnel
        'query_run',             -- user answered a question / ran a turn
        'open_query',            -- user submitted a free-text open query
        'recommendation_served', -- a shortlist was generated & shown
        'qa_asked',              -- post-recommendation follow-up question
        'new_search',            -- user restarted the funnel
        'profile_updated',       -- buyer profile changed
        'mode_used',             -- standard/thinking mode conversation started
        'embedding_generated',   -- query embedding computed (carries tokens)
        'llm_call',              -- any other chat/recommendation LLM call (tokens)
        'other'
    ))
);

CREATE INDEX IF NOT EXISTS idx_user_activity_user
    ON "user".user_activity_log (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_activity_created_desc
    ON "user".user_activity_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_activity_action
    ON "user".user_activity_log (action_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_activity_conversation
    ON "user".user_activity_log (conversation_id, created_at DESC);
-- D6: partial index over token-bearing rows for fast per-user token rollups.
CREATE INDEX IF NOT EXISTS idx_user_activity_tokens
    ON "user".user_activity_log (user_id, created_at DESC)
    WHERE tokens_in IS NOT NULL OR tokens_out IS NOT NULL;

COMMENT ON TABLE "user".user_activity_log IS
    'D5: append-only per-user action timeline (user-side analogue of admin_activity_log). Written fire-and-forget from the user backend; read by D4 per-user monitoring and D6 token attribution.';

-- Grants — mirror the existing user.* model. The user backend writes as
-- user_backend_rw; the admin backend (service_role) reads for D4/D6 and bypasses
-- grants but is listed explicitly for clarity.
GRANT INSERT, SELECT, UPDATE, DELETE ON "user".user_activity_log TO user_backend_rw;
GRANT INSERT, SELECT, UPDATE, DELETE ON "user".user_activity_log TO anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE "user".user_activity_log_activity_id_seq TO user_backend_rw, anon, authenticated;
