"""
Register Phones API Router  (migration 084)  —  prefix /admin/registry

The data-entry front door that sits BEFORE the scraper page. Lets an admin add
source URLs to pipeline.url_registry for both brand-new phones and existing ones,
one or many URLs at a time. Creating the first URL for a phone auto-creates its
pipeline.phone_lifecycle row (resolve-or-create), so "the phone exists" == "it has
at least one registered URL", which is exactly the gate the YouTube page uses.

Endpoints:
    GET  /admin/registry/site-templates            -> dropdown source, brand-filtered
    POST /admin/registry/phones                     -> resolve-or-create phone + bulk URL insert
    GET  /admin/registry/phone?brand=&model_name=   -> current registration state for a phone

DESIGN (per the migration-084 decisions)
  - Phone identity is (brand_key, model_key) via phone_lifecycle. resolve_or_create
    handles all four scenarios uniformly (new/existing phone x single/multi URL).
  - Samsung has 5 official templates (era-dependent): the admin PICKS which one.
    Every other brand has exactly one official template, auto-mapped. The three
    universal aggregators (gsmarena, smartprix, devicespecifications) are always
    offered.
  - URL is validated per-template (host hard-fail, shape soft-warn, Wayback-aware,
    Pixel identifier required) by services.url_validation. No random strings.
  - Adding a URL to an already-scraped phone drops its scrape_status complete->partial
    automatically via the DB trigger from migration 084 (no code needed here).
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, field_validator

from app.core.auth_deps import require_admin, get_current_admin
from app.core.activity_log import log_action
from app.core.rate_limiter import limiter
from app.core.supabase_client import get_client
from app.repositories import phone_lifecycle_repository as pl_repo
from app.services.url_validation import validate_source_url

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/admin/registry",
    tags=["registry"],
    dependencies=[Depends(require_admin)],
)

# The three universal aggregators, offered for every brand.
_UNIVERSAL_SITES = ("gsmarena", "smartprix", "devicespecifications")

# Map a phone brand (as spelled in url_registry.brand) to its OFFICIAL site_name(s).
# Samsung intentionally lists all five era templates so the admin chooses; every
# other brand maps to exactly one, which the UI can auto-select.
# Brand match is case-insensitive (see _official_sites_for_brand).
_BRAND_OFFICIAL_SITES: dict[str, tuple[str, ...]] = {
    "samsung": (
        "samsung_direct_scrape",
        "samsung_one_click",
        "samsung_specs_expand_2019_2020",
        "samsung_specs_expand_2020_2023",
        "samsung_specs_expand_2023_2026",
    ),
    "apple": ("apple_official",),
    "oneplus": ("oneplus_official",),
    "oppo": ("oppo_official",),
    "vivo": ("vivo_official",),
    "iqoo": ("iqoo_official",),
    "realme": ("realme_official",),
    "poco": ("poco_official",),
    "xiaomi": ("xiaomi_and_redmi_official",),
    "redmi": ("xiaomi_and_redmi_official",),
    "motorola": ("motorola_official",),
    "nothing": ("nothing_official",),
    "cmf": ("nothing_official",),
    "google": ("google_pixel_newer",),   # newer default; older is offered too if pixel
    "pixel": ("google_pixel_newer",),
}


def _official_sites_for_brand(brand: str) -> tuple[str, ...]:
    key = (brand or "").strip().lower()
    # Google/Pixel: offer both era templates so the admin can pick legacy models.
    if key in ("google", "pixel"):
        return ("google_pixel_newer", "google_pixel_older")
    return _BRAND_OFFICIAL_SITES.get(key, ())


# ---------------------------------------------------------------------------
# GET /admin/registry/site-templates
# ---------------------------------------------------------------------------

@router.get("/site-templates")
async def get_site_templates(
    brand: str | None = Query(None, description="If given, narrows the official template(s) to this brand."),
):
    """
    Returns the site templates the Register Phones dropdown should offer.

    Response:
      {
        "official":   [ {site_name, display_name, requires_identifier}, ... ],
        "aggregators":[ {site_name, display_name, requires_identifier}, ... ],
        "samsung_multi": bool   # true when brand is Samsung (admin must pick one of 5)
      }

    Without brand: returns ALL active templates split into official vs aggregator
    (useful for a full picker). With brand: official is narrowed to that brand's
    template(s); aggregators are always the three universal sites.
    """
    client = get_client()
    try:
        result = await asyncio.to_thread(
            lambda: client.schema("pipeline")
            .table("lookup_source_registry")
            .select("site_name, display_name, is_active")
            .eq("is_active", True)
            .execute()
        )
    except Exception as exc:
        logger.error("get_site_templates DB error: %s", exc)
        raise HTTPException(status_code=500, detail=f"DB error: {exc}")

    rows = {r["site_name"]: r for r in (result.data or [])}

    def _entry(site_name: str) -> dict | None:
        r = rows.get(site_name)
        if not r:
            return None
        return {
            "site_name": r["site_name"],
            "display_name": r["display_name"],
            "requires_identifier": site_name in ("google_pixel_newer", "google_pixel_older"),
        }

    aggregators = [e for s in _UNIVERSAL_SITES if (e := _entry(s))]

    if brand:
        official_names = _official_sites_for_brand(brand)
        official = [e for s in official_names if (e := _entry(s))]
        samsung_multi = (brand.strip().lower() == "samsung")
    else:
        # No brand: every official template (anything not a universal aggregator).
        official = [
            _entry(s) for s in rows
            if s not in _UNIVERSAL_SITES and _entry(s)
        ]
        samsung_multi = False

    return {
        "official": official,
        "aggregators": aggregators,
        "samsung_multi": samsung_multi,
    }


# ---------------------------------------------------------------------------
# POST /admin/registry/phones
# ---------------------------------------------------------------------------

class RegisterUrlItem(BaseModel):
    site_name: str
    url: str
    scrape_identifier: str | None = None   # required only for google_pixel_* templates

    @field_validator("site_name", "url")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("must not be blank")
        return v.strip()


class RegisterPhoneRequest(BaseModel):
    model_config = {"protected_namespaces": ()}
    brand: str
    model_name: str
    urls: list[RegisterUrlItem]

    @field_validator("brand", "model_name")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("must not be blank")
        return v.strip()

    @field_validator("urls")
    @classmethod
    def _at_least_one(cls, v: list) -> list:
        if not v:
            raise ValueError("Provide at least one URL to register.")
        return v


@router.post("/phones")
@limiter.limit("30/minute")
async def register_phone(
    body: RegisterPhoneRequest,
    request: Request,
    admin: dict = Depends(get_current_admin),
):
    """
    Resolve-or-create a phone and register one or more source URLs against it.

    Handles all four scenarios uniformly:
      - new phone + multi URL   (e.g. Samsung S27 Ultra: official + smartprix + gsmarena)
      - new phone + single URL  (e.g. iPhone 19 Pro: apple_official only)
      - existing phone + multi  (e.g. S25 Ultra: add smartprix + gsmarena)
      - existing phone + single (e.g. iPhone 15 Pro: add smartprix)

    Flow:
      1. Validate each URL against its template (host hard-fail, shape soft-warn,
         Wayback-aware, Pixel identifier required). Any hard failure aborts the
         WHOLE request before any write (all-or-nothing on validation).
      2. resolve_or_create the phone_lifecycle row.
      3. Insert each url_registry row with the phone's phone_id and status
         'not_scraped'. Duplicates ((phone_id, site_name) already present) are
         SKIPPED and reported, not errored -- makes re-submission idempotent
         (scenario "official already present" just skips it).
      4. The scrape-rollup trigger fires per insert; scrape_status settles itself.

    Response:
      {
        "phone_id": int, "created": bool,
        "brand": str, "model_name": str,
        "registered": [ {site_name, url_id} ],
        "skipped_existing": [ {site_name, url_id} ],
        "warnings": [ {site_name, url, warnings:[...]} ]
      }

    Raises 400 (with per-URL detail) if any URL fails HARD validation.
    """
    client = get_client()

    # --- 1. Validate every URL first (all-or-nothing) ------------------------
    validated: list[dict] = []
    hard_errors: list[dict] = []
    warnings_out: list[dict] = []

    # Confirm each site_name is a real, active template up front.
    try:
        tmpl_result = await asyncio.to_thread(
            lambda: client.schema("pipeline")
            .table("lookup_source_registry")
            .select("site_name, is_active")
            .execute()
        )
    except Exception as exc:
        logger.error("register_phone template lookup DB error: %s", exc)
        raise HTTPException(status_code=500, detail=f"DB error: {exc}")
    active_sites = {r["site_name"] for r in (tmpl_result.data or []) if r.get("is_active")}

    seen_sites: set[str] = set()
    for item in body.urls:
        if item.site_name not in active_sites:
            hard_errors.append({
                "site_name": item.site_name, "url": item.url,
                "error": f"Unknown or inactive site template '{item.site_name}'.",
            })
            continue
        if item.site_name in seen_sites:
            hard_errors.append({
                "site_name": item.site_name, "url": item.url,
                "error": f"Duplicate site '{item.site_name}' in this request; a phone "
                         f"can have only one URL per site.",
            })
            continue
        seen_sites.add(item.site_name)

        vr = validate_source_url(item.site_name, item.url, item.scrape_identifier)
        if not vr.ok:
            hard_errors.append({
                "site_name": item.site_name, "url": item.url, "error": vr.error,
            })
            continue
        if vr.warnings:
            warnings_out.append({
                "site_name": item.site_name, "url": item.url, "warnings": vr.warnings,
            })
        validated.append({
            "site_name": item.site_name,
            "url": vr.normalized_url,
            "scrape_identifier": vr.scrape_identifier,
        })

    if hard_errors:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "URL_VALIDATION_FAILED",
                "message": "One or more URLs failed validation; no phone or URLs were registered.",
                "failures": hard_errors,
            },
        )

    # --- 2. resolve-or-create the phone -------------------------------------
    try:
        phone, created = await asyncio.to_thread(
            pl_repo.resolve_or_create_phone, body.brand, body.model_name
        )
    except Exception as exc:
        logger.error(
            "register_phone resolve_or_create failed brand=%r model=%r: %s",
            body.brand, body.model_name, exc,
        )
        raise HTTPException(status_code=500, detail=f"Phone resolve/create failed: {exc}")

    phone_id = phone["phone_id"]

    # --- 3. Fetch existing sites for this phone to skip duplicates -----------
    try:
        existing_result = await asyncio.to_thread(
            lambda: client.schema("pipeline")
            .table("url_registry")
            .select("url_id, site_name")
            .eq("phone_id", phone_id)
            .execute()
        )
    except Exception as exc:
        logger.error("register_phone existing-sites DB error phone_id=%s: %s", phone_id, exc)
        raise HTTPException(status_code=500, detail=f"DB error: {exc}")
    existing_by_site = {r["site_name"]: r["url_id"] for r in (existing_result.data or [])}

    registered: list[dict] = []
    skipped: list[dict] = []

    for v in validated:
        if v["site_name"] in existing_by_site:
            skipped.append({"site_name": v["site_name"], "url_id": existing_by_site[v["site_name"]]})
            continue

        insert_row = {
            "brand": phone["brand"],           # canonical display casing from phone_lifecycle
            "model_name": phone["model_name"],
            "url": v["url"],
            "site_name": v["site_name"],
            "status": "not_scraped",
            "phone_id": phone_id,
        }
        if v["scrape_identifier"]:
            insert_row["scrape_identifier"] = v["scrape_identifier"]

        try:
            ins = await asyncio.to_thread(
                lambda row=insert_row: client.schema("pipeline")
                .table("url_registry")
                .insert(row)
                .execute()
            )
        except Exception as exc:
            # A late duplicate (race) or other insert failure. Report per-URL but
            # don't unwind rows already inserted -- registration is additive and
            # each url_registry row is independently valid.
            logger.error(
                "register_phone insert failed phone_id=%s site=%s: %s",
                phone_id, v["site_name"], exc,
            )
            skipped.append({"site_name": v["site_name"], "url_id": None, "error": str(exc)})
            continue

        new_url_id = (ins.data or [{}])[0].get("url_id")
        registered.append({"site_name": v["site_name"], "url_id": new_url_id})

    logger.info(
        "register_phone: phone_id=%s created=%s registered=%d skipped=%d brand=%r model=%r",
        phone_id, created, len(registered), len(skipped), body.brand, body.model_name,
    )

    log_action(
        action_type="phone_register", admin=admin, request=request,
        target_kind="phone", target_id=phone_id,
        target_label=f"{phone['brand']} {phone['model_name']}".strip(),
        phone_id=phone_id,
        metadata={"created": created, "registered": len(registered),
                  "skipped": len(skipped)},
    )

    return {
        "phone_id": phone_id,
        "created": created,
        "brand": phone["brand"],
        "model_name": phone["model_name"],
        "registered": registered,
        "skipped_existing": skipped,
        "warnings": warnings_out,
    }


# ---------------------------------------------------------------------------
# GET /admin/registry/phone
# ---------------------------------------------------------------------------

@router.get("/phone")
async def get_phone_registration(
    brand: str = Query(..., description="Phone brand"),
    model_name: str = Query(..., description="Phone model name"),
):
    """
    Returns the current registration state for a phone: its phone_lifecycle row
    (if any) plus every url_registry source row and their per-source status.

    Used by the Register Phones page to show "this phone already has these sources"
    when the admin types a name that already exists. Returns registered=false with
    an empty sources list if the phone has never been registered.
    """
    phone = await asyncio.to_thread(pl_repo.find_phone, brand, model_name)
    if phone is None:
        return {"registered": False, "brand": brand, "model_name": model_name, "sources": []}

    client = get_client()
    try:
        srcs = await asyncio.to_thread(
            lambda: client.schema("pipeline")
            .table("url_registry")
            .select("url_id, site_name, url, status")
            .eq("phone_id", phone["phone_id"])
            .execute()
        )
    except Exception as exc:
        logger.error("get_phone_registration DB error phone_id=%s: %s", phone["phone_id"], exc)
        raise HTTPException(status_code=500, detail=f"DB error: {exc}")

    return {
        "registered": True,
        "phone_id": phone["phone_id"],
        "brand": phone["brand"],
        "model_name": phone["model_name"],
        "scrape_status": phone["scrape_status"],
        "commit_status": phone["commit_status"],
        "sources": srcs.data or [],
    }
