"""YouTube banned-video repository — permanent ban list for pipeline.youtube_banned_videos.

A banned video is permanently skipped by run_youtube_search regardless of how many
times the phone is re-searched. Scope:
    url_registry_id SET  -> ban applies to that phone only (wrong-phone false positive)
    url_registry_id NULL -> GLOBAL ban (spam channel; skipped for every phone)

Bans key on yt_video_id (the stable 11-char YouTube ID), NOT video_registry_id, because
the registry row is deleted when a video is banned and re-created with a new id on re-search.
"""

from app.core.supabase_client import get_client


async def get_banned_video_ids(url_registry_id: int) -> set[str]:
    """
    Returns the set of yt_video_id values that are banned for this phone:
    rows where url_registry_id matches OR url_registry_id IS NULL (global ban).

    Used by run_youtube_search to filter candidates BEFORE the transcript cap,
    so a banned video frees its slot for the next-best candidate.
    """
    # PostgREST OR filter: this phone's bans plus all global bans.
    result = (
        get_client()
        .schema("pipeline")
        .table("youtube_banned_videos")
        .select("yt_video_id")
        .or_(f"url_registry_id.eq.{url_registry_id},url_registry_id.is.null")
        .execute()
    )
    return {row["yt_video_id"] for row in (result.data or [])}


async def ban_video(
    yt_video_id: str,
    url_registry_id: int | None,
    video_title: str | None = None,
    reason: str | None = None,
    banned_by: str = "admin",
) -> dict:
    """
    Inserts a ban row. Scope is controlled by url_registry_id:
        int  -> per-phone ban
        None -> global ban

    Idempotent: the unique index (yt_video_id, COALESCE(url_registry_id,-1)) makes a
    duplicate ban a no-op. ON CONFLICT DO NOTHING via ignore_duplicates=True; the
    existing row is returned unchanged on conflict.

    Returns the ban row dict (newly inserted, or the pre-existing one on conflict).
    """
    client = get_client()
    insert_payload = {
        "yt_video_id": yt_video_id,
        "url_registry_id": url_registry_id,
        "video_title": video_title,
        "reason": reason,
        "banned_by": banned_by,
    }
    result = (
        client
        .schema("pipeline")
        .table("youtube_banned_videos")
        .upsert(
            insert_payload,
            on_conflict="yt_video_id,url_registry_id",
            ignore_duplicates=True,
        )
        .execute()
    )
    if result.data:
        return result.data[0]

    # Conflict (already banned at this scope) — fetch and return the existing row.
    existing = (
        client
        .schema("pipeline")
        .table("youtube_banned_videos")
        .select("*")
        .eq("yt_video_id", yt_video_id)
    )
    if url_registry_id is None:
        existing = existing.is_("url_registry_id", "null")
    else:
        existing = existing.eq("url_registry_id", url_registry_id)
    existing_result = existing.execute()
    return existing_result.data[0] if existing_result.data else insert_payload


async def unban_video(ban_id: int) -> bool:
    """
    Removes a single ban row by ban_id. Returns True if a row was deleted,
    False if no row with that id existed (idempotent).
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("youtube_banned_videos")
        .delete()
        .eq("ban_id", ban_id)
        .execute()
    )
    return bool(result.data)


async def list_banned_videos(url_registry_id: int | None = None) -> list[dict]:
    """
    Lists ban rows for the unban admin view.

    url_registry_id given -> bans for that phone PLUS all global bans.
    url_registry_id None  -> every ban row in the table.

    Newest first.
    """
    query = (
        get_client()
        .schema("pipeline")
        .table("youtube_banned_videos")
        .select("ban_id, yt_video_id, url_registry_id, video_title, reason, banned_by, banned_at")
    )
    if url_registry_id is not None:
        query = query.or_(f"url_registry_id.eq.{url_registry_id},url_registry_id.is.null")
    result = query.order("banned_at", desc=True).execute()
    return result.data or []
