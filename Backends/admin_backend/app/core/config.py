"""
Environment Config Loader

Loads environment variables from .env using python-dotenv.
Exposes all required API keys as module-level settings.
Does NOT print secret values on startup.
"""

import os
import logging
from dotenv import load_dotenv

logger = logging.getLogger(__name__)

# Load .env from the project root (one level up from app/)
load_dotenv()

SUPABASE_URL: str = os.environ.get("SUPABASE_URL", "")
SUPABASE_SERVICE_ROLE_KEY: str = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
FIRECRAWL_API_KEY: str = os.environ.get("FIRECRAWL_API_KEY", "")
YOUTUBE_DATA_API_KEY: str = os.environ.get("YOUTUBE_DATA_API_KEY", "")
GEMINI_API_KEY: str = os.environ.get("GEMINI_API_KEY", "")
# Phase 9: LANGEXTRACT_API_KEY removed — pipeline uses Gemini directly.


def _discover_youtube_api_keys() -> list[str]:
    """Discover every YouTube Data API key present in the environment, in order.

    Supports adding keys to .env WITHOUT any code change. Three conventions,
    merged and de-duplicated (first occurrence wins, order preserved):

      1. YOUTUBE_DATA_API_KEY           (the original single key)
      2. YOUTUBE_DATA_API_KEY_2, _3, … (numbered; scanned upward until a gap,
                                        with a small tolerance so one skipped
                                        number doesn't cut the scan short)
      3. YOUTUBE_DATA_API_KEYS          (a single comma-separated list)

    Mix and match freely — e.g. keep YOUTUBE_DATA_API_KEY and add
    YOUTUBE_DATA_API_KEY_2 for your friend's account. To add a third later,
    just set YOUTUBE_DATA_API_KEY_3. No redeploy of this logic needed.

    Returns a list of non-empty, whitespace-trimmed, de-duplicated keys.
    """
    keys: list[str] = []

    def _add(raw: str | None) -> None:
        if not raw:
            return
        k = raw.strip()
        if k and k not in keys:
            keys.append(k)

    # 1. Original single key (index 1, unsuffixed).
    _add(os.environ.get("YOUTUBE_DATA_API_KEY"))

    # 2. Numbered keys: YOUTUBE_DATA_API_KEY_2, _3, … Scan upward. Allow a couple
    #    of consecutive misses before stopping, so a single accidental gap
    #    (e.g. _2 and _4 present, _3 removed) still finds later keys.
    idx = 2
    misses = 0
    MAX_CONSECUTIVE_MISSES = 3
    while misses < MAX_CONSECUTIVE_MISSES:
        val = os.environ.get(f"YOUTUBE_DATA_API_KEY_{idx}")
        if val and val.strip():
            _add(val)
            misses = 0
        else:
            misses += 1
        idx += 1

    # 3. Comma-separated list (alternative / supplement).
    for part in (os.environ.get("YOUTUBE_DATA_API_KEYS", "") or "").split(","):
        _add(part)

    return keys


# Ordered pool of all discovered YouTube Data API keys. The youtube key manager
# rotates through these and skips any that hit daily-quota exhaustion until the
# midnight-Pacific reset. YOUTUBE_DATA_API_KEY above is kept as the canonical
# "first" key for backward compatibility (existing imports still work).
YOUTUBE_DATA_API_KEYS: list[str] = _discover_youtube_api_keys()

# CRIT-3 (LEGACY): Shared static secret for the old X-API-Key auth. Retained so
# nothing that still imports it breaks during the migration to real admin login.
# It is NO LONGER the auth mechanism — see JWT_SECRET_KEY below and app/api/auth.py.
ADMIN_API_KEY: str = os.environ.get("ADMIN_API_KEY", "")

# ---------------------------------------------------------------------------
# Admin authentication (password login → short-lived JWT sessions)
# ---------------------------------------------------------------------------
# JWT_SECRET_KEY        — HS256 signing secret for session tokens. REQUIRED.
# API_KEY_ENCRYPTION_KEY— Fernet master key encrypting admin API keys at rest.
#                         REQUIRED. Generate once with:
#                             python -c "from cryptography.fernet import Fernet;
#                                        print(Fernet.generate_key().decode())"
# ADMIN_SESSION_TTL_MINUTES — session lifetime. Short by design: admins must
#                         sign in every browser session (token held in memory,
#                         no refresh token). Default 480 min is a ceiling; the
#                         frontend not persisting the token is what enforces
#                         "every time".
JWT_SECRET_KEY: str = os.environ.get("JWT_SECRET_KEY", "")
API_KEY_ENCRYPTION_KEY: str = os.environ.get("API_KEY_ENCRYPTION_KEY", "")
ADMIN_SESSION_TTL_MINUTES: int = int(
    os.environ.get("ADMIN_SESSION_TTL_MINUTES", "480")
)
# Account lockout: after this many consecutive failed logins, lock the account
# for ADMIN_LOCKOUT_MINUTES. Set to 0 to disable lockout.
ADMIN_MAX_FAILED_LOGINS: int = int(os.environ.get("ADMIN_MAX_FAILED_LOGINS", "8"))
ADMIN_LOCKOUT_MINUTES: int = int(os.environ.get("ADMIN_LOCKOUT_MINUTES", "15"))

# ---------------------------------------------------------------------------
# C8 — Image ingestion pipeline (in-process crop only, no ML)
# ---------------------------------------------------------------------------
# The admin supplies ALREADY background-removed (transparent) images; the crop
# processor (app/services/crop_processor.py) runs INSIDE this backend process
# and only tight-crops + WebP-encodes them. There is no background-removal model,
# no separate image-processing service, and no processor URL/key needed here.
#
# BUNNY_CDN_BASE           — public pull-zone base for building servable URLs,
#                            e.g. https://transistor.b-cdn.net (no trailing slash).
# BUNNY_STORAGE_URL        — storage-zone endpoint for uploads (on approve),
#                            e.g. https://storage.bunnycdn.com/{zone} (region host
#                            like sg./ny. as applicable). No trailing slash.
# BUNNY_STORAGE_KEY        — Bunny storage-zone access key (write password).
# IMAGE_SOURCE_MAX_BYTES   — reject a dropped source (url or file) larger than
#                            this BEFORE processing (C8c#5). Default 15MB.
# IMAGE_STAGING_TEMP_DIR   — admin-backend local dir holding processed WebPs
#                            between drop and approve. Instance-local (safe under
#                            --workers 1). Default: <system temp>/transistor_images.
BUNNY_CDN_BASE: str = os.environ.get("BUNNY_CDN_BASE", "").rstrip("/")
BUNNY_STORAGE_URL: str = os.environ.get("BUNNY_STORAGE_URL", "").rstrip("/")
BUNNY_STORAGE_KEY: str = os.environ.get("BUNNY_STORAGE_KEY", "")
IMAGE_SOURCE_MAX_BYTES: int = int(os.environ.get("IMAGE_SOURCE_MAX_BYTES", str(15 * 1024 * 1024)))
IMAGE_STAGING_TEMP_DIR: str = os.environ.get(
    "IMAGE_STAGING_TEMP_DIR",
    os.path.join(__import__("tempfile").gettempdir(), "transistor_images"),
)

# Residential Proxy Configuration (YouTube transcript fetching).
# Set PROXY_ENABLED=true in .env to activate. If false or unset, the transcript
# client falls back to a plain session (suitable for local dev/testing).
PROXY_ENABLED: bool = os.environ.get("PROXY_ENABLED", "false").lower() == "true"
PROXY_SCHEME:   str = os.environ.get("PROXY_SCHEME", "http")
PROXY_HOST:     str = os.environ.get("PROXY_HOST", "")
PROXY_PORT:     str = os.environ.get("PROXY_PORT", "")
PROXY_USERNAME: str = os.environ.get("PROXY_USERNAME", "")
PROXY_PASSWORD: str = os.environ.get("PROXY_PASSWORD", "")

# ---------------------------------------------------------------------------
# C1 — Redis foundation (shared cache / rate-limit / governor substrate)
# ---------------------------------------------------------------------------
# REDIS_URL is the full connection string, e.g. a managed Upstash instance:
#   rediss://default:<token>@<endpoint>.upstash.io:6379
# The 'rediss://' scheme (two s's) means TLS, which Upstash requires. A plain
# local Docker/Valkey instance would use 'redis://localhost:6379' instead.
#
# REDIS is treated as OPTIONAL infrastructure at this stage: if REDIS_URL is
# unset, the backend still boots and every rate-limit / cache call degrades to a
# no-op (see app/core/redis_client.py). This keeps local dev and the current
# pipeline working before C2/C3 actually depend on Redis, and means a transient
# Redis outage in production can fail open rather than taking the API down.
# Set REDIS_REQUIRED=true once C2/C3 ship to make a missing/broken Redis a hard
# startup failure instead.
REDIS_URL: str = os.environ.get("REDIS_URL", "")
REDIS_REQUIRED: bool = os.environ.get("REDIS_REQUIRED", "false").lower() == "true"
# Socket + operation timeout (seconds) for Redis calls. Kept short so a slow or
# unreachable Redis never stalls a request for long — a rate-limit check should
# fail fast and fail open, not hang the endpoint.
REDIS_TIMEOUT_SECONDS: float = float(os.environ.get("REDIS_TIMEOUT_SECONDS", "2.0"))

# ---------------------------------------------------------------------------
# D3 — System health: user-backend probe target
# ---------------------------------------------------------------------------
# The admin backend's unified health page probes the SEPARATE user backend over
# HTTP (its /health and /health/db endpoints). This is the base URL of that
# service. Defaults to the local dev port (8001) the user backend runs on; set
# USER_BACKEND_URL in .env for staging/production. If it can't be reached the
# health page simply shows the user backend as "down" rather than erroring.
USER_BACKEND_URL: str = os.environ.get("USER_BACKEND_URL", "http://127.0.0.1:8001").rstrip("/")


def validate_config() -> None:
    """
    Called at startup to confirm all required env vars are present.
    Raises RuntimeError if any are missing, clearly naming which key is absent.
    Does NOT log or print any secret values.

    Phase 9: LANGEXTRACT_API_KEY removed from required vars.
    Runs extraction_examples_run_a_v2 coverage check to catch schema drift
    between the few-shot examples and the current extraction schema.
    """
    missing = []
    if not SUPABASE_URL:
        missing.append("SUPABASE_URL")
    if not SUPABASE_SERVICE_ROLE_KEY:
        missing.append("SUPABASE_SERVICE_ROLE_KEY")
    if not FIRECRAWL_API_KEY:
        missing.append("FIRECRAWL_API_KEY")
    if not YOUTUBE_DATA_API_KEYS:
        # No key found under ANY supported convention (single, numbered, or list).
        missing.append("YOUTUBE_DATA_API_KEY")
    if not GEMINI_API_KEY:
        missing.append("GEMINI_API_KEY")
    # Admin login secrets are now required. ADMIN_API_KEY (legacy static token)
    # is intentionally NOT required anymore — real auth replaced it.
    if not JWT_SECRET_KEY:
        missing.append("JWT_SECRET_KEY")
    if not API_KEY_ENCRYPTION_KEY:
        missing.append("API_KEY_ENCRYPTION_KEY")

    if missing:
        raise RuntimeError(
            f"Missing required environment variables: {', '.join(missing)}. "
            f"Check your .env file."
        )

    logger.info("Config: SUPABASE_URL loaded.")
    logger.info("Config: SUPABASE_SERVICE_ROLE_KEY loaded.")
    logger.info("Config: FIRECRAWL_API_KEY loaded.")
    logger.info(
        "Config: YOUTUBE_DATA_API_KEY loaded (%d key%s in rotation pool).",
        len(YOUTUBE_DATA_API_KEYS),
        "" if len(YOUTUBE_DATA_API_KEYS) == 1 else "s",
    )
    logger.info("Config: GEMINI_API_KEY loaded.")
    logger.info("Config: JWT_SECRET_KEY loaded.")
    logger.info("Config: API_KEY_ENCRYPTION_KEY loaded.")
    logger.info(
        "Config: admin session TTL = %d min; lockout after %d fails for %d min.",
        ADMIN_SESSION_TTL_MINUTES, ADMIN_MAX_FAILED_LOGINS, ADMIN_LOCKOUT_MINUTES,
    )

    # Phase 9 Task 9.1: v5 example coverage check.
    # Ensures extraction_examples_run_a_v2 has not drifted from the current
    # extraction schema. If run_coverage_check() raises, the server will not start.
    try:
        from app.config.extraction_examples_run_a_v2 import run_coverage_check
        run_coverage_check()
        logger.info("Config: Extraction Run A (v2) example coverage check PASSED.")
    except ImportError:
        # run_coverage_check not yet defined in v2 — skip gracefully.
        logger.info(
            "Config: extraction_examples_run_a_v2 has no run_coverage_check — skipping."
        )
    except AssertionError as exc:
        raise RuntimeError(
            f"Extraction Run A (v2) example coverage check FAILED — server will not start. "
            f"Fix app/config/extraction_examples_run_a_v2.py. Details: {exc}"
        ) from exc

    if PROXY_ENABLED:
        logger.info(
            "Config: Residential proxy ENABLED (host=%s, port=%s). Cookies disabled.",
            PROXY_HOST, PROXY_PORT,
        )
        proxy_missing = [
            name for name, val in [
                ("PROXY_HOST", PROXY_HOST),
                ("PROXY_PORT", PROXY_PORT),
                ("PROXY_USERNAME", PROXY_USERNAME),
                ("PROXY_PASSWORD", PROXY_PASSWORD),
            ]
            if not val
        ]
        if proxy_missing:
            raise RuntimeError(
                f"PROXY_ENABLED=true but the following proxy environment variables are "
                f"missing or empty: {', '.join(proxy_missing)}. Check your .env file."
            )
    else:
        logger.info("Config: PROXY_ENABLED=false — transcript client will use direct connection.")

    # C1: Redis is optional infrastructure. Log its configured state so a missing
    # URL is visible, but don't fail here unless REDIS_REQUIRED is set (the actual
    # connect + ping happens in the lifespan startup, which enforces REDIS_REQUIRED).
    if REDIS_URL:
        # Never log the URL — it contains the auth token. Log only the scheme/host.
        try:
            from urllib.parse import urlsplit
            _r = urlsplit(REDIS_URL)
            _redis_where = f"{_r.scheme}://{_r.hostname or '?'}:{_r.port or '?'}"
        except Exception:
            _redis_where = "(unparseable REDIS_URL)"
        logger.info("Config: REDIS_URL configured (%s), TLS=%s.",
                    _redis_where, str(REDIS_URL.startswith("rediss://")).lower())
    elif REDIS_REQUIRED:
        missing_msg = (
            "REDIS_REQUIRED=true but REDIS_URL is empty. Set REDIS_URL in .env, or "
            "set REDIS_REQUIRED=false to run without Redis (rate limits/caches no-op)."
        )
        raise RuntimeError(missing_msg)
    else:
        logger.info("Config: REDIS_URL not set — Redis features will no-op (fail open).")

    logger.info("Config loaded successfully. All required environment variables are present.")
