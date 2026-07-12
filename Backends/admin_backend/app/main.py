"""
Raw Data Pipeline — FastAPI Application Entry Point

Startup:
  - Validates all required environment variables (see app/core/config.py)
  - Pre-warms ECD YAML cache
  - Populates normaliser lookup cache
  - Mounts all routers

Run with:
  uvicorn app.main:app --reload
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from fastapi import Depends

from app.core.config import validate_config
from app.core.auth_deps import require_admin
from app.core.redis_client import connect_redis, close_redis
from app.api import (
    scraper, youtube, extraction, inference, approval, admin_lookup,
    embeddings, products, copilot, diagnostics, auth, admins, images,
    registry, monitoring,
)
from app.services.ecd_generator import pre_warm_ecd
from app.services.normalizer import build_lookup_cache
from app.services.embedding_queue_worker import (
    start_embedding_queue_worker,
    stop_embedding_queue_worker,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(name)s  %(message)s",
)
logger = logging.getLogger(__name__)


class _SuppressProgressPolls(logging.Filter):
    """
    Drops uvicorn access-log lines for GET /admin/scrape/progress.
    These are high-frequency polling requests (every 3s) that add noise
    without useful information. All other endpoints remain fully logged.
    """
    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        return "scrape/progress" not in msg and "youtube/progress" not in msg


logging.getLogger("uvicorn.access").addFilter(_SuppressProgressPolls())


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Runs once on server startup before accepting requests."""
    validate_config()                 # includes v2 coverage check
    pre_warm_ecd()                    # Task 0.4 — load and validate ECD YAML files
    await build_lookup_cache()        # Task 4.1 — populate LOOKUP_CACHE for normaliser

    # C1 — connect the shared Redis client (fail-open unless REDIS_REQUIRED=true).
    # Done before the worker starts so anything Redis-backed has it available.
    await connect_redis()

    # EM6 — start embedding queue background worker
    worker_task = await start_embedding_queue_worker()
    logger.info("Extraction pipeline backend (v5) started.")

    yield

    # EM6 — stop worker cleanly before shutdown
    await stop_embedding_queue_worker(worker_task)
    # C1 — close the shared Redis client last.
    await close_redis()
    logger.info("Extraction pipeline backend shut down.")


app = FastAPI(
    title="Raw Data Pipeline — Admin API",
    description="Backend for the phone specs raw data scraping pipeline.",
    version="0.1.0",
    lifespan=lifespan,
)

from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# D3 — record per-request status/latency into an in-process rolling window so the
# System Health page can report error rates and latency percentiles. Cheap; no
# DB/Redis. Added after CORS so preflight OPTIONS aren't double-counted oddly.
from app.core.request_metrics import RequestMetricsMiddleware  # noqa: E402
app.add_middleware(RequestMetricsMiddleware)

# C2: Attach the shared Redis-backed rate limiter (app/core/rate_limiter.py).
# Every router imports the SAME `limiter` instance from there now; extraction.py
# used to define its own and main.py imported it from there — centralised so all
# routers share one storage connection, key function, and fallback behaviour.
from app.core.rate_limiter import limiter  # noqa: E402
from slowapi import _rate_limit_exceeded_handler  # noqa: E402
from slowapi.errors import RateLimitExceeded  # noqa: E402

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# ---------------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------------
# /auth/* is PUBLIC (login must be reachable without a token). /admins/* handles
# its own per-route gating (leader-only vs self-service) inside the router.
app.include_router(auth.router)
app.include_router(admins.router)

# ---------------------------------------------------------------------------
# Pipeline routers — now REQUIRE an authenticated admin (level 0 or 1).
# ---------------------------------------------------------------------------
# Previously only /approval enforced auth (via a static X-API-Key). Every admin
# router below was open. We now attach require_admin at the router level, which
# adds the dependency to every route inside without editing each file. approval
# keeps its own in-file dependency too (defense in depth); adding it here as well
# is harmless (the dependency just resolves the same admin twice).
_auth = [Depends(require_admin)]

app.include_router(admin_lookup.router, dependencies=_auth)
app.include_router(registry.router,     dependencies=_auth)
app.include_router(scraper.router,      dependencies=_auth)
app.include_router(youtube.router,      dependencies=_auth)
app.include_router(inference.router,    dependencies=_auth)
app.include_router(extraction.router,   dependencies=_auth)
app.include_router(approval.router,     dependencies=_auth)
app.include_router(embeddings.router,   dependencies=_auth)
app.include_router(products.router,     dependencies=_auth)
app.include_router(copilot.router,      dependencies=_auth)
app.include_router(diagnostics.router,  dependencies=_auth)
app.include_router(images.router,       dependencies=_auth)
app.include_router(monitoring.router,   dependencies=_auth)
