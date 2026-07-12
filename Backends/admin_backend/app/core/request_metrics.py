"""
app/core/request_metrics.py
===========================
D3 — lightweight in-process request metrics for the System Health page.

An ASGI/Starlette middleware records, for every HTTP request the admin backend
serves: the response status class (2xx/3xx/4xx/5xx), the latency in ms, and the
route path. It keeps only a bounded rolling window in memory (a deque of the last
N requests) — NO database, NO Redis, negligible overhead. The health endpoint
reads a snapshot to report error rate and latency percentiles.

WHY IN-MEMORY (and its honest limitation)
  Per-request status/latency is high-frequency, ephemeral, and only needs to
  drive a live "is the system healthy right now" view — persisting every request
  to a DB would be wasteful. The tradeoff: the window is per-process, so with
  multiple workers each has its own view, and a restart clears it. That's an
  acceptable v1 for a health snapshot; if durable historical error-rate trends
  are needed later, tee these into a table or Redis stream.

  The window is a fixed-size deque (default 2000 requests) so memory is bounded
  regardless of traffic. Percentiles/counts are computed on read from that window.

USAGE (app/main.py)
    from app.core.request_metrics import RequestMetricsMiddleware, get_metrics_snapshot
    app.add_middleware(RequestMetricsMiddleware)
    ...
    snap = get_metrics_snapshot()   # in the health endpoint
"""

from __future__ import annotations

import time
from collections import deque
from threading import Lock
from typing import Any

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

# Bounded rolling window of the most recent requests. Each entry is a small tuple
# (ts_epoch, status_code, latency_ms, path). deque(maxlen=...) auto-evicts oldest.
_WINDOW_SIZE = 2000
_requests: deque[tuple[float, int, float, str]] = deque(maxlen=_WINDOW_SIZE)
_lock = Lock()

# Process start time — powers an uptime readout on the health page.
_START_TIME = time.time()

# Paths we don't want polluting the metrics: the health endpoint itself (polled
# frequently) and high-frequency progress pollers. Substrings, matched on path.
_IGNORE_SUBSTRINGS = (
    "/admin/monitoring/health",
    "/scrape/progress",
    "/youtube/progress",
    "/embeddings/progress",
)


def _should_ignore(path: str) -> bool:
    return any(s in path for s in _IGNORE_SUBSTRINGS)


class RequestMetricsMiddleware(BaseHTTPMiddleware):
    """Times every request and records (status, latency, path) into the window."""

    async def dispatch(self, request: Request, call_next: Any) -> Response:
        path = request.url.path
        if _should_ignore(path):
            return await call_next(request)

        t0 = time.monotonic()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            return response
        except Exception:
            # An unhandled exception is a 500 from the client's perspective; record
            # it as such, then re-raise so FastAPI's error handling still runs.
            status = 500
            raise
        finally:
            latency_ms = (time.monotonic() - t0) * 1000.0
            with _lock:
                _requests.append((time.time(), status, latency_ms, path))


def _percentile(sorted_vals: list[float], pct: float) -> float | None:
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    k = max(0, min(len(sorted_vals) - 1,
                   int(round((pct / 100.0) * (len(sorted_vals) - 1)))))
    return sorted_vals[k]


def get_metrics_snapshot(window_seconds: int | None = None) -> dict:
    """
    Summarise the current request window.

    Args:
      window_seconds: if given, only consider requests newer than this many
                      seconds (e.g. 300 for "last 5 min"). None = whole window.

    Returns:
      {
        uptime_seconds, sample_count, window_seconds,
        status_classes: {"2xx": n, "3xx": n, "4xx": n, "5xx": n},
        error_rate_4xx, error_rate_5xx, error_rate_total,
        latency_ms: {p50, p95, p99, max},
        requests_per_min,
      }
    """
    with _lock:
        rows = list(_requests)

    if window_seconds is not None:
        cutoff = time.time() - window_seconds
        rows = [r for r in rows if r[0] >= cutoff]

    total = len(rows)
    classes = {"2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0}
    latencies: list[float] = []
    for _ts, status, latency, _path in rows:
        bucket = f"{status // 100}xx"
        if bucket in classes:
            classes[bucket] += 1
        latencies.append(latency)

    latencies.sort()
    n4 = classes["4xx"]
    n5 = classes["5xx"]

    # Requests/min over the actual observed span (guards a tiny/huge window).
    rpm = 0.0
    if total >= 2:
        span_s = max(1e-6, rows[-1][0] - rows[0][0])
        rpm = round(total / (span_s / 60.0), 1)

    return {
        "uptime_seconds": int(time.time() - _START_TIME),
        "sample_count": total,
        "window_seconds": window_seconds,
        "status_classes": classes,
        "error_rate_4xx": round(n4 / total, 4) if total else 0.0,
        "error_rate_5xx": round(n5 / total, 4) if total else 0.0,
        "error_rate_total": round((n4 + n5) / total, 4) if total else 0.0,
        "latency_ms": {
            "p50": _percentile(latencies, 50),
            "p95": _percentile(latencies, 95),
            "p99": _percentile(latencies, 99),
            "max": latencies[-1] if latencies else None,
        },
        "requests_per_min": rpm,
    }
