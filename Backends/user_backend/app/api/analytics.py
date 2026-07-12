"""
api/analytics.py — D1 self-hosted traffic beacon.

Exposes ONE public, unauthenticated endpoint:

  POST /analytics/pageview   — the frontend fires this on every page load.

DESIGN — FAST AND FIRE-AND-FORGET
  This endpoint is on the hot path of every single page load, so it is kept as
  cheap as possible:
    * No JWT verification and no DB read. We do NOT resolve the auth user here
      (that would add a token verify + upsert to every page view). user_id is
      left null; D4 per-user drill-in can still attribute via session_uuid, and
      a heavier authenticated variant can be added later if needed.
    * The actual insert is scheduled via asyncio.to_thread and NOT awaited before
      responding — the browser gets a 202 immediately and the write lands in the
      background. A tracking write must never make a page feel slow.
    * All PII reduction happens here BEFORE the write: the referrer is reduced to
      its host, the path is stripped of any query string, and the raw IP is never
      stored (only a coarse country from an edge header, if present).

  The endpoint is rate-limited per-IP to blunt beacon spam, and silently accepts
  malformed input (returns 202 regardless) so a bad client can never get errors
  back to probe with.
"""

from __future__ import annotations

import asyncio
import logging
from urllib.parse import urlparse

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.config import MESSAGE_MAX_LEN
from app.core.limiter import limiter
from app.repositories import page_views_repository

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/analytics", tags=["analytics"])

# Bound on concurrent in-flight beacon inserts. The insert is fire-and-forget
# (not awaited before the 202), so without a ceiling a flood — even within the
# per-IP rate limit, and especially aggregated across many IPs — could spawn an
# unbounded number of background tasks and exhaust the DB pool / memory. We cap
# in-flight writes; when the cap is reached the beacon is DROPPED rather than
# queued (analytics is best-effort, and dropping a page view is far cheaper than
# letting tasks pile up). A module-level set keeps strong references to the live
# tasks so they aren't garbage-collected mid-flight.
_BEACON_MAX_INFLIGHT = 64
_beacon_semaphore = asyncio.Semaphore(_BEACON_MAX_INFLIGHT)
_beacon_tasks: set[asyncio.Task] = set()


async def _write_page_view_bounded(**kwargs) -> None:
    """Run one page-view insert under the in-flight semaphore. If the semaphore is
    already fully held (flood), drop this write instead of blocking/queuing."""
    if _beacon_semaphore.locked():
        # Fast path: cap reached, don't even schedule a thread. locked() is True
        # only when zero permits remain.
        logger.debug("pageview beacon dropped: in-flight cap reached")
        return
    async with _beacon_semaphore:
        try:
            await asyncio.to_thread(page_views_repository.log_page_view, **kwargs)
        except Exception as exc:  # noqa: BLE001 — best-effort; never surfaces
            logger.debug("pageview beacon insert failed: %s", exc)


class PageViewBeacon(BaseModel):
    """What the frontend beacon sends. Everything except path is optional."""
    path: str = Field(..., max_length=512)
    visitor_id: str | None = Field(default=None, max_length=64)
    session_uuid: str | None = Field(default=None, max_length=64)
    referrer: str | None = Field(default=None, max_length=2048)


# Coarse UA → device bucket. Order matters: bots first, then tablet before mobile
# (many tablet UAs also contain "mobile"), desktop as the fallback.
def _classify_device(ua: str) -> tuple[str, bool]:
    """Return (device_bucket, is_bot) from a User-Agent string. Cheap substring
    checks only — no regex, no external lib. Deliberately coarse."""
    if not ua:
        return "unknown", False
    u = ua.lower()

    bot_markers = (
        "bot", "crawler", "spider", "crawl", "slurp", "bingpreview",
        "facebookexternalhit", "embedly", "quora link preview", "pinterest",
        "vkshare", "w3c_validator", "python-requests", "curl/", "wget",
        "headlesschrome", "lighthouse", "gtmetrix", "pingdom", "uptimerobot",
    )
    if any(m in u for m in bot_markers):
        return "bot", True

    if "ipad" in u or ("tablet" in u) or ("android" in u and "mobile" not in u):
        return "tablet", False
    if "mobi" in u or "iphone" in u or "ipod" in u or "android" in u:
        return "mobile", False
    return "desktop", False


def _referrer_host(referrer: str | None) -> str | None:
    """Reduce a full referrer URL to its bare host (privacy). Returns None for
    empty / same-page / unparseable referrers."""
    if not referrer:
        return None
    try:
        host = urlparse(referrer).hostname
        return host or None
    except Exception:  # noqa: BLE001
        return None


def _strip_path(path: str) -> str:
    """Keep only the path portion — drop any query string / fragment which may
    carry PII (?email=, ?token=, ...). Falls back to '/' on garbage."""
    if not path:
        return "/"
    # Cut at the first ? or #.
    for sep in ("?", "#"):
        idx = path.find(sep)
        if idx != -1:
            path = path[:idx]
    path = path.strip()
    if not path:
        return "/"
    return path[:512]


def _country_from_headers(request: Request) -> str | None:
    """Best-effort 2-letter country from a CDN/edge header, if the deployment sets
    one (Cloudflare / Vercel / Fly all expose a geo header). No IP is stored — we
    only read a country the edge already resolved. Returns None if absent."""
    for header in ("cf-ipcountry", "x-vercel-ip-country", "x-country-code", "fly-region"):
        val = request.headers.get(header)
        if val and len(val) <= 3 and val.upper() not in ("XX", "T1"):
            return val.upper()[:2]
    return None


@router.post("/pageview")
@limiter.limit("120/minute")
async def pageview(request: Request, body: PageViewBeacon) -> JSONResponse:
    """
    Record one page view. Returns 202 immediately; the DB write happens in the
    background. Never returns an error to the client (bad input is just dropped),
    so the beacon can never surface a problem to the page it is tracking.
    """
    try:
        ua = request.headers.get("user-agent", "")
        device, is_bot = _classify_device(ua)

        path = _strip_path(body.path)
        referrer_host = _referrer_host(body.referrer)
        country = _country_from_headers(request)

        # Sanity-bound the free-text ids (defence in depth over the pydantic caps).
        visitor_id = (body.visitor_id or None)
        session_uuid = (body.session_uuid or None)
        if visitor_id and len(visitor_id) > 64:
            visitor_id = visitor_id[:64]
        if session_uuid and len(session_uuid) > 64:
            session_uuid = None  # not a plausible uuid — drop rather than truncate

        # Fire-and-forget: schedule the insert and return without awaiting it.
        # Bounded by _beacon_semaphore so a flood can't accumulate unbounded
        # background tasks; the task is tracked in _beacon_tasks (strong ref) and
        # discards itself on completion so the set can't grow without limit.
        task = asyncio.create_task(
            _write_page_view_bounded(
                path=path,
                visitor_id=visitor_id,
                session_uuid=session_uuid,
                referrer_host=referrer_host,
                device=device,
                country=country,
                is_bot=is_bot,
            )
        )
        _beacon_tasks.add(task)
        task.add_done_callback(_beacon_tasks.discard)
    except Exception as exc:  # noqa: BLE001 — beacon must never error back
        logger.debug("pageview beacon dropped: %s", exc)

    return JSONResponse({"ok": True}, status_code=202)
