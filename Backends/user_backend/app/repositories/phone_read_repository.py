"""
Task U5.1 — Phone Read Repository

READ-ONLY access to mobile_specs and pipeline schemas.
This repository NEVER writes to mobile_specs or pipeline — enforced at DB level
by the user_backend_rw role (SELECT only on these schemas).
"""

from __future__ import annotations

import asyncio
import logging

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


def filter_candidate_variants(
    budget_max_effective: int | None,
    brand_include: list[str],
    brand_exclude: list[str],
    *,
    min_storage: int | None = None,
    min_update_years: int | None = None,
    min_battery_capacity: int | None = None,
    charger_required: bool = False,
    ios_only: bool = False,
) -> dict[int, list[dict]]:
    """
    Variant-aware hard filter. Returns {model_id: [qualifying variant rows]} for
    every phone with AT LEAST ONE variant satisfying all active constraints.

    A VARIANT qualifies when:
      - launch_price <= budget_max_effective   (price ceiling, inclusive; None = no cap)
      - storage_capacity >= min_storage        (at-least storage, inclusive; None = skip)
    A PHONE qualifies when any of its variants qualifies AND the phone passes the
    phone-level gates:
      - brand_include / brand_exclude           (brand membership)
      - ios_only                                (Apple-only iOS gate)
      - min_update_years                        (os_and_security.os_update_years >=)
      - min_battery_capacity                    (charging_specs.battery_capacity >=, mAh)
      - charger_required                        (charging_specs.charger_in_box = true)

    Storage/price are per-VARIANT. Update-years, battery capacity, charger-in-box,
    and brand are per-PHONE (one row per model in their respective tables).
    """
    client = get_client()

    brand_include_ids: list[int] = []
    brand_exclude_ids: list[int] = []
    if brand_include:
        res = client.schema("public").table("brands").select("brand_id,brand_name").in_("brand_name", brand_include).execute()
        brand_include_ids = [r["brand_id"] for r in (res.data or [])]
    if brand_exclude:
        res = client.schema("public").table("brands").select("brand_id,brand_name").in_("brand_name", brand_exclude).execute()
        brand_exclude_ids = [r["brand_id"] for r in (res.data or [])]

    apple_brand_ids: list[int] = []
    if ios_only:
        ares = client.schema("public").table("brands").select("brand_id,brand_name").eq("brand_name", "Apple").execute()
        apple_brand_ids = [r["brand_id"] for r in (ares.data or [])]

    # Query ALL variants (not just base) with their phone's brand. Price + storage
    # are filtered server-side at the VARIANT level.
    query = (
        client.schema("mobile_specs").table("variant")
        .select(
            "variant_id, model_id, ram_capacity, storage_capacity, launch_price, "
            "is_base_variant, phones!fk_variant_phone(brand_id, model_name)"
        )
    )
    if budget_max_effective is not None:
        query = query.lte("launch_price", budget_max_effective)
    if min_storage is not None:
        query = query.gte("storage_capacity", min_storage)
    result = query.execute()
    variant_rows = result.data or []

    # Group qualifying variants by phone, applying phone-level brand/iOS gates.
    by_phone: dict[int, list[dict]] = {}
    for row in variant_rows:
        phone_info = row.get("phones") or {}
        brand_id = phone_info.get("brand_id")
        model_id = row["model_id"]
        if brand_include_ids and brand_id not in brand_include_ids:
            continue
        if brand_exclude_ids and brand_id in brand_exclude_ids:
            continue
        if ios_only and apple_brand_ids and brand_id not in apple_brand_ids:
            continue
        by_phone.setdefault(model_id, []).append(row)

    # Update-years gate is per-phone (one row per model in os_and_security).
    if min_update_years is not None and by_phone:
        pre_ids = list(by_phone.keys())
        ores = (
            client.schema("mobile_specs").table("os_and_security")
            .select("model_id, os_update_years")
            .in_("model_id", pre_ids)
            .gte("os_update_years", min_update_years)
            .execute()
        )
        longevity_ok = {r["model_id"] for r in (ores.data or [])}
        by_phone = {mid: vs for mid, vs in by_phone.items() if mid in longevity_ok}

    # Battery-capacity and charger-in-box gates are also per-phone (one row per
    # model in charging_specs). Fetch once, filter both in memory.
    if (min_battery_capacity is not None or charger_required) and by_phone:
        pre_ids = list(by_phone.keys())
        cquery = (
            client.schema("mobile_specs").table("charging_specs")
            .select("model_id, battery_capacity, charger_in_box")
            .in_("model_id", pre_ids)
        )
        if min_battery_capacity is not None:
            cquery = cquery.gte("battery_capacity", min_battery_capacity)
        if charger_required:
            cquery = cquery.eq("charger_in_box", True)
        cres = cquery.execute()
        charging_ok = {r["model_id"] for r in (cres.data or [])}
        by_phone = {mid: vs for mid, vs in by_phone.items() if mid in charging_ok}

    # Sort each phone's qualifying variants cheapest-first for downstream
    # cheapest-qualifying selection.
    for mid in by_phone:
        by_phone[mid].sort(key=lambda v: (v.get("launch_price") or 0))

    logger.info(
        "filter_candidate_variants: budget_max=%s brand_include=%s brand_exclude=%s "
        "min_storage=%s min_update_years=%s min_battery=%s charger_req=%s ios_only=%s "
        "→ %d phones (%d qualifying variants)",
        budget_max_effective, brand_include, brand_exclude,
        min_storage, min_update_years, min_battery_capacity, charger_required, ios_only,
        len(by_phone), sum(len(v) for v in by_phone.values()),
    )
    return by_phone


def filter_candidates(
    budget_max_effective: int | None,
    brand_include: list[str],
    brand_exclude: list[str],
    *,
    min_storage: int | None = None,
    min_update_years: int | None = None,
    ios_only: bool = False,
) -> list[int]:
    """
    Thin wrapper returning only the qualifying model_ids (variant detail dropped).
    Kept for callers that don't need variant rows. Delegates to
    filter_candidate_variants so the variant-aware logic is the single source of
    truth (storage tested per-variant, not just on the base variant).
    """
    by_phone = filter_candidate_variants(
        budget_max_effective, brand_include, brand_exclude,
        min_storage=min_storage, min_update_years=min_update_years, ios_only=ios_only,
    )
    return list(by_phone.keys())


def get_inferred_specs(model_ids: list[int]) -> dict[int, dict]:
    if not model_ids:
        return {}
    result = get_client().schema("pipeline").table("inferred_specs").select("*").in_("model_id", model_ids).execute()
    return {row["model_id"]: row for row in (result.data or [])}


async def get_phone_cards(model_ids: list[int]) -> list[dict]:
    """
    Fetch display cards for a list of model_ids: name, brand, launch_date, primary
    image, base price, and the FULL variant list (so the recommender can show all
    qualifying variants inside one card).

    Phones, variants, and images are fetched concurrently via asyncio.gather.
    """
    if not model_ids:
        return []

    client = get_client()

    phones_res, variants_res, images_res, charging_res = await asyncio.gather(
        asyncio.to_thread(lambda: client.schema("mobile_specs").table("phones").select("model_id, model_name, brand_id, launch_date").in_("model_id", model_ids).execute()),
        asyncio.to_thread(lambda: client.schema("mobile_specs").table("variant").select("variant_id, model_id, ram_capacity, storage_capacity, launch_price, is_base_variant").in_("model_id", model_ids).execute()),
        asyncio.to_thread(lambda: client.schema("mobile_specs").table("images").select("model_id, cdn_url").in_("model_id", model_ids).eq("is_primary", True).execute()),
        asyncio.to_thread(lambda: client.schema("mobile_specs").table("charging_specs").select("model_id, charger_in_box").in_("model_id", model_ids).execute()),
    )

    phones = {r["model_id"]: r for r in (phones_res.data or [])}
    charger_map = {r["model_id"]: r.get("charger_in_box") for r in (charging_res.data or [])}

    # Group ALL variants per phone (cheapest-first), and find the base price.
    variants_by_phone: dict[int, list[dict]] = {}
    base_price_map: dict[int, float] = {}
    for v in (variants_res.data or []):
        variants_by_phone.setdefault(v["model_id"], []).append(v)
        if v.get("is_base_variant"):
            base_price_map[v["model_id"]] = v.get("launch_price")
    for mid in variants_by_phone:
        variants_by_phone[mid].sort(key=lambda x: (x.get("launch_price") or 0))
        # Fallback base price = cheapest variant if no flag set.
        if mid not in base_price_map and variants_by_phone[mid]:
            base_price_map[mid] = variants_by_phone[mid][0].get("launch_price")

    image_map: dict[int, str] = {}
    for r in (images_res.data or []):
        if r["model_id"] not in image_map:
            image_map[r["model_id"]] = r["cdn_url"]

    brand_ids = list({r["brand_id"] for r in phones.values()})
    brands_res = await asyncio.to_thread(lambda: client.schema("public").table("brands").select("brand_id, brand_name").in_("brand_id", brand_ids).execute())
    brand_map = {r["brand_id"]: r["brand_name"] for r in (brands_res.data or [])}

    cards: list[dict] = []
    for mid in model_ids:
        phone = phones.get(mid, {})
        cards.append({
            "model_id":     mid,
            "model_name":   phone.get("model_name"),
            "brand_name":   brand_map.get(phone.get("brand_id")),
            "launch_price": base_price_map.get(mid),   # base/cheapest variant price
            "launch_date":  phone.get("launch_date") or None,
            "image_url":    image_map.get(mid),
            "all_variants": variants_by_phone.get(mid, []),  # full variant list
            "charger_in_box": charger_map.get(mid),          # for disclosure
        })
    return cards
