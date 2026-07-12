"""
Phase 10 — DB Commit Orchestrator

Task 10.1 — run_db_commit

Atomic pipeline: final_merged_json → mobile_specs schema + phone_experiences committed.

TRANSACTION MODEL (Migration 75 — ATOMIC)
─────────────────────────────────────────
The mobile_specs write is now a SINGLE Postgres transaction. run_db_commit builds
the ordered write plan (commit_plan_builder.build_commit_plan) — the exact same
plan the pre-commit dry-run validates — and executes it through the
mobile_specs.commit_rows(jsonb) RPC. Because the whole write sequence runs inside
one plpgsql function, Postgres wraps it in one implicit transaction: either every
row is written (COMMIT) or, on ANY error, the whole thing aborts (ROLLBACK). There
is no half-committed phone.

This REPLACES the previous "idempotent saga" (~40 independent PostgREST upserts
with no transaction). Pre/post steps around the atomic write remain in Python:
  - Step 0–2.5: fetch package, pre-commit validation, audit row, staging resolve.
  - Step 21–24: mark experiences committed, url_registry='stored_mainDB', audit
    completed, bake catalog blob, fire Run C.

STRICT WRITE ORDER is enforced by the plan builder (parents before children, with
$model_id / $capture_as PK threading resolved inside commit_rows).

FAILURE HANDLING
─────────────────
Any exception (including a constraint/datatype failure raised by commit_rows):
  - The RPC's transaction has already rolled back — nothing is written.
  - update db_commit_runs status='failed', error_message=str(exc).
  - Re-raise as HTTP 500 from the API layer.
"""

from __future__ import annotations

import asyncio
import math
import logging
import traceback
from typing import Any

from app.config.field_mapping import ARRAY_FK_MAP, SCALAR_FK_MAP
from app.repositories.extraction_repository import (
    fetch_final_merged_json,
    fetch_non_suppressed_experiences_for_commit as fetch_phone_experiences_for_commit,
)
from app.repositories.mobile_specs_repository import (
    fetch_brand_id,
    insert_commit_run,
    mark_url_registry_stored,
    update_commit_run,
)
from app.services.normalizer import LOOKUP_CACHE, clean_for_lookup
from app.services.staging_resolver import auto_resolve_staging_at_commit
from app.services.status_tracker import track_by_url_id
from app.services.validation_service import run_pre_commit_validation

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# In-memory commit progress store (mirrors scrape_orchestrator._progress).
# Keyed by final_id. Safe because the backend runs --workers 1. The frontend
# polls GET /approval/commit/progress which reads directly from here.
# Zero DB cost — no migrations, no extra queries during commit, pure in-process
# state. This is deliberately NOT persisted: it reflects a live, in-flight commit
# only, exactly like the scraper and youtube trackers.
# ---------------------------------------------------------------------------

_commit_progress: dict[int, str] = {}


def _set_commit_step(final_id: int, step: str) -> None:
    """Record the current commit phase for live polling. Overwrites prior step."""
    _commit_progress[final_id] = step
    logger.info("commit progress [final_id=%d]: %s", final_id, step)


def _clear_commit_step(final_id: int) -> None:
    """Remove the progress entry once the commit settles (success or failure)."""
    _commit_progress.pop(final_id, None)


def get_commit_step(final_id: int) -> str | None:
    """Called by the progress endpoint in approval.py. None = no active commit."""
    return _commit_progress.get(final_id)


# ---------------------------------------------------------------------------
# S2-P1-8: Display type → position semantic mapping
# Replaces brittle index-based defaulting (idx==0 → "Primary").
# Foldable phones may have Cover display at index 0 in final_json.
# Kept here because commit_plan_builder imports it.
# ---------------------------------------------------------------------------
_DISPLAY_TYPE_TO_POSITION: dict[str, str] = {
    "main":  "Primary",
    "inner": "Primary",    # foldable main/inner screen → Primary
    "cover": "Secondary",  # foldable cover/external screen → Secondary
}


# ---------------------------------------------------------------------------
# FK resolution helper (also imported by commit_plan_builder)
# ---------------------------------------------------------------------------

def _resolve_fk(value: Any, table_path: str) -> int | None:
    """
    Resolve a value to a lookup table PK at commit time.

    Args:
        value:      The field value. May already be an int (already-resolved PK),
                    a string (needs lookup), or None.
        table_path: \"schema.table.column\" key in LOOKUP_CACHE.

    Returns:
        Integer PK, or None if not resolvable.
    """
    if value is None:
        return None
    if isinstance(value, int):
        # Already resolved by normaliser.
        return value
    if not isinstance(value, str):
        logger.warning("_resolve_fk: unexpected type %s for table_path=%r value=%r", type(value).__name__, table_path, value)
        return None

    cache = LOOKUP_CACHE.get(table_path, {})
    cleaned = clean_for_lookup(value)
    pk = cache.get(cleaned)
    if pk is None:
        logger.warning("_resolve_fk: value=%r not found in cache for table_path=%r", value, table_path)
    return pk


def _resolve_array_fk(values: list[Any] | None, table_path: str) -> tuple[list[int], list[str]]:
    """
    Resolve a list of values to lookup PKs.

    Returns:
        (resolved_ids, unresolved_values)
    """
    if not values:
        return [], []
    resolved: list[int] = []
    unresolved: list[str] = []
    for v in values:
        pk = _resolve_fk(v, table_path)
        if pk is not None:
            resolved.append(pk)
        else:
            unresolved.append(str(v))
    return resolved, unresolved


# ---------------------------------------------------------------------------
# Thin wrappers — run each sync repo call in a thread
# ---------------------------------------------------------------------------

async def _t(fn, *args, **kwargs):
    """Run a synchronous repository function in a thread pool."""
    return await asyncio.to_thread(fn, *args, **kwargs)


def _commit_now_iso() -> str:
    """UTC ISO timestamp for committed_at stamping on phone_lifecycle."""
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Main orchestrator
# ---------------------------------------------------------------------------

async def run_db_commit(final_id: int, session_id: int | None) -> dict:
    """
    Phase 10 atomic commit: final_merged_json → mobile_specs schema.

    PRE-COMMIT (raises HTTP 400 if failed):
      Runs run_pre_commit_validation (Layer 3). If it fails, returns immediately
      without opening any writes. The db_commit_runs row is NOT created — nothing
      is written to the DB.

    SEQUENCE:
      Creates db_commit_runs row (status='running').
      Builds the write plan and executes it atomically via mobile_specs.commit_rows.
      On success: updates status='completed', marks url_registry='stored_mainDB',
      bakes the catalog blob, fires Run C.
      On failure: the RPC transaction already rolled back; updates status='failed',
      re-raises.

    Returns:
      {
        \"success\":           bool,
        \"model_id\":          int,
        \"commit_run_id\":     int,
        \"tables_written\":    list[str],
        \"rows_inserted\":     int,
        \"unresolved_fields\": list[str],
      }
    """
    # ── Step 0: Fetch final_merged_json package ──────────────────────────────
    package = await _t(fetch_final_merged_json, final_id)
    if not package:
        raise ValueError(f"run_db_commit: final_id={final_id} not found in final_merged_json")

    url_registry_id: int = package["url_registry_id"]
    final_json: dict = dict(package["final_json"])  # shallow copy — safe to mutate
    normalized_id: int = package.get("normalized_id")

    # ── Step 1: Pre-commit validation (Layer 3) ──────────────────────────────
    _set_commit_step(final_id, "Validating before commit")
    validation = await run_pre_commit_validation(
        final_id=final_id,
        url_registry_id=url_registry_id,
    )
    if not validation["passed"]:
        logger.warning(
            "run_db_commit: pre-commit validation FAILED for final_id=%d errors=%d",
            final_id, len(validation["errors"]),
        )
        _clear_commit_step(final_id)
        raise ValueError(
            f"Pre-commit validation failed ({len(validation['errors'])} errors). "
            f"Commit aborted. commit_val_id={validation.get('commit_val_id')}"
        )

    # ── Step 2: Create audit row ─────────────────────────────────────────────
    commit_run_id = await _t(insert_commit_run, final_id, url_registry_id, session_id)

    # ── Step 2.5: Auto-resolve pending staging entries ────────────────────────
    # Reads pipeline.lookup_value_staging WHERE url_registry_id=... AND status='pending_review'.
    # For each entry: INSERT into target table, hot-patch LOOKUP_CACHE / ALIAS_CACHE,
    # back-patch final_json (APPEND for arrays, REPLACE for scalars), mark resolved.
    # Skipped silently if no pending entries (steady-state behaviour).
    #
    # HARD-FAIL POLICY: if ANY staging entry fails to resolve, the commit is
    # aborted before a single mobile_specs write. A phone must never be committed
    # with unresolved lookup values silently dropped. The audit row is marked
    # 'failed' with the offending values, and we raise. Because no mobile_specs
    # writes have happened yet, nothing half-commits; fix the staging values
    # (e.g. classify camera features) and re-run the commit cleanly.
    _set_commit_step(final_id, "Resolving staged lookup values")
    auto_resolve_result = await auto_resolve_staging_at_commit(
        url_registry_id=url_registry_id,
        final_json=final_json,
    )
    if auto_resolve_result["inserted_count"] > 0:
        logger.info(
            "run_db_commit: Step 2.5 — auto-resolved %d staging entries for url_registry_id=%d",
            auto_resolve_result["inserted_count"], url_registry_id,
        )
    if auto_resolve_result["errors"]:
        # Build a compact, human-readable list of what could not be resolved.
        unresolved_staging = [
            f"staging_id={e.get('staging_id')} "
            f"value={e.get('extracted_value')!r}: {e.get('error')}"
            for e in auto_resolve_result["errors"]
        ]
        err_msg = (
            f"Staging resolution failed: {len(unresolved_staging)} value(s) for "
            f"url_registry_id={url_registry_id} could not be resolved. "
            f"Commit aborted before any mobile_specs write. Unresolved: "
            + "; ".join(unresolved_staging)
        )
        logger.error("run_db_commit: Step 2.5 — %s", err_msg)
        # Mark the audit row failed so the run is not mistaken for a success.
        await _t(
            update_commit_run,
            commit_run_id,
            "failed",
            None,                          # model_id — nothing committed
            [],                            # tables_written
            0,                             # rows_inserted
            0,                             # rows_updated
            unresolved_staging,            # unresolved_fields
            err_msg,                       # error_message
        )
        _clear_commit_step(final_id)
        raise ValueError(err_msg)

    # ── Commit state tracking ────────────────────────────────────────────────
    tables_written: list[str] = []
    rows_inserted: int = 0
    unresolved_fields: list[str] = []
    model_id: int = -1

    try:
        # ── Step 3: Resolve brand ────────────────────────────────────────────
        brand_name: str = final_json.get("brand", {}).get("brand_name", "")  # v5: was basic.brand
        brand_id: int | None = await _t(fetch_brand_id, brand_name)
        if brand_id is None:
            raise ValueError(
                f"run_db_commit: brand_name={brand_name!r} not found in public.brands. "
                "The brand must be pre-seeded before committing."
            )

        # ── Steps 4–20b: ATOMIC transactional write (Migration 75) ───────────
        # The old sequential idempotent-saga (~40 independent PostgREST upserts,
        # no transaction, half-commit risk) has been REPLACED by a single
        # transactional RPC. We build the exact same ordered write plan the
        # pre-commit dry-run validates (commit_plan_builder.build_commit_plan),
        # then execute it via mobile_specs.commit_rows, which runs the whole
        # sequence inside one Postgres transaction: all-or-nothing. Any
        # constraint/datatype error aborts the entire commit — no half phone.
        #
        # Because Check 6 of pre-commit validation already replayed this identical
        # plan through validate_commit_rows (rolled back), a failure here should be
        # rare; if one occurs, nothing is written and the audit row is marked
        # failed below.
        _set_commit_step(final_id, "Committing phone (atomic transaction)")

        from app.services.commit_plan_builder import build_commit_plan  # deferred import
        from app.services.commit_dry_run import _resolve_committed_model_id  # deferred import

        # IDENTITY LOCK: if this phone was already committed, resolve its stable
        # model_id (most recent completed db_commit_runs for this url_registry_id)
        # and pin it into the plan. commit_rows then resolves the existing phone
        # by THAT id, independent of model_name — so editing the model_name on a
        # recommit updates the same row in place instead of creating a second
        # phone with a new id. None on a fresh phone → natural-key insert path.
        pin_model_id = await asyncio.to_thread(_resolve_committed_model_id, url_registry_id)
        if pin_model_id is not None:
            logger.info(
                "run_db_commit: RECOMMIT detected — pinning model_id=%d for url_registry_id=%d",
                pin_model_id, url_registry_id,
            )

        plan = build_commit_plan(final_json, brand_id=brand_id, pin_model_id=pin_model_id)

        # commit_rows self-detects fresh-commit vs re-commit by looking up the
        # phone on (brand_id, model_name_lower):
        #   - FRESH phone  -> INSERT everything, new model_id.
        #   - RE-COMMIT    -> UPSERT the phones row IN PLACE (same model_id, phone
        #                     never deleted, so embeddings survive), then wipe and
        #                     rebuild all child rows for that model_id from the plan.
        # Either way it is ONE Postgres transaction: all-or-nothing. A mid-commit
        # failure rolls back the child wipe too, so a phone can never be left with
        # its children destroyed. See Migration 075c.
        def _rpc_commit_rows(p: list[dict]) -> dict:
            from app.core.supabase_client import get_client as _get_client
            client = _get_client()
            resp = client.schema("mobile_specs").rpc(
                "commit_rows", {"p_writes": p}
            ).execute()
            data = resp.data
            if isinstance(data, list):
                data = data[0] if data else {}
            return data or {}

        commit_result = await asyncio.to_thread(_rpc_commit_rows, plan)

        if not commit_result.get("ok"):
            raise ValueError(
                f"run_db_commit: commit_rows RPC returned non-ok result: {commit_result!r}"
            )

        model_id = commit_result.get("model_id")
        if not model_id:
            raise ValueError(
                "run_db_commit: commit_rows succeeded but returned no model_id. "
                f"result={commit_result!r}"
            )

        # was_recommit drives the re-embed decision at Step 24: an existing phone
        # was edited in place (specs may have changed), so its vector must be
        # refreshed. A fresh phone's first embed is handled by the same trigger's
        # first-embed path.
        was_recommit = bool(commit_result.get("was_recommit"))

        # commit_rows returns the row count under 'rows_written' (not
        # 'rows_inserted'); read the correct key so the audit row reflects the
        # true count instead of always logging 0 for the atomic write.
        rows_inserted += int(commit_result.get("rows_written", 0) or 0)
        _tw = commit_result.get("tables_written") or []
        for _t_name in _tw:
            if _t_name not in tables_written:
                tables_written.append(_t_name)

        logger.info(
            "run_db_commit: atomic commit_rows OK final_id=%d model_id=%s rows=%d tables=%d",
            final_id, model_id, rows_inserted, len(tables_written),
        )

        # ── Step 21: Commit phone_experiences (mark as committed) ─────────────
        # phone_experiences live in the pipeline schema. For Phase 10 the design
        # is to mark committed = TRUE on the pipeline rows (they are already the
        # final source of truth for Run B). The mobile_specs schema does not have
        # a separate experiences table — they are read via the pipeline schema.
        # We mark them via is_verified = TRUE on all non-suppressed rows.
        _set_commit_step(final_id, "Committing experiences")
        exp_count = await _t(_mark_experiences_committed, url_registry_id)
        if exp_count > 0:
            tables_written.append("pipeline.phone_experiences (marked committed)")
            rows_inserted += exp_count

        # ── Step 22: Mark url_registry.status = 'stored_mainDB' (LAST WRITE) ─
        _set_commit_step(final_id, "Finalizing commit")
        await _t(mark_url_registry_stored, url_registry_id)
        tables_written.append("pipeline.url_registry")

        # phone_lifecycle: the phone is now committed. Pin model_id + stamp
        # committed_at via mark_committed. Fire-and-forget: never fail the commit
        # on a status write. embedding_status -> pending because Step 24 fires
        # Run C which triggers the embed; the embedding stage will advance it.
        await track_by_url_id(
            url_registry_id, "commit_status", "committed",
            extra={"model_id": model_id, "committed_at": _commit_now_iso()},
        )
        await track_by_url_id(url_registry_id, "embedding_status", "pending")

        # ── Step 23: Update audit row ─────────────────────────────────────────
        await _t(
            update_commit_run,
            commit_run_id,
            "completed",
            model_id,
            list(dict.fromkeys(tables_written)),   # dedup, preserve order
            rows_inserted,
            0,
            unresolved_fields,
            None,
        )

        logger.info(
            "run_db_commit: SUCCESS final_id=%d model_id=%d commit_run_id=%d "
            "tables=%d rows_inserted=%d unresolved=%d",
            final_id, model_id, commit_run_id,
            len(tables_written), rows_inserted, len(unresolved_fields),
        )

        # ── Step 23.5: Bake the user-facing catalog blob (synchronous) ───────
        # The blob is PURE mobile_specs display data, which is fully written by
        # Step 22 above. We bake it now — before Run C — so the user product page
        # has its O(1) blob the instant the commit completes. Run C writes only
        # inferred/experience data, which never enters the blob, so there is no
        # reason to wait for it.
        #
        # bake_phone_safe NEVER raises: the phone is already committed, so a bake
        # failure must not fail the commit. A missed blob is repaired by the next
        # rebake_phone() call or the nightly backstop (rebake_all).
        _set_commit_step(final_id, "Baking product page")
        from app.services.bake_service import bake_phone_safe  # deferred import
        await bake_phone_safe(model_id, source_commit_run_id=commit_run_id)

        # ── Step 24: Fire Run C (Groups A–H) asynchronously ──────────────────
        # run_c_safely wraps run_c_engine — exceptions are caught and logged,
        # never propagated to the commit response.
        # trigger_embed=True on EVERY commit: after Run C finishes, the embedding
        # trigger runs. Its enqueue_or_first_embed gate then does the right thing
        # automatically — first embed for a brand-new phone, re-embed enqueue for
        # a recommit (the content-hash short-circuit inside the embedder still
        # skips the Gemini call when the assembled document is byte-identical, so
        # a no-op recommit costs nothing). was_recommit is passed through for
        # logging / audit context.
        from app.services.run_c_orchestrator import run_c_safely  # deferred import
        asyncio.create_task(
            run_c_safely(
                model_id=model_id,
                url_registry_id=url_registry_id,
                commit_run_id=commit_run_id,
                trigger_embed=True,
                was_recommit=was_recommit,
            )
        )
        logger.info(
            "run_db_commit: Run C orchestrator task scheduled for model_id=%d "
            "(was_recommit=%s, embedding will follow Run C)",
            model_id, was_recommit,
        )

        _clear_commit_step(final_id)
        return {
            "success":           True,
            "model_id":          model_id,
            "commit_run_id":     commit_run_id,
            "tables_written":    list(dict.fromkeys(tables_written)),
            "rows_inserted":     rows_inserted,
            "unresolved_fields": unresolved_fields,
        }

    except Exception as exc:
        tb = traceback.format_exc()
        logger.error(
            "run_db_commit: FAILED final_id=%d commit_run_id=%d error=%s\n%s",
            final_id, commit_run_id, exc, tb,
        )
        # phone_lifecycle: reflect the failed commit (recommit_pending is not right
        # here -- the phone was never committed this run; leave commit_status as-is
        # by not writing it. We do nothing to commit_status on failure.)
        # Best-effort: update audit row to failed. The commit_rows transaction has
        # already rolled back, so no mobile_specs rows persist.
        try:
            await _t(
                update_commit_run,
                commit_run_id,
                "failed",
                model_id if model_id != -1 else None,
                list(dict.fromkeys(tables_written)),
                rows_inserted,
                0,
                unresolved_fields,
                str(exc),
            )
        except Exception as audit_exc:
            logger.error(
                "run_db_commit: also failed to update db_commit_runs: %s", audit_exc
            )
        _clear_commit_step(final_id)
        raise


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _copy_if_present(
    src: dict[str, Any],
    dst: dict[str, Any],
    field_map: dict[str, str],  # {src_key: dst_key}
) -> None:
    """
    Copy fields from src → dst only when the value is not None.
    field_map maps source field name → destination column name.

    Used by commit_plan_builder (imported from here) to construct row dicts.

    NOTE — intentional "never clear" behaviour (N2):
      Fields whose value is None in src are silently skipped. To explicitly clear
      a committed field, an admin must issue a direct SQL update or a future
      "force_null" override path (not yet implemented).
    """
    for src_key, dst_key in field_map.items():
        val = src.get(src_key)
        if val is not None:
            dst[dst_key] = val


def _mark_experiences_committed(url_registry_id: int) -> int:
    """
    Mark all non-suppressed phone_experiences for this phone as is_verified=TRUE.
    Returns the number of rows updated.
    """
    from app.core.supabase_client import get_client as _get_client
    client = _get_client()
    result = (
        client
        .schema("pipeline")
        .table("phone_experiences")
        .update({"is_verified": True})
        .eq("url_registry_id", url_registry_id)
        .eq("is_suppressed", False)
        .eq("is_superseded", False)   # C3 fix: never touch superseded rows at commit
        .execute()
    )
    count = len(result.data or [])
    logger.debug("_mark_experiences_committed: url_registry_id=%d rows=%d", url_registry_id, count)
    return count
