"""
Task U0.3 — Supabase Client Initialization

Provides a lazily-initialized supabase-py client using the user_backend_rw
role key (NOT the service_role key). This role:
  - Can read/write the `user` schema.
  - Can SELECT from `mobile_specs`, `pipeline`, `embeddings`, `public.brands`.
  - Cannot INSERT/UPDATE/DELETE on `mobile_specs` or `pipeline` — enforced at
    the database role level, not just application logic.

The client is created on first call to get_client() — not at import time.
All DB calls must use .schema("user") / .schema("mobile_specs") etc. before
.table(...). Never call .schema("pipeline") with a write operation here.
"""

from __future__ import annotations

from supabase import create_client, Client

from app.core.config import SUPABASE_URL, SUPABASE_USER_BACKEND_KEY

_client: Client | None = None


def get_client() -> Client:
    """
    Returns the singleton Supabase client, creating it on first call.
    Uses the user_backend_rw role key — read-only on mobile_specs/pipeline,
    read-write on the user schema.

    Raises RuntimeError if SUPABASE_URL or SUPABASE_USER_BACKEND_KEY are not set.
    """
    global _client
    if _client is None:
        if not SUPABASE_URL or not SUPABASE_USER_BACKEND_KEY:
            raise RuntimeError(
                "Supabase client requested but SUPABASE_URL / "
                "SUPABASE_USER_BACKEND_KEY are not set. Check your .env file."
            )
        _client = create_client(SUPABASE_URL, SUPABASE_USER_BACKEND_KEY)
    return _client
