"""
Phase 7 — URL Registry Status Updates

Task 7.1:
    get_url_registry_row()   — Fetch the full url_registry row for a (brand, model, site).
    claim_for_scraping()     — Atomic single-UPDATE lock: sets 'currently_scraping' only if not
                               already claimed. Avoids race conditions from SELECT+UPDATE patterns.
    set_status_scraped_raw() — Mark the URL as successfully scraped.
    set_status_not_scraped() — Release the lock on failure, allowing future retries.
"""

import re
from app.core.supabase_client import get_client
from app.services.video_relevance_filter import _normalize_text

# ---------------------------------------------------------------------------
# Task 7.1a — Fetch row
# ---------------------------------------------------------------------------

async def get_url_registry_row(brand: str, model_name: str, site_name: str) -> dict:
    """
    Fetches the full url_registry row matching (brand, model_name, site_name).

    Returns the row as a dict.

    Raises:
        ValueError: If no matching row is found.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("url_registry")
        .select("*")
        .eq("brand", brand)
        .eq("model_name", model_name)
        .eq("site_name", site_name)
        .execute()
    )

    if not result.data:
        raise ValueError(
            f"No url_registry row found for brand={brand!r}, "
            f"model_name={model_name!r}, site_name={site_name!r}."
        )

    return result.data[0]


# ---------------------------------------------------------------------------
# Task 7.1b — Atomic claim
# ---------------------------------------------------------------------------

async def claim_for_scraping(url_id: int) -> bool:
    """
    Atomically sets status = 'currently_scraping' ONLY IF the current status
    is NOT already 'currently_scraping'.

    Uses a single UPDATE with a WHERE clause — NOT a separate SELECT + UPDATE.
    The two-step approach has a race condition where two simultaneous requests
    can both read 'not_scraped' and both proceed. This implementation prevents that.

    SQL equivalent:
        UPDATE pipeline.url_registry
        SET    status = 'currently_scraping', updated_at = NOW()
        WHERE  url_id = {url_id}
          AND  status != 'currently_scraping'
        RETURNING url_id

    Note: statuses 'scraped_raw' and 'stored_mainDB' ARE claimable — the Admin UI
    shows a warning popup before re-scraping, but the backend does not block it.

    Returns:
        True  — row was claimed (status was updated).
        False — row was already 'currently_scraping'; no update was made.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("url_registry")
        .update({"status": "currently_scraping"})
        .eq("url_id", url_id)
        .neq("status", "currently_scraping")
        .execute()
    )

    # If RETURNING returned a row, the update succeeded (claim granted).
    return bool(result.data)


# ---------------------------------------------------------------------------
# Task 7.1c — Status setters
# ---------------------------------------------------------------------------

async def set_status_scraped_raw(url_id: int) -> None:
    """
    Sets status = 'scraped_raw'.
    Called by the orchestrator after a successful upload (raw file is in Storage).
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("url_registry")
        .update({"status": "scraped_raw"})
        .eq("url_id", url_id)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"set_status_scraped_raw() failed — url_id={url_id} not found or not updated."
        )


async def set_status_not_scraped(url_id: int) -> None:
    """
    Sets status = 'not_scraped'.
    Called by the orchestrator on failure to release the lock and allow retry.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("url_registry")
        .update({"status": "not_scraped"})
        .eq("url_id", url_id)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"set_status_not_scraped() failed — url_id={url_id} not found or not updated."
        )


# ---------------------------------------------------------------------------
# YouTube pipeline — Canonical anchor resolver
# ---------------------------------------------------------------------------

# ===========================================================================
# YouTube anchor resolution  (migration 084 — the phone IS the anchor)
# ===========================================================================
# Before 084, YouTube keyed all its per-phone work off the gsmarena url_registry
# row (get_gsmarena_anchor below), which HARD-FAILED for the 25 phones with no
# gsmarena row and blocked single-source phones (e.g. an Apple-official-only
# iPhone). Post-084 the phone has a first-class identity (phone_lifecycle.phone_id)
# and the anchor is resolved from the phone's own url_registry rows with a
# priority order, so a phone with ANY url can run YouTube enrichment.
#
# The YouTube tables (youtube_search_log / _cache_raw / _candidate_pool /
# youtube_video_url_registry) are still keyed by url_registry_id during the EXPAND
# phase, so the anchor resolver returns a SINGLE url_registry row (the anchor) and
# existing data stays valid. For phones that HAVE a gsmarena row, the anchor is
# still that same gsmarena row -> the S25 Ultra's existing 65 videos remain keyed
# correctly. The per-subsystem cutover to phone_id keying is a later migration.

# Anchor preference order: gsmarena first (back-compat with existing YouTube data),
# then any official site, then the earliest-registered row.
_ANCHOR_OFFICIAL_SUFFIXES = ("_official", "_direct_scrape", "_one_click")
_ANCHOR_OFFICIAL_PREFIXES = ("samsung_specs_",)


def _pick_anchor_row(rows: list[dict]) -> dict | None:
    """
    Choose the YouTube anchor row from a phone's url_registry rows by preference:
      1. gsmarena (keeps pre-084 YouTube data valid)
      2. an official site row
      3. the earliest-registered row (lowest url_id)
    Returns None if the phone has no rows at all.
    """
    if not rows:
        return None
    for r in rows:
        if (r.get("site_name") or "").lower() == "gsmarena":
            return r
    for r in rows:
        sn = (r.get("site_name") or "").lower()
        if sn.endswith(_ANCHOR_OFFICIAL_SUFFIXES) or sn.startswith(_ANCHOR_OFFICIAL_PREFIXES):
            return r
    return sorted(rows, key=lambda r: r.get("url_id", 1 << 62))[0]


async def resolve_phone_id(brand: str, model_name: str) -> int:
    """
    Resolve the phone_lifecycle.phone_id for a (brand, model_name), matching on the
    case-fold-safe generated natural key. Raises ValueError if the phone is not
    registered (no phone_lifecycle row).
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_lifecycle")
        .select("phone_id")
        .eq("brand_key", (brand or "").strip().lower())
        .eq("model_key", (model_name or "").strip().lower())
        .limit(1)
        .execute()
    )
    if not result.data:
        raise ValueError(
            f"No phone_lifecycle row for {brand!r} {model_name!r}. Register the "
            f"phone (add at least one URL) before running YouTube enrichment."
        )
    return result.data[0]["phone_id"]


async def get_youtube_anchor_by_phone_id(phone_id: int) -> dict:
    """
    Resolve the YouTube anchor url_registry row for a phone_id.

    Unlike the old get_gsmarena_anchor, this NEVER hard-fails on a missing
    gsmarena row: any registered URL makes the phone YouTube-eligible. It only
    raises if the phone has literally no url_registry rows (nothing to anchor to).

    Returns the full anchor url_registry row (so callers keep using anchor['url_id']
    exactly as before).
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("url_registry")
        .select("*")
        .eq("phone_id", phone_id)
        .execute()
    )
    anchor = _pick_anchor_row(result.data or [])
    if anchor is None:
        raise ValueError(
            f"No url_registry rows for phone_id={phone_id}; cannot resolve a "
            f"YouTube anchor. Register at least one URL for this phone first."
        )
    return anchor


async def get_youtube_anchor(brand: str, model_name: str) -> dict:
    """
    Convenience: resolve phone_id from (brand, model_name) then its anchor row.
    This is the drop-in replacement for get_gsmarena_anchor at call sites that
    only have brand/model on hand.
    """
    phone_id = await resolve_phone_id(brand, model_name)
    return await get_youtube_anchor_by_phone_id(phone_id)


async def get_gsmarena_anchor(brand: str, model_name: str) -> dict:
    """
    DEPRECATED (migration 084). Kept as a thin shim so existing call sites keep
    working during the anchor cutover. Delegates to get_youtube_anchor, which
    resolves the anchor from the phone's rows (gsmarena > official > earliest)
    instead of hard-requiring a gsmarena row.

    New code should call resolve_phone_id + get_youtube_anchor_by_phone_id (or
    get_youtube_anchor) directly. This shim will be removed once all YouTube
    callers are migrated.
    """
    return await get_youtube_anchor(brand, model_name)


async def check_connectivity_variants(brand: str, model_name: str) -> dict:
    """
    Checks if this phone exists in both 4G and 5G variants in the registry.
    Shared "base model" is identified by stripping 4G/5G suffixes.

    Returns:
        {"has_4g": bool, "has_5g": bool}
    """
    # 1. Identify base model name by stripping connectivity tokens and normalizing
    base_model = _normalize_text(
        re.sub(r'\b(4g|5g)\b', '', model_name, flags=re.IGNORECASE)
    )

    # 2. Fetch all models for this brand to find variants sharing the same base
    result = (
        get_client()
        .schema("pipeline")
        .table("url_registry")
        .select("model_name")
        .eq("brand", brand)
        .execute()
    )

    models = [r["model_name"] for r in result.data or []]

    has_4g = False
    has_5g = False

    # 3. Detect if any model variants share the same base name and have 4G/5G tokens
    for m in models:
        # Strip connectivity from each model in DB and normalize for robust comparison
        m_base = _normalize_text(
            re.sub(r'\b(4g|5g)\b', '', m, flags=re.IGNORECASE)
        )
        if m_base.lower() == base_model.lower():
            if re.search(r'\b4g\b', m, re.IGNORECASE):
                has_4g = True
            if re.search(r'\b5g\b', m, re.IGNORECASE):
                has_5g = True

    return {
        "has_4g": has_4g,
        "has_5g": has_5g
    }
