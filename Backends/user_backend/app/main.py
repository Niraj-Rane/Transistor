"""
Transistor — User Backend
Entry point for the FastAPI application.

Routers registered here:
  /health          → api.health   (liveness + DB probe)
  /conversation    → api.conversation (funnel)
  /recommend       → api.recommend
  /conversation    → api.qa       (post-recommendation Q&A)
  /analytics       → api.analytics (D1 self-hosted traffic beacon)

Startup:
  validate_config() runs before the server accepts any request.
  Any missing required env var raises immediately with a clear message.
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from app.api import analytics, auth, conversation, health, history, products, qa, recommend
from app.core.config import FRONTEND_ORIGIN, FRONTEND_ORIGINS, REDIS_URL, validate_config
from app.core.limiter import limiter
from app.core.redis_client import connect_redis, close_redis

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Runs once on server startup before accepting requests."""
    validate_config()

    # Every Supabase call is the SYNC supabase-py client run via asyncio.to_thread,
    # which uses the event loop's DEFAULT ThreadPoolExecutor. That pool defaults to
    # min(32, cpu_count + 4) workers — easily saturated when one /recommend fans
    # out into many concurrent DB reads, making the executor (not the DB) the
    # bottleneck under load. Raise the default pool to a configurable size so
    # concurrent DB work has room. This is the low-risk mitigation; the longer
    # term option is the async postgrest client (no thread per call at all).
    db_pool_size = int(os.environ.get("DB_THREADPOOL_SIZE", "48"))
    loop = asyncio.get_running_loop()
    loop.set_default_executor(
        concurrent.futures.ThreadPoolExecutor(
            max_workers=db_pool_size,
            thread_name_prefix="supabase-io",
        )
    )
    logger.info("DB thread pool: default executor sized to %d workers.", db_pool_size)

    # C3: connect the shared Redis client (fail-open). Backs the rate limiter
    # (C3a), the cross-backend Gemini governor (C3b), and the recommendation
    # cache + soft-lock (C3c/C3d). If REDIS_URL is unset or unreachable the
    # backend still starts and every Redis-dependent feature degrades gracefully.
    await connect_redis()

    # m20: warn early when multiple workers are configured without a Redis-backed
    # limiter. Each worker keeps its own in-memory counter, so per-IP caps are
    # silently under-enforced by a factor of worker_count.
    worker_count = int(os.environ.get("WEB_CONCURRENCY", "1"))
    if worker_count > 1 and not REDIS_URL:
        logger.error(
            "RATE LIMIT WARNING: %d workers configured but REDIS_URL is not set. "
            "The in-memory limiter is NOT shared across workers — per-IP limits "
            "will be under-enforced. Set REDIS_URL for correct multi-worker behaviour.",
            worker_count,
        )

    logger.info("Transistor user backend started. FRONTEND_ORIGIN=%s", FRONTEND_ORIGIN)

    yield

    await close_redis()
    logger.info("Transistor user backend shut down.")


app = FastAPI(
    title="Transistor User Backend",
    version="1.0.0",
    lifespan=lifespan,
)

# ── Rate limiting ─────────────────────────────────────────────────────────────
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
app.add_middleware(SlowAPIMiddleware)

# ── CORS ──────────────────────────────────────────────────────────────────────
# Origins are locked to the configured frontend origin(s) (single value or a
# comma-separated list for staging/prod). Methods and headers are enumerated
# explicitly rather than wildcarded: with allow_credentials=True a wildcard is
# broader than needed and mixes poorly with credentialed requests. The header
# allow-list covers exactly what userApi sends (JSON content type, the bearer
# token, the anon-session id, and the SSE Accept header).
app.add_middleware(
    CORSMiddleware,
    allow_origins=FRONTEND_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "X-Anon-Session", "If-None-Match"],
    expose_headers=["ETag"],
)

# ── Routers ───────────────────────────────────────────────────────────────────
app.include_router(health.router)
app.include_router(auth.router)
app.include_router(products.router)
# NOTE: conversation.router already declares prefix="/conversation" on the
# APIRouter itself, so DO NOT add another prefix here — doing so produced
# /conversation/conversation/start and 404'd every funnel call.
app.include_router(conversation.router)
app.include_router(recommend.router)
app.include_router(qa.router)
app.include_router(history.router)
app.include_router(analytics.router)
