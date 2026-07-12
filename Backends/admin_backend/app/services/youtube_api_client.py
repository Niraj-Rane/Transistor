"""YouTube Data API v3 client — search videos by channel using httpx."""

import asyncio
import logging
import random

import httpx

from app.services.youtube_key_manager import youtube_key_manager

logger = logging.getLogger(__name__)

YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3"
YOUTUBE_TIMEOUT = httpx.Timeout(30.0)

# YouTube's search.list is rate-limited per-second per-key (independent of the
# daily 10,000-unit quota). The orchestrator fans out one search.list per channel
# via asyncio.gather, so ~16 requests fire in the same ~10ms window and all but a
# couple come back 429 instantly. This semaphore caps how many search.list calls
# are in flight at once so the burst is spread out instead of rejected. 3 is a
# safe steady value; raise cautiously if needed.
_SEARCH_CONCURRENCY = 3
_search_semaphore = asyncio.Semaphore(_SEARCH_CONCURRENCY)

# Retry policy for transient 429s on search.list. A 429 here is almost always the
# per-second burst limit (recoverable in <1s), NOT the daily quota — daily-quota
# 429s carry reason 'quotaExceeded' in the body, which we detect and do NOT retry
# (no point hammering an exhausted quota). Backoff is exponential with jitter.
_MAX_RETRIES = 4
_BACKOFF_BASE = 0.5  # seconds: waits ~0.5, 1, 2, 4 (+ jitter)


def _is_daily_quota_error(body: dict) -> bool:
    """True if a 429 body indicates the daily quota is exhausted (not a burst limit).

    Daily-quota 429s use reason 'quotaExceeded'/'dailyLimitExceeded'; per-second
    burst 429s use 'rateLimitExceeded'/'userRateLimitExceeded'. Only the latter is
    worth retrying — the former needs the midnight-Pacific reset.
    """
    try:
        errors = body.get("error", {}).get("errors", [])
        reasons = {e.get("reason", "") for e in errors}
        return bool(reasons & {"quotaExceeded", "dailyLimitExceeded"})
    except Exception:
        return False


async def search_videos_for_channel(
    yt_channel_id: str,
    query: str,
    max_results: int = 5,
) -> list[dict]:
    """
    Calls YouTube Data API v3 search.list.
    Filters by channelId={yt_channel_id}, type=video, order=relevance.
    Query is: "{brand} {model_name} review" (constructed by the orchestrator).

    Returns list of dicts, each with:
        yt_video_id    (str, 11 chars)
        video_url      (str, https://www.youtube.com/watch?v={id})
        video_title    (str or None)
        published_at   (str ISO timestamp or None)

    Returns empty list if no results — this is NOT an error.

    Raises ValueError if:
      - ALL configured API keys have exhausted their daily quota (the manager
        rotates across keys first; this only fires when every key is spent)
      - Response structure is missing expected fields

    Raises httpx.TimeoutException if request times out.

    Key rotation: the key is drawn from youtube_key_manager. On confirmed
    daily-quota exhaustion for a key, that key is parked until the midnight-
    Pacific reset and the SAME search is retried on the next available key, so a
    single key running dry no longer aborts the run when other keys remain.
    """
    base_params = {
        "part": "snippet",
        "channelId": yt_channel_id,
        "q": query,
        "type": "video",
        "maxResults": max_results,
        "order": "relevance",
        "videoDuration": "medium",   # excludes Shorts (<4min); adjust to "long" if deep-dives are needed
    }

    # Outer loop: rotate across keys. Each iteration uses one key for the full
    # burst-retry sequence below. A key is tried at most once per call; if it hits
    # daily-quota exhaustion we park it and move to the next. Bounded by the key
    # count so a pathological all-exhausted pool can't loop forever.
    async with httpx.AsyncClient(timeout=YOUTUBE_TIMEOUT) as client:
        keys_tried = 0
        max_keys = max(1, youtube_key_manager.total_keys)
        while keys_tried < max_keys:
            keys_tried += 1
            # get_key() raises ValueError if every key is already exhausted — that
            # message is actionable, so let it propagate.
            api_key = await youtube_key_manager.get_key()
            params = {**base_params, "key": api_key}

            # Inner loop: bounded concurrency + retry transient burst 429s with
            # backoff. The semaphore spreads the orchestrator's all-at-once fan-out
            # so we stop tripping the per-second limit; the retry recovers the few
            # that still 429.
            key_exhausted = False
            last_exc: Exception | None = None
            data = None
            for attempt in range(_MAX_RETRIES):
                async with _search_semaphore:
                    response = await client.get(f"{YOUTUBE_API_BASE}/search", params=params)

                if response.status_code == 429:
                    # Distinguish daily-quota exhaustion (rotate key) from per-second
                    # burst throttling (retry with backoff on the same key).
                    try:
                        body = response.json()
                    except Exception:
                        body = {}
                    if _is_daily_quota_error(body):
                        # Structured daily-quota signal — this key is done for today.
                        key_exhausted = True
                        break
                    # Burst limit — back off and retry on the SAME key.
                    if attempt < _MAX_RETRIES - 1:
                        delay = _BACKOFF_BASE * (2 ** attempt) + random.uniform(0, 0.3)
                        logger.warning(
                            "search.list 429 for channel=%s attempt=%d/%d — retrying in %.2fs "
                            "(treating as transient burst)",
                            yt_channel_id, attempt + 1, _MAX_RETRIES, delay,
                        )
                        await asyncio.sleep(delay)
                        last_exc = httpx.HTTPStatusError(
                            "429 Too Many Requests (burst)", request=response.request, response=response
                        )
                        continue
                    # Out of retries with a persistent 429. A 429 that survives every
                    # spaced-out retry is NOT a per-second burst (those clear in <1s) —
                    # it is daily-quota exhaustion returning a bare 429 without the
                    # structured reason field. Treat this key as exhausted and rotate.
                    logger.warning(
                        "search.list 429 persisted across all %d attempts for channel=%s — "
                        "treating current key as daily-quota exhausted and rotating.",
                        _MAX_RETRIES, yt_channel_id,
                    )
                    key_exhausted = True
                    break

                response.raise_for_status()
                data = response.json()
                break
            else:
                # Inner loop exhausted without break — surface the last burst 429.
                if last_exc:
                    raise last_exc
                raise ValueError("search.list failed after retries with no response")

            if key_exhausted:
                # Park this key until the Pacific reset and continue the OUTER loop
                # with the next available key. If none remain, mark_exhausted returns
                # None and the next get_key() call will raise with a clear message.
                await youtube_key_manager.mark_exhausted(api_key)
                continue

            # A key produced a real response — parse and return below.
            break
        else:
            # Outer loop exhausted every key without a successful response.
            raise ValueError(
                "YouTube API daily quota exhausted on ALL configured keys. search.list "
                "costs 100 units/call against a 10,000/day default per key; quotas reset "
                "at midnight Pacific. Add another key to .env (YOUTUBE_DATA_API_KEY_N) or "
                "wait for the reset."
            )

        if response.status_code != 200:
            raise ValueError(
                f"YouTube API HTTP error {response.status_code}: "
                f"{data.get('error', {}).get('message', 'Unknown error')}"
            )

        if "error" in data:
            raise ValueError(
                f"YouTube API error: {data['error'].get('message', str(data['error']))}"
            )

        items = data.get("items", [])
        results = []
        for item in items:
            video_id = item.get("id", {}).get("videoId")
            if not video_id or len(video_id) != 11:
                continue
            snippet = item.get("snippet", {})
            results.append({
                "yt_video_id": video_id,
                "video_url": f"https://www.youtube.com/watch?v={video_id}",
                "video_title": snippet.get("title"),
                "published_at": snippet.get("publishedAt"),
            })

        return results


# ---------------------------------------------------------------------------
# Phase 2 — Task 2.1: fetch_video_descriptions()
# ---------------------------------------------------------------------------

async def fetch_video_descriptions(video_ids: list[str]) -> dict[str, str]:
    """
    Calls YouTube Data API v3 videos.list to fetch snippet descriptions
    for a batch of video IDs.

    Batches all IDs in a single request — costs 1 quota unit total regardless
    of how many video IDs are included (max 50 per call, well within our usage).

    Returns dict mapping yt_video_id → description string.
    Returns empty string for any video whose description is missing or blank.

    Returns empty dict on API error — do NOT raise. The caller (relevance filter)
    treats a missing description as an empty string and scores on title alone.
    Raising here would cause the entire per-channel search to abort for a
    non-critical enrichment step.

    Args:
        video_ids: list of 11-character YouTube video ID strings.
                   Must not be empty — check before calling.
    """
    if not video_ids:
        return {}

    # Best-effort: use the manager's current usable key. If every key is exhausted,
    # get_key() raises — we swallow it below and return {} (the caller scores on
    # titles alone), because a missing description must never abort the search.
    try:
        api_key = await youtube_key_manager.get_key()
    except Exception:
        return {}

    params = {
        "part": "snippet",
        "id": ",".join(video_ids),
        "key": api_key,
    }

    try:
        async with httpx.AsyncClient(timeout=YOUTUBE_TIMEOUT) as client:
            response = await client.get(f"{YOUTUBE_API_BASE}/videos", params=params)
            response.raise_for_status()
            data = response.json()

        return {
            item["id"]: item.get("snippet", {}).get("description", "")
            for item in data.get("items", [])
        }
    except Exception:
        # Description fetch is best-effort — return empty dict, caller handles gracefully
        return {}
