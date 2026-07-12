"""
Tasks U6.1, U6.2 — Relevance Selectors

Three READ-ONLY selectors that fetch grounding evidence per phone for explanation.
Called by explanation_service.py concurrently for all shortlisted phones.
"""

from __future__ import annotations

import logging

from app.core.models import BuyerProfile
from app.core.supabase_client import get_client

logger = logging.getLogger(__name__)

_USE_CASE_CATEGORY_MAP: dict[str, list[int]] = {
    "gaming":   [10, 6, 1, 3],
    "camera":   [2, 5, 15],
    "social":   [2, 5, 9, 3],
    "work":     [6, 9, 3, 13],
    "general":  [16, 6, 3, 8, 9],
    "student":  [3, 6, 9, 8, 16],
}

_CAMERA_IMPORTANCE_CATEGORIES: dict[str, list[int]] = {
    "critical":     [2, 5],
    "important":    [2],
    "not_priority": [],
}

_PERF_PRIORITY_CATEGORIES: dict[str, list[int]] = {
    "performance": [6, 1, 10],
    "battery":     [3, 4],
    "balanced":    [6, 3],
}

_ALWAYS_INCLUDE = [16]
_ALL_CATEGORIES = list(range(1, 17))  # fallback when no priorities known (m8)


def map_priorities_to_categories(profile: BuyerProfile) -> list[int]:
    seen: set[int] = set()
    ordered: list[int] = []

    def _add(ids: list[int]) -> None:
        for cid in ids:
            if cid not in seen:
                seen.add(cid)
                ordered.append(cid)

    if profile.primary_use: _add(_USE_CASE_CATEGORY_MAP.get(profile.primary_use, _ALWAYS_INCLUDE))
    if profile.camera_importance: _add(_CAMERA_IMPORTANCE_CATEGORIES.get(profile.camera_importance, []))
    if profile.performance_priority: _add(_PERF_PRIORITY_CATEGORIES.get(profile.performance_priority, []))
    _add(_ALWAYS_INCLUDE)
    return ordered


def fetch_inference_entries(model_id: int, limit: int = 6) -> list[dict]:
    # NOTE: inference_entries.confidence is type TEXT in the DB — not numeric.
    # Do NOT use .gte() / .lte() on it; PostgREST applies lexicographic comparison. (M4)
    result = (
        get_client()
        .schema("pipeline")
        .table("inference_entries")
        .select("rule_key,inference_text,sentiment,confidence,defers_to_runb_category")
        .eq("model_id", model_id)
        .eq("conflict_flag", False)
        .eq("emitted_to_embedding", True)
        .limit(limit)
        .execute()
    )
    return result.data or []


def fetch_inference_entries_batch(
    model_ids: list[int], limit: int = 6
) -> dict[int, list[dict]]:
    """Batched form of fetch_inference_entries: ONE .in_() query for every phone in
    the shortlist, grouped into {model_id: [entries]} in memory with the same
    per-phone `limit` applied. Replaces N separate single-phone round-trips.

    We over-fetch (no global cap) and cap per phone in Python, because a single
    LIMIT would apply to the whole result set, not per model_id.
    """
    if not model_ids:
        return {}
    result = (
        get_client()
        .schema("pipeline")
        .table("inference_entries")
        .select("model_id,rule_key,inference_text,sentiment,confidence,defers_to_runb_category")
        .in_("model_id", model_ids)
        .eq("conflict_flag", False)
        .eq("emitted_to_embedding", True)
        .execute()
    )
    grouped: dict[int, list[dict]] = {mid: [] for mid in model_ids}
    for row in (result.data or []):
        mid = row.get("model_id")
        if mid in grouped and len(grouped[mid]) < limit:
            grouped[mid].append(row)
    return grouped


def fetch_experience_entries(model_id: int, category_ids: list[int], limit: int = 4) -> list[dict]:
    if not category_ids:
        category_ids = _ALL_CATEGORIES  # (m8)

    url_res = get_client().schema("pipeline").table("inferred_specs").select("url_registry_id").eq("model_id", model_id).execute()
    url_ids = [r["url_registry_id"] for r in (url_res.data or []) if r.get("url_registry_id")]
    if not url_ids:
        return []

    result = (
        get_client().schema("pipeline").table("phone_experiences")
        .select("experience_text,sentiment,evidence_quote,confidence,category_id")
        .in_("url_registry_id", url_ids)
        .in_("category_id", category_ids)
        .eq("is_suppressed", False)
        .eq("is_superseded", False)
        .gte("confidence", 0.75)
        .order("confidence", desc=True)
        .limit(limit)
        .execute()
    )
    return result.data or []


def fetch_experience_entries_batch(
    model_ids: list[int], category_ids: list[int], limit: int = 4
) -> dict[int, list[dict]]:
    """Batched form of fetch_experience_entries.

    The per-phone version does TWO sequential queries per phone (model→url_ids via
    inferred_specs, then experiences by those url_ids). For N phones that's 2N
    round-trips. This collapses it to exactly TWO queries total:
      1. inferred_specs.url_registry_id for ALL model_ids (one .in_()),
      2. phone_experiences for ALL those url_ids (one .in_()),
    then maps experiences back to their model via url_registry_id, ordering by
    confidence and applying the per-phone `limit` in memory.
    """
    if not model_ids:
        return {}
    if not category_ids:
        category_ids = _ALL_CATEGORIES  # (m8)

    client = get_client()

    # 1. model_id → [url_registry_id] for every phone, in one query.
    url_res = (
        client.schema("pipeline").table("inferred_specs")
        .select("model_id,url_registry_id")
        .in_("model_id", model_ids)
        .execute()
    )
    url_to_model: dict = {}
    all_url_ids: list = []
    for r in (url_res.data or []):
        uid = r.get("url_registry_id")
        mid = r.get("model_id")
        if uid and mid is not None:
            url_to_model[uid] = mid
            all_url_ids.append(uid)

    grouped: dict[int, list[dict]] = {mid: [] for mid in model_ids}
    if not all_url_ids:
        return grouped

    # 2. All qualifying experiences for all those url_ids, in one query. Ordered
    #    by confidence so the per-phone in-memory trim keeps the strongest.
    result = (
        client.schema("pipeline").table("phone_experiences")
        .select("url_registry_id,experience_text,sentiment,evidence_quote,confidence,category_id")
        .in_("url_registry_id", all_url_ids)
        .in_("category_id", category_ids)
        .eq("is_suppressed", False)
        .eq("is_superseded", False)
        .gte("confidence", 0.75)
        .order("confidence", desc=True)
        .execute()
    )
    for row in (result.data or []):
        mid = url_to_model.get(row.get("url_registry_id"))
        if mid is None or mid not in grouped:
            continue
        if len(grouped[mid]) < limit:
            # Drop the join key before handing back (parity with the per-phone
            # selector, which never selected url_registry_id).
            row.pop("url_registry_id", None)
            grouped[mid].append(row)
    return grouped


def fetch_matching_specs(model_id: int, profile: BuyerProfile) -> list[dict]:
    """G1 — Fetch quantitative Run A spec facts from mobile_specs for one phone."""
    client = get_client()
    specs: list[dict] = []

    # 1. Chipset — always
    try:
        res = client.schema("mobile_specs").table("phones").select("chipsets!fk_phones_chipset(chipset_name,fabrication_node,cpu_architecture,gpu_name)").eq("model_id", model_id).limit(1).execute()
        if res.data:
            c = (res.data[0].get("chipsets") or {})
            parts = [p for p in [c.get("chipset_name"), f"{c['fabrication_node']}nm" if c.get("fabrication_node") else None, c.get("cpu_architecture"), f"GPU: {c['gpu_name']}" if c.get("gpu_name") else None] if p]
            if parts: specs.append({"category": "chipset", "fact": ", ".join(parts)})
    except Exception: pass

    # 2. Battery / charging — always
    try:
        res = client.schema("mobile_specs").table("charging_specs").select("battery_capacity,charging_power,wireless_charging,wireless_charging_power").eq("model_id", model_id).limit(1).execute()
        if res.data:
            r = res.data[0]
            parts = [p for p in [f"{r['battery_capacity']}mAh" if r.get("battery_capacity") else None, f"{r['charging_power']}W wired" if r.get("charging_power") else None, f"{r['wireless_charging_power']}W wireless" if r.get("wireless_charging") and r.get("wireless_charging_power") else None] if p]
            if parts: specs.append({"category": "battery", "fact": ", ".join(parts)})
    except Exception: pass

    # 3. Camera lenses — only when camera is a stated priority
    if profile.camera_importance in ("critical", "important") or profile.primary_use == "camera":
        try:
            res = client.schema("mobile_specs").table("camera_lens_specs").select("megapixels,aperture,sensor_size_denominator,optical_zoom_capacity,front_camera_position_id").eq("model_id", model_id).is_("front_camera_position_id", "null").order("megapixels", desc=True).limit(3).execute()
            for r in (res.data or []):
                parts = [p for p in [f"{r['megapixels']}MP" if r.get("megapixels") else None, f"f/{r['aperture']}" if r.get("aperture") else None, f"1/{r['sensor_size_denominator']}\" sensor" if r.get("sensor_size_denominator") else None, f"{r['optical_zoom_capacity']}x optical zoom" if r.get("optical_zoom_capacity") else None] if p]
                if parts: specs.append({"category": "camera", "fact": " ".join(parts)})
        except Exception: pass

    # 4. Benchmarks — only when gaming or top performance
    if profile.primary_use == "gaming" or profile.performance_priority == "performance":
        try:
            res = client.schema("mobile_specs").table("performance_benchmarks").select("antutu_score,geekbench_single_core,geekbench_multi_core,cooling_system").eq("model_id", model_id).limit(1).execute()
            if res.data:
                r = res.data[0]
                parts = [p for p in [f"AnTuTu {r['antutu_score']:,}" if r.get("antutu_score") else None, f"GB6 {r['geekbench_single_core']}/{r['geekbench_multi_core']}" if r.get("geekbench_single_core") else None, f"cooling: {r['cooling_system']}" if r.get("cooling_system") else None] if p]
                if parts: specs.append({"category": "benchmarks", "fact": ", ".join(parts)})
        except Exception: pass

    # 5. Display — social/work/student/general
    if not profile.primary_use or profile.primary_use in ("social", "work", "student", "general"):
        try:
            res = client.schema("mobile_specs").table("phone_displays").select("size_inch,refresh_rate,brightness_hbm,brightness_peak").eq("model_id", model_id).order("size_inch", desc=True).limit(1).execute()
            if res.data:
                r = res.data[0]
                bright = f"{r['brightness_peak']}nits peak" if r.get("brightness_peak") else f"{r['brightness_hbm']}nits HBM" if r.get("brightness_hbm") else None
                parts = [p for p in [f"{r['size_inch']}\"" if r.get("size_inch") else None, f"{r['refresh_rate']}Hz" if r.get("refresh_rate") else None, bright] if p]
                if parts: specs.append({"category": "display", "fact": " ".join(parts)})
        except Exception: pass

    logger.debug("fetch_matching_specs: model_id=%d -> %d spec facts", model_id, len(specs))
    return specs


# ── Pre-assembled spec blob selector (catalog.phone_spec_blobs) ───────────────
# The catalog schema stores a fully pre-assembled, frontend-rendered spec blob
# per phone (one row per model_id). Using it for explanations means the LLM's
# claims are grounded in the EXACT same facts the user sees on the spec page —
# no re-joining a dozen mobile_specs tables, no risk of drift. The blob is large,
# so we extract only the sections relevant to THIS user's stated preferences
# (durability only when they care about durability, network only when an ISP is
# set, camera sections when camera matters, etc.) to keep the prompt focused.

# Maps a blob top-level section -> when to include it. A section is included if
# ANY of its trigger predicates fire for the profile. "always" sections are
# included for every phone. Predicates read the typed columns + extra_preferences.
_BLOB_SECTIONS_ALWAYS: tuple[str, ...] = (
    "battery_and_charging",
    "os_and_security",
    "processor_details",
)


def _extra(profile: BuyerProfile) -> dict:
    return profile.extra_preferences or {}


def _wants_camera(profile: BuyerProfile) -> bool:
    e = _extra(profile)
    return (
        profile.camera_importance in ("critical", "important")
        or profile.primary_use == "camera"
        or e.get("camera_style") in ("natural", "punchy")
        or e.get("camera_usage") in ("heavy", "social_creator", "professional")
    )


def _wants_durability(profile: BuyerProfile) -> bool:
    return _extra(profile).get("durability_priority") in ("rugged", "balanced")


def _wants_network(profile: BuyerProfile) -> bool:
    isp = _extra(profile).get("isp")
    return bool(isp) and isp != "no_preference"


def _wants_performance(profile: BuyerProfile) -> bool:
    return profile.primary_use == "gaming" or profile.performance_priority == "performance"


def _wants_display(profile: BuyerProfile) -> bool:
    e = _extra(profile)
    return (
        not profile.primary_use
        or profile.primary_use in ("social", "work", "student", "general")
        or bool(e.get("display_pref"))
    )


def _wants_ai(profile: BuyerProfile) -> bool:
    return _extra(profile).get("ai_importance") in ("important", "nice_to_have")


def _wants_audio(profile: BuyerProfile) -> bool:
    # Audio is cheap and broadly useful; include for social/general/student or
    # when special_requirements hints at it. Kept conservative otherwise.
    return profile.primary_use in ("social", "general", "student")


def select_blob_sections(profile: BuyerProfile) -> list[str]:
    """Decide which blob sections to surface for this user's priorities."""
    sections: list[str] = list(_BLOB_SECTIONS_ALWAYS)

    def _add(name: str) -> None:
        if name not in sections:
            sections.append(name)

    if _wants_camera(profile):
        for s in ("cameras", "photo", "video", "camera_features"):
            _add(s)
    if _wants_durability(profile):
        for s in ("body", "certifications"):
            _add(s)
    if _wants_network(profile):
        _add("network")
        _add("connectivity")
    if _wants_performance(profile):
        _add("performance_and_benchmarks")
    if _wants_display(profile):
        _add("display")
    if _wants_ai(profile):
        _add("ai_and_smart_features")
    if _wants_audio(profile):
        _add("audio")
    return sections


def fetch_spec_blob_sections(model_id: int, profile: BuyerProfile) -> dict:
    """
    Fetch the pre-assembled spec blob (catalog.phone_spec_blobs) for one phone and
    return ONLY the sections relevant to this user's stated preferences. Returns a
    dict of {section_name: section_value}. Empty dict on any error / missing row
    (the explanation falls back to inference + experience grounding alone).
    """
    try:
        res = (
            get_client()
            .schema("catalog")
            .table("phone_spec_blobs")
            .select("blob")
            .eq("model_id", model_id)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        logger.warning("fetch_spec_blob_sections: query failed for model_id=%d: %s", model_id, exc)
        return {}

    if not res.data:
        return {}
    blob = res.data[0].get("blob") or {}
    if not isinstance(blob, dict):
        return {}

    wanted = select_blob_sections(profile)
    selected: dict = {}
    for name in wanted:
        val = blob.get(name)
        if val:  # skip null/empty sections
            selected[name] = val
    logger.debug(
        "fetch_spec_blob_sections: model_id=%d -> %d/%d sections (%s)",
        model_id, len(selected), len(wanted), list(selected.keys()),
    )
    return selected


def fetch_spec_blob_sections_batch(
    model_ids: list[int], profile: BuyerProfile
) -> dict[int, dict]:
    """Batched form of fetch_spec_blob_sections: ONE .in_() query for all phones'
    blobs, each filtered to the profile's wanted sections in memory. Returns
    {model_id: {section_name: section_value}}. Missing/un-baked phones map to {}.
    """
    if not model_ids:
        return {}
    try:
        res = (
            get_client()
            .schema("catalog")
            .table("phone_spec_blobs")
            .select("model_id,blob")
            .in_("model_id", model_ids)
            .execute()
        )
    except Exception as exc:
        logger.warning("fetch_spec_blob_sections_batch: query failed: %s", exc)
        return {mid: {} for mid in model_ids}

    wanted = select_blob_sections(profile)
    out: dict[int, dict] = {mid: {} for mid in model_ids}
    for row in (res.data or []):
        mid = row.get("model_id")
        if mid not in out:
            continue
        blob = row.get("blob") or {}
        if not isinstance(blob, dict):
            continue
        selected: dict = {}
        for name in wanted:
            val = blob.get(name)
            if val:
                selected[name] = val
        out[mid] = selected
    return out


# ── Requirement highlights (per-card matched specs) ───────────────────────
# Instead of generic specs, each result card shows the specs that map to THIS
# user's stated needs: durability -> IP rating + build, Airtel -> 5G band
# coverage, updates -> OS+security policy, etc. Deterministic (no LLM): we read
# the blob sections and the profile and emit {need, label, value} chips. The
# frontend renders these on the card so the user immediately sees how the phone
# meets what they asked for.

def _first_line(val) -> str | None:
    """Blob values are often multi-line strings; take the first meaningful line."""
    if val in (None, ""):
        return None
    s = str(val).strip()
    if not s:
        return None
    return s.split("\n")[0].strip()


def build_requirement_highlights(blob_sections: dict, profile: BuyerProfile) -> list[dict]:
    """
    Map each of the user's stated requirements to the concrete spec on THIS phone
    that satisfies it. Returns an ordered list of chips:
        {"need": "durability", "label": "Durability", "value": "IP68 · vegan-leather back"}
    Order follows priority (the things the user cared about most come first).
    Safe on partial/empty blobs — only emits a chip when the backing spec exists.
    """
    e = profile.extra_preferences or {}
    bs = blob_sections or {}
    chips: list[dict] = []

    def _add(need: str, label: str, value: str | None) -> None:
        if value:
            chips.append({"need": need, "label": label, "value": value})

    # 1. Durability (rugged / water resistance)
    if _wants_durability(profile):
        cert = bs.get("certifications") or {}
        body = bs.get("body") or {}
        ip = _first_line(cert.get("ip_rating"))
        # Build is multi-line (e.g. "Glass Front\nBack (...)\nMetal Frame"); prefer
        # the frame line as the durability signal, else collapse to one phrase.
        build_raw = body.get("build")
        build = None
        if build_raw:
            lines = [ln.strip() for ln in str(build_raw).split("\n") if ln.strip()]
            frame_line = next((ln for ln in lines if "frame" in ln.lower()), None)
            build = frame_line or (", ".join(lines[:2]) if lines else None)
        parts = [p for p in [ip, build] if p]
        _add("durability", "Durability", " · ".join(parts) if parts else None)

    # 2. Network / ISP coverage
    if _wants_network(profile):
        net = bs.get("network") or {}
        isp = (e.get("isp") or "").title()
        bands5g = net.get("bands_5g")
        if bands5g:
            # Count distinct 5G n-bands as a simple coverage signal.
            import re as _re
            n_bands = sorted(set(_re.findall(r"n\d+", str(bands5g))))
            if n_bands:
                val = f"{len(n_bands)} 5G bands" + (f" — good {isp} coverage" if isp else "")
                _add("network", f"{isp} 5G" if isp else "5G", val)
        if not any(c["need"] == "network" for c in chips):
            if net.get("vo5g") == "Yes":
                _add("network", f"{isp} 5G" if isp else "5G", "VoNR / 5G calling supported")

    # 3. Software updates longevity
    if e.get("min_update_years"):
        osd = bs.get("os_and_security") or {}
        policy = _first_line(osd.get("software_upgrade_policy"))
        _add("updates", "Updates", policy)

    # 4. Camera (style / importance)
    if _wants_camera(profile):
        cams = bs.get("cameras") or {}
        main = (cams.get("main_camera") or {}) if isinstance(cams, dict) else {}
        mp = main.get("megapixels")
        ap = main.get("aperture")
        ois = main.get("ois")
        parts = [p for p in [mp, ap, ("OIS" if ois and "OIS" in str(ois) else None)] if p]
        _add("camera", "Camera", " · ".join(parts) if parts else None)

    # 5. Battery size target
    if e.get("min_battery_capacity"):
        bat = bs.get("battery_and_charging") or {}
        cap = _first_line(bat.get("battery_capacity"))
        power = _first_line(bat.get("charger_output_power"))
        parts = [p for p in [cap, (f"{power} charging" if power else None)] if p]
        _add("battery", "Battery", " · ".join(parts) if parts else None)

    # 6. Performance (gaming / top performance)
    if _wants_performance(profile):
        perf = bs.get("performance_and_benchmarks") or {}
        proc = bs.get("processor_details") or {}
        antutu = _first_line(perf.get("antutu_score"))
        chip = _first_line(proc.get("chipset")) or _first_line(proc.get("cpu_chipset"))
        if antutu:
            _add("performance", "Performance", f"AnTuTu {antutu}" + (f" · {chip}" if chip else ""))
        elif chip:
            _add("performance", "Performance", chip)

    # 7. Storage target
    if e.get("min_storage"):
        # Storage lives on variants, not a blob section; surface the target as a
        # soft chip only if the cards layer didn't already show it. Skipped here
        # to avoid implying a spec we didn't read.
        pass

    logger.debug(
        "build_requirement_highlights: model -> %d chips (%s)",
        len(chips), [c["need"] for c in chips],
    )
    return chips
