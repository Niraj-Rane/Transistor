"""
A0 instrumentation — gemini_call_log repository.

Durable per-attempt log of every Gemini API call funnelled through
gemini_client._retry_with_backoff. One row per ATTEMPT, grouped by
call_group_id (see migration 076 for the full design rationale).

Three things live here:
  1. insert_gemini_call_log(...)  — sync insert, standard repository style.
  2. log_gemini_call(...)         — async fire-and-forget wrapper. Same
                                    swallow-all pattern as extraction_run_b._track():
                                    a logging failure must NEVER crash or slow an
                                    extraction call.
  3. parse_gemini_error(exc)      — defensive parser for a 429 QuotaFailure /
                                    RetryInfo body. Returns a dict of best-effort
                                    fields (all may be None). Never raises.

Kept OUT of gemini_client.py so the client stays focused on the call/retry
logic and imports a single logging helper.
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

# Emitted once, the first time a real 429 body is parsed, so the exact live
# nesting can be confirmed at DEBUG before fully trusting the parser. Module-
# level flag is fine here — it only gates a log line, not correctness.
_raw_429_shape_logged = False


# ---------------------------------------------------------------------------
# 1. Sync insert (repository style)
# ---------------------------------------------------------------------------

def insert_gemini_call_log(
    *,
    call_group_id: str,
    attempt_number: int,
    model: str,
    label: str,
    outcome: str,
    latency_ms: int | None = None,
    prompt_tokens: int | None = None,
    output_tokens: int | None = None,
    error_code: int | None = None,
    quota_metric: str | None = None,
    quota_id: str | None = None,
    quota_model: str | None = None,
    retry_delay_s: float | None = None,
    raw_error: str | None = None,
) -> None:
    """
    Inserts one attempt row into pipeline.gemini_call_log.

    Synchronous (uses the sync supabase client like every other repository).
    Callers should invoke this via log_gemini_call() so it runs off the event
    loop and can never surface an exception into the hot path.
    """
    # Imported lazily so importing this module never forces client construction
    # (mirrors the lazy get_client() pattern used across repositories).
    from app.core.supabase_client import get_client

    row: dict[str, Any] = {
        "call_group_id":  call_group_id,
        "attempt_number": attempt_number,
        "model":          model,
        "label":          label,
        "outcome":        outcome,
    }
    # Only include optional columns when set, so DB defaults/NULLs apply cleanly.
    if latency_ms    is not None: row["latency_ms"]    = latency_ms
    if prompt_tokens is not None: row["prompt_tokens"] = prompt_tokens
    if output_tokens is not None: row["output_tokens"] = output_tokens
    if error_code    is not None: row["error_code"]    = error_code
    if quota_metric  is not None: row["quota_metric"]  = quota_metric
    if quota_id      is not None: row["quota_id"]       = quota_id
    if quota_model   is not None: row["quota_model"]    = quota_model
    if retry_delay_s is not None: row["retry_delay_s"]  = retry_delay_s
    if raw_error     is not None: row["raw_error"]      = raw_error[:500]

    (
        get_client()
        .schema("pipeline")
        .table("gemini_call_log")
        .insert(row)
        .execute()
    )


# ---------------------------------------------------------------------------
# 2. Async fire-and-forget wrapper
# ---------------------------------------------------------------------------

async def log_gemini_call(**fields) -> None:
    """
    Fire-and-forget insert of one attempt row.

    Spawns a background task (asyncio.create_task) that runs the sync insert in
    a thread, and swallows ALL exceptions — identical contract to
    extraction_run_b._track(). Returns immediately; never blocks the caller and
    never propagates a DB error into the Gemini call path.
    """
    async def _do() -> None:
        try:
            await asyncio.to_thread(insert_gemini_call_log, **fields)
        except Exception as exc:  # noqa: BLE001 — logging must never crash the pipeline
            logger.debug("log_gemini_call: insert failed silently: %s", exc)

    try:
        asyncio.create_task(_do())
    except RuntimeError:
        # No running loop (e.g. called from a sync context) — skip rather than raise.
        logger.debug("log_gemini_call: no running event loop; skipping log row.")


# ---------------------------------------------------------------------------
# 3. Defensive 429 / error-body parser
# ---------------------------------------------------------------------------

_RETRY_DELAY_RE = re.compile(r"([\d.]+)\s*s")


def _coerce_retry_delay(val: Any) -> float | None:
    """'34s' / '53.016s' / 34 -> float seconds. None on anything unparseable."""
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val)
    m = _RETRY_DELAY_RE.search(str(val))
    if m:
        try:
            return float(m.group(1))
        except ValueError:
            return None
    return None


def parse_gemini_error(exc: Exception) -> dict[str, Any]:
    """
    Best-effort extraction of structured quota info from a google-genai error.

    Verified live shape (2026): errors.ClientError.details is the TOP-LEVEL
    error object:
        {"error": {"code", "message", "status", "details": [ ... ]}}
    The google.rpc details array is DOUBLE-NESTED at .details["error"]["details"].
    Each entry is keyed by "@type":
        google.rpc.QuotaFailure -> violations[]: quotaMetric, quotaId,
                                   quotaDimensions.model
        google.rpc.RetryInfo    -> retryDelay ("34s")
        google.rpc.Help         -> may be the ONLY entry (no quota info at all)
    Any of these may be missing. This function NEVER raises; every field it
    cannot find comes back as None.

    Returns:
        {
          "error_code":   int | None,
          "quota_metric": str | None,
          "quota_id":     str | None,
          "quota_model":  str | None,
          "retry_delay_s":float | None,
          "raw_error":    str | None,   # str(exc) safety-net, always set
        }
    """
    global _raw_429_shape_logged

    out: dict[str, Any] = {
        "error_code":    None,
        "quota_metric":  None,
        "quota_id":      None,
        "quota_model":   None,
        "retry_delay_s": None,
        "raw_error":     None,
    }

    # raw_error is always available and is the guaranteed safety net.
    try:
        out["raw_error"] = str(exc)
    except Exception:
        out["raw_error"] = "<unstringable error>"

    # error.code — the SDK exposes .code on ClientError/ServerError.
    code = getattr(exc, "code", None)
    if isinstance(code, int):
        out["error_code"] = code

    # .details holds the structured body. On some transport errors it is absent.
    details = getattr(exc, "details", None)
    if details is None:
        return out

    # One-time raw-shape dump so the live nesting can be confirmed before the
    # parser is trusted end-to-end (as flagged in the A0 plan).
    if not _raw_429_shape_logged:
        _raw_429_shape_logged = True
        logger.debug("parse_gemini_error: first live error .details shape: %r", details)

    # details may already be a dict, or a JSON string — normalise to dict.
    body = details
    if isinstance(body, str):
        try:
            import json
            body = json.loads(body)
        except Exception:
            return out
    if not isinstance(body, dict):
        return out

    err_obj = body.get("error") if isinstance(body.get("error"), dict) else body
    if out["error_code"] is None and isinstance(err_obj.get("code"), int):
        out["error_code"] = err_obj["code"]

    rpc_details = err_obj.get("details")
    if not isinstance(rpc_details, list):
        return out

    for entry in rpc_details:
        if not isinstance(entry, dict):
            continue
        etype = str(entry.get("@type", ""))

        if etype.endswith("QuotaFailure"):
            violations = entry.get("violations")
            if isinstance(violations, list) and violations:
                v0 = violations[0] if isinstance(violations[0], dict) else {}
                out["quota_metric"] = v0.get("quotaMetric") or out["quota_metric"]
                out["quota_id"]     = v0.get("quotaId") or out["quota_id"]
                dims = v0.get("quotaDimensions")
                if isinstance(dims, dict):
                    # key order is NOT stable; look up by name only
                    out["quota_model"] = dims.get("model") or out["quota_model"]

        elif etype.endswith("RetryInfo"):
            out["retry_delay_s"] = _coerce_retry_delay(entry.get("retryDelay"))

    return out
