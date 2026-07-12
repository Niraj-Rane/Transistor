-- =====================================================================
-- Migration 86 - Derive phone_lifecycle.review_status from the FOUR commit
-- gates on final_merged_json, maintained by trigger.  Status: APPLIED.
-- =====================================================================
-- FOUR gates (experience_entries_reviewed was removed and is intentionally NOT
-- read here): has_unresolved_conflicts=FALSE, pending_staging_values=0,
-- spec_human_approved=TRUE, experience_human_approved=TRUE.
--
-- Derivation (DB-authoritative states only):
--   approved  = all four gates satisfied  (commit-eligible)
--   ready     = a final_merged_json row exists but not all gates satisfied
--   not_ready = no final_merged_json row for the phone yet
-- The 'in_review' state (an admin actively in a session) is NOT derivable from
-- gates; the approval session endpoints set it explicitly and this trigger will
-- not clobber it back to 'ready' while a session holds it (see the guard).
-- =====================================================================

CREATE OR REPLACE FUNCTION pipeline.recompute_review_status(p_phone_id bigint)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_has_fmj   boolean;
  v_approved  boolean;
  v_new       text;
  v_current   text;
BEGIN
  IF p_phone_id IS NULL THEN RETURN; END IF;

  SELECT TRUE,
         (COALESCE(has_unresolved_conflicts, TRUE) = FALSE
          AND COALESCE(pending_staging_values, 1) = 0
          AND COALESCE(spec_human_approved, FALSE) = TRUE
          AND COALESCE(experience_human_approved, FALSE) = TRUE)
    INTO v_has_fmj, v_approved
  FROM pipeline.final_merged_json
  WHERE phone_id = p_phone_id
  ORDER BY final_id DESC
  LIMIT 1;

  IF NOT COALESCE(v_has_fmj, FALSE) THEN
    v_new := 'not_ready';
  ELSIF v_approved THEN
    v_new := 'approved';
  ELSE
    v_new := 'ready';
  END IF;

  SELECT review_status INTO v_current
  FROM pipeline.phone_lifecycle WHERE phone_id = p_phone_id;

  IF v_current = 'in_review' AND v_new = 'ready' THEN
    RETURN;
  END IF;

  UPDATE pipeline.phone_lifecycle
  SET review_status = v_new
  WHERE phone_id = p_phone_id AND review_status IS DISTINCT FROM v_new;
END $$;

CREATE OR REPLACE FUNCTION pipeline.trg_fmj_review_rollup()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'DELETE') THEN
    PERFORM pipeline.recompute_review_status(OLD.phone_id);
    RETURN OLD;
  END IF;
  PERFORM pipeline.recompute_review_status(NEW.phone_id);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_fmj_review_rollup ON pipeline.final_merged_json;
CREATE TRIGGER trg_fmj_review_rollup
  AFTER INSERT OR DELETE OR UPDATE OF has_unresolved_conflicts, pending_staging_values,
                                      spec_human_approved, experience_human_approved, phone_id
  ON pipeline.final_merged_json
  FOR EACH ROW EXECUTE FUNCTION pipeline.trg_fmj_review_rollup();

-- Prime review_status for all phones that already have a final_merged_json row.
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT DISTINCT phone_id FROM pipeline.final_merged_json WHERE phone_id IS NOT NULL LOOP
    PERFORM pipeline.recompute_review_status(p.phone_id);
  END LOOP;
END $$;
