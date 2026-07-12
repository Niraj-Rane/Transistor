"""
app/services/admin_key_resolver.py
==================================
Resolve the raw (decrypted) API key that a given admin should use for pipeline
calls, applying the multi-admin access rule:

  - Level 1 admin: must use their OWN active key for the provider. If they have
    none, that is an error the caller surfaces (they haven't supplied a key yet).
  - Level 0 leader: uses their own active key if present; otherwise falls back
    to the environment key (GEMINI_API_KEY). The leader "has all API key access"
    in the sense that any key in the system can be handed to them by key_id.

The decrypted key is returned in-memory only and must never be logged, echoed
in an API response, or persisted anywhere in plaintext.

This module is the bridge the pipeline will call once per-admin attribution is
threaded through the job/worker layer. It is intentionally free of FastAPI so
the worker process can use it directly.
"""

from __future__ import annotations

import logging

from app.core.config import GEMINI_API_KEY
from app.core.security import decrypt_api_key
from app.repositories.admin_repository import (
    get_active_key_ciphertext,
    get_admin_by_id,
    get_api_key_row,
)

logger = logging.getLogger(__name__)


class NoApiKeyError(RuntimeError):
    """Raised when a level-1 admin has no active key for the requested provider."""


def resolve_key_for_admin(admin_id: str, provider: str = "gemini") -> str:
    """
    Return the raw API key an admin should use for `provider`.

    Level 1: their own active key, or NoApiKeyError if they have none.
    Level 0: their own active key if present, else the environment key.
    """
    admin = get_admin_by_id(admin_id)
    if not admin:
        raise NoApiKeyError(f"Admin {admin_id} not found.")

    row = get_active_key_ciphertext(admin_id, provider)
    if row:
        return decrypt_api_key(row["encrypted_key"])

    # No personal key on file.
    if admin["permission_level"] == 0:
        if provider == "gemini" and GEMINI_API_KEY:
            logger.info(
                "resolve_key_for_admin: leader %s has no personal %s key; using env key.",
                admin.get("username"), provider,
            )
            return GEMINI_API_KEY
        raise NoApiKeyError(
            f"Leader has no active {provider} key and no environment fallback is configured."
        )

    raise NoApiKeyError(
        f"You have not added an active {provider} API key yet. "
        f"Add one under API Keys before running the pipeline."
    )


def resolve_key_by_key_id(key_id: str, requesting_admin_id: str) -> str:
    """
    Decrypt a specific key by id, enforcing access:
      - the leader may decrypt any key,
      - a level-1 admin may decrypt only their own.
    Used when a run explicitly selects a key (e.g. leader choosing which key to
    spend against).
    """
    requester = get_admin_by_id(requesting_admin_id)
    if not requester:
        raise NoApiKeyError("Requesting admin not found.")
    row = get_api_key_row(key_id)
    if not row:
        raise NoApiKeyError("API key not found.")
    is_leader = requester["permission_level"] == 0
    if not is_leader and row["admin_id"] != requesting_admin_id:
        raise NoApiKeyError("You may only use your own API keys.")
    return decrypt_api_key(row["encrypted_key"])
