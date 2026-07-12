"""
app/services/system_health.py
=============================
D3 — unified system health for the admin status page.

Aggregates a green/red status per subsystem across BOTH backends:

  admin_backend   — self (this process; always up if it can answer)
  admin_db        — service_role SELECT probe against Postgres
  redis           — redis_client.health_check() (ping + latency)
  embedding_worker— the EM6 background queue worker's liveness
  alert_evaluator — whether alert rules can be measured (reads config presence)
  user_backend    — HTTP GET {USER_BACKEND_URL}/health  (liveness + latency)
  user_db         — HTTP GET {USER_BACKEND_URL}/health/db (its DB probe)

Plus a request-metrics summary (error rates + latency percentiles) from the
in-process RequestMetricsMiddleware.

Every probe is wrapped so one failing subsystem NEVER breaks the whole page —
a probe that errors or times out is reported as status='down' with its error,
not raised. All probes run concurrently (asyncio.gather) so the page is fast
even when a subsystem is timing out.

STATUS VALUES
  ok    — subsystem healthy
  warn  — degraded but functioning (e.g. Redis disabled by config, worker idle)
  down  — unhealthy / unreachable
  unknown — could not determine (probe not applicable)
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from app.core import config

logger = logging.getLogger(__name__)

# Per-probe HTTP timeout for cross-backend checks. Short so a dead user backend
# doesn't make the health page hang.
_HTTP_TIMEOUT_S = 3.0


def _subsystem(name: str, status: str, **extra: Any) -> dict:
    return {"name": name, "status": status, **extra}


async def _probe_admin_db() -> dict:
    """service_role SELECT against a tiny table to confirm DB reachability + role."""
    from app.core.supabase_client import get_client
    t0 = time.monotonic()
    try:
        def _ping():
            return (
                get_client().schema("pipeline").table("phone_lifecycle")
                .select("phone_id").limit(1).execute()
            )
        await asyncio.to_thread(_ping)
        latency = int((time.monotonic() - t0) * 1000)
        return _subsystem("admin_db", "ok", latency_ms=latency)
    except Exception as exc:  # noqa: BLE001
        return _subsystem("admin_db", "down", error=str(exc)[:200])


async def _probe_redis() -> dict:
    """Reuse the shared client's health_check (ping + latency, fail-open)."""
    try:
        from app.core.redis_client import health_check
        h = await health_check()
        if h.get("status") == "ok":
            return _subsystem("redis", "ok", latency_ms=h.get("latency_ms"))
        if h.get("status") == "disabled":
            # Configured off — not an error, but flag as 'warn' so the operator
            # knows caching/limiting is running in fallback mode.
            return _subsystem("redis", "warn", detail="Redis not configured (features no-op)")
        return _subsystem("redis", "down", error=h.get("error", "unavailable"))
    except Exception as exc:  # noqa: BLE001
        return _subsystem("redis", "down", error=str(exc)[:200])


async def _probe_embedding_worker() -> dict:
    """Read the EM6 queue worker's liveness accessor."""
    try:
        from app.services.embedding_queue_worker import is_worker_alive
        w = is_worker_alive()
        if w["state"] == "running":
            return _subsystem("embedding_worker", "ok", worker_id=w["worker_id"])
        if w["state"] == "crashed":
            return _subsystem("embedding_worker", "down", detail="worker task crashed", worker_id=w["worker_id"])
        return _subsystem("embedding_worker", "warn", detail="worker not running", worker_id=w["worker_id"])
    except Exception as exc:  # noqa: BLE001
        return _subsystem("embedding_worker", "unknown", error=str(exc)[:200])


async def _probe_alert_evaluator() -> dict:
    """
    Lightweight readiness of the alerting subsystem: can we read alert rules?
    We don't run a full evaluation here (that's heavier and lives behind its own
    endpoint) — just confirm the table is reachable, which means the bell/evaluate
    path is wired.
    """
    try:
        from app.repositories import monitoring_repository as repo
        rules = await asyncio.to_thread(repo.fetch_alert_rules)
        enabled = sum(1 for r in rules if r.get("enabled"))
        return _subsystem("alert_evaluator", "ok", rules=len(rules), enabled=enabled)
    except Exception as exc:  # noqa: BLE001
        return _subsystem("alert_evaluator", "warn", error=str(exc)[:200])


async def _probe_user_backend_endpoint(path: str, name: str) -> dict:
    """HTTP GET the user backend's health endpoints; report status + latency."""
    url = f"{config.USER_BACKEND_URL}{path}"
    t0 = time.monotonic()
    try:
        import httpx
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT_S) as client:
            resp = await client.get(url)
        latency = int((time.monotonic() - t0) * 1000)
        if resp.status_code == 200:
            return _subsystem(name, "ok", latency_ms=latency)
        if resp.status_code == 503:
            return _subsystem(name, "down", latency_ms=latency, detail="probe returned 503")
        return _subsystem(name, "warn", latency_ms=latency, detail=f"HTTP {resp.status_code}")
    except Exception as exc:  # noqa: BLE001 — unreachable user backend
        return _subsystem(name, "down", error=str(exc)[:200], target=url)


def _rollup_status(subsystems: list[dict]) -> str:
    """Overall status = worst of the parts, ignoring 'unknown'."""
    order = {"ok": 0, "warn": 1, "down": 2}
    worst = "ok"
    for s in subsystems:
        st = s.get("status", "unknown")
        if st in order and order[st] > order[worst]:
            worst = st
    return worst


async def collect_system_health() -> dict:
    """
    Run every subsystem probe concurrently and return a single health document
    for the D3 status page. Never raises — a failed probe is reported, not thrown.

    Returns:
      {
        overall: 'ok'|'warn'|'down',
        checked_at: iso,
        subsystems: [ {name, status, ...} ],
        request_metrics: { ...snapshot... },
      }
    """
    from datetime import datetime, timezone

    # admin_backend self-probe is implicit — if this coroutine runs, the admin
    # backend process is up. Included as an explicit 'ok' row for completeness.
    admin_self = _subsystem("admin_backend", "ok", detail="this process is serving")

    results = await asyncio.gather(
        _probe_admin_db(),
        _probe_redis(),
        _probe_embedding_worker(),
        _probe_alert_evaluator(),
        _probe_user_backend_endpoint("/health", "user_backend"),
        _probe_user_backend_endpoint("/health/db", "user_db"),
        return_exceptions=True,
    )

    subsystems: list[dict] = [admin_self]
    for r in results:
        if isinstance(r, dict):
            subsystems.append(r)
        else:
            # A probe coroutine itself raised (shouldn't — they all catch) — record it.
            subsystems.append(_subsystem("unknown_probe", "down", error=str(r)[:200]))

    # In-process request metrics (last 5 min + all-window).
    try:
        from app.core.request_metrics import get_metrics_snapshot
        req_metrics = {
            "last_5min": get_metrics_snapshot(window_seconds=300),
            "window": get_metrics_snapshot(),
        }
    except Exception as exc:  # noqa: BLE001
        req_metrics = {"error": str(exc)[:200]}

    return {
        "overall": _rollup_status(subsystems),
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "subsystems": subsystems,
        "request_metrics": req_metrics,
    }
