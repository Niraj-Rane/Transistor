"""
Task U0.5 — Health Endpoints

Two endpoints:
  GET /health    → { "status": "ok" }  — process-level liveness probe
  GET /health/db → { "status": "ok" }  — DB connectivity probe via mobile_specs

The DB probe reads one row from mobile_specs.phones using the user_backend_rw
role. If the DB is unreachable, or the role grants are broken, this endpoint
returns 503 so that orchestrators (k8s, Render, Railway, etc.) can detect
the fault immediately.

This router is the ONLY router included in main.py during Phase U0.
All other routers are stubs added in their respective phases.
"""

import asyncio
import logging

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)

router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> JSONResponse:
    """
    Process-level liveness probe.
    Returns immediately — no DB call. Used by load balancers for heartbeat.
    """
    return JSONResponse({"status": "ok"})


@router.get("/health/db")
async def health_db() -> JSONResponse:
    """
    Database connectivity probe.
    Executes a minimal SELECT on mobile_specs.phones via the user_backend_rw role.
    Confirms both:
      1. The DB is reachable.
      2. The role grants on mobile_specs are in effect (SELECT works).

    Returns 200 { "status": "ok" } on success.
    Returns 503 { "status": "error", "detail": "<message>" } on any failure.
    """
    try:
        def _ping():
            return (
                get_client()
                .schema("mobile_specs")
                .table("phones")
                .select("model_id")
                .limit(1)
                .execute()
            )

        result = await asyncio.to_thread(_ping)
        logger.debug("health/db: ping ok, rows returned = %d", len(result.data))
        return JSONResponse({"status": "ok"})

    except Exception as exc:
        logger.error("health/db: DB ping failed: %s", exc)
        return JSONResponse(
            status_code=503,
            content={"status": "error", "detail": str(exc)},
        )


@router.get("/health/redis")
async def health_redis() -> JSONResponse:
    """
    C3 — Redis + shared-governor health probe (feeds the D3 system-health page).

    Reports whether the shared Redis client is connected (with ping latency) and
    the current shared Gemini governor backend (redis vs local fallback) with its
    bucket levels. Never 503s on a Redis outage — Redis is optional infra and the
    user path is fail-open — so this returns 200 with connected=false rather than
    failing a liveness check. Always-200 keeps it safe for uptime monitors that
    would otherwise page on a non-critical cache blip.
    """
    from app.core import redis_client
    from app.services.shared_governor import gemini_governor

    redis_status = await redis_client.health_check()
    try:
        governor_status = await gemini_governor.snapshot()
    except Exception as exc:  # noqa: BLE001
        governor_status = {"error": str(exc)}

    return JSONResponse({
        "status": "ok",
        "redis": redis_status,
        "gemini_governor": governor_status,
    })


@router.get("/health/db/write-deny")
async def health_db_write_deny() -> JSONResponse:
    """
    G5 — Write-deny probe for mobile_specs.

    Spec U0.3: "Confirm by attempting a write to mobile_specs in a throwaway
    test — it MUST fail." This endpoint attempts an INSERT into mobile_specs.phones
    and expects a PostgREST 403 / Postgres permission-denied error.

    Returns 200 { "status": "ok", "detail": "write correctly denied" } if the
                 write is rejected (role is properly restricted).
    Returns 500 { "status": "error", "detail": "write SUCCEEDED — role misconfigured" }
                if the write goes through (role is incorrectly writable).
    Returns 503 { "status": "error", ... } if the DB is unreachable entirely.

    Never call this in a hot path — it is a diagnostic / CI probe only.
    """
    try:
        def _attempt_write():
            return (
                get_client()
                .schema("mobile_specs")
                .table("phones")
                .insert({"model_name": "__write_deny_probe__"})
                .execute()
            )

        try:
            result = await asyncio.to_thread(_attempt_write)
            logger.error(
                "health/db/write-deny: INSERT into mobile_specs.phones SUCCEEDED — "
                "user_backend_rw role has write access it should NOT have."
            )
            return JSONResponse(
                status_code=500,
                content={
                    "status": "error",
                    "detail": "write SUCCEEDED — user_backend_rw role is misconfigured (should be read-only on mobile_specs)",
                },
            )
        except Exception as write_exc:
            exc_str = str(write_exc).lower()
            if any(k in exc_str for k in ("permission", "denied", "42501", "403", "not allowed", "read-only")):
                logger.info("health/db/write-deny: write correctly denied (%s)", type(write_exc).__name__)
                return JSONResponse({"status": "ok", "detail": "write correctly denied"})
            logger.warning("health/db/write-deny: unexpected error during write probe: %s", write_exc)
            return JSONResponse(
                status_code=503,
                content={"status": "error", "detail": f"unexpected error during write probe: {write_exc}"},
            )

    except Exception as exc:
        logger.error("health/db/write-deny: outer error: %s", exc)
        return JSONResponse(
            status_code=503,
            content={"status": "error", "detail": str(exc)},
        )
