"""
C8 — In-process image crop processor (admin backend).

The admin always supplies an ALREADY background-removed (transparent) image.
This module does NOT remove backgrounds — it trusts the alpha channel the admin
provides and does the deterministic geometry: optional hole-fill, optional
front/back split, and a TIGHT crop to the furthest-most opaque points, then
WebP q85 encoding. image_ingest_client calls process() directly (no HTTP, no ML).

(There is no rembg / ML dependency — background removal happens OUTSIDE the
system, on whatever tool the admin chooses, and only the transparent result is
ingested here for cropping and storage.)

Pipeline:
    provided-alpha -> hole-fill -> (alpha-gap slice if front_back)
    -> TIGHT crop to the furthest-most opaque points of all WANTED content
       (phone + kept accessories like a stylus; faint fringe + specks excluded)
    -> WebP q85 in-memory

No padding. No fixed canvas / aspect ratio. Each render's output size is decided
by the device itself. Inputs are curated by the admin.
"""
from __future__ import annotations

import io
import logging
from dataclasses import dataclass
from typing import Literal

import numpy as np
from PIL import Image
from scipy import ndimage

logger = logging.getLogger(__name__)

Angle = Literal["front", "back", "front_back", "other"]

# WebP quality — matches app/utils/image_utils.py (q85) so every image in the
# system is encoded identically.
_WEBP_QUALITY = 85

# A pixel counts as "opaque" for bounding if its alpha exceeds this. Using a
# small cutoff (not >0) means faint semi-transparent fringe left by a removal
# tool does NOT inflate the crop box — only solidly-present pixels set the edges.
_ALPHA_OPAQUE_CUTOFF = 24  # 0..255

# Minimum share of total foreground pixels a connected blob must hold to be
# counted as WANTED content (phone body, or an accessory like a stylus) rather
# than a fringe crumb / leftover speck. A slim stylus is ~2-15% of foreground;
# a speck is well under 1%. 0.02 keeps styli while dropping specks.
_BLOB_MIN_SHARE = 0.02

# angle -> image_type_id, against the live mobile_specs.lookup_image_types:
#   1 = Front View, 2 = Back View. "other" carries no fixed type — the admin
# assigns image_type_id at review. front_back splits into front->1 + back->2.
_ANGLE_TO_IMAGE_TYPE: dict[str, int | None] = {
    "front": 1,
    "back": 2,
    "other": None,
}


@dataclass
class ProcessedImage:
    """One processed render: transparent-background WebP + its dimensions."""
    angle_label: str
    image_type_id: int | None
    webp_bytes: bytes
    width: int
    height: int


def _to_rgba(raw: bytes) -> Image.Image:
    """Decode arbitrary input bytes to RGBA. Raises on undecodable input."""
    img = Image.open(io.BytesIO(raw))
    img.load()  # force decode now so a truncated/HTML payload fails here, loudly
    return img.convert("RGBA")


def _opaque_mask(arr: np.ndarray) -> np.ndarray:
    """Boolean foreground mask: alpha above the fringe cutoff."""
    return arr[:, :, 3] > _ALPHA_OPAQUE_CUTOFF


def _fill_alpha_holes(alpha: np.ndarray) -> np.ndarray:
    """
    A removal tool sometimes leaves an interior transparent hole in a glass/
    reflective patch. Flood-fill from the border; anything the outside can't
    reach is interior -> force opaque.
    """
    return ndimage.binary_fill_holes(alpha)


def _labelled_blobs(alpha_bool: np.ndarray) -> tuple[np.ndarray, int]:
    """Connected-component label the foreground. Returns (labels, count)."""
    labels, count = ndimage.label(alpha_bool)
    return labels, count


def _significant_blobs(labels: np.ndarray, count: int) -> list[int]:
    """
    Return label-ids whose pixel share exceeds _BLOB_MIN_SHARE, sorted
    left-to-right by centroid x. Filters out specks and fringe crumbs.
    """
    if count == 0:
        return []
    total = int((labels > 0).sum())
    if total == 0:
        return []
    keep: list[tuple[float, int]] = []
    for lid in range(1, count + 1):
        mask = labels == lid
        share = int(mask.sum()) / total
        if share < _BLOB_MIN_SHARE:
            continue
        xs = np.nonzero(mask.any(axis=0))[0]
        centroid_x = float(xs.mean())
        keep.append((centroid_x, lid))
    keep.sort(key=lambda t: t[0])
    return [lid for _, lid in keep]


def _split_columns(alpha_bool: np.ndarray) -> list[tuple[int, int]]:
    """
    Robust front/back split: cut at the GAP between the two phone blobs, not a
    blind width // 2. Falls back to width // 2 only when we don't find exactly
    two significant blobs.
    """
    width = alpha_bool.shape[1]
    labels, count = _labelled_blobs(alpha_bool)
    blobs = _significant_blobs(labels, count)

    if len(blobs) == 2:
        left_lid, right_lid = blobs[0], blobs[1]
        left_cols = np.nonzero((labels == left_lid).any(axis=0))[0]
        right_cols = np.nonzero((labels == right_lid).any(axis=0))[0]
        gap_start = int(left_cols.max())
        gap_end = int(right_cols.min())
        if gap_end > gap_start:
            cut = (gap_start + gap_end) // 2
            logger.info("front_back split by alpha gap at x=%d", cut)
            return [(0, cut), (cut, width)]

    logger.info(
        "front_back split falling back to width//2 (found %d significant blobs)",
        len(blobs),
    )
    mid = width // 2
    return [(0, mid), (mid, width)]


def _crop_tight(img_rgba: Image.Image) -> Image.Image:
    """
    Crop to the furthest-most opaque points of all WANTED content, with NO
    padding. Keeps every significant blob (phone + accessories like a stylus),
    drops specks/fringe. The box is the tightest rectangle enclosing all kept
    blobs, so a stylus to one side sets that edge while the phone sets the others.
    """
    arr = np.array(img_rgba)
    alpha_bool = _opaque_mask(arr)
    if not alpha_bool.any():
        return img_rgba  # fully transparent; caller decides whether to reject

    labels, count = _labelled_blobs(alpha_bool)
    total = int(alpha_bool.sum())
    x0s: list[int] = []
    y0s: list[int] = []
    x1s: list[int] = []
    y1s: list[int] = []
    for lid in range(1, count + 1):
        mask = labels == lid
        if int(mask.sum()) / total < _BLOB_MIN_SHARE:
            continue  # speck / fringe crumb — exclude from the box
        ys, xs = np.nonzero(mask)
        x0s.append(int(xs.min())); x1s.append(int(xs.max()))
        y0s.append(int(ys.min())); y1s.append(int(ys.max()))

    if not x0s:
        bbox = img_rgba.getbbox()
        return img_rgba.crop(bbox) if bbox else img_rgba

    # +1 on the far edges because PIL crop's box is right/bottom-exclusive.
    box = (min(x0s), min(y0s), max(x1s) + 1, max(y1s) + 1)
    return img_rgba.crop(box)


def _encode_webp(img_rgba: Image.Image) -> tuple[bytes, int, int]:
    """Encode to WebP q85 in-memory, preserving alpha. Returns (bytes, w, h)."""
    buf = io.BytesIO()
    img_rgba.save(buf, format="WEBP", quality=_WEBP_QUALITY, method=6)
    return buf.getvalue(), img_rgba.width, img_rgba.height


def _apply_hole_fill(arr: np.ndarray) -> np.ndarray:
    """
    Return an alpha channel where interior transparent holes are forced opaque
    (255) while the ORIGINAL alpha is preserved everywhere it was already present
    (so anti-aliased edges keep their softness). Pixels outside the filled region
    stay transparent.

    interior-hole = filled(opaque) AND originally-not-opaque -> set 255
    original body = originally-opaque                        -> keep original alpha
    outside       = not filled                               -> 0
    """
    orig_alpha = arr[:, :, 3]
    opaque = _opaque_mask(arr)              # originally solid
    filled = _fill_alpha_holes(opaque)     # solid + interior holes
    interior_holes = filled & ~opaque
    out = np.where(opaque, orig_alpha, 0).astype(np.uint8)
    out = np.where(interior_holes, 255, out).astype(np.uint8)
    return out


def _normalize_single(rgba: Image.Image) -> tuple[bytes, int, int]:
    """Hole-fill -> tight crop (no pad) -> encode one RGBA image (alpha provided)."""
    arr = np.array(rgba)
    arr[:, :, 3] = _apply_hole_fill(arr)
    fixed = Image.fromarray(arr, mode="RGBA")
    cropped = _crop_tight(fixed)
    return _encode_webp(cropped)


def _render_plan(angle: Angle, n_renders: int) -> list[tuple[str, int | None]]:
    """
    Map processed outputs to (angle_label, image_type_id) pairs.
    front_back -> [(front, 1), (back, 2)] when the split produced exactly 2;
    a degenerate split yields generic labels with image_type_id=None.
    """
    if angle == "front_back":
        if n_renders == 2:
            return [("front", 1), ("back", 2)]
        return [(f"front_back_{i}", None) for i in range(n_renders)]
    return [(angle, _ANGLE_TO_IMAGE_TYPE[angle])]


def process(raw: bytes, angle: Angle) -> list[ProcessedImage]:
    """
    Full C8 crop pipeline for one ALREADY background-removed image.

    Trusts the provided alpha channel (no background removal). Returns a LIST
    because a `front_back` source yields two renders (front, back); every other
    angle yields exactly one. Each ProcessedImage carries its angle_label +
    image_type_id so the caller can write staging/images rows.
    """
    if angle not in ("front", "back", "front_back", "other"):
        raise ValueError(f"bad angle: {angle!r}")

    img = _to_rgba(raw)

    if angle != "front_back":
        webp, w, h = _normalize_single(img)
        label, type_id = _render_plan(angle, 1)[0]
        return [ProcessedImage(label, type_id, webp, w, h)]

    # front_back: hole-fill the whole thing first so the split sees clean blobs,
    # then slice by the alpha gap, then normalize each half independently.
    arr = np.array(img)
    alpha_bool = _fill_alpha_holes(_opaque_mask(arr))
    arr[:, :, 3] = _apply_hole_fill(arr)
    filled_img = Image.fromarray(arr, mode="RGBA")

    ranges = _split_columns(alpha_bool)
    plan = _render_plan("front_back", len(ranges))
    out: list[ProcessedImage] = []
    for (label, type_id), (x0, x1) in zip(plan, ranges):
        half = filled_img.crop((x0, 0, x1, filled_img.height))
        webp, w, h = _normalize_single(half)
        out.append(ProcessedImage(label, type_id, webp, w, h))
    return out
