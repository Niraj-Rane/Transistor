"""
Task U4.4 — Vector Search Service

embed_query: converts a query string → 768-dim L2-normalized float vector.
semantic_search: embeds the query, runs KNN within candidates, splits results.

Embedding conventions (CRITICAL):
  - Model:          gemini-embedding-2-preview (from GEMINI_EMBEDDING_MODEL;
                    MUST match the admin backend that wrote phone_embeddings)
  - Dimensionality: 768 (NOT 3072 — must pass output_dimensionality=768)
  - Task type:      RETRIEVAL_QUERY (asymmetric pair with the document side's
                    RETRIEVAL_DOCUMENT; the enum still works on -2)
  - L2-normalize:   gemini-embedding-2 already auto-normalizes 768-dim output,
                    so _l2_normalize is now a defensive no-op (kept so a swap
                    back to -001, which does NOT auto-normalize, stays correct)
"""

from __future__ import annotations

import asyncio
import logging
import math

from google.genai import types as gtypes

from app.core.config import GEMINI_EMBEDDING_MODEL
from app.repositories import embeddings_repository
from app.services.gemini_client import get_gemini_client

logger = logging.getLogger(__name__)

EMBEDDING_DIM = 768


async def embed_query(text: str) -> list[float]:
    def _call_embedding_api() -> list[float]:
        # Reuse the module-level singleton — avoids creating a new SDK client
        # on every /recommend call. (m16)
        client = get_gemini_client()
        response = client.models.embed_content(
            model=GEMINI_EMBEDDING_MODEL,
            contents=text,
            config=gtypes.EmbedContentConfig(
                output_dimensionality=EMBEDDING_DIM,
                task_type="RETRIEVAL_QUERY",
            ),
        )
        return list(response.embeddings[0].values)

    vec = await asyncio.to_thread(_call_embedding_api)

    if len(vec) != EMBEDDING_DIM:
        raise RuntimeError(f"embed_query: expected {EMBEDDING_DIM}-dim vector, got {len(vec)}-dim.")

    normalized = _l2_normalize(vec)
    logger.debug("embed_query: text=%r | dim=%d", text[:60], len(normalized))
    return normalized


def _l2_normalize(vec: list[float]) -> list[float]:
    mag = math.sqrt(sum(v * v for v in vec))
    if mag < 1e-10:
        logger.warning("embed_query: near-zero magnitude vector returned from API")
        return vec
    return [v / mag for v in vec]


async def semantic_search(
    query_string: str,
    candidate_ids: list[int],
    limit: int = 20,
) -> tuple[list[tuple[int, float]], list[int]]:
    if not candidate_ids:
        return [], []

    # Previously this did an extra round-trip (get_embedded_model_ids) to split
    # candidates into embedded/non-embedded BEFORE the KNN RPC. That pre-query is
    # redundant: the KNN RPC (search_phones_by_vector) only returns candidates
    # that actually have an embedding row, so the set it returns IS the embedded
    # set. We call it ONCE over ALL candidate_ids with result_limit = the full
    # candidate count (so no embedded candidate is truncated away and
    # mis-classified as non-embedded), derive non_embedded as the candidates the
    # RPC didn't return, then trim the ranked list to `limit`. One round-trip
    # instead of two, and the cold-start split stays exact.
    query_vector = await embed_query(query_string)
    ranked_all = await asyncio.to_thread(
        embeddings_repository.knn_within,
        query_vector,
        candidate_ids,
        len(candidate_ids),          # result_limit = full pool → no embedded id lost
        similarity_floor=0.0,        # don't let the FOV floor hide embedded ids from the split
    )
    embedded_ids = {mid for mid, _ in ranked_all}
    non_embedded = [mid for mid in candidate_ids if mid not in embedded_ids]

    logger.info(
        "semantic_search: %d candidates | %d embedded | %d non-embedded",
        len(candidate_ids), len(embedded_ids), len(non_embedded),
    )

    if not embedded_ids:
        return [], non_embedded

    # Apply the configured FOV similarity floor + K cap now, on the already-ranked
    # embedded set, without another DB call.
    ranked = embeddings_repository.apply_similarity_floor(ranked_all, limit)
    return ranked, non_embedded
