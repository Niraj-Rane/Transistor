"""
app/api/embeddings.py
======================
Phase EM7 — Sutradhar Console Embedding API

Admin-facing endpoints for embedding pipeline visibility and manual control.
All reads go through the embeddings_repository layer (sync, asyncio.to_thread).
All mutations go through embedding_pipeline.enqueue_or_first_embed or
embeddings_repository.enqueue_reembed.

Endpoints:
  GET  /admin/embeddings/status/{model_id}          — full embedding state for one phone
  GET  /admin/embeddings/runs/{model_id}             — last N audit rows
  GET  /admin/embeddings/queue                       — active queue rows (pending + claimed)
  GET  /admin/embeddings/conflicts/{model_id}        — conflict_flag=TRUE inference entries
  POST /admin/embeddings/enqueue                     — manual re-embed for one phone
  POST /admin/embeddings/enqueue-all-for-model-change — bulk re-embed (model change gate)

Schemas exposed: embeddings (read via repo), pipeline (inference_entries).
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app.core.auth_deps import get_current_admin
from app.core.activity_log import log_action
from app.core.rate_limiter import limiter
from app.core.supabase_client import get_client
from app.repositories.embeddings_repository import (
    enqueue_reembed,
    get_phone_embedding_row,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/embeddings", tags=["embeddings"])


# ---------------------------------------------------------------------------
# EM7.1 — GET /admin/embeddings/status/{model_id}
# Full embedding state for one phone: embedding row + active queue row
# ---------------------------------------------------------------------------

@router.get("/progress/{model_id}")
async def get_embedding_progress(model_id: int):
    """
    GET /admin/embeddings/progress/{model_id}

    Returns the current in-flight step for an embed of this phone, read from an
    in-memory dict in the embedding pipeline. ZERO DB cost — designed to be
    polled every ~2s by the Embedding console while an embed runs (mirrors the
    YouTube progress tracker pattern).

    current_step is null when no embed is in flight (idle, or already finished).
    When the frontend sees null after having seen a step, it does ONE final
    /status/{model_id} fetch to read the persisted result and stops polling.

    Returns:
        { "model_id": int, "current_step": str | null }
    """
    from app.services.embedding_pipeline import embed_progress_get
    return {"model_id": model_id, "current_step": embed_progress_get(model_id)}


# ---------------------------------------------------------------------------
# EM7.1 — GET /admin/embeddings/status/{model_id}
# Full embedding state for one phone: embedding row + active queue row
# ---------------------------------------------------------------------------

@router.get("/status/{model_id}")
async def get_embedding_status(model_id: int):
    """
    GET /admin/embeddings/status/{model_id}

    Returns the full embedding state for a phone:
      - phone_embeddings row (or null if never embedded)
      - Most recent embedding_runs row (or null)
      - Active embedding_queue row with status 'pending' or 'claimed' (or null)

    Never returns 404 — a phone that has not been embedded returns
    `{"embedding": null, "last_run": null, "active_queue_job": null}`.
    """
    # Fetch all three in parallel
    embedding_row, runs_rows, queue_rows = await asyncio.gather(
        asyncio.to_thread(get_phone_embedding_row, model_id),
        asyncio.to_thread(_fetch_recent_runs, model_id, limit=1),
        asyncio.to_thread(_fetch_active_queue_row, model_id),
    )

    # Strip the raw vector from the response (too large / not useful in UI)
    if embedding_row:
        embedding_row = {k: v for k, v in embedding_row.items() if k != "embedding"}

    return {
        "model_id":        model_id,
        "embedding":       embedding_row,
        "last_run":        runs_rows[0] if runs_rows else None,
        "active_queue_job": queue_rows,
    }


# ---------------------------------------------------------------------------
# EM7.2 — GET /admin/embeddings/runs/{model_id}
# Audit log — last N embedding_runs rows for one phone
# ---------------------------------------------------------------------------

@router.get("/runs/{model_id}")
async def get_embedding_runs(model_id: int, limit: int = 20, offset: int = 0):
    """
    GET /admin/embeddings/runs/{model_id}?limit=20&offset=0

    Returns the embedding_runs audit log for a phone, most recent first.
    Includes status, triggered_by, prior/new hash, run counts, and timestamps.
    """
    limit  = max(1, min(limit, 100))
    offset = max(0, offset)

    rows = await asyncio.to_thread(_fetch_recent_runs, model_id, limit=limit, offset=offset)
    return {
        "model_id":      model_id,
        "total_returned": len(rows),
        "limit":         limit,
        "offset":        offset,
        "runs":          rows,
    }


# ---------------------------------------------------------------------------
# EM7.3 — GET /admin/embeddings/queue
# Active queue — all pending + claimed rows across all phones
# ---------------------------------------------------------------------------

@router.get("/queue")
async def get_embedding_queue(limit: int = 50, offset: int = 0):
    """
    GET /admin/embeddings/queue?limit=50&offset=0

    Returns all pending and claimed embedding_queue rows across all phones.
    Ordered by queued_at ASC (oldest jobs first — mirrors worker FIFO order).

    Useful for the admin to see the re-embed backlog and any stuck jobs.
    """
    limit  = max(1, min(limit, 200))
    offset = max(0, offset)

    rows = await asyncio.to_thread(_fetch_queue_rows, limit=limit, offset=offset)
    return {
        "total_returned": len(rows),
        "limit":          limit,
        "offset":         offset,
        "queue":          rows,
    }


# ---------------------------------------------------------------------------
# EM7.4 — GET /admin/embeddings/conflicts/{model_id}
# conflict_flag=TRUE inference_entries for one phone (HITL review surface)
# ---------------------------------------------------------------------------

@router.get("/conflicts/{model_id}")
async def get_embedding_conflicts(model_id: int):
    """
    GET /admin/embeddings/conflicts/{model_id}

    Returns all inference_entries where conflict_flag=TRUE for this phone.
    These are Run C rules that fired but Run B already covers that category —
    the embedding pipeline suppressed the Run C entry (emitted_to_embedding=FALSE).

    The admin should verify the Run B entry is correct and (if needed) either:
      - Accept the Run B version (no action required)
      - Edit the Run B experience and trigger a manual re-embed

    Returns an empty list if no conflicts exist.
    """
    rows = await asyncio.to_thread(_fetch_conflict_entries, model_id)
    return {
        "model_id":       model_id,
        "conflict_count": len(rows),
        "conflicts":      rows,
    }


# ---------------------------------------------------------------------------
# EM7.4a — GET /admin/embeddings/phones
# List committed phones with their embedding status, for the tab's phone picker.
# ---------------------------------------------------------------------------

@router.get("/phones")
async def list_committed_phones(search: str | None = None, limit: int = 200):
    """
    GET /admin/embeddings/phones?search=&limit=200

    Returns committed phones (mobile_specs.phones) with a lightweight embedding
    status flag, for the Embedding tab's picker. Each row:
      { model_id, brand, model_name, embedded (bool), embedded_at (str|null) }

    Sorted brand then model_name. Optional case-insensitive search over
    brand + model_name.
    """
    limit = max(1, min(limit, 500))
    rows = await asyncio.to_thread(_fetch_committed_phones_with_status, search, limit)
    return {"total_returned": len(rows), "phones": rows}


# ---------------------------------------------------------------------------
# EM7.4b — GET /admin/embeddings/preview/{model_id}
# Assemble and return the FULL embedding document WITHOUT embedding it.
# This is the manual-review surface: the admin reads the exact text that would
# be sent to the embedding model (Run B + emitted Run C + [SPECS] tail, post-
# trim) and the content hash, then decides whether to trigger the embed.
# ---------------------------------------------------------------------------

@router.get("/preview/{model_id}")
async def preview_embedding_document(model_id: int):
    """
    GET /admin/embeddings/preview/{model_id}

    Assembles the embedding document for a phone and returns it for review.
    Does NOT call the embedding model and does NOT write anything.

    The returned document_hash can be compared against the currently stored
    phone_embeddings.document_hash (also returned as current_document_hash) to
    tell whether re-embedding would actually change the vector: if they match,
    a re-embed would short-circuit as 'skipped_unchanged'.

    Returns:
      {
        "model_id":               int,
        "phone":                  str | null,   # "Brand Model" for display
        "document":               str,          # the full text to be embedded
        "document_hash":          str,
        "current_document_hash":  str | null,   # stored hash (null if never embedded)
        "is_unchanged":           bool,         # preview hash == stored hash
        "char_length":            int,
        "token_estimate":         int,
        "run_b_count":            int,          # Run B entries after trim
        "run_c_count":            int,          # emitted Run C entries
        "trimmed_count":          int,          # Run B entries dropped to fit budget
        "sections":               dict,         # section -> [entry ids]
        "already_embedded":       bool,         # a phone_embeddings row exists
      }

    404 if model_id is not in mobile_specs.phones.
    """
    from app.services.embedding_pipeline import assemble_embedding_document

    phone_exists = await asyncio.to_thread(_phone_exists, model_id)
    if not phone_exists:
        raise HTTPException(
            status_code=404,
            detail=f"model_id={model_id} not found in mobile_specs.phones.",
        )

    # Assemble (fetch + build + trim) and read the current stored row in parallel.
    doc, existing = await asyncio.gather(
        assemble_embedding_document(model_id, None),
        asyncio.to_thread(get_phone_embedding_row, model_id),
    )

    phone_label = await asyncio.to_thread(_fetch_phone_label, model_id)
    current_hash = existing.get("document_hash") if existing else None

    return {
        "model_id":              model_id,
        "phone":                 phone_label,
        "document":              doc.text,
        "document_hash":         doc.document_hash,
        "current_document_hash": current_hash,
        "is_unchanged":          current_hash is not None and current_hash == doc.document_hash,
        "char_length":           doc.char_length,
        "token_estimate":        doc.token_estimate,
        "run_b_count":           doc.run_b_count,
        "run_c_count":           doc.run_c_count,
        "trimmed_count":         doc.trimmed_count,
        "sections":              doc.sections,
        "already_embedded":      existing is not None,
    }


# ---------------------------------------------------------------------------
# EM7.5 — POST /admin/embeddings/enqueue
# Manual re-embed for one phone
# ---------------------------------------------------------------------------
class EnqueueRequest(BaseModel):
    model_id: int
    reason:   str = "manual"
    """
    Enqueue reason stored in embedding_queue.reason.
    One of: 'manual'|'run_b_updated'|'run_c_updated'|'model_change'
    Default: 'manual'
    """


@router.post("/enqueue")
@limiter.limit("30/minute")
async def enqueue_embedding(
    body: EnqueueRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    POST /admin/embeddings/enqueue

    Manually enqueue a re-embed job for one phone.

    Behaviour:
      - If no existing phone_embeddings row exists: schedules an immediate
        first-embed (asyncio background task).
      - If the phone is already embedded: inserts a pending queue row.
        ON CONFLICT DO NOTHING if an active job already exists for this phone.

    Returns the resulting queue_id (null if skipped due to existing active job
    or if first-embed was triggered directly).
    """
    from app.services.embedding_pipeline import enqueue_or_first_embed

    # Check if phone exists in mobile_specs
    phone_exists = await asyncio.to_thread(_phone_exists, body.model_id)
    if not phone_exists:
        raise HTTPException(
            status_code=404,
            detail=f"model_id={body.model_id} not found in mobile_specs.phones.",
        )

    valid_reasons = {"manual", "run_b_updated", "run_c_updated", "model_change", "first_embed"}
    if body.reason not in valid_reasons:
        raise HTTPException(
            status_code=422,
            detail=f"Invalid reason '{body.reason}'. Must be one of: {sorted(valid_reasons)}",
        )

    # Pre-check embedding existence to determine the action message
    is_first_embed = await asyncio.to_thread(get_phone_embedding_row, body.model_id) is None

    await enqueue_or_first_embed(
        model_id=body.model_id,
        url_registry_id=None,   # manual trigger has no specific url context
        reason=body.reason,
    )

    logger.info(
        "enqueue_embedding: model_id=%d reason=%s is_first_embed=%s",
        body.model_id, body.reason, is_first_embed,
    )
    log_action(
        action_type="embed_trigger", admin=admin, request=request,
        target_kind="phone", target_id=body.model_id, model_id=body.model_id,
        metadata={"reason": body.reason, "is_first_embed": is_first_embed},
    )
    return {
        "model_id": body.model_id,
        "reason":   body.reason,
        "status":   "enqueued",
        "message":  (
            "First embed scheduled immediately as background task."
            if is_first_embed
            else "Re-embed job added to embedding_queue."
        ),
    }



# ---------------------------------------------------------------------------
# EM7.6 — POST /admin/embeddings/enqueue-all-for-model-change
# Bulk re-embed — model change gate (requires confirm=true)
# ---------------------------------------------------------------------------

class EnqueueAllRequest(BaseModel):
    confirm: bool = False
    """
    Safety gate — must be explicitly set to true to trigger bulk re-embed.
    This will enqueue a re-embed job for EVERY phone in mobile_specs.phones.
    """
    batch_size: int = 50
    """
    Max phones to enqueue per request call.
    Range: 1-200. Default: 50.
    Use with offset to paginate across the full catalogue.
    """
    offset: int = 0
    """
    Skip this many phones from the sorted model_id list before enqueuing.
    """


@router.post("/enqueue-all-for-model-change")
@limiter.limit("10/minute")
async def enqueue_all_for_model_change(
    body: EnqueueAllRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    POST /admin/embeddings/enqueue-all-for-model-change

    Bulk enqueue a re-embed for the entire catalogue due to a model change
    (e.g. upgrading from gemini-embedding-001 to a new model version).

    SAFETY GATE: body.confirm must be true or this returns 400.

    Paginates through mobile_specs.phones sorted by model_id.
    Call repeatedly with offset until total_remaining == 0.

    Returns:
      {
        "total_phones":    int,   — total phones in catalogue
        "enqueued":        int,   — jobs inserted this call
        "skipped":         int,   — phones already had active queue jobs
        "total_remaining": int,   — phones not yet processed
        "offset_next":     int,   — pass as offset in the next call
      }
    """
    if not body.confirm:
        raise HTTPException(
            status_code=400,
            detail=(
                "Safety gate: set confirm=true to proceed with bulk re-embed. "
                "This will enqueue a re-embed for every phone in the catalogue."
            ),
        )

    batch_size = max(1, min(body.batch_size, 200))
    offset     = max(0, body.offset)

    # Resolve all model_ids
    all_model_ids = await asyncio.to_thread(_fetch_all_model_ids)
    total_phones  = len(all_model_ids)

    batch         = all_model_ids[offset: offset + batch_size]
    total_remaining = max(0, total_phones - offset - len(batch))

    if not batch:
        return {
            "total_phones":    total_phones,
            "enqueued":        0,
            "skipped":         0,
            "total_remaining": total_remaining,
            "offset_next":     offset + batch_size,
        }

    enqueued = 0
    skipped  = 0

    for model_id in batch:
        queue_id = await asyncio.to_thread(
            enqueue_reembed, model_id, None, "model_change"
        )
        if queue_id is not None:
            enqueued += 1
        else:
            skipped += 1

    logger.info(
        "enqueue_all_for_model_change: enqueued=%d skipped=%d "
        "offset=%d batch_size=%d total_remaining=%d",
        enqueued, skipped, offset, batch_size, total_remaining,
    )
    log_action(
        action_type="embed_trigger", admin=admin, request=request,
        target_kind="batch",
        target_label=f"Re-embed catalogue · {enqueued} enqueued",
        metadata={"reason": "model_change", "enqueued": enqueued,
                  "skipped": skipped, "offset": offset,
                  "total_remaining": total_remaining},
    )
    return {
        "total_phones":    total_phones,
        "enqueued":        enqueued,
        "skipped":         skipped,
        "total_remaining": total_remaining,
        "offset_next":     offset + batch_size,
    }


# ---------------------------------------------------------------------------
# Private DB helpers (sync — called via asyncio.to_thread)
# ---------------------------------------------------------------------------

def _fetch_recent_runs(model_id: int, limit: int = 20, offset: int = 0) -> list[dict]:
    """SELECT last N embedding_runs rows for model_id, newest first."""
    result = (
        get_client()
        .schema("embeddings")
        .table("embedding_runs")
        .select(
            "embedding_run_id, status, triggered_by, embedding_model, embedding_dim, "
            "new_document_hash, prior_document_hash, "
            "new_run_b_count, new_run_c_count, prior_run_b_count, prior_run_c_count, "
            "trimmed_entry_count, error_message, started_at, finished_at"
        )
        .eq("model_id", model_id)
        .order("embedding_run_id", desc=True)
        .range(offset, offset + limit - 1)
        .execute()
    )
    return result.data or []


def _fetch_active_queue_row(model_id: int) -> dict | None:
    """SELECT the active (pending or claimed) embedding_queue row for model_id."""
    result = (
        get_client()
        .schema("embeddings")
        .table("embedding_queue")
        .select(
            "queue_id, status, reason, claimed_by, "
            "queued_at, claimed_at, url_registry_id"
        )
        .eq("model_id", model_id)
        .in_("status", ["pending", "claimed"])
        .order("queued_at", desc=False)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    return rows[0] if rows else None


def _fetch_queue_rows(limit: int = 50, offset: int = 0) -> list[dict]:
    """SELECT all active embedding_queue rows across all phones, FIFO order."""
    result = (
        get_client()
        .schema("embeddings")
        .table("embedding_queue")
        .select(
            "queue_id, model_id, url_registry_id, reason, "
            "status, claimed_by, queued_at, claimed_at"
        )
        .in_("status", ["pending", "claimed"])
        .order("queued_at", desc=False)
        .range(offset, offset + limit - 1)
        .execute()
    )
    return result.data or []


def _fetch_conflict_entries(model_id: int) -> list[dict]:
    """SELECT inference_entries where conflict_flag=TRUE for model_id."""
    result = (
        get_client()
        .schema("pipeline")
        .table("inference_entries")
        .select(
            "id, rule_key, inference_text, sentiment, confidence, "
            "defers_to_runb_category, emitted_to_embedding, "
            "input_field_snapshot, created_at"
        )
        .eq("model_id", model_id)
        .eq("conflict_flag", True)
        .order("rule_key")
        .execute()
    )
    return result.data or []


def _phone_exists(model_id: int) -> bool:
    """Check mobile_specs.phones has a row for model_id."""
    result = (
        get_client()
        .schema("mobile_specs")
        .table("phones")
        .select("model_id")
        .eq("model_id", model_id)
        .limit(1)
        .execute()
    )
    return bool(result.data)


def _fetch_all_model_ids() -> list[int]:
    """Return all model_ids from mobile_specs.phones, sorted ASC."""
    result = (
        get_client()
        .schema("mobile_specs")
        .table("phones")
        .select("model_id")
        .order("model_id")
        .execute()
    )
    return [r["model_id"] for r in (result.data or [])]


def _fetch_committed_phones_with_status(search: str | None, limit: int) -> list[dict]:
    """
    List committed phones joined with their embedding status.

    Reads mobile_specs.phones, public.brands, and embeddings.phone_embeddings
    as THREE separate queries and merges them in Python. We do NOT use
    PostgREST's embed syntax (`brands(brand_name)`) because the FK from
    mobile_specs.phones.brand_id -> public.brands.brand_id is cross-schema and
    PostgREST's schema cache does not consistently discover it (PGRST200).
    Doing the join manually avoids that whole class of failure.

    Optional search filters case-insensitively over brand_name + model_name
    after the merge.
    """
    client = get_client()

    # 1. Phones (no embed)
    phones_res = (
        client
        .schema("mobile_specs")
        .table("phones")
        .select("model_id, model_name, brand_id")
        .order("model_id", desc=True)
        .limit(limit if not search else 500)
        .execute()
    )
    phones = phones_res.data or []
    if not phones:
        return []

    # 2. Brands lookup by the brand_ids actually referenced. public schema is
    #    addressed via .schema("public") explicitly (the default schema may be
    #    set elsewhere; being explicit is safer).
    brand_ids = sorted({p["brand_id"] for p in phones if p.get("brand_id") is not None})
    brand_name_map: dict[int, str] = {}
    if brand_ids:
        brands_res = (
            client
            .schema("public")
            .table("brands")
            .select("brand_id, brand_name")
            .in_("brand_id", brand_ids)
            .execute()
        )
        for b in (brands_res.data or []):
            brand_name_map[b["brand_id"]] = (b.get("brand_name") or "").strip()

    # 3. Embedding status map: model_id -> embedded_at
    emb_res = (
        client
        .schema("embeddings")
        .table("phone_embeddings")
        .select("model_id, embedded_at")
        .execute()
    )
    embedded_map = {r["model_id"]: r.get("embedded_at") for r in (emb_res.data or [])}

    # 4. Merge in Python
    out: list[dict] = []
    needle = (search or "").strip().lower()
    for p in phones:
        brand_name = brand_name_map.get(p.get("brand_id"), "")
        model_name = (p.get("model_name") or "").strip()
        if needle and needle not in f"{brand_name} {model_name}".lower():
            continue
        mid = p["model_id"]
        out.append({
            "model_id":    mid,
            "brand":       brand_name,
            "model_name":  model_name,
            "embedded":    mid in embedded_map,
            "embedded_at": embedded_map.get(mid),
        })
        if len(out) >= limit:
            break
    return out


def _fetch_phone_label(model_id: int) -> str | None:
    """
    Return a human-readable "Brand Model" label for a phone, for the preview
    header. Resolves brand_name via a second query (cross-schema FK embed is
    not used — see _fetch_committed_phones_with_status for the rationale).
    Returns None if the phone row is missing.
    """
    client = get_client()
    result = (
        client
        .schema("mobile_specs")
        .table("phones")
        .select("model_name, brand_id")
        .eq("model_id", model_id)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    if not rows:
        return None
    row = rows[0]
    model_name = (row.get("model_name") or "").strip()
    brand_id = row.get("brand_id")
    brand_name = ""
    if brand_id is not None:
        b_res = (
            client
            .schema("public")
            .table("brands")
            .select("brand_name")
            .eq("brand_id", brand_id)
            .limit(1)
            .execute()
        )
        b_rows = b_res.data or []
        if b_rows:
            brand_name = (b_rows[0].get("brand_name") or "").strip()
    label = f"{brand_name} {model_name}".strip()
    return label or None
