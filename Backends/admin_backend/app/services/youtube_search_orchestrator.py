import asyncio
import logging
import re
from collections import defaultdict, OrderedDict

from app.repositories.url_registry_repository import get_gsmarena_anchor, check_connectivity_variants
from app.repositories.youtube_channel_repository import get_active_channels
from app.repositories.youtube_search_log_repository import (
    create_search_log,
    close_search_log,
    update_url_registry_search_denorm,
)
from app.repositories.youtube_video_registry_repository import upsert_video
from app.repositories.youtube_search_cache_repository import (
    has_cached_raw,
    get_cached_raw,
    store_raw_results,
    store_candidates,
    get_candidate_pool,
)
from app.core.supabase_client import get_client
from app.services.youtube_api_client import search_videos_for_channel, fetch_video_descriptions
from app.services.video_relevance_filter import (
    extract_search_tokens, _normalize_text, _matches
)
from app.services.youtube_llm_filter import stage1_prefilter, llm_filter_videos
from app.services.rate_governor import youtube_governor
from app.services.status_tracker import track_by_url_id

logger = logging.getLogger(__name__)

# Approx YouTube Data API cost of one channel search.list call (units).
# search.list is billed at 100 units per call; one call is made per active channel
# during a cache-miss raw-acquisition pass. Used to reserve daily budget up front.
_SEARCH_UNITS_PER_CHANNEL: int = 100


def prioritize_by_connectivity(
    videos: list[dict],
    descriptions: dict[str, str],
    target_connectivity: str | None,
    has_4g: bool,
    has_5g: bool,
) -> list[dict]:
    """
    Reorders videos to prioritize those matching the target connectivity (4G/5G).
    Only applies if BOTH 4G and 5G variants exist in the registry for this phone.
    """
    # 1. If not both variants exist, prioritization is unnecessary
    if not (has_4g and has_5g):
        return videos

    # 2. If no connectivity was requested (e.g. searching "Pixel 8"), return as-is
    if not target_connectivity:
        return videos

    preferred = []
    others = []

    for video in videos:
        # 3. Combine title and description for variant detection
        title = video.get("video_title") or ""
        description = descriptions.get(video.get("yt_video_id", ""), "")
        # Normalize text — same pipeline as score_video.
        # _normalize_text expands "5g" → "5 g" (digit→letter step), so we cannot use
        # _matches(text, "5g"). Instead use an inline pattern that accounts for the space.
        text = _normalize_text(f"{title} {description}")

        # 4. Match connectivity using space-aware pattern against normalized text
        if target_connectivity == "5g":
            conn_pattern = r'\b5\s+g\b'
        else:
            conn_pattern = r'\b4\s+g\b'
        if re.search(conn_pattern, text):
            preferred.append(video)
        else:
            others.append(video)

    # 5. Return ordered list (preferred first) or original list if no preferred found
    if preferred:
        return preferred + others
    else:
        return videos


_SIGNAL_RANK:     dict[str, int] = {"high": 0, "medium": 1, "low": 2}
_CONFIDENCE_RANK: dict[str, int] = {"high": 0, "medium": 1, "low": 2}

# Maximum transcripts to register per phone.
# Applied AFTER Stage 2 LLM filter, BEFORE upsert.
# Videos beyond the cap are never registered, fetched, or extracted.
# Extend with per-phone category logic once category tagging is added.
# Suggested values: flagship=14, midrange=10, budget=5.
# Set back to 10 (Jun 2026): 14 transcripts meant 14 concurrent Run B Stage 1
# calls hammering gemini-2.5-flash-lite, which triggered sustained 503 "high
# demand" failures (8 of 14 transcripts failing on an S25 Ultra run). 10 reduces
# the concurrent load on the experience-extraction model while still giving Stage
# 2 plenty of source coverage. Raise per-phone for flagships only once the 503
# situation is understood / a higher-tier model or batch API is in use.
_TRANSCRIPT_CAP_DEFAULT: int = 10

# Maximum Stage 1 survivors passed to Stage 2 LLM classification.
# Prevents cost explosion on popular phones with many raw search results.
_PRE_FILTER_CAP: int = 20


def _apply_transcript_cap(videos: list[dict], cap: int) -> list[dict]:
    """
    Selects up to `cap` videos, prioritizing CHANNEL VARIETY over raw signal depth.

    Round-robin by channel: take the single best video from each channel first,
    then the second-best from each channel, and so on, until `cap` is reached.
    This guarantees that a channel publishing many matching videos (e.g. Beebom
    with 4 Galaxy S25 Ultra videos) cannot monopolize the slots while other
    channels are shut out. The first pass picks one from Beebom, one from
    Trakin Tech, one from Trackin Tech, etc., capturing a spread of opinions
    before any channel contributes a second video.

    Within each channel, videos are ordered best-first by LLM signal quality:
    sort key = (signal_strength rank, confidence rank), ascending = best first.
    Videos without _llm_* keys (e.g. no description available) default to
    medium/medium. The channel grouping key is `channel_id` (set by the caller
    before this function runs).

    Returns the full list unchanged if len(videos) <= cap.
    """
    if len(videos) <= cap:
        return videos

    def _sort_key(v: dict) -> tuple[int, int]:
        sig  = _SIGNAL_RANK.get(v.get("_llm_signal_strength", "medium"), 1)
        conf = _CONFIDENCE_RANK.get(v.get("_llm_confidence", "medium"), 1)
        return (sig, conf)

    # Group videos by channel, preserving first-seen channel order for determinism.
    # Each channel's bucket is sorted best-first so round-robin pass N pulls each
    # channel's Nth-best video.
    by_channel: "OrderedDict[object, list[dict]]" = OrderedDict()
    for v in videos:
        by_channel.setdefault(v.get("channel_id"), []).append(v)
    for bucket in by_channel.values():
        bucket.sort(key=_sort_key)

    # Round-robin: pass 0 takes index 0 from every channel, pass 1 takes index 1,
    # and so on. Within each pass, candidates are ordered best-first so that when
    # the cap is hit mid-pass, the remaining slots go to the strongest videos.
    max_depth = max(len(b) for b in by_channel.values())
    capped: list[dict] = []
    for depth in range(max_depth):
        pass_candidates = [
            bucket[depth] for bucket in by_channel.values() if depth < len(bucket)
        ]
        pass_candidates.sort(key=_sort_key)
        for v in pass_candidates:
            capped.append(v)
            if len(capped) >= cap:
                logger.info(
                    "_apply_transcript_cap: %d videos across %d channels capped "
                    "to %d via channel round-robin (dropped %d; breadth "
                    "prioritized over per-channel depth)",
                    len(videos), len(by_channel), len(capped),
                    len(videos) - len(capped),
                )
                return capped

    return capped


async def run_youtube_search(
    brand: str,
    model_name: str,
    triggered_by: str,
    force_refresh: bool = False,
) -> dict:
    """
    Full search flow for one phone.
    Returns dict with: success, search_log_id, videos_found,
                       new_videos_registered, channels_searched, message

    A1 CACHE BEHAVIOUR
    ------------------
    The expensive search.list calls (~16, each billing the ~100-call/day search
    bucket) are made ONLY when there is no raw cache for this phone, or when
    force_refresh=True. Otherwise the raw results are read from Table 1
    (youtube_search_cache_raw) and the ~16 API calls are skipped entirely.

    Pipeline stages, regardless of cache hit/miss:
      A. RAW ACQUISITION  -> raw per-channel search.list rows
           cache miss / force_refresh: call the API, then merge-store into Table 1
           cache hit:                  read Table 1, spend zero search units
      B. FILTER           -> Stage 1 presence + Stage 2 LLM + connectivity order,
                             survivors merge-stored into Table 2 (candidate pool)
      C. SELECTION        -> active (non-excluded) candidates -> transcript cap
                             -> upsert into youtube_video_url_registry

    force_refresh is the explicit override for "a new video probably exists now"
    (e.g. a long-term review published months after launch). It re-hits the API
    and MERGES new video ids into the cache without discarding existing ones.
    Routine re-triggers (a false positive handled by the candidate exclude flag,
    an accidental re-click) should leave force_refresh=False and cost 0 units.
    """
    search_log_id = None
    url_registry_id = None

    try:
        # 1. Resolve canonical GSMArena anchor — fail immediately if missing
        anchor = await get_gsmarena_anchor(brand, model_name)
        url_registry_id = anchor["url_id"]

        # phone_lifecycle: youtube search is now actively running for this phone.
        await track_by_url_id(url_registry_id, "youtube_status", "searching")

        # 2. Open search log (safe default status = 'failed' until closed)
        search_log_id = await create_search_log(url_registry_id, triggered_by)

        # 3. Fetch all active channels
        channels = await get_active_channels()
        if not channels:
            raise ValueError(
                "No active channels in youtube_channels. Seed the table before running searches."
            )

        query = f"{brand} {model_name}"

        # Pre-calculate tokens and variant info outside the loop for performance
        tokens = extract_search_tokens(brand, model_name)
        target_conn = tokens["connectivity"]  # already "5g" or "4g" or None — do NOT normalize, _normalize_text("5g") → "5 g" (with space) which never matches
        variant_info = await check_connectivity_variants(brand, model_name)

        # ==============================================================
        # STAGE A — RAW ACQUISITION (the only stage that can spend search units)
        # ==============================================================
        # raw_by_channel: channel_id (int) -> list of raw video dicts
        #   {yt_video_id, video_url, video_title, published_at}
        raw_by_channel: dict[int, list[dict]] = defaultdict(list)
        failed_channels = 0
        channels_hit = 0          # channels actually queried against the API
        used_cache = False

        cache_available = (not force_refresh) and await has_cached_raw(url_registry_id)

        if cache_available:
            # ---- CACHE HIT: zero search.list calls -------------------
            used_cache = True
            cached_rows = await get_cached_raw(url_registry_id)
            for r in cached_rows:
                raw_by_channel[r["channel_id"]].append({
                    "yt_video_id":  r["yt_video_id"],
                    "video_url":    r["video_url"],
                    "video_title":  r.get("video_title"),
                    "published_at": r.get("published_at"),
                })
            logger.info(
                "run_youtube_search: CACHE HIT for url_registry_id=%s — %d cached "
                "videos across %d channels, skipping all search.list calls",
                url_registry_id, len(cached_rows), len(raw_by_channel),
            )
        else:
            # ---- CACHE MISS / force_refresh: call the API ------------
            # Only the raw search.list happens here (no filtering yet) so the
            # cacheable artifact is captured before any lossy processing.
            #
            # A3: reserve the daily YouTube unit budget BEFORE firing search.list.
            # Cost ~= one search.list (100 units) per active channel. If the daily
            # budget can't cover this pass, refuse up front with a clear message
            # rather than spending partway in and hitting a 403 quotaExceeded
            # mid-fan-out. A cache hit never reaches here, so routine re-triggers
            # cost nothing against the budget.
            _search_units = len(channels) * _SEARCH_UNITS_PER_CHANNEL
            _budget_ok = await youtube_governor.try_spend(_search_units)
            if not _budget_ok:
                snap = await youtube_governor.snapshot()
                raise ValueError(
                    f"YouTube daily unit budget would be exceeded by this search "
                    f"(needs ~{_search_units} units for {len(channels)} channels; "
                    f"{snap['remaining']} of {snap['limit']} remaining today). "
                    f"Try again after the midnight-Pacific reset, add another API "
                    f"key to the pool, or search a phone that is already cached "
                    f"(cache hits cost 0 units)."
                )

            async def _search_channel_raw(channel: dict) -> tuple[int, list[dict]]:
                videos = await search_videos_for_channel(channel["yt_channel_id"], query)
                return channel["channel_id"], videos

            raw_results = await asyncio.gather(
                *(_search_channel_raw(ch) for ch in channels),
                return_exceptions=True,
            )

            store_payload: list[dict] = []
            for channel, outcome in zip(channels, raw_results):
                if isinstance(outcome, Exception):
                    failed_channels += 1
                    logger.warning(
                        "Channel %r search.list failed for %s %s: %s",
                        channel.get("channel_name"), brand, model_name, outcome,
                    )
                    continue
                channels_hit += 1
                cid, videos = outcome
                for v in videos:
                    raw_by_channel[cid].append(v)
                    store_payload.append({
                        "channel_id":   cid,
                        "yt_video_id":  v["yt_video_id"],
                        "video_url":    v["video_url"],
                        "video_title":  v.get("video_title"),
                        "published_at": v.get("published_at"),
                    })

            # A3: refund budget for channels that failed before spending a unit.
            # We reserved len(channels)*100 up front; any channel that raised in
            # the gather never billed a search.list, so return its reservation so
            # the daily counter reflects real spend, not the worst-case estimate.
            _failed_units = (len(channels) - channels_hit) * _SEARCH_UNITS_PER_CHANNEL
            if _failed_units > 0:
                await youtube_governor.refund_units(_failed_units)

            # Merge-store raw results (Table 1). force_refresh unions new ids in;
            # existing ids are preserved (launch-window videos survive).
            if store_payload:
                try:
                    new_raw = await store_raw_results(url_registry_id, store_payload)
                    logger.info(
                        "run_youtube_search: stored raw cache for url_registry_id=%s "
                        "(%d new of %d observed, force_refresh=%s)",
                        url_registry_id, new_raw, len(store_payload), force_refresh,
                    )
                except Exception as _raw_exc:
                    # Caching is best-effort — a store failure must not abort the
                    # search; we already have the raw rows in memory to filter.
                    logger.warning(
                        "run_youtube_search: failed to store raw cache for "
                        "url_registry_id=%s: %s", url_registry_id, _raw_exc,
                    )

        # ==============================================================
        # STAGE B — FILTER (always runs; operates on raw rows from either source)
        # ==============================================================
        # Per-channel: description fetch + Stage 1 presence + Stage 2 LLM +
        # connectivity ordering. Independent across channels -> fan out.
        async def _filter_channel(channel_id: int, videos: list[dict]) -> list[dict]:
            if videos:
                video_ids = [v["yt_video_id"] for v in videos]
                # 1 quota unit per batch — negligible; kept fresh even on cache hit.
                descriptions = await fetch_video_descriptions(video_ids)

                videos = stage1_prefilter(videos, descriptions, brand, model_name)
                videos = videos[:_PRE_FILTER_CAP]
                videos = await llm_filter_videos(videos, descriptions, brand, model_name)
                videos = prioritize_by_connectivity(
                    videos=videos,
                    descriptions=descriptions,
                    target_connectivity=target_conn,
                    has_4g=variant_info["has_4g"],
                    has_5g=variant_info["has_5g"],
                )

            for v in videos:
                v["channel_id"] = channel_id
            return videos

        filter_results = await asyncio.gather(
            *(_filter_channel(cid, vids) for cid, vids in raw_by_channel.items()),
            return_exceptions=True,
        )

        all_videos: list[dict] = []
        for (cid, _), outcome in zip(raw_by_channel.items(), filter_results):
            if isinstance(outcome, Exception):
                # A filter failure on a cache hit shouldn't count as a channel
                # search failure (we never searched); just log and skip.
                logger.warning(
                    "run_youtube_search: filter failed for channel_id=%s (%s %s): %s",
                    cid, brand, model_name, outcome,
                )
                continue
            all_videos.extend(outcome)

        # Deduplicate across channels (first occurrence wins).
        seen_ids: set[str] = set()
        deduped: list[dict] = []
        for v in all_videos:
            vid_id = v.get("yt_video_id")
            if vid_id and vid_id not in seen_ids:
                seen_ids.add(vid_id)
                deduped.append(v)
        all_videos = deduped

        # Merge-store filter survivors into the candidate pool (Table 2). The
        # exclude flag on any existing candidate is preserved by the merge, so a
        # re-filter can never un-exclude an admin's exclusion.
        if all_videos:
            try:
                candidate_payload = [{
                    "channel_id":          v["channel_id"],
                    "yt_video_id":         v["yt_video_id"],
                    "video_url":           v["video_url"],
                    "video_title":         v.get("video_title"),
                    "published_at":        v.get("published_at"),
                    "llm_video_type":      v.get("_llm_video_type"),
                    "llm_signal_strength": v.get("_llm_signal_strength"),
                    "llm_confidence":      v.get("_llm_confidence"),
                } for v in all_videos]
                new_cand = await store_candidates(url_registry_id, candidate_payload)
                logger.info(
                    "run_youtube_search: stored %d new candidate(s) for "
                    "url_registry_id=%s (%d survivors this run)",
                    new_cand, url_registry_id, len(all_videos),
                )
            except Exception as _cand_exc:
                logger.warning(
                    "run_youtube_search: failed to store candidate pool for "
                    "url_registry_id=%s: %s", url_registry_id, _cand_exc,
                )

        # ==============================================================
        # STAGE C — SELECTION (source from the ACTIVE candidate pool)
        # ==============================================================
        # Sourcing from Table 2 (rather than the in-memory all_videos) means the
        # exclude flag is authoritative: an excluded false positive is dropped and
        # its slot goes to the next-best candidate, with no search.list re-call.
        # This is the ban-button replacement in effect.
        try:
            active = await get_candidate_pool(url_registry_id, include_excluded=False)
        except Exception as _pool_exc:
            # Fall back to the in-memory survivors if the pool read fails, so a
            # transient DB blip can't blank out a successful search.
            logger.warning(
                "run_youtube_search: candidate-pool read failed for "
                "url_registry_id=%s, falling back to in-memory survivors: %s",
                url_registry_id, _pool_exc,
            )
            active = None

        if active is not None:
            # Map candidate-pool rows into the shape _apply_transcript_cap expects
            # (it reads channel_id + _llm_signal_strength/_llm_confidence).
            selection_videos = [{
                "yt_video_id":          c["yt_video_id"],
                "video_url":            c["video_url"],
                "video_title":          c.get("video_title"),
                "published_at":         c.get("published_at"),
                "channel_id":           c["channel_id"],
                "_llm_video_type":      c.get("llm_video_type"),
                "_llm_signal_strength": c.get("llm_signal_strength"),
                "_llm_confidence":      c.get("llm_confidence"),
            } for c in active]
        else:
            selection_videos = all_videos

        videos_found_total = len(selection_videos)
        selection_videos = _apply_transcript_cap(selection_videos, _TRANSCRIPT_CAP_DEFAULT)

        # 5. Upsert all found videos — ON CONFLICT DO NOTHING, existing rows untouched.
        # Hard ceiling: never register more than _TRANSCRIPT_CAP_DEFAULT videos per phone
        # total, across all runs. Per-run cap (_apply_transcript_cap) already limits the
        # candidate list — this ceiling ensures re-runs never inflate the total count.
        existing_result = (
            get_client()
            .schema("pipeline")
            .table("youtube_video_url_registry")
            .select("video_registry_id", count="exact")
            .eq("url_registry_id", url_registry_id)
            .execute()
        )
        existing_count = existing_result.count or 0
        slots_remaining = max(0, _TRANSCRIPT_CAP_DEFAULT - existing_count)

        new_count = 0
        for v in selection_videos[:slots_remaining]:
            inserted = await upsert_video(
                url_registry_id=url_registry_id,
                channel_id=v["channel_id"],
                yt_video_id=v["yt_video_id"],
                video_url=v["video_url"],
                video_title=v.get("video_title"),
                published_at=v.get("published_at"),
                video_type=v.get("_llm_video_type"),
            )
            if inserted:
                new_count += 1

        # 6. Determine terminal status — zero results is valid, not failure.
        #    On a cache hit no channels were searched, so "all channels failed"
        #    cannot apply; failure is only possible on a real API pass where every
        #    queried channel raised.
        if (not used_cache) and channels and failed_channels == len(channels):
            search_status = "failed"
        elif selection_videos:
            search_status = "success_with_results"
        else:
            search_status = "success_zero"

        # channels_searched reflects what actually happened: channels queried
        # against the API on a miss, 0 on a cache hit (no search units spent).
        channels_searched = 0 if used_cache else channels_hit

        # 7. Close search log
        await close_search_log(
            search_log_id=search_log_id,
            search_status=search_status,
            videos_found=videos_found_total,
            channels_searched=channels_searched,
            error_message=None,
        )

        # 8. Update denormalized fast-access columns on url_registry (only on success)
        if search_status != "failed":
            await update_url_registry_search_denorm(url_registry_id)

        # phone_lifecycle: terminal youtube search status. 'failed' only when every
        # queried channel raised; zero results is a legitimate 'searched'. The
        # later transcripts_ready transition is set by the transcript-fetch stage,
        # not here (this orchestrator only performs search + selection).
        await track_by_url_id(
            url_registry_id, "youtube_status",
            "failed" if search_status == "failed" else "searched",
        )

        return {
            "success": True,
            "search_log_id": search_log_id,
            "videos_found": videos_found_total,
            "new_videos_registered": new_count,
            "channels_searched": channels_searched,
            "used_cache": used_cache,
            "message": search_status,
        }

    except Exception as e:
        if search_log_id is not None:
            await close_search_log(
                search_log_id=search_log_id,
                search_status="failed",
                videos_found=0,
                channels_searched=0,
                error_message=str(e),
            )
        # phone_lifecycle: youtube search crashed. Guard url_registry_id -- it may
        # be None if the anchor lookup itself was what failed.
        if url_registry_id is not None:
            await track_by_url_id(url_registry_id, "youtube_status", "failed")
        return {
            "success": False,
            "search_log_id": search_log_id,
            "videos_found": 0,
            "new_videos_registered": 0,
            "channels_searched": 0,
            "message": str(e),
        }
