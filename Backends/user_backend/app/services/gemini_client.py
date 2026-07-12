"""
Task U0.4 — Gemini Client Wrapper

Single entry point for ALL Gemini API calls in the user backend.

Entry points:
  call_gemini_json(...)  — structured JSON output
  call_gemini_text(...)  — plain text output
  classify(prompt)       — Flash-Lite single-label classifier

Global invariant: this module is the ONLY place that calls the Gemini SDK.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

from pydantic import BaseModel

from google import genai
from google.genai import errors, types

from app.core.config import (
    GEMINI_API_KEY,
    GEMINI_REASONING_MODEL,
    GEMINI_FLASH_LITE_MODEL,
)
# Hoisted from _check_spend_cap/_prepend_domain — no circular-import risk:
# safety_service only imports gemini_client lazily inside domain_precheck(),
# never at module level. (m11)
from app.services.safety_service import (
    DOMAIN_RESTRICTION_PREFIX,
    SpendCapExceededError,
    check_and_increment_spend_cap,
)

logger = logging.getLogger(__name__)

_client: genai.Client | None = None


def get_gemini_client() -> genai.Client:
    global _client
    if _client is None:
        if not GEMINI_API_KEY:
            raise RuntimeError("GEMINI_API_KEY is not set")
        _client = genai.Client(api_key=GEMINI_API_KEY)
    return _client


async def _check_spend_cap() -> None:
    try:
        await asyncio.to_thread(check_and_increment_spend_cap)
    except SpendCapExceededError:
        raise
    except Exception as exc:
        logger.warning("_check_spend_cap: DB error, proceeding without cap check: %s", exc)


def _prepend_domain(system_prompt: str) -> str:
    return DOMAIN_RESTRICTION_PREFIX + system_prompt


class GeminiRateLimitError(Exception): pass
class GeminiTransientError(Exception): pass
class GeminiNonRetryableError(Exception): pass


def _classify_gemini_exception(exc: Exception) -> type[Exception]:
    if isinstance(exc, errors.ClientError):
        if "429" in str(exc) or "resource_exhausted" in str(exc).lower():
            return GeminiRateLimitError
        return GeminiNonRetryableError
    if isinstance(exc, errors.ServerError):
        return GeminiTransientError
    msg = str(exc).lower()
    if any(k in msg for k in ("timeout", "connection", "network", "unavailable")):
        return GeminiTransientError
    return GeminiNonRetryableError


async def _retry_with_backoff(coro_factory, max_retries: int = 3, label: str = "gemini"):
    # C3b: pace every Gemini attempt through the shared cross-backend governor
    # (Redis-backed RPM+TPM bucket shared with the admin backend; fails open to a
    # local in-process bucket if Redis is down). acquire_call() blocks until the
    # shared budget allows this request + its estimated tokens; after the call we
    # reconcile the TPM bucket to the ACTUAL token count when the factory exposes
    # it (the json/text callers return (payload, tokens_in, tokens_out) tuples).
    from app.services.shared_governor import gemini_governor

    for attempt in range(max_retries):
        reserved = await gemini_governor.acquire_call()
        actual_tokens: int | None = None
        try:
            result = await coro_factory()
            # Best-effort token extraction for TPM reconciliation. The json/text
            # entry points return a 3-tuple (payload, tokens_in, tokens_out);
            # anything else (e.g. classify() returning a bare str) reconciles with
            # None (no adjustment — the estimate stands).
            if isinstance(result, tuple) and len(result) == 3 and all(
                isinstance(x, int) for x in result[1:]
            ):
                actual_tokens = result[1] + result[2]
            return result
        except (GeminiRateLimitError, GeminiTransientError) as exc:
            if attempt == max_retries - 1:
                logger.error("Gemini call failed after %d attempts [%s]: %s", max_retries, label, exc)
                raise
            wait = 2 ** (attempt + 1)
            logger.warning("Gemini error (attempt %d/%d) [%s], retrying in %ds: %s", attempt + 1, max_retries, label, wait, exc)
            await asyncio.sleep(wait)
        except GeminiNonRetryableError:
            raise
        finally:
            # Reconcile the TPM reservation to actual usage (drain extra / refund
            # surplus). On a failed attempt actual_tokens is None → the estimate
            # stands, which correctly leaves the reservation spent for that
            # attempt's real (if unmeasured) cost.
            await gemini_governor.reconcile(reserved, actual_tokens)


_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL)


def _extract_json_object(text: str) -> str:
    m = _JSON_FENCE_RE.search(text)
    cleaned = m.group(1) if m else text.strip()
    stripped = cleaned.strip()
    if stripped and stripped[0] not in ("{", "["):
        obj_start = stripped.find("{")
        arr_start = stripped.find("[")
        if obj_start == -1 and arr_start == -1:
            return stripped
        if obj_start == -1:
            start, close = arr_start, "]"
        elif arr_start == -1:
            start, close = obj_start, "}"
        else:
            start = min(obj_start, arr_start)
            close = "}" if start == obj_start else "]"
        open_delim = "{" if close == "}" else "["
        depth = 0
        end = -1
        for i in range(start, len(stripped)):
            if stripped[i] == open_delim: depth += 1
            elif stripped[i] == close:
                depth -= 1
                if depth == 0:
                    end = i
                    break
        if end > start:
            return stripped[start:end + 1]
    return stripped


def _extract_tokens(response) -> tuple[int, int]:
    try:
        meta = response.usage_metadata
        return (meta.prompt_token_count or 0, meta.candidates_token_count or 0)
    except (AttributeError, TypeError):
        return 0, 0


async def call_gemini_json(
    system_prompt: str,
    user_content: str,
    output_schema: type | None,
    temperature: float = 0.1,
    max_retries: int = 3,
    model: str | None = None,
) -> tuple[dict[str, Any], int, int]:
    if output_schema is not None and not (isinstance(output_schema, type) and issubclass(output_schema, BaseModel)):
        raise GeminiNonRetryableError(f"output_schema must be a Pydantic BaseModel subclass or None. Got: {type(output_schema).__name__}")

    await _check_spend_cap()
    system_prompt = _prepend_domain(system_prompt)
    _model = model or GEMINI_REASONING_MODEL

    async def _call():
        try:
            response = await get_gemini_client().aio.models.generate_content(
                model=_model,
                contents=[types.Content(role="user", parts=[types.Part(text=user_content)])],
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    temperature=temperature,
                    response_mime_type="application/json",
                    **({"response_schema": output_schema} if output_schema is not None else {}),
                ),
            )
            raw_text = response.text
            if not raw_text or not raw_text.strip():
                raise GeminiNonRetryableError("call_gemini_json: empty response.")
            tokens_in, tokens_out = _extract_tokens(response)
            try:
                raw_text = re.sub(r'\\([^\"\\\/bfnrtu\n\r])', r'\1', raw_text)
                parsed = json.loads(raw_text)
                return parsed, tokens_in, tokens_out
            except json.JSONDecodeError as exc:
                cleaned = _extract_json_object(raw_text)
                try:
                    return json.loads(cleaned), tokens_in, tokens_out
                except json.JSONDecodeError:
                    raise GeminiNonRetryableError(f"call_gemini_json: JSON decode failed: {exc}. Raw (first 300): {raw_text[:300]}") from exc
        except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError):
            raise
        except Exception as exc:
            raise _classify_gemini_exception(exc)(f"call_gemini_json error: {exc}") from exc

    return await _retry_with_backoff(_call, max_retries=max_retries, label="call_gemini_json")


async def call_gemini_text(
    system_prompt: str,
    user_content: str,
    temperature: float = 0.4,
    max_retries: int = 3,
    model: str | None = None,
    fallback_model: str | None = None,
) -> tuple[str, int, int]:
    await _check_spend_cap()
    system_prompt = _prepend_domain(system_prompt)
    _model = model or GEMINI_REASONING_MODEL

    def _make_call(target_model: str):
        async def _call():
            try:
                response = await get_gemini_client().aio.models.generate_content(
                    model=target_model,
                    contents=[types.Content(role="user", parts=[types.Part(text=user_content)])],
                    config=types.GenerateContentConfig(system_instruction=system_prompt, temperature=temperature),
                )
                text = response.text
                if not text or not text.strip():
                    raise GeminiNonRetryableError("call_gemini_text: empty response.")
                tokens_in, tokens_out = _extract_tokens(response)
                return text.strip(), tokens_in, tokens_out
            except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError):
                raise
            except Exception as exc:
                raise _classify_gemini_exception(exc)(f"call_gemini_text error: {exc}") from exc
        return _call

    try:
        return await _retry_with_backoff(_make_call(_model), max_retries=max_retries, label="call_gemini_text")
    except (GeminiRateLimitError, GeminiTransientError) as exc:
        # Primary model exhausted retries on a RETRYABLE error. If a fallback
        # model is configured, try it once with a short retry budget rather than
        # giving up — a different model often isn't experiencing the same 503
        # congestion. Non-retryable errors (bad request, etc.) are NOT caught
        # here and propagate immediately, since a second model won't fix them.
        if not fallback_model or fallback_model == _model:
            raise
        logger.warning(
            "call_gemini_text: primary model %s exhausted (%s) — failing over to %s",
            _model, type(exc).__name__, fallback_model,
        )
        return await _retry_with_backoff(_make_call(fallback_model), max_retries=2, label="call_gemini_text[fallback]")


async def stream_gemini_text(
    system_prompt: str,
    user_content: str,
    temperature: float = 0.4,
    model: str | None = None,
    fallback_model: str | None = None,
):
    """
    Streaming variant of call_gemini_text. Async-generates text deltas (chunks)
    as the model produces them, for token-by-token UI streaming.

    Yields: str (each incremental text delta)

    Notes:
    - Streaming and automatic retry don't compose (we can't replay a partially
      consumed stream), so each model makes a SINGLE attempt. Callers should
      still fall back to the non-streaming call_gemini_text on any exception.
    - fallback_model: if the PRIMARY model errors BEFORE producing any delta
      (the typical 503 "stream failed to open" case in production), we transparently
      retry the whole stream once on the fallback model. Once any delta has been
      yielded we can't safely switch models mid-stream, so a mid-stream failure
      propagates to the caller's own fallback path instead.
    - Spend cap + domain prefix are applied exactly as in call_gemini_text.
    - Raises the same classified Gemini exceptions on failure.
    """
    await _check_spend_cap()
    system_prompt = _prepend_domain(system_prompt)
    _model = model or GEMINI_REASONING_MODEL

    async def _open_stream(target_model: str):
        # C3b: pace stream opens through the shared governor as well. Streaming
        # can't retry/reconcile (we can't replay a consumed stream), so we take a
        # single RPM+TPM(estimate) reservation up front and do NOT reconcile — the
        # estimate stands for the whole stream, which is acceptable pacing (a
        # stream is one request against RPM regardless of token count).
        from app.services.shared_governor import gemini_governor
        await gemini_governor.acquire_call()
        return await get_gemini_client().aio.models.generate_content_stream(
            model=target_model,
            contents=[types.Content(role="user", parts=[types.Part(text=user_content)])],
            config=types.GenerateContentConfig(system_instruction=system_prompt, temperature=temperature),
        )

    async def _drain(target_model: str, allow_failover: bool):
        produced_any = False
        try:
            stream = await _open_stream(target_model)
            async for chunk in stream:
                delta = getattr(chunk, "text", None)
                if delta:
                    produced_any = True
                    yield delta
        except (GeminiRateLimitError, GeminiTransientError) as exc:
            # Retryable error. If nothing has streamed yet and a fallback is
            # available, restart the stream on the fallback model. If we've
            # already emitted deltas, we can't switch — re-raise.
            if produced_any or not allow_failover or not fallback_model or fallback_model == target_model:
                raise
            logger.warning(
                "stream_gemini_text: primary model %s failed before first delta (%s) — failing over to %s",
                target_model, type(exc).__name__, fallback_model,
            )
            async for delta in _drain(fallback_model, allow_failover=False):
                yield delta
        except GeminiNonRetryableError:
            raise
        except Exception as exc:
            classified = _classify_gemini_exception(exc)(f"stream_gemini_text error: {exc}")
            if not produced_any and allow_failover and fallback_model and fallback_model != target_model \
                    and isinstance(classified, (GeminiRateLimitError, GeminiTransientError)):
                logger.warning(
                    "stream_gemini_text: primary model %s errored before first delta (%s) — failing over to %s",
                    target_model, type(classified).__name__, fallback_model,
                )
                async for delta in _drain(fallback_model, allow_failover=False):
                    yield delta
            else:
                raise classified from exc

    async for delta in _drain(_model, allow_failover=True):
        yield delta


async def classify(prompt: str) -> str:
    """
    Flash-Lite single-label classifier. Spend cap is checked — classify() is
    the highest-frequency entry point and must not bypass the daily ceiling.
    """
    await _check_spend_cap()

    async def _call():
        try:
            response = await get_gemini_client().aio.models.generate_content(
                model=GEMINI_FLASH_LITE_MODEL,
                contents=prompt,
                config=types.GenerateContentConfig(temperature=0.0),
            )
            text = response.text
            if not text or not text.strip():
                raise GeminiNonRetryableError("classify: empty response.")
            label = text.strip().lower().split()[0]
            logger.debug("classify ok | label=%s", label)
            return label
        except (GeminiRateLimitError, GeminiTransientError, GeminiNonRetryableError):
            raise
        except Exception as exc:
            raise _classify_gemini_exception(exc)(f"classify error: {exc}") from exc

    return await _retry_with_backoff(_call, max_retries=3, label="classify")
