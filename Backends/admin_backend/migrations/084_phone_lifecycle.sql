-- =====================================================================
-- Migration 84 - pipeline.phone_lifecycle  (per-phone identity + lifecycle spine)
-- Status: NOT YET APPLIED. Review before running.
-- =====================================================================
-- PURPOSE
--   Establish a first-class PER-PHONE identity that does not depend on the
--   presence of any particular source row. Today "a phone" is a scatter of
--   pipeline.url_registry rows (one per (brand, model_name, site)), and phone
--   identity is faked by anointing the gsmarena row as the anchor. That breaks
--   for the 25 phones with no gsmarena row and forces get_gsmarena_anchor() to
--   hard-fail. This migration promotes the phone to its own row.
--
--   url_registry.status stays the PER-SOURCE scrape pointer (has THIS site been
--   scraped). phone_lifecycle carries the PER-PHONE lifecycle: parallel track
--   statuses (scrape rollup, youtube, run_a/b, normalization, enrichment,
--   review, commit, embedding, images, price) each in their own column, because
--   these run in parallel and a single status string cannot represent two
--   simultaneously-true states truthfully.
--
-- STRATEGY: EXPAND-MIGRATE-CONTRACT (this migration = EXPAND only)
--   A hard cutover is impossible in one step: url_registry_id is the phone
--   identity FK across 31 tables (verified), including live committed data
--   (final_merged_json=3, phone_experiences=300, youtube_video_url_registry=65).
--   So this migration is PURELY ADDITIVE:
--     * creates phone_lifecycle (1108 rows, one per distinct phone),
--     * adds url_registry.phone_id and backfills it,
--     * adds a nullable phone_id to the 31 phone-scoped tables and backfills,
--     * installs the scrape-rollup trigger.
--   NOTHING existing is dropped or repointed. All current code keeps using
--   url_registry_id (still present, still populated). New code (dashboard,
--   register-phones page, youtube resolver) reads phone_id. The per-subsystem
--   reader cutover and the eventual DROP of url_registry_id are LATER, separate,
--   individually-verified migrations (085+).
--
-- KEY DESIGN
--   phone_id        surrogate bigint PK. The stable anchor. NOT the name.
--   brand/model_name  display columns, canonical casing (registry already
--                     reconciled to one spelling per phone in prep for this).
--   brand_key/model_key  GENERATED ALWAYS lower(btrim(...)) STORED. Makes the
--                     natural key case-fold-safe STRUCTURALLY -- app code cannot
--                     forget to set them, so the Poco/POCO fork can never recur.
--                     UNIQUE(brand_key, model_key) is the real dedup guard.
--   model_id        nullable FK -> mobile_specs.phones(model_id). Filled at
--                     commit. The post-commit identity; pre-commit it is NULL.
--   youtube_anchor_resolved  the phone IS the youtube anchor now. YouTube keys
--                     its work by phone_id (via this row), no longer by a
--                     designated gsmarena url_registry row. During EXPAND the
--                     youtube tables also carry phone_id (added below) so the
--                     resolver can move off get_gsmarena_anchor in the backend
--                     step without stranding the S25 Ultra's 65 videos.
--
-- TRACK STATUS COLUMNS  (CHECK-constrained text, not PG enums -- extending a
--   CHECK is a cheap DDL, ALTER TYPE ... ADD VALUE is not transaction-friendly.)
--   Two kinds, documented per column:
--     DERIVED  (trigger/recompute-maintained; DO NOT hand-set):
--                scrape_status, review_status
--     AUTHORITATIVE (the owning pipeline stage writes it directly):
--                everything else
--   'running' is included ONLY on tracks with an observable in-flight read
--   window (long Gemini/API calls): youtube, run_a, run_b, normalization,
--   enrichment, embedding. Synchronous/derived tracks omit it.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. phone_lifecycle
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pipeline.phone_lifecycle (
    phone_id        bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- Display identity (canonical casing).
    brand           text        NOT NULL,
    model_name      text        NOT NULL,

    -- Case-fold-safe natural key. Generated => cannot drift.
    brand_key       text        GENERATED ALWAYS AS (lower(btrim(brand)))      STORED,
    model_key       text        GENERATED ALWAYS AS (lower(btrim(model_name))) STORED,

    -- Post-commit identity. NULL until the phone is committed to mobile_specs.
    model_id        integer     REFERENCES mobile_specs.phones(model_id) ON DELETE SET NULL,

    -- Soft ownership: which admin is currently working this phone (edit-lock UI).
    working_admin_id uuid       REFERENCES admin.admins(admin_id) ON DELETE SET NULL,

    -- Born when the phone's first URL is registered (register-phones page).
    pipeline_started_at timestamptz,
    committed_at        timestamptz,

    -- ===== PARALLEL TRACK STATUSES ==================================
    -- DERIVED (trigger-maintained): rollup across this phone's url_registry rows.
    --   not_started = every source not_scraped
    --   partial     = some (not all) sources scraped_raw/run_c_complete
    --   complete    = every source scraped_raw/run_c_complete  (the green signal)
    scrape_status   text        NOT NULL DEFAULT 'not_started'
                    CHECK (scrape_status IN ('not_started','partial','complete')),

    -- AUTHORITATIVE tracks.
    youtube_status  text        NOT NULL DEFAULT 'not_started'
                    CHECK (youtube_status IN ('not_started','searching','searched','transcripts_ready','failed')),

    run_a_status    text        NOT NULL DEFAULT 'pending'
                    CHECK (run_a_status IN ('pending','running','done','failed')),

    run_b_status    text        NOT NULL DEFAULT 'pending'
                    CHECK (run_b_status IN ('pending','running','done','failed')),

    normalization_status text   NOT NULL DEFAULT 'pending'
                    CHECK (normalization_status IN ('pending','running','done','staging_blocked','failed')),

    enrichment_status text      NOT NULL DEFAULT 'not_applicable'
                    CHECK (enrichment_status IN ('not_applicable','pending','running','done','failed')),

    -- DERIVED from the FOUR commit gates on final_merged_json
    -- (has_unresolved_conflicts, pending_staging_values, spec_human_approved,
    --  experience_human_approved). experience_entries_reviewed was removed.
    review_status   text        NOT NULL DEFAULT 'not_ready'
                    CHECK (review_status IN ('not_ready','ready','in_review','approved')),

    commit_status   text        NOT NULL DEFAULT 'uncommitted'
                    CHECK (commit_status IN ('uncommitted','committed','recommit_pending')),

    -- Post-commit parallel tracks.
    embedding_status text       NOT NULL DEFAULT 'not_started'
                    CHECK (embedding_status IN ('not_started','pending','running','done','stale','failed')),

    images_status   text        NOT NULL DEFAULT 'none'
                    CHECK (images_status IN ('none','processing','in_review','published','failed')),

    -- FUTURE: price tracker binding. not_tracked default keeps every phone valid.
    price_status    text        NOT NULL DEFAULT 'not_tracked'
                    CHECK (price_status IN ('not_tracked','binding','tracking','stale','failed')),

    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_phone_lifecycle_natural_key UNIQUE (brand_key, model_key)
);

CREATE INDEX IF NOT EXISTS idx_phone_lifecycle_model_id
    ON pipeline.phone_lifecycle (model_id) WHERE model_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_phone_lifecycle_commit_status
    ON pipeline.phone_lifecycle (commit_status);

CREATE INDEX IF NOT EXISTS idx_phone_lifecycle_working_admin
    ON pipeline.phone_lifecycle (working_admin_id) WHERE working_admin_id IS NOT NULL;

-- updated_at auto-touch (same pattern as pipeline_jobs).
CREATE OR REPLACE FUNCTION pipeline.trg_phone_lifecycle_touch()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_phone_lifecycle_updated_at ON pipeline.phone_lifecycle;
CREATE TRIGGER trg_phone_lifecycle_updated_at
    BEFORE UPDATE ON pipeline.phone_lifecycle
    FOR EACH ROW EXECUTE FUNCTION pipeline.trg_phone_lifecycle_touch();

COMMENT ON TABLE pipeline.phone_lifecycle IS
    'Per-phone identity + lifecycle spine. One row per distinct (brand_key, model_key). '
    'Replaces the fragile gsmarena-row-as-anchor convention: the phone IS the anchor (phone_id). '
    'url_registry.status stays per-source scrape state; this table carries parallel per-phone '
    'track statuses. scrape_status and review_status are DERIVED (trigger-maintained) -- do not '
    'hand-set them. Created EXPAND-phase (migration 084); readers cut over per-subsystem in 085+.';

-- ---------------------------------------------------------------------
-- 2. Backfill phone_lifecycle: one row per distinct phone.
--    Registry was pre-reconciled to one canonical spelling per (brand_key,
--    model_key), so MIN(brand)/MIN(model_name) per key is deterministic.
--    pipeline_started_at = earliest source registration for the phone.
--    (brand/model_name are the only insertable identity cols; the *_key cols
--     are GENERATED and must NOT appear in the column list.)
-- ---------------------------------------------------------------------
INSERT INTO pipeline.phone_lifecycle (brand, model_name, pipeline_started_at)
SELECT DISTINCT ON (lower(btrim(brand)), lower(btrim(model_name)))
       brand,
       model_name,
       MIN(created_at) OVER (
         PARTITION BY lower(btrim(brand)), lower(btrim(model_name))
       ) AS pipeline_started_at
FROM pipeline.url_registry
ORDER BY lower(btrim(brand)), lower(btrim(model_name)), url_id
ON CONFLICT (brand_key, model_key) DO NOTHING;

-- ---------------------------------------------------------------------
-- 3. url_registry.phone_id  (per-source row -> its phone)
-- ---------------------------------------------------------------------
ALTER TABLE pipeline.url_registry
    ADD COLUMN IF NOT EXISTS phone_id bigint
        REFERENCES pipeline.phone_lifecycle(phone_id) ON DELETE SET NULL;

UPDATE pipeline.url_registry ur
SET    phone_id = pl.phone_id
FROM   pipeline.phone_lifecycle pl
WHERE  pl.brand_key = lower(btrim(ur.brand))
  AND  pl.model_key = lower(btrim(ur.model_name))
  AND  ur.phone_id IS DISTINCT FROM pl.phone_id;

CREATE INDEX IF NOT EXISTS idx_url_registry_phone_id
    ON pipeline.url_registry (phone_id);

-- Lock per-source status to the real vocabulary. VERIFIED against live data
-- (2026-07): only not_scraped, scraped_raw, run_c_complete are present;
-- currently_scraping is the transient claim state. 'stored_mainDB' in the repo
-- docstring is STALE and never appears in data -- run_c_complete is the real
-- committed terminal (set on the gsmarena anchor row of a committed phone).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_url_registry_status'
      AND conrelid = 'pipeline.url_registry'::regclass
  ) THEN
    ALTER TABLE pipeline.url_registry
      ADD CONSTRAINT chk_url_registry_status
      CHECK (status IN ('not_scraped','currently_scraping','scraped_raw','run_c_complete'));
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 4. EXPAND phone_id onto every phone-scoped table (additive, nullable).
--    All 31 tables currently key phone identity off url_registry_id. We add a
--    nullable phone_id beside it and backfill via url_registry.phone_id.
--    NOTHING is dropped; url_registry_id stays authoritative until 085+.
--    Driven by a catalog loop so no table is missed and re-runs are safe.
-- ---------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    WHERE c.table_schema = 'pipeline'
      AND c.column_name  = 'url_registry_id'
      AND c.table_name  <> 'phone_lifecycle'
  LOOP
    -- 4a. add nullable phone_id if absent
    EXECUTE format(
      'ALTER TABLE pipeline.%I ADD COLUMN IF NOT EXISTS phone_id bigint '
      'REFERENCES pipeline.phone_lifecycle(phone_id) ON DELETE SET NULL',
      r.table_name
    );

    -- 4b. backfill from url_registry.phone_id (the anchor row's phone)
    EXECUTE format(
      'UPDATE pipeline.%I t '
      'SET phone_id = ur.phone_id '
      'FROM pipeline.url_registry ur '
      'WHERE ur.url_id = t.url_registry_id '
      '  AND t.phone_id IS DISTINCT FROM ur.phone_id',
      r.table_name
    );

    -- 4c. index the new FK
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON pipeline.%I (phone_id)',
      'idx_' || r.table_name || '_phone_id', r.table_name
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 5. Scrape-rollup trigger: recompute phone_lifecycle.scrape_status whenever
--    a source row's status changes, or a source is added/removed for a phone.
--    EVENT-DRIVEN (not polling, not insert-time-only): handles the future
--    "add a new URL to an already-complete phone" case for free -- the INSERT
--    fires this and the phone drops complete -> partial automatically.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pipeline.recompute_scrape_status(p_phone_id bigint)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_total   int;
  v_done    int;
  v_status  text;
BEGIN
  IF p_phone_id IS NULL THEN
    RETURN;
  END IF;

  -- "done" = raw data exists for the source, i.e. anything past the un-scraped
  -- states. Both scraped_raw and the committed terminal run_c_complete count.
  SELECT count(*),
         count(*) FILTER (WHERE status IN ('scraped_raw','run_c_complete'))
    INTO v_total, v_done
  FROM pipeline.url_registry
  WHERE phone_id = p_phone_id;

  IF v_total = 0 OR v_done = 0 THEN
    v_status := 'not_started';
  ELSIF v_done < v_total THEN
    v_status := 'partial';
  ELSE
    v_status := 'complete';
  END IF;

  UPDATE pipeline.phone_lifecycle
  SET    scrape_status = v_status
  WHERE  phone_id = p_phone_id
    AND  scrape_status IS DISTINCT FROM v_status;
END $$;

CREATE OR REPLACE FUNCTION pipeline.trg_url_registry_scrape_rollup()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'DELETE') THEN
    PERFORM pipeline.recompute_scrape_status(OLD.phone_id);
    RETURN OLD;
  END IF;

  -- INSERT, or UPDATE that touched status or phone_id.
  PERFORM pipeline.recompute_scrape_status(NEW.phone_id);
  -- If the row was re-pointed to a different phone, refresh the old one too.
  IF (TG_OP = 'UPDATE' AND OLD.phone_id IS DISTINCT FROM NEW.phone_id) THEN
    PERFORM pipeline.recompute_scrape_status(OLD.phone_id);
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_url_registry_scrape_rollup ON pipeline.url_registry;
CREATE TRIGGER trg_url_registry_scrape_rollup
    AFTER INSERT OR DELETE OR UPDATE OF status, phone_id ON pipeline.url_registry
    FOR EACH ROW EXECUTE FUNCTION pipeline.trg_url_registry_scrape_rollup();

-- ---------------------------------------------------------------------
-- 6. Prime scrape_status for all backfilled phones (trigger only fires on
--    future changes; seed the current state once).
-- ---------------------------------------------------------------------
DO $$
DECLARE
  p record;
BEGIN
  FOR p IN SELECT phone_id FROM pipeline.phone_lifecycle LOOP
    PERFORM pipeline.recompute_scrape_status(p.phone_id);
  END LOOP;
END $$;

-- =====================================================================
-- VERIFICATION  (run manually after applying; all must hold)
-- =====================================================================
-- Expect: 1108 phones, and distinct phones in registry == phone_lifecycle count.
--   SELECT
--     (SELECT count(*) FROM pipeline.phone_lifecycle) AS lifecycle_rows,
--     (SELECT count(DISTINCT (lower(btrim(brand))||'|'||lower(btrim(model_name))))
--        FROM pipeline.url_registry) AS distinct_phones;
--
-- Expect: ZERO url_registry rows without a phone_id.
--   SELECT count(*) FROM pipeline.url_registry WHERE phone_id IS NULL;
--
-- Expect: every phone-scoped table's phone_id backfilled wherever url_registry_id
-- resolves (0 mismatches). Spot-check the heavy live tables:
--   SELECT 'final_merged_json' t, count(*) missing FROM pipeline.final_merged_json
--     WHERE url_registry_id IS NOT NULL AND phone_id IS NULL
--   UNION ALL SELECT 'phone_experiences', count(*) FROM pipeline.phone_experiences
--     WHERE url_registry_id IS NOT NULL AND phone_id IS NULL
--   UNION ALL SELECT 'youtube_video_url_registry', count(*) FROM pipeline.youtube_video_url_registry
--     WHERE url_registry_id IS NOT NULL AND phone_id IS NULL;
--
-- Expect: the 3 committed phones show scrape_status='complete' (or 'partial'):
--   SELECT phone_id, brand, model_name, scrape_status, commit_status
--   FROM pipeline.phone_lifecycle
--   WHERE (brand_key,model_key) IN (
--     SELECT lower(btrim(brand)),lower(btrim(model_name)) FROM pipeline.url_registry
--     WHERE status <> 'not_scraped')
--   ORDER BY brand, model_name;
--
-- Expect: NO duplicate phones (natural key held):
--   SELECT brand_key, model_key, count(*) FROM pipeline.phone_lifecycle
--   GROUP BY 1,2 HAVING count(*) > 1;
-- =====================================================================
