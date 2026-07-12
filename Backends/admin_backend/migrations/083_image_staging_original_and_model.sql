-- =====================================================================
-- Migration 83 - pipeline.image_staging: keep original + record model used
-- Status: APPLIED (083_image_staging_original_and_model) via Supabase MCP.
-- =====================================================================
-- Adds:
--   original_temp_path  the ORIGINAL (pre-rembg) image on the admin backend's
--                       temp disk, so the review UI can show a TRUE before/after
--                       even for file drops (which have no public source_url).
--                       Deleted alongside processed_temp_path on approve/deny.
--   original_content_type  mime of the stored original (for the preview route).
--   rembg_model         which background-removal model produced this render
--                       (u2net | isnet | birefnet), for audit + UI display.
-- =====================================================================

ALTER TABLE pipeline.image_staging
    ADD COLUMN IF NOT EXISTS original_temp_path    text,
    ADD COLUMN IF NOT EXISTS original_content_type text,
    ADD COLUMN IF NOT EXISTS rembg_model           text;

COMMENT ON COLUMN pipeline.image_staging.original_temp_path IS
    'Admin-backend temp-disk path of the ORIGINAL pre-rembg image, so the review UI can show a true before/after for file drops. Deleted with processed_temp_path on approve/deny. Instance-local (safe under --workers 1).';
COMMENT ON COLUMN pipeline.image_staging.rembg_model IS
    'Background-removal model used for this render: u2net | isnet | birefnet.';
