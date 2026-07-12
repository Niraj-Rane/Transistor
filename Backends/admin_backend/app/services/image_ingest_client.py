"""
C8 — Image Ingest Client (service layer)

The backend orchestration around the IN-PROCESS crop processor
(app/services/crop_processor.py). The crop runs inside this same backend process
(no separate service, no HTTP hop, no ML); this module handles everything around it:

  1. input resolution   — accept EITHER a dropped URL (fetch + validate, C8c#5)
                          OR uploaded file bytes. Both end with validated image
                          bytes + a content-type. jpg/jpeg/png/webp/avif accepted;
                          HTML/oversize rejected.
  2. process_image()    — call crop_processor.process() directly to tight-crop
                          the already-transparent image; returns WebP bytes.
  3. write_temp() / read_temp() / delete_temp() — hold the processed WebP on the
                          admin backend's local disk between "process on drop"
                          and "approve". Instance-local; safe under --workers 1.
  4. upload_to_bunny()  — on APPROVE only: PUT the processed WebP to the Bunny
                          storage zone at its canonical path, and return the
                          public CDN URL. Nothing reaches the CDN before approve.

Config (app/core/config.py):
    BUNNY_STORAGE_URL, BUNNY_STORAGE_KEY       — upload target (on approve)
    BUNNY_CDN_BASE                             — public pull-zone for servable URLs
    IMAGE_SOURCE_MAX_BYTES                     — input size cap
    IMAGE_STAGING_TEMP_DIR                     — temp disk for processed WebPs
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import uuid
from dataclasses import dataclass

import httpx

from app.core.config import (
    BUNNY_STORAGE_URL,
    BUNNY_STORAGE_KEY,
    BUNNY_CDN_BASE,
    IMAGE_SOURCE_MAX_BYTES,
    IMAGE_STAGING_TEMP_DIR,
)
from app.services import crop_processor

logger = logging.getLogger(__name__)

# Content-types accepted as INPUT (dropped URL or uploaded file).
_ALLOWED_SOURCE_TYPES = {
    "image/jpeg", "image/jpg", "image/png", "image/webp", "image/avif",
}

_FETCH_TIMEOUT = httpx.Timeout(30.0, connect=10.0)
_UPLOAD_TIMEOUT = httpx.Timeout(30.0, connect=10.0)


class SourceValidationError(Exception):
    """Bad input (URL or file) — maps to HTTP 422 upstream."""


class ImageProcessingError(RuntimeError):
    """crop / decode failure — maps to HTTP 422 upstream."""


class BunnyUploadError(RuntimeError):
    """Upload to the Bunny storage zone failed — maps to HTTP 502 upstream."""


@dataclass
class ProcessedRender:
    """One tight-cropped render (WebP bytes in hand)."""
    angle_label: str
    image_type_id: int | None
    webp_bytes: bytes
    short_hash: str
    width: int
    height: int
    size_bytes: int


# ── slugify (mirror of app/utils/path_builder.py) ───────────────────────────

def slugify(text: str) -> str:
    text = text.lower()
    text = re.sub(r"[^a-z0-9]+", "-", text)
    text = re.sub(r"-+", "-", text)
    return text.strip("-")


# ── 1. Input resolution (URL fetch+validate OR uploaded file bytes) ─────────

async def fetch_and_validate_url(url: str) -> tuple[bytes, str]:
    """
    C8c#5. Fetch a dropped URL server-side and validate before processing.
    Returns (bytes, content_type). Raises SourceValidationError on failure.
    Enforces http(s), an image content-type allowlist, and a streamed byte cap.
    """
    if not (url.startswith("http://") or url.startswith("https://")):
        raise SourceValidationError(f"source url must be http(s): {url!r}")

    try:
        async with httpx.AsyncClient(
            timeout=_FETCH_TIMEOUT, follow_redirects=True, max_redirects=3
        ) as client:
            async with client.stream("GET", url) as resp:
                if resp.status_code != 200:
                    raise SourceValidationError(
                        f"source fetch returned {resp.status_code} for {url!r}"
                    )
                ctype = resp.headers.get("content-type", "").split(";")[0].strip().lower()
                if ctype not in _ALLOWED_SOURCE_TYPES:
                    raise SourceValidationError(
                        f"source content-type {ctype!r} not an accepted image "
                        f"(url={url!r}). Drag the image itself, not the page."
                    )
                declared = resp.headers.get("content-length")
                if declared and int(declared) > IMAGE_SOURCE_MAX_BYTES:
                    raise SourceValidationError(
                        f"source too large: {declared} > {IMAGE_SOURCE_MAX_BYTES}"
                    )
                chunks: list[bytes] = []
                total = 0
                async for chunk in resp.aiter_bytes():
                    total += len(chunk)
                    if total > IMAGE_SOURCE_MAX_BYTES:
                        raise SourceValidationError(
                            f"source exceeded {IMAGE_SOURCE_MAX_BYTES} bytes mid-stream"
                        )
                    chunks.append(chunk)
    except httpx.HTTPError as exc:
        raise SourceValidationError(f"source fetch failed for {url!r}: {exc}") from exc

    data = b"".join(chunks)
    if not data:
        raise SourceValidationError(f"source returned empty body: {url!r}")
    logger.info("fetch_and_validate_url: %d bytes (%s) from %s", len(data), ctype, url)
    return data, ctype


def validate_uploaded_bytes(data: bytes, content_type: str | None) -> str:
    """
    Validate uploaded file bytes. Returns the normalized content-type. Raises
    SourceValidationError. The browser-declared content-type is trusted only to
    the allowlist; the container's Pillow decode is the real format gate.
    """
    if not data:
        raise SourceValidationError("uploaded file is empty")
    if len(data) > IMAGE_SOURCE_MAX_BYTES:
        raise SourceValidationError(
            f"uploaded file too large: {len(data)} > {IMAGE_SOURCE_MAX_BYTES}"
        )
    ctype = (content_type or "").split(";")[0].strip().lower()
    if ctype not in _ALLOWED_SOURCE_TYPES:
        raise SourceValidationError(
            f"uploaded content-type {ctype!r} not an accepted image "
            f"(allowed: jpg, jpeg, png, webp, avif)"
        )
    return ctype


# ── 2. In-process crop call (no HTTP, no ML; runs in this backend) ───────────

def process_image(*, image_bytes: bytes, angle: str) -> list[ProcessedRender]:
    """
    Tight-crop an ALREADY background-removed image IN-PROCESS via
    crop_processor.process() (no background removal, no ML). Returns the
    processed WebP render(s) with bytes in hand. Raises ImageProcessingError.

    CPU-bound but light (pure geometry). Routes call it via asyncio.to_thread.
    """
    try:
        results = crop_processor.process(image_bytes, angle)  # type: ignore[arg-type]
    except ValueError as exc:
        raise ImageProcessingError(str(exc)) from exc
    except Exception as exc:  # decode failure
        logger.exception("in-process image crop failed")
        raise ImageProcessingError(f"processing failed: {exc}") from exc

    renders: list[ProcessedRender] = []
    for r in results:
        renders.append(
            ProcessedRender(
                angle_label=r.angle_label,
                image_type_id=r.image_type_id,
                webp_bytes=r.webp_bytes,
                short_hash=hashlib.sha256(r.webp_bytes).hexdigest()[:8],
                width=r.width,
                height=r.height,
                size_bytes=len(r.webp_bytes),
            )
        )
    logger.info("process_image: angle=%s -> %d render(s)", angle, len(renders))
    return renders


# ── 3. Temp disk (processed WebP between drop and approve) ───────────────────

def _ensure_temp_dir() -> str:
    os.makedirs(IMAGE_STAGING_TEMP_DIR, exist_ok=True)
    return IMAGE_STAGING_TEMP_DIR


def write_temp(webp_bytes: bytes) -> str:
    """Write processed WebP to temp disk, return the absolute path."""
    d = _ensure_temp_dir()
    path = os.path.join(d, f"{uuid.uuid4().hex}.webp")
    with open(path, "wb") as f:
        f.write(webp_bytes)
    return path


def read_temp(path: str) -> bytes:
    """Read processed WebP back from temp disk (for upload on approve)."""
    with open(path, "rb") as f:
        return f.read()


_EXT_BY_CTYPE = {
    "image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png",
    "image/webp": ".webp", "image/avif": ".avif",
}


def write_temp_original(raw: bytes, content_type: str | None) -> str:
    """
    Persist the ORIGINAL (pre-crop) bytes to temp disk so the review UI can show
    the source alongside the cropped result. Returns the absolute path. Extension
    is chosen from the content-type so the browser renders it correctly.
    """
    d = _ensure_temp_dir()
    ext = _EXT_BY_CTYPE.get((content_type or "").lower(), ".img")
    path = os.path.join(d, f"orig_{uuid.uuid4().hex}{ext}")
    with open(path, "wb") as f:
        f.write(raw)
    return path


def read_temp_original(path: str) -> bytes:
    """Read the stored original back (for the /original preview route)."""
    with open(path, "rb") as f:
        return f.read()


def delete_temp(path: str | None) -> None:
    """Best-effort temp cleanup; never raises."""
    if not path:
        return
    try:
        os.remove(path)
    except OSError:
        pass


# ── 4. Bunny upload (on APPROVE only) + URL helpers ─────────────────────────

def canonical_storage_path(model_id: int, color: str | None, angle_label: str, short_hash: str) -> str:
    """
    Zone-relative canonical path. Includes the hash so re-approving a different
    render for the same slot doesn't collide with an already-served object.
        {model_id}/{color_slug}/{angle}__{hash}.webp
    """
    color_slug = slugify(color) if color else ""
    color_slug = color_slug or "default"
    return f"{model_id}/{color_slug}/{angle_label}__{short_hash}.webp"


def public_url(storage_path: str) -> str:
    """Public pull-zone URL for a zone-relative path."""
    rel = storage_path.lstrip("/")
    if not BUNNY_CDN_BASE:
        return f"/{rel}"
    return f"{BUNNY_CDN_BASE}/{rel}"


def upload_to_bunny(webp_bytes: bytes, storage_path: str) -> str:
    """
    PUT the processed WebP to the Bunny storage zone at storage_path and return
    the public CDN URL. Called ONLY on approve. Raises BunnyUploadError.
    """
    if not BUNNY_STORAGE_URL or not BUNNY_STORAGE_KEY:
        raise BunnyUploadError("BUNNY_STORAGE_URL / BUNNY_STORAGE_KEY not configured.")

    rel = storage_path.lstrip("/")
    url = f"{BUNNY_STORAGE_URL}/{rel}"
    try:
        resp = httpx.put(
            url,
            content=webp_bytes,
            headers={"AccessKey": BUNNY_STORAGE_KEY, "Content-Type": "image/webp"},
            timeout=_UPLOAD_TIMEOUT,
        )
        resp.raise_for_status()
    except httpx.HTTPError as exc:
        raise BunnyUploadError(f"Bunny upload failed for {rel}: {exc}") from exc

    logger.info("upload_to_bunny: %s (%d bytes)", rel, len(webp_bytes))
    return public_url(rel)
