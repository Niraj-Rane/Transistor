-- =====================================================================
-- Migration 77 - pipeline.youtube_search_cache_raw  (A1 Table 1)
-- Status: APPLIED (077_youtube_search_cache_raw).
-- =====================================================================
-- PURPOSE
--   Raw, UNFILTERED search.list output. One row per (phone, video). This is
--   the cache boundary that makes re-triggers free: search.list bills to its
--   own dedicated ~100-call/day bucket (per the June 2026 quota split), and a
--   re-trigger that reads from here spends ZERO of it.
--
--   Written ONLY on a real API call: the very first search for a phone, or an
--   explicit force_refresh. Normal re-triggers (a false positive handled by the
--   candidate exclude flag, or an accidental re-click) read this table and skip
--   all ~16 search.list calls entirely.
--
-- MERGE SEMANTICS
--   force_refresh does NOT replace. It unions new video ids in via the
--   (url_registry_id, yt_video_id) unique constraint + ON CONFLICT. So when a
--   long-term review is published months later and you force_refresh, the new
--   video is added while the launch-window videos you already validated stay.
--   last_seen_at is bumped on a re-observe so you can tell fresh from stale.
--
-- channel_id is stored because selection needs per-channel round-robin, and the
-- raw dump is the only place that knows which channel surfaced which video.
-- =====================================================================

CREATE TABLE IF NOT EXISTS pipeline.youtube_search_cache_raw (
    cache_id         bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    url_registry_id  integer      NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    channel_id       integer      NOT NULL REFERENCES pipeline.youtube_channels(channel_id) ON DELETE CASCADE,
    yt_video_id      text         NOT NULL,
    video_url        text         NOT NULL,
    video_title      text,
    published_at     timestamptz,
    first_seen_at    timestamptz  NOT NULL DEFAULT now(),
    last_seen_at     timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT uq_search_cache_raw_phone_video UNIQUE (url_registry_id, yt_video_id)
);

CREATE INDEX IF NOT EXISTS idx_search_cache_raw_phone
    ON pipeline.youtube_search_cache_raw (url_registry_id);

CREATE INDEX IF NOT EXISTS idx_search_cache_raw_phone_channel
    ON pipeline.youtube_search_cache_raw (url_registry_id, channel_id);

COMMENT ON TABLE pipeline.youtube_search_cache_raw IS
    'A1 Table 1: raw unfiltered search.list output, one row per (phone, video). '
    'Populated only on a real API call (first search or force_refresh). Re-triggers '
    'read from here instead of spending the 100-unit-bucket search.list call. '
    'Merge semantics: force_refresh unions new video ids in via ON CONFLICT, so a '
    'later long-term-review refresh adds videos without discarding launch-window ones.';
