"""
Phase 9.6 - Dry-Run Commit Validation Runner (Check 6 helper)

Bridges the pre-commit validator to the Postgres-truth dry-run:
  1. Resolves brand_id (same path the real commit uses).
  2. Builds the write plan via commit_plan_builder.build_commit_plan.
  3. Calls the mobile_specs.validate_commit_rows(jsonb) RPC, which replays the
     rows inside a rolled-back transaction and returns every constraint
     violation Postgres raises.
  4. Maps the RPC result into validator error/warning dicts.

This is the ONLY new dependency Check 6 adds to validation_service. It performs
NO writes of its own - the RPC always rolls back.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from app.core.supabase_client import get_client
from app.repositories.mobile_specs_repository import fetch_brand_id
from app.services.commit_plan_builder import build_commit_plan

logger = logging.getLogger(__name__)


def _resolve_committed_model_id(url_registry_id: int) -> int | None:
    """
    IDENTITY LOCK resolver (single source of truth, shared by the dry-run and the
    real commit).

    Returns the stable model_id of the phone previously committed for this
    url_registry_id, or None if it has never been committed (fresh phone).

    Source of truth: the most recent pipeline.db_commit_runs row with
    status='completed' for this url_registry_id. This is the same query
    run_c_orchestrator._resolve_model_id uses, kept here so BOTH the pre-commit
    dry-run and run_db_commit pin the identical model_id — otherwise the dry-run
    (unpinned) and the commit (pinned) could diverge on a renamed recommit.

    Synchronous (supabase-py); callers wrap in asyncio.to_thread.
    """
    client = get_client()
    resp = (
        client.schema("pipeline")
        .table("db_commit_runs")
        .select("model_id")
        .eq("url_registry_id", url_registry_id)
        .eq("status", "completed")
        .order("commit_run_id", desc=True)
        .limit(1)
        .execute()
    )
    rows = resp.data or []
    if rows and rows[0].get("model_id") is not None:
        return int(rows[0]["model_id"])
    return None


def _rpc_validate_commit_rows(plan: list[dict]) -> dict:
    """
    Synchronous call to the mobile_specs.validate_commit_rows RPC.
    Returns the parsed jsonb result: {ok, errors, blocked}.
    Wrapped by the async caller via asyncio.to_thread.
    """
    client = get_client()
    resp = client.schema("mobile_specs").rpc(
        "validate_commit_rows", {"p_writes": plan}
    ).execute()
    # supabase-py returns the scalar jsonb in resp.data
    data = resp.data
    if isinstance(data, list):  # some clients wrap scalar RETURNS in a list
        data = data[0] if data else {}
    return data or {}


async def run_commit_dry_run(
    final_id: int,
    final_json: dict,
    url_registry_id: int | None = None,
) -> dict:
    """
    Execute the Postgres-truth dry-run for one phone.

    url_registry_id: when provided, the dry-run resolves the committed model_id
    (if any) and pins it into the plan exactly as run_db_commit does, so a
    recommit — including one where the admin edited the model_name — validates
    against the correct existing row instead of dry-running as a brand-new phone.
    When None (older callers), the dry-run falls back to natural-key matching,
    which is still correct for fresh phones and name-stable recommits.

    Returns:
      {
        "ran":      bool,          # False if we could not build/run (e.g. no brand)
        "errors":   list[dict],    # hard constraint violations (block commit)
        "warnings": list[dict],    # advisory (e.g. blocked-by-parent)
        "skip_reason": str | None, # populated when ran=False
      }

    Never raises - any failure degrades to ran=False so the validator can still
    return its Checks 1-5 result.
    """
    # Resolve brand exactly as the commit does.
    brand_name = (final_json.get("brand", {}) or {}).get("brand_name", "") or ""
    brand_name = brand_name.strip()
    if not brand_name:
        return {
            "ran": False, "errors": [], "warnings": [],
            "skip_reason": "brand_name missing from final_json - cannot build commit plan.",
        }

    try:
        brand_id = await asyncio.to_thread(fetch_brand_id, brand_name)
    except Exception as exc:
        logger.warning("run_commit_dry_run: fetch_brand_id failed for %r: %s", brand_name, exc)
        brand_id = None

    if brand_id is None:
        # Not a row-level constraint - surface as a hard error the same way the
        # commit would fail at Step 3, so the admin sees it in the same place.
        return {
            "ran": True,
            "errors": [{
                "check": "commit_dry_run",
                "ref": "brand",
                "field": "brand.brand_name",
                "message": (
                    f"Brand {brand_name!r} is not in public.brands. It must be "
                    f"pre-seeded before this phone can be committed."
                ),
            }],
            "warnings": [],
            "skip_reason": None,
        }

    # Resolve the identity pin (same source of truth the real commit uses) so a
    # renamed recommit validates against the correct existing model_id.
    pin_model_id: int | None = None
    if url_registry_id is not None:
        try:
            pin_model_id = await asyncio.to_thread(
                _resolve_committed_model_id, url_registry_id
            )
        except Exception as exc:
            logger.warning(
                "run_commit_dry_run: pin resolution failed for url_registry_id=%s: %s",
                url_registry_id, exc,
            )
            pin_model_id = None

    # Build the plan (pure transform; reuses the commit's own row construction).
    try:
        plan = build_commit_plan(final_json, brand_id=brand_id, pin_model_id=pin_model_id)
    except Exception as exc:
        logger.error("run_commit_dry_run: build_commit_plan failed for final_id=%d: %s", final_id, exc)
        return {
            "ran": False, "errors": [], "warnings": [],
            "skip_reason": f"Could not build commit plan: {exc}",
        }

    if not plan:
        return {"ran": False, "errors": [], "warnings": [], "skip_reason": "empty plan"}

    # Call the rolled-back Postgres dry-run.
    try:
        result = await asyncio.to_thread(_rpc_validate_commit_rows, plan)
    except Exception as exc:
        logger.error("run_commit_dry_run: validate_commit_rows RPC failed for final_id=%d: %s", final_id, exc)
        return {
            "ran": False, "errors": [], "warnings": [],
            "skip_reason": f"Dry-run RPC failed: {exc}",
        }

    rpc_errors: list[dict] = result.get("errors", []) or []
    rpc_blocked: list[str] = result.get("blocked", []) or []

    errors: list[dict] = []
    for e in rpc_errors:
        errors.append({
            "check":      "commit_dry_run",
            "ref":        e.get("ref"),
            "table":      e.get("table"),
            "sqlstate":   e.get("sqlstate"),
            "constraint": e.get("constraint"),
            "message": _humanize_pg_error(e),
        })

    warnings: list[dict] = []
    for ref in rpc_blocked:
        warnings.append({
            "check":   "commit_dry_run_blocked",
            "ref":     ref,
            "message": (
                f"Write {ref!r} was skipped during validation because a parent row "
                f"it depends on failed. Fix the parent error(s) above, then re-validate."
            ),
        })

    return {"ran": True, "errors": errors, "warnings": warnings, "skip_reason": None}


def _humanize_pg_error(e: dict) -> str:
    """
    Turn a raw Postgres error into an admin-readable message while keeping the
    exact constraint/sqlstate for debugging.
    """
    ref = e.get("ref") or "?"
    con = e.get("constraint") or ""
    msg = e.get("message") or "constraint violation"
    sqlstate = e.get("sqlstate") or ""

    # Common SQLSTATE hints (see Postgres error codes).
    hint = {
        "23502": "a required value is missing (NOT NULL)",
        "23503": "a referenced lookup value does not exist (foreign key)",
        "23505": "this would duplicate an existing row (unique constraint)",
        "23514": "a value is outside its allowed range/format (check constraint)",
        "22003": "a number is too large for its column",
        "22P02": "a value has the wrong data type",
    }.get(sqlstate, "")

    parts = [f"[{ref}]"]
    if hint:
        parts.append(hint + ".")
    parts.append(msg)
    if con:
        parts.append(f"(constraint: {con})")
    return " ".join(parts)
