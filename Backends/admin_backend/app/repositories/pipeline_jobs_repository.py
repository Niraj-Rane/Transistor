"""
A2 — pipeline_jobs repository.

Data-access layer for the DB-backed job queue (pipeline.pipeline_jobs).

Two callers, two concerns:
  - The API ENQUEUES: resolve + gate-validate inputs, then enqueue_job(...) and
    return the job_id instantly. No pipeline work happens on the request path.
  - The WORKER DRAINS: claim_next_job(...) -> mark_running -> update_progress* ->
    mark_succeeded / mark_failed. reap_stale_jobs recovers crashed workers.

All functions are synchronous (supabase sync client), designed to be wrapped in
asyncio.to_thread() by async callers -- same convention as pipeline_run_repository.

See migrations 079 / 080 for the full design rationale and the race-free
FOR UPDATE SKIP LOCKED claim.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.core.supabase_client import get_client


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# ENQUEUE (API side)
# ---------------------------------------------------------------------------

def enqueue_job(
    *,
    job_type: str,
    payload: dict[str, Any],
    priority: int = 100,
    url_registry_id: int | None = None,
    pipeline_run_id: str | None = None,
    max_attempts: int = 1,
    enqueued_by: str | None = None,
) -> int:
    """
    Inserts a 'queued' job and returns its job_id.

    payload MUST contain already-resolved, already-gate-validated inputs -- the
    worker executes them verbatim and never re-resolves or re-checks the gate.

    priority: lower = sooner (default 100). Give quick jobs a smaller number to
    let them jump ahead of long run_all jobs.
    """
    row: dict[str, Any] = {
        "job_type":     job_type,
        "payload":      payload,
        "priority":     priority,
        "max_attempts": max_attempts,
    }
    if url_registry_id is not None: row["url_registry_id"] = url_registry_id
    if pipeline_run_id is not None: row["pipeline_run_id"] = pipeline_run_id
    if enqueued_by     is not None: row["enqueued_by"]     = enqueued_by

    result = (
        get_client()
        .schema("pipeline")
        .table("pipeline_jobs")
        .insert(row)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"enqueue_job: insert returned no data (job_type={job_type!r})"
        )
    return result.data[0]["job_id"]


# ---------------------------------------------------------------------------
# CLAIM + LIFECYCLE (worker side)
# ---------------------------------------------------------------------------

def claim_next_job(worker_id: str) -> dict | None:
    """
    Atomically claims the highest-priority queued job for this worker, or returns
    None if the queue is empty (the worker then sleeps and polls again).

    Delegates to the pipeline.claim_next_job SQL function so the FOR UPDATE SKIP
    LOCKED semantics run server-side in one round-trip and are race-free across
    any number of workers.
    """
    result = (
        get_client()
        .schema("pipeline")
        .rpc("claim_next_job", {"p_worker_id": worker_id})
        .execute()
    )
    data = result.data or []
    return data[0] if data else None


def mark_running(job_id: int) -> None:
    """Transitions a claimed job to 'running' and stamps started_at."""
    (
        get_client()
        .schema("pipeline")
        .table("pipeline_jobs")
        .update({"status": "running", "started_at": _now_iso()})
        .eq("job_id", job_id)
        .execute()
    )


def update_progress(job_id: int, progress: dict[str, Any]) -> None:
    """
    Overwrites the job's live progress blob. This is the DB home for what used to
    be the in-memory _commit_progress / embed_progress / _yt_progress trackers --
    under a separate worker process, in-memory progress is invisible to the API,
    so it must live on the row. Fire-and-forget friendly: callers may wrap in
    asyncio.create_task and ignore failures.
    """
    (
        get_client()
        .schema("pipeline")
        .table("pipeline_jobs")
        .update({"progress": progress})
        .eq("job_id", job_id)
        .execute()
    )


def mark_succeeded(job_id: int, result: dict[str, Any] | None = None) -> None:
    """Terminal success: status='succeeded', finished_at set, result stored."""
    patch: dict[str, Any] = {"status": "succeeded", "finished_at": _now_iso()}
    if result is not None:
        patch["result"] = result
    (
        get_client()
        .schema("pipeline")
        .table("pipeline_jobs")
        .update(patch)
        .eq("job_id", job_id)
        .execute()
    )


def mark_failed(job_id: int, error: str, *, requeue: bool = False) -> None:
    """
    Terminal failure (requeue=False): status='failed', finished_at set, error stored.

    requeue=True instead resets the job to 'queued' (clearing the lock) so it is
    retried by any worker -- use only when attempts < max_attempts and the failure
    is transient. The caller owns the attempts check; this function does not gate it.
    """
    if requeue:
        patch: dict[str, Any] = {
            "status": "queued", "worker_id": None, "locked_at": None, "error": error,
        }
    else:
        patch = {"status": "failed", "finished_at": _now_iso(), "error": error}
    (
        get_client()
        .schema("pipeline")
        .table("pipeline_jobs")
        .update(patch)
        .eq("job_id", job_id)
        .execute()
    )


def reap_stale_jobs(stale_seconds: int = 900) -> dict[str, int]:
    """
    Recovers jobs abandoned by crashed workers. Rows stuck in claimed/running past
    stale_seconds with retry budget left are requeued; out-of-retries rows are
    failed. Returns {"requeued": n, "failed": m}. Run periodically from the worker.
    """
    result = (
        get_client()
        .schema("pipeline")
        .rpc("reap_stale_jobs", {"p_stale_seconds": stale_seconds})
        .execute()
    )
    data = result.data or [{}]
    row = data[0] if data else {}
    return {"requeued": row.get("requeued", 0), "failed": row.get("failed", 0)}


# ---------------------------------------------------------------------------
# READ (status / admin views)
# ---------------------------------------------------------------------------

def fetch_job(job_id: int) -> dict | None:
    """Fetches a single job row by job_id, or None if not found."""
    result = (
        get_client()
        .schema("pipeline")
        .table("pipeline_jobs")
        .select("*")
        .eq("job_id", job_id)
        .limit(1)
        .execute()
    )
    return result.data[0] if result.data else None


def fetch_jobs_for_phone(url_registry_id: int, limit: int = 20) -> list[dict]:
    """Recent jobs for a phone, newest first -- for an admin queue view."""
    result = (
        get_client()
        .schema("pipeline")
        .table("pipeline_jobs")
        .select(
            "job_id, job_type, status, priority, attempts, max_attempts, "
            "enqueued_by, progress, error, created_at, started_at, finished_at, "
            "pipeline_run_id"
        )
        .eq("url_registry_id", url_registry_id)
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )
    return result.data or []


def count_active_jobs() -> dict[str, int]:
    """
    Returns {queued, claimed, running} counts -- a cheap health check for the
    worker/queue (e.g. for the diagnostics endpoint or a 'queue depth' badge).
    """
    out = {"queued": 0, "claimed": 0, "running": 0}
    for st in out:
        res = (
            get_client()
            .schema("pipeline")
            .table("pipeline_jobs")
            .select("job_id", count="exact")
            .eq("status", st)
            .limit(1)
            .execute()
        )
        out[st] = res.count or 0
    return out
