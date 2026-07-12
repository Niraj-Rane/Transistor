-- =====================================================================
-- Migration 74 - mobile_specs.validate_commit_rows(jsonb)
-- Option B dry-run constraint validator for the phone commit path.
-- Status: APPLIED (074_validate_commit_rows -> 074b recommit-aware).
-- This file reflects the FINAL deployed (recommit-aware) version.
-- =====================================================================
-- Replays the exact rows the commit would write inside ONE transaction that
-- ALWAYS rolls back, collecting every constraint violation (NOT NULL, CHECK,
-- FK, UNIQUE, datatype width/precision). Powers Check 6 of pre-commit validation.
--
-- RECOMMIT-AWARE (mirrors commit_rows upsert semantics so it does NOT
-- false-positive on an already-committed phone):
--   * phones : if (brand_id, model_name_lower) already exists, capture that
--              model_id and skip the insert (the real commit UPSERTs in place).
--   * chipset: if chipset_name exists, capture chipset_id and skip the insert.
-- All other rows are still test-inserted to catch real violations; everything
-- rolls back (zero rows persist).
-- =====================================================================

CREATE OR REPLACE FUNCTION mobile_specs.validate_commit_rows(p_writes jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mobile_specs, public, pg_temp
AS $func$
DECLARE
  w            jsonb;
  v_errors     jsonb := '[]'::jsonb;
  v_blocked    jsonb := '[]'::jsonb;
  v_captures   jsonb := '{}'::jsonb;
  v_row        jsonb;
  v_missing    boolean;
  v_cols       text;
  v_pk         bigint;
  v_con        text;
  v_detail     text;
  v_existing   bigint;
  k            text;
  val          jsonb;
  cap          text;
BEGIN
  FOR w IN SELECT * FROM jsonb_array_elements(p_writes)
  LOOP
    v_row     := COALESCE(w->'row', '{}'::jsonb);
    v_missing := false;

    FOR k, val IN SELECT * FROM jsonb_each(v_row)
    LOOP
      IF jsonb_typeof(val) = 'string' AND left(val #>> '{}', 1) = '$' THEN
        cap := substr(val #>> '{}', 2);
        IF v_captures ? cap AND (v_captures->>cap) IS NOT NULL THEN
          v_row := jsonb_set(v_row, ARRAY[k], to_jsonb((v_captures->>cap)::bigint));
        ELSE
          v_missing := true;
        END IF;
      END IF;
    END LOOP;

    IF v_missing THEN
      v_blocked := v_blocked || to_jsonb(w->>'ref');
      CONTINUE;
    END IF;

    -- Recommit-aware short circuits (mirror commit_rows upsert semantics):
    IF w->>'ref' = 'phones' THEN
      SELECT model_id INTO v_existing
      FROM mobile_specs.phones
      WHERE brand_id = (v_row->>'brand_id')::bigint
        AND model_name_lower = lower(v_row->>'model_name');
      IF v_existing IS NOT NULL THEN
        v_captures := jsonb_build_object('model_id', v_existing::text);
        CONTINUE;
      END IF;
    ELSIF w->>'ref' = 'chipset' THEN
      SELECT chipset_id INTO v_existing
      FROM mobile_specs.chipsets
      WHERE chipset_name = v_row->>'chipset_name';
      IF v_existing IS NOT NULL THEN
        IF w ? 'capture_as' THEN
          v_captures := v_captures || jsonb_build_object(w->>'capture_as', v_existing::text);
        END IF;
        CONTINUE;
      END IF;
    END IF;

    BEGIN
      SELECT string_agg(format('%I', key), ', ')
        INTO v_cols FROM jsonb_object_keys(v_row) AS key;
      IF v_cols IS NULL THEN CONTINUE; END IF;

      IF w ? 'returning' THEN
        EXECUTE format(
          'INSERT INTO %s (%s) SELECT %s FROM jsonb_populate_record(NULL::%s, $1) RETURNING %I',
          w->>'table', v_cols, v_cols, w->>'table', w->>'returning')
        INTO v_pk USING v_row;
        IF (w ? 'capture_as') AND v_pk IS NOT NULL THEN
          v_captures := v_captures || jsonb_build_object(w->>'capture_as', v_pk::text);
        END IF;
      ELSE
        EXECUTE format(
          'INSERT INTO %s (%s) SELECT %s FROM jsonb_populate_record(NULL::%s, $1)',
          w->>'table', v_cols, v_cols, w->>'table')
        USING v_row;
      END IF;

    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_con = CONSTRAINT_NAME;
      v_errors := v_errors || jsonb_build_object(
        'ref', w->>'ref', 'table', w->>'table', 'sqlstate', SQLSTATE,
        'constraint', COALESCE(v_con, ''), 'message', SQLERRM);
    END;
  END LOOP;

  RAISE EXCEPTION 'DRY_RUN_ROLLBACK'
    USING ERRCODE = 'P0001',
          DETAIL  = jsonb_build_object(
            'ok', (v_errors = '[]'::jsonb),
            'errors', v_errors, 'blocked', v_blocked)::text;
EXCEPTION
  WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    RETURN v_detail::jsonb;
END;
$func$;

GRANT EXECUTE ON FUNCTION mobile_specs.validate_commit_rows(jsonb) TO service_role;

-- Rollback:
-- DROP FUNCTION IF EXISTS mobile_specs.validate_commit_rows(jsonb);
