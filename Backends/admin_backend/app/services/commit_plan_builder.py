"""
Phase 9.6 — Commit Plan Builder (Option B dry-run support)

Builds the ordered list of write-specs that mobile_specs.validate_commit_rows()
replays inside a rolled-back transaction to catch every Postgres constraint
violation BEFORE the real (non-transactional) commit runs.

WHY A SEPARATE BUILDER
    The real commit (commit_orchestrator.run_db_commit) writes ~40 rows across
    mobile_specs as independent PostgREST calls. There is no transaction, so a
    mid-sequence constraint failure half-commits a phone. The pre-commit
    validator needs to know — in advance — every row the commit WOULD write, so
    it can hand them to validate_commit_rows() for a faithful dry-run.

    This module reproduces the EXACT row-dict construction the orchestrator
    performs (same FK resolution via _resolve_fk / clean_for_lookup, same
    _copy_if_present column selection, same dedup + band handling), but instead
    of writing, it appends a spec to a plan list. Because both paths use the same
    FK maps and helpers, the dry-run cannot drift from the real commit.

PLAN SPEC SHAPE (consumed by mobile_specs.validate_commit_rows)
    {
      "ref":        "variants[0]",              # UI-facing label
      "table":      "mobile_specs.variant",     # schema-qualified target
      "row":        { col: value, ... },        # exactly what commit would write
      "returning":  "model_id",                 # optional — capture PK
      "capture_as": "model_id",                 # optional — name to store it under
    }
    A row value of "$model_id" (or "$<capture_name>") is resolved to the captured
    parent PK by the SQL function. Junction rows reference "$model_id".

IMPORTANT — model_id at plan-build time
    The real commit gets model_id from upsert_phone(). In a dry-run nothing is
    committed, so the phones row uses returning/capture_as="model_id" and every
    child row references "$model_id". For a RE-COMMIT (phone already in DB), the
    phone already has a model_id; we still emit it as a captured insert so the
    validator checks the phones row too. UNIQUE-on-existing is filtered by
    build_commit_plan's recommit awareness (see _emit_phone).

This module performs NO database writes and NO awaits. It is a pure transform
from final_json (+ the live LOOKUP_CACHE) to a plan list.
"""

from __future__ import annotations

import math
import logging
from typing import Any

from app.config.field_mapping import SCALAR_FK_MAP, ARRAY_FK_MAP  # noqa: F401 (parity ref)
from app.services.commit_orchestrator import (
    _resolve_fk,
    _resolve_array_fk,
    _copy_if_present,
    _DISPLAY_TYPE_TO_POSITION,
)

logger = logging.getLogger(__name__)

MODEL_ID_TOKEN = "$model_id"


def build_commit_plan(
    final_json: dict,
    *,
    brand_id: int,
    chipset_id_hint: int | None = None,
    pin_model_id: int | None = None,
) -> list[dict]:
    """
    Translate final_json into an ordered plan of write-specs mirroring
    run_db_commit. brand_id must be pre-resolved by the caller (same
    fetch_brand_id the commit uses) — a missing brand is a commit-blocker the
    caller reports separately, not a row-level constraint.

    chipset_id_hint: if the normalizer already resolved the chipset to an
    existing PK (Change 6b sentinel), pass it so we skip the chipset insert and
    thread the existing id — mirroring the orchestrator.

    pin_model_id: the stable model_id of an ALREADY-COMMITTED phone (resolved by
    the caller from the most recent completed db_commit_runs row for this
    url_registry_id). When present, it is attached to the phones write as
    'pin_model_id' so commit_rows / validate_commit_rows resolve the existing
    phone by that id — INDEPENDENT of model_name. This is the identity lock: once
    a phone is committed, editing its model_name on a recommit updates the same
    row in place instead of creating a second phone with a new id. When None
    (fresh commit), the natural key (brand_id, model_name_lower) is used.

    Returns a list of plan specs (see module docstring).
    """
    plan: list[dict] = []

    # -- chipset -----------------------------------------------------------
    chipset_data = final_json.get("chipset", {}) or {}
    chipset_name = chipset_data.get("chipset_name")
    chipset_capture: str | None = None

    if chipset_name and chipset_id_hint is None and chipset_data.get("chipset_id") is None:
        cs_row: dict[str, Any] = {"chipset_name": chipset_name}
        _copy_if_present(chipset_data, cs_row, {
            "cpu_architecture":                "cpu_architecture",
            "fabrication_node":                "fabrication_node",
            "number_of_cores":                 "number_of_cores",
            "cpu_ultra_high_performance_cores": "cpu_ultra_high_performance_cores",
            "cpu_high_performance_cores":      "cpu_high_performance_cores",
            "cpu_efficiency_cores":            "cpu_efficiency_cores",
            "gpu_name":                        "gpu_name",
            "gpu_cores":                       "gpu_cores",
            "npu_details":                     "npu_details",
            "npu_tops":                        "npu_tops",
        })
        chipset_capture = "chipset_id"
        plan.append({
            "ref": "chipset", "table": "mobile_specs.chipsets", "row": cs_row,
            "returning": "chipset_id", "capture_as": "chipset_id",
        })

    # -- phones ------------------------------------------------------------
    phone_identity = final_json.get("phone_identity", {}) or {}
    raw_model_name = (phone_identity.get("model_name") or "").strip()
    phone_row: dict[str, Any] = {"brand_id": brand_id, "model_name": raw_model_name}

    resolved_chipset_id = chipset_data.get("chipset_id") or chipset_id_hint
    if resolved_chipset_id is not None:
        phone_row["chipset_id"] = resolved_chipset_id
    elif chipset_capture is not None:
        phone_row["chipset_id"] = f"${chipset_capture}"

    launch_date = phone_identity.get("launch_date")
    if launch_date:
        phone_row["launch_date"] = launch_date
    _copy_if_present(chipset_data, phone_row, {
        "cpu_clock_speed": "cpu_clock_speed",
        "gpu_clock_speed": "gpu_clock_speed",
    })

    # IDENTITY LOCK: on a recommit the caller passes the already-committed
    # model_id. It rides on the phones write as the 'pin_model_id' sentinel;
    # commit_rows / validate_commit_rows resolve the existing phone by this id
    # (not by the editable model_name) and strip the sentinel before writing —
    # it is control metadata, never a phones column. Omitted entirely on a fresh
    # commit so the natural key path is used.
    if pin_model_id is not None:
        phone_row["pin_model_id"] = pin_model_id

    plan.append({
        "ref": "phones", "table": "mobile_specs.phones", "row": phone_row,
        "returning": "model_id", "capture_as": "model_id",
    })

    # -- variants ----------------------------------------------------------
    raw_variants: list[dict] = final_json.get("variants", []) or []
    dedup_map: dict[tuple[Any, Any], dict] = {}
    for variant in raw_variants:
        key = (variant.get("ram_capacity"), variant.get("storage_capacity"))
        price = variant.get("launch_price")
        if key not in dedup_map:
            dedup_map[key] = variant
        else:
            existing_price = dedup_map[key].get("launch_price")
            if price is not None and (existing_price is None or price < existing_price):
                dedup_map[key] = variant
    for idx, variant in enumerate(dedup_map.values()):
        vrow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(variant, vrow, {
            "ram_capacity": "ram_capacity", "ram_frequency": "ram_frequency",
            "virtual_ram_availability": "virtual_ram_availability",
            "virtual_ram_size": "virtual_ram_size",
            "storage_capacity": "storage_capacity",
            "expandable_storage": "expandable_storage",
            "launch_price": "launch_price", "is_base_variant": "is_base_variant",
        })
        rt = _resolve_fk(variant.get("ram_type"), "mobile_specs.lookup_ram_types.ram_type")
        st = _resolve_fk(variant.get("storage_type"), "mobile_specs.lookup_storage_types.storage_type")
        if rt is not None:
            vrow["ram_type_id"] = rt
        if st is not None:
            vrow["storage_type_id"] = st
        plan.append({"ref": f"variants[{idx}]", "table": "mobile_specs.variant", "row": vrow})

    # -- displays (+ features junction) ------------------------------------
    for idx, display in enumerate(final_json.get("displays", []) or []):
        h = display.get("resolution_height_px"); w = display.get("resolution_width_px"); s = display.get("size_inch")
        if h and w and s and float(s) > 0:
            display["ppi"] = round(math.sqrt(h ** 2 + w ** 2) / float(s))
        dtype = display.get("display_type") or "main"
        fallback = _DISPLAY_TYPE_TO_POSITION.get(str(dtype).lower(), "Primary")
        dpos = display.get("display_position") or fallback
        drow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN, "display_type": dtype, "display_position": dpos}
        pt = _resolve_fk(display.get("panel_type"), "mobile_specs.lookup_panel_types.panel_type")
        sh = _resolve_fk(display.get("screen_shape"), "mobile_specs.lookup_screen_shapes.shape_name")
        pr = _resolve_fk(display.get("glass_protection"), "mobile_specs.lookup_glass_protection.protection_name")
        if pt is not None:
            drow["panel_type_id"] = pt
        if sh is not None:
            drow["shape_id"] = sh
        if pr is not None:
            drow["protection_id"] = pr
        _copy_if_present(display, drow, {
            "size_inch": "size_inch", "resolution_height_px": "resolution_height_px",
            "resolution_width_px": "resolution_width_px", "aspect_ratio": "aspect_ratio",
            "ppi": "ppi", "colour_depth": "colour_depth", "refresh_rate": "refresh_rate",
            "brightness_hbm": "brightness_hbm", "brightness_peak": "brightness_peak",
            "pwm_frequency": "pwm_frequency", "screen_to_body_ratio": "screen_to_body_ratio",
        })
        cap = f"display_{idx}_id"
        plan.append({
            "ref": f"displays[{idx}]", "table": "mobile_specs.phone_displays", "row": drow,
            "returning": "display_id", "capture_as": cap,
        })
        feat_ids, _ = _resolve_array_fk(display.get("display_features", []) or [],
                                        "mobile_specs.lookup_display_features.feature_name")
        for fid in feat_ids:
            plan.append({
                "ref": f"displays[{idx}].display_features",
                "table": "mobile_specs.phone_display_features",
                "row": {"display_id": f"${cap}", "feature_id": fid},
            })

    # -- body --------------------------------------------------------------
    body = final_json.get("body", {}) or {}
    if body:
        brow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(body, brow, {
            "height": "height", "width": "width", "thickness": "thickness",
            "height_folded": "height_folded", "width_folded": "width_folded",
            "thickness_folded": "thickness_folded", "weight": "weight",
            "build": "build", "buttons": "buttons", "colors": "colors",
            "has_stylus": "has_stylus", "stylus_features": "stylus_features",
            "other_features": "other_features",
        })
        plan.append({"ref": "body", "table": "mobile_specs.body_features", "row": brow})

    # -- charging (+ charger technologies junction) ------------------------
    charging = final_json.get("charging", {}) or {}
    if charging:
        crow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(charging, crow, {
            "battery_capacity": "battery_capacity", "charging_voltage": "charging_voltage",
            "charging_ampere": "charging_ampere", "charging_power": "charging_power",
            "charger_in_box": "charger_in_box", "wireless_charging": "wireless_charging",
            "wireless_charging_power": "wireless_charging_power",
            "reverse_wired_charging": "reverse_wired_charging",
            "reverse_wired_charging_power": "reverse_wired_charging_power",
            "reverse_wireless_charging": "reverse_wireless_charging",
            "reverse_wireless_charging_power": "reverse_wireless_charging_power",
            "battery_and_charging_features": "battery_and_charging_features",
        })
        bt = _resolve_fk(charging.get("battery_type"), "mobile_specs.lookup_battery_types.battery_type")
        ca = _resolve_fk(charging.get("cable_type"), "mobile_specs.lookup_cable_types.cable_type")
        pc = _resolve_fk(charging.get("proprietary_charging"), "mobile_specs.lookup_proprietary_charging.technology_name")
        ws = _resolve_fk(charging.get("wireless_charging_standard"), "mobile_specs.lookup_wireless_charging_standards.standard_name")
        if bt is not None:
            crow["battery_type_id"] = bt
        if ca is not None:
            crow["cable_type_id"] = ca
        if pc is not None:
            crow["proprietary_charging_id"] = pc
        if ws is not None:
            crow["wireless_charging_standard_id"] = ws
        plan.append({"ref": "charging", "table": "mobile_specs.charging_specs", "row": crow})
        ct_ids, _ = _resolve_array_fk(charging.get("charger_technologies", []),
                                      "mobile_specs.lookup_charger_technologies.technology_name")
        for tid in ct_ids:
            plan.append({
                "ref": "charging.charger_technologies",
                "table": "mobile_specs.phone_charger_technologies",
                "row": {"model_id": MODEL_ID_TOKEN, "technology_id": tid},
            })

    # -- audio (+ codecs junction) -----------------------------------------
    audio = final_json.get("audio", {}) or {}
    if audio:
        arow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(audio, arow, {
            "speaker_count": "speaker_count", "speaker_positions": "speaker_positions",
            "microphone_count": "microphone_count", "microphone_positions": "microphone_positions",
            "has_3_5mm_jack": "has_3_5mm_jack", "audio_features": "audio_features",
        })
        plan.append({"ref": "audio", "table": "mobile_specs.audio", "row": arow})
        ac_ids, _ = _resolve_array_fk(audio.get("audio_codecs", []),
                                      "mobile_specs.lookup_audio_codecs.codec_name")
        for cid in ac_ids:
            plan.append({
                "ref": "audio.audio_codecs", "table": "mobile_specs.phone_audio_codecs",
                "row": {"model_id": MODEL_ID_TOKEN, "codec_id": cid},
            })

    # -- sensors (+ junction) ----------------------------------------------
    sensors = final_json.get("sensors", {}) or {}
    if sensors:
        serow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(sensors, serow, {"fingerprint_sensor": "fingerprint_sensor"})
        plan.append({"ref": "sensors", "table": "mobile_specs.sensors", "row": serow})
        ps_ids, _ = _resolve_array_fk(sensors.get("other_sensors", []),
                                      "mobile_specs.lookup_sensors.sensor_name")
        for sid in ps_ids:
            plan.append({
                "ref": "sensors.other_sensors", "table": "mobile_specs.phone_sensors",
                "row": {"model_id": MODEL_ID_TOKEN, "sensor_id": sid},
            })

    # -- connectivity (+ 3 junctions) --------------------------------------
    connectivity = final_json.get("connectivity", {}) or {}
    if connectivity:
        cconn: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(connectivity, cconn, {
            "nfc": "nfc", "uwb": "uwb", "ir_blaster": "ir_blaster", "wifi_hotspot": "wifi_hotspot",
        })
        wf = _resolve_fk(connectivity.get("wifi_standard"), "mobile_specs.lookup_wifi_standards.wifi_standard")
        bt = _resolve_fk(connectivity.get("bluetooth_version"), "mobile_specs.lookup_bluetooth_versions.bluetooth_version")
        ub = _resolve_fk(connectivity.get("usb_standard"), "mobile_specs.lookup_usb_standards.usb_standard")
        if wf is not None:
            cconn["wifi_id"] = wf
        if bt is not None:
            cconn["bluetooth_id"] = bt
        if ub is not None:
            cconn["usb_id"] = ub
        plan.append({"ref": "connectivity", "table": "mobile_specs.connectivity", "row": cconn})
        for arr_key, table_path, junc, col in [
            ("wifi_technologies", "mobile_specs.lookup_wifi_technologies.technology_name", "phone_wifi_technologies", "wifi_tech_id"),
            ("location_services", "mobile_specs.lookup_location_services.location_system", "phone_location_services", "location_id"),
            ("usb_features", "mobile_specs.lookup_usb_features.feature_name", "phone_usb_features", "feature_id"),
        ]:
            ids, _ = _resolve_array_fk(connectivity.get(arr_key, []), table_path)
            for _id in ids:
                plan.append({
                    "ref": f"connectivity.{arr_key}", "table": f"mobile_specs.{junc}",
                    "row": {"model_id": MODEL_ID_TOKEN, col: _id},
                })

    # -- network (+ bands + cellular features) -----------------------------
    network = final_json.get("network", {}) or {}
    if network:
        nrow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(network, nrow, {
            "number_of_sims": "number_of_sims", "esim_support": "esim_support",
            "sim_tray_position": "sim_tray_position", "bands_2g": "bands_2g",
            "bands_3g": "bands_3g", "volte": "volte", "vo5g": "vo5g", "vowifi": "vowifi",
        })
        sc = _resolve_fk(network.get("sim_configuration"), "mobile_specs.lookup_sim_configurations.configuration_name")
        if sc is not None:
            nrow["sim_config_id"] = sc
        plan.append({"ref": "network", "table": "mobile_specs.network", "row": nrow})
        band_table = "mobile_specs.lookup_network_bands.band_name"
        all_bands = list(network.get("bands_5g", []) or []) + list(network.get("bands_4g", []) or []) + list(network.get("bands_satellite", []) or [])
        band_ids, _ = _resolve_array_fk(all_bands, band_table)
        seen: set[int] = set()
        for bid in band_ids:
            if bid in seen:
                continue
            seen.add(bid)
            plan.append({
                "ref": "network.bands", "table": "mobile_specs.phone_network_bands",
                "row": {"model_id": MODEL_ID_TOKEN, "band_id": bid},
            })
        cf_ids, _ = _resolve_array_fk(network.get("cellular_features", []),
                                      "mobile_specs.lookup_cellular_features.feature_name")
        for fid in cf_ids:
            plan.append({
                "ref": "network.cellular_features", "table": "mobile_specs.phone_cellular_features",
                "row": {"model_id": MODEL_ID_TOKEN, "feature_id": fid},
            })

    # -- camera overview ---------------------------------------------------
    co = final_json.get("camera_overview", {}) or {}
    if co:
        corow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        for raw_key, col, table_path in [
            ("rear_camera_setup", "rear_camera_setup_id", "mobile_specs.lookup_rear_camera_setup.setup_name"),
            ("front_camera_setup", "front_camera_setup_id", "mobile_specs.lookup_front_camera_setup.setup_name"),
            ("front_camera_shape", "front_camera_shape_id", "mobile_specs.lookup_front_camera_shape.shape_name"),
            ("rear_camera_island_shape", "rear_camera_island_shape_id", "mobile_specs.lookup_rear_camera_island_shape.shape_name"),
            ("rear_camera_island_position", "rear_camera_island_position_id", "mobile_specs.lookup_rear_camera_island_position.position_name"),
            ("front_camera_position", "front_camera_position_id", "mobile_specs.lookup_front_camera_position.position_name"),
            ("flash", "flash_id", "mobile_specs.lookup_flash_types.flash_type"),
        ]:
            pk = _resolve_fk(co.get(raw_key), table_path)
            if pk:
                corow[col] = pk
        plan.append({"ref": "camera_overview", "table": "mobile_specs.camera_overview", "row": corow})

    # -- camera lenses (+ stabilization junction) --------------------------
    for idx, lens in enumerate(final_json.get("camera_lenses", []) or []):
        lrow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        lt = _resolve_fk(lens.get("lens_type"), "mobile_specs.lookup_lens_types.lens_type")
        af = _resolve_fk(lens.get("autofocus_type"), "mobile_specs.lookup_autofocus_types.autofocus_type")
        if lt is not None:
            lrow["lens_type_id"] = lt
        if af is not None:
            lrow["autofocus_type_id"] = af
        _copy_if_present(lens, lrow, {
            "sensor_model": "sensor_model", "sensor_type": "sensor_type", "megapixels": "megapixels",
            "sensor_size_denominator": "sensor_size_denominator", "sensor_size_decimal": "sensor_size_decimal",
            "pixel_size": "pixel_size", "aperture": "aperture", "focal_length": "focal_length",
            "fov": "fov", "digital_zoom_capacity": "digital_zoom_capacity",
            "optical_zoom_capacity": "optical_zoom_capacity", "is_macro_capable": "is_macro_capable",
            "lens_features": "lens_features",
        })
        cap = f"lens_{idx}_id"
        plan.append({
            "ref": f"camera_lenses[{idx}]", "table": "mobile_specs.camera_lens_specs", "row": lrow,
            "returning": "lens_id", "capture_as": cap,
        })
        stab_ids, _ = _resolve_array_fk(lens.get("stabilization", []),
                                        "mobile_specs.lookup_stabilization_types.stabilization_type")
        for sid in stab_ids:
            plan.append({
                "ref": f"camera_lenses[{idx}].stabilization", "table": "mobile_specs.lens_stabilization",
                "row": {"lens_id": f"${cap}", "stabilization_id": sid},
            })

    # -- OS & security (+ 3 junctions) -------------------------------------
    os_sec = final_json.get("os_and_security", {}) or {}
    if os_sec:
        osrow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(os_sec, osrow, {
            "os_update_years": "os_update_years", "security_update_years": "security_update_years",
        })
        op = _resolve_fk(os_sec.get("os_name"), "mobile_specs.lookup_os_versions.os_name")
        ui = _resolve_fk(os_sec.get("ui_skin"), "mobile_specs.lookup_ui_skins.ui_skin_name")
        if op is not None:
            osrow["os_id"] = op
        if ui is not None:
            osrow["ui_skin_id"] = ui
        plan.append({"ref": "os_and_security", "table": "mobile_specs.os_and_security", "row": osrow})
        for arr_key, table_path, junc, col in [
            ("biometrics", "mobile_specs.lookup_biometric_types.biometric_name", "phone_biometrics", "biometric_id"),
            ("unlock_methods", "mobile_specs.lookup_unlock_methods.method_name", "phone_unlock_methods", "unlock_method_id"),
            ("security_features", "mobile_specs.lookup_security_features.feature_name", "phone_security_features", "security_feature_id"),
        ]:
            ids, _ = _resolve_array_fk(os_sec.get(arr_key, []), table_path)
            for _id in ids:
                plan.append({
                    "ref": f"os_and_security.{arr_key}", "table": f"mobile_specs.{junc}",
                    "row": {"model_id": MODEL_ID_TOKEN, col: _id},
                })

    # -- certifications (+ 3 junctions) ------------------------------------
    certs = final_json.get("certifications", {}) or {}
    if certs:
        certrow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(certs, certrow, {
            "sar_head": "sar_head", "sar_body": "sar_body", "widevine_support": "widevine_support",
            "bis_certification": "bis_certification", "other_certifications": "other_certifications",
        })
        wl = _resolve_fk(certs.get("widevine_level"), "mobile_specs.lookup_widevine_levels.level_name")
        if wl is not None:
            certrow["widevine_level_id"] = wl
            certrow.setdefault("widevine_support", True)
        plan.append({"ref": "certifications", "table": "mobile_specs.certifications", "row": certrow})
        for arr_key, table_path, junc, col in [
            ("ip_ratings", "mobile_specs.lookup_ip_ratings.rating_name", "phone_ip_ratings", "ip_rating_id"),
            ("video_certifications", "mobile_specs.lookup_video_certifications.certification_name", "phone_video_certifications", "video_cert_id"),
            ("audio_certifications", "mobile_specs.lookup_audio_certifications.certification_name", "phone_audio_certifications", "audio_cert_id"),
        ]:
            ids, _ = _resolve_array_fk(certs.get(arr_key, []), table_path)
            for _id in ids:
                plan.append({
                    "ref": f"certifications.{arr_key}", "table": f"mobile_specs.{junc}",
                    "row": {"model_id": MODEL_ID_TOKEN, col: _id},
                })

    # -- AI capabilities (+ features junction) -----------------------------
    ai = final_json.get("ai_capabilities", {}) or {}
    if ai:
        airow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        asys = _resolve_fk(ai.get("ai_system"), "mobile_specs.lookup_ai_systems.system_name")
        aproc = _resolve_fk(ai.get("processing_type"), "mobile_specs.lookup_ai_processing_types.processing_type")
        if asys is not None:
            airow["ai_system_id"] = asys
        if aproc is not None:
            airow["processing_type_id"] = aproc
        plan.append({"ref": "ai_capabilities", "table": "mobile_specs.ai_capabilities", "row": airow})
        af_ids, _ = _resolve_array_fk(ai.get("ai_features", []), "mobile_specs.lookup_ai_features.feature_name")
        for fid in af_ids:
            plan.append({
                "ref": "ai_capabilities.ai_features", "table": "mobile_specs.phone_ai_features",
                "row": {"model_id": MODEL_ID_TOKEN, "ai_feature_id": fid},
            })

    # -- extra features (junction) -----------------------------------------
    ef_ids, _ = _resolve_array_fk(final_json.get("extra_features", []), "mobile_specs.lookup_extra_features.feature_name")
    for fid in ef_ids:
        plan.append({
            "ref": "extra_features", "table": "mobile_specs.phone_extra_features",
            "row": {"model_id": MODEL_ID_TOKEN, "extra_feature_id": fid},
        })

    # -- in the box (junction, with quantity/spec) -------------------------
    box_table = "mobile_specs.lookup_box_items.item_name"
    for item in final_json.get("in_the_box", []) or []:
        item_spec = None
        item_qty = 1
        if isinstance(item, int):
            box_pk: Any = item
        elif isinstance(item, str):
            box_pk = _resolve_fk(item, box_table)
        elif isinstance(item, dict):
            item_spec = item.get("item_specification") or item.get("specification")
            item_qty = item.get("quantity", 1)
            box_pk = _resolve_fk(item.get("item_name") or item.get("name", ""), box_table)
        else:
            continue
        if box_pk is not None:
            row = {"model_id": MODEL_ID_TOKEN, "box_item_id": box_pk, "quantity": item_qty}
            if item_spec is not None:
                row["item_specification"] = item_spec
            plan.append({"ref": "in_the_box", "table": "mobile_specs.phone_box_contents", "row": row})

    # -- video capabilities ------------------------------------------------
    vc = final_json.get("video_capabilities", {}) or {}
    if isinstance(vc, dict) and vc:
        vcrow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(vc, vcrow, {
            "rear_video_resolutions": "rear_video_resolutions",
            "front_video_resolutions": "front_video_resolutions",
            "slow_motion_resolutions": "slow_motion_resolutions",
        })
        if len(vcrow) > 1:
            plan.append({"ref": "video_capabilities", "table": "mobile_specs.video_capabilities", "row": vcrow})

    # -- performance benchmarks --------------------------------------------
    pb = final_json.get("performance_benchmarks", {}) or {}
    if isinstance(pb, dict) and pb:
        pbrow: dict[str, Any] = {"model_id": MODEL_ID_TOKEN}
        _copy_if_present(pb, pbrow, {
            "antutu_version": "antutu_version", "antutu_score": "antutu_score",
            "geekbench_version": "geekbench_version", "geekbench_single_core": "geekbench_single_core",
            "geekbench_multi_core": "geekbench_multi_core", "three_d_mark_test": "three_d_mark_test",
            "three_d_mark_score": "three_d_mark_score", "cooling_system": "cooling_system",
        })
        if len(pbrow) > 1:
            plan.append({"ref": "performance_benchmarks", "table": "mobile_specs.performance_benchmarks", "row": pbrow})

    # -- root-level camera_features (junction) -----------------------------
    root_cf_ids, _ = _resolve_array_fk(final_json.get("camera_features", []),
                                       "mobile_specs.lookup_camera_features.canonical")
    for fid in root_cf_ids:
        plan.append({
            "ref": "camera_features", "table": "mobile_specs.phone_camera_features",
            "row": {"model_id": MODEL_ID_TOKEN, "feature_id": fid},
        })

    return plan
