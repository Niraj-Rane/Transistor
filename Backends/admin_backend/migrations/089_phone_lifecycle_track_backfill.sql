-- =====================================================================
-- Migration 89 - phone_lifecycle authoritative-track backfill (B1)
-- Status: APPLIED (via Supabase MCP).
-- =====================================================================
-- CONTEXT
--   Migration 084 created pipeline.phone_lifecycle and backfilled one IDENTITY
--   row per distinct registry phone (1108 rows), plus a hand-backfill of the two
--   originally-committed phones (phone_id 145, 872). But the per-track VALUES for
--   every other phone were left at their column defaults, so the Phone Status
--   dashboard (monitoring A1) showed the whole catalogue stuck at
--   run_a_status='pending', embedding_status='not_started', etc. - even for the
--   handful of phones that genuinely have run history in the audit tables.
--
--   This migration derives each AUTHORITATIVE track's current value from the
--   existing per-stage audit tables so the dashboard reflects reality. Going-
--   forward writes (services/status_tracker.py) already keep these correct; this
--   is a one-shot catch-up for pre-existing phones.
--
-- SCOPE / SAFETY
--   * Only the EIGHT authoritative tracks are written:
--       youtube_status, run_a_status, run_b_status, normalization_status,
--       enrichment_status, commit_status, embedding_status, images_status
--     (price_status has no audit source yet - left at default 'not_tracked'.)
--   * The two DERIVED tracks (scrape_status, review_status) are NEVER touched -
--     they are maintained by triggers (migrations 084/086).
--   * The two already-correct committed phones (145, 872) are EXCLUDED from every
--     UPDATE, so their hand-backfilled commit/embedding/model_id values are
--     preserved exactly. (Their stale upstream tracks are fixed in migration 090.)
--   * Idempotent: every UPDATE is guarded so re-running only moves a track FORWARD
--     from a default/earlier value; it never regresses a phone a real run advanced.
--   * All derivations key off audit-table phone_id (084 backfilled phone_id onto
--     every audit table), so no url_registry joins are needed.
-- =====================================================================

BEGIN;

-- 1a. youtube_status = transcripts_ready
UPDATE pipeline.phone_lifecycle pl
SET youtube_status = 'transcripts_ready', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.youtube_status IN ('not_started', 'searching', 'searched')
  AND (
        EXISTS (SELECT 1 FROM pipeline.phone_experiences pe WHERE pe.phone_id = pl.phone_id)
     OR EXISTS (SELECT 1 FROM pipeline.experience_extraction_runs er WHERE er.phone_id = pl.phone_id)
  );

-- 1b. youtube_status = searched
UPDATE pipeline.phone_lifecycle pl
SET youtube_status = 'searched', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.youtube_status IN ('not_started', 'searching')
  AND EXISTS (
        SELECT 1 FROM pipeline.url_registry ur
        WHERE ur.phone_id = pl.phone_id AND COALESCE(ur.youtube_search_count, 0) > 0
  );

-- 2a. run_a_status = done
UPDATE pipeline.phone_lifecycle pl
SET run_a_status = 'done', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.run_a_status IN ('pending', 'running', 'failed')
  AND (
        EXISTS (SELECT 1 FROM pipeline.spec_extraction_runs sr WHERE sr.phone_id = pl.phone_id AND sr.status = 'completed')
     OR EXISTS (SELECT 1 FROM pipeline.spec_extraction_output so WHERE so.phone_id = pl.phone_id)
  );

-- 2b. run_a_status = failed
UPDATE pipeline.phone_lifecycle pl
SET run_a_status = 'failed', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.run_a_status IN ('pending', 'running')
  AND EXISTS (SELECT 1 FROM pipeline.spec_extraction_runs sr WHERE sr.phone_id = pl.phone_id)
  AND NOT EXISTS (SELECT 1 FROM pipeline.spec_extraction_runs sr WHERE sr.phone_id = pl.phone_id AND sr.status = 'completed')
  AND NOT EXISTS (SELECT 1 FROM pipeline.spec_extraction_output so WHERE so.phone_id = pl.phone_id);

-- 3a. run_b_status = done
UPDATE pipeline.phone_lifecycle pl
SET run_b_status = 'done', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.run_b_status IN ('pending', 'running', 'failed')
  AND (
        EXISTS (SELECT 1 FROM pipeline.experience_extraction_runs er WHERE er.phone_id = pl.phone_id AND er.status = 'completed')
     OR EXISTS (SELECT 1 FROM pipeline.phone_experiences pe WHERE pe.phone_id = pl.phone_id AND COALESCE(pe.is_suppressed, FALSE) = FALSE)
  );

-- 3b. run_b_status = failed
UPDATE pipeline.phone_lifecycle pl
SET run_b_status = 'failed', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.run_b_status IN ('pending', 'running')
  AND EXISTS (SELECT 1 FROM pipeline.experience_extraction_runs er WHERE er.phone_id = pl.phone_id)
  AND NOT EXISTS (SELECT 1 FROM pipeline.experience_extraction_runs er WHERE er.phone_id = pl.phone_id AND er.status = 'completed')
  AND NOT EXISTS (SELECT 1 FROM pipeline.phone_experiences pe WHERE pe.phone_id = pl.phone_id);

-- 4. normalization_status = done
UPDATE pipeline.phone_lifecycle pl
SET normalization_status = 'done', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.normalization_status IN ('pending', 'running', 'staging_blocked', 'failed')
  AND EXISTS (SELECT 1 FROM pipeline.normalized_spec_json ns WHERE ns.phone_id = pl.phone_id);

-- 5. enrichment_status = done
UPDATE pipeline.phone_lifecycle pl
SET enrichment_status = 'done', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.enrichment_status IN ('not_applicable', 'pending', 'running', 'failed')
  AND EXISTS (SELECT 1 FROM pipeline.enrichment_runs en WHERE en.phone_id = pl.phone_id AND en.status = 'completed');

-- 6. commit_status = committed (+ model_id + committed_at)
UPDATE pipeline.phone_lifecycle pl
SET commit_status = 'committed',
    model_id      = c.model_id,
    committed_at  = COALESCE(pl.committed_at, c.finished_at, now()),
    updated_at    = now()
FROM (
    SELECT DISTINCT ON (dcr.phone_id) dcr.phone_id, dcr.model_id, dcr.finished_at
    FROM pipeline.db_commit_runs dcr
    WHERE dcr.status = 'completed' AND dcr.model_id IS NOT NULL
    ORDER BY dcr.phone_id, dcr.finished_at DESC NULLS LAST, dcr.commit_run_id DESC
) c
WHERE pl.phone_id = c.phone_id
  AND pl.phone_id NOT IN (145, 872)
  AND pl.commit_status = 'uncommitted';

-- 7. embedding_status = done
UPDATE pipeline.phone_lifecycle pl
SET embedding_status = 'done', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.model_id IS NOT NULL
  AND pl.embedding_status IN ('not_started', 'pending', 'running', 'stale', 'failed')
  AND EXISTS (SELECT 1 FROM embeddings.phone_embeddings pe WHERE pe.model_id = pl.model_id);

-- 8. images_status = published
UPDATE pipeline.phone_lifecycle pl
SET images_status = 'published', updated_at = now()
WHERE pl.phone_id NOT IN (145, 872)
  AND pl.model_id IS NOT NULL
  AND pl.images_status IN ('none', 'processing', 'in_review', 'failed')
  AND EXISTS (SELECT 1 FROM mobile_specs.images im WHERE im.model_id = pl.model_id);

COMMIT;
