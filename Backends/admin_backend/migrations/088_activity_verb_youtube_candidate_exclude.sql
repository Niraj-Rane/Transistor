-- =====================================================================
-- Migration 88 - admin.admin_activity_log action_type enum update  Status: APPLIED.
-- =====================================================================
-- The YouTube ban feature was removed and replaced by the candidate
-- exclude/undo mechanism (pipeline.youtube_search_candidates.exclude, driven by
-- POST /admin/youtube/candidate/{id}/exclude). This migration retires the dead
-- 'youtube_video_ban' verb from the activity-log CHECK enum and adds
-- 'youtube_candidate_exclude' so the exclude/undo action can be recorded.
--
-- Safe: the activity log contains no rows using either verb at migration time,
-- so no data rewrite is required — this only swaps the allowed-value set.
-- =====================================================================

ALTER TABLE admin.admin_activity_log
    DROP CONSTRAINT IF EXISTS chk_activity_action_type;

ALTER TABLE admin.admin_activity_log
    ADD CONSTRAINT chk_activity_action_type CHECK (action_type IN (
        'review_session_start','review_session_close',
        'spec_override','conflict_resolve','spec_approve',
        'experience_edit','experience_suppress','experience_restore','experience_approve',
        'staging_resolve','staging_reset','staging_manual_add','staging_manual_delete',
        'commit',
        'scrape_trigger','youtube_search','youtube_fetch_transcripts','youtube_candidate_exclude','youtube_video_delete',
        'run_a_trigger','run_b_trigger','run_c_trigger','normalize_trigger','enrich_trigger','embed_trigger',
        'phone_register','image_ingest','image_assign','image_approve','image_deny',
        'admin_create','admin_update','admin_deactivate','api_key_set','api_key_delete',
        'login','logout','password_change',
        'other'
    ));
