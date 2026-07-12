-- =====================================================================
-- Migration 85 - FIX: widen url_registry status CHECK to include the
-- commit terminal 'stored_mainDB'.  Status: APPLIED.
-- =====================================================================
-- Migration 084 constrained status to (not_scraped, currently_scraping,
-- scraped_raw, run_c_complete) based on the values PRESENT in live data. But the
-- commit orchestrator's mark_url_registry_stored() writes 'stored_mainDB' at
-- commit Step 22, and Run C only LATER overwrites it with 'run_c_complete'. The
-- live snapshot happened to show only run_c_complete (post-Run-C), so the commit
-- terminal was missed. Without this fix the NEXT commit throws a CHECK violation
-- at Step 22. Real lifecycle:
--   not_scraped -> currently_scraping -> scraped_raw
--                -> stored_mainDB (commit)  -> run_c_complete (Run C)
-- Both stored_mainDB and run_c_complete are valid committed terminals; the scrape
-- rollup counts BOTH as "scraped done".
-- =====================================================================

ALTER TABLE pipeline.url_registry DROP CONSTRAINT IF EXISTS chk_url_registry_status;
ALTER TABLE pipeline.url_registry
  ADD CONSTRAINT chk_url_registry_status
  CHECK (status IN ('not_scraped','currently_scraping','scraped_raw','stored_mainDB','run_c_complete'));

CREATE OR REPLACE FUNCTION pipeline.recompute_scrape_status(p_phone_id bigint)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_total int; v_done int; v_status text;
BEGIN
  IF p_phone_id IS NULL THEN RETURN; END IF;
  SELECT count(*),
         count(*) FILTER (WHERE status IN ('scraped_raw','stored_mainDB','run_c_complete'))
    INTO v_total, v_done
  FROM pipeline.url_registry WHERE phone_id = p_phone_id;
  IF v_total = 0 OR v_done = 0 THEN v_status := 'not_started';
  ELSIF v_done < v_total THEN v_status := 'partial';
  ELSE v_status := 'complete'; END IF;
  UPDATE pipeline.phone_lifecycle SET scrape_status = v_status
    WHERE phone_id = p_phone_id AND scrape_status IS DISTINCT FROM v_status;
END $$;
