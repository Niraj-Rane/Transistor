"""
core/limiter.py — Rate limiter singleton (U8.2, upgraded for C3a).

Extracted here to break the circular import that would result from
api/qa.py and api/recommend.py importing limiter from main.py
(main.py imports both those api modules).

C3a CHANGES (Redis-backed + user-aware)
---------------------------------------
Two upgrades over the original in-memory, IP-only limiter:

  * STORAGE: Redis-backed when REDIS_URL is set (config), so per-IP / per-user
    counters are shared across uvicorn workers and survive a restart — correct
    multi-worker behaviour, which the old in-memory backend silently broke
    (each worker kept its own counter → limits under-enforced by worker_count).
    Falls back to slowapi's in-memory storage when REDIS_URL is unset (local dev,
    single process) and, at RUNTIME, to in-memory if Redis dies mid-request
    (in_memory_fallback_enabled) — so a Redis blip degrades limiting to
    per-process rather than 500ing every request.

  * KEY: per-USER when a valid Supabase token is present (user:{auth_id}), else
    per-IP (ip:{addr}). This means a signed-in user's limit follows them across
    devices/IPs, and one user's burst can't consume another's budget on a shared
    NAT/IP. The identity is taken from the VERIFIED token sub (signature checked
    via auth_service.verify_token, JWKS keys cached) — an unverified/expired
    token falls back to IP keying, so a spoofed token can't mint a private bucket.

Usage:
    from app.core.limiter import limiter

main.py reads:
    from app.core.limiter import limiter
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
    app.add_middleware(SlowAPIMiddleware)

API modules:
    from app.core.limiter import limiter
    @limiter.limit("20/minute")
    async def my_endpoint(request: Request, ...): ...
"""

from __future__ import annotations

import logging

from fastapi import Request
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.core import config

logger = logging.getLogger(__name__)


def _user_aware_key(request: Request) -> str:
    """
    Rate-limit identity: the authenticated user's id when a VALID Supabase token
    is present, else the caller's remote IP.

    The token is fully verified (signature + expiry + audience) via
    auth_service.verify_token, which uses cached JWKS public keys — so this is a
    local crypto check, not a network round-trip, on the hot path. Verifying
    (rather than merely decoding) matters here: an unverified token must NOT get
    its own private rate-limit bucket, or an attacker could forge a `sub` to dodge
    an IP limit. Any failure (missing/expired/forged token, no auth configured)
    falls back to IP keying, which is the correct behaviour for anonymous traffic.

    Import is deferred to avoid a circular import at module load
    (auth_service imports config; limiter is imported very early by main).
    """
    auth = request.headers.get("Authorization") or request.headers.get("authorization")
    if auth:
        parts = auth.split(" ", 1)
        if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1].strip():
            try:
                from app.services import auth_service
                # Cached on request.state so the auth dependency that runs later in
                # the same request reuses this verification instead of doing a
                # second full signature check.
                claims = auth_service.verify_token_cached(request, parts[1].strip())
                sub = claims.get("sub")
                if sub:
                    return f"user:{sub}"
            except Exception:  # noqa: BLE001 — any failure → anonymous / IP keying
                pass
    return f"ip:{get_remote_address(request)}"


# Redis-backed when configured; "memory://" (slowapi default, single-process)
# otherwise, so local dev without Redis keeps working exactly as before.
_storage_uri = config.REDIS_URL or "memory://"

limiter = Limiter(
    key_func=_user_aware_key,
    storage_uri=_storage_uri,
    strategy="fixed-window",
    key_prefix="transistor_user_rl",     # namespaces user-side keys in shared Redis
    in_memory_fallback_enabled=True,     # Redis blip → degrade to per-process, not 500
    swallow_errors=False,
)

if config.REDIS_URL:
    logger.info("Rate limiter: Redis-backed storage (key_prefix=transistor_user_rl); user-aware keying; in-memory fallback enabled.")
else:
    logger.info("Rate limiter: REDIS_URL not set — in-memory storage (single-process only); user-aware keying.")


# IMPORTANT — slowapi parameter ordering rule (m25):
# Every endpoint decorated with @limiter.limit(...) MUST declare
# `request: Request` as a parameter (slowapi locates the Request object by
# scanning the signature for a param named `request`). Position no longer
# matters (slowapi finds it by name), but the param MUST be present or the
# decorator raises at import time.
#
#   Correct:    async def endpoint(request: Request, body: MyModel)
#   Also fine:  async def endpoint(body: MyModel, request: Request)
