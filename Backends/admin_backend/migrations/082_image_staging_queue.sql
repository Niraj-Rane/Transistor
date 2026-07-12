-- =====================================================================
-- Migration 82 - pipeline.image_staging  (C8 image ingestion queue)
-- Status: APPLIED (082_image_staging_queue) via Supabase MCP on 2026-07-06.
-- =====================================================================
-- PURPOSE
--   Holds a processed-but-unapproved phone image between "process on drop" and
--   "approve". The rembg container returns the transparent WebP bytes; the
--   backend writes them to a temp file and records THIS row. Nothing touches
--   Bunny CDN or mobile_specs.images until an admin approves.
--
--   Supports BOTH ingestion modes:
--     - phone-first : model_id/color/image_type_id set at drop time.
--     - map-later   : those three are NULL until the admin assigns them in the
--                     queue. approve is blocked until all three are set.
--
-- LIFECYCLE
--   status: processing -> ready -> approved | denied | failed
--     processing  row created, rembg in flight (brief; usually skipped if the
--                 call is synchronous, but reserved for async processing).
--     ready        processed WebP is on temp disk at processed_temp_path, preview
--                 available; awaiting metadata + approval.
--     approved     promoted: bytes PUT to Bunny, row written to mobile_specs.images,
--                 temp file deleted. Kept here as an audit tombstone.
--     denied       rejected by admin; temp file deleted (delayed sweep).
--     failed       processing error (bad source, rembg failure); temp file (if any)
--                 deleted.
--
-- TEMP STORAGE NOTE
--   processed_temp_path points at the ADMIN BACKEND's local disk. This is safe
--   because the admin backend runs single-instance (uvicorn --workers 1, per the
--   Run B semaphore constraint). If the admin backend is ever scaled
--   horizontally, this temp store must move to shared storage (Redis blob / temp
--   bucket) — the processed bytes are instance-local as written.
-- =====================================================================

CREATE TABLE IF NOT EXISTS pipeline.image_staging (
    staging_id          bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- ── provenance ────────────────────────────────────────────────────────────
    source_kind         text         NOT NULL
                        CHECK (source_kind IN ('url','file')),
    source_url          text,                    -- set when source_kind='url'
    source_filename     text,                    -- set when source_kind='file'
    source_content_type text,                    -- validated content-type of input
    source_bytes        integer,                 -- size of the fetched/uploaded input

    -- ── processing input/output ───────────────────────────────────────────────
    requested_angle     text         NOT NULL DEFAULT 'front'
                        CHECK (requested_angle IN ('front','back','front_back','other')),
    -- The processed, background-removed WebP on the admin backend's temp disk.
    processed_temp_path text,
    processed_bytes     integer,
    width               integer,
    height              integer,
    short_hash          varchar,                 -- content hash of processed webp

    -- ── mapping (nullable for map-later mode) ─────────────────────────────────
    model_id            integer      REFERENCES mobile_specs.phones(model_id) ON DELETE CASCADE,
    color               text,                    -- one of body_features.colors (free text)
    image_type_id       integer      REFERENCES mobile_specs.lookup_image_types(image_type_id) ON DELETE SET NULL,
    alt_text            text,

    -- ── lifecycle ─────────────────────────────────────────────────────────────
    status              text         NOT NULL DEFAULT 'processing'
                        CHECK (status IN ('processing','ready','approved','denied','failed')),
    error               text,                    -- set when status='failed'

    -- On approve, the resulting mobile_specs.images.image_id (audit link).
    committed_image_id  integer,

    enqueued_by         text,                    -- admin identity (audit)

    created_at          timestamptz  NOT NULL DEFAULT now(),
    updated_at          timestamptz  NOT NULL DEFAULT now(),
    reviewed_at         timestamptz
);

CREATE INDEX IF NOT EXISTS idx_image_staging_ready
    ON pipeline.image_staging (created_at DESC)
    WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS idx_image_staging_model
    ON pipeline.image_staging (model_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_image_staging_status
    ON pipeline.image_staging (status, updated_at DESC);

CREATE OR REPLACE FUNCTION pipeline.trg_image_staging_touch()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_image_staging_updated_at ON pipeline.image_staging;
CREATE TRIGGER trg_image_staging_updated_at
    BEFORE UPDATE ON pipeline.image_staging
    FOR EACH ROW EXECUTE FUNCTION pipeline.trg_image_staging_touch();

COMMENT ON TABLE pipeline.image_staging IS
    'C8 image ingestion queue. Holds a processed-but-unapproved phone image between "process on drop" and "approve". The rembg container returns transparent WebP bytes; the backend writes them to temp disk (processed_temp_path) and records this row. Nothing touches Bunny CDN or mobile_specs.images until approve. Supports phone-first (model_id/color/image_type_id set at drop) and map-later (those NULL until assigned in the queue) modes. status: processing->ready->approved|denied|failed. processed_temp_path is admin-backend-instance-local (safe under --workers 1).';
