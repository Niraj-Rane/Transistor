-- =====================================================================
-- Migration 78 - pipeline.youtube_candidate_pool  (A1 Table 2)
-- Status: APPLIED (078_youtube_candidate_pool).
-- =====================================================================
-- PURPOSE
--   The relevance-filter survivors: what Stage 1 (presence) + Stage 2 (LLM)
--   judged actually relevant, out of the raw cache (Table 1). ~20-30% of raw
--   rows survive here. This is the pool that feeds transcript selection.
--
--   Storing the survivors (rather than throwing them away as the old pipeline
--   did) is what enables two things:
--     1. The exclude flag (below) as the ban-button replacement.
--     2. A future re-filter with a better LLM prompt, re-run over Table 1 with
--        zero new search.list spend.
--
-- LLM VERDICTS
--   llm_video_type / llm_signal_strength / llm_confidence are carried from
--   Stage 2 so the downstream mining-cap round-robin can rank candidates
--   (channel + published_at diversity, signal-strength tie-break) WITHOUT
--   re-invoking the LLM.
--
-- EXCLUDE FLAG (replaces the ban button)
--   The old ban button existed only because the pipeline discarded the
--   candidate pool, so the sole way to replace a false positive was another
--   ~1600-unit search.list run. With the pool persisted, a false positive is
--   just excluded here and the next-best candidate is promoted from the same
--   pool -- zero API calls. exclude is per-phone and local; an excluded
--   candidate is never re-promoted by selection. excluded_at/exclude_reason
--   are audit only.
-- =====================================================================

CREATE TABLE IF NOT EXISTS pipeline.youtube_candidate_pool (
    candidate_id      bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    url_registry_id   integer      NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    channel_id        integer      NOT NULL REFERENCES pipeline.youtube_channels(channel_id) ON DELETE CASCADE,
    yt_video_id       text         NOT NULL,
    video_url         text         NOT NULL,
    video_title       text,
    published_at      timestamptz,

    -- LLM Stage 2 verdicts, carried from the relevance filter so the downstream
    -- mining-cap round-robin can rank without re-running the LLM.
    llm_video_type       text,
    llm_signal_strength  text,
    llm_confidence       text,

    -- Ban-button replacement. An excluded candidate is skipped by selection and
    -- never re-promoted, without any search.list re-call. Per-phone and local.
    exclude           boolean      NOT NULL DEFAULT false,
    exclude_reason    text,
    excluded_at       timestamptz,

    first_seen_at     timestamptz  NOT NULL DEFAULT now(),
    updated_at        timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT uq_candidate_pool_phone_video UNIQUE (url_registry_id, yt_video_id)
);

CREATE INDEX IF NOT EXISTS idx_candidate_pool_phone
    ON pipeline.youtube_candidate_pool (url_registry_id);

-- Partial index: selection almost always queries the non-excluded rows.
CREATE INDEX IF NOT EXISTS idx_candidate_pool_phone_active
    ON pipeline.youtube_candidate_pool (url_registry_id) WHERE exclude = false;

COMMENT ON TABLE pipeline.youtube_candidate_pool IS
    'A1 Table 2: relevance-filter survivors (Stage 1 + 2), the pool feeding '
    'transcript selection. Carries LLM verdicts for downstream ranking. The '
    'exclude flag replaces the ban button: a false positive is excluded here and '
    'the next-best candidate is promoted, with zero search.list re-calls.';
