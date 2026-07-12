-- =====================================================================
-- Migration 87 - admin.admin_activity_log   Status: APPLIED.
-- =====================================================================
-- The unified action-history feed for the Admin Action History dashboard.
-- Nothing like this existed: admin actions were scattered across
-- admin_field_overrides / admin_experience_overrides / admin_review_sessions
-- with no single queryable timeline. This table is that timeline: one
-- append-only row per meaningful admin action, written fire-and-forget from the
-- API layer via admin_activity_repository.log_admin_action().
--
-- Design:
--   * append-only (no updates/deletes in normal operation)
--   * admin_id FK -> admin.admins (nullable: system/automated actions have none)
--   * admin_username: denormalised snapshot so the row survives an admin
--     rename/delete and the dashboard never has to join to render "who"
--   * action_type: coarse verb enum (text+CHECK, easy to extend)
--   * target_kind / target_id / target_label: what the action touched,
--     denormalised so the dashboard renders without joining pipeline tables
--   * phone_id: optional link to phone_lifecycle ("who last touched this phone")
--   * metadata jsonb: free-form extra context (old/new value, counts, etc.)
--   * created_at: the timeline sort key (indexed desc)
-- =====================================================================

CREATE TABLE IF NOT EXISTS admin.admin_activity_log (
    activity_id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    admin_id       uuid REFERENCES admin.admins(admin_id) ON DELETE SET NULL,
    admin_username text,
    action_type    text NOT NULL,
    target_kind    text,
    target_id      text,
    target_label   text,
    phone_id       bigint REFERENCES pipeline.phone_lifecycle(phone_id) ON DELETE SET NULL,
    metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,
    ip_address     inet,
    created_at     timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_activity_action_type CHECK (action_type IN (
        'review_session_start','review_session_close',
        'spec_override','conflict_resolve','spec_approve',
        'experience_edit','experience_suppress','experience_restore','experience_approve',
        'staging_resolve','staging_reset','staging_manual_add','staging_manual_delete',
        'commit',
        'scrape_trigger','youtube_search','youtube_fetch_transcripts','youtube_video_ban','youtube_video_delete',
        'run_a_trigger','run_b_trigger','run_c_trigger','normalize_trigger','enrich_trigger','embed_trigger',
        'phone_register','image_ingest','image_assign','image_approve','image_deny',
        'admin_create','admin_update','admin_deactivate','api_key_set','api_key_delete',
        'login','logout','password_change',
        'other'
    ))
);

CREATE INDEX IF NOT EXISTS idx_activity_created_desc
    ON admin.admin_activity_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_admin
    ON admin.admin_activity_log (admin_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_phone
    ON admin.admin_activity_log (phone_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_action_type
    ON admin.admin_activity_log (action_type, created_at DESC);

COMMENT ON TABLE admin.admin_activity_log IS
    'Append-only unified timeline of admin actions. Written fire-and-forget from the API layer; read by the Admin Action History dashboard.';
