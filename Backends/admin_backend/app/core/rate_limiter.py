"""
app/core/rate_limiter.py
========================
C2 — shared Redis-backed rate limiter (admin side).

ONE Limiter instance for the whole admin backend, built once here and imported
by every router that needs it (`from app.core.rate_limiter import limiter`).
Previously each router that used rate limiting instantiated its own `Limiter`
(extraction.py did this and main.py imported that instance) — centralising it
here means every future router shares the same storage connection, key
function, and fallback behaviour instead of drifting.

WHAT CHANGED FROM THE PRE-C2 SETUP
-----------------------------------
  * Storage: was slowapi's default in-memory dict (per-process, lost on every
    restart, and NOT shared across workers if this ever ran with more than one).
    Now backed by the same Redis instance as the rest of the app (config.REDIS_URL)
    when configured — counters survive a restart and are correct if the backend
    ever runs with multiple workers. If REDIS_URL is unset, it falls back to
    slowapi's in-memory storage automatically (single-process only), so local
    dev keeps working without Redis.
  * Keying: was IP-only (get_remote_address). Now PER-ADMIN when the caller has
    a valid session token — see _admin_aware_key below — with IP as the fallback
    for unauthenticated routes (e.g. /auth/login). This is what lets one admin's
    heavy usage not eat into another admin's budget on the same endpoint.

FAIL-OPEN BEHAVIOUR (matches app.core.redis_client's C1 policy)
-----------------------------------------------------------------
Redis being unreachable AT RUNTIME (after a successful start) must not turn
every rate-limited endpoint into a 500, and must not silently disable limiting
either. slowapi already implements exactly the right middle ground when
`in_memory_fallback_enabled=True`: the first storage error marks the backend
"dead", logs a warning, and every subsequent check runs against a per-process
in-memory limiter using each route's OWN configured limit (not some separate
generic fallback) until slowapi's periodic health check sees Redis come back.
So a Redis blip degrades rate limiting to "per-process only" for its duration,
never to "down" or "hard failure". This is enabled below.

USAGE
-----
    from app.core.rate_limiter import limiter

    @router.post("/thing")
    @limiter.limit("20/minute")
    async def create_thing(request: Request, ...):
        ...

`request: Request` MUST be a parameter on every decorated endpoint — slowapi
raises at import time ("No 'request' or 'websocket' argument") if it's missing.
"""

from __future__ import annotations

import logging

from fastapi import Request
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.core import config
from app.core.security import decode_session_token

logger = logging.getLogger(__name__)


def _admin_aware_key(request: Request) -> str:
    """
    Rate-limit identity: the authenticated admin's id if a valid session JWT is
    present on the request, else the caller's remote IP.

    Verification here is STATELESS (JWT signature + expiry only, via
    decode_session_token) — deliberately not the full two-layer check that
    app.core.auth_deps.get_current_admin performs (which also hits the DB for
    session revocation). A rate-limit key doesn't need that: a token that's
    valid-but-revoked still identifies the same admin for bucketing purposes,
    and adding a DB round trip to the pre-flight check of every single request
    would be wasteful. The real auth dependency still runs separately and will
    reject a revoked/expired session regardless of what this function returns.

    Any decode failure (missing header, malformed token, expired, wrong
    signature) falls back to IP-based keying — which is exactly right for the
    public /auth/login route (no token exists yet) and safe for everything else.
    """
    auth_header = request.headers.get("authorization") or request.headers.get("Authorization")
    if auth_header and auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
        if token:
            try:
                claims = decode_session_token(token)
                admin_id = claims.get("sub")
                if admin_id:
                    return f"admin:{admin_id}"
            except Exception:  # noqa: BLE001 — any decode failure -> fall back to IP
                pass
    return f"ip:{get_remote_address(request)}"


# Redis-backed when configured; "memory://" (slowapi's default, single-process)
# otherwise, so local dev without Redis keeps working exactly as before C1/C2.
_storage_uri = config.REDIS_URL or "memory://"

limiter = Limiter(
    key_func=_admin_aware_key,
    storage_uri=_storage_uri,
    strategy="fixed-window",
    key_prefix="transistor_admin_rl",   # namespaces keys in the shared Redis instance
    in_memory_fallback_enabled=True,    # see FAIL-OPEN BEHAVIOUR above
    swallow_errors=False,               # the fallback above makes this unnecessary for storage errors
)

if config.REDIS_URL:
    logger.info("Rate limiter: Redis-backed storage (key_prefix=transistor_admin_rl); in-memory fallback enabled.")
else:
    logger.info("Rate limiter: REDIS_URL not set — using in-memory storage (single-process only).")
