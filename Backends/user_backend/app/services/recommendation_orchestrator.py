"""
Task U5.5 — Recommendation Orchestrator

Full recommend() pipeline:
  1. Hard filter       → candidate model_ids (budget band/precise + brand +
                         storage + longevity + iOS gate)
  2. Query compose     → natural-language query string (LLM, with static fallback;
                         folds all use_cases + embedding-channel extra_preferences)
  3. Semantic search   → (ranked_embedded, non_embedded) split
  4. Cold-start rank   → score non-embedded phones deterministically
  5. Fetch data        → phone_cards + inferred_specs (concurrent)
  6. Rerank            → 4-way blend (weights C) × bounded soft-signal nudge,
                         two-peak recency × support × sale-season, trim to top 3-4
  7. Persist           → user.recommendation_results row

Invariant: the LLM is only used for query_compose (step 2).

Two entry points share ONE implementation (_run_pipeline):
  - recommend()         → awaits the whole pipeline, returns the result dict.
                          Used by the Q&A new_search path and any non-streaming caller.
  - recommend_stream()  → async generator yielding (stage, payload) tuples for SSE.
                          Stages: applying_filters → fetching_data → finding_matches
                          → reranking → getting_specs, then a final ('ranked', result).
                          (The 'generating_response' stage + final 'done' are emitted
                          by the SSE endpoint, which owns explanation generation.)

The stage names are the SSE contract consumed by the frontend progress tracker.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator

from app.core.models import BuyerProfile
from app.repositories import phone_read_repository, recommendation_repository
from app.services import (
    cold_start_ranker,
    hard_filter_service,
    query_composer,
    reranker,
    vector_search_service,
)

logger = logging.getLogger(__name__)


async def _run_pipeline(
    profile: BuyerProfile,
    conversation_id: str,
    top_n: int = 4,
):
    """
    Shared pipeline as an async generator. Yields (stage_name, None) immediately
    BEFORE each heavy step so a streaming consumer can surface the active stage,
    and finally yields ("ranked", result_dict). Stage names are the SSE contract:
    applying_filters → fetching_data → finding_matches → getting_specs → reranking
    → ranked (terminal).

    C3c/C3d — result cache + soft-lock. The expensive middle (query compose →
    embedding search → rerank, i.e. two Gemini calls) is a pure function of the
    profile, so it is cached under a profile-hash key. On a cache HIT we skip the
    Gemini/embedding work entirely and only persist a fresh per-conversation
    recommendation row from the cached shortlist. On a MISS, a Redis soft-lock
    ensures that a BURST of identical profiles has exactly one runner compute
    while the rest wait briefly and reuse its result — collapsing N identical
    Gemini calls to one. All of this fails open: with Redis down, every call
    computes normally (correctness preserved, dedupe lost).
    """
    import uuid as _uuid
    from app.services import reco_cache

    cache_key = reco_cache.profile_cache_key(profile)

    # ── Fast path: cached computation for this exact profile ──────────────────
    cached = await reco_cache.get_cached(cache_key)
    if cached is not None:
        async for item in _emit_from_computation(cached, profile, conversation_id):
            yield item
        return

    # ── Miss: try to become the single computing runner (soft-lock) ───────────
    holder_id = _uuid.uuid4().hex
    is_winner = await reco_cache.acquire_soft_lock(cache_key, holder_id)
    if not is_winner:
        # Someone else is computing this identical profile right now. Wait briefly
        # for their result instead of firing duplicate Gemini calls.
        waited = await reco_cache.wait_for_result(cache_key)
        if waited is not None:
            async for item in _emit_from_computation(waited, profile, conversation_id):
                yield item
            return
        # Winner was too slow / crashed — fall through and compute ourselves.

    try:
        yield ("applying_filters", None)
        # Variant-aware hard filter with graceful constraint relaxation. Pool floor =
        # top_n*5 (matches the KNN cap) so the embedding stage gets a healthy pool.
        by_phone, relaxations = await asyncio.to_thread(
            hard_filter_service.resolve_candidates, profile, top_n * 5,
        )
        candidate_ids = list(by_phone.keys())
        # Per-phone variant block (cheapest-qualifying primary + all qualifying variants + note).
        variant_blocks = {
            mid: hard_filter_service.select_qualifying_variants(variants)
            for mid, variants in by_phone.items()
        }
        logger.info(
            "recommend: conversation=%s | candidates=%d | relaxations=%s",
            conversation_id, len(candidate_ids), relaxations,
        )

        if not candidate_ids:
            yield ("fetching_data", None)
            yield ("finding_matches", None)
            yield ("getting_specs", None)
            yield ("reranking", None)
            yield ("ranked", _empty_result(conversation_id, profile, relaxations))
            return

        yield ("fetching_data", None)
        # ── Step 2: Compose query ─────────────────────────────────────────────────
        query_string, q_tokens_in, q_tokens_out = await query_composer.compose_query(profile)

        # ── Step 3 + 4: Semantic search ───────────────────────────────────────────
        yield ("finding_matches", None)
        ranked_embedded, non_embedded = await vector_search_service.semantic_search(
            query_string=query_string, candidate_ids=candidate_ids, limit=top_n * 5,
        )
        mode = "cold_start" if not ranked_embedded else "semantic"

        # ── Step 5: Fetch phone data (concurrent) ─────────────────────────────────
        yield ("getting_specs", None)
        all_model_ids = [mid for mid, _ in ranked_embedded] + non_embedded[:top_n * 3]

        phone_cards_list, inferred_map = await asyncio.gather(
            phone_read_repository.get_phone_cards(all_model_ids),
            asyncio.to_thread(phone_read_repository.get_inferred_specs, all_model_ids),
        )
        phone_cards_map = {c["model_id"]: c for c in phone_cards_list}

        cold_ranked: list[tuple[int, float]] = []
        if non_embedded:
            cold_ranked = await cold_start_ranker.cold_start_rank(
                model_ids=non_embedded[:top_n * 3], budget_max=profile.budget_max,
                phone_rows=phone_cards_map, limit=top_n * 2,
                budget_is_precise=bool((profile.extra_preferences or {}).get("budget_is_precise", False)),
            )

        # ── Step 6: Rerank ────────────────────────────────────────────────────────
        yield ("reranking", None)
        shortlist = reranker.rerank(
            ranked_embedded=ranked_embedded, cold_ranked=cold_ranked,
            profile=profile, phone_cards=phone_cards_map, inferred=inferred_map, top_n=top_n,
            variant_blocks=variant_blocks, relaxations=relaxations or None,
        )

        compact_grounding = _build_compact_grounding(shortlist, inferred_map)

        # ── Cache the pure computation (not the per-conversation row) ─────────────
        computation = {
            "mode": mode,
            "query_string": query_string,
            "candidate_count": len(candidate_ids),
            "shortlist": shortlist,
            "compact_grounding": compact_grounding,
            "total_tokens": q_tokens_in + q_tokens_out,
            "relaxations": relaxations or None,
        }
        await reco_cache.set_cached(cache_key, computation)

        # ── Step 7: Persist a fresh per-conversation recommendation row ───────────
        result = await _persist_recommendation(computation, profile, conversation_id)
        logger.info("recommend: mode=%s | shortlist=%d phones | reco_id=%s",
                    mode, len(shortlist), result["recommendation_id"])
        yield ("ranked", result)
    finally:
        # Release the soft-lock if we held it, so the NEXT distinct-but-later
        # burst can recompute once the TTL-cached result eventually expires.
        if is_winner:
            await reco_cache.release_soft_lock(cache_key, holder_id)


async def _emit_from_computation(computation: dict, profile: BuyerProfile, conversation_id: str):
    """
    Replay the SSE stage contract for a CACHED computation (so the streaming UI
    behaves identically to a fresh run), then persist a fresh per-conversation
    recommendation row from the cached shortlist and yield the terminal result.

    An empty cached shortlist still persists nothing new beyond the empty-result
    shape — but a genuinely empty result is not cached (see _run_pipeline), so in
    practice `computation` here always carries a real shortlist.
    """
    # Replay stages fast (no work behind them) so the frontend progress tracker
    # sees the same sequence it expects.
    for stage in ("applying_filters", "fetching_data", "finding_matches", "getting_specs", "reranking"):
        yield (stage, None)
    result = await _persist_recommendation(computation, profile, conversation_id)
    yield ("ranked", result)


async def _persist_recommendation(computation: dict, profile: BuyerProfile, conversation_id: str) -> dict:
    """
    Write ONE user.recommendation_results row from a computation (fresh or cached)
    and return the terminal result dict. This is intentionally OUTSIDE the cache:
    every conversation gets its own recommendation_id, ownership, and Q&A handoff,
    even when the underlying shortlist was reused.
    """
    reco_row = await asyncio.to_thread(
        recommendation_repository.create_recommendation,
        conversation_id=conversation_id,
        profile_snapshot=profile.model_dump(),
        mode=computation["mode"],
        query_string=computation.get("query_string"),
        candidate_count=computation.get("candidate_count", 0),
        shortlist=computation["shortlist"],
        compact_grounding=computation.get("compact_grounding") or {},
        total_tokens=computation.get("total_tokens", 0),
    )
    return {
        "recommendation_id": reco_row["recommendation_id"],
        "mode": computation["mode"],
        "query_string": computation.get("query_string"),
        "candidate_count": computation.get("candidate_count", 0),
        "shortlist": computation["shortlist"],
        "relaxations": computation.get("relaxations") or None,
    }


async def recommend(
    profile: BuyerProfile,
    conversation_id: str,
    top_n: int = 4,
) -> dict:
    """
    Non-streaming entry point. Drains the shared pipeline generator and returns
    the terminal result dict. Used by the Q&A new_search path and any caller that
    just wants the final shortlist.
    """
    result: dict = _empty_result(conversation_id, profile)
    async for stage, payload in _run_pipeline(profile, conversation_id, top_n):
        if stage == "ranked" and payload is not None:
            result = payload
    return result


async def recommend_stream(
    profile: BuyerProfile,
    conversation_id: str,
    top_n: int = 4,
):
    """
    Streaming entry point for SSE. Yields each (stage, payload) tuple from the
    shared pipeline as it happens. The SSE endpoint converts these to SSE frames,
    runs explanation generation as the 'generating_response' stage, and emits the
    final 'done' frame itself.
    """
    async for item in _run_pipeline(profile, conversation_id, top_n):
        yield item


def _empty_result(conversation_id: str, profile: BuyerProfile, relaxations: dict | None = None) -> dict:
    logger.warning("recommend: no candidates after hard filter (even relaxed) for conversation=%s", conversation_id)
    return {"recommendation_id": None, "mode": "cold_start", "query_string": None, "candidate_count": 0, "shortlist": [], "relaxations": relaxations or None}


def _build_compact_grounding(shortlist: list[dict], inferred_map: dict[int, dict]) -> dict:
    grounding: dict[str, dict] = {}
    for item in shortlist:
        mid = item["model_id"]
        inf = inferred_map.get(mid, {})
        grounding[str(mid)] = {
            "model_name": item.get("model_name"), "brand_name": item.get("brand_name"),
            "launch_price": item.get("launch_price"), "blended_score": item.get("blended_score"),
            "chipset_tier": inf.get("chipset_tier"), "gaming_tier": inf.get("gaming_tier_in_segment"),
            "endurance_tier": inf.get("endurance_tier_in_segment"), "camera_hw": inf.get("main_camera_hw"),
            "panel_class": inf.get("panel_class"), "os_update_years": inf.get("os_update_years"),
            "strengths": inf.get("strengths"), "compromises": inf.get("compromises"),
            "value_verdict": inf.get("value_verdict"),
        }
    return grounding
