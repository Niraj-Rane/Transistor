"""
app/core/security.py
====================
Cryptographic primitives for admin authentication and API-key storage.

Three independent concerns live here, all pure functions / thin wrappers so
they are trivially unit-testable and have no FastAPI or DB dependencies:

  1. Passwords  — argon2id hashing + verification (argon2-cffi).
  2. Sessions   — short-lived JWT issue/verify (PyJWT), carrying the
                  server-side session_id as the token identity.
  3. API keys   — Fernet symmetric encryption of third-party keys at rest.

SECRETS (all from .env, never hard-coded, never logged):
  - JWT_SECRET_KEY          signs/verifies session JWTs (HS256).
  - API_KEY_ENCRYPTION_KEY  Fernet master key for admin_api_keys.encrypted_key.

Design note on "sign in every time":
  Tokens are short-lived (ADMIN_SESSION_TTL_MINUTES) and the frontend holds
  them in memory only (no localStorage / no refresh token), so closing the
  browser ends the session. The server-side admin_sessions row is the second
  gate: a token is only valid while its session row is un-revoked and unexpired.
"""

from __future__ import annotations

import hashlib
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import (
    JWT_SECRET_KEY,
    API_KEY_ENCRYPTION_KEY,
    ADMIN_SESSION_TTL_MINUTES,
)

logger = logging.getLogger(__name__)

_JWT_ALGORITHM = "HS256"

# ---------------------------------------------------------------------------
# 1. Passwords — argon2id
# ---------------------------------------------------------------------------
# Default argon2-cffi parameters (t=3, m=64MiB, p=4) are a sound modern baseline.
_password_hasher = PasswordHasher()


def hash_password(plaintext: str) -> str:
    """Return an argon2id hash string for `plaintext`. Never logs the input."""
    if not plaintext:
        raise ValueError("Password must not be empty.")
    return _password_hasher.hash(plaintext)


def verify_password(plaintext: str, stored_hash: str) -> bool:
    """
    Verify `plaintext` against a stored argon2 hash.
    Returns True/False; never raises on a normal mismatch.
    """
    if not plaintext or not stored_hash:
        return False
    try:
        return _password_hasher.verify(stored_hash, plaintext)
    except (VerifyMismatchError, InvalidHashError):
        return False
    except Exception as exc:  # noqa: BLE001 — treat any hasher error as auth failure
        logger.warning("verify_password: unexpected hasher error: %s", exc)
        return False


def needs_rehash(stored_hash: str) -> bool:
    """True if the stored hash used weaker params than the current policy."""
    try:
        return _password_hasher.check_needs_rehash(stored_hash)
    except Exception:  # noqa: BLE001
        return False


# ---------------------------------------------------------------------------
# 2. Sessions — JWT
# ---------------------------------------------------------------------------

def create_session_token(
    *,
    admin_id: str,
    session_id: str,
    permission_level: int,
    username: str,
) -> tuple[str, str, datetime]:
    """
    Mint a short-lived session JWT.

    Returns (token, jti, expires_at):
      - token       the signed compact JWT to hand to the client.
      - jti         the token's unique id; its SHA-256 is stored as
                    admin_sessions.token_hash so a token can be pinned/audited.
      - expires_at  timezone-aware UTC expiry (also written to the session row).

    The claims deliberately carry only non-secret identity + the session_id.
    Authorization is re-checked server-side against the DB on every request, so
    a stale claim (e.g. a demoted admin) cannot outlive its session row.
    """
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=ADMIN_SESSION_TTL_MINUTES)
    jti = str(uuid.uuid4())
    payload: dict[str, Any] = {
        "sub": admin_id,
        "sid": session_id,
        "username": username,
        "lvl": permission_level,
        "jti": jti,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    token = jwt.encode(payload, JWT_SECRET_KEY, algorithm=_JWT_ALGORITHM)
    return token, jti, expires_at


def decode_session_token(token: str) -> dict[str, Any]:
    """
    Verify signature + expiry and return the claims dict.
    Raises jwt.ExpiredSignatureError / jwt.InvalidTokenError on failure — the
    caller (auth dependency) maps those to HTTP 401.
    """
    return jwt.decode(token, JWT_SECRET_KEY, algorithms=[_JWT_ALGORITHM])


def hash_token_jti(jti: str) -> str:
    """SHA-256 of the token's jti, stored as admin_sessions.token_hash."""
    return hashlib.sha256(jti.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# 3. API keys — Fernet
# ---------------------------------------------------------------------------

_fernet: Fernet | None = None


def _get_fernet() -> Fernet:
    global _fernet
    if _fernet is None:
        if not API_KEY_ENCRYPTION_KEY:
            raise RuntimeError(
                "API_KEY_ENCRYPTION_KEY is not set — cannot encrypt/decrypt admin API keys."
            )
        _fernet = Fernet(API_KEY_ENCRYPTION_KEY.encode("utf-8"))
    return _fernet


def encrypt_api_key(plaintext_key: str) -> str:
    """Fernet-encrypt a raw third-party API key for storage. Returns ciphertext str."""
    if not plaintext_key:
        raise ValueError("API key must not be empty.")
    return _get_fernet().encrypt(plaintext_key.encode("utf-8")).decode("utf-8")


def decrypt_api_key(ciphertext: str) -> str:
    """
    Decrypt a stored ciphertext back to the raw API key.
    Raises RuntimeError if the ciphertext is corrupt or was encrypted under a
    different master key (never leaks the value into the message).
    """
    try:
        return _get_fernet().decrypt(ciphertext.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise RuntimeError(
            "Failed to decrypt an admin API key: ciphertext is invalid or the "
            "encryption master key changed. The key must be re-entered."
        ) from exc


def last4(raw_key: str) -> str:
    """Last 4 chars of a raw key, for non-sensitive display."""
    return raw_key[-4:] if raw_key and len(raw_key) >= 4 else ""
