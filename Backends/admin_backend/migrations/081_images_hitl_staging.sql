-- C8 HITL image ingestion: add staging/approval gate to the EXISTING images table.
-- No new tables — adapts to mobile_specs.images as it already exists.
-- Applied live via Supabase MCP on 2026-07-06.

-- 1. Status gate. staged = uploaded by container, awaiting review.
--    approved = live, frontend may serve. denied = rejected, eligible for sweep.
CREATE TYPE mobile_specs.image_status AS ENUM ('staged', 'approved', 'denied');

ALTER TABLE mobile_specs.images
  ADD COLUMN status       mobile_specs.image_status NOT NULL DEFAULT 'staged',
  ADD COLUMN staging_url  varchar,   -- versioned pre-approval object: {angle}__{hash}.webp
  ADD COLUMN short_hash   varchar,   -- content hash of the processed webp (C8c#2 versioning)
  ADD COLUMN source_url   text,      -- provenance: the picked search/press URL (C8c#5)
  ADD COLUMN reviewed_at  timestamptz;

-- 2. Existing rows are already live -> mark them approved so nothing vanishes.
UPDATE mobile_specs.images SET status = 'approved' WHERE status = 'staged';

-- 3. Review-queue index: fast "show me everything awaiting review".
CREATE INDEX idx_images_status ON mobile_specs.images (status)
  WHERE status = 'staged';

-- 4. The existing one-primary-per-color guarantee must apply to APPROVED images
--    only. A staged image mustn't collide with the live primary while under review.
DROP INDEX IF EXISTS mobile_specs.unique_primary_per_color;
CREATE UNIQUE INDEX unique_primary_per_color
  ON mobile_specs.images (model_id, COALESCE(color, 'NO_COLOR'::varchar))
  WHERE is_primary = true AND status = 'approved';

COMMENT ON COLUMN mobile_specs.images.status IS
  'C8 HITL gate. staged=awaiting review, approved=frontend-servable, denied=rejected. Frontend MUST filter status=approved.';
COMMENT ON COLUMN mobile_specs.images.staging_url IS
  'C8: versioned staging object URL ({angle}__{shorthash}.webp) written by the rembg container before approval. On approve, cdn_url holds the canonical path.';
