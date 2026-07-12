-- =====================================================================
-- Migration 90 - upstream-track coherence for the two committed phones
-- Status: APPLIED (via Supabase MCP).
-- =====================================================================
-- CONTEXT
--   Phones 145 and 872 were committed via the original hand-backfill in
--   migration 084, which set commit_status='committed', model_id, and
--   embedding_status='done' - but left their UPSTREAM authoritative tracks
--   (run_a/run_b/normalization/youtube) at their column defaults ('pending' /
--   'not_started'). The B1 backfill (migration 089) deliberately EXCLUDED these
--   two phones to protect their committed state, so those stale upstream defaults
--   remained. On the Phone Status dashboard this read as the logically-impossible
--   "committed phone with Run A pending".
--
--   A committed phone has, by definition, passed Run A -> Run B -> normalization
--   -> review -> commit. Both phones have the corresponding audit rows
--   (spec_extraction_output, phone_experiences, normalized_spec_json all present),
--   so this migration advances their upstream tracks to the terminal-good values
--   their committed state implies. commit_status, model_id, committed_at, and
--   embedding_status are NOT touched - they are already correct.
--
-- SAFETY
--   * Scoped to exactly phone_id IN (145, 872).
--   * Only sets tracks to terminal-good values justified by existing audit rows.
--   * Idempotent: guarded so it only advances from the stale default value.
--   * Derived tracks (scrape_status, review_status) are NOT touched.
--   * enrichment_status is left as-is ('not_applicable'): neither phone ran
--     enrichment, and 'not_applicable' is correct for the skip-enrichment path.
-- =====================================================================

BEGIN;

UPDATE pipeline.phone_lifecycle
SET run_a_status         = CASE WHEN run_a_status = 'pending'         THEN 'done'              ELSE run_a_status END,
    run_b_status         = CASE WHEN run_b_status = 'pending'         THEN 'done'              ELSE run_b_status END,
    normalization_status = CASE WHEN normalization_status = 'pending' THEN 'done'              ELSE normalization_status END,
    youtube_status       = CASE WHEN youtube_status = 'not_started'   THEN 'transcripts_ready' ELSE youtube_status END,
    updated_at           = now()
WHERE phone_id IN (145, 872);

COMMIT;
