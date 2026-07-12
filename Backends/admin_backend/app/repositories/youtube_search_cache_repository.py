"""
A1 — YouTube search cache repository.

Data-access layer for the two A1 cache tables:
  - pipeline.youtube_search_cache_raw   (Table 1: raw unfiltered search.list)
  - pipeline.youtube_candidate_pool     (Table 2: relevance-filter survivors)

The cache boundary sits between search.list and the relevance filter, so that a
re-trigger reads Table 1 instead of spending the ~100-call/day search.list
bucket. See migrations 077 / 078 for the full design rationale.

All functions are async and use the sync supabase client via the same
get_client().schema("pipeline") pattern as the other youtube repositories.
"""

from datetime import datetime, timezone

from app.core.supabase_client import get_client


# =====================================================================
# Table 1 — raw search.list cache
# =====================================================================

async def get_cached_raw(url_registry_id: int) -> list[dict]:
    """
    Returns all cached raw search.list rows for a phone, or [] if none.

    A non-empty result is the signal that a cache hit is possible: the caller can
    skip search.list entirely and feed these rows straight into the relevance
    filter. Each row carries channel_id (needed for per-channel round-robin),
    yt_video_id, video_url, video_title, published_at.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("youtube_search_cache_raw")
        .select("channel_id, yt_video_id, video_url, video_title, published_at")
        .eq("url_registry_id", url_registry_id)
        .execute()
    )
    return result.data or []


async def has_cached_raw(url_registry_id: int) -> bool:
    """Cheap existence check — true if any raw cache row exists for this phone."""
    result = (
        get_client()
        .schema("pipeline")
        .table("youtube_search_cache_raw")
        .select("cache_id", count="exact")
        .eq("url_registry_id", url_registry_id)
        .limit(1)
        .execute()
    )
    return (result.count or 0) > 0


async def store_raw_results(url_registry_id: int, rows: list[dict]) -> int:
    """
    Merge-upserts raw search.list rows for a phone (MERGE, not replace).

    Each row dict must carry: channel_id, yt_video_id, video_url, and optionally
    video_title, published_at.

    Semantics (migration 077):
      - New (url_registry_id, yt_video_id) pairs are inserted.
      - Existing pairs are left in place but their last_seen_at is bumped, so a
        force_refresh that re-observes a launch-window video keeps it AND records
        that it's still live, while genuinely new videos (e.g. a long-term review)
        are added. Nothing is discarded.

    Returns the number of rows newly inserted (existing rows don't count).

    Implementation: upsert with ignore_duplicates=True inserts only the new pairs
    (returning just those), then a second lightweight update bumps last_seen_at on
    every pair we just saw. Both are idempotent.
    """
    if not rows:
        return 0

    now_iso = datetime.now(timezone.utc).isoformat()

    payload = [
        {
            "url_registry_id": url_registry_id,
            "channel_id":      r["channel_id"],
            "yt_video_id":     r["yt_video_id"],
            "video_url":       r["video_url"],
            "video_title":     r.get("video_title"),
            "published_at":    r.get("published_at"),
            "last_seen_at":    now_iso,
        }
        for r in rows
    ]

    # Insert only new (phone, video) pairs. ignore_duplicates=True => ON CONFLICT
    # DO NOTHING against uq_search_cache_raw_phone_video, so existing rows are
    # untouched and only the freshly inserted ones come back in .data.
    inserted = (
        get_client()
        .schema("pipeline")
        .table("youtube_search_cache_raw")
        .upsert(
            payload,
            on_conflict="url_registry_id,yt_video_id",
            ignore_duplicates=True,
        )
        .execute()
    )
    new_count = len(inserted.data or [])

    # Bump last_seen_at on every video id we just observed (new + already-present),
    # so the "still live" timestamp is current for the whole observed set.
    seen_ids = [r["yt_video_id"] for r in rows]
    if seen_ids:
        (
            get_client()
            .schema("pipeline")
            .table("youtube_search_cache_raw")
            .update({"last_seen_at": now_iso})
            .eq("url_registry_id", url_registry_id)
            .in_("yt_video_id", seen_ids)
            .execute()
        )

    return new_count


# =====================================================================
# Table 2 — candidate pool (relevance-filter survivors)
# =====================================================================

async def get_candidate_pool(
    url_registry_id: int,
    include_excluded: bool = False,
) -> list[dict]:
    """
    Returns the relevance-filter survivors for a phone.

    By default only ACTIVE candidates (exclude=false) are returned — that is what
    transcript selection consumes. Pass include_excluded=True for the admin view
    that needs to show what was excluded.
    """
    q = (
        get_client()
        .schema("pipeline")
        .table("youtube_candidate_pool")
        .select(
            "candidate_id, channel_id, yt_video_id, video_url, video_title, "
            "published_at, llm_video_type, llm_signal_strength, llm_confidence, "
            "exclude, exclude_reason"
        )
        .eq("url_registry_id", url_registry_id)
    )
    if not include_excluded:
        q = q.eq("exclude", False)
    return q.execute().data or []


async def store_candidates(url_registry_id: int, rows: list[dict]) -> int:
    """
    Merge-upserts relevance-filter survivors into the candidate pool.

    Each row dict may carry: channel_id, yt_video_id, video_url, video_title,
    published_at, llm_video_type, llm_signal_strength, llm_confidence.

    MERGE semantics (mirrors Table 1): existing (phone, video) rows are preserved
    — critically, their exclude flag is NOT reset, so a re-filter can never
    un-exclude a video an admin deliberately excluded. Only genuinely new
    survivors are inserted. Returns the count of newly inserted candidates.

    The LLM verdicts on an existing row are intentionally left as first-written;
    if a future re-filter should refresh verdicts, that's a deliberate separate
    operation, not a silent side effect of re-running search.
    """
    if not rows:
        return 0

    payload = [
        {
            "url_registry_id":     url_registry_id,
            "channel_id":          r["channel_id"],
            "yt_video_id":         r["yt_video_id"],
            "video_url":           r["video_url"],
            "video_title":         r.get("video_title"),
            "published_at":        r.get("published_at"),
            "llm_video_type":      r.get("llm_video_type"),
            "llm_signal_strength": r.get("llm_signal_strength"),
            "llm_confidence":      r.get("llm_confidence"),
        }
        for r in rows
    ]

    inserted = (
        get_client()
        .schema("pipeline")
        .table("youtube_candidate_pool")
        .upsert(
            payload,
            on_conflict="url_registry_id,yt_video_id",
            ignore_duplicates=True,
        )
        .execute()
    )
    return len(inserted.data or [])


async def set_candidate_exclude(
    candidate_id: int,
    exclude: bool,
    reason: str | None = None,
) -> dict | None:
    """
    Sets (or clears) the exclude flag on a single candidate — the ban-button
    replacement. Excluding a false positive here removes it from selection and
    frees its slot for the next-best candidate, with zero search.list cost.

    exclude=True  -> stamps excluded_at + exclude_reason.
    exclude=False -> clears both (un-exclude / undo).

    Returns the updated row, or None if candidate_id was not found (idempotent —
    the caller maps None to a 404 rather than an error).
    """
    now_iso = datetime.now(timezone.utc).isoformat()
    patch: dict = {
        "exclude":    exclude,
        "updated_at": now_iso,
    }
    if exclude:
        patch["exclude_reason"] = reason
        patch["excluded_at"]    = now_iso
    else:
        patch["exclude_reason"] = None
        patch["excluded_at"]    = None

    result = (
        get_client()
        .schema("pipeline")
        .table("youtube_candidate_pool")
        .update(patch)
        .eq("candidate_id", candidate_id)
        .execute()
    )
    data = result.data or []
    return data[0] if data else None
