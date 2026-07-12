# A2 Job Queue — Running the Worker

The extraction endpoints (`/extraction/run-a`, `/run-b`, `/run-all`) no longer run
the pipeline inside the HTTP request. They resolve + gate-validate the request,
enqueue a job into `pipeline.pipeline_jobs`, and return immediately with a
`job_id` and `pipeline_run_id`. A separate **worker process** drains the queue.

Nothing runs unless the worker is running. This doc covers starting it.

---

## What the worker is

`app/worker.py` — a standalone process started with `python -m app.worker`.

It loops: claim the next queued job (race-free `FOR UPDATE SKIP LOCKED`), dispatch
by `job_type` to the pipeline service, mark the job succeeded/failed, and write
live status to `pipeline_runs` (which the existing `/run-status` polling reads).
A background reaper requeues jobs abandoned by a crashed worker.

Because one worker drains all jobs, concurrency is capped by **worker count**, not
by how many admins click Run at once. Keep it at **one worker** — that is the
whole multi-admin-safety guarantee, and it keeps the future in-process rate
governor (A3) able to see all traffic without Redis.

---

## Local development (Windows, beside uvicorn)

Two terminals from `Backends/admin_backend`:

**Terminal 1 — web server (as usual):**
```
uvicorn app.main:app --reload --port 8000
```

**Terminal 2 — worker:**
```
python -m app.worker
```

That's it. Trigger a run from the UI or curl; the worker terminal logs
`claim → running → SUCCEEDED`. Stop the worker with Ctrl+C — it finishes the
in-flight job, then exits. Any job left mid-flight (hard kill) is requeued by the
reaper within ~2 minutes.

> Do **not** run the worker with `--reload`-style auto-restart tooling. A hard
> restart mid-job is safe (the reaper recovers it), but a clean single process is
> preferred during dev.

---

## Production (VPS, systemd)

The web service and the worker run as two systemd units on the same VPS.

1. Edit `deploy/transistor-worker.service` — set `User`, `WorkingDirectory`,
   `EnvironmentFile`, and the venv python path in `ExecStart`.
2. Install and start:
   ```
   sudo cp deploy/transistor-worker.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now transistor-worker
   ```
3. Verify:
   ```
   systemctl status transistor-worker
   journalctl -u transistor-worker -f
   ```

Restart any time (safe — jobs live in Postgres):
```
sudo systemctl restart transistor-worker
```

---

## Verifying the queue

Three endpoints expose queue state (all under `/extraction`):

- `GET /extraction/queue/status` → `{queued, claimed, running, active_total}`.
  Quick health check. If `queued` climbs while `running` stays 0, the worker is
  down.
- `GET /extraction/queue/jobs?url_registry_id=<id>` → recent jobs for one phone
  (status, attempts, progress, error, linked `pipeline_run_id`).
- `GET /extraction/queue/job/{job_id}` → full detail for one job.

Live per-run progress still comes from the unchanged
`GET /extraction/run-status/{pipeline_run_id}` — the job carries that id, so the
UI polling contract did not change.

---

## Job lifecycle (reference)

```
queued ─(worker claims)─▶ claimed ─(handler starts)─▶ running ─┬─▶ succeeded
                                                               └─▶ failed
                                                                   (or requeued
                                                                    if attempts
                                                                    < max_attempts)
```

- `run_a`, `run_b` — one job each.
- `run_all` — enqueued as **two** jobs (one `run_a` + one `run_b`), so each is
  tracked and resettable independently. "One job = one unit of work."
- Crash recovery — a job stuck in `claimed`/`running` past the stale threshold
  (30 min) is requeued by the reaper if it has retry budget, else failed.

---

## Not yet on the queue (known scope)

Only `run_a` / `run_b` (and `run_all` as two jobs) are enqueued today. The commit,
embedding, and youtube-search flows still run inline on the request path and keep
their existing in-memory progress trackers (`_commit_progress`, `embed_progress`,
`_yt_progress`). When those flows are moved onto the queue later, their progress
must be written to the `pipeline_jobs.progress` column (via
`pipeline_jobs_repository.update_progress`) instead of module memory — otherwise
progress reporting goes blank under the worker. The column and helper already
exist; the wiring is deferred until those job types are added.
