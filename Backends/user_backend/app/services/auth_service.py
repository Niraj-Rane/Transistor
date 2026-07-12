"""
services/auth_service.py — Supabase JWT verification.

The backend never issues tokens. The browser authenticates with Supabase Auth
(supabase-js) and sends the resulting JWT as `Authorization: Bearer <token>`.
This module VERIFIES that token: signature, expiry, and audience. A token that
fails any check is rejected — an unverified token is treated as anonymous.

Verification strategy (chosen from LOCAL CONFIG, never the token header):
  1. Asymmetric (recommended): if a JWKS URL is configured, fetch the project
     JWKS (public keys), match the token's `kid`, and verify the signature with
     the accepted algorithms PINNED to RS256/ES256. A token whose header claims a
     different alg (e.g. HS256) fails the allow-list and is rejected — the caller
     cannot steer the verification path via the header.
  2. Symmetric: if SUPABASE_JWT_SECRET is set (older HS256 projects), verify with
     that shared secret, algorithm PINNED to HS256. Used as the sole path when no
     JWKS URL is configured, or as a config-gated fallback when the JWKS path
     can't resolve this token's key.

The unverified header is never inspected to branch. Nothing here trusts
unverified claims: `sub` (auth user id) and `email` are read only AFTER the
signature verifies.
"""

from __future__ import annotations

import logging
import threading
import time

import httpx
import jwt
from jwt import PyJWKClient

from app.core.config import (
    SUPABASE_JWKS_URL,
    SUPABASE_JWT_AUD,
    SUPABASE_JWT_SECRET,
)

logger = logging.getLogger(__name__)


class AuthError(Exception):
    """Raised when a token is present but invalid (bad signature, expired, etc.)."""


# ── JWKS client (cached, thread-safe) ─────────────────────────────────────────
# PyJWKClient fetches and caches the project's public keys, and transparently
# re-fetches when it sees an unknown key id (rotation). We wrap it so it's built
# lazily once and shared across requests.
_jwks_client: PyJWKClient | None = None
_jwks_lock = threading.Lock()


def _get_jwks_client() -> PyJWKClient | None:
    global _jwks_client
    if not SUPABASE_JWKS_URL:
        return None
    if _jwks_client is None:
        with _jwks_lock:
            if _jwks_client is None:
                # cache_keys=True keeps fetched keys in memory; lifespan bounds
                # how long before a refetch is allowed on an unknown kid.
                _jwks_client = PyJWKClient(
                    SUPABASE_JWKS_URL, cache_keys=True, lifespan=600
                )
    return _jwks_client


def _verify_asymmetric(token: str) -> dict:
    client = _get_jwks_client()
    if client is None:
        raise AuthError("No JWKS URL configured for asymmetric verification.")
    try:
        signing_key = client.get_signing_key_from_jwt(token)
    except Exception as exc:  # unknown kid, network error, malformed header
        raise AuthError(f"Could not resolve signing key: {exc}") from exc

    try:
        return jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256", "ES256"],
            audience=SUPABASE_JWT_AUD,
            options={"require": ["exp", "sub"]},
        )
    except jwt.PyJWTError as exc:
        raise AuthError(f"Token verification failed: {exc}") from exc


def _verify_symmetric(token: str) -> dict:
    if not SUPABASE_JWT_SECRET:
        raise AuthError("No JWT secret configured for symmetric verification.")
    try:
        return jwt.decode(
            token,
            SUPABASE_JWT_SECRET,
            algorithms=["HS256"],
            audience=SUPABASE_JWT_AUD,
            options={"require": ["exp", "sub"]},
        )
    except jwt.PyJWTError as exc:
        raise AuthError(f"Token verification failed: {exc}") from exc


def verify_token(token: str) -> dict:
    """
    Verify a Supabase JWT and return its claims. Raises AuthError on any failure.

    SECURITY — the expected algorithm(s) and the verification path are chosen from
    LOCAL CONFIGURATION, never from the token's own (unverified) header. The
    accepted algorithms are pinned (RS256/ES256 for JWKS, HS256 for the shared
    secret) so a forged `alg` header can't steer verification.
    """
    token = (token or "").strip()
    if not token:
        raise AuthError("Empty token.")

    # Path + algorithms are pinned from config, not from the token header.
    if SUPABASE_JWKS_URL:
        # Asymmetric project (Supabase default). RS256/ES256 are pinned inside
        # _verify_asymmetric's jwt.decode call, so a forged "alg: HS256" token can
        # never be verified here — it fails the algorithms allow-list.
        try:
            return _verify_asymmetric(token)
        except AuthError:
            # Fall back to symmetric ONLY when a shared secret is configured
            # (legacy HS256 project whose JWKS endpoint also exists but doesn't
            # carry this token's key). This fallback is gated on LOCAL config, not
            # on the token header, and HS256 is pinned in _verify_symmetric — so
            # it is not the classic RS→HS confusion (we never verify with a public
            # key as an HMAC secret). With no secret set, the asymmetric failure
            # propagates unchanged.
            if SUPABASE_JWT_SECRET:
                return _verify_symmetric(token)
            raise
    if SUPABASE_JWT_SECRET:
        # Legacy symmetric-only project. HS256 pinned inside _verify_symmetric.
        return _verify_symmetric(token)
    raise AuthError(
        "No verification material configured (need SUPABASE_JWKS_URL or "
        "SUPABASE_JWT_SECRET)."
    )


def verify_token_cached(request, token: str) -> dict:
    """Verify a token ONCE per request, memoizing the outcome on request.state.

    Both the rate-limiter key function (limiter._user_aware_key) and the auth
    dependency (auth_deps) need the verified claims for the SAME request, and
    each used to call verify_token independently — two full signature checks per
    authenticated request. This caches the first verification (success OR failure)
    on request.state, keyed by the exact token string, so the second caller reuses
    it. Keying by the token value means a different token in the same request (not
    something that happens in practice) can't reuse a stale result.

    The cache lives only for the request's lifetime (request.state is per-request),
    so it can't leak claims across requests. On a cache-miss or a token mismatch
    it verifies fresh. Falls back to a plain verify_token when no usable
    request.state is available.
    """
    token = (token or "").strip()
    state = getattr(request, "state", None)
    if state is None:
        return verify_token(token)

    cached = getattr(state, "_verified_jwt", None)
    if cached is not None and cached.get("token") == token:
        if "claims" in cached:
            return cached["claims"]
        # Cached failure — re-raise the same error type without re-verifying.
        raise AuthError(cached.get("error") or "Token verification failed.")

    try:
        claims = verify_token(token)
    except AuthError as exc:
        state._verified_jwt = {"token": token, "error": str(exc)}
        raise
    state._verified_jwt = {"token": token, "claims": claims}
    return claims


def extract_identity(claims: dict) -> dict:
    """
    Pull the fields we care about from verified claims. Only called AFTER
    verify_token succeeds, so these values are trustworthy.

    Returns: {auth_user_id, email, email_verified, provider}
    """
    app_meta = claims.get("app_metadata") or {}
    user_meta = claims.get("user_metadata") or {}
    return {
        "auth_user_id": claims.get("sub"),
        "email": claims.get("email") or user_meta.get("email"),
        "email_verified": bool(
            claims.get("email_verified")
            or user_meta.get("email_verified")
        ),
        "provider": app_meta.get("provider"),
    }
