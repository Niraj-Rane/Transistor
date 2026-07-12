# Design Note — Transactional Commit + Dry-Run Pre-Commit Validator

**Status:** Draft for sign-off. No code written yet.
**Author:** Claude (audit/architecture)
**Date:** 2026-07-02
**Scope:** Jarvis / Sutradhar admin backend — commit path + Phase 9 pre-commit validation
**Related files (read during audit):**
`app/api/approval.py`, `app/services/validation_service.py`,
`app/services/commit_orchestrator.py`, `app/repositories/mobile_specs_repository.py`,
`app/repositories/extraction_repository.py`, `app/config/field_mapping.py`,
`app/core/supabase_client.py`, `app/core/config.py`,
Admin frontend `commit/CommitBar.tsx`, `commit/GateBar.tsx`, `commit/PreCommitResultDisplay.tsx`.

---

## 1. Problem statement

Two defects, discovered while auditing the "Pre-commit validation" button:

1. **The commit is not atomic.** `commit_orchestrator.run_db_commit` writes ~40 rows
   across the `mobile_specs` schema as **independent, auto-committing PostgREST
   calls** — not a transaction. If write *N* fails a Postgres constraint, writes
   *1…N-1* are already committed and cannot roll back. Result: a half-populated
   phone in the live catalog, readable by the user side, plus a `db_commit_runs`
   row marked `failed`. Retrying only converges if the offending value is fixed
   first; until then it fails at the same row forever.

2. **The pre-commit validator does not catch what actually fails at commit.**
   `run_pre_commit_validation` checks structural shape, FK-in-cache, the gate
   booleans, and experience confidence. It does **not** check datatype width,
   NOT NULL, CHECK ranges/enums/regex/conditional logic, composite UNIQUE
   collisions, or live FK existence — which are exactly the errors that abort the
   commit mid-sequence. These were observed in earlier phase runs.

### Secondary finding — redundant gate
`experience_human_approved` and `experience_entries_reviewed` are **always written
together** (`approve_experiences` sets both TRUE; `reset_experience_approval` sets
both FALSE) and are never set independently anywhere. They encode one concept. The
"five-condition gate" is effectively a **four-condition gate**. Safe to collapse
(minor schema migration).

---

## 2. Root-cause facts established during audit

- **`commit_orchestrator.py` module docstring is accurate:** it explicitly calls
  the write path an "idempotent saga" because *"Supabase-py does NOT expose a
  native asynchronous BEGIN/COMMIT API."*
- **`mobile_specs_repository.py` header docstring is INACCURATE:** it claims each
  function runs *"within a Supabase RPC/SQL transaction managed by the commit
  orchestrator."* It does not. All 42 functions call `get_client()` and issue
  their own `.execute()` — each an independent auto-committing PostgREST round-trip.
  **(Fix this docstring as part of the work so nobody trusts the false claim.)**
- **Infrastructure constraint:** the backend has ONLY the PostgREST client
  (`SUPABASE_URL` + service role key). There is **no** direct Postgres connection
  string, no `psycopg`, no `asyncpg`. (Confirmed in `core/config.py` /
  `core/supabase_client.py`.)
- **Precedent exists:** `pipeline.apply_spec_override` is already a `plpgsql`
  function performing a multi-step transactional write, called from Python via the
  PostgREST client (`apply_spec_override_rpc`). The RPC-backed-transaction pattern
  is proven in this codebase.
- **Post-commit side effects that a dry-run must NOT trigger:** Step 23.5
  `bake_phone_safe(model_id)` (user-facing catalog blob) and Step 24 Run C
  (`run_c_safely`) both fire on real commit success and are keyed on a committed
  `model_id`.
- **Schema is actively changing:** migration comments in the orchestrator
  (Migrations 49, 50, 51, Change 6b/2e) confirm columns have moved/changed
  recently. This is precisely why a hand-written Python constraint checker would
  drift — and why the live DB was used as the source of truth for this note.

### Live constraint surface the commit can hit (from live schema introspection)
- **Datatype width:** many columns are `int2` (smallint, max 32767): e.g.
  `variant.ram_capacity/storage_capacity/virtual_ram_size`,
  `phone_displays.resolution_*/ppi/colour_depth/refresh_rate/brightness_*`,
  `chipsets.number_of_cores/gpu_cores`, `audio.speaker_count/microphone_count`,
  `network.number_of_sims`, `os_and_security.*_update_years`. Overflow is a DB-only
  error.
- **NOT NULL beyond REQUIRED_FIELDS:** e.g. `phone_displays.display_type` +
  `display_position`, `charging_specs.charger_in_box`, `audio.has_3_5mm_jack`,
  `os_and_security.os_update_years`, `phones.brand_id/model_name`.
- **CHECK — ranges:** ~50 numeric range checks (battery 1–30000, charging_power
  0–300, size_inch 0–20, refresh_rate 0–500, aperture 0–9.9, sar 0–9.99, etc.).
- **CHECK — enums:** `display_type`, `display_position`, `os_family`,
  `lookup_camera_features` ontology triplet (ui_display_group / ontology_category /
  feature_type), box/extra/sensor/ai categories, widevine levels, codec types.
- **CHECK — regex:** `lookup_ip_ratings.rating_name ~ '^IP(X|[0-6])(X|[0-9])K?$'`,
  `youtube_video_id` length = 11.
- **CHECK — conditional logic:** wireless-charging implications
  (`wireless_charging=false → power IS NULL`; `reverse → wireless=true`), stylus
  logic, virtual-RAM logic, widevine logic, sensor-size consistency,
  `launch_date <= CURRENT_DATE`.
- **Composite UNIQUE (collide within one commit's array loops):**
  `uq_variant_identity` (model_id, ram_capacity, ram_type_id, storage_capacity,
  storage_type_id), `uq_phone_display_identity` (model_id, display_type,
  display_position), `uq_lens_typed` (model_id, lens_type_id).
- **FK existence** for every `*_id` column (resolved via lookup caches; a stale
  cache → real FK violation at write).

**Conclusion:** re-implementing all of this in Python is a second copy of
Postgres's constraint engine that will drift on every schema change. The only
zero-drift validator is Postgres itself.

---

## 3. Decision: transaction vs. saga

**Adopt a real transaction. Retire the saga.** Rationale:

- The saga pattern is for distributed writes that *cannot* share a transaction and
  must accept partial completion + compensation. This commit is one logical object
  (one phone), one database, one connection — the textbook case *for* a
  transaction, not a saga.
- Idempotent upserts do **not** provide the safety claimed: convergence requires
  fixing the bad value first, and the "never clear NULL" policy means a re-run
  cannot even revert a bad partial write.
- A transaction makes the commit all-or-nothing (fixes defect 1) **and** makes a
  faithful dry-run trivial (fixes defect 2) — the same primitive solves both.

### How the transaction is delivered (given the infra constraint)
Because there is no direct Postgres connection, the transaction must live
**server-side as a `plpgsql` function invoked via one RPC** (the
`apply_spec_override` pattern). Postgres wraps the function body in an implicit
transaction automatically.

Two implementation styles were considered:

- **(A) plpgsql RPC (RECOMMENDED).** Port the write sequence into one
  `mobile_specs.commit_phone(p_final_id int, p_dry_run bool)` function. No new
  infra, uses the existing client, atomic for free, and the dry-run is the same
  function with a flag. Larger up-front SQL authoring.
- **(B) direct psycopg transaction.** Requires a NEW `DATABASE_URL` secret
  (Supabase session pooler), a new dependency, pooling, and rewriting all 42 repo
  functions to accept a shared connection. Larger blast radius, new infra. **Not
  recommended.**

---

## 4. Target architecture (Option A)

### 4.1 One shared write routine, two entry points
```
mobile_specs.commit_phone(p_final_id int, p_dry_run boolean DEFAULT false)
  RETURNS jsonb
```
- Reads `final_merged_json.final_json` (+ normalized/url ids) server-side.
- Performs the full dependency-ordered write sequence (chipset → phones → variant →
  displays → … → junctions), inside the implicit transaction.
- Resolves FKs against the live lookup tables **in SQL** (no dependence on the
  Python `LOOKUP_CACHE`), which also removes cache-staleness as a failure mode.
- **If `p_dry_run` is true:** at the end, `RAISE EXCEPTION` a sentinel
  (`SQLSTATE 'P0001'` w/ marker) to force ROLLBACK — nothing persists.
- **If `p_dry_run` is false:** returns normally → COMMIT. Returns
  `{model_id, rows_inserted, tables_written, unresolved_fields}`.

### 4.2 Collect ALL errors in one pass (RECOMMENDED)
Postgres aborts the whole transaction on the first unhandled exception. To surface
*every* problem in one validation press (not fix-one-recheck-repeat), wrap each
write in a **savepoint + BEGIN…EXCEPTION** block:
```
BEGIN
  <write>
EXCEPTION WHEN OTHERS THEN
  errors := errors || jsonb_build_object(
    'step', <name>, 'sqlstate', SQLSTATE, 'message', SQLERRM,
    'constraint', <constraint name if available>, 'field', <mapped path>);
  -- savepoint rolled back; continue collecting
END;
```
- Child writes whose parent failed are skipped (guard on parent PK NULL) and
  reported as blocked-by-parent, not as spurious FK errors.
- Trade-off: more plpgsql, but far better admin UX. Alternative = first-failure-only
  (simpler, worse UX). **Recommendation: collect-all.**

### 4.3 Python surface changes
- `commit_orchestrator.run_db_commit`: replace the ~40 `_t(upsert_*)` calls with a
  single `client.rpc("commit_phone", {"p_final_id": final_id,
  "p_dry_run": False})`. Keep Step 2.5 staging auto-resolve, the audit row
  (`db_commit_runs`), Step 23.5 bake, Step 24 Run C, experience marking — these
  stay in Python and run **after** the RPC returns success.
- `validation_service.run_pre_commit_validation`: keep Checks 1–5, **add Check 6**
  = call `commit_phone(final_id, p_dry_run := True)` and fold the returned
  `errors[]` into the validator's `errors`/`warnings`. This is the zero-drift
  Postgres-truth check.
- `mobile_specs_repository.py`: the 42 `upsert_*`/`insert_*` functions become
  **dead code for the commit path** once the RPC lands. Decision needed: delete, or
  keep as a fallback. (Recommend: keep temporarily behind a feature flag, delete
  after burn-in.) **Fix the inaccurate header docstring regardless.**

### 4.4 Dry-run must be side-effect free
The dry-run path (`p_dry_run=True`) does DB writes then rolls back, and returns
before any Python post-commit steps — so `bake_phone_safe` and Run C are **never**
called during validation. (They live in Python after the RPC, only on real commit.)

---

## 5. Open decisions (need your sign-off)

| # | Decision | Options | Recommendation |
|---|----------|---------|----------------|
| D1 | Rewrite scope | Full port to `commit_phone` plpgsql now **/** phased (dry-run function first for validation, real-commit swap later) | **Phased:** author `commit_phone` supporting dry-run first, wire Check 6, validate against known phones, THEN switch the real commit to the same function. Lower risk. |
| D2 | Error collection | Collect-all (savepoints) **/** first-failure-only | **Collect-all** |
| D3 | `force_null` policy | Keep add/edit-only (re-run can't blank a value) **/** add explicit force-null path | **Defer** to a separate ticket unless "re-run to fix" must blank values now |
| D4 | Redundant experience gate | Bundle collapse into this work **/** separate migration | **Separate migration** (independent, needs its own `Database_migration.md` entry + sign-off) |
| D5 | Old repo upsert functions | Delete now **/** keep behind flag | **Keep behind flag**, delete after burn-in |

---

## 6. Migration & safety checklist (per project rules)

- [ ] No DB migration runs without explicit sign-off.
- [ ] Every DDL/function change appended to `context_files/Database_migration.md`.
- [ ] `commit_phone` created as a **new** function first; real commit path left on
      the old saga until the RPC is validated against the primary test phone
      (Motorola Edge 50 Fusion, url_registry_id=2026) and a foldable.
- [ ] Dry-run verified to leave **zero** rows (row counts before/after identical).
- [ ] Verify a deliberate constraint violation (e.g. SAR = 12.0) is caught by
      Check 6 with the correct constraint name, and that NO partial rows persist.
- [ ] `mobile_specs_repository.py` header docstring corrected.
- [ ] Frontend: no change required for Check 6 (errors render through the existing
      `PreCommitResultDisplay`); confirm the gate-count copy if D4 lands.

---

## 7. Files that will change (when approved)

**Backend (Python):**
- `app/services/commit_orchestrator.py` — swap write body for RPC call; keep pre/post steps.
- `app/services/validation_service.py` — add Check 6 (dry-run RPC).
- `app/repositories/mobile_specs_repository.py` — docstring fix; functions flagged/retired.
- (possibly) `app/api/approval.py` — no signature change expected; verify.

**Database (new, via `apply_migration`, after sign-off):**
- `mobile_specs.commit_phone(int, boolean)` plpgsql function (the shared write + dry-run).
- (D4, separate) drop `experience_entries_reviewed`, fold into
  `experience_human_approved`; update `_recompute_ready_for_commit`, `_GATE_KEYS`,
  validator Check 3.

**Docs:**
- `context_files/Database_migration.md` — append all DDL/function definitions.
- This design note.

---

## 8. What is NOT changing
- The Jarvis review UX, gate pills (beyond D4), staging queue, Copilot, Run A/B/C.
- The idempotent **upsert** semantics (re-run to fix stays; it just becomes atomic).
- Post-commit bake + Run C behavior (still fire only on real commit success).
