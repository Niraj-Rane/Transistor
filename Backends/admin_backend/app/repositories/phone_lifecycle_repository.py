"""
Migration 084 — phone_lifecycle repository.

Data-access layer for pipeline.phone_lifecycle, the per-phone identity + lifecycle
spine introduced in migration 084. This is the table every Admin page's status
mechanism reads from and writes to going forward.

WHY THIS EXISTS
  Before 084, "a phone" was a scatter of pipeline.url_registry rows and phone
  identity was faked by anointing the gsmarena row as the anchor (see the now-
  deprecated get_gsmarena_anchor). phone_lifecycle promotes the phone to a first-
  class row keyed by a surrogate phone_id, with a case-fold-safe natural key
  (brand_key, model_key). This repo is the single resolve-or-create entry point
  plus the typed per-track status setters.

IDENTITY RULES (must match migration 084)
  - Natural key is (brand_key, model_key) = (lower(btrim(brand)), lower(btrim(model))).
    Those columns are GENERATED in the DB; NEVER write them from Python. We match
    on them by passing the raw brand/model and letting the DB compare, or by
    lowercasing in the WHERE clause here.
  - phone_id is the stable anchor. model_id is filled only at commit.
  - scrape_status and review_status are DERIVED (trigger / recompute-maintained).
    DO NOT hand-set them here. All other track columns are AUTHORITATIVE and have
    explicit setters below.

CONVENTIONS
  Synchronous supabase client (same as pipeline_jobs_repository /
  pipeline_run_repository); async callers wrap calls in asyncio.to_thread().
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.core.supabase_client import get_client

_SCHEMA = "pipeline"
_TABLE = "phone_lifecycle"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _norm(s: str) -> str:
    """Mirror the DB generated-key normalization: lower(btrim(...))."""
    return (s or "").strip().lower()


# ---------------------------------------------------------------------------
# RESOLVE / CREATE
# ---------------------------------------------------------------------------

def get_phone_by_id(phone_id: int) -> dict | None:
    """Fetch a full phone_lifecycle row by phone_id, or None."""
    result = (
        get_client()
        .schema(_SCHEMA)
        .table(_TABLE)
        .select("*")
        .eq("phone_id", phone_id)
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


def find_phone(brand: str, model_name: str) -> dict | None:
    """
    Resolve a phone by its natural key. Matches on the generated key columns using
    the same normalization the DB uses, so 'Poco'/'POCO' resolve to one row.
    Returns the full row or None.
    """
    result = (
        get_client()
        .schema(_SCHEMA)
        .table(_TABLE)
        .select("*")
        .eq("brand_key", _norm(brand))
        .eq("model_key", _norm(model_name))
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


def resolve_or_create_phone(brand: str, model_name: str) -> tuple[dict, bool]:
    """
    The register-phones entry point. Returns (row, created).

    If a phone with this normalized (brand, model_name) exists, returns it with
    created=False. Otherwise inserts a new phone_lifecycle row (stamping
    pipeline_started_at) and returns it with created=True.

    Concurrency-safe: the insert may race another request; the UNIQUE(brand_key,
    model_key) constraint makes the loser's insert fail, so on insert error we
    re-resolve and return the winner's row. Callers therefore never mint dupes
    even under concurrent registration of the same phone.

    Display casing: the FIRST registration's brand/model_name spelling becomes the
    canonical display value. Later registrations that differ only by case resolve
    to the existing row and do NOT overwrite the display casing.
    """
    existing = find_phone(brand, model_name)
    if existing is not None:
        return existing, False

    try:
        result = (
            get_client()
            .schema(_SCHEMA)
            .table(_TABLE)
            .insert({
                "brand": brand.strip(),
                "model_name": model_name.strip(),
                "pipeline_started_at": _now_iso(),
            })
            .execute()
        )
        if not result.data:
            raise RuntimeError("resolve_or_create_phone: insert returned no data")
        return result.data[0], True
    except Exception:
        # Likely a UNIQUE violation from a concurrent insert of the same phone.
        # Re-resolve; if the row now exists, the race resolved fine.
        raced = find_phone(brand, model_name)
        if raced is not None:
            return raced, False
        raise


# ---------------------------------------------------------------------------
# AUTHORITATIVE TRACK STATUS SETTERS
#   One per parallel track. scrape_status / review_status are intentionally
#   ABSENT here -- they are DERIVED and must not be hand-set.
# ---------------------------------------------------------------------------

# Allowed values per track, mirrored from the migration 084 CHECK constraints so
# a bad value is caught in Python with a clear error before hitting the DB.
_TRACK_VALUES: dict[str, set[str]] = {
    "youtube_status": {"not_started", "searching", "searched", "transcripts_ready", "failed"},
    "run_a_status": {"pending", "running", "done", "failed"},
    "run_b_status": {"pending", "running", "done", "failed"},
    "normalization_status": {"pending", "running", "done", "staging_blocked", "failed"},
    "enrichment_status": {"not_applicable", "pending", "running", "done", "failed"},
    "commit_status": {"uncommitted", "committed", "recommit_pending"},
    "embedding_status": {"not_started", "pending", "running", "done", "stale", "failed"},
    "images_status": {"none", "processing", "in_review", "published", "failed"},
    "price_status": {"not_tracked", "binding", "tracking", "stale", "failed"},
}


def set_track_status(phone_id: int, track: str, value: str,
                     extra: dict[str, Any] | None = None) -> None:
    """
    Set one AUTHORITATIVE track column on a phone.

    track must be one of _TRACK_VALUES; value must be legal for that track. Raises
    ValueError on either mismatch (fail fast rather than emit a DB CHECK error).

    extra lets a caller set companion columns in the same write (e.g. committed_at
    when moving commit_status -> committed, or model_id at commit).
    """
    if track not in _TRACK_VALUES:
        raise ValueError(
            f"set_track_status: unknown/forbidden track {track!r}. "
            f"(scrape_status and review_status are derived and cannot be set here.) "
            f"Valid: {sorted(_TRACK_VALUES)}"
        )
    if value not in _TRACK_VALUES[track]:
        raise ValueError(
            f"set_track_status: {value!r} is not valid for {track}. "
            f"Valid: {sorted(_TRACK_VALUES[track])}"
        )

    patch: dict[str, Any] = {track: value}
    if extra:
        patch.update(extra)

    result = (
        get_client()
        .schema(_SCHEMA)
        .table(_TABLE)
        .update(patch)
        .eq("phone_id", phone_id)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"set_track_status: no phone_lifecycle row updated for phone_id={phone_id}"
        )


def mark_committed(phone_id: int, model_id: int) -> None:
    """
    Convenience for the commit path: set commit_status='committed', stamp
    committed_at, and pin the mobile_specs model_id in one write.
    """
    set_track_status(
        phone_id, "commit_status", "committed",
        extra={"model_id": model_id, "committed_at": _now_iso()},
    )


def set_working_admin(phone_id: int, admin_id: str | None) -> None:
    """
    Soft-ownership setter for the edit-lock UI. Pass admin_id=None to release.
    Not a hard lock -- advisory only (a single Redis lock comes later); this is
    just the persistent "who is on this phone" pointer the dashboard reads.
    """
    (
        get_client()
        .schema(_SCHEMA)
        .table(_TABLE)
        .update({"working_admin_id": admin_id})
        .eq("phone_id", phone_id)
        .execute()
    )


def set_review_in_review_by_url_id(url_registry_id: int,
                                  admin_id: str | None = None) -> bool:
    """
    Set review_status='in_review' for the phone owning url_registry_id, and
    optionally stamp working_admin_id.

    review_status is normally DERIVED by the migration-086 trigger, so
    set_track_status refuses it. But 'in_review' is the ONE review state the
    trigger cannot infer from gates -- it means an admin has actively opened a
    review session. This is the legitimate setter for that transition; the
    trigger's guard then protects 'in_review' from being clobbered back to
    'ready' until the gates actually change (approve -> approved, or fmj deleted
    -> not_ready). Writing directly here (not via set_track_status) is therefore
    intentional, not a bypass of the derived-track rule.

    Returns True if a row was updated, False if the phone_id couldn't be resolved.
    Never raises for the unresolved case.
    """
    phone_id = resolve_phone_id_by_url_id(url_registry_id)
    if phone_id is None:
        return False
    patch: dict[str, Any] = {"review_status": "in_review"}
    if admin_id is not None:
        patch["working_admin_id"] = admin_id
    (
        get_client()
        .schema(_SCHEMA)
        .table(_TABLE)
        .update(patch)
        .eq("phone_id", phone_id)
        .execute()
    )
    return True


# ---------------------------------------------------------------------------
# url_registry_id -> phone_id bridge  (for orchestrators that hold the canonical
# anchor url_id, not the phone_id). Single-hop lookup on the backfilled column.
# ---------------------------------------------------------------------------

def resolve_phone_id_by_url_id(url_registry_id: int) -> int | None:
    """
    Resolve phone_id from a url_registry_id (migration 084 backfilled url_registry
    .phone_id, so this is one indexed hop). Returns None if the row is missing or
    somehow has no phone_id -- callers treat None as "skip status update".
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("url_registry")
        .select("phone_id")
        .eq("url_id", url_registry_id)
        .limit(1)
        .execute()
    )
    if not result.data:
        return None
    return result.data[0].get("phone_id")


def set_track_status_by_url_id(url_registry_id: int, track: str, value: str,
                               extra: dict[str, Any] | None = None) -> bool:
    """
    Convenience for orchestrators that hold a canonical url_registry_id: resolve
    its phone_id then set the track status. Returns True if a row was updated,
    False if the phone_id could not be resolved (never raises for that case).

    Designed to be wrapped in asyncio.to_thread AND fire-and-forget: a status
    write must NEVER fail or slow the pipeline stage it observes. Callers should
    swallow exceptions (see the _safe_set_status helper pattern in orchestrators).
    """
    phone_id = resolve_phone_id_by_url_id(url_registry_id)
    if phone_id is None:
        return False
    set_track_status(phone_id, track, value, extra=extra)
    return True


def resolve_phone_id_by_model_id(model_id: int) -> int | None:
    """
    Resolve phone_id from a committed model_id (phone_lifecycle.model_id was
    stamped at commit). Returns None if no lifecycle row carries this model_id
    -- callers treat None as "skip status update".

    Used by the embedding pipeline, which works in model_id and may not hold a
    url_registry_id.
    """
    result = (
        get_client()
        .schema(_SCHEMA)
        .table(_TABLE)
        .select("phone_id")
        .eq("model_id", model_id)
        .limit(1)
        .execute()
    )
    if not result.data:
        return None
    return result.data[0].get("phone_id")


def set_track_status_by_model_id(model_id: int, track: str, value: str,
                                 extra: dict[str, Any] | None = None) -> bool:
    """
    Like set_track_status_by_url_id but keyed by committed model_id. Returns
    True if a row was updated, False if the model_id couldn't be resolved.
    Never raises for the unresolved case.
    """
    phone_id = resolve_phone_id_by_model_id(model_id)
    if phone_id is None:
        return False
    set_track_status(phone_id, track, value, extra=extra)
    return True
