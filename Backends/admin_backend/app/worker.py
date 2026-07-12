"""
app/worker.py
=============
A2 job-queue worker (standalone process).

Runs BESIDE uvicorn on the same VPS, as its own process:

    python -m app.worker

Loop: claim the next queued job (race-free, FOR UPDATE SKIP LOCKED) -> dispatch
to the matching pipeline service by job_type -> mark terminal. When the queue is
empty, sleep briefly and poll again. A periodic reaper recovers jobs abandoned by
a crashed worker.

WHY A SEPARATE PROCESS (not an asyncio task inside uvicorn):
  - Decoupled lifecycle: restart the web server without killing in-flight jobs,
    and vice versa. Survives the frequent dev-time backend restarts because the
    queue lives in Postgres, not process memory.
  - One worker = one place all admins' jobs serialize through, so concurrency is
    capped by worker count, not admin count. That is the multi-admin-safety fix.
  - The future in-process rate governor (A3) sees 100% of Gemini traffic because
    all jobs run in this one process -> no Redis needed until >1 worker.

The dispatched service functions (run_spec_extraction, etc.) already:
  - take plain args (no FastAPI request scope),
  - do their own gate check + pipeline_runs tracking via pipeline_run_id,
so the worker stays thin: it never re-resolves inputs or re-checks the gate --
the API did that at enqueue time and stored the resolved inputs in payload.
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import socket
import uuid

from app.repositories.pipeline_jobs_repository import (
    claim_next_job,
    mark_running,
    mark_succeeded,
    mark_failed,
    reap_stale_jobs,
)

logger = logging.getLogger("pipeline.worker")

# Poll interval when the queue is empty (seconds). Short enough to feel responsive
# for an admin waiting on a job, long enough not to hammer the DB.
_IDLE_POLL_SECONDS = 2.0

# How often to run the stale-job reaper (seconds).
_REAP_INTERVAL_SECONDS = 120.0

# A job is considered abandoned if locked this long ago (seconds). Must exceed the
# longest legitimate job runtime so a slow-but-alive job is never reaped.
_STALE_SECONDS = 1800  # 30 min

# Stable-ish worker id for lock attribution / debugging.
_WORKER_ID = f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"

_shutdown = asyncio.Event()


# ---------------------------------------------------------------------------
# Dispatch table — job_type -> async handler(payload) -> result dict
# ---------------------------------------------------------------------------
# Each handler receives the job's payload (already-resolved, already-gate-validated
# inputs) plus the pipeline_run_id, and returns a JSON-serialisable result dict.
# Handlers are thin adapters over the existing service functions.

async def _handle_run_a(payload: dict, pipeline_run_id: str | None) -> dict:
    from app.services.extraction_run_a import run_spec_extraction
    return await run_spec_extraction(
        url_registry_id=payload["url_registry_id"],
        raw_source_ids=payload["raw_source_ids"],
        raw_transcript_ids=payload.get("raw_transcript_ids", []),
        brand=payload["brand"],
        model_name=payload["model_name"],
        schema_version=payload.get("schema_version", "v2"),
        pipeline_run_id=pipeline_run_id,
    )


async def _handle_run_b(payload: dict, pipeline_run_id: str | None) -> dict:
    from app.services.extraction_run_b import run_experience_extraction_batch
    result = await run_experience_extraction_batch(
        url_registry_id=payload["url_registry_id"],
        raw_transcript_ids=payload["raw_transcript_ids"],
        brand=payload["brand"],
        model_name=payload["model_name"],
        schema_version=payload.get("schema_version", "v2"),
        pipeline_run_id=pipeline_run_id,
    )
    # run_experience_extraction_batch may return an Exception object (graceful
    # degradation) rather than raising; surface that as a job failure.
    if isinstance(result, Exception):
        raise result
    return result if isinstance(result, dict) else {"result": result}


async def _handle_run_all(payload: dict, pipeline_run_id: str | None) -> dict:
    # run_all is enqueued as TWO independent jobs (run_a + run_b) by the API, so
    # there is deliberately no combined handler here — each runs and is tracked on
    # its own pipeline_run row. This keeps one job = one unit of work.
    raise NotImplementedError(
        "run_all is split into separate run_a and run_b jobs at enqueue time."
    )


_DISPATCH = {
    "run_a": _handle_run_a,
    "run_b": _handle_run_b,
    "run_all": _handle_run_all,
}


# ---------------------------------------------------------------------------
# Job execution
# ---------------------------------------------------------------------------

async def _run_job(job: dict) -> None:
    """
    Executes one claimed job through its full lifecycle: running -> terminal.
    Never raises -- any handler exception is caught and recorded as a job failure
    (with requeue if retry budget remains), so the worker loop keeps draining.
    """
    job_id = job["job_id"]
    job_type = job["job_type"]
    payload = job.get("payload") or {}
    pipeline_run_id = job.get("pipeline_run_id")
    attempts = job.get("attempts", 1)
    max_attempts = job.get("max_attempts", 1)

    handler = _DISPATCH.get(job_type)
    if handler is None:
        logger.error("worker: no handler for job_type=%r (job_id=%s)", job_type, job_id)
        await asyncio.to_thread(
            mark_failed, job_id, f"No handler registered for job_type={job_type!r}"
        )
        return

    logger.info("worker: running job_id=%s type=%s (attempt %d/%d)",
                job_id, job_type, attempts, max_attempts)
    await asyncio.to_thread(mark_running, job_id)

    try:
        result = await handler(payload, pipeline_run_id)
    except Exception as exc:
        can_retry = attempts < max_attempts
        logger.exception(
            "worker: job_id=%s type=%s FAILED (attempt %d/%d, retry=%s): %s",
            job_id, job_type, attempts, max_attempts, can_retry, exc,
        )
        # requeue=True resets to 'queued' for another attempt; otherwise terminal fail.
        await asyncio.to_thread(
            mark_failed, job_id, str(exc), requeue=can_retry
        )
        return

    logger.info("worker: job_id=%s type=%s SUCCEEDED", job_id, job_type)
    await asyncio.to_thread(mark_succeeded, job_id, result)


# ---------------------------------------------------------------------------
# Reaper loop
# ---------------------------------------------------------------------------

async def _reaper_loop() -> None:
    """Periodically requeues/fails jobs abandoned by crashed workers."""
    while not _shutdown.is_set():
        try:
            counts = await asyncio.to_thread(reap_stale_jobs, _STALE_SECONDS)
            if counts.get("requeued") or counts.get("failed"):
                logger.info("worker.reaper: requeued=%d failed=%d",
                            counts["requeued"], counts["failed"])
        except Exception as exc:
            logger.warning("worker.reaper: reap failed (non-fatal): %s", exc)
        try:
            await asyncio.wait_for(_shutdown.wait(), timeout=_REAP_INTERVAL_SECONDS)
        except asyncio.TimeoutError:
            pass


# ---------------------------------------------------------------------------
# Main claim loop
# ---------------------------------------------------------------------------

async def _claim_loop() -> None:
    """Claims and runs jobs until shutdown. Sleeps when the queue is empty."""
    logger.info("worker: claim loop started (worker_id=%s)", _WORKER_ID)
    while not _shutdown.is_set():
        try:
            job = await asyncio.to_thread(claim_next_job, _WORKER_ID)
        except Exception as exc:
            logger.warning("worker: claim failed (non-fatal), backing off: %s", exc)
            job = None

        if job is None:
            # Empty queue (or transient claim error) -> sleep, then poll again.
            try:
                await asyncio.wait_for(_shutdown.wait(), timeout=_IDLE_POLL_SECONDS)
            except asyncio.TimeoutError:
                pass
            continue

        await _run_job(job)


async def _amain() -> None:
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _shutdown.set)
        except NotImplementedError:
            # add_signal_handler is unavailable on Windows for some loops; fall
            # back to default KeyboardInterrupt handling.
            pass

    reaper = asyncio.create_task(_reaper_loop())
    try:
        await _claim_loop()
    finally:
        _shutdown.set()
        reaper.cancel()
        try:
            await reaper
        except asyncio.CancelledError:
            pass
        logger.info("worker: shut down cleanly.")


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    logger.info("worker: starting (worker_id=%s)", _WORKER_ID)
    try:
        asyncio.run(_amain())
    except KeyboardInterrupt:
        logger.info("worker: interrupted, exiting.")


if __name__ == "__main__":
    main()
