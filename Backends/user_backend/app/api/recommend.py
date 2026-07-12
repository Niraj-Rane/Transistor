"""
Task U5.8 — Recommend Endpoint

POST /recommend

Triggers the full recommendation pipeline for a conversation that has
reached ready_to_recommend=True. Validates pre-conditions, runs the
orchestrator, and returns the shortlist.
"""

from __future__ import annotations

import asyncio
import json
import logging

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi import Depends
from pydantic import BaseModel

from app.core.auth_deps import optional_user, user_for_chat
from app.core.limiter import limiter
from app.repositories import analytics_repository, recommendation_repository
from app.repositories import user_activity_repository
from app.services import (
    explanation_service,
    profile_service,
    recommendation_orchestrator,
    relevance_selectors,
    session_service,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["recommend"])

# Fire-and-forget background logging (analytics + user-activity). These writes are
# NOT part of the user-visible response, so awaiting them just adds serialized DB
# latency to every /recommend. We schedule them as tasks and return immediately,
# keeping strong references in a module-level set (with a done-callback that
# discards them) so they aren't garbage-collected mid-flight and the set can't
# grow without bound. Same pattern as the analytics pageview beacon.
_bg_tasks: set[asyncio.Task] = set()


def _fire_and_forget(coro) -> None:
    task = asyncio.create_task(_logged(coro))
    _bg_tasks.add(task)
    task.add_done_callback(_bg_tasks.discard)


async def _logged(coro) -> None:
    """Await a background coro, swallowing errors so a logging failure never
    surfaces or crashes the task."""
    try:
        await coro
    except Exception as exc:  # noqa: BLE001 — best-effort logging
        logger.debug("recommend background logging failed: %s", exc)


class RecommendRequest(BaseModel):
    conversation_id: str


@router.post("/recommend")
@limiter.limit("10/minute")  # U8.2 — most expensive endpoint; lower per-IP limit
async def recommend(
    request: Request,
    body: RecommendRequest,
    user: dict | None = Depends(user_for_chat),
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
) -> JSONResponse:  # request MUST be first — see limiter.py (m25)
    """
    POST /recommend

    Pre-conditions (all return 4xx on failure):
      - Conversation must exist and be active.
      - Conversation phase must be 'recommendation' (set by /turn when ready).
      - A BuyerProfile must exist for the conversation.

    On success:
      - Runs the full 7-step orchestrator (filter → embed → search → rerank → persist).
      - Transitions conversation phase to 'qa'.
      - Returns the shortlist with blended scores.
    """
    # ── 1. Load and validate conversation ────────────────────────────────────
    convo_row = await session_service._load_conversation_row(body.conversation_id)
    if not convo_row:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if convo_row["status"] != "active":
        raise HTTPException(status_code=409, detail="Conversation is no longer active.")
    if not await session_service.resolve_ownership_match(convo_row.get("user_id"), user, x_anon_session):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if convo_row["phase"] != "recommendation":
        raise HTTPException(
            status_code=409,
            detail=(
                f"Conversation is in phase '{convo_row['phase']}', "
                f"not 'recommendation'. Complete the funnel first."
            ),
        )

    # ── 2. Load profile ───────────────────────────────────────────────────────
    profile = await profile_service.load_profile(body.conversation_id)
    if not profile:
        raise HTTPException(status_code=404, detail="Buyer profile not found.")

    # ── 3. Run recommendation orchestrator ────────────────────────────────────
    result = await recommendation_orchestrator.recommend(
        profile=profile,
        conversation_id=body.conversation_id,
    )

    # ── 4. Generate grounded explanations (concurrent, per phone) ─────────────
    shortlist = result.get("shortlist", [])
    recommendation_id = result.get("recommendation_id")

    if shortlist and recommendation_id:
        from app.repositories import phone_read_repository
        shortlist_ids = [p["model_id"] for p in shortlist]
        inferred_map = await asyncio.to_thread(
            phone_read_repository.get_inferred_specs, shortlist_ids
        )
        shortlist = await explanation_service.explain_shortlist(
            shortlist=shortlist,
            profile=profile,
            inferred_map=inferred_map,
            recommendation_id=recommendation_id,
        )
        result = {**result, "shortlist": shortlist}

    # ── 5. Transition to Q&A phase ────────────────────────────────────────────
    await session_service.transition_phase(body.conversation_id, "qa")
    await session_service.touch(body.conversation_id)

    # ── 6. Log analytics (fire-and-forget — off the response path) ───────────
    _fire_and_forget(asyncio.to_thread(
        analytics_repository.log_event,
        "recommend_shown",
        {
            "mode": result.get("mode"),
            "candidate_count": result.get("candidate_count"),
            "shortlist_count": len(result.get("shortlist", [])),
        },
        conversation_id=body.conversation_id,
    ))

    # ── 6b. D5 user activity log — per-user timeline row (recommendation served),
    # tagged with D6 token cost when the orchestrator reported it. Keyed by the
    # conversation owner (works for anonymous and registered alike). Also
    # fire-and-forget so it doesn't add DB latency to the response.
    _fire_and_forget(asyncio.to_thread(
        user_activity_repository.log_activity_tokens,
        "recommendation_served",
        user_id=convo_row.get("user_id"),
        conversation_id=body.conversation_id,
        tokens_in=(result.get("total_tokens") or None),
        model=result.get("embedding_model") or result.get("model"),
        target_label=f"{len(result.get('shortlist', []))} phones · {result.get('mode')}",
        metadata={
            "mode": result.get("mode"),
            "candidate_count": result.get("candidate_count"),
            "shortlist_count": len(result.get("shortlist", [])),
            "recommendation_id": result.get("recommendation_id"),
        },
    ))

    return JSONResponse(result)


# ───────────────────────────────────────────────────────────────────────────
# SSE streaming variant — POST /recommend/stream
# ───────────────────────────────────────────────────────────────────────────

def _sse(event: str, data: dict) -> str:
    """Format a Server-Sent Events frame."""
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


@router.post("/recommend/stream")
@limiter.limit("10/minute")
async def recommend_stream(
    request: Request,
    body: RecommendRequest,
    user: dict | None = Depends(user_for_chat),
    x_anon_session: str | None = Header(default=None, alias="X-Anon-Session"),
):  # request MUST be first (limiter)
    """
    POST /recommend/stream  (Server-Sent Events)

    Same pre-conditions and work as POST /recommend, but streams progress AND the
    per-phone personalised explanation as it is generated, so the UI can render
    the cards immediately and stream each phone's paragraph into the chat.

    Frame contract (in order):
      event: stage         data: {"stage": "applying_filters"}    (repeated per stage)
      event: cards         data: { shortlist:[...with requirement_highlights, no explanation yet],
                                    recommendation_id, mode, candidate_count,
                                    relaxation_note }
      event: explain_start data: {"model_id": 6}                  (per phone, before its deltas)
      event: explain_delta data: {"model_id": 6, "delta": "..."}  (many per phone)
      event: explain_done  data: {"model_id": 6, "text": "...full..."}  (per phone)
      event: done          data: { ...full result with explanations... }
      event: error         data: {"detail": "..."}                (on failure)

    Cards are emitted BEFORE explanations so the right rail can render at once
    while text streams into the chat. Multi-worker safe: all state lives in this
    one request/coroutine.
    """
    # Pre-conditions are validated BEFORE opening the stream so failures surface
    # as normal HTTP errors (not mid-stream), matching the JSON endpoint.
    convo_row = await session_service._load_conversation_row(body.conversation_id)
    if not convo_row:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if convo_row["status"] != "active":
        raise HTTPException(status_code=409, detail="Conversation is no longer active.")
    if not await session_service.resolve_ownership_match(convo_row.get("user_id"), user, x_anon_session):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if convo_row["phase"] != "recommendation":
        raise HTTPException(
            status_code=409,
            detail=(
                f"Conversation is in phase '{convo_row['phase']}', "
                f"not 'recommendation'. Complete the funnel first."
            ),
        )
    profile = await profile_service.load_profile(body.conversation_id)
    if not profile:
        raise HTTPException(status_code=404, detail="Buyer profile not found.")

    async def event_generator():
        try:
            result: dict = {"shortlist": [], "recommendation_id": None, "mode": "cold_start", "candidate_count": 0, "query_string": None}

            # Drive the shared pipeline, surfacing each stage as it begins.
            async for stage, payload in recommendation_orchestrator.recommend_stream(
                profile=profile, conversation_id=body.conversation_id,
            ):
                if stage == "ranked" and payload is not None:
                    result = payload
                else:
                    yield _sse("stage", {"stage": stage})

            shortlist = result.get("shortlist", [])
            recommendation_id = result.get("recommendation_id")

            # No matches: surface the stage, emit empty cards + done, and stop.
            if not (shortlist and recommendation_id):
                yield _sse("stage", {"stage": "generating_response"})
                yield _sse("cards", {
                    "shortlist": [], "recommendation_id": recommendation_id,
                    "mode": result.get("mode"), "candidate_count": result.get("candidate_count"),
                    "relaxation_note": None,
                })
                await session_service.transition_phase(body.conversation_id, "qa")
                await session_service.touch(body.conversation_id)
                yield _sse("done", result)
                return

            yield _sse("stage", {"stage": "generating_response"})

            # ── Grounding fetch (BATCHED across the whole shortlist) ──────────
            # Previously each phone ran its own inference/experience/blob queries
            # (~12–16 round-trips for 4 phones). Now we issue ONE batched query
            # per grounding source for all shortlist_ids at once and group in
            # memory — 4 sources × 1 (experiences costs 2) = a small constant number
            # of round-trips regardless of shortlist size. The three batch calls
            # run concurrently off the event loop.
            from app.repositories import phone_read_repository
            shortlist_ids = [p["model_id"] for p in shortlist]
            category_ids = relevance_selectors.map_priorities_to_categories(profile)

            inferred_map, inf_map, exp_map, blob_map = await asyncio.gather(
                asyncio.to_thread(phone_read_repository.get_inferred_specs, shortlist_ids),
                asyncio.to_thread(relevance_selectors.fetch_inference_entries_batch, shortlist_ids, 6),
                asyncio.to_thread(relevance_selectors.fetch_experience_entries_batch, shortlist_ids, category_ids, 4),
                asyncio.to_thread(relevance_selectors.fetch_spec_blob_sections_batch, shortlist_ids, profile),
            )

            def _ground(phone: dict) -> dict:
                mid = phone["model_id"]
                blob_sections = blob_map.get(mid, {})
                highlights = relevance_selectors.build_requirement_highlights(blob_sections, profile)
                return {
                    "phone": phone,
                    "inferred": inferred_map.get(mid),
                    "inference_entries": inf_map.get(mid, []),
                    "experience_entries": exp_map.get(mid, []),
                    "blob_sections": blob_sections,
                    "highlights": highlights,
                }

            grounded = [_ground(p) for p in shortlist]

            # ── Emit cards immediately (with requirement highlights, no text) ─
            relaxation_note = explanation_service.relaxation_note_for(shortlist, profile)
            cards_shortlist = [
                {**g["phone"], "requirement_highlights": g["highlights"], "explanation": None}
                for g in grounded
            ]
            yield _sse("cards", {
                "shortlist": cards_shortlist,
                "recommendation_id": recommendation_id,
                "mode": result.get("mode"),
                "candidate_count": result.get("candidate_count"),
                "relaxation_note": relaxation_note,
            })

            # ── Stream each phone's explanation, in shortlist order ───────────
            explanations: dict[int, str] = {}
            for g in grounded:
                mid = g["phone"]["model_id"]
                yield _sse("explain_start", {"model_id": mid})
                buf: list[str] = []
                async for delta in explanation_service.stream_explanation(
                    phone=g["phone"], profile=profile, inferred=g["inferred"],
                    inference_entries=g["inference_entries"],
                    experience_entries=g["experience_entries"],
                    blob_sections=g["blob_sections"],
                ):
                    buf.append(delta)
                    yield _sse("explain_delta", {"model_id": mid, "delta": delta})
                full = "".join(buf).strip()
                explanations[mid] = full
                yield _sse("explain_done", {"model_id": mid, "text": full})

            # ── Persist explanations + highlights to the recommendation row ───
            final_shortlist = [
                {**g["phone"],
                 "requirement_highlights": g["highlights"],
                 "explanation": explanations.get(g["phone"]["model_id"], "")}
                for g in grounded
            ]
            if relaxation_note:
                for item in final_shortlist:
                    item["relaxation_note"] = relaxation_note
            await asyncio.to_thread(
                recommendation_repository.update_shortlist_with_explanations,
                recommendation_id, final_shortlist,
            )
            result = {**result, "shortlist": final_shortlist}

            # Transition to Q&A + analytics (same side effects as JSON endpoint).
            await session_service.transition_phase(body.conversation_id, "qa")
            await session_service.touch(body.conversation_id)
            # Analytics + user-activity are fire-and-forget so the terminal `done`
            # frame flushes without waiting on two DB writes.
            _fire_and_forget(asyncio.to_thread(
                analytics_repository.log_event,
                "recommend_shown",
                {
                    "mode": result.get("mode"),
                    "candidate_count": result.get("candidate_count"),
                    "shortlist_count": len(result.get("shortlist", [])),
                    "streamed": True,
                },
                conversation_id=body.conversation_id,
            ))

            # D5 user activity log (streamed path) — same per-user row + D6 tokens.
            _fire_and_forget(asyncio.to_thread(
                user_activity_repository.log_activity_tokens,
                "recommendation_served",
                user_id=convo_row.get("user_id"),
                conversation_id=body.conversation_id,
                tokens_in=(result.get("total_tokens") or None),
                model=result.get("embedding_model") or result.get("model"),
                target_label=f"{len(result.get('shortlist', []))} phones · {result.get('mode')}",
                metadata={
                    "mode": result.get("mode"),
                    "candidate_count": result.get("candidate_count"),
                    "shortlist_count": len(result.get("shortlist", [])),
                    "recommendation_id": result.get("recommendation_id"),
                    "streamed": True,
                },
            ))

            yield _sse("done", result)

        except Exception as exc:  # noqa: BLE001 — surface as an SSE error frame
            logger.exception("recommend_stream failed for conversation=%s", body.conversation_id)
            yield _sse("error", {"detail": str(exc)})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",  # disable proxy buffering so frames flush live
        },
    )
