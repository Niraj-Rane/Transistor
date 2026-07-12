"""
app/core/activity_log.py
========================
One shared, fire-and-forget helper for writing admin.admin_activity_log rows
from any router. This is the single call site every endpoint uses to record "who
did what" for the Admin Action History dashboard (monitoring A2).

WHY A SHARED HELPER
  The activity-log writer must be:
    * fire-and-forget  — a status/audit write must NEVER block, slow, or fail the
      action it records. We schedule it on the event loop and return immediately.
    * never-raising    — every failure is swallowed (logged at debug). A broken
      audit write must not surface to the admin.
    * phone-aware      — most actions are about a phone. Callers usually hold a
      url_registry_id (pipeline anchor) or a model_id (committed phone), not the
      phone_lifecycle.phone_id the log wants. This helper resolves either to a
      phone_id in the background so callers don't have to.

  Before this module, approval.py carried its own private _log_action wrapper.
  This promotes that exact behaviour to a shared location so scraper/youtube/
  extraction/inference/images/auth/admins/registry can all log consistently
  without copy-pasting the wrapper (and its subtle asyncio.create_task +
  url->phone resolution) into every file.

USAGE
  from app.core.activity_log import log_action

  # phone action, caller holds a url_registry_id (resolved to phone_id for you):
  log_action(
      action_type="run_a_trigger", admin=admin, request=request,
      target_kind="phone", target_id=url_registry_id,
      target_label=f"{brand} {model_name}",
      url_registry_id=url_registry_id,
  )

  # phone action, caller holds a committed model_id:
  log_action(
      action_type="image_approve", admin=admin,
      target_kind="phone", target_id=model_id, model_id=model_id,
  )

  # non-phone action (e.g. login, api key):
  log_action(action_type="login", admin=admin, request=request)

  `admin` may be either the get_current_admin dict ({admin_id, username, ...})
  or a plain username string (for endpoints like approval that still read the
  X-Admin-User header). Pass `request` to capture the client IP automatically.

  This function returns None immediately; it does not await the write.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

logger = logging.getLogger(__name__)


def _extract_admin_fields(admin: Any) -> tuple[str | None, str | None]:
    """
    Normalise the `admin` argument to (admin_id, admin_username).

    Accepts:
      * the get_current_admin dict  -> (admin["admin_id"], admin["username"])
      * a plain username string     -> (None, that string)
      * None                        -> (None, None)  (system action)
    admin_id is only stamped when it's a real uuid from the JWT session; the
    X-Admin-User username path deliberately leaves admin_id NULL (the column FKs
    to admins.admin_id and a username string would violate it).
    """
    if admin is None:
        return None, None
    if isinstance(admin, str):
        return None, (admin.strip() or None)
    if isinstance(admin, dict):
        return admin.get("admin_id"), admin.get("username")
    return None, None


def _client_ip(request: Any) -> str | None:
    """Best-effort client IP from a FastAPI Request. Never raises."""
    try:
        if request is not None and getattr(request, "client", None):
            return request.client.host
    except Exception:  # noqa: BLE001
        pass
    return None


def log_action(
    *,
    action_type: str,
    admin: Any = None,
    request: Any = None,
    target_kind: str | None = None,
    target_id: str | int | None = None,
    target_label: str | None = None,
    phone_id: int | None = None,
    url_registry_id: int | None = None,
    model_id: int | None = None,
    metadata: dict[str, Any] | None = None,
    ip_address: str | None = None,
) -> None:
    """
    Schedule a fire-and-forget write to admin.admin_activity_log. Returns None
    immediately; the actual insert happens on a background task and never raises.

    phone_id resolution order (first non-None wins):
      1. explicit phone_id
      2. url_registry_id -> phone_lifecycle.phone_id  (one indexed hop)
      3. model_id        -> phone_lifecycle.phone_id  (committed phones)
    If none resolve, the row is still written with phone_id=NULL (e.g. login,
    api_key_set, or a phone whose lifecycle row doesn't exist yet).

    ip_address is taken from `request` if not passed explicitly.
    """
    admin_id, admin_username = _extract_admin_fields(admin)
    ip = ip_address if ip_address is not None else _client_ip(request)

    async def _do() -> None:
        try:
            # Local imports keep this module import-light and avoid any chance of
            # an import cycle at app startup (routers import this; this imports
            # repos lazily only when a log actually fires).
            from app.repositories import monitoring_repository as _mon
            from app.repositories import phone_lifecycle_repository as _pl

            resolved_phone_id = phone_id
            if resolved_phone_id is None and url_registry_id is not None:
                resolved_phone_id = await asyncio.to_thread(
                    _pl.resolve_phone_id_by_url_id, url_registry_id
                )
            if resolved_phone_id is None and model_id is not None:
                resolved_phone_id = await asyncio.to_thread(
                    _pl.resolve_phone_id_by_model_id, model_id
                )

            await asyncio.to_thread(
                _mon.log_admin_action,
                action_type=action_type,
                admin_id=admin_id,
                admin_username=admin_username,
                target_kind=target_kind,
                target_id=target_id,
                target_label=target_label,
                phone_id=resolved_phone_id,
                metadata=metadata,
                ip_address=ip,
            )
        except Exception as exc:  # noqa: BLE001 — audit writer must never surface
            logger.debug("log_action failed silently (action=%s): %s", action_type, exc)

    try:
        asyncio.create_task(_do())
    except RuntimeError:
        # No running event loop (e.g. called from a sync context/test). Fall back
        # to a best-effort synchronous write so the row still lands.
        try:
            from app.repositories import monitoring_repository as _mon
            _mon.log_admin_action(
                action_type=action_type,
                admin_id=admin_id,
                admin_username=admin_username,
                target_kind=target_kind,
                target_id=target_id,
                target_label=target_label,
                phone_id=phone_id,
                metadata=metadata,
                ip_address=ip,
            )
        except Exception as exc:  # noqa: BLE001
            logger.debug("log_action sync-fallback failed silently (action=%s): %s", action_type, exc)
