"""
spec_assembler.py — Reusable phone-spec assembly (display-ready JSON).

WHY THIS EXISTS
---------------
The full display-formatted spec for a phone used to be computed inside the
FastAPI endpoint `admin_backend/app/api/products.py::get_product_spec`. That is
fine for the admin page (which always reads LIVE, raw data so edits show
immediately), but it takes ~20-25s even parallelized — far too slow for a user.

So the assembly logic is extracted here into plain reusable functions:

    assemble_spec_json(client, model_id) -> dict | None
        Full display-ready spec (the exact shape the admin product page renders).
        Pure mobile_specs display data. NO Run C / Run B data.

    build_card(blob, *, model_id, raw) -> dict
        The lightweight listing/filter-index card subset. The 5 filterable
        fields (price, ram, storage, battery, + brand string) carry BOTH a
        "display" string and a "raw" number so the browse page can filter/sort
        on raw client-side while rendering display instantly.

    assemble_list_cards(client) -> list[dict]
        The admin list endpoint helper (card summaries for every phone).

CONSUMERS
---------
  - admin_backend products.py  → thin wrappers around these (live, raw reads).
  - admin_backend bake_service → bakes the result into catalog.phone_spec_blobs.

INVARIANT
---------
The blob is byte-for-byte the same display strings the admin page shows. Both the
admin endpoint and the bake hook call the SAME function, so the user page and the
admin page can never drift.

Blob shape decision (Option A): the blob holds FLAT display strings only (admin
frontend unchanged). The {display, raw} dual shape lives ONLY in the card, where
the browse-page sliders read `raw`. The recommendation engine never reads these
blobs — it queries live mobile_specs tables (raw columns) directly.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any

from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)


# ===========================================================================
# Small helpers
# ===========================================================================

def _one(client, schema: str, table: str, *, select: str, eq: dict) -> dict:
    q = client.schema(schema).table(table).select(select)
    for col, val in eq.items():
        q = q.eq(col, val)
    res = q.limit(1).execute()
    return (res.data or [{}])[0] if res.data else {}


def _rows(client, schema: str, table: str, *, select: str, eq: dict) -> list[dict]:
    q = client.schema(schema).table(table).select(select)
    for col, val in eq.items():
        q = q.eq(col, val)
    res = q.execute()
    return res.data or []


# Async wrappers: supabase-py is synchronous, so each call is pushed to a thread.
# Running many of these under asyncio.gather turns ~35 sequential network
# round-trips into a few concurrent waves — the single biggest speed win.

async def _one_a(client, schema: str, table: str, *, select: str, eq: dict) -> dict:
    return await asyncio.to_thread(_one, client, schema, table, select=select, eq=eq)


async def _rows_a(client, schema: str, table: str, *, select: str, eq: dict) -> list[dict]:
    return await asyncio.to_thread(_rows, client, schema, table, select=select, eq=eq)


async def _in_a(client, schema: str, table: str, *, select: str, col: str, values: list):
    """Async .in_() fetch, returns rows. Empty values -> [] without a call."""
    if not values:
        return []
    def _run():
        return (client.schema(schema).table(table).select(select)
                .in_(col, values).execute().data or [])
    return await asyncio.to_thread(_run)


async def _in_eq_a(client, schema: str, table: str, *, select: str,
                   in_col: str, in_values: list, eq_col: str, eq_value):
    """Async .in_() + .eq() fetch. Empty in_values or null eq_value -> [].

    Used for the brand-aware camera-feature alias lookup: fetch alias rows for
    THIS phone's feature_ids AND THIS phone's brand only.
    """
    if not in_values or eq_value is None:
        return []
    def _run():
        return (client.schema(schema).table(table).select(select)
                .in_(in_col, in_values).eq(eq_col, eq_value).execute().data or [])
    return await asyncio.to_thread(_run)


async def _noop_dict() -> dict:
    return {}


async def _noop_list() -> list:
    return []


def _join_lines(values: list[Any]) -> str | None:
    clean = [str(v) for v in values if v not in (None, "")]
    return "\n".join(clean) if clean else None


def _join_csv(values: list[Any]) -> str | None:
    clean = [str(v) for v in values if v not in (None, "")]
    return ", ".join(clean) if clean else None


def _csv_to_lines(value: Any) -> str | None:
    if value in (None, ""):
        return None
    parts = [p.strip() for p in str(value).split(",") if p.strip()]
    return "\n".join(parts) if parts else None


def _fmt(value: Any, suffix: str = "", prefix: str = "") -> Any:
    if value in (None, ""):
        return None
    return f"{prefix}{value}{suffix}"


def _bool(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, bool):
        return "Yes" if value else "No"
    return value


def _trim_num(x: Any) -> str | None:
    """Render a numeric value without trailing zeros: 11.00 -> '11', 6.20 -> '6.2'."""
    if x in (None, ""):
        return None
    s = str(x)
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s


def _to_int(x: Any) -> int | None:
    """
    Coerce a DB numeric to a clean Python int for the card's `raw` values.

    Postgres NUMERIC columns (e.g. variant.launch_price) come back from
    supabase-py as STRINGS like "25999.00", and other numerics may arrive as
    floats. The browse-page sliders need a real number, so we normalise to int
    (prices/RAM/storage/battery are all whole numbers in this catalog).
    Returns None if the value is missing or non-numeric.
    """
    if x is None or x == "":
        return None
    try:
        return int(round(float(x)))
    except (TypeError, ValueError):
        return None


# ===========================================================================
# Domain formatters
# ===========================================================================

_COLOR_DEPTH = {8: "16M", 10: "1B", 12: "68.7B"}
_CORE_NAME   = {1: "Single-core", 2: "Dual-core", 4: "Quad-core",
                6: "Hexa-core", 8: "Octa-core", 10: "Deca-core"}
_SPEAKER_CT  = {1: "Mono", 2: "Dual", 3: "Triple", 4: "Quad"}
_MIC_CT      = {1: "One", 2: "Dual", 3: "Triple", 4: "Quad"}


def color_depth_text(bits: Any) -> str | None:
    if bits in (None, ""):
        return None
    try:
        b = int(bits)
    except (TypeError, ValueError):
        return str(bits)
    c = _COLOR_DEPTH.get(b)
    return f"{b} Bit ({c} Colours)" if c else f"{b} Bit"


def cores_text(n: Any) -> str | None:
    if n in (None, ""):
        return None
    try:
        i = int(n)
    except (TypeError, ValueError):
        return str(n)
    label = _CORE_NAME.get(i)
    return f"{i} ({label})" if label else str(i)


def count_word(n: Any, kind: str) -> str | None:
    if n in (None, ""):
        return None
    try:
        i = int(n)
    except (TypeError, ValueError):
        return str(n)
    table = _SPEAKER_CT if kind == "speaker" else _MIC_CT
    return table.get(i, str(i))


def approx(value: Any) -> str | None:
    """Prefix a benchmark score with the ≈ sign and group thousands."""
    if value in (None, ""):
        return None
    try:
        n = int(value)
        return f"\u2248{n:,}"
    except (TypeError, ValueError):
        return f"\u2248{value}"


def brightness_text(display: dict) -> str | None:
    parts = []
    if display.get("brightness_hbm"):  parts.append(f'{display["brightness_hbm"]} nits (HBM)')
    if display.get("brightness_peak"): parts.append(f'{display["brightness_peak"]} nits (peak)')
    return ", ".join(parts) if parts else None


def core_details_text(chipset: dict) -> str | None:
    parts = []
    for key in ("cpu_ultra_high_performance_cores", "cpu_high_performance_cores", "cpu_efficiency_cores"):
        if chipset.get(key):
            parts.append(str(chipset[key]))
    return "\n".join(parts) if parts else None


def geekbench_text(bench: dict) -> str | None:
    sc, mc = bench.get("geekbench_single_core"), bench.get("geekbench_multi_core")
    if not sc and not mc:
        return None
    parts = []
    if sc: parts.append(f'\u2248{int(sc):,} (Single core)')
    if mc: parts.append(f'\u2248{int(mc):,} (Multi core)')
    return "\n".join(parts)


def threedmark_text(bench: dict) -> str | None:
    if not bench.get("three_d_mark_score"):
        return None
    t = bench.get("three_d_mark_test")
    try:
        score = f'\u2248{int(bench["three_d_mark_score"]):,}'
    except (TypeError, ValueError):
        score = f'\u2248{bench["three_d_mark_score"]}'
    return f'{score} ({t})' if t else score


def virtual_ram_text(variant: dict) -> str | None:
    if not variant.get("virtual_ram_availability"):
        return None
    sz = variant.get("virtual_ram_size")
    return f'Upto {sz} GB' if sz else "Yes"


def wireless_text(flag: Any, power: Any) -> str | None:
    if flag is None:
        return None
    if not flag:
        return "No"
    return f'Yes, {power}W' if power else "Yes"


def speakers_phrase(count: Any, positions: Any) -> str | None:
    """e.g. 'Dual Stereo Speakers (Bottom + Earpiece)'."""
    word = count_word(count, "speaker")
    if not word and not positions:
        return None
    label = f"{word} Stereo Speakers" if word and word not in ("Mono",) else (word or "")
    if word == "Mono":
        label = "Mono Speaker"
    if positions:
        return f"{label} ({positions})" if label else str(positions)
    return label or None


def mics_phrase(count: Any, positions: Any) -> str | None:
    """e.g. 'Dual Microphones (Bottom, Top (Noise-canceling))'."""
    word = count_word(count, "microphone")
    if not word and not positions:
        return None
    if word == "One":
        label = "One Microphone"
    elif word:
        label = f"{word} Microphones"
    else:
        label = ""
    if positions:
        return f"{label} ({positions})" if label else str(positions)
    return label or None


def sim_word(n: Any) -> str | None:
    if n in (None, ""):
        return None
    try:
        i = int(n)
    except (TypeError, ValueError):
        return str(n)
    return {1: "Single", 2: "Dual", 3: "Triple", 4: "Quad"}.get(i, str(i))


# ===========================================================================
# Process-wide lookup cache (TTL).  Phone data is NOT cached.
# ===========================================================================

_LOOKUP_SPECS: list[tuple[str, str, str]] = [
    ("lookup_panel_types",               "panel_type_id",        "panel_type"),
    ("lookup_screen_shapes",             "shape_id",             "shape_name"),
    ("lookup_glass_protection",          "protection_id",        "protection_name"),
    ("lookup_lens_types",                "lens_type_id",         "lens_type"),
    ("lookup_autofocus_types",           "autofocus_id",         "autofocus_type"),
    ("lookup_flash_types",               "flash_id",             "flash_type"),
    ("lookup_rear_camera_setup",         "rear_setup_id",        "setup_name"),
    ("lookup_rear_camera_island_shape",  "island_shape_id",      "shape_name"),
    ("lookup_rear_camera_island_position","island_position_id",  "position_name"),
    ("lookup_front_camera_setup",        "front_setup_id",       "setup_name"),
    ("lookup_front_camera_shape",        "camera_shape_id",      "shape_name"),
    ("lookup_front_camera_position",     "camera_position_id",   "position_name"),
    ("lookup_battery_types",             "battery_type_id",      "battery_type"),
    ("lookup_cable_types",               "cable_type_id",        "cable_type"),
    ("lookup_proprietary_charging",      "proprietary_id",       "technology_name"),
    ("lookup_wireless_charging_standards","wireless_standard_id", "standard_name"),
    ("lookup_charger_technologies",      "technology_id",        "technology_name"),
    ("lookup_audio_codecs",              "codec_id",             "codec_name"),
    ("lookup_audio_certifications",      "audio_cert_id",        "certification_name"),
    ("lookup_wifi_standards",            "wifi_id",              "wifi_standard"),
    ("lookup_wifi_technologies",         "wifi_tech_id",         "technology_name"),
    ("lookup_bluetooth_versions",        "bluetooth_id",         "bluetooth_version"),
    ("lookup_usb_standards",             "usb_id",               "usb_standard"),
    ("lookup_usb_features",              "feature_id",           "feature_name"),
    ("lookup_location_services",         "location_id",          "location_system"),
    ("lookup_network_bands",             "band_id",              "band_name"),
    ("lookup_sim_configurations",        "sim_config_id",        "configuration_name"),
    ("lookup_sensors",                   "sensor_id",            "sensor_name"),
    ("lookup_biometric_types",           "biometric_id",         "biometric_name"),
    ("lookup_unlock_methods",            "unlock_method_id",     "method_name"),
    ("lookup_security_features",         "security_feature_id",  "feature_name"),
    ("lookup_os_versions",               "os_id",                "os_name"),
    ("lookup_ui_skins",                  "ui_skin_id",           "ui_skin_name"),
    ("lookup_ip_ratings",                "ip_rating_id",         "rating_name"),
    ("lookup_widevine_levels",           "widevine_level_id",    "level_name"),
    ("lookup_video_certifications",      "video_cert_id",        "certification_name"),
    ("lookup_ram_types",                 "ram_type_id",          "ram_type"),
    ("lookup_storage_types",             "storage_type_id",      "storage_type"),
    ("lookup_extra_features",            "extra_feature_id",     "feature_name"),
    ("lookup_box_items",                 "box_item_id",          "item_name"),
    ("lookup_display_features",          "feature_id",           "feature_name"),
    ("lookup_ai_features",               "ai_feature_id",        "feature_name"),
    ("lookup_ai_systems",                "ai_system_id",         "system_name"),
    ("lookup_ai_processing_types",       "processing_type_id",   "processing_type"),
    ("lookup_stabilization_types",       "stabilization_id",     "stabilization_type"),
]

_LOOKUP_CACHE_TTL = 600  # seconds
_lookup_cache: dict[str, dict] | None = None
_band_detail_cache: dict[int, dict] = {}
_ip_desc_cache: dict[int, str] = {}
_cache_built_at: float = 0.0
_cache_lock = asyncio.Lock()


def _fetch_lookup_table(client, table: str, pk: str, name_col: str) -> tuple[str, dict]:
    try:
        res = client.schema("mobile_specs").table(table).select(f"{pk}, {name_col}").execute()
        return table, {r[pk]: r[name_col] for r in (res.data or []) if r.get(pk) is not None}
    except Exception as exc:
        logger.warning("spec_assembler: failed to load lookup %s: %s", table, exc)
        return table, {}


def _fetch_band_detail(client) -> dict[int, dict]:
    try:
        br = (client.schema("mobile_specs").table("lookup_network_bands")
              .select("band_id, band_name, network_type, duplex_mode").execute())
        return {r["band_id"]: r for r in (br.data or [])}
    except Exception as exc:
        logger.warning("spec_assembler: failed to load band detail: %s", exc)
        return {}


def _fetch_ip_desc(client) -> dict[int, str]:
    try:
        ir = (client.schema("mobile_specs").table("lookup_ip_ratings")
              .select("ip_rating_id, description").execute())
        return {r["ip_rating_id"]: r.get("description") for r in (ir.data or [])}
    except Exception as exc:
        logger.warning("spec_assembler: failed to load ip descriptions: %s", exc)
        return {}


async def _build_caches(client) -> None:
    global _lookup_cache, _band_detail_cache, _ip_desc_cache, _cache_built_at

    lookup_coros = [
        asyncio.to_thread(_fetch_lookup_table, client, table, pk, name_col)
        for table, pk, name_col in _LOOKUP_SPECS
    ]
    band_coro = asyncio.to_thread(_fetch_band_detail, client)
    ip_coro = asyncio.to_thread(_fetch_ip_desc, client)

    *lookup_results, band_detail, ip_desc = await asyncio.gather(*lookup_coros, band_coro, ip_coro)

    cache: dict[str, dict[int, str]] = {table: data for table, data in lookup_results}

    _lookup_cache = cache
    _band_detail_cache = band_detail
    _ip_desc_cache = ip_desc
    _cache_built_at = time.time()


async def ensure_caches(client) -> dict[str, dict]:
    """Public: build (or refresh) the lookup caches. Returns the lookup cache."""
    global _lookup_cache
    async with _cache_lock:
        if _lookup_cache is None or (time.time() - _cache_built_at) > _LOOKUP_CACHE_TTL:
            await _build_caches(client)
        return _lookup_cache  # type: ignore[return-value]


def _L(cache: dict, table: str, pk: Any) -> str | None:
    if pk is None:
        return None
    return cache.get(table, {}).get(pk)


# ===========================================================================
# assemble_spec_json — full display-ready spec for one phone
# ===========================================================================

async def assemble_spec_json(client, model_id: int) -> dict | None:
    """
    Build the full display-ready spec dict for one phone.

    Returns None if the phone does not exist. Otherwise returns the exact shape
    the admin product page renders (flat display strings — Option A, no raw
    companions inside the blob).

    This is the single source of assembly truth: the admin endpoint and the bake
    hook both call this, so the user page and admin page never drift.
    """
    LK = await ensure_caches(client)

    phone = _one(client, "mobile_specs", "phones",
                 select="model_id, model_name, brand_id, chipset_id, launch_date, "
                        "cpu_clock_speed, gpu_clock_speed",
                 eq={"model_id": model_id})
    if not phone:
        return None

    brand = _one(client, "public", "brands", select="brand_name", eq={"brand_id": phone["brand_id"]})
    brand_name = brand.get("brand_name")

    image = _one(client, "mobile_specs", "images",
                 select="cdn_url", eq={"model_id": model_id, "is_primary": True})

    # ── Concurrent prefetch wave ──────────────────────────────────────────
    chipset_id = phone.get("chipset_id")
    (chipset, variants, body, display, bench, cam_ov, raw_lenses, video,
     cam_feat_rows, charging, charger_tech_rows, audio, codec_rows, conn,
     wifi_tech_rows, loc_rows, usb_feat_rows, network, band_rows, sensors_row,
     sensor_rows, os_row, bio_rows, unlock_rows, sec_rows, cert, ip_rows,
     vcert_rows, acert_rows, ai, ai_feat_rows, extra_rows, box_rows) = await asyncio.gather(
        _one_a(client, "mobile_specs", "chipsets",
               select="chipset_name, cpu_architecture, fabrication_node, number_of_cores, "
                      "cpu_ultra_high_performance_cores, cpu_high_performance_cores, "
                      "cpu_efficiency_cores, gpu_name, gpu_cores, npu_details, npu_tops",
               eq={"chipset_id": chipset_id}) if chipset_id else _noop_dict(),
        _rows_a(client, "mobile_specs", "variant",
                select="ram_capacity, ram_type_id, ram_frequency, virtual_ram_availability, "
                       "virtual_ram_size, storage_capacity, storage_type_id, expandable_storage, "
                       "launch_price, is_base_variant", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "body_features",
               select="height, width, thickness, weight, build, buttons, colors, "
                      "has_stylus, stylus_features, other_features", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "phone_displays",
               select="*", eq={"model_id": model_id, "display_type": "Main"}),
        _one_a(client, "mobile_specs", "performance_benchmarks",
               select="antutu_version, antutu_score, geekbench_version, geekbench_single_core, "
                      "geekbench_multi_core, three_d_mark_test, three_d_mark_score, cooling_system",
               eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "camera_overview",
               select="rear_camera_setup_id, rear_camera_island_shape_id, "
                      "rear_camera_island_position_id, front_camera_setup_id, "
                      "front_camera_shape_id, front_camera_position_id, flash_id",
               eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "camera_lens_specs",
                select="lens_id, lens_type_id, sensor_model, sensor_type, megapixels, "
                       "sensor_size_denominator, sensor_size_decimal, pixel_size, aperture, "
                       "focal_length, fov, digital_zoom_capacity, optical_zoom_capacity, "
                       "autofocus_type_id, is_macro_capable, front_camera_position_id",
                eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "video_capabilities",
               select="rear_video_resolutions, front_video_resolutions, slow_motion_resolutions",
               eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_camera_features",
                select="feature_id", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "charging_specs",
               select="battery_capacity, battery_type_id, charging_voltage, charging_ampere, "
                      "charging_power, cable_type_id, proprietary_charging_id, charger_in_box, "
                      "wireless_charging, wireless_charging_power, wireless_charging_standard_id, "
                      "reverse_wired_charging, reverse_wired_charging_power, "
                      "reverse_wireless_charging, reverse_wireless_charging_power, "
                      "battery_and_charging_features", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_charger_technologies",
                select="technology_id", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "audio",
               select="speaker_count, speaker_positions, microphone_count, microphone_positions, "
                      "has_3_5mm_jack, audio_features", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_audio_codecs",
                select="codec_id", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "connectivity",
               select="wifi_id, bluetooth_id, usb_id, nfc, uwb, ir_blaster, wifi_hotspot, wifi_ieee_standard",
               eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_wifi_technologies",
                select="wifi_tech_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_location_services",
                select="location_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_usb_features",
                select="feature_id", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "network",
               select="number_of_sims, esim_support, sim_config_id, sim_tray_position, "
                      "bands_2g, bands_3g, volte, vo5g, vowifi", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_network_bands",
                select="band_id", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "sensors",
               select="fingerprint_sensor", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_sensors",
                select="sensor_id", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "os_and_security",
               select="os_id, ui_skin_id, os_update_years, security_update_years",
               eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_biometrics",
                select="biometric_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_unlock_methods",
                select="unlock_method_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_security_features",
                select="security_feature_id", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "certifications",
               select="sar_head, sar_body, widevine_support, widevine_level_id, "
                      "bis_certification, other_certifications", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_ip_ratings",
                select="ip_rating_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_video_certifications",
                select="video_cert_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_audio_certifications",
                select="audio_cert_id", eq={"model_id": model_id}),
        _one_a(client, "mobile_specs", "ai_capabilities",
               select="ai_system_id, processing_type_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_ai_features",
                select="ai_feature_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_extra_features",
                select="extra_feature_id", eq={"model_id": model_id}),
        _rows_a(client, "mobile_specs", "phone_box_contents",
                select="box_item_id, item_specification, quantity", eq={"model_id": model_id}),
    )

    variants.sort(key=lambda v: (not v.get("is_base_variant"), v.get("storage_capacity") or 0))

    # ── Dependent reads (need IDs from the wave above) ────────────────────
    display_id = display.get("display_id")
    feat_ids = [r["feature_id"] for r in cam_feat_rows]
    ai_feat_ids = [r["ai_feature_id"] for r in ai_feat_rows]
    lens_ids = [l.get("lens_id") for l in raw_lenses if l.get("lens_id")]

    df_rows, fr_rows, afr_rows, *stab_results = await asyncio.gather(
        _rows_a(client, "mobile_specs", "phone_display_features",
                select="feature_id", eq={"display_id": display_id}) if display_id else _noop_list(),
        _in_a(client, "mobile_specs", "lookup_camera_features",
              select="feature_id, canonical, ui_display_group", col="feature_id", values=feat_ids),
        _in_a(client, "mobile_specs", "lookup_ai_features",
              select="ai_feature_id, feature_name, category", col="ai_feature_id", values=ai_feat_ids),
        *[_rows_a(client, "mobile_specs", "lens_stabilization",
                  select="stabilization_id", eq={"lens_id": lid}) for lid in lens_ids],
    )

    # Brand-aware camera-feature display names. Fetch this phone's per-brand
    # marketing aliases for the feature_ids present, scoped to THIS phone's
    # brand_id. Strict fallback (per the design decision): a feature with no
    # alias row for this exact brand falls straight back to the canonical name
    # below — no any-brand alias borrowing. Done as its own await (not folded
    # into the gather above) to avoid disturbing its *stab_results star-unpack.
    cam_alias_rows = await _in_eq_a(
        client, "mobile_specs", "lookup_feature_aliases",
        select="feature_id, brand_alias, alias_id",
        in_col="feature_id", in_values=feat_ids,
        eq_col="brand_id", eq_value=phone["brand_id"],
    )

    display_feature_names = [_L(LK, "lookup_display_features", r["feature_id"]) for r in df_rows]

    lens_stab: dict[int, list[str]] = {}
    for lid, srows in zip(lens_ids, stab_results):
        lens_stab[lid] = [_L(LK, "lookup_stabilization_types", s["stabilization_id"]) for s in srows]

    def lens_by_type(*type_names: str) -> dict:
        for l in raw_lenses:
            if _L(LK, "lookup_lens_types", l.get("lens_type_id")) in type_names:
                return l
        return {}

    def lens_block(l: dict, *, kind: str) -> dict:
        lid = l.get("lens_id") if l else None
        ois_list = [s for s in lens_stab.get(lid, []) if s] if lid else []
        block = {
            "sensor_model":   l.get("sensor_model") if l else None,
            "sensor_type":    l.get("sensor_type") if l else None,
            "megapixels":     _fmt(_trim_num(l.get("megapixels")), " MP") if l else None,
            "sensor_size":    _fmt(l.get("sensor_size_denominator"), '"', '1/') if l else None,
            "pixel_size":     _fmt(l.get("pixel_size"), " \u00b5m") if l else None,
            "aperture":       _fmt(l.get("aperture"), "", "\u0192/") if l else None,
            "focal_length":   _fmt(l.get("focal_length"), " mm") if l else None,
            "fov":            _fmt(l.get("fov"), "\u00b0") if l else None,
            "autofocus_type": _L(LK, "lookup_autofocus_types", l.get("autofocus_type_id")) if l else None,
            "ois":            _join_csv(ois_list),
        }
        if kind == "main":
            block["zoom_capacity"] = _fmt(_trim_num(l.get("digital_zoom_capacity")), "x") if l else None
        if kind in ("tele", "periscope"):
            block["optical_zoom"] = _fmt(_trim_num(l.get("optical_zoom_capacity")), "x") if l else None
        if kind == "front":
            shape = _L(LK, "lookup_front_camera_shape", cam_ov.get("front_camera_shape_id"))
            pos = _L(LK, "lookup_front_camera_position",
                     (l.get("front_camera_position_id") if l else None) or cam_ov.get("front_camera_position_id"))
            if shape and pos:
                design = f"{shape} ({pos})"
            else:
                design = shape or pos
            block = {"front_camera_design": design, **block}
        return block

    main_lens  = lens_by_type("Main", "Wide", "Primary")
    uw_lens    = lens_by_type("Ultra-wide", "Ultrawide", "Ultra Wide")
    tele_lens  = lens_by_type("Telephoto")
    peri_lens  = lens_by_type("Periscope", "Periscope Telephoto")
    front_lens = lens_by_type("Front", "Selfie")

    present_rear = []
    for l in raw_lenses:
        t = _L(LK, "lookup_lens_types", l.get("lens_type_id"))
        if t and t not in ("Front", "Selfie"):
            present_rear.append(t)
    _COUNT_WORD = {1: "Single", 2: "Dual", 3: "Triple", 4: "Quad", 5: "Penta"}
    rear_setup_composed = None
    if present_rear:
        order = {"Main": 0, "Wide": 0, "Primary": 0, "Ultra-wide": 1, "Ultrawide": 1,
                 "Ultra Wide": 1, "Telephoto": 2, "Periscope": 3, "Periscope Telephoto": 3}
        present_rear.sort(key=lambda t: order.get(t, 9))
        prefix = _COUNT_WORD.get(len(present_rear), f"{len(present_rear)}")
        rear_setup_composed = f"{prefix}: " + " + ".join(present_rear)
    rear_setup = rear_setup_composed or _L(LK, "lookup_rear_camera_setup", cam_ov.get("rear_camera_setup_id"))

    r_shape = _L(LK, "lookup_rear_camera_island_shape", cam_ov.get("rear_camera_island_shape_id"))
    r_pos   = _L(LK, "lookup_rear_camera_island_position", cam_ov.get("rear_camera_island_position_id"))
    rear_island = f"{r_shape} ({r_pos})" if r_shape and r_pos else (r_shape or r_pos)

    UI_GROUPS = [
        "Core Photography Features", "Imaging Controls & Raw / Pro Features",
        "Zoom & Stabilization", "Location & Metadata", "Video Features",
        "Camera Assistance", "AI Features", "Special Effects & Filters", "Hardware Features",
    ]
    feat_group: dict[int, str] = {}
    feat_name: dict[int, str] = {}
    for r in fr_rows:
        feat_group[r["feature_id"]] = r["ui_display_group"]
        feat_name[r["feature_id"]] = r["canonical"]

    # Per-brand display override: feature_id -> this brand's marketing alias.
    # The (brand_alias, brand_id) unique key does NOT make (feature_id, brand_id)
    # unique, so a brand could carry >1 alias for one canonical; pick the lowest
    # alias_id deterministically (earliest-registered wins) to keep bake output
    # stable across runs.
    brand_alias_name: dict[int, str] = {}
    for r in sorted(cam_alias_rows, key=lambda x: x.get("alias_id") or 0):
        fid = r["feature_id"]
        if fid not in brand_alias_name and r.get("brand_alias"):
            brand_alias_name[fid] = r["brand_alias"]

    # Display name = this brand's alias when present, else canonical (strict).
    def _disp(fid: int) -> str:
        return brand_alias_name.get(fid) or feat_name[fid]

    camera_features = {}
    for g in UI_GROUPS:
        names = [_disp(fid) for fid in feat_ids if feat_group.get(fid) == g]
        camera_features[g] = _join_lines(names)

    charger_techs = [_L(LK, "lookup_charger_technologies", r["technology_id"]) for r in charger_tech_rows]
    codecs = [_L(LK, "lookup_audio_codecs", r["codec_id"]) for r in codec_rows]
    wifi_techs = [_L(LK, "lookup_wifi_technologies", r["wifi_tech_id"]) for r in wifi_tech_rows]
    locations = [_L(LK, "lookup_location_services", r["location_id"]) for r in loc_rows]
    usb_features = [_L(LK, "lookup_usb_features", r["feature_id"]) for r in usb_feat_rows]

    wifi_standard = _L(LK, "lookup_wifi_standards", conn.get("wifi_id"))
    wifi_lines = []
    if wifi_standard:
        wifi_lines.append(wifi_standard)
    if conn.get("wifi_hotspot"):
        wifi_lines.append("Wi-Fi hotspot")
    if conn.get("wifi_ieee_standard"):
        wifi_lines.append(conn["wifi_ieee_standard"])
    feats_csv = _join_csv(wifi_techs)
    if feats_csv:
        wifi_lines.append(feats_csv)
    wifi_combined = "\n".join(wifi_lines) if wifi_lines else None

    bt_raw = _L(LK, "lookup_bluetooth_versions", conn.get("bluetooth_id"))
    bluetooth = None
    if bt_raw:
        bluetooth = bt_raw if "bluetooth" in str(bt_raw).lower() else f"Bluetooth {bt_raw}"

    usb_raw = _L(LK, "lookup_usb_standards", conn.get("usb_id"))
    usb = usb_raw

    def _band_sort_key(name: str) -> int:
        digits = "".join(ch for ch in name if ch.isdigit())
        return int(digits) if digits else 9999

    fdd_4g, tdd_4g, fdd_5g, tdd_5g, sat = [], [], [], [], []
    for r in band_rows:
        d = _band_detail_cache.get(r["band_id"])
        if not d:
            continue
        nm = d["band_name"]
        nt = (d.get("network_type") or "").upper()
        dx = (d.get("duplex_mode") or "").upper()
        if nt == "4G":
            (tdd_4g if dx == "TDD" else fdd_4g).append(nm)
        elif nt == "5G":
            (tdd_5g if dx == "TDD" else fdd_5g).append(nm)
        elif "SAT" in nt:
            sat.append(nm)
        else:
            fdd_4g.append(nm)
    for lst in (fdd_4g, tdd_4g, fdd_5g, tdd_5g):
        lst.sort(key=_band_sort_key)

    def _bands_block(fdd: list[str], tdd: list[str], fdd_label: str, tdd_label: str) -> str | None:
        lines = []
        if fdd:
            lines.append(f"{fdd_label}: " + "/".join(fdd))
        if tdd:
            lines.append(f"{tdd_label}: " + "/".join(tdd))
        return "\n".join(lines) if lines else None

    bands_4g_text = _bands_block(fdd_4g, tdd_4g, "FDD-LTE", "TDD-LTE")
    bands_5g_text = _bands_block(fdd_5g, tdd_5g, "FDD-5G", "TDD-5G")

    other_sensors = [_L(LK, "lookup_sensors", r["sensor_id"]) for r in sensor_rows]
    os_name = _L(LK, "lookup_os_versions", os_row.get("os_id"))
    ui_skin = _L(LK, "lookup_ui_skins", os_row.get("ui_skin_id"))
    biometrics = []
    for r in bio_rows:
        nm = _L(LK, "lookup_biometric_types", r["biometric_id"])
        if not nm:
            continue
        if "fingerprint" in nm.lower():
            nm = "Fingerprint"
        if nm not in biometrics:
            biometrics.append(nm)
    unlock_methods = [_L(LK, "lookup_unlock_methods", r["unlock_method_id"]) for r in unlock_rows]
    security_features = [_L(LK, "lookup_security_features", r["security_feature_id"]) for r in sec_rows]
    upgrade_policy = None
    if os_row.get("os_update_years") or os_row.get("security_update_years"):
        parts = []
        if os_row.get("os_update_years"):
            parts.append(f'{os_row["os_update_years"]} OS')
        if os_row.get("security_update_years"):
            parts.append(f'{os_row["security_update_years"]} Years security updates')
        upgrade_policy = " + ".join(parts)

    ip_lines = []
    for r in ip_rows:
        nm = _L(LK, "lookup_ip_ratings", r["ip_rating_id"])
        if not nm:
            continue
        desc = _ip_desc_cache.get(r["ip_rating_id"])
        ip_lines.append(f"{nm}\n{desc}" if desc else nm)
    ip_text = "\n".join(ip_lines) if ip_lines else None
    video_certs = [_L(LK, "lookup_video_certifications", r["video_cert_id"]) for r in vcert_rows]
    audio_certs = [_L(LK, "lookup_audio_certifications", r["audio_cert_id"]) for r in acert_rows]
    widevine = None
    if cert.get("widevine_support"):
        lvl = _L(LK, "lookup_widevine_levels", cert.get("widevine_level_id"))
        widevine = f"Yes, Widevine {lvl}" if lvl else "Yes"
    sar_value = None
    if cert.get("sar_head") or cert.get("sar_body"):
        sp = []
        if cert.get("sar_head"): sp.append(f'Head: {cert["sar_head"]} W/kg')
        if cert.get("sar_body"): sp.append(f'Body: {cert["sar_body"]} W/kg')
        sar_value = "\n".join(sp)

    ai_system = _L(LK, "lookup_ai_systems", ai.get("ai_system_id"))
    ai_processing = _L(LK, "lookup_ai_processing_types", ai.get("processing_type_id"))
    # lookup_ai_features.category stores the FULL group name, e.g. "AI Photo
    # Features" (not "Photo"). Normalise each row's category to a short token so
    # ai_cat("Photo") etc. resolve regardless of the stored "AI " prefix /
    # " Features" suffix. Without this every ai_cat() lookup misses and the whole
    # AI block bakes as null.
    def _ai_token(category: str | None) -> str:
        c = (category or "Other").strip()
        c = re.sub(r"^AI\s+", "", c, flags=re.IGNORECASE)
        c = re.sub(r"\s+Features$", "", c, flags=re.IGNORECASE)
        return c.strip() or "Other"

    ai_by_category: dict[str, list[str]] = {}
    for r in afr_rows:
        ai_by_category.setdefault(_ai_token(r.get("category")), []).append(r["feature_name"])

    def ai_cat(*names: str) -> str | None:
        out = []
        for n in names:
            out.extend(ai_by_category.get(n, []))
        return _join_csv(out)

    extra_features = [_L(LK, "lookup_extra_features", r["extra_feature_id"]) for r in extra_rows]

    _charger_w = charging.get("charging_power")

    def _box_rank(name: str) -> int:
        n = name.lower()
        if "handset" in n:
            return 0
        if "charger" in n or "adapter" in n or "power adapter" in n:
            return 1
        if "usb" in n or "cable" in n:
            return 2
        if ("protective cover" in n or "case" in n or "protective" in n
                or "screen protector" in n):
            return 3
        if any(k in n for k in ("manual", "guide", "warranty", "documentation",
                                 "booklet", "leaflet", "paper", "card")):
            return 6
        if "sim" in n and ("ejector" in n or "tool" in n or "pin" in n or "key" in n):
            return 5
        return 4

    box_raw = []
    for r in box_rows:
        nm = _L(LK, "lookup_box_items", r["box_item_id"])
        if not nm:
            continue
        if r.get("item_specification"):
            nm = f'{nm} ({r["item_specification"]})'
        if "charger" in nm.lower() and _charger_w and not re.search(r"\d+\s*[wW]\b", nm):
            nm = f'{nm} ({_charger_w}W)'
        box_raw.append(nm)

    box_items = [nm for nm in sorted(box_raw, key=_box_rank)]

    dimensions = None
    if body.get("height") and body.get("width") and body.get("thickness"):
        dimensions = f'{body["height"]} x {body["width"]} x {body["thickness"]} mm'

    charger_output = None
    cp = charging.get("charging_power")
    cv = _trim_num(charging.get("charging_voltage"))
    ca = _trim_num(charging.get("charging_ampere"))
    co_lines = []
    if cp:
        co_lines.append(f"{cp}W")
    if cv and ca:
        co_lines.append(f"{cv} V / {ca} A")
    charger_output = "\n".join(co_lines) if co_lines else None

    def memory_block(v: dict) -> dict:
        return {
            "ram_capacity":       _fmt(v.get("ram_capacity"), " GB"),
            "ram_type":           _L(LK, "lookup_ram_types", v.get("ram_type_id")),
            "virtual_ram":        virtual_ram_text(v),
            "ram_frequency":      _fmt(_trim_num(v.get("ram_frequency")), " MHz"),
            "storage_capacity":   _fmt(v.get("storage_capacity"), " GB"),
            "storage_type":       _L(LK, "lookup_storage_types", v.get("storage_type_id")),
            "expandable_storage": _bool(v.get("expandable_storage")),
            "label":              f'{v.get("ram_capacity")}+{v.get("storage_capacity")} GB'
                                  if v.get("ram_capacity") and v.get("storage_capacity") else None,
        }

    cpu_clock = _fmt(_trim_num(phone.get("cpu_clock_speed")), " GHz")
    gpu_clock = _fmt(_trim_num(phone.get("gpu_clock_speed")), " MHz")

    return {
        "model_id":   model_id,
        "brand_and_model": f'{brand_name} {phone["model_name"]}' if brand_name else phone["model_name"],
        "brand":      brand_name,
        "model_name": phone["model_name"],
        "photo":      image.get("cdn_url"),
        "launch_date": phone.get("launch_date"),

        "variants": [
            {"ram": _fmt(v.get("ram_capacity"), " GB"),
             "storage": _fmt(v.get("storage_capacity"), " GB"),
             "price_inr": v.get("launch_price"),
             "base_variant": bool(v.get("is_base_variant"))}
            for v in variants
        ],

        "body": {
            "dimensions":     dimensions,
            "weight":         _fmt(body.get("weight"), " g"),
            "build":          _csv_to_lines(body.get("build")),
            "buttons":        _csv_to_lines(body.get("buttons")),
            "colors":         _csv_to_lines(body.get("colors")),
            "stylus_support": _bool(body.get("has_stylus")) if body.get("has_stylus") is not None
                              else body.get("stylus_features"),
        },

        "display": {
            "type":                 _L(LK, "lookup_panel_types", display.get("panel_type_id")),
            "color_depth":          color_depth_text(display.get("colour_depth")),
            "size":                 _fmt(display.get("size_inch"), " inches"),
            "aspect_ratio":         display.get("aspect_ratio"),
            "resolution":           f'{display["resolution_width_px"]} x {display["resolution_height_px"]} pixels'
                                    if display.get("resolution_width_px") and display.get("resolution_height_px") else None,
            "ppi":                  _fmt(display.get("ppi"), " ppi", "\u2248"),
            "refresh_rate":         _fmt(display.get("refresh_rate"), " Hz"),
            "brightness":           brightness_text(display),
            "pwm_frequency":        _fmt(display.get("pwm_frequency"), " Hz PWM"),
            "screen_to_body_ratio": _fmt(display.get("screen_to_body_ratio"), "%", "\u2248"),
            "screen_shape":         _L(LK, "lookup_screen_shapes", display.get("shape_id")),
            "glass_protection":     _L(LK, "lookup_glass_protection", display.get("protection_id")),
            "other_display_features": _join_csv(display_feature_names),
        },

        "processor_details": {
            "cpu_chipset":        chipset.get("chipset_name"),
            "cpu_architecture":   chipset.get("cpu_architecture"),
            "fabrication_node":   _fmt(chipset.get("fabrication_node"), " nm"),
            "number_of_cpu_cores": cores_text(chipset.get("number_of_cores")),
            "core_details":       core_details_text(chipset),
            "cpu_ultra_high_performance_cores": chipset.get("cpu_ultra_high_performance_cores"),
            "cpu_high_performance_cores":       chipset.get("cpu_high_performance_cores"),
            "cpu_efficiency_cores":             chipset.get("cpu_efficiency_cores"),
            "cpu_clock_speed":    cpu_clock,
            "gpu_chipset":        chipset.get("gpu_name"),
            "gpu_cores":          chipset.get("gpu_cores"),
            "gpu_clock_speed":    gpu_clock,
            "npu_details":        chipset.get("npu_details"),
            "npu_tops":           chipset.get("npu_tops"),
        },

        "performance_and_benchmarks": {
            "antutu_score":   approx(bench.get("antutu_score")),
            "geekbench_score": geekbench_text(bench),
            "three_d_mark":   threedmark_text(bench),
            "cooling_system": bench.get("cooling_system"),
        },

        "memory_variants": [memory_block(v) for v in variants] or [memory_block({})],

        "cameras": {
            "rear_camera_setup":        rear_setup,
            "rear_camera_island_shape": rear_island,
            "front_camera_setup":       _L(LK, "lookup_front_camera_setup", cam_ov.get("front_camera_setup_id")),
            "flash":                    _L(LK, "lookup_flash_types", cam_ov.get("flash_id")),
            "main_camera":      lens_block(main_lens,  kind="main"),
            "ultra_wide_camera": lens_block(uw_lens,   kind="uw"),
            "telephoto_camera": lens_block(tele_lens,  kind="tele"),
            "periscope_camera": lens_block(peri_lens,  kind="periscope"),
            "front_camera":     lens_block(front_lens, kind="front"),
        },

        "video": {
            "rear_camera_video":  video.get("rear_video_resolutions"),
            "slow_motion_video":  video.get("slow_motion_resolutions"),
            "front_camera_video": video.get("front_video_resolutions"),
        },

        "camera_features": camera_features,

        "battery_and_charging": {
            "battery_capacity":             _fmt(charging.get("battery_capacity"), " mAh"),
            "type":                         _L(LK, "lookup_battery_types", charging.get("battery_type_id")),
            "charger_output_power":         charger_output,
            "charging_cable":               _L(LK, "lookup_cable_types", charging.get("cable_type_id")),
            "wireless_charging":            wireless_text(charging.get("wireless_charging"), charging.get("wireless_charging_power")),
            "reverse_wired_charging":       wireless_text(charging.get("reverse_wired_charging"), charging.get("reverse_wired_charging_power")),
            "reverse_wireless_charging":    wireless_text(charging.get("reverse_wireless_charging"), charging.get("reverse_wireless_charging_power")),
            "proprietary_charging_technology": _L(LK, "lookup_proprietary_charging", charging.get("proprietary_charging_id")),
            "charger_technology":           _join_csv(charger_techs),
            "battery_and_charging_features": charging.get("battery_and_charging_features"),
        },

        "audio": {
            "speakers":           speakers_phrase(audio.get("speaker_count"), audio.get("speaker_positions")),
            "microphones":        mics_phrase(audio.get("microphone_count"), audio.get("microphone_positions")),
            "headphone_jack":     _bool(audio.get("has_3_5mm_jack")),
            "audio_codecs":       _join_csv(codecs),
        },

        "connectivity": {
            "wifi":              wifi_combined,
            "bluetooth":         bluetooth,
            "location_services": _join_csv(locations),
            "nfc":               _bool(conn.get("nfc")),
            "uwb":               _bool(conn.get("uwb")),
            "ir_blaster":        _bool(conn.get("ir_blaster")),
            "usb":               usb,
            "usb_features":      _join_csv(usb_features),
        },

        "network": {
            "number_of_sim":    sim_word(network.get("number_of_sims")),
            "sim_configuration": _L(LK, "lookup_sim_configurations", network.get("sim_config_id")),
            "sim_tray_position": network.get("sim_tray_position"),
            "bands_2g":         network.get("bands_2g"),
            "bands_3g":         network.get("bands_3g"),
            "bands_4g":         bands_4g_text,
            "bands_5g":         bands_5g_text,
            "satellite_bands":  _join_csv(sat),
            "volte":            _bool(network.get("volte")),
            "vo5g":             _bool(network.get("vo5g")),
        },

        "sensors": {
            "fingerprint_sensor": sensors_row.get("fingerprint_sensor"),
            "other_sensors":      _join_lines(other_sensors),
        },

        "os_and_security": {
            "operating_system_version": os_name,
            "ui_skin":                  ui_skin,
            "software_upgrade_policy":  upgrade_policy,
            "biometric_security":       _join_csv(biometrics),
            "device_unlock_methods":    _join_csv(unlock_methods),
            "security_features":        _join_csv(security_features),
        },

        "certifications": {
            "ip_rating":          ip_text,
            "sar_value":          sar_value,
            "widevine_support":   widevine,
            "video_certification": _join_csv(video_certs),
            "audio_certification": _join_csv(audio_certs),
            "bis_certification":  _bool(cert.get("bis_certification")),
            "other_certifications": cert.get("other_certifications"),
        },

        # Key is `ai_features` (bare <domain>_features convention, matching
        # camera_features / extra_features). The Products page reads this key.
        # ai_core_features uses ONLY "Core" — System has its own field below, so
        # folding System into core too would duplicate every system feature.
        "ai_features": {
            "proprietary_ai_name":     ai_system,
            "ai_processing_type":      ai_processing,
            "ai_core_features":        ai_cat("Core"),
            "ai_camera_features":      ai_cat("Camera"),
            "ai_photo_features":       ai_cat("Photo"),
            "ai_display_features":     ai_cat("Display"),
            "ai_battery_features":     ai_cat("Battery"),
            "ai_performance_features": ai_cat("Performance"),
            "ai_audio_features":       ai_cat("Audio"),
            "ai_system_features":      ai_cat("System"),
        },

        "extra_features": {
            "other_features": _join_csv(extra_features),
        },

        "in_the_box": {
            "in_the_box": _join_lines(box_items),
        },
    }


# ===========================================================================
# build_card — the listing / filter-index subset
# ===========================================================================
#
# VARIANT-AWARE CARD (v2)
# -----------------------
# A phone has multiple variants (e.g. 8+128 @ ₹25,999 and 12+256 @ ₹27,999).
# The browse page must:
#   - show all variants on the card (each clickable → opens that variant),
#   - filter variant-aware: a phone matches if ANY variant passes all active
#     filters, and the card then displays the matching variant(s),
#   - on click, deep-link to the chosen variant on the detail page.
#
# So the card carries a `variants` array. Each entry has raw numbers (for the
# client-side sliders) AND display strings (for rendering), plus a stable
# `index` that the detail page uses to open the right variant (?v=<index>).
#
# `battery` stays a single phone-level field (it is not per-variant in this DB).
# `brand_name` is a plain string (multi-select filter).


def build_card(blob: dict, *, variant_raws: list[dict], battery_raw: int | None) -> dict:
    """
    Build the variant-aware listing/filter-index card from an assembled blob.

    Args:
        blob:         the full assembled spec (for cosmetic fields).
        variant_raws: list of per-variant dicts, each:
                        {index, ram, storage, price, is_base}
                      with raw ints (already coerced). Ordered base-first.
        battery_raw:  phone-level battery mAh (int) or None.

    The card's `variants` array is what the browse page filters and renders on.
    The detail page opens `/phone/{model_id}?v={index}` for a clicked variant.
    """
    proc = blob.get("processor_details") or {}
    disp = blob.get("display") or {}

    # Compact display summary for the grid tile, e.g. '6.7" pOLED 144 Hz'
    display_summary_parts = []
    if disp.get("size"):         display_summary_parts.append(str(disp["size"]).replace(" inches", '"'))
    if disp.get("type"):         display_summary_parts.append(disp["type"])
    if disp.get("refresh_rate"): display_summary_parts.append(disp["refresh_rate"])
    display_summary = " ".join(display_summary_parts) or None

    def variant_card(v: dict) -> dict:
        ram = v.get("ram")
        storage = v.get("storage")
        price = v.get("price")
        return {
            "index":        v.get("index"),
            "is_base":      bool(v.get("is_base")),
            "ram":          ram,                                   # raw int (filter)
            "storage":      storage,                               # raw int (filter)
            "price":        price,                                 # raw int (filter)
            "ram_display":     _fmt(ram, " GB"),
            "storage_display": _fmt(storage, " GB"),
            "price_display":   (f"\u20b9{price:,}" if isinstance(price, int) else None),
            # e.g. "8+128 GB"
            "label":        (f"{ram}+{storage} GB" if ram is not None and storage is not None else None),
        }

    variants = [variant_card(v) for v in variant_raws]

    # Cheapest variant's price, for default sort and the "from ₹X" headline.
    prices = [v["price"] for v in variants if isinstance(v.get("price"), int)]
    min_price = min(prices) if prices else None

    return {
        "model_id":    blob.get("model_id"),
        "brand_name":  blob.get("brand"),
        "model_name":  blob.get("model_name"),
        "photo":       blob.get("photo"),
        "launch_date": blob.get("launch_date"),
        "chipset":     proc.get("cpu_chipset"),
        "display":     display_summary,
        # Phone-level battery (not per-variant).
        "battery":     {"display": _fmt(battery_raw, " mAh"), "raw": battery_raw},
        # Headline "from" price for default sort / collapsed display.
        "min_price":   {"display": (f"\u20b9{min_price:,}" if isinstance(min_price, int) else None),
                        "raw": min_price},
        # All variants — the browse page filters on these and renders them.
        "variants":    variants,
    }


async def extract_card_raws(client, model_id: int) -> dict:
    """
    Pull the raw numeric values the card needs, straight from the DB columns
    (no display-string parsing). Returns:
        {
          "variant_raws": [ {index, ram, storage, price, is_base}, ... ],  # base-first
          "battery_raw":  int | None,
        }
    The variant `index` is assigned AFTER sorting (base first, then by price),
    so it is stable and matches the order the detail page will list variants in.
    """
    variants = await _rows_a(
        client, "mobile_specs", "variant",
        select="ram_capacity, storage_capacity, launch_price, is_base_variant",
        eq={"model_id": model_id},
    )
    charging = await _one_a(
        client, "mobile_specs", "charging_specs",
        select="battery_capacity", eq={"model_id": model_id},
    )

    # Sort base-first, then by price ascending — same order the detail page uses.
    def _sort_key(v: dict):
        return (not v.get("is_base_variant"), _to_int(v.get("launch_price")) or 0)
    variants_sorted = sorted(variants, key=_sort_key)

    variant_raws = []
    for i, v in enumerate(variants_sorted):
        variant_raws.append({
            "index":   i,
            "is_base": bool(v.get("is_base_variant")),
            "ram":     _to_int(v.get("ram_capacity")),
            "storage": _to_int(v.get("storage_capacity")),
            "price":   _to_int(v.get("launch_price")),
        })

    return {
        "variant_raws": variant_raws,
        "battery_raw":  _to_int(charging.get("battery_capacity")),
    }


async def assemble_blob_and_card(client, model_id: int) -> tuple[dict, dict] | None:
    """
    Convenience: assemble the full blob AND build the card in one call.
    Returns (blob, card) or None if the phone does not exist.

    Used by the bake hook so a single call produces both columns of
    catalog.phone_spec_blobs.
    """
    blob = await assemble_spec_json(client, model_id)
    if blob is None:
        return None
    raws = await extract_card_raws(client, model_id)
    card = build_card(blob, variant_raws=raws["variant_raws"], battery_raw=raws["battery_raw"])
    return blob, card


# ===========================================================================
# assemble_list_cards — admin list endpoint helper
# ===========================================================================

async def assemble_list_cards(client) -> list[dict]:
    """
    Card summaries for EVERY phone (admin list page). This mirrors the original
    list_products() behaviour: brand, model, launch_date, committed_at, chipset,
    display summary, ram, storage. Reads live data, sorted newest first.
    """
    phones_res = (
        client.schema("mobile_specs").table("phones")
        .select("model_id, model_name, brand_id, chipset_id, launch_date")
        .order("model_id", desc=True).execute()
    )
    phones = phones_res.data or []
    if not phones:
        return []

    model_ids   = [p["model_id"] for p in phones]
    brand_ids   = list({p["brand_id"] for p in phones if p["brand_id"]})
    chipset_ids = list({p["chipset_id"] for p in phones if p.get("chipset_id")})

    brands_res = (client.schema("public").table("brands")
                  .select("brand_id, brand_name").in_("brand_id", brand_ids).execute())
    brand_map = {r["brand_id"]: r["brand_name"] for r in (brands_res.data or [])}

    chipset_map: dict[int, str] = {}
    if chipset_ids:
        cr = (client.schema("mobile_specs").table("chipsets")
              .select("chipset_id, chipset_name").in_("chipset_id", chipset_ids).execute())
        chipset_map = {r["chipset_id"]: r["chipset_name"] for r in (cr.data or [])}

    variants_res = (client.schema("mobile_specs").table("variant")
                    .select("model_id, ram_capacity, storage_capacity, is_base_variant")
                    .in_("model_id", model_ids).execute())
    variant_map: dict[int, dict] = {}
    for v in (variants_res.data or []):
        mid = v["model_id"]
        if mid not in variant_map or v["is_base_variant"]:
            variant_map[mid] = v

    displays_res = (client.schema("mobile_specs").table("phone_displays")
                    .select("model_id, size_inch, refresh_rate, panel_type_id")
                    .in_("model_id", model_ids).eq("display_type", "Main").execute())
    display_map = {r["model_id"]: r for r in (displays_res.data or [])}

    panel_type_ids = list({r["panel_type_id"] for r in display_map.values() if r.get("panel_type_id")})
    panel_map: dict[int, str] = {}
    if panel_type_ids:
        pr = (client.schema("mobile_specs").table("lookup_panel_types")
              .select("panel_type_id, panel_type").in_("panel_type_id", panel_type_ids).execute())
        panel_map = {r["panel_type_id"]: r["panel_type"] for r in (pr.data or [])}

    commits_res = (client.schema("pipeline").table("db_commit_runs")
                   .select("model_id, finished_at").in_("model_id", model_ids)
                   .eq("status", "completed").order("finished_at", desc=True).execute())
    commit_map: dict[int, str] = {}
    for c in (commits_res.data or []):
        commit_map.setdefault(c["model_id"], c["finished_at"])

    result = []
    for p in phones:
        mid     = p["model_id"]
        disp    = display_map.get(mid)
        variant = variant_map.get(mid)
        panel   = panel_map.get(disp["panel_type_id"]) if disp and disp.get("panel_type_id") else None
        display_str = None
        if disp:
            parts = []
            if disp.get("size_inch"):    parts.append(f'{disp["size_inch"]}"')
            if panel:                    parts.append(panel)
            if disp.get("refresh_rate"): parts.append(f'{disp["refresh_rate"]}Hz')
            display_str = " ".join(parts) or None
        result.append({
            "model_id":     mid,
            "brand":        brand_map.get(p["brand_id"], "Unknown"),
            "model_name":   p["model_name"],
            "launch_date":  p.get("launch_date"),
            "committed_at": commit_map.get(mid),
            "chipset":      chipset_map.get(p["chipset_id"]) if p.get("chipset_id") else None,
            "display":      display_str,
            "ram":          f'{variant["ram_capacity"]} GB' if variant and variant.get("ram_capacity") else None,
            "storage":      f'{variant["storage_capacity"]} GB' if variant and variant.get("storage_capacity") else None,
        })
    return result
