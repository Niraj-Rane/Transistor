-- =====================================================================
-- Migration 94 - user.page_views (D1 — self-hosted website traffic)   Status: APPLIED (via Supabase MCP).
-- =====================================================================
-- One row per page load, written fire-and-forget from the user backend's
-- POST /analytics/pageview beacon. This is the self-hosted alternative to
-- Google Analytics / Plausible: all traffic data stays inside Supabase so it
-- can join with user.app_users (D2 signups) and per-user drill-in (D4).
--
-- PRIVACY: no raw PII is stored. visitor_id is an anonymous frontend-generated
-- id (localStorage), referrer is reduced to its host only, no full query string
-- is kept, and the raw IP is never stored (only a coarse country, resolved
-- best-effort). user_id is filled only when the beacon request already carries
-- an authenticated session, for cost/behaviour attribution.
-- =====================================================================

CREATE TABLE IF NOT EXISTS "user".page_views (
    view_id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at     timestamptz NOT NULL DEFAULT now(),
    visitor_id     text,              -- anonymous stable browser id (not PII)
    session_uuid   uuid,              -- ties to the funnel session where present
    user_id        uuid,              -- resolved only if the request was authed
    path           text NOT NULL,     -- page path only, no PII query params
    referrer_host  text,              -- referrer DOMAIN only (privacy)
    device         text,              -- coarse bucket: mobile | tablet | desktop | bot | unknown
    country        text,              -- best-effort 2-letter code
    is_bot         boolean NOT NULL DEFAULT false,
    CONSTRAINT chk_page_views_device CHECK (
        device IS NULL OR device IN ('mobile','tablet','desktop','bot','unknown')
    )
);

-- Time-window scans (every dashboard query is "since X, newest first").
CREATE INDEX IF NOT EXISTS idx_page_views_created_at
    ON "user".page_views (created_at DESC);
-- Unique-visitor + top-path aggregations within a window.
CREATE INDEX IF NOT EXISTS idx_page_views_visitor
    ON "user".page_views (visitor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_page_views_path
    ON "user".page_views (path, created_at DESC);
-- Per-user drill-in (D4) — partial index, only authed rows.
CREATE INDEX IF NOT EXISTS idx_page_views_user
    ON "user".page_views (user_id, created_at DESC) WHERE user_id IS NOT NULL;

COMMENT ON TABLE "user".page_views IS
    'D1: self-hosted website traffic. One row per page load from the /analytics/pageview beacon. No raw PII; visitor_id anonymous, referrer host-only, no IP stored.';

-- Grants — mirror the existing user.* table model. The user backend connects as
-- user_backend_rw (writes the beacon); service_role (admin backend) reads for the
-- dashboard and bypasses grants but is granted explicitly for clarity.
GRANT INSERT, SELECT, UPDATE, DELETE ON "user".page_views TO user_backend_rw;
GRANT INSERT, SELECT, UPDATE, DELETE ON "user".page_views TO anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE "user".page_views_view_id_seq TO user_backend_rw, anon, authenticated;
