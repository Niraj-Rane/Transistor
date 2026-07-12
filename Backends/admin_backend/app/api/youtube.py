"""
YouTube API Router.

Phase 7  (Task 7.1):  POST /admin/youtube/search
Phase 8  (Task 8.1):  GET  /admin/youtube/phones
Phase 8  (Task 8.2):  GET  /admin/youtube/videos
Phase 17 (Task 17.1): POST /admin/youtube/fetch-transcript
Phase 18 (Task 18.1): GET  /admin/youtube/transcript/{video_registry_id}/srt
Phase 5  (Task 5.1):  POST /admin/youtube/debug/score-video
Phase 20 (Task 20.1): POST /admin/youtube/fetch-transcripts-for-model
Phase 21 (Task 21.1): GET  /admin/youtube/progress
"""

import asyncio
import logging
import random

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from app.core.auth_deps import get_current_admin
from app.core.activity_log import log_action
from app.core.rate_limiter import limiter
from app.core.supabase_client import get_client as _get_client
from app.repositories.url_registry_repository import get_gsmarena_anchor
from app.repositories.youtube_raw_transcript_repository import get_raw_transcript_data
from app.repositories.youtube_video_registry_repository import (
    get_videos_for_phone,
    reset_stale_video_locks,
    delete_video,
)
from app.repositories.youtube_search_cache_repository import (
    set_candidate_exclude,
    get_candidate_pool,
)
from app.repositories.pipeline_run_repository import (
    create_pipeline_run,
    update_pipeline_run,
)
from app.core.constants import PipelineStage
from app.services.youtube_search_orchestrator import run_youtube_search
from app.services.youtube_transcript_orchestrator import run_transcript_pipeline
from app.services.youtube_key_manager import youtube_key_manager
from app.services.status_tracker import track_by_url_id

logger = logging.getLogger(__name__)


# ── In-memory progress store ──────────────────────────────────────────────────
# Keyed by "operation:brand:model_name" where operation is 'search' or 'fetch'.
# Safe because --workers 1 is required. Zero DB cost.

_yt_progress: dict[str, str] = {}


def _yt_set(brand: str, model_name: str, operation: str, step: str) -> None:
    _yt_progress[f"{operation}:{brand}:{model_name}"] = step


def _yt_clear(brand: str, model_name: str, operation: str) -> None:
    _yt_progress.pop(f"{operation}:{brand}:{model_name}", None)


def _yt_get(brand: str, model_name: str, operation: str) -> str | None:
    return _yt_progress.get(f"{operation}:{brand}:{model_name}")


# ---------------------------------------------------------------------------
# Tracking helper (fire-and-forget, never blocks the batch loop)
# ---------------------------------------------------------------------------

async def _track(pipeline_run_id: str | None, **kwargs) -> None:
    """Non-blocking pipeline_runs update. Swallows all exceptions."""
    if pipeline_run_id is None:
        return
    async def _do():
        try:
            await asyncio.to_thread(update_pipeline_run, pipeline_run_id, **kwargs)
        except Exception as exc:
            logger.debug("_track: update_pipeline_run failed silently: %s", exc)
    asyncio.create_task(_do())

router = APIRouter(prefix="/admin", tags=["youtube"])

_VALID_TRIGGERED_BY = {"initial", "admin_manual", "scheduled"}

_VIDEO_STATUS_BADGE: dict[str, str] = {
    "not_fetched":        "gray",
    "currently_fetching": "yellow",
    "fetched_raw":        "green",
    "failed":             "red",
}

_SRT_SIGNED_URL_EXPIRY_SECONDS = 3600
_RAW_FILES_BUCKET = "raw_files"

# Delay between consecutive transcript pipeline calls to avoid YouTube rate-limiting.
# Applied as jitter: random.uniform(delay_seconds, delay_seconds * 1.5)
# Tune via the delay_seconds field in FetchTranscriptsForModelRequest without a code change.
_INTER_TRANSCRIPT_DELAY_SECONDS = 10
_INTER_TRANSCRIPT_DELAY_MAX_MULTIPLIER = 1.5

# Bounded concurrency for the per-model transcript batch.
# The transcript fetch is NOT fully parallelized: YouTube's transcript endpoint
# (and the residential proxy in front of it) aggressively rate-limits / bot-detects
# bursts of requests from one IP, and tripping it gets the IP throttled or banned,
# which makes the batch SLOWER (mass failures + retries) or breaks it outright.
# Instead we run a small fixed number of videos at a time via a semaphore, which
# captures most of the wall-clock win (N videos in flight instead of 1) while
# keeping the per-request footprint low enough to stay under the rate limit.
# A short randomized stagger before each task spreads out request start times so
# they don't all hit YouTube on the exact same tick.
# Tune _TRANSCRIPT_CONCURRENCY up cautiously if the proxy tolerates it.
_TRANSCRIPT_CONCURRENCY = 4
_TRANSCRIPT_STAGGER_SECONDS = 1.5

# ---------------------------------------------------------------------------
# S3-P1-4 / S3-P1-5 — Per-video retry helper with timeout
# ---------------------------------------------------------------------------
# Wraps run_transcript_pipeline with:
#   - asyncio.wait_for timeout (90s) to prevent a hung video from blocking the batch
#   - 1 retry for transient failures (timeout, connection, proxy, rate-limit)
# Non-transient failures (no transcript, parse error) are NOT retried.
# ---------------------------------------------------------------------------
_TRANSCRIPT_TIMEOUT_SECONDS = 90.0
_TRANSCRIPT_MAX_ATTEMPTS    = 2
_TRANSCRIPT_RETRY_DELAY     = 3.0


async def _run_with_retry(
    video_registry_id: int,
    proxy_session_id: str | None = None,
) -> dict:
    """
    Runs run_transcript_pipeline with a per-video timeout and one transient retry.

    Retries on: asyncio.TimeoutError, and exceptions containing 'timeout',
    'connection', 'proxy', '429', or 'rate' in their message.
    Non-transient failures are re-raised immediately without sleeping.
    """
    last_exc: Exception | None = None
    for attempt in range(_TRANSCRIPT_MAX_ATTEMPTS):
        try:
            return await asyncio.wait_for(
                run_transcript_pipeline(video_registry_id, proxy_session_id=proxy_session_id),
                timeout=_TRANSCRIPT_TIMEOUT_SECONDS,
            )
        except asyncio.TimeoutError as exc:
            last_exc = exc
            logger.warning(
                "_run_with_retry: video_registry_id=%d attempt %d/%d timed out after %.0fs",
                video_registry_id, attempt + 1, _TRANSCRIPT_MAX_ATTEMPTS,
                _TRANSCRIPT_TIMEOUT_SECONDS,
            )
            if attempt < _TRANSCRIPT_MAX_ATTEMPTS - 1:
                await asyncio.sleep(_TRANSCRIPT_RETRY_DELAY)
        except Exception as exc:
            err_str = str(exc).lower()
            is_transient = any(k in err_str for k in (
                "timeout", "connection", "proxy", "429", "rate"
            ))
            if is_transient and attempt < _TRANSCRIPT_MAX_ATTEMPTS - 1:
                last_exc = exc
                logger.warning(
                    "_run_with_retry: video_registry_id=%d attempt %d/%d transient error: %s",
                    video_registry_id, attempt + 1, _TRANSCRIPT_MAX_ATTEMPTS, exc,
                )
                await asyncio.sleep(_TRANSCRIPT_RETRY_DELAY)
            else:
                raise  # non-transient or exhausted — propagate immediately
    raise last_exc  # exhausted all attempts


# ---------------------------------------------------------------------------
# Phase 7 — Task 7.1: POST /admin/youtube/search
# ---------------------------------------------------------------------------

class YouTubeSearchRequest(BaseModel):
    model_config = {"protected_namespaces": ()}  # suppress false-positive on model_name field

    brand:        str
    model_name:   str
    triggered_by: str
    force_refresh: bool = False
    """
    If False (default): reuse the raw search.list cache when present, spending
    ZERO of the ~100-call/day search bucket. This covers routine re-triggers.
    If True: re-hit the YouTube API and MERGE new video ids into the cache
    (existing ids preserved). Use for the "a new video probably exists now"
    case — e.g. a long-term review published months after launch.
    """


@router.post("/youtube/search")
@limiter.limit("10/minute")
async def trigger_youtube_search(
    body: YouTubeSearchRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    Triggers a full YouTube video search for a single (brand, model_name) phone.

    Validates triggered_by against the allowed enum before running.

    Success (HTTP 200):
        {
            "success": true,
            "search_log_id": 12,
            "videos_found": 8,
            "new_videos_registered": 3,
            "channels_searched": 12,
            "message": "success_with_results"
        }

    Invalid triggered_by (HTTP 400):
        { "detail": "Invalid triggered_by value: '...'. Must be one of: initial, admin_manual, scheduled." }

    Any other failure (HTTP 500):
        { "detail": "<error message>" }
    """
    if body.triggered_by not in _VALID_TRIGGERED_BY:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Invalid triggered_by value: {body.triggered_by!r}. "
                f"Must be one of: {', '.join(sorted(_VALID_TRIGGERED_BY))}."
            ),
        )

    try:
        _yt_set(body.brand, body.model_name, "search", "querying_youtube_api")
        result = await run_youtube_search(
            body.brand, body.model_name, body.triggered_by,
            force_refresh=body.force_refresh,
        )
        _yt_clear(body.brand, body.model_name, "search")

        if not result["success"]:
            raise HTTPException(status_code=500, detail=result["message"])

        log_action(
            action_type="youtube_search", admin=admin, request=request,
            target_kind="phone",
            target_label=f"{body.brand} {body.model_name}".strip(),
            metadata={"triggered_by": body.triggered_by,
                      "force_refresh": body.force_refresh,
                      "videos_found": result.get("videos_found"),
                      "new_videos_registered": result.get("new_videos_registered")},
        )
        return result

    except HTTPException:
        _yt_clear(body.brand, body.model_name, "search")
        raise


# ---------------------------------------------------------------------------
# A1 — candidate exclude (ban-button replacement)
# ---------------------------------------------------------------------------

class ExcludeCandidateRequest(BaseModel):
    exclude: bool = True           # True = exclude (default); False = un-exclude
    reason:  str | None = None


@router.get("/youtube/candidates")
async def get_youtube_candidates(
    brand: str = Query(..., description="Brand name"),
    model: str = Query(..., description="Model name"),
    include_excluded: bool = Query(True, description="Include excluded candidates (admin view)"),
):
    """
    Returns the candidate pool (Table 2) for a phone — the relevance-filter
    survivors that feed transcript selection. This is the admin view behind the
    exclude/undo controls that replace the old ban button.

    include_excluded=True (default) shows excluded rows too, each flagged, so an
    admin can see what was excluded and undo it.
    """
    try:
        anchor = await get_gsmarena_anchor(brand, model)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error("get_youtube_candidates anchor error (brand=%s, model=%s): %s", brand, model, e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    try:
        candidates = await get_candidate_pool(anchor["url_id"], include_excluded=include_excluded)
    except Exception as e:
        logger.error("get_youtube_candidates fetch error (url_registry_id=%s): %s", anchor["url_id"], e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    return {"candidates": candidates}


@router.post("/youtube/candidate/{candidate_id}/exclude")
@limiter.limit("30/minute")
async def exclude_youtube_candidate(
    candidate_id: int,
    body: ExcludeCandidateRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    Excludes (or un-excludes) a single candidate — the ban-button replacement.

    Unlike the old ban+re-search flow (which spent ~1600 search units to fetch a
    replacement), excluding here simply removes the false positive from selection
    and frees its slot for the next-best candidate already in the pool. ZERO
    search.list calls. Because the candidate pool is persisted, the exclusion is
    sticky: a later re-filter can never silently re-promote an excluded video.

    Body: { "exclude": true|false, "reason": "..." }
      exclude=true  (default) -> exclude, stamping reason + excluded_at
      exclude=false           -> undo a prior exclusion

    Success (HTTP 200):
        { "candidate_id": 12, "exclude": true, "yt_video_id": "..." }

    Not found (HTTP 404):
        { "detail": "Candidate 12 not found." }
    """
    try:
        row = await set_candidate_exclude(candidate_id, body.exclude, body.reason)
    except Exception as e:
        logger.error("exclude_youtube_candidate DB error (candidate_id=%d): %s", candidate_id, e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    if row is None:
        raise HTTPException(status_code=404, detail=f"Candidate {candidate_id} not found.")

    log_action(
        action_type="youtube_candidate_exclude", admin=admin, request=request,
        target_kind="youtube_candidate", target_id=candidate_id,
        target_label=row.get("yt_video_id"),
        metadata={"exclude": row.get("exclude"), "reason": body.reason},
    )

    return {
        "candidate_id": candidate_id,
        "exclude":      row.get("exclude"),
        "yt_video_id":  row.get("yt_video_id"),
    }


# ---------------------------------------------------------------------------
# Phase 8 — Task 8.1: GET /admin/youtube/phones
# ---------------------------------------------------------------------------

@router.get("/youtube/phones")
async def get_youtube_phones(brand: str = Query(..., description="Brand name to filter by")):
    """
    Returns all phones for the given brand (gsmarena anchor rows only) with
    their most recent YouTube search info and video counts.

    Response:
        {
          "phones": [
            {
              "brand": "Apple",
              "model_name": "iPhone 13",
              "url_registry_id": 42,
              "last_searched_at": "2025-01-15T10:30:00Z",
              "search_count": 3,
              "last_search_status": "success_with_results",
              "videos_total": 8,
              "videos_fetched_raw": 5,
              "videos_failed": 1,
              "videos_not_fetched": 2
            }
          ]
        }

    `last_searched_at` and `last_search_status` are null if the phone has never been searched.
    """
    try:
        result = (
            _get_client()
            .rpc("get_youtube_phones_for_brand", {"_brand": brand})
            .execute()
        )
    except Exception as e:
        logger.error("get_youtube_phones DB error (brand=%s): %s", brand, e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    return {"phones": result.data or []}


# ---------------------------------------------------------------------------
# Phase 8 — Task 8.2: GET /admin/youtube/videos
# ---------------------------------------------------------------------------

@router.get("/youtube/videos")
async def get_youtube_videos(
    brand: str  = Query(..., description="Brand name"),
    model: str  = Query(..., description="Model name"),
):
    """
    Returns all registered YouTube videos for the given phone, with badge_color per video.

    Response:
        {
          "videos": [
            {
              "video_registry_id": 101,
              "yt_video_id": "dQw4w9WgXcQ",
              "video_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
              "video_title": "iPhone 13 Review",
              "published_at": "2025-01-10T08:00:00Z",
              "status": "fetched_raw",
              "badge_color": "green",
              "channel_name": "Trakin Tech English",
              "channel_handle": "@TrakinTechEnglish",
              "language": "English"
            }
          ]
        }

    Returns 404 if no GSMArena anchor exists for this phone.
    Returns empty list if anchor exists but no videos are registered yet.
    """
    try:
        anchor = await get_gsmarena_anchor(brand, model)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error("get_youtube_videos anchor error (brand=%s, model=%s): %s", brand, model, e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    try:
        videos = await get_videos_for_phone(anchor["url_id"])
    except Exception as e:
        logger.error("get_youtube_videos fetch error (url_registry_id=%s): %s", anchor["url_id"], e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    for v in videos:
        v["badge_color"] = _VIDEO_STATUS_BADGE.get(v.get("status", ""), "gray")

    return {"videos": videos}


# ---------------------------------------------------------------------------
# DELETE /admin/youtube/video/{video_registry_id} — admin curation
# ---------------------------------------------------------------------------

@router.delete("/youtube/video/{video_registry_id}")
@limiter.limit("20/minute")
async def delete_youtube_video(
    video_registry_id: int,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    Hard-deletes a single video row from pipeline.youtube_video_url_registry.

    Used by admins to remove false-positive search results before triggering
    transcript fetching (e.g. 'Motorola Edge 50' slipping into 'Edge 50 Neo' results).

    Safe to call for any video status. Idempotent — returns 404 if the row
    doesn't exist rather than raising a server error.

    Success (HTTP 200):
        { "deleted": true, "video_registry_id": 101 }

    Not found (HTTP 404):
        { "detail": "Video 101 not found — may have already been deleted." }
    """
    try:
        was_deleted = await delete_video(video_registry_id)
    except Exception as e:
        logger.error(
            "delete_youtube_video DB error (video_registry_id=%d): %s",
            video_registry_id, e,
        )
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    if not was_deleted:
        raise HTTPException(
            status_code=404,
            detail=f"Video {video_registry_id} not found \u2014 may have already been deleted.",
        )

    log_action(
        action_type="youtube_video_delete", admin=admin, request=request,
        target_kind="youtube_video", target_id=video_registry_id,
    )

    return {"deleted": True, "video_registry_id": video_registry_id}


class FetchTranscriptRequest(BaseModel):
    video_registry_id: int


@router.post("/youtube/fetch-transcript")
@limiter.limit("15/minute")
async def trigger_fetch_transcript(
    body: FetchTranscriptRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    Triggers the full transcript pipeline for a single registered video.

    Success (HTTP 200):
        { "success": true, "exec_id": 88, "message": "Pipeline completed successfully" }

    Already in progress (HTTP 409):
        { "detail": "Pipeline already running for this video." }

    Any other failure (HTTP 500):
        { "detail": "<error message>" }
    """
    try:
        result = await run_transcript_pipeline(body.video_registry_id)

        # run_transcript_pipeline() catches all non-409 errors and returns
        # a dict with success=False. Map success=False to HTTP 500 here.
        if not result["success"]:
            raise HTTPException(status_code=500, detail=result["message"])

        log_action(
            action_type="youtube_fetch_transcripts", admin=admin, request=request,
            target_kind="youtube_video", target_id=body.video_registry_id,
            metadata={"scope": "single", "exec_id": result.get("exec_id")},
        )
        return result

    except HTTPException:
        raise  # 409 and 500 pass through unchanged


# ---------------------------------------------------------------------------
# Phase 18 — Task 18.1: GET /admin/youtube/transcript/{video_registry_id}/srt
# ---------------------------------------------------------------------------

@router.get("/youtube/transcript/{video_registry_id}/srt")
async def get_transcript_srt(video_registry_id: int):
    """
    Returns a signed Supabase Storage URL for the SRT file of a given video.
    Never streams file bytes directly — offloads bandwidth to Supabase Storage.

    Returns 404 if no transcript row exists for this video yet.

    Success (HTTP 200):
        {
          "signed_url": "https://...",
          "expires_in": 3600,
          "srt_path": "samsung/galaxy-s25/raw_transcripts/..."
        }
    """
    row = await get_raw_transcript_data(video_registry_id)
    if row is None:
        raise HTTPException(
            status_code=404,
            detail="No transcript data found for this video. Run the pipeline first.",
        )

    srt_path = row["processed_transcript_path"]
    if not srt_path:
        # Fallback to raw SRT if processed path is missing
        srt_path = row.get("srt_path")
    if not srt_path:
        raise HTTPException(
            status_code=404,
            detail="No transcript file path found for this video.",
        )
    try:
        response = (
            _get_client()
            .storage
            .from_(_RAW_FILES_BUCKET)
            .create_signed_url(srt_path, _SRT_SIGNED_URL_EXPIRY_SECONDS)
        )
        # Support BOTH dict (v1/mock) and object (v2) responses
        signed_url = None
        if isinstance(response, dict):
            signed_url = response.get("signedURL") or response.get("signedUrl")
        elif hasattr(response, "data"):
            # supabase-py v2 returns a response object with a .data attribute
            data = response.data
            if isinstance(data, dict):
                signed_url = data.get("signedURL") or data.get("signedUrl")
            else:
                signed_url = getattr(data, "signedURL", None) or getattr(data, "signedUrl", None)

        if not signed_url:
            logger.error("Failed to extract signed URL from response: %s", response)
            raise HTTPException(
                status_code=500,
                detail=f"Failed to generate signed URL. Response: {response}"
            )
    except HTTPException:
        raise  # 500 from above passed through
    except Exception as e:
        logger.error(
            "get_transcript_srt signed URL error (video_registry_id=%s, path=%s): %s",
            video_registry_id, srt_path, e,
        )
        raise HTTPException(status_code=500, detail=f"Storage error: {e}")

    return {
        "signed_url": signed_url,
        "expires_in": _SRT_SIGNED_URL_EXPIRY_SECONDS,
        "transcript_path": srt_path,
    }


# ---------------------------------------------------------------------------
# Phase 21 — Task 21.1: GET /admin/youtube/progress
# ---------------------------------------------------------------------------

@router.get("/youtube/progress")
async def get_youtube_progress(
    brand:      str = Query(...),
    model_name: str = Query(...),
    operation:  str = Query(...),  # 'search' or 'fetch'
):
    """
    Returns the current in-progress step for a YouTube search or fetch operation.
    Reads from an in-memory dict — zero DB cost.
    Polled by the frontend every 3s while searching or bulk-fetching.

    Returns:
        { "current_step": str | null }
    """
    return {"current_step": _yt_get(brand, model_name, operation)}


# ---------------------------------------------------------------------------
# GET /admin/youtube/key-pool — rotation diagnostics (no secrets exposed)
# ---------------------------------------------------------------------------

@router.get("/youtube/key-pool")
async def get_youtube_key_pool():
    """
    Diagnostic view of the YouTube Data API key rotation pool.

    Shows how many keys were discovered from .env and, for each, whether it is
    currently usable or parked as daily-quota-exhausted (with the reset time).
    Key values are NEVER returned — only a last-4-char suffix for identification.

    Use this to confirm a newly added key was picked up (total_keys went up) and
    to see at a glance which keys are spent for the day.

    Returns:
        {
          "total_keys": 2,
          "usable_keys": 1,
          "keys": [
            { "slot": 1, "key_suffix": "...aB3d", "usable": false,
              "exhausted_until": "2026-07-03T07:00:00+00:00" },
            { "slot": 2, "key_suffix": "...9XyZ", "usable": true,
              "exhausted_until": null }
          ]
        }
    """
    snapshot = youtube_key_manager.status_snapshot()
    return {
        "total_keys": youtube_key_manager.total_keys,
        "usable_keys": sum(1 for k in snapshot if k["usable"]),
        "keys": snapshot,
    }


# ---------------------------------------------------------------------------
# Phase 5 — Task 5.1: POST /admin/youtube/debug/score-video
# ---------------------------------------------------------------------------

class ScoreVideoRequest(BaseModel):
    model_config = {"protected_namespaces": ()}

    brand:       str
    model_name:  str
    yt_video_id: str
    video_title: str


@router.post("/youtube/debug/score-video")
@limiter.limit("10/minute")
async def debug_score_video(body: ScoreVideoRequest, request: Request):
    """
    Diagnostic endpoint — runs Stage 1 presence check on a single video without upserting.
    Fetches the video description live from YouTube, runs extract_search_tokens() and
    score_video() for inspection, then reports whether Stage 1 would pass the video.

    scorer_score is informational only — it is NOT used in the live pipeline.
    The live pipeline uses Stage 1 (presence check) + Stage 2 (LLM) instead.
    Do NOT use in production flows.
    """
    from app.services.youtube_api_client import fetch_video_descriptions
    from app.services.video_relevance_filter import extract_search_tokens, score_video
    from app.services.youtube_llm_filter import stage1_prefilter

    descriptions = await fetch_video_descriptions([body.yt_video_id])
    description = descriptions.get(body.yt_video_id, "")
    tokens = extract_search_tokens(body.brand, body.model_name)
    score = score_video(body.video_title, description, body.brand, body.model_name)

    # Run Stage 1 presence check on this single video
    video_dict = {"yt_video_id": body.yt_video_id, "video_title": body.video_title}
    desc_map   = {body.yt_video_id: description}
    passes_stage1 = bool(
        stage1_prefilter([video_dict], desc_map, body.brand, body.model_name)
    )

    return {
        "yt_video_id":          body.yt_video_id,
        "video_title":         body.video_title,
        "description_preview":  description[:300] if description else "",
        "tokens":              tokens,
        "scorer_score":         score,
        "passes_stage1":        passes_stage1,
        "stage1_method":        "presence_check (brand alias + model number in text)",
        "note": (
            "passes_stage1=true means this video goes to LLM Stage 2 verification. "
            "It does not mean the video will be stored \u2014 LLM may still reject it. "
            "scorer_score is informational only; it is NOT used in the live pipeline."
        ),
    }


# ---------------------------------------------------------------------------
# Phase 20 — Task 20.1: POST /admin/youtube/fetch-transcripts-for-model
# ---------------------------------------------------------------------------

class FetchTranscriptsForModelRequest(BaseModel):
    model_config = {"protected_namespaces": ()}

    brand: str
    model_name: str
    skip_already_fetched: bool = True
    """
    If True (default): skip videos with status='fetched_raw'. Only process not_fetched and failed.
    If False: run pipeline for ALL registered videos regardless of current status.
    """
    delay_seconds: float = _INTER_TRANSCRIPT_DELAY_SECONDS
    """
    Seconds to sleep between consecutive transcript pipeline calls.
    Defaults to _INTER_TRANSCRIPT_DELAY_SECONDS (10 s). Set to 0 to disable throttling.
    """


@router.post("/youtube/fetch-transcripts-for-model")
@limiter.limit("5/minute")
async def trigger_fetch_transcripts_for_model(
    body: FetchTranscriptsForModelRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    Triggers the full transcript pipeline for every registered video belonging
    to the given (brand, model_name) phone.

    Runs with BOUNDED CONCURRENCY — up to _TRANSCRIPT_CONCURRENCY videos at a
    time (not one-at-a-time, not all-at-once). Full parallelism would burst
    YouTube's transcript endpoint / the residential proxy and trip rate-limiting
    or bot-detection, so a semaphore caps in-flight requests and a short
    randomized stagger spreads their start times.

    skip_already_fetched=True (default):
        Only processes videos with status 'not_fetched' or 'failed'.
        Videos already at 'fetched_raw' are counted in skipped_already_fetched and skipped.

    skip_already_fetched=False:
        Runs the pipeline for ALL registered videos regardless of current status.

    Per-video outcome field (status):
        "ok"               — pipeline returned success=True
        "failed"           — pipeline returned success=False (graceful content failure)
        "skipped_in_progress" — HTTP 409 raised (another run is currently fetching this video)
        "error"            — unexpected exception; logged and skipped

    Returns 404 if no GSMArena anchor exists for (brand, model_name).
    """
    # Resolve url_registry_id via GSMArena anchor
    try:
        anchor = await get_gsmarena_anchor(body.brand, body.model_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))

    url_registry_id: int = anchor["url_id"]

    # Auto-recover any orphaned workers that crashed/timed out mid-fetch.
    # With the cancellation-safe reset in run_transcript_pipeline, stranded rows
    # should be rare; this is the backstop for the residual cases (e.g. the
    # shielded reset itself failing on a DB blip). 5 min is safe: a legitimately
    # in-flight fetch can never exceed ~3 min (90s timeout x 2 attempts + retry
    # delay), so a row stuck >5 min is genuinely orphaned, not active.
    try:
        stale_reset_count = await reset_stale_video_locks(url_registry_id, stale_minutes=5)
        if stale_reset_count > 0:
            logger.warning(
                "fetch_transcripts_for_model: recovered %d stale 'currently_fetching' locks "
                "for url_registry_id=%s", stale_reset_count, url_registry_id
            )
    except Exception as e:
        logger.error("Failed to reset stale video locks: %s", e)

    # Fetch all registered videos for this phone
    videos = await get_videos_for_phone(url_registry_id)
    total_videos = len(videos)

    # Optionally filter out already-fetched videos
    skipped_already_fetched = 0
    if body.skip_already_fetched:
        to_process = [v for v in videos if v.get("status") != "fetched_raw"]
        skipped_already_fetched = total_videos - len(to_process)
    else:
        to_process = list(videos)

    if not to_process:
        return {
            "brand":                   body.brand,
            "model_name":              body.model_name,
            "total_videos":            total_videos,
            "processed":               0,
            "succeeded":               0,
            "failed":                  0,
            "skipped_in_progress":     0,
            "skipped_already_fetched": skipped_already_fetched,
            "results":                 [],
        }

    logger.info(
        "fetch_transcripts_for_model: starting batch of %d videos "
        "(brand=%s, model=%s)",
        len(to_process), body.brand, body.model_name,
    )
    _yt_set(body.brand, body.model_name, "fetch", f"Starting batch of {len(to_process)} videos")

    # Create a pipeline_runs tracking row for the entire batch.
    # If this fails, pipeline_run_id stays None and all _track() calls are no-ops.
    pipeline_run_id: str | None = None
    try:
        pipeline_run_id = await asyncio.to_thread(
            create_pipeline_run, url_registry_id, "youtube_fetch", len(to_process)
        )
        await _track(pipeline_run_id,
                     current_stage=PipelineStage.TRANSCRIPT_PIPELINE,
                     current_step=f"Starting batch of {len(to_process)} videos...")
    except Exception as _pr_exc:
        logger.warning("fetch_transcripts_for_model: could not create pipeline_runs row: %s", _pr_exc)

    succeeded = 0
    failed = 0
    skipped_in_progress = 0
    results: list[dict] = []

    # Bounded concurrency: at most _TRANSCRIPT_CONCURRENCY transcript pipelines
    # run at once. The semaphore is the rate-limit guard that replaces the old
    # one-at-a-time loop. Shared counters/results are mutated only inside
    # counter_lock (no awaits held inside it) so totals stay coherent even though
    # tasks complete in arbitrary order.
    total = len(to_process)
    sem = asyncio.Semaphore(_TRANSCRIPT_CONCURRENCY)
    counter_lock = asyncio.Lock()

    async def _process_one(video: dict) -> None:
        nonlocal succeeded, failed, skipped_in_progress

        vid_id    = video["video_registry_id"]
        yt_vid_id = video.get("yt_video_id", "")
        title     = video.get("video_title", "")

        # Acquire the concurrency slot, then a randomized stagger so concurrent
        # tasks don't all hit YouTube on the same tick (replaces the old
        # between-videos jitter sleep). Released automatically on function exit.
        await sem.acquire()
        try:
            if _TRANSCRIPT_STAGGER_SECONDS > 0:
                await asyncio.sleep(random.uniform(0, _TRANSCRIPT_STAGGER_SECONDS))

            title_short = title[:45] + "…" if len(title) > 45 else title
            _yt_set(body.brand, body.model_name, "fetch",
                    f"Fetching (up to {_TRANSCRIPT_CONCURRENCY} at once): {title_short}")
            # S3-P1-4: _run_with_retry adds a 90s timeout + 1 transient retry
            result = await _run_with_retry(vid_id, proxy_session_id=None)

            if result["success"]:
                async with counter_lock:
                    succeeded += 1
                    results.append({
                        "video_registry_id": vid_id,
                        "yt_video_id":       yt_vid_id,
                        "video_title":       title,
                        "status":            "ok",
                        "exec_id":           result.get("exec_id"),
                    })
                    done = succeeded + failed
                await _track(pipeline_run_id,
                             processed_items=succeeded,
                             failed_items=failed,
                             current_step=f"Done {done}/{total} — {title!r}: ok")
            else:
                # S3-P1-1: classify why the pipeline reported failure
                msg = result.get("message", "")
                msg_lower = msg.lower()
                if "no transcript" in msg_lower or "transcripts disabled" in msg_lower:
                    failure_reason = "no_transcript"
                elif "429" in msg_lower or "quota" in msg_lower or "rate" in msg_lower:
                    failure_reason = "rate_limited"
                elif "proxy" in msg_lower or "connection" in msg_lower:
                    failure_reason = "network_error"
                else:
                    failure_reason = "pipeline_error"

                async with counter_lock:
                    failed += 1
                    results.append({
                        "video_registry_id": vid_id,
                        "yt_video_id":       yt_vid_id,
                        "video_title":       title,
                        "status":            "failed",
                        "failure_reason":    failure_reason,
                        "message":           msg,
                    })
                    done = succeeded + failed
                await _track(pipeline_run_id,
                             processed_items=succeeded,
                             failed_items=failed,
                             current_step=f"Done {done}/{total} — {title!r}: failed ({failure_reason})")

        except HTTPException as exc:
            if exc.status_code == 409:
                async with counter_lock:
                    skipped_in_progress += 1
                    results.append({
                        "video_registry_id": vid_id,
                        "yt_video_id":       yt_vid_id,
                        "video_title":       title,
                        "status":            "skipped_in_progress",
                    })
            else:
                # Unexpected HTTP error — record as an error outcome instead of
                # raising, so one task can never abort the whole batch.
                logger.error(
                    "fetch_transcripts_for_model: unexpected HTTP error for "
                    "video_registry_id=%d (yt_video_id=%s, title=%r): %s",
                    vid_id, yt_vid_id, title, exc, exc_info=True,
                )
                async with counter_lock:
                    failed += 1
                    results.append({
                        "video_registry_id": vid_id,
                        "yt_video_id":       yt_vid_id,
                        "video_title":       title,
                        "status":            "error",
                        "failure_reason":    "pipeline_error",
                        "message":           str(exc),
                    })
                    done = succeeded + failed
                await _track(pipeline_run_id,
                             processed_items=succeeded,
                             failed_items=failed,
                             current_step=f"Done {done}/{total} — {title!r}: error")

        except Exception as exc:
            # S3-P1-1: classify the unexpected exception type
            exc_str = str(exc).lower()
            if "timeout" in exc_str or isinstance(exc, asyncio.TimeoutError):
                failure_reason = "timeout"
            elif "no transcript" in exc_str or "transcripts disabled" in exc_str:
                failure_reason = "no_transcript"
            elif "429" in exc_str or "quota" in exc_str or "rate" in exc_str:
                failure_reason = "rate_limited"
            elif "proxy" in exc_str or "connection" in exc_str:
                failure_reason = "network_error"
            else:
                failure_reason = "pipeline_error"

            logger.error(
                "fetch_transcripts_for_model: FAILED for video_registry_id=%d "
                "(yt_video_id=%s, title=%r, failure_reason=%s): %s",
                vid_id, yt_vid_id, title, failure_reason, exc, exc_info=True,
            )
            async with counter_lock:
                failed += 1
                results.append({
                    "video_registry_id": vid_id,
                    "yt_video_id":       yt_vid_id,
                    "video_title":       title,
                    "status":            "error",
                    "failure_reason":    failure_reason,
                    "message":           str(exc),
                })
                done = succeeded + failed
            await _track(pipeline_run_id,
                         processed_items=succeeded,
                         failed_items=failed,
                         current_step=f"Done {done}/{total} — {title!r}: error ({failure_reason})")
        finally:
            sem.release()

    # Fan out all videos; the semaphore caps how many actually run at once.
    # return_exceptions=True is defensive — _process_one swallows its own errors,
    # but this guarantees one unexpected escape can never cancel sibling tasks.
    await asyncio.gather(
        *(_process_one(v) for v in to_process),
        return_exceptions=True,
    )

    # S3-P1-3: compute overall_status so admin UI doesn't need to derive from counts
    overall_status = (
        "success"         if failed == 0 and succeeded > 0 else
        "partial_failure" if succeeded > 0 and failed > 0 else
        "failed"          if succeeded == 0 and failed > 0 else
        "no_op"  # all skipped or zero processed
    )

    # Finalise the pipeline_runs row
    from datetime import datetime, timezone
    _completed_at = datetime.now(timezone.utc).isoformat()
    final_db_status = (
        "completed" if overall_status == "success"
        else "partial" if overall_status == "partial_failure"
        else "failed" if overall_status == "failed"
        else "completed"  # no_op = completed with 0 items
    )
    await _track(pipeline_run_id,
                 status=final_db_status,
                 processed_items=succeeded,
                 failed_items=failed,
                 current_step="Done.",
                 completed_at=_completed_at)
    _yt_clear(body.brand, body.model_name, "fetch")

    # phone_lifecycle: youtube_status advances to 'transcripts_ready' once at least
    # one transcript landed for this phone (the phone now has usable Run B source
    # material). If the batch ran but every video failed, mark 'failed'. A pure
    # no-op (nothing to process) leaves the prior 'searched' status untouched.
    if succeeded > 0:
        await track_by_url_id(url_registry_id, "youtube_status", "transcripts_ready")
    elif failed > 0 and succeeded == 0:
        await track_by_url_id(url_registry_id, "youtube_status", "failed")

    log_action(
        action_type="youtube_fetch_transcripts", admin=admin, request=request,
        target_kind="phone", target_id=url_registry_id,
        target_label=f"{body.brand} {body.model_name}".strip(),
        url_registry_id=url_registry_id,
        metadata={"scope": "batch", "overall_status": overall_status,
                  "processed": len(to_process), "succeeded": succeeded,
                  "failed": failed, "pipeline_run_id": pipeline_run_id},
    )

    return {
        "overall_status":           overall_status,
        "pipeline_run_id":          pipeline_run_id,
        "brand":                    body.brand,
        "model_name":               body.model_name,
        "total_videos":             total_videos,
        "processed":                len(to_process),
        "succeeded":                succeeded,
        "failed":                   failed,
        "skipped_in_progress":      skipped_in_progress,
        "skipped_already_fetched":  skipped_already_fetched,
        "results":                  results,
    }
