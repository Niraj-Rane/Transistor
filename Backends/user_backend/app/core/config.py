"""
Task U0.2 — Config Loader

Loads environment variables from .env via python-dotenv.
Exposes all connection keys and engine tunables as module-level constants.
Never prints secret values. validate_config() is called at startup lifespan.

Tunables (all have defaults; override in .env):
  SIGNAL_THRESHOLD        — minimum signal score before recommending (default 60)
  BUDGET_HEADROOM         — fraction above budget_max that still shows a phone (default 0.15)
  QA_SOFT_CAP             — post-reco turn count at which a \"winding down\" notice is attached
  QA_HARD_CAP             — post-reco turn count at which a forced new conversation is triggered
  FUNNEL_MAX_QUESTIONS    — max structured questions before the funnel stops regardless of score
  DAILY_LLM_CALL_CAP      — global daily Gemini call limit across all sessions
  MESSAGE_MAX_LEN         — hard character limit on any user-supplied text field
  REPHRASE_ENABLED        — feature flag: if False, base_text is returned unchanged
"""

import json
import logging
import os

from dotenv import load_dotenv

logger = logging.getLogger(__name__)

# Load .env from the project root (one level up from user_backend/)
load_dotenv()

# ── Connection keys ──────────────────────────────────────────────────────────

SUPABASE_URL: str = os.environ.get("SUPABASE_URL", "")

# The key bound to the user_backend_rw role — NOT the service_role key.
# This role can read mobile_specs/pipeline/embeddings and read-write user schema only.
SUPABASE_USER_BACKEND_KEY: str = os.environ.get("SUPABASE_USER_BACKEND_KEY", "")

GEMINI_API_KEY: str = os.environ.get("GEMINI_API_KEY", "")

# Optional — if not set, DB-backed rate_limit_counters table is used instead.
REDIS_URL: str = os.environ.get("REDIS_URL", "")
# Socket + operation timeout (seconds) for Redis calls. Short so a slow/unreachable
# Redis fails fast and the user path degrades to fail-open rather than hanging.
REDIS_TIMEOUT_SECONDS: float = float(os.environ.get("REDIS_TIMEOUT_SECONDS", "2.0"))

# ── Auth (Supabase Auth) ──────────────────────────────────────────────────────
# The backend VERIFIES Supabase-issued JWTs; it never mints them. Tokens are
# obtained by the browser via supabase-js and sent as `Authorization: Bearer`.
#
# Verification prefers asymmetric (JWKS) signing: we fetch the project's public
# keys and verify the token signature against them. If SUPABASE_JWT_SECRET is set
# (older HS256 projects) we fall back to symmetric verification with that secret.
SUPABASE_JWKS_URL: str = os.environ.get("SUPABASE_JWKS_URL", "") or (
    f"{SUPABASE_URL}/auth/v1/.well-known/jwks.json" if SUPABASE_URL else ""
)
SUPABASE_JWT_SECRET: str = os.environ.get("SUPABASE_JWT_SECRET", "")
SUPABASE_JWT_AUD: str = os.environ.get("SUPABASE_JWT_AUD", "authenticated")

# Whether the chat funnel entry points (/conversation/start, /conversation/turn,
# /conversation/qa, /recommend, /recommend/stream) REQUIRE a logged-in user.
#   True  -> anonymous callers get 401 on those routes (global login wall).
#   False -> anonymous callers are allowed, bounded by per-mode usage gates +
#            rate limits (current product behaviour: Fast/Standard-anon open,
#            Thinking still login-gated by mode_usage_service).
# Browse, search, and compare always stay open to anonymous users regardless of
# this flag. Enforced via auth_deps.user_for_chat, which every funnel entry
# point depends on. Default False preserves the anonymous-allowed funnel; set to
# True to wall the whole funnel behind login.
AUTH_REQUIRED_FOR_CHAT: bool = os.environ.get("AUTH_REQUIRED_FOR_CHAT", "false").lower() == "true"

# The origin(s) the user frontend is served from (locked in CORS). Accepts a
# single origin or a comma-separated list (for staging + prod, e.g.
# "https://transistor.co.in,https://staging.transistor.co.in"). Whitespace around
# entries is trimmed; empties are dropped.
FRONTEND_ORIGIN: str = os.environ.get("FRONTEND_ORIGIN", "http://localhost:3001")
FRONTEND_ORIGINS: list[str] = [
    o.strip() for o in FRONTEND_ORIGIN.split(",") if o.strip()
]

# ── Model names ───────────────────────────────────────────────────────────────

# Primary reasoning model — parse, ack, compose, explain, Q&A
GEMINI_REASONING_MODEL: str = os.environ.get(
    "GEMINI_REASONING_MODEL", "gemini-2.5-flash"
)

# Cheap classifier — domain pre-check, Q&A routing
GEMINI_FLASH_LITE_MODEL: str = os.environ.get(
    "GEMINI_FLASH_LITE_MODEL", "gemini-2.5-flash-lite"
)

# ── Recommendation-engine models ──────────────────────────────────────────────
# The recommendation engine (query composition + per-phone explanations) runs on
# its OWN model pair, decoupled from the conversation funnel's GEMINI_REASONING_MODEL.
# This lets the reco path use a cheaper/faster tier and, critically, fail over to a
# second model on 503/transient errors instead of stalling on retries against a
# single congested endpoint (see gemini_client fallback_model support).
#
# Primary: gemini-2.5-flash-lite (low latency, low cost).
# Fallback: gemini-3.1-flash-lite — GA model that matches 2.5-flash quality at a
#   lighter tier, used only when the primary returns a retryable error. (NOT the
#   deprecated -preview string, which Google shut down May 2026.)
GEMINI_RECO_MODEL: str = os.environ.get(
    "GEMINI_RECO_MODEL", "gemini-2.5-flash-lite"
)
GEMINI_RECO_FALLBACK_MODEL: str = os.environ.get(
    "GEMINI_RECO_FALLBACK_MODEL", "gemini-3.1-flash-lite"
)

# Embedding model — MUST match the model used to write phone_embeddings rows
# (admin backend EMBEDDING_MODEL). Migrated gemini-embedding-001 ->
# gemini-embedding-2-preview (Jun 2026) for the 8192-token window. The two
# embedding spaces are INCOMPATIBLE, so this MUST stay in lockstep with the
# admin side — a query embedded with -001 against -2 document vectors yields
# meaningless cosine scores. Task type stays RETRIEVAL_QUERY (asymmetric pair
# with the admin's RETRIEVAL_DOCUMENT); the enum still works on -2.
GEMINI_EMBEDDING_MODEL: str = os.environ.get(
    "GEMINI_EMBEDDING_MODEL", "gemini-embedding-2-preview"
)

# ── Engine tunables ───────────────────────────────────────────────────────────

# Minimum signal score (0–100) before the funnel offers recommendations.
SIGNAL_THRESHOLD: int = int(os.environ.get("SIGNAL_THRESHOLD", "80"))

# Fraction above budget_max that a phone's price may be and still be shown.
# e.g. 0.15 → a ₹50k ceiling allows phones up to ₹57,500.
BUDGET_HEADROOM: float = float(os.environ.get("BUDGET_HEADROOM", "0.15"))

# Phase 3 Q&A turn caps (deterministic — never ask the LLM how long it's been).
QA_SOFT_CAP: int = int(os.environ.get("QA_SOFT_CAP", "6"))
QA_HARD_CAP: int = int(os.environ.get("QA_HARD_CAP", "10"))

# Maximum structured questions the funnel will ask before stopping
# regardless of signal score. Must exceed FUNNEL_MIN_QUESTIONS.
FUNNEL_MAX_QUESTIONS: int = int(os.environ.get("FUNNEL_MAX_QUESTIONS", "13"))

# Minimum structured questions the funnel MUST ask before it is allowed to
# stop on signal score. Raised to 12 so the funnel always builds a rich profile
# (hard filters + most soft/embedding questions) before recommending, even when
# a rich open query pushes the signal score past the threshold early.
FUNNEL_MIN_QUESTIONS: int = int(os.environ.get("FUNNEL_MIN_QUESTIONS", "12"))

# ── Mode system (Fast / Standard / Thinking) ─────────────────────────────────
# Standard mode's own question floor/ceiling (Thinking reuses FUNNEL_MIN/MAX_QUESTIONS
# above unchanged — it IS the original deep funnel, just gated + renamed).
STANDARD_MIN_QUESTIONS: int = int(os.environ.get("STANDARD_MIN_QUESTIONS", "5"))
STANDARD_MAX_QUESTIONS: int = int(os.environ.get("STANDARD_MAX_QUESTIONS", "6"))

# Usage caps. Fast is unlimited/no-login always (no cap needed).
# Standard: anonymous gets a LIFETIME cap (drives signup); logged-in gets a
# rolling-24h daily cap instead of being fully unlimited.
STANDARD_ANON_LIFETIME_CAP: int = int(os.environ.get("STANDARD_ANON_LIFETIME_CAP", "3"))
STANDARD_LOGGED_DAILY_CAP: int = int(os.environ.get("STANDARD_LOGGED_DAILY_CAP", "3"))
# Thinking: login required always; BOTH a rolling-7-day and rolling-30-day cap
# apply (whichever is hit first blocks).
THINKING_WEEKLY_CAP: int = int(os.environ.get("THINKING_WEEKLY_CAP", "3"))
THINKING_MONTHLY_CAP: int = int(os.environ.get("THINKING_MONTHLY_CAP", "10"))

# Fast-track floor: when a rich open query (or a few quick answers) has already
# pushed the profile signal score to FUNNEL_FASTTRACK_SCORE or above, the high
# 12-question floor no longer applies — a much smaller floor does. This stops the
# funnel from dragging a user who told us everything up front through 12 cards
# when the profile is already complete enough to search. The user can still opt
# into more via the "ask me more" path at the closer.
FUNNEL_FASTTRACK_SCORE: int = int(os.environ.get("FUNNEL_FASTTRACK_SCORE", "78"))
FUNNEL_FASTTRACK_MIN_QUESTIONS: int = int(os.environ.get("FUNNEL_FASTTRACK_MIN_QUESTIONS", "5"))

# When the user reaches the closer and asks the assistant to "ask more
# questions", the funnel grants ONE extra round of this many previously-skipped
# questions before the closer is asked again. A second such request is politely
# declined. These let a keen user volunteer more signal without making the base
# funnel longer for everyone.
FUNNEL_EXTRA_QUESTIONS_PER_ROUND: int = int(os.environ.get("FUNNEL_EXTRA_QUESTIONS_PER_ROUND", "2"))
FUNNEL_MAX_EXTRA_ROUNDS: int = int(os.environ.get("FUNNEL_MAX_EXTRA_ROUNDS", "1"))

# Global daily ceiling on Gemini calls (all tiers combined).
# Set high for dev; tune down for production cost control.
DAILY_LLM_CALL_CAP: int = int(os.environ.get("DAILY_LLM_CALL_CAP", "10000"))

# Hard character limit on any user-supplied free-text field.
MESSAGE_MAX_LEN: int = int(os.environ.get("MESSAGE_MAX_LEN", "1000"))

# IVFFlat probe count for KNN vector search (embeddings.search_phones_by_vector).
# Higher = more accurate but slower. Default 10 is well-balanced for our corpus.
# Raise to 20–50 if the phone_embeddings table grows significantly. (m3)
KNN_PROBES: int = int(os.environ.get("KNN_PROBES", "10"))

# Feature flag: when False, rephrase_question() returns base_text unchanged.
REPHRASE_ENABLED: bool = os.environ.get("REPHRASE_ENABLED", "true").lower() == "true"

# Probability (0.0–1.0) that any given question is rephrased by the LLM when
# REPHRASE_ENABLED is True. "Sometimes" rephrasing keeps variety without paying
# the latency on every single turn. Default 0.5 = roughly half the questions.
REPHRASE_PROBABILITY: float = float(os.environ.get("REPHRASE_PROBABILITY", "0.5"))

# Max seconds to wait for a rephrase before falling back to base_text. Keeps a
# slow Gemini call from stalling the turn.
REPHRASE_TIMEOUT_S: float = float(os.environ.get("REPHRASE_TIMEOUT_S", "2.5"))

# Re-rank blend weights — must sum to 1.0.
# Phase 3 weight set C: semantic dominant, recency raised vs the original 0.12,
# support trimmed. semantic=0.65, budget=0.15, recency=0.15, support=0.05.
_RERANK_WEIGHTS_JSON: str = os.environ.get(
    "RERANK_WEIGHTS",
    '{"semantic": 0.65, "budget": 0.15, "recency": 0.15, "support": 0.05}',
)
try:
    RERANK_WEIGHTS: dict[str, float] = json.loads(_RERANK_WEIGHTS_JSON)
except json.JSONDecodeError as exc:
    raise RuntimeError(
        f"RERANK_WEIGHTS env var is not valid JSON: {exc}. "
        f"Value received: {_RERANK_WEIGHTS_JSON!r}"
    ) from exc

# Phase 3 soft-signal nudge cap. The new soft signals (battery, durability,
# camera, ISP-5G, Android skin match) do NOT get their own headline weight;
# instead they form a bounded multiplicative nudge applied on top of the 4-way
# blended score:  final = blended * (1 + clamp(nudge, -CAP, +CAP)).
# The nudge is the alignment of present soft preferences with the phone's
# inferred tiers, centred at 0 (zero when no soft preference is set OR the
# phone's data is missing). CAP = 0.10 keeps the headline weights interpretable.
RERANK_SOFT_NUDGE_CAP: float = float(os.environ.get("RERANK_SOFT_NUDGE_CAP", "0.10"))

# KNN cosine similarity floor (the embedding-stage "field of view"). Candidates
# below this cosine are treated as semantically unrelated and removed — NOT just
# ranked lower. This is what lets the embedding stage cull stale noise the hard
# filter can't express.
#
# Default 0.0 = floor OFF (removes nothing; pure rank+cap like before), because
# the right value is empirical and depends on the embedding model's geometry,
# which can't be calibrated against a tiny catalog. semantic_search logs the
# min/median/max cosine each run so the real elbow can be found once the catalog
# is populated, then this is set to that value (e.g. ~0.4).
#
# Starvation guard (in knn_within): if applying the floor would leave fewer than
# K candidates, the floor is dropped FOR THAT QUERY and the nearest K returned
# anyway — so the floor can only ever improve results, never starve them.
KNN_SIMILARITY_FLOOR: float = float(os.environ.get("KNN_SIMILARITY_FLOOR", "0.0"))


# ── Startup validator ─────────────────────────────────────────────────────────

def validate_config() -> None:
    """
    Called at server startup (lifespan). Confirms all required env vars are
    present. Raises RuntimeError if any are missing — server will not start.
    Never logs or prints secret values.
    """
    missing = []
    if not SUPABASE_URL:
        missing.append("SUPABASE_URL")
    if not SUPABASE_USER_BACKEND_KEY:
        missing.append("SUPABASE_USER_BACKEND_KEY")
    if not GEMINI_API_KEY:
        missing.append("GEMINI_API_KEY")

    if missing:
        raise RuntimeError(
            f"Missing required environment variables: {', '.join(missing)}. "
            f"Check your .env file."
        )

    # Validate rerank weights sum to ~1.0
    weight_sum = sum(RERANK_WEIGHTS.values())
    if abs(weight_sum - 1.0) > 0.01:
        raise RuntimeError(
            f"RERANK_WEIGHTS values must sum to 1.0 (got {weight_sum:.3f}). "
            f"Current weights: {RERANK_WEIGHTS}"
        )

    # Log keys as loaded (no values)
    logger.info("Config: SUPABASE_URL loaded.")
    logger.info("Config: SUPABASE_USER_BACKEND_KEY loaded.")
    logger.info("Config: GEMINI_API_KEY loaded.")
    logger.info("Config: FRONTEND_ORIGIN = %s", FRONTEND_ORIGIN)
    logger.info("Config: SIGNAL_THRESHOLD = %d", SIGNAL_THRESHOLD)
    logger.info("Config: BUDGET_HEADROOM = %.2f", BUDGET_HEADROOM)
    logger.info("Config: QA_SOFT_CAP = %d, QA_HARD_CAP = %d", QA_SOFT_CAP, QA_HARD_CAP)
    logger.info("Config: FUNNEL_MAX_QUESTIONS = %d", FUNNEL_MAX_QUESTIONS)
    logger.info("Config: DAILY_LLM_CALL_CAP = %d", DAILY_LLM_CALL_CAP)
    logger.info("Config: REPHRASE_ENABLED = %s", REPHRASE_ENABLED)
    logger.info("Config: RERANK_WEIGHTS = %s", RERANK_WEIGHTS)

    if REDIS_URL:
        logger.info("Config: REDIS_URL loaded — Redis-backed rate limiting active.")
    else:
        logger.info(
            "Config: REDIS_URL not set — DB-backed rate_limit_counters will be used "
            "(single-instance only; switch to Redis for multi-instance correctness)."
        )

    logger.info("Config loaded successfully. All required environment variables are present.")
