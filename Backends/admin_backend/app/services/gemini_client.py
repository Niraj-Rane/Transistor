"""
Task 0.2 — Gemini Client (new google-genai SDK)

Unified wrapper for all Gemini API calls in the extraction pipeline.
Uses the new google-genai SDK (google-generativeai reached EOL Nov 2025).

All retry logic is centralised HERE so it applies uniformly to:
  - Enrichment                     → call_gemini_grounded()

Retry schedule (exponential backoff): 2s → 4s → 8s, max 3 attempts.
  - Rate limit (429) and transient server errors are retried.
  - Non-retryable errors (bad prompt, 4xx) raise immediately.

Module-level singleton (M6 fix):
  _client = genai.Client(api_key=...) — initialised once at import time.

Grounding + JSON mode (C2 fix):
  The Gemini 2.x API does NOT support response_mime_type="application/json"
  combined with google_search grounding in the same call.
  call_gemini_grounded() therefore omits response_mime_type and parses
  the plain-text JSON response manually after stripping any markdown fences.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import uuid
from typing import Any, Callable

from pydantic import BaseModel

from google import genai
from google.genai import errors, types

from app.core.config import GEMINI_API_KEY
from app.repositories.gemini_call_log_repository import (
    log_gemini_call,
    parse_gemini_error,
)
from app.services.rate_governor import gemini_governor

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Model names
# ---------------------------------------------------------------------------
# Run A (spec) and Run B (experience) extraction model.
# Set to gemini-3.1-flash-lite. DECISION (S25 Ultra flagship payload, ~161K chars):
# the cheaper gemini-2.5-flash-lite was tested first and grounds at ZERO on this
# phone (100% ungrounded, 0 _source evidence entries — reproduced twice, not a
# fluke). It fills spec values fine but drops the per-field _source wrappers
# entirely, leaving no provenance for the review UI. Per the cost-first rule
# ("cheapest if it grounds, else 3.1-flash-lite"), the zero-grounding result
# triggers the fallback.
# Model comparison summary:
#   - 2.5-flash-lite: cheapest, but 0 evidence on flagship payloads. Run B fine
#     (139 experiences, 14/14 transcripts, no 503s).
#   - 3.1-flash-lite (CURRENT): ~3x cost. Produces evidence but grounding is
#     unstable run-to-run (211 entries one run, 37 the next). Weaker Run B
#     (~20-23 experiences). Only option that grounds at all without 503ing.
#   - 2.5-flash (full): richest extraction when it responds, but hit constant
#     Google-side 503 overload + timeouts on this payload. Shelved.
# Human review remains the real provenance safety net regardless of model.
EXTRACTION_MODEL = "gemini-3.1-flash-lite"

# Run B (experience extraction — Stage 1 per-transcript + Stage 2 aggregation)
# model. DECOUPLED from EXTRACTION_MODEL (Run A) so each run uses the model that
# performs best for its task:
#   - Run A (specs) stays on 3.1-flash-lite: the only model that grounds evidence
#     at all on big flagship payloads (2.5-flash-lite grounds at 0% there).
#   - Run B (experiences) uses 2.5-flash-lite: on the Motorola Edge 50 Fusion it
#     produced the richest, most stable output (455 candidates, 14/14 transcripts,
#     no 503s/failures). 3.1-flash-lite was weaker and unstable run-to-run on the
#     same task (e.g. S25 Ultra: 183 then 160 Stage 1 candidates, 22 then 33 final,
#     with 2 transcripts failing on one run) — experience extraction does not need
#     evidence grounding, so the grounding advantage of 3.1 buys nothing here.
RUN_B_MODEL = "gemini-2.5-flash-lite"

# Enrichment grounded-search model (call_gemini_grounded). Deliberately kept on
# gemini-2.5-flash-lite: grounding under the Gemini 3.x family uses a different
# per-query billing model, so leaving enrichment on 2.x avoids an unintended
# cost change. Change this independently if/when enrichment is migrated.
ENRICHMENT_MODEL = "gemini-2.5-flash-lite"

# ---------------------------------------------------------------------------
# Module-level singleton client (M6 fix — instantiated ONCE, not per call)
# ---------------------------------------------------------------------------

_client: genai.Client | None = None

def get_gemini_client() -> genai.Client:
    global _client
    if _client is None:
        if not GEMINI_API_KEY:
            raise RuntimeError("GEMINI_API_KEY is not set")
        _client = genai.Client(api_key=GEMINI_API_KEY)
    return _client


# ---------------------------------------------------------------------------
# Per-admin key routing (multi-admin API-key support)
# ---------------------------------------------------------------------------
# Level-1 admins supply their own paid Gemini key; the leader (level 0) may use
# any key. When a pipeline run is attributable to a specific admin, that admin's
# decrypted key should drive the call instead of the module-level GEMINI_API_KEY.
#
# A small LRU-ish cache of clients keyed by the raw API key avoids rebuilding a
# genai.Client on every call. The raw key never leaves this process and is not
# logged. get_gemini_client_for_key(None) falls back to the shared client so
# existing call sites that don't yet thread an admin identity keep working.
#
# NOTE (integration boundary): wiring the actual per-request/per-job key through
# _retry_with_backoff and the worker is a follow-up step (documented in the
# design doc). This factory is the seam that step will use; nothing calls it
# with a non-None key yet, so behaviour is unchanged until that wiring lands.
_client_by_key: dict[str, genai.Client] = {}
_CLIENT_CACHE_MAX = 16


def get_gemini_client_for_key(api_key: str | None) -> genai.Client:
    """Return a genai.Client bound to `api_key`, or the shared client if None."""
    if not api_key:
        return get_gemini_client()
    cached = _client_by_key.get(api_key)
    if cached is not None:
        return cached
    # Simple cap: if the cache is full, clear it rather than grow unbounded.
    if len(_client_by_key) >= _CLIENT_CACHE_MAX:
        _client_by_key.clear()
    client = genai.Client(api_key=api_key)
    _client_by_key[api_key] = client
    return client


# ---------------------------------------------------------------------------
# A0 instrumentation — usage_metadata extraction helper
# ---------------------------------------------------------------------------

def extract_usage(response: Any) -> tuple[int | None, int | None]:
    """
    Best-effort (prompt_tokens, output_tokens) from a Gemini response object.

    The SDK exposes response.usage_metadata.prompt_token_count /
    .candidates_token_count on success. This centralises the read that Run B
    Stage 1 already did inline, so every call site can log tokens the same way.
    Never raises — returns (None, None) if usage metadata is absent or the
    passed object isn't a response (e.g. call_gemini_json's parsed-dict return).
    """
    try:
        usage = getattr(response, "usage_metadata", None)
        if usage is None:
            return None, None
        return (
            getattr(usage, "prompt_token_count", None),
            getattr(usage, "candidates_token_count", None),
        )
    except Exception:  # noqa: BLE001 — instrumentation must never raise
        return None, None


# ---------------------------------------------------------------------------
# Custom exceptions
# ---------------------------------------------------------------------------

class GeminiRateLimitError(Exception):
    """Raised when Gemini returns HTTP 429 (Resource Exhausted / rate limit)."""


class GeminiTransientError(Exception):
    """Raised on transient failures: 5xx, network timeouts, connection errors."""


class GeminiNonRetryableError(Exception):
    """
    Raised on permanent failures: bad prompt, invalid schema, 4xx errors.
    Retrying will not help — fail immediately.
    """


# ---------------------------------------------------------------------------
# Internal — exception classifier (M5 fix: uses typed SDK exceptions)
# ---------------------------------------------------------------------------

def _classify_gemini_exception(exc: Exception) -> type[Exception]:
    """
    Maps a google-genai SDK exception to one of our three error classes.

    Uses typed exceptions from google.genai.errors:
      - errors.ClientError: 4xx errors (bad request, quota, not-found)
      - errors.ServerError: 5xx errors (service unavailable, internal)
    Falls back to message-string heuristics for non-SDK network errors.
    """
    if isinstance(exc, errors.ClientError):
        # 429 = Resource Exhausted / quota
        if "429" in str(exc) or "resource_exhausted" in str(exc).lower():
            return GeminiRateLimitError
        # Other 4xx: bad request, invalid schema, etc.
        return GeminiNonRetryableError

    if isinstance(exc, errors.ServerError):
        return GeminiTransientError

    # Network/timeout errors (not from SDK — e.g. httpx, asyncio)
    msg = str(exc).lower()
    if any(k in msg for k in ("timeout", "connection", "network", "unavailable")):
        return GeminiTransientError

    return GeminiNonRetryableError


# ---------------------------------------------------------------------------
# Internal — retry engine
# ---------------------------------------------------------------------------

def _outcome_for(exc: Exception) -> str:
    """Maps one of our three Gemini error classes to a gemini_call_log outcome."""
    if isinstance(exc, GeminiRateLimitError):
        return "rate_limit"
    if isinstance(exc, GeminiTransientError):
        return "transient"
    return "non_retryable"


async def _retry_with_backoff(
    coro_factory,
    max_retries: int = 5,
    label: str = "gemini",
    model: str | None = None,
    usage_extractor: Callable[[Any], tuple[int | None, int | None]] | None = None,
):
    """
    Runs `coro_factory()` (a zero-argument callable returning a coroutine)
    with exponential backoff retries for rate-limit and transient errors.

    Backoff schedule: 2s → 4s → 8s → 16s → 30s (capped), max 5 attempts.
    Deepened from 3 attempts / ~14s total (Jun 2026): gemini-2.5-flash-lite was
    returning sustained 503 "high demand" spikes lasting longer than the old
    14s window, so calls gave up while the model was still overloaded. 5 attempts
    ride out a ~60s spike. Each wait is capped at 30s so a slow spike doesn't
    blow past the per-call asyncio.wait_for timeout in one sleep.
    Non-retryable errors propagate immediately without sleeping.

    A0 INSTRUMENTATION
    ------------------
    This is the single choke point every Gemini call funnels through, so it is
    where usage is logged. Each ATTEMPT writes exactly one fire-and-forget row
    to pipeline.gemini_call_log (grouped by a per-call `call_group_id`, with a
    1-based `attempt_number`):
      - success       → outcome='success', latency, tokens (via usage_extractor)
      - rate_limit    → outcome='rate_limit', latency, error_code + parsed 429
                        QuotaFailure/RetryInfo fields
      - transient     → outcome='transient', latency, error_code
      - non_retryable → outcome='non_retryable', latency, error_code
    Logging is best-effort and can never raise into the call path (log_gemini_call
    swallows everything). The `latency_ms` recorded is the wall time of THAT
    attempt only; the pre-attempt backoff sleep is not counted.

    Args:
        label: Caller name for structured error logs and the call log `label`
               column (e.g. "call_gemini_json").
        model: The Gemini model string this call used (e.g. "gemini-3.1-flash-lite").
               When the retry budget is exhausted, the model name is folded into
               the raised error message so the admin frontend can tell the operator
               EXACTLY which model is rate-limited/overloaded — critical because Run
               A, Run B, translation, and enrichment each use a different model, and
               a bare "Gemini overloaded" hides which one failed.
        usage_extractor: Optional callable mapping the successful return value to
               (prompt_tokens, output_tokens) for the success log row. Defaults
               to extract_usage, which reads .usage_metadata off a raw response.
               Call sites whose success value is NOT a raw response (e.g.
               call_gemini_json returning a parsed dict) pass a closure that
               reaches the response, or None to skip token capture.
    """
    _m = model or "unknown-model"
    _extract = usage_extractor if usage_extractor is not None else extract_usage
    call_group_id = str(uuid.uuid4())

    for attempt in range(max_retries):
        attempt_number = attempt + 1
        # A3: pace against the process-wide RPM + TPM budget BEFORE the call.
        # This is the single choke point every Gemini call funnels through, so
        # acquiring here means the governor sees 100% of Gemini traffic. Each
        # ATTEMPT (including retries) is a real API call, so each acquires.
        # acquire_call() returns the TPM tokens it reserved (an estimate);
        # reconcile() below trues that up against the real usage_metadata count.
        _tpm_reserved = await gemini_governor.acquire_call()
        _reconciled = False
        _t0 = time.monotonic()
        try:
            result = await coro_factory()
        except (GeminiRateLimitError, GeminiTransientError) as exc:
            # Release the TPM reservation — the call did not consume real tokens
            # (it errored), so refund the estimate rather than strand it.
            await gemini_governor.reconcile(_tpm_reserved, 0)
            _reconciled = True
            latency_ms = int((time.monotonic() - _t0) * 1000)
            parsed = parse_gemini_error(exc)
            await log_gemini_call(
                call_group_id=call_group_id,
                attempt_number=attempt_number,
                model=_m,
                label=label,
                outcome=_outcome_for(exc),
                latency_ms=latency_ms,
                error_code=parsed.get("error_code"),
                quota_metric=parsed.get("quota_metric"),
                quota_id=parsed.get("quota_id"),
                quota_model=parsed.get("quota_model"),
                retry_delay_s=parsed.get("retry_delay_s"),
                raw_error=parsed.get("raw_error"),
            )
            if attempt == max_retries - 1:
                logger.error(
                    "Gemini call failed after %d attempts [%s] model=%s: %s",
                    max_retries, label, _m, exc,
                )
                # Re-raise the SAME error class (so callers' classification still
                # works) but with the model name folded into the message. This is
                # what surfaces to the frontend parser as the definitive signal of
                # WHICH model failed.
                raise type(exc)(f"[model={_m}] {exc}") from exc
            wait = min(2 ** (attempt + 1), 30)  # 2s,4s,8s,16s,30s(cap)
            logger.warning(
                "Gemini transient/rate-limit error (attempt %d/%d) [%s] model=%s, "
                "retrying in %ds: %s",
                attempt + 1, max_retries, label, _m, wait, exc,
            )
            await asyncio.sleep(wait)
        except GeminiNonRetryableError as exc:
            await gemini_governor.reconcile(_tpm_reserved, 0)
            _reconciled = True
            latency_ms = int((time.monotonic() - _t0) * 1000)
            parsed = parse_gemini_error(exc)
            await log_gemini_call(
                call_group_id=call_group_id,
                attempt_number=attempt_number,
                model=_m,
                label=label,
                outcome="non_retryable",
                latency_ms=latency_ms,
                error_code=parsed.get("error_code"),
                raw_error=parsed.get("raw_error"),
            )
            raise  # No point retrying — bad prompt, invalid schema, etc.
        else:
            latency_ms = int((time.monotonic() - _t0) * 1000)
            prompt_tokens, output_tokens = (None, None)
            try:
                prompt_tokens, output_tokens = _extract(result)
            except Exception:  # noqa: BLE001 — token read must never break the call
                pass
            # A3: true up the TPM bucket against the real token count. Sum of
            # prompt+output is what the provider bills toward TPM. If either is
            # None we pass None → reconcile keeps the estimate (no adjustment).
            _actual_total = None
            if prompt_tokens is not None or output_tokens is not None:
                _actual_total = (prompt_tokens or 0) + (output_tokens or 0)
            await gemini_governor.reconcile(_tpm_reserved, _actual_total)
            _reconciled = True
            await log_gemini_call(
                call_group_id=call_group_id,
                attempt_number=attempt_number,
                model=_m,
                label=label,
                outcome="success",
                latency_ms=latency_ms,
                prompt_tokens=prompt_tokens,
                output_tokens=output_tokens,
            )
            return result
        finally:
            # Safety net: if some unforeseen path left the reservation un-reconciled
            # (e.g. an unexpected exception type escaping coro_factory), release the
            # estimate so a bug can't slowly starve the TPM bucket.
            if not _reconciled:
                await gemini_governor.reconcile(_tpm_reserved, 0)


# ---------------------------------------------------------------------------
# Safe float coercion helper (for grounded enrichment confidence values)
# ---------------------------------------------------------------------------

def _safe_float(val, default: float = 0.5) -> float:
    """
    Coerces an enrichment confidence value to float.
    Handles model responses like "0.90 (Confirmed)" by stripping non-numeric
    trailing text before conversion. Falls back to `default` on any error.
    """
    try:
        return float(str(val).split()[0].rstrip('.,)'))
    except (ValueError, TypeError):
        return default


# ---------------------------------------------------------------------------
# JSON fence stripper helper
# ---------------------------------------------------------------------------

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL)


def _extract_json_object(text: str) -> str:
    """
    Robustly extracts a JSON object from model output.

    Strategy (applied in order):
      1. Strip markdown fences (```json ... ```) — most common case.
      2. If result doesn't start with { or [, find first { or [ and last } or ]
         to strip any preamble or trailing text the model added despite the prompt.
      3. Return stripped text as-is if neither heuristic applies.

    This is more defensive than a pure fence-strip for call_gemini_grounded()
    """
    # Step 1: strip markdown fences
    m = _JSON_FENCE_RE.search(text)
    cleaned = m.group(1) if m else text.strip()

    # Step 2: if still not starting with a JSON delimiter, extract first { → last }
    stripped = cleaned.strip()
    if stripped and stripped[0] not in ("{", "["):
        # Find outermost object
        obj_start = stripped.find("{")
        arr_start = stripped.find("[")
        if obj_start == -1 and arr_start == -1:
            return stripped  # nothing to extract

        # Pick whichever delimiter comes first
        if obj_start == -1:
            start, close = arr_start, "]"
        elif arr_start == -1:
            start, close = obj_start, "}"
        else:
            start = min(obj_start, arr_start)
            close = "}" if start == obj_start else "]"

        # Brace-balanced scan: find the end of the FIRST complete JSON object.
        # rfind() was wrong — it found the last closing delimiter, which when
        # Gemini returns NDJSON (same object repeated on multiple lines) spanned
        # all repetitions and produced invalid JSON for json.loads().
        # This scanner counts open/close delimiters and stops at the first
        # complete balanced object, correctly handling nested braces.
        open_delim  = "{" if close == "}" else "["
        close_delim = close
        depth = 0
        end = -1
        for i in range(start, len(stripped)):
            if stripped[i] == open_delim:
                depth += 1
            elif stripped[i] == close_delim:
                depth -= 1
                if depth == 0:
                    end = i
                    break
        if end > start:
            return stripped[start:end + 1]

    return stripped



# ---------------------------------------------------------------------------
# Task 0.2 — call_gemini_grounded
# ---------------------------------------------------------------------------

async def _resolve_grounding_redirect(redirect_url: str, timeout: float = 3.0) -> str | None:
    """
    Follows a Vertex AI grounding redirect URL to extract the real source URL.
    Issues a HEAD request with redirect-following DISABLED.
    Returns the Location header value (real URL), or None on any error / timeout.
    A 3-second timeout prevents this from slowing enrichment on network issues.
    """
    import httpx
    try:
        async with httpx.AsyncClient(follow_redirects=False, timeout=timeout) as client:
            resp = await client.head(redirect_url)
            return resp.headers.get("location") or None
    except Exception:
        return None


async def call_gemini_grounded(
    prompt: str,
    output_schema: dict[str, Any],
    site_hint: str | None = None,
    max_retries: int = 3,
) -> dict[str, Any]:
    """
    Calls Gemini with Google Search grounding enabled.
    Used exclusively for enrichment queries (gap-fill for missing fields).

    One API call = search + fetch + extract. No separate HTTP layer needed.

    IMPORTANT — C2 fix:
    Gemini 2.x does NOT support response_mime_type="application/json" combined
    with google_search grounding in the same call (raises 400 API error).
    This function therefore uses plain text mode and parses the JSON manually.
    The prompt instructs the model to return clean JSON only.

    Args:
        prompt:       The enrichment question, e.g.
                      "What is the SAR head value for the Samsung Galaxy S25 Ultra
                      sold in India? Return JSON: {value, confidence, evidence}"
        output_schema: JSON schema for the expected structured response.
                       Used only for prompt context — NOT sent to API as schema
                       (incompatible with grounding in 2.x).
        site_hint:    Optional domain hint. If set, prepended to prompt as:
                      "If available, prefer results from {site_hint}."
        max_retries:  Maximum retry attempts.

    Returns:
        Dict with shape:
        {
            "value":         <extracted value or None>,
            "confidence":    <float 0.0–1.0>,
            "evidence":      <supporting text>,
            "source_url":    <grounding citation URL or None>,
            "source_domain": <domain extracted from source_url or None>,
        }

    Raises:
        GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError.
    """
    schema_hint = json.dumps(output_schema, indent=2)
    base_prompt = (
        f"{prompt}\n\n"
        f"Return ONLY valid JSON (no markdown, no explanation) matching this schema:\n"
        f"{schema_hint}"
    )
    if site_hint:
        full_prompt = f"If available, prefer results from {site_hint}.\n\n{base_prompt}"
    else:
        full_prompt = base_prompt

    # A0: holder so the success token log can read the raw response even though
    # _call returns a parsed dict (not the response object).
    _resp_holder: dict[str, Any] = {}

    async def _call():
        try:
            response = await get_gemini_client().aio.models.generate_content(
                model=ENRICHMENT_MODEL,
                contents=full_prompt,
                config=types.GenerateContentConfig(
                    temperature=0.1,
                    tools=[
                        types.Tool(google_search=types.GoogleSearch())
                    ],
                    # NOTE: response_mime_type intentionally OMITTED here —
                    # JSON mode + grounding is unsupported on Gemini 2.x (C2 fix).
                ),
            )
            _resp_holder["response"] = response  # A0: for success-path token logging

            raw_text = response.text
            if not raw_text or not raw_text.strip():
                raise GeminiNonRetryableError(
                    "call_gemini_grounded: empty or whitespace response."
                )

            # Parse JSON — strip fences and extract first { → last } for robustness
            cleaned = _extract_json_object(raw_text)
            try:
                # Strip any backslash that isn't part of a valid JSON escape sequence (\| → |, etc.)
                cleaned = re.sub(r'\\([^"\\/bfnrtu\n\r])', r'\1', cleaned)
                parsed = json.loads(cleaned)
            except json.JSONDecodeError as exc:
                raise GeminiNonRetryableError(
                    f"Gemini grounded JSON decode failed: {exc}. "
                    f"Raw response (first 500 chars): {raw_text[:500]}"
                ) from exc

            # Extract grounding metadata (citation URL) from the response
            source_url: str | None = None
            source_domain: str | None = None
            try:
                grounding_chunks = (
                    response.candidates[0]
                    .grounding_metadata
                    .grounding_chunks
                )
                if grounding_chunks:
                    raw_uri = grounding_chunks[0].web.uri
                    if raw_uri:
                        # Gemini returns a Vertex AI redirect URL, not the real source.
                        # Resolve it with a single HEAD request to get the actual domain.
                        if "vertexaisearch.cloud.google.com" in raw_uri:
                            resolved = await _resolve_grounding_redirect(raw_uri)
                            source_url = resolved or raw_uri  # fall back to redirect if resolve fails
                        else:
                            source_url = raw_uri
                        if source_url:
                            from urllib.parse import urlparse
                            source_domain = urlparse(source_url).netloc
            except (AttributeError, IndexError, TypeError):
                pass  # Grounding metadata may be absent — treat as parametric

            return {
                "value":         parsed.get("value"),
                "confidence":    _safe_float(parsed.get("confidence", 0.5)),
                "evidence":      parsed.get("evidence", ""),
                "source_url":    source_url,
                "source_domain": source_domain,
            }

        except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError):
            raise
        except Exception as exc:
            error_class = _classify_gemini_exception(exc)
            raise error_class(f"call_gemini_grounded error: {exc}") from exc

    return await _retry_with_backoff(
        _call,
        max_retries=max_retries,
        label="call_gemini_grounded",
        model=ENRICHMENT_MODEL,
        usage_extractor=lambda _result: extract_usage(_resp_holder.get("response")),
    )


# ---------------------------------------------------------------------------
# Phase 0 — call_gemini_json (v5 extraction engine)
# ---------------------------------------------------------------------------

async def call_gemini_json(
    system_prompt: str,
    user_content: str,
    output_schema: type | None,
    temperature: float = 0.1,
    max_retries: int = 3,
    return_raw_response: bool = False,
    model: str | None = None,
    max_output_tokens: int | None = None,
) -> dict[str, Any]:
    """
    Calls Gemini with JSON mode enforced (response_mime_type="application/json").
    Used for all extraction calls: Run A (spec) and Run B (experience).

    One API call per extraction. No chaining, no AFC, no tool calling.

    Args:
        system_prompt:        ECD for Run A; experience system prompt for Run B.
        user_content:         Assembled sources string (Run A) or transcript text (Run B).
        output_schema:        Must be a Pydantic BaseModel subclass (NOT a dict or raw type).
                              The Gemini SDK requires a structured schema object.
                              Passing a raw dict will fail or disable schema enforcement.
        temperature:          0.1 for Run A (deterministic); 0.3 for Run B (expressive).
        max_retries:          Maximum retry attempts (backoff: 2s → 4s → 8s).
        return_raw_response:  If True, returns (parsed_dict, raw_response) instead of just
                              parsed_dict. Used by Stage 1 to read usage_metadata for token
                              counting without an extra API call.
        model:                Optional model override. Defaults to EXTRACTION_MODEL
                              (Run A). Run B passes RUN_B_MODEL so experience
                              extraction can run on a different model than spec
                              extraction without affecting Run A's grounding.

    Returns:
        Parsed dict matching output_schema structure.
        If return_raw_response=True: (parsed_dict, raw_response) tuple.

    Raises:
        GeminiNonRetryableError: If output_schema is not a Pydantic BaseModel subclass,
                                 or if the response is empty/unparseable.
        GeminiRateLimitError, GeminiTransientError: On transient API failures.
    """
    if output_schema is not None and not (isinstance(output_schema, type) and issubclass(output_schema, BaseModel)):
        raise GeminiNonRetryableError(
            "output_schema must be a Pydantic BaseModel subclass or None. "
            f"Got: {type(output_schema).__name__}"
        )

    selected_model = model or EXTRACTION_MODEL

    # A0: capture the raw response for token logging regardless of whether the
    # return value is a bare dict or a (dict, response) tuple. The closure below
    # reads from this holder so _retry_with_backoff can log tokens on success.
    _resp_holder: dict[str, Any] = {}

    async def _call():
        try:
            response = await get_gemini_client().aio.models.generate_content(
                model=selected_model,
                contents=[
                    types.Content(
                        role="user",
                        parts=[types.Part(text=user_content)],
                    )
                ],
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    temperature=temperature,
                    response_mime_type="application/json",
                    **({"max_output_tokens": max_output_tokens}
                       if max_output_tokens is not None else {}),
                    **({
                        "response_schema": output_schema
                    } if output_schema is not None else {}),
                ),
            )
            _resp_holder["response"] = response  # A0: for success-path token logging

            # Truncation guard: if the model stopped because it hit the output
            # token ceiling (finish_reason=MAX_TOKENS), the JSON is cut off mid
            # -string and json.loads() will fail with a misleading "Unterminated
            # string" decode error. Detect it explicitly and raise a clear,
            # actionable message instead. This is non-retryable — the identical
            # call would truncate again — so the fix is a higher max_output_tokens
            # or fewer input items, not a retry.
            try:
                _finish_reason = response.candidates[0].finish_reason
                _fr_name = getattr(_finish_reason, "name", str(_finish_reason))
            except (AttributeError, IndexError, TypeError):
                _fr_name = None
            if _fr_name == "MAX_TOKENS":
                _usage = getattr(response, "usage_metadata", None)
                _out_toks = getattr(_usage, "candidates_token_count", None) if _usage else None
                raise GeminiNonRetryableError(
                    f"call_gemini_json: response truncated at the output token "
                    f"ceiling (finish_reason=MAX_TOKENS, output_tokens={_out_toks}, "
                    f"max_output_tokens={max_output_tokens}). The JSON is incomplete. "
                    f"Raise max_output_tokens or reduce the number of input items."
                )

            raw_text = response.text
            if not raw_text or not raw_text.strip():
                raise GeminiNonRetryableError(
                    "call_gemini_json: empty or whitespace response."
                )

            try:
                # Strip any backslash that isn't part of a valid JSON escape sequence (\| → |, etc.)
                raw_text = re.sub(r'\\([^"\\\/bfnrtu\n\r])', r'\1', raw_text)
                parsed = json.loads(raw_text)
                logger.debug(
                    "call_gemini_json success | model=%s | response_chars=%d",
                    selected_model, len(raw_text),
                )
                return (parsed, response) if return_raw_response else parsed
            except json.JSONDecodeError as exc:
                cleaned = _extract_json_object(raw_text)
                try:
                    parsed = json.loads(cleaned)
                    logger.debug(
                        "call_gemini_json success (fallback parse) | model=%s | response_chars=%d",
                        selected_model, len(raw_text),
                    )
                    return (parsed, response) if return_raw_response else parsed
                except json.JSONDecodeError:
                    raise GeminiNonRetryableError(
                        f"call_gemini_json: JSON decode failed: {exc}. "
                        f"Raw (first 300): {raw_text[:300]}"
                    ) from exc

        except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError):
            raise
        except Exception as exc:
            error_class = _classify_gemini_exception(exc)
            raise error_class(f"call_gemini_json error: {exc}") from exc

    return await _retry_with_backoff(
        _call,
        max_retries=max_retries,
        label="call_gemini_json",
        model=selected_model,
        usage_extractor=lambda _result: extract_usage(_resp_holder.get("response")),
    )
