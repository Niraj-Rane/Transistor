-- =====================================================================
-- Migration 75 - mobile_specs.commit_rows(jsonb)
-- ATOMIC committing sibling of validate_commit_rows, with IN-PLACE re-commit.
-- Status: APPLIED (075_commit_rows -> 075b -> 075c -> 075d). This file reflects
-- the FINAL deployed version (self-detecting, in-place upsert recommit).
-- =====================================================================
-- PURPOSE
--   The real transactional phone commit. Executes the SAME ordered write plan
--   produced by commit_plan_builder.build_commit_plan (the same plan the
--   pre-commit dry-run validates), inside ONE Postgres transaction: all rows
--   written (COMMIT) or, on ANY error, the whole thing aborts (ROLLBACK). No
--   half-committed phones. Replaces the old sequential idempotent-saga.
--
-- FRESH vs RE-COMMIT (self-detecting, no caller flag needed)
--   commit_rows looks up the phone on (brand_id, model_name_lower):
--     * NOT found  -> fresh commit: INSERT phones (new model_id) + all children.
--     * found      -> RE-COMMIT / edit-and-re-run:
--         - UPSERT the phones row IN PLACE (ON CONFLICT (brand_id,
--           model_name_lower) DO UPDATE). The model_id is STABLE and the phones
--           row is never deleted, so phone_embeddings (which cascade from phones)
--           SURVIVE the recommit.
--         - All child rows for that model_id are wiped and rebuilt from the plan
--           (display/lens sub-children cascade). This applies spec edits (new
--           camera feature, esim flag, weight, etc.) cleanly with no diffing.
--   Because the child-wipe and the reinsert are in the same transaction, a
--   mid-recommit failure rolls back the wipe too: a phone can never be left with
--   its children destroyed.
--
--   chipset (ref='chipset') is UPSERTed on chipset_name so an existing chipset is
--   reused (captures chipset_id), never re-inserted into the UNIQUE.
--
-- INPUT   p_writes jsonb : ordered write plan (see validate_commit_rows).
-- OUTPUT  jsonb : { ok, model_id, was_recommit, rows_written, rows_deleted,
--                   tables_written }
--
-- FAILURE: raises the original Postgres error; transaction aborts; nothing
--   written. Python caller (run_db_commit) marks db_commit_runs failed, re-raises.
--
-- VERIFIED (live DB, rolled back):
--   * Fresh insert: new model_id, children inserted.
--   * Recommit of S25 (model_id=10): model_id unchanged, embedding row survived,
--     children wiped + rebuilt.
--   * Bad SAR on recommit aborts the whole tx; S25 children left intact (12).
-- =====================================================================

CREATE OR REPLACE FUNCTION mobile_specs.commit_rows(p_writes jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = mobile_specs, public, pg_temp
AS $func$
DECLARE
  w             jsonb;
  v_captures    jsonb := '{}'::jsonb;
  v_row         jsonb;
  v_cols        text;
  v_upd         text;
  v_pk          bigint;
  v_tables      text[] := '{}';
  v_child_tabs  text[] := '{}';
  v_rows        int := 0;
  v_deleted     int := 0;
  v_model_id    bigint;
  v_existing    bigint;
  v_brand_id    bigint;
  v_model_name  text;
  k             text;
  val           jsonb;
  cap           text;
  ct            text;
BEGIN
  -- Pass 1: find the phones write, collect child tables to wipe on recommit.
  FOR w IN SELECT * FROM jsonb_array_elements(p_writes)
  LOOP
    IF w->>'ref' = 'phones' THEN
      v_brand_id   := (w->'row'->>'brand_id')::bigint;
      v_model_name := w->'row'->>'model_name';
    ELSIF (w->'row') ? 'model_id' THEN
      IF NOT (w->>'table' = ANY(v_child_tabs)) THEN
        v_child_tabs := array_append(v_child_tabs, w->>'table');
      END IF;
    END IF;
  END LOOP;

  SELECT model_id INTO v_existing
  FROM mobile_specs.phones
  WHERE brand_id = v_brand_id AND model_name_lower = lower(v_model_name);

  IF v_existing IS NOT NULL THEN
    FOREACH ct IN ARRAY v_child_tabs
    LOOP
      EXECUTE format('DELETE FROM %s WHERE model_id = %s', ct, v_existing);
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_deleted := v_deleted + v_rows;
    END LOOP;
    v_captures := jsonb_build_object('model_id', v_existing::text);
    v_model_id := v_existing;
  END IF;

  v_rows := 0;

  -- Pass 2: execute the plan.
  FOR w IN SELECT * FROM jsonb_array_elements(p_writes)
  LOOP
    v_row := COALESCE(w->'row', '{}'::jsonb);

    FOR k, val IN SELECT * FROM jsonb_each(v_row)
    LOOP
      IF jsonb_typeof(val) = 'string' AND left(val #>> '{}', 1) = '$' THEN
        cap := substr(val #>> '{}', 2);
        IF v_captures ? cap AND (v_captures->>cap) IS NOT NULL THEN
          v_row := jsonb_set(v_row, ARRAY[k], to_jsonb((v_captures->>cap)::bigint));
        ELSE
          RAISE EXCEPTION 'commit_rows: unresolved capture "%" for ref "%"',
            cap, w->>'ref' USING ERRCODE = 'foreign_key_violation';
        END IF;
      END IF;
    END LOOP;

    SELECT string_agg(format('%I', key), ', ')
      INTO v_cols FROM jsonb_object_keys(v_row) AS key;
    IF v_cols IS NULL THEN CONTINUE; END IF;

    IF w->>'ref' = 'phones' THEN
      SELECT string_agg(format('%I = EXCLUDED.%I', key, key), ', ')
        INTO v_upd FROM jsonb_object_keys(v_row) AS key
        WHERE key NOT IN ('brand_id', 'model_name');
      EXECUTE format(
        'INSERT INTO mobile_specs.phones (%s) '
        'SELECT %s FROM jsonb_populate_record(NULL::mobile_specs.phones, $1) '
        'ON CONFLICT (brand_id, model_name_lower) DO UPDATE SET %s '
        'RETURNING model_id',
        v_cols, v_cols, COALESCE(v_upd, 'model_name = EXCLUDED.model_name')
      )
      INTO v_model_id USING v_row;
      v_captures := jsonb_build_object('model_id', v_model_id::text);

    ELSIF w->>'ref' = 'chipset' THEN
      SELECT string_agg(format('%I = EXCLUDED.%I', key, key), ', ')
        INTO v_upd FROM jsonb_object_keys(v_row) AS key
        WHERE key NOT IN ('chipset_name');
      EXECUTE format(
        'INSERT INTO mobile_specs.chipsets (%s) '
        'SELECT %s FROM jsonb_populate_record(NULL::mobile_specs.chipsets, $1) '
        'ON CONFLICT (chipset_name) DO UPDATE SET %s '
        'RETURNING chipset_id',
        v_cols, v_cols, COALESCE(v_upd, 'chipset_name = EXCLUDED.chipset_name')
      )
      INTO v_pk USING v_row;
      IF (w ? 'capture_as') AND v_pk IS NOT NULL THEN
        v_captures := v_captures || jsonb_build_object(w->>'capture_as', v_pk::text);
      END IF;

    ELSIF w ? 'returning' THEN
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

    IF NOT (w->>'table' = ANY(v_tables)) THEN
      v_tables := array_append(v_tables, w->>'table');
    END IF;
    v_rows := v_rows + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok',              true,
    'model_id',        v_model_id,
    'was_recommit',    (v_existing IS NOT NULL),
    'rows_written',    v_rows,
    'rows_deleted',    v_deleted,
    'tables_written',  to_jsonb(v_tables)
  );
END;
$func$;

GRANT EXECUTE ON FUNCTION mobile_specs.commit_rows(jsonb) TO service_role;

-- Rollback:
-- DROP FUNCTION IF EXISTS mobile_specs.commit_rows(jsonb);
