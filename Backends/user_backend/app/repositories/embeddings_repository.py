"""
Task U4.2 — Embeddings Repository

READ-ONLY access to the embeddings schema.
Uses the existing `embeddings.search_phones_by_vector` Postgres RPC for KNN search.
"""

from __future__ import annotations

import logging
import statistics

from app.core.config import KNN_PROBES, KNN_SIMILARITY_FLOOR
from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def get_embedded_model_ids(model_ids: list[int]) -> set[int]:
    if not model_ids:
        return set()
    result = get_client().schema("embeddings").table("phone_embeddings").select("model_id").in_("model_id", model_ids).execute()
    embedded = {row["model_id"] for row in result.data}
    logger.debug("get_embedded_model_ids: %d / %d have embeddings", len(embedded), len(model_ids))
    return embedded


def knn_within(
    query_vector: list[float],
    candidate_ids: list[int],
    limit: int = 20,
    probes: int = KNN_PROBES,
    similarity_floor: float | None = None,
) -> list[tuple[int, float]]:
    """
    Run KNN cosine-similarity search within a pre-filtered candidate set, then
    apply the FOV similarity floor with a starvation guard.

    Two independent gates (see config.KNN_SIMILARITY_FLOOR):
      - K (limit)         : how MANY to return (count cap) — the RPC's result_limit.
      - similarity_floor  : how RELEVANT they must be (quality gate). Candidates
                            below the floor are removed, not just ranked lower.

    Starvation guard: if the floor would leave fewer than `limit` results, the
    floor is dropped FOR THIS QUERY and the nearest `limit` returned anyway, with
    a warning logged (a steady stream of these warnings means the floor is set
    too high). So the floor can only improve results, never empty them.

    Args:
        query_vector:  L2-normalized 768-dim embedding of the query string.
        candidate_ids: model_ids to search within (hard-filter already applied).
        limit:         Max results to return (K).
        probes:        IVFFlat probe count.
        similarity_floor: override the configured floor for this call (else config).
    """
    if not candidate_ids:
        return []
    result = (
        get_client()
        .schema("embeddings")
        .rpc(
            "search_phones_by_vector",
            {"query_vector": query_vector, "candidate_ids": candidate_ids, "probes": probes, "result_limit": limit},
        )
        .execute()
    )
    rows = result.data or []
    ranked = [(row["model_id"], float(row["similarity"])) for row in rows]

    # Calibration logging: the distribution of returned cosines. This is the data
    # used to pick a real KNN_SIMILARITY_FLOOR once the catalog is populated.
    if ranked:
        sims = [s for _, s in ranked]
        logger.info(
            "knn_within: %d candidates → %d ranked | cosine min=%.4f median=%.4f max=%.4f",
            len(candidate_ids), len(ranked),
            min(sims), statistics.median(sims), max(sims),
        )
    else:
        logger.info("knn_within: %d candidates → 0 ranked", len(candidate_ids))
        return []

    return apply_similarity_floor(ranked, limit, similarity_floor)


def apply_similarity_floor(
    ranked: list[tuple[int, float]],
    limit: int,
    similarity_floor: float | None = None,
) -> list[tuple[int, float]]:
    """Apply the FOV similarity floor (with starvation guard) + K cap to an
    already-ranked (model_id, similarity) list.

    Split out of knn_within so callers that obtain the ranked list another way
    (e.g. semantic_search, which now runs ONE KNN pass over all candidates and
    reuses its result for both the embedded/non-embedded split AND the final
    trim) can apply the exact same floor logic without a second DB call.
    """
    if not ranked:
        return []

    floor = KNN_SIMILARITY_FLOOR if similarity_floor is None else similarity_floor
    if floor <= 0.0:
        return ranked[:limit]  # floor OFF — pure rank+cap (defensive cap)

    above = [(mid, s) for mid, s in ranked if s >= floor]
    if len(above) >= limit:
        # Healthy case: FOV had more than K — the floor removed stale tail.
        logger.info("apply_similarity_floor: floor=%.3f kept %d/%d (FOV healthy)", floor, len(above), len(ranked))
        return above[:limit]
    if above:
        # FOV thinner than K but non-empty: return what's above the floor.
        logger.info("apply_similarity_floor: floor=%.3f kept %d (< K=%d, FOV thin)", floor, len(above), limit)
        return above
    # Starvation: floor removed everything — drop it for this query, return nearest K.
    logger.warning(
        "apply_similarity_floor: floor=%.3f starved the query (0 above floor, top=%.4f) — "
        "falling back to nearest %d. Floor may be set too high.",
        floor, ranked[0][1], limit,
    )
    return ranked[:limit]
