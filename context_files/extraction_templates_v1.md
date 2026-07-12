# TechAdvisor — Extraction Templates
## Version 1.0
**Status:** Current — Production Reference
**Module:** Admin Backend — Run A (Spec Extraction) + Run B (Experience Extraction)
**Source of truth files (in priority order):**
- `app/config/spec_template.yaml` — field schema and output structure
- `app/config/ecd_disambiguation.yaml` — source priority + disambiguation rules
- `app/services/ecd_generator.py` — ECD assembly, critical rules, lookup allowed values
- `app/config/extraction_schema_run_a.py` — Pydantic output schema
- `app/config/field_mapping.py` — FK and array field path mappings
- `app/config/extraction_examples_run_a_v2.py` — Run A few-shot examples
- `app/config/extraction_examples_run_b_v2_stage1.py` — Run B Stage 1 examples
**Last updated:** May 2026

---

## Document Structure

This document is a complete extraction reference for both Run A (spec extraction) and Run B (experience extraction). It is written to be read by:
- Gemini (via the assembled ECD system prompt at extraction time)
- Engineers modifying the extraction schema or rules
- AI coding agents implementing new pipeline phases

**Table of Contents:**

1. [ECD System Overview](#1-ecd-system-overview)
2. [Source Priority Rules](#2-source-priority-rules)
3. [Field Schema — Full Spec Template](#3-field-schema--full-spec-template)
4. [Structural Field Rules](#4-structural-field-rules)
5. [Per-Field Evidence Attribution (_source)](#5-per-field-evidence-attribution-_source)
6. [14 Critical Extraction Rules](#6-14-critical-extraction-rules)
7. [Disambiguation Rules](#7-disambiguation-rules)
8. [Lookup Field Allowed Values](#8-lookup-field-allowed-values)
9. [Field Mapping Reference](#9-field-mapping-reference)
10. [Field Priority Map (Enrichment)](#10-field-priority-map-enrichment)
11. [Run A Few-Shot Examples](#11-run-a-few-shot-examples)
12. [Run B Stage 1 — Experience Extraction](#12-run-b-stage-1--experience-extraction)
13. [Run B Stage 2 — Experience Aggregation Rules](#13-run-b-stage-2--experience-aggregation-rules)

---

## 1. ECD System Overview

The ECD (Extraction Context Document) is the system prompt assembled and passed to `call_gemini_json()` for every Run A extraction. It is built fresh per request, cached per `(phone_type, has_transcript)` key, and never stored or returned to the frontend.

**Assembly order (from `ecd_generator.build_ecd()`):**

```
1. Header: "You are a precision mobile phone spec extraction engine."
2. Source Priority Block    (from ecd_disambiguation.yaml)
3. Phone Type Instructions  (standard / foldable / flippable — specific rules per form factor)
4. Disambiguation Rules     (from ecd_disambiguation.yaml)
5. Critical Extraction Rules (14 rules — hardcoded in ecd_generator.py)
6. Field Schema             (from spec_template.yaml output section)
7. Lookup Allowed Values    (canonical strings per field — hardcoded in ecd_generator.py)
8. [OPTIONAL] Transcript Context block (only if has_transcript=True)
9. [OPTIONAL] Extra context (admin-injected notes, if any)
```

Plus, in `extraction_run_a.py`, the service appends to the ECD:
- `_EXTRACTION_RULES` (additional India-specific and pipeline rules)
- `_FOLDABLE_RULES` or `_STANDARD_RULES` (phone-type-specific dimension rules)
- Few-shot examples block (from `extraction_examples_run_a_v2.py`)

**Cache behaviour:** `_ECD_CACHE` is a module-level dict keyed by `"phone_type::transcript=True/False"`. Invalidated by `POST /approval/admin/ecd/refresh`. After invalidation, the next extraction call per phone_type triggers a full rebuild.

**Phone type detection** (before ECD assembly, in `extraction_run_a._detect_phone_type()`):
- Keywords "flip", "razr" → `PHONE_TYPE_FLIPPABLE`
- Keywords "fold", "find n" → `PHONE_TYPE_FOLDABLE`
- Default → `PHONE_TYPE_STANDARD`

---

## 2. Source Priority Rules

When the same field appears in multiple sources and values conflict, resolve using this priority:

**Priority 1 — OEM Official Site (highest authority)**
Direct manufacturer specification. Always authoritative on hardware specs. If the OEM site states a value, use it regardless of what other sources say.

**Priority 2 — YouTube Transcript**
Indian market reviewer with physical device. Reliable for:
- `charger_in_box`
- `in_the_box` contents
- India-specific colour availability
- India-specific variant configurations
- Real-world confirmations

**Exception — Aggregator beats Transcript for these fields:**
Transcripts approximate and round numbers in spoken language. For these fields, prefer aggregator even over transcript:
- `displays[*].resolution_height_px`
- `displays[*].resolution_width_px`
- `charging.battery_capacity`
- `camera_lenses[*].megapixels`
- `body.length`, `body.breadth`, `body.height`, `body.weight`
- `network.bands_5g`, `network.bands_4g`

**Priority 3 — Aggregator Site (GSMArena, Smartprix)**
Comprehensive spec coverage but may reflect global/EU specifications rather than India retail unit. Use as fallback when OEM and transcript are both silent.

---

## 3. Field Schema — Full Spec Template

This is the complete output structure from `app/config/spec_template.yaml`. All fields must be present in the output JSON (use `null` for missing scalars, `[]` for missing arrays). Units: INR | mm | grams | GB | GHz | ISO 8601 dates.

```yaml
brand:
  brand_name: null                         # str — exact brand name

phone_identity:
  model_name: null                         # str — exact model name as sold in India
  launch_date: null                        # str — ISO 8601 date (YYYY-MM-DD)

chipset:
  chipset_name: null                       # str — full marketing name
  cpu_architecture: null                   # str — ARM architecture version
  fabrication_node: null                   # int — nm (e.g. 3, 4, 6)
  number_of_cores: null                    # int — total core count
  cpu_high_performance: null               # str — e.g. "2x4.47 GHz Oryon V2 Phoenix L"
  cpu_performance_cores: null              # str — e.g. "6x3.53 GHz Oryon V2 Phoenix M"
  cpu_efficiency_cores: null               # str — e.g. "4x2.0 GHz Cortex-A520"
  cpu_clock_speed: null                    # float — max clock speed in GHz
  gpu_name: null                           # str — full GPU name
  gpu_architecture: null                   # str — GPU family/architecture
  gpu_unit_count: null                     # int — number of shader slices/cores
  gpu_unit_type: null                      # str — "slices" | "cores" | "clusters"
  gpu_clock_speed: null                    # float — GPU clock in MHz
  npu_details: null                        # str — NPU name/description
  npu_tops: null                           # float — TOPS value

variants:                                  # Array — one entry per RAM/storage combo
  - ram_capacity: null                     # int — GB (physical RAM only, not virtual)
    ram_type: null                         # str — LOOKUP → lookup_ram_types
    ram_frequency: null                    # float — GHz
    virtual_ram_availability: null         # bool
    virtual_ram_size: null                 # int — GB
    storage_capacity: null                 # int — ALWAYS in GB; convert 1TB → 1024
    storage_type: null                     # str — LOOKUP → lookup_storage_types
    expandable_storage: null               # bool
    launch_price: null                     # float — INR (India launch price only)
    is_base_variant: null                  # bool — STRUCTURAL FIELD (no _source)
                                           # TRUE on exactly one variant (lowest RAM/storage)

displays:                                  # Array — 1 entry standard; 2 entries foldable/flippable
  - display_type: null                     # str — STRUCTURAL: "Main" | "Inner" | "Cover"
    display_position: null                 # str — STRUCTURAL: "Primary" | "Secondary"
    panel_type: null                       # str — LOOKUP → lookup_panel_types
    size_inch: null                        # float — diagonal screen size
    resolution_height_px: null             # int — taller dimension in pixels
    resolution_width_px: null              # int — shorter dimension in pixels
    aspect_ratio: null                     # str — e.g. "20:9", "19.5:9"
    colour_depth: null                     # int — bits (usually 8 or 10)
    refresh_rate: null                     # int — maximum Hz
    brightness_hbm: null                   # int — HBM brightness in nits
    brightness_peak: null                  # int — peak brightness in nits
    pwm_frequency: null                    # int — Hz (higher = less flicker = better)
    screen_to_body_ratio: null             # float — percentage e.g. 92.3
    screen_shape: null                     # str — LOOKUP → lookup_screen_shapes
    glass_protection: null                 # str — LOOKUP → lookup_glass_protection
    display_features: []                   # list[str] — JUNCTION (no _source wrapper)

body:
  length: null                             # float — mm (height of phone, unfolded)
  breadth: null                            # float — mm (width of phone, unfolded)
  height: null                             # float — mm (thickness, unfolded)
  length_folded: null                      # float — mm FOLDABLE/FLIPPABLE ONLY (folded state)
  breadth_folded: null                     # float — mm FOLDABLE/FLIPPABLE ONLY (folded state)
  height_folded: null                      # float — mm FOLDABLE/FLIPPABLE ONLY (folded state)
  weight: null                             # float — grams
  build: null                              # str — material description (front/frame/back)
  buttons: null                            # str — button layout description
  colors: null                             # str — comma-separated color names (India variants)
  has_stylus: null                         # bool
  stylus_features: null                    # str — only if has_stylus=true
  other_features: null                     # str — physical features not covered elsewhere

charging:
  battery_capacity: null                   # int — mAh
  battery_type: null                       # str — LOOKUP → lookup_battery_types
  charging_voltage: null                   # float — V
  charging_ampere: null                    # float — A
  charging_power: null                     # int — W (max wired charging)
  cable_type: null                         # str — LOOKUP → lookup_cable_types
  proprietary_charging: null               # str — LOOKUP → lookup_proprietary_charging
  charger_in_box: null                     # bool — INDIA RETAIL UNIT SPECIFICALLY
  wireless_charging: null                  # bool
  wireless_charging_power: null            # int — W
  wireless_charging_standard: null         # str — LOOKUP → lookup_wireless_charging_standards
  reverse_wireless_charging: null          # bool
  reverse_wireless_charging_power: null    # int — W
  charger_technologies: []                 # list[str] — JUNCTION (no _source)
  battery_and_charging_features: null      # str — free-text summary

audio:
  speaker_count: null                      # int
  speaker_positions: null                  # str — e.g. "Bottom + Earpiece (Stereo)"
  microphone_count: null                   # int
  microphone_positions: null               # str — e.g. "Top, Bottom"
  has_3_5mm_jack: null                     # bool
  audio_features: null                     # str — free-text (Dolby Atmos speaker, spatial audio, etc.)
  audio_codecs: []                         # list[str] — JUNCTION (no _source)

sensors:
  fingerprint_sensor: null                 # str — e.g. "Under-display (Ultrasonic)"
  other_sensors: []                        # list[str] — JUNCTION (no _source)

connectivity:
  wifi_standard: null                      # str — LOOKUP → lookup_wifi_standards
  wifi_technologies: []                    # list[str] — JUNCTION (no _source)
  bluetooth_version: null                  # str — LOOKUP (version number only, e.g. "5.4")
  usb_standard: null                       # str — LOOKUP → lookup_usb_standards
  usb_features: []                         # list[str] — JUNCTION (no _source)
  nfc: null                                # bool
  uwb: null                                # bool
  ir_blaster: null                         # bool
  wifi_hotspot: null                       # bool
  location_services: []                    # list[str] — JUNCTION (no _source)

network:
  number_of_sims: null                     # int
  esim_support: null                       # bool
  sim_configuration: null                  # str — LOOKUP → lookup_sim_configurations
  sim_tray_position: null                  # str — e.g. "Bottom", "Left"
  bands_2g: null                           # str — e.g. "GSM: B2/B3/B5/B8"
  bands_3g: null                           # str — e.g. "UMTS: B1/B2/B5/B8"
  bands_4g: []                             # list[str] — JUNCTION; use "B" prefix (B1, B28, B41)
  bands_5g: []                             # list[str] — JUNCTION; use "n" prefix (n28, n78)
  cellular_features: []                    # list[str] — JUNCTION (no _source)
  volte: null                              # bool — requires explicit VoLTE statement
  vo5g: null                               # bool — requires explicit VoNR/Vo5G statement
  vowifi: null                             # bool — requires explicit Wi-Fi Calling statement

camera_overview:
  rear_camera_setup: null                  # str — LOOKUP → lookup_rear_camera_setup (Single/Dual/Triple/Quad)
  rear_camera_island_shape: null           # str — LOOKUP → lookup_rear_camera_island_shape
  rear_camera_island_position: null        # str — LOOKUP → lookup_rear_camera_island_position
  front_camera_setup: null                 # str — LOOKUP → lookup_front_camera_setup
  front_camera_shape: null                 # str — LOOKUP → lookup_front_camera_shape
  front_camera_position: null              # str — LOOKUP → lookup_front_camera_position
  flash: null                              # str — LOOKUP → lookup_flash_types

camera_lenses:                             # Array — STRICT ORDER: Main → Ultra-wide → Telephoto → Macro → Depth → Front
  - lens_type: null                        # str — STRUCTURAL; "Main" | "Ultra-wide" | "Telephoto" | "Periscope" | "Macro" | "Depth" | "Front"
    sensor_model: null                     # str — e.g. "Samsung ISOCELL HP2"
    sensor_type: null                      # str — e.g. "ISOCELL", "CMOS", "BSI"
    megapixels: null                       # float — e.g. 200.0, 50.0, 12.0
    sensor_size_denominator: null          # float — the X in "1/X inch" notation
    pixel_size: null                       # float — µm
    aperture: null                         # float — numeric value only (1.7 from f/1.7)
    focal_length: null                     # int — mm equivalent
    fov: null                              # int — degrees
    optical_zoom_capacity: null            # float — e.g. 3.0 for 3× optical
    digital_zoom_capacity: null            # float — e.g. 100.0 for 100× digital
    autofocus_type: null                   # str — LOOKUP → lookup_autofocus_types
    is_macro_capable: null                 # bool
    lens_features: null                    # str — free-text for other lens features
    stabilization: []                      # list[str] — JUNCTION (no _source)
    camera_features: []                    # list[str] — JUNCTION (no _source)

# NOTE: video_capabilities block is intentionally absent from this schema.
# video_capabilities is extracted by Run A but has no mobile_specs destination table
# in v1. The commit orchestrator strips it with final_json.pop("video_capabilities", None).
# Do NOT add it back here until mobile_specs.video_capabilities is created (v2 work).

os_and_security:
  os_name: null                            # str — LOOKUP → lookup_os_versions (e.g. "Android 15")
  ui_skin: null                            # str — LOOKUP → lookup_ui_skins (e.g. "One UI 7")
  os_update_years: null                    # int — guaranteed major OS update years
  security_update_years: null              # int — guaranteed security patch years
  biometrics: []                           # list[str] — JUNCTION (no _source)
  unlock_methods: []                       # list[str] — JUNCTION (no _source)
  security_features: []                    # list[str] — JUNCTION (no _source)

certifications:
  ip_ratings: []                           # list[str] — JUNCTION (no _source)
  sar_head: null                           # float — W/kg at 0mm separation (India standard)
  sar_body: null                           # float — W/kg at 0mm separation (India standard)
  widevine_support: null                   # bool
  widevine_level: null                     # str — LOOKUP: "L1" | "L2" | "L3"
  bis_certification: null                  # bool — BIS India certification
  other_certifications: null               # str — free-text (e.g. MIL-STD-810H)
  video_certifications: []                 # list[str] — JUNCTION (no _source)
  audio_certifications: []                 # list[str] — JUNCTION (no _source)

ai_capabilities:
  ai_system: null                          # str — LOOKUP → lookup_ai_systems
  processing_type: null                    # str — LOOKUP → lookup_ai_processing_types
  ai_features: []                          # list[str] — JUNCTION (no _source)

extra_features: []                         # list[str] — JUNCTION; notable features not in other sections

in_the_box:                                # Array — one entry per distinct item
  - item_name: null                        # str — item name
    item_specification: null               # str — optional detail (e.g. "Non-Bluetooth")
    quantity: 1                            # int — PLAIN int, no _source wrapper
```

---

## 4. Structural Field Rules

**Structural fields** are written as plain Python types with NO `_source` wrapper:

| Field | Type | Rule |
|---|---|---|
| `displays[*].display_type` | str | "Main" (standard) / "Inner" (foldable inner) / "Cover" (foldable cover) |
| `displays[*].display_position` | str | INVARIANT: Inner → "Primary", Cover → "Secondary", Main → "Primary" |
| `camera_lenses[*].lens_type` | str | "Main" / "Ultra-wide" / "Telephoto" / "Periscope" / "Macro" / "Depth" / "Front" |
| `variants[*].is_base_variant` | bool | True on exactly ONE variant — the lowest RAM/storage combo |
| `in_the_box[*].quantity` | int | Plain integer, always present, default 1 |

**Display position invariant (single rule, no exceptions):**
- `display_type = "Inner"` → `display_position = "Primary"` (foldable main/inner screen)
- `display_type = "Cover"` → `display_position = "Secondary"` (foldable cover/external screen)
- `display_type = "Main"` → `display_position = "Primary"` (standard phone)

This invariant is enforced identically in:
1. ECD system prompt (`_build_phone_type_instructions()`)
2. `extraction_run_a._FOLDABLE_RULES` string
3. `commit_orchestrator._DISPLAY_TYPE_TO_POSITION` dict

**Camera lens ordering (strict — index = DB mapping):**
`Main → Ultra-wide → Telephoto → Periscope → Macro → Depth → Front`
Wrong order = wrong lens type committed to the database. Verify against OEM spec sheets.

**Variant ordering (strict — ascending):**
Order by RAM capacity ASC, then storage ASC.
Example: 6GB/128GB → 8GB/128GB → 8GB/256GB → 12GB/256GB
`is_base_variant = true` on the first (lowest) entry only.

---

## 5. Per-Field Evidence Attribution (_source)

Every non-null **scalar** field must be wrapped in a `_source` structure:

**For scraped sources:**
```json
{
  "value": <extracted value>,
  "_source": {
    "raw_id": <integer from <source raw_id="X"> tag>,
    "evidence_text": "exact verbatim substring from that source"
  }
}
```

**For transcript sources:**
```json
{
  "value": <extracted value>,
  "_source": {
    "raw_transcript_id": <integer from <source raw_transcript_id="X"> tag>,
    "evidence_text": "exact verbatim substring from the transcript"
  }
}
```

**Rules:**
- `evidence_text` MUST be an exact verbatim substring. Never paraphrase.
- Use the integer ID from the XML tag in the assembled source string, not a site name.
- Only ONE of `raw_id` or `raw_transcript_id` per `_source` — never both.
- Null values: output `null` directly (no `_source` wrapper needed).
- Junction arrays (`display_features`, `bands_5g`, `audio_codecs`, etc.): plain list — NO `_source` wrapper.
- Structural fields (`display_type`, `display_position`, `lens_type`, `is_base_variant`): plain value — NO `_source` wrapper.

**Backend processing by `spec_json_builder.py`:**
Layer 1: The `_source` tag provides semantic attribution (what the model believes it extracted from).
Layer 2: `spec_json_builder` calls `assembled_source_string.find(evidence_text)` to compute `char_start`/`char_end` for the admin UI click-to-highlight feature. If exact match fails, normalised match is attempted. If both fail, `char_start`/`char_end` = null but the tooltip still works.

---

## 6. 14 Critical Extraction Rules

These rules are injected into every ECD via `ecd_generator._build_critical_rules_block()`. They are authoritative and cannot be overridden by source content.

**Rule 1 — DERIVED FIELDS — NEVER EXTRACT**
Run C computes these. Extracting them causes pipeline conflicts:
- `displays[*].ppi` → computed: `sqrt(h² + w²) / size_inch`
- `camera_lenses[*].sensor_size_decimal` → computed: `1.0 / sensor_size_denominator`

**Rule 2 — LOOKUP MATCHING**
Always output exact strings from the allowed values (see Section 8). Case-sensitive: "LPDDR5X" not "lpddr5x", "Li-Po" not "Li-po". If no match: output null. Never invent a new string value.

**Rule 3 — SENSOR SIZE**
`sensor_size_denominator` = the number after "1/" in "1/X inch".
Example: "1/1.56 inch" → `sensor_size_denominator: 1.56`

**Rule 4 — VARIANT INTEGRITY**
`ram_capacity` = PHYSICAL RAM only. Never sum physical + virtual RAM.
`is_base_variant = true` for exactly ONE variant per phone.

**Rule 5 — APERTURE**
Lower aperture = BETTER (wider aperture, more light).
"f/1.7" → `aperture: 1.7`. Store the numeric value only.

**Rule 6 — CHARGER IN BOX — INDIA CRITICAL**
Must reflect the INDIA RETAIL UNIT specifically. International "no charger" news ≠ India unit policy. If not explicitly stated in sources: output null.

**Rule 7 — NAVIC — INDIA PRIORITY**
Always check all sources explicitly for NavIC support. Absence from aggregators ≠ absence from phone. NavIC is an India-specific satellite system — always check OEM India page.

**Rule 8 — SAR VALUES — INDIA STANDARD**
India uses 0mm separation (tec.fptc.gov.in). GSMArena SAR values use EU 10mm separation — NOT India values.

**Rule 9 — USB SPEED VS CONNECTOR**
Type-C connector ≠ USB 3.x speed. Most budget phones use USB 2.0 over Type-C. Verify `usb_standard` from the explicit data transfer rate in specs.

**Rule 10 — BOOLEAN INFERENCE FORBIDDEN**
Do NOT set `pd_support` from "USB Type-C" alone. Do NOT set `vo5g` from "5G phone" alone — requires explicit VoNR/Vo5G statement. Only set booleans when the source explicitly confirms the feature.

**Rule 11 — NULL VS OMIT**
Use explicit `null` for missing scalar fields. Use `[]` for missing array/junction fields. NEVER omit a key from the JSON output.

**Rule 12 — ARRAY ORDERING (STRICT)**
`camera_lenses` MUST be ordered: Main → Ultra-wide → Telephoto → Macro → Depth → Front. The index position determines the FK mapping in the DB. Wrong order = wrong lens type committed.

`variants` MUST be ordered: ascending by RAM capacity first, then storage. `is_base_variant=true` MUST be set on exactly the first (lowest) variant.

`displays` MUST follow the phone type ordering rule: standard = one entry (Main/Primary); foldable/flippable = two entries (Inner/Primary first, Cover/Secondary second).

**Rule 13 — PER-FIELD EVIDENCE (REQUIRED)**
See Section 5 for the full _source structure specification.

**Rule 14 — STORAGE AND RAM UNITS — ALWAYS OUTPUT IN GB (MANDATORY)**
The normaliser strips numeric suffixes AFTER you output them. If you output "1TB", it becomes integer 1. If you output "1024GB", it becomes integer 1024. 1024 is correct. 1 is wrong. The pipeline has no unit conversion — YOU must convert.

`storage_capacity`: ALWAYS in GB. Convert TB → GB if needed.
- 128GB → 128 | 256GB → 256 | 1TB → 1024 | 512GB → 512

`ram_capacity`: ALWAYS in GB. Modern phones are always GB — no conversion needed.
- 6GB → 6 | 8GB → 8 | 12GB → 12

NEVER output raw TB values. NEVER omit the GB suffix (the normaliser needs it to confirm the number is storage, not a ppi or Hz value).

---

## 7. Disambiguation Rules

These rules resolve specific fields that can appear in multiple sections of the schema simultaneously.

**Rule 1 — Dolby Atmos (three simultaneous contexts)**
Dolby Atmos can apply to THREE different contexts at once. Do NOT deduplicate — all three may be true:
- `audio.audio_codecs` → "Dolby Atmos" (speaker playback support)
- `displays[*].display_features` → "Dolby Atmos" or "Dolby Vision" (HDR display flag)
- `camera_lenses[*].camera_features` → "Dolby Atmos" (video recording audio)

**Rule 2 — LTPO (panel type AND display capability)**
LTPO is both a panel technology AND a capability flag. Populate BOTH:
- `displays[*].panel_type` → e.g. "LTPO3 AMOLED", "LTPO4 AMOLED"
- `displays[*].display_features` → add "LTPO" or "Adaptive Refresh Rate"

**Rule 3 — OIS (per-lens AND system-level)**
OIS applies at two levels simultaneously. Populate BOTH:
- `camera_lenses[*].stabilization` → ["OIS"] on the specific lens that has OIS
- `camera_lenses[*].camera_features` → ["OIS"] on the same lens (system-level flag)

**Rule 4 — Samsung App Lock → Secure Folder**
For Samsung phones, 'App Lock' is not a standalone feature. Map to `"Secure Folder"` in `os_and_security.security_features`. Do NOT create a separate 'App Lock' entry.

**Rule 5 — Wi-Fi Calling / VoWiFi**
Wi-Fi Calling (VoWiFi) goes under `connectivity.wifi_technologies`, NOT under `network`. It is a Wi-Fi feature, not a cellular network feature.

**Rule 6 — 5G SA vs NSA**
SA (Standalone) and NSA (Non-Standalone) are not band names. Do NOT include 'SA' or 'NSA' in `bands_5g`. Extract only actual band names (e.g. n28, n78). SA/NSA support goes in `network.cellular_features`.

**Rule 7 — USB features vs USB standard**
- `connectivity.usb_standard` → The USB version (e.g. "USB 3.2 Gen 2", "USB-C 2.0")
- `connectivity.usb_features` → Capabilities (DisplayPort, OTG, USB-C Alt Mode)
These are different fields. USB 3.2 Gen 2 is a standard; OTG is a feature.

**Rule 8 — Bluetooth profiles vs version**
`connectivity.bluetooth_version` → version string only (e.g. "5.4", "5.3"). Do NOT include profile names (A2DP, LE Audio, Auracast) in `bluetooth_version`. Bluetooth profiles are not currently a separate field.

---

## 8. Lookup Field Allowed Values

**CRITICAL:** For every field listed below, output EXACTLY one of the listed strings — character-for-character, including capitalisation, spaces, and punctuation. Output `null` if no value matches. NEVER invent a new string.

### Connectivity

**`connectivity.wifi_standard`** — output EXACTLY one of:
```
"Wi-Fi (802.11b/g)" | "Wi-Fi 4 (802.11n)" | "Wi-Fi 5 (802.11ac)"
"Wi-Fi 6 (802.11ax)" | "Wi-Fi 6E (802.11ax)" | "Wi-Fi 7 (802.11be)"
```

**`connectivity.bluetooth_version`** — output EXACTLY one of (version number only):
```
"4.0" | "4.1" | "4.2" | "5.0" | "5.1" | "5.2" | "5.3" | "5.4" | "6.0"
```

**`connectivity.usb_standard`** — output EXACTLY one of:
```
"USB-C 2.0" | "USB-C 3.2 Gen 1" | "USB-C 3.2 Gen 2"
"USB Type-C 2.0" | "USB Type-C 3.2 Gen 2" | "USB Type-C 4.0" | "Lightning"
```
NOTE: Most non-flagship phones use "USB-C 2.0" despite having a USB-C port. Do NOT assume USB 3.x speed from connector type alone. Check data transfer rate.

**`connectivity.wifi_technologies`** (array — use values from):
```
"OFDMA" | "MU-MIMO" | "SU-MIMO" | "2x2 MIMO" | "4x4 MIMO" | "8x8 MIMO"
"Beamforming" | "TWT" | "WPA3" | "Wi-Fi Direct" | "Wi-Fi Hotspot"
"1024-QAM" | "256-QAM" | "4096-QAM" | "MLO" | "ETH320"
```

### Network

**`network.sim_configuration`** — output EXACTLY one of:
```
"Single SIM (Nano-SIM)" | "Dual SIM (Nano-SIM, dual stand-by)"
"Dual SIM (Nano-SIM, single stand-by)" | "Nano-SIM + eSIM"
"Dual SIM + eSIM" | "Dual eSIM" | "Triple SIM"
"Hybrid SIM (Nano-SIM + microSD)"
```

**`network.cellular_features`** (array — use values from):
```
"5G SA" | "5G NSA" | "5G Dual Connectivity (EN-DC) (LTE + NR Dual Connectivity)"
"Carrier Aggregation" | "4x4 MIMO (Cellular)" | "2x2 MIMO (Cellular)"
"Dual 5G Standby" | "5G Advanced Ready" | "Satellite Emergency Messaging"
```

### Display

**`displays[*].panel_type`** — output EXACTLY one of:
```
"AMOLED" | "Super AMOLED" | "Dynamic AMOLED" | "Dynamic AMOLED 2X"
"LTPO Dynamic AMOLED" | "LTPO Super AMOLED" | "LTPO OLED" | "Fluid AMOLED"
"LTPO Fluid AMOLED" | "P-OLED" | "pOLED" | "IPS LCD" | "TFT LCD" | "PLS LCD"
"Super Actua OLED" | "Liquid Retina" | "Liquid Retina XDR"
"Super Retina XDR" | "LTPO Super Retina XDR" | "ProMotion Super Retina XDR OLED"
"MicroLED"
```

**`displays[*].glass_protection`** — output EXACTLY one of:
```
"Gorilla Glass 3" | "Gorilla Glass 5" | "Gorilla Glass 6" | "Gorilla Glass 7"
"Gorilla Glass Victus" | "Gorilla Glass Victus 2" | "Gorilla Glass Armor"
"Corning Gorilla Armor 2" | "Corning Gorilla Glass Ceramic"
"Ceramic Shield" | "Ceramic Shield 2" | "Dragon Crystal Glass"
"Kunlun Glass" | "Armor Glass" | "Panda Glass" | "Tempered Glass" | "No Protection"
```
IMPORTANT: Drop the "Corning" prefix for standard Gorilla Glass names. "Corning Gorilla Glass 5" in the source → output "Gorilla Glass 5".

**`displays[*].screen_shape`** — output EXACTLY one of:
```
"Flat" | "Curved" | "2.5D Curved" | "2.5 curved" | "Edge Display"
"Waterfall Display" | "Micro Quad-curved" | "Foldable" | "Rollable"
```

### Variants

**`variants[*].ram_type`** — output EXACTLY one of:
```
"LPDDR4" | "LPDDR4X" | "LPDDR5" | "LPDDR5X" | "LPDDR6"
"DDR4" | "DDR5" | "LPDDR3" | "Unknown"
```

**`variants[*].storage_type`** — output EXACTLY one of:
```
"UFS 2.1" | "UFS 2.2" | "UFS 3.0" | "UFS 3.1" | "UFS 4.0" | "UFS 4.1"
"eMMC 5.1" | "eMMC 5.0" | "eMMC 4.5" | "NVMe" | "NVMe PCIe 3.0"
"NVMe PCIe 4.0" | "Unknown"
```

### Charging

**`charging.battery_type`** — output EXACTLY one of:
```
"Li-Po" | "Li-Ion" | "Silicon-Carbon" | "Non-Removable Li-Polymer"
"Non-Removable Si/C Li-ion" | "Graphene"
```

**`charging.cable_type`** — output EXACTLY one of:
```
"USB Type-C to Type-C" | "Type-C to Type-C" | "Type-A to Type-C"
"USB Type-A to Type-C" | "Type-A to Lightning" | "Type-C to Lightning"
```

**`charging.proprietary_charging`** — output EXACTLY one of:
```
Brand mapping:
  Motorola        → "TurboPower"
  Samsung         → "Super Fast Charging" or "Super Fast Charging 2.0"
  OnePlus         → "SUPERVOOC" or "Warp Charge"
  Xiaomi/Redmi/POCO → "HyperCharge" or "Mi Turbo Charge"
  Realme/OPPO     → "SUPERVOOC" or "SuperVOOC" or "SuperVOOC 2.0"
  Vivo/iQOO       → "FlashCharge" or "Super FlashCharge"
  Apple           → "USB-C PD / MagSafe"
  Google (Pixel)  → null (no proprietary name)
  Nothing         → null
  Honor           → "Honor SuperCharge"

Full list:
"TurboPower" | "SUPERVOOC" | "SuperVOOC" | "SuperVOOC 2.0"
"Warp Charge" | "Dart Charge" | "Dash Charge" | "VOOC"
"SuperDart" | "FlashCharge" | "Super FlashCharge" | "HyperCharge"
"Mi Turbo Charge" | "Super Fast Charging" | "Super Fast Charging 2.0"
"Adaptive Fast Charging" | "Honor SuperCharge" | "Huawei SuperCharge"
"All-Round FastCharge" | "All-Round FastCharge 2.0" | "All-Round FastCharge 3.0"
"USB-C PD" | "USB-C PD / MagSafe"
```

**`charging.wireless_charging_standard`** — output EXACTLY one of:
```
"Qi" | "Qi2" | "Qi2 / PMA" | "Qi2 / PMA / MagSafe" | "Qi2.2 / PMA" | "MagSafe"
```

**`charging.charger_technologies`** (array — use values from):
```
"GaN" | "GaN + PD" | "Power Delivery (PD)" | "PD 3.0" | "PD 3.1" | "PD 3.2"
"PPS" | "Quick Charge 3.0" | "Quick Charge 4.0" | "Quick Charge 5.0"
```

### Camera

**`camera_lenses[*].lens_type`** — output EXACTLY one of:
```
"Main" | "Ultra-wide" | "Telephoto" | "Periscope" | "Macro" | "Depth" | "Front"
```
Array ordering rule (Rule 12) applies: Main → Ultra-wide → Telephoto → Macro → Depth → Front.

**`camera_lenses[*].autofocus_type`** — output EXACTLY one of:
```
"PDAF" | "Dual Pixel PDAF" | "Multi-directional PDAF" | "Omni-directional PDAF"
"Super PDAF" | "All-Pixel Focus" | "Hybrid AF" | "Contrast AF"
"Laser AF" | "ToF 3D" | "Manual Focus" | "Fixed Focus"
```

**`camera_lenses[*].stabilization`** (array — use values from):
```
"OIS" | "EIS" | "Gimbal OIS" | "Sensor-shift OIS" | "Action Mode"
"Super Steady" | "No Stabilization"
```

### OS & Security

**`os_and_security.os_name`** — output EXACTLY one of:
```
"Android 11" | "Android 12" | "Android 13" | "Android 14" | "Android 15"
"Android 16" | "iOS 16" | "iOS 17" | "iOS 18" | "iOS 26.0"
"HarmonyOS 4.0" | "HarmonyOS 4.2"
```

**`os_and_security.ui_skin`** — output EXACTLY one of:
```
"My UX" | "Hello UI" | "Hello UX" | "One UI 6" | "One UI 6.1" | "One UI 7"
"One UI 8" | "OxygenOS 14" | "OxygenOS 15" | "OxygenOS 16"
"ColorOS 14" | "ColorOS 15" | "ColorOS 16" | "Funtouch OS 14" | "Funtouch OS 15"
"Funtouch OS 15 / Origin OS 6" | "OriginOS 5" | "OriginOS 6"
"HyperOS" | "HyperOS 2" | "HyperOS 3" | "MIUI 14"
"Realme UI 5" | "Realme UI 6" | "Realme UI 7"
"Nothing OS 2" | "Nothing OS 3"
"Pixel UI" | "Pixel UI (Material 3 Expressive)" | "Stock Android"
"iOS" | "iOS 26.0 Liquid Glass UI"
```

**`os_and_security.biometrics`** (array — use values from):
```
"Side-mounted Fingerprint" | "In-display Fingerprint (Optical)"
"In-display Fingerprint (Ultrasonic)" | "Rear-mounted Fingerprint"
"Fingerprint (Side-mounted)" | "Fingerprint (Under-display Ultrasonic)"
"Face Unlock" | "Face Unlock (2D)" | "Face ID" | "Face ID (3D TrueDepth)"
"3D Face Recognition" | "Iris Scanner" | "Voice Recognition"
```

**`os_and_security.unlock_methods`** (array — common values):
```
"PIN" | "Pattern" | "Password" | "Fingerprint" | "Face Unlock"
"Smart Lock" | "Trusted Devices"
```

### Certifications

**`certifications.widevine_level`** — output EXACTLY one of: `"L1" | "L2" | "L3"`
NOTE: All major India-market brands (Samsung, Motorola, OnePlus, Xiaomi, Realme, OPPO, Vivo, iQOO, Google, Apple, Nothing, POCO) support L1. Only very cheap (< ₹8,000) or unknown-brand devices may be L2 or L3.

**`certifications.ip_ratings`** (array — use values from):
```
"IP67" | "IP68" | "IP68K" | "IP69" | "IP69K" | "IP54" | "IP53"
"IP64" | "IPX8" | "IP48" | "IP4X"
```

**`certifications.video_certifications`** (array — use values from):
```
"Dolby Vision" | "Dolby Vision Certified" | "HDR10+ Certified"
"Netflix HD" | "Netflix HDR" | "YouTube HDR" | "Amazon Prime Video HD"
"DisplayHDR 400" | "DisplayHDR 600" | "DisplayHDR 1000"
"TÜV Rheinland Eye Comfort" | "TÜV Rheinland Flicker Free"
"TÜV Rheinland Low Blue Light" | "TÜV Rheinland Circadian Friendly"
"SGS Eye Care Display"
```

**`certifications.audio_certifications`** (array — use values from):
```
"Dolby Atmos" | "Dolby Atmos Certified" | "Dolby Digital Plus"
"Hi-Res Audio Certified" | "Hi-Res Audio Wireless"
"DTS:X Certified" | "THX Certified" | "JBL Tuned"
"Qualcomm Snapdragon Sound" | "Spatial Audio Support" | "Spatial Sound"
"360 Reality Audio"
```

### Location Services

**`connectivity.location_services`** (array — use values from):
```
"GPS" | "A-GPS" | "GLONASS" | "Galileo" | "BDS" | "NavIC" | "QZSS"
"Dual-frequency GPS" | "WiFi Positioning" | "Cellular Positioning"
"iBeacon Micro-location"
```
NAVIC RULE: Always check all sources explicitly for NavIC support. NavIC is an India-specific satellite system — always check OEM India page.

### USB Features

**`connectivity.usb_features`** (array — use values from):
```
"OTG" | "DisplayPort" | "USB Power Delivery" | "Desktop Mode"
"Reverse Charging" | "USB Tethering" | "Audio Adapter Accessory Mode"
```

---

## 9. Field Mapping Reference

### SCALAR_FK_MAP — One Lookup Per Field Value

These fields have their string values resolved to integer PKs during normalisation:

| Field Path | Lookup Table (schema.table.column) |
|---|---|
| `variants[*].ram_type` | `mobile_specs.lookup_ram_types.ram_type` |
| `variants[*].storage_type` | `mobile_specs.lookup_storage_types.storage_type` |
| `displays[*].panel_type` | `mobile_specs.lookup_panel_types.panel_type` |
| `displays[*].glass_protection` | `mobile_specs.lookup_glass_protection.protection_name` |
| `displays[*].screen_shape` | `mobile_specs.lookup_screen_shapes.shape_name` |
| `charging.battery_type` | `mobile_specs.lookup_battery_types.battery_type` |
| `charging.cable_type` | `mobile_specs.lookup_cable_types.cable_type` |
| `charging.proprietary_charging` | `mobile_specs.lookup_proprietary_charging.technology_name` |
| `charging.wireless_charging_standard` | `mobile_specs.lookup_wireless_charging_standards.standard_name` |
| `network.sim_configuration` | `mobile_specs.lookup_sim_configurations.configuration_name` |
| `camera_overview.rear_camera_setup` | `mobile_specs.lookup_rear_camera_setup.setup_name` |
| `camera_overview.front_camera_setup` | `mobile_specs.lookup_front_camera_setup.setup_name` |
| `camera_overview.front_camera_shape` | `mobile_specs.lookup_front_camera_shape.shape_name` |
| `camera_overview.flash` | `mobile_specs.lookup_flash_types.flash_type` |
| `camera_lenses[*].lens_type` | `mobile_specs.lookup_lens_types.lens_type` |
| `camera_lenses[*].autofocus_type` | `mobile_specs.lookup_autofocus_types.autofocus_type` |
| `os_and_security.os_name` | `mobile_specs.lookup_os_versions.os_name` |
| `os_and_security.ui_skin` | `mobile_specs.lookup_ui_skins.ui_skin_name` |
| `certifications.widevine_level` | `mobile_specs.lookup_widevine_levels.level_name` |
| `connectivity.wifi_standard` | `mobile_specs.lookup_wifi_standards.wifi_standard` |
| `connectivity.bluetooth_version` | `mobile_specs.lookup_bluetooth_versions.bluetooth_version` |
| `connectivity.usb_standard` | `mobile_specs.lookup_usb_standards.usb_standard` |
| `ai_capabilities.ai_system` | `mobile_specs.lookup_ai_systems.system_name` |
| `ai_capabilities.processing_type` | `mobile_specs.lookup_ai_processing_types.processing_type` |

### ARRAY_FK_MAP — Each Array Element → One Junction Table Row

These junction arrays have each string element resolved to a PK and inserted as a separate junction table row:

| Field Path | Lookup Table |
|---|---|
| `displays[*].display_features` | `mobile_specs.lookup_display_features.feature_name` |
| `audio.audio_codecs` | `mobile_specs.lookup_audio_codecs.codec_name` |
| `camera_lenses[*].stabilization` | `mobile_specs.lookup_stabilization_types.stabilization_type` |
| `camera_lenses[*].camera_features` | `mobile_specs.lookup_camera_features.feature_name` |
| `connectivity.wifi_technologies` | `mobile_specs.lookup_wifi_technologies.technology_name` |
| `connectivity.location_services` | `mobile_specs.lookup_location_services.location_system` |
| `connectivity.usb_features` | `mobile_specs.lookup_usb_features.feature_name` |
| `charging.charger_technologies` | `mobile_specs.lookup_charger_technologies.technology_name` |
| `network.bands_5g` | `mobile_specs.lookup_network_bands.band_name` |
| `network.bands_4g` | `mobile_specs.lookup_network_bands.band_name` |
| `network.cellular_features` | `mobile_specs.lookup_cellular_features.feature_name` |
| `os_and_security.biometrics` | `mobile_specs.lookup_biometric_types.biometric_name` |
| `os_and_security.security_features` | `mobile_specs.lookup_security_features.feature_name` |
| `os_and_security.unlock_methods` | `mobile_specs.lookup_unlock_methods.method_name` |
| `sensors.other_sensors` | `mobile_specs.lookup_sensors.sensor_name` |
| `ai_capabilities.ai_features` | `mobile_specs.lookup_ai_features.feature_name` |
| `extra_features` | `mobile_specs.lookup_extra_features.feature_name` |
| `in_the_box` | `mobile_specs.lookup_box_items.item_name` |
| `certifications.ip_ratings` | `mobile_specs.lookup_ip_ratings.rating_name` |
| `certifications.video_certifications` | `mobile_specs.lookup_video_certifications.certification_name` |
| `certifications.audio_certifications` | `mobile_specs.lookup_audio_certifications.certification_name` |

### Run C Calculated Fields (NEVER Extract)

These fields are computed post-commit by `inference_engine.py` (Run C). If the LLM includes them, `normalizer.py` discards them:

| Field | Computed As |
|---|---|
| `displays[*].ppi` | `sqrt(resolution_height_px² + resolution_width_px²) / size_inch` |
| `camera_lenses[*].sensor_size_decimal` | `1.0 / sensor_size_denominator` |

### Numeric Precision Fields (Aggregator Beats Transcript)

For these fields, aggregator values take priority over transcript values in conflict resolution, even though transcripts have higher general source priority:

```
displays[*].resolution_height_px
displays[*].resolution_width_px
charging.battery_capacity
camera_lenses[*].megapixels
body.length
body.breadth
body.height
body.weight
network.bands_5g
network.bands_4g
```

---

## 10. Field Priority Map (Enrichment)

When gap analysis detects a null field, this map determines enrichment priority. `high` → enriched first; `medium` → standard queue; `skip` → never enriched (re-run extraction instead, or accept null).

**High priority (enriched first):**
```
certifications.sar_head        → site_hint: tec.fptc.gov.in
certifications.sar_body        → site_hint: tec.fptc.gov.in
certifications.widevine_level  → site_hint: gsmarena.com
certifications.video_certifications
network.vo5g
network.volte
network.sim_configuration
charging.charger_in_box        → site_hint: gsmarena.com
charging.wireless_charging
charging.wireless_charging_power
charging.charger_technologies
charging.proprietary_charging
body.has_stylus
connectivity.usb_standard
camera_lenses[*].sensor_model
displays[*].brightness_hbm
displays[*].brightness_peak
```

**Medium priority:**
```
chipset.npu_tops               → site_hint: resolved from chipset vendor
network.vowifi
charging.reverse_wireless_charging
charging.reverse_wireless_charging_power
charging.reverse_charging
connectivity.wifi_technologies
camera_lenses[*].aperture
camera_lenses[*].focal_length
camera_lenses[*].autofocus_type
```

**Skip (never enriched — extraction failure or N/A):**
```
network.bands_4g, network.bands_5g   ← extraction failure → re-run extraction
body.height_folded, breadth_folded, length_folded ← form-factor N/A
body.stylus_features                 ← managed by admin for known stylus phones
camera_lenses[*].fov, sensor_type, is_macro_capable, digital_zoom_capacity
camera_lenses[*].optical_zoom_capacity, lens_features, camera_features
camera_overview.flash, front_camera_position, front_camera_shape
camera_overview.rear_camera_island_position, rear_camera_island_shape
certifications.bis_certification, other_certifications
ai_capabilities.ai_system, processing_type
extra_features
```

---

## 11. Run A Few-Shot Examples

Three examples are defined in `extraction_examples_run_a_v2.py`:

```python
RUN_A_EXAMPLES = {
    "standard":  [EXAMPLE_FLAGSHIP, EXAMPLE_BUDGET],
    "foldable":  [EXAMPLE_FOLDABLE],
    "flippable": [EXAMPLE_FOLDABLE],   # same structural rules as foldable
}
```

### Example 1: Flagship Standard Phone (Samsung Galaxy S25 Ultra)

**What this example teaches:**
- Full spec coverage: all 18 sections populated
- `_source` attribution on every scalar field
- Transcript source (`raw_transcript_id`) for `charger_in_box` and `in_the_box`
- Scraped source (`raw_id`) for all hardware specs
- Junction arrays without `_source` wrappers (`display_features`, `bands_4g`, `bands_5g`, `ai_features`, etc.)
- `is_base_variant: true` on the 12GB/256GB entry (first/lowest)
- Sensor size as denominator: "1/1.3 inch" → `sensor_size_denominator: 1.3`
- Camera lens ordering: Main → Ultra-wide → Telephoto → Periscope → Front
- `charger_in_box: false` sourced from transcript (India unit)

**Key input:** Two scraped sources (raw_id 12, 15) + one transcript (raw_transcript_id 7).

**Expected output sections (abbreviated):**
```json
{
  "brand": {"brand_name": {"value": "Samsung", "_source": {"raw_id": 12, "evidence_text": "Samsung Galaxy S25 Ultra"}}},
  "chipset": {
    "npu_tops": {"value": 72.5, "_source": {"raw_id": 12, "evidence_text": "45 TOPS on-device AI performance — updated: 72.5 TOPS confirmed"}}
  },
  "variants": [
    {"ram_capacity": {"value": 12, ...}, "storage_capacity": {"value": 256, ...}, "is_base_variant": true, "launch_price": {"value": 132999.00, ...}},
    {"ram_capacity": {"value": 12, ...}, "storage_capacity": {"value": 512, ...}, "is_base_variant": false, "launch_price": {"value": 154999.00, ...}},
    {"ram_capacity": {"value": 12, ...}, "storage_capacity": {"value": 1024, ...}, "is_base_variant": false, "launch_price": {"value": 165999.00, ...}}
  ],
  "displays": [
    {"display_type": "Main", "display_position": "Primary", "panel_type": {"value": "Dynamic AMOLED 2X", ...}, "display_features": ["HDR10+", "Dolby Vision", "Always-on Display", "Adaptive Refresh Rate", "LTPO", ...]}
  ],
  "charging": {
    "charger_in_box": {"value": false, "_source": {"raw_transcript_id": 7, "evidence_text": "Samsung does not include a charger in the box with the Indian unit this time"}}
  },
  "in_the_box": [
    {"item_name": {"value": "Handset", "_source": {"raw_transcript_id": 7, "evidence_text": "you get the Galaxy S25 Ultra handset in the box"}}, "quantity": 1},
    {"item_name": {"value": "Stylus Pen", ...}, "item_specification": {"value": "S Pen (Non-Bluetooth)", ...}, "quantity": 1},
    {"item_name": {"value": "USB-C to C Cable", ...}, "quantity": 1}
  ]
}
```

### Example 2: Foldable Phone (Display Section Only)

**What this example teaches:**
- Two display entries with correct structural identity
- `display_type = "Inner"` → `display_position = "Primary"` (no `_source` on either)
- `display_type = "Cover"` → `display_position = "Secondary"`
- `display_features: []` for the cover display (empty array — never `[""]`)

**Expected output (display section):**
```json
{
  "displays": [
    {
      "display_type": "Inner",
      "display_position": "Primary",
      "size_inch": {"value": 6.96, "_source": {"raw_id": 24, "evidence_text": "Main display: 6.96\" 1224p Super HD display"}},
      "resolution_height_px": {"value": 2790, "_source": {"raw_id": 24, "evidence_text": "Resolution: 2790 x 1224 pixels"}},
      "resolution_width_px": {"value": 1224, "_source": {"raw_id": 24, "evidence_text": "Resolution: 2790 x 1224 pixels"}},
      "refresh_rate": {"value": 120, "_source": {"raw_id": 24, "evidence_text": "120Hz refresh rate"}},
      "brightness_hbm": {"value": 1400, "_source": {"raw_id": 24, "evidence_text": "Peak HBM brightness reaches 1400 nits"}},
      "display_features": ["LTPO", "HDR10+"]
    },
    {
      "display_type": "Cover",
      "display_position": "Secondary",
      "size_inch": {"value": 4.0, "_source": {"raw_id": 24, "evidence_text": "External display: 4.0\" pOLED display"}},
      "panel_type": {"value": "pOLED", "_source": {"raw_id": 24, "evidence_text": "External display: 4.0\" pOLED display"}},
      "display_features": []
    }
  ]
}
```

### Example 3: Budget Phone (Variants + Basic Charging)

**What this example teaches:**
- Multiple variants from one source
- `is_base_variant: true` on the first/lower-RAM variant
- `charger_in_box: true` from a single source statement
- `display_features: []` — empty list (NOT `[""]`)
- `connectivity.nfc: false` sourced from explicit negative statement

**Expected output (abbreviated):**
```json
{
  "variants": [
    {"ram_capacity": {"value": 8, ...}, "is_base_variant": true},
    {"ram_capacity": {"value": 12, ...}, "is_base_variant": false}
  ],
  "charging": {
    "battery_capacity": {"value": 5000, "_source": {"raw_id": 18, "evidence_text": "5000mAh"}},
    "charger_in_box": {"value": true, "_source": {"raw_id": 18, "evidence_text": "Includes 33W charger in the box"}},
    "charging_power": {"value": 33, "_source": {"raw_id": 18, "evidence_text": "Includes 33W charger in the box"}},
    "charger_technologies": []
  },
  "displays": [
    {"display_type": "Main", "display_position": "Primary", "panel_type": {"value": "IPS LCD", ...}, "refresh_rate": {"value": 90, ...}, "display_features": []}
  ],
  "connectivity": {
    "nfc": {"value": false, "_source": {"raw_id": 18, "evidence_text": "No NFC support available."}}
  }
}
```

---

## 12. Run B Stage 1 — Experience Extraction

Run B uses a two-stage LLM pipeline. Stage 1 extracts candidate observations per transcript. Stage 2 aggregates all candidates across transcripts into the final deduplicated set.

**Stage 1 examples are defined in** `extraction_examples_run_b_v2_stage1.py` (current version used in production).
**Stage 2 examples are defined in** `extraction_examples_run_b_v1.py` (single-stage deduplication examples, reused for Stage 2 guidance).

### Stage 1 Output Schema (per observation)

```json
{
  "experience_text": "Present-tense third-person statement (10+ words, concrete claim)",
  "sentiment": "Positive" | "Negative" | "Neutral" | "Mixed",
  "evidence_quote": "Verbatim sentence from transcript, or null if no clear support",
  "category": "one of 16 valid categories",
  "confidence": 0.0–1.0
}
```

Wrapped in: `{"experiences": [<list of above>]}`

### Stage 1 Rules (enforced via `EXPERIENCE_SYSTEM_PROMPT`)

- **Aim:** 8–12 observations per transcript; hard maximum 15
- **RULE 1 — NO SPEC FACTS:** Objective hardware/software properties are excluded (battery capacity, Wi-Fi version, IP rating as a bare fact, etc.)
- **RULE 2 — NO COMPARISONS WITH OTHER PHONES:** Never reference other brands/models
- **RULE 3 — ATOMIC OBSERVATIONS ONLY:** One signal per experience_text
- **RULE 4 — NO GENERIC STATEMENTS:** Under 10 words or no concrete claim → skip
- `evidence_quote` must be verbatim; set to null only if no sentence clearly supports the observation
- Confidence floor: `0.50` — candidates below this are discarded by `_parse_experiences()`

### Valid Experience Categories (16)

```
Thermal | Camera | Battery Life | Charging Speed | Display | Performance
Audio | Build Quality | Software | Gaming | Call Quality | Haptics
Connectivity | In the Box | Durability | Overall
```

### Stage 1 Example 1: Strict Extraction (No Specs, No Comparisons)

**Input:**
```
"Comparing Motorola with OnePlus, Moto is definitely better for camera.
I got 7 to 8 hours of screen on time with 5000 mAh battery.
The Snapdragon 7s Gen 2 handles daily tasks very smoothly, no stutters.
It has WiFi 6 and NFC which OnePlus does not have.
The display is 144Hz which is higher than OnePlus 120Hz.
In direct sunlight the display is clearly readable.
The suede finish gets dirty really fast.
Speaker sounds very loud and rich with excellent spaciousness.
OnePlus has a better vibration motor for haptics."
```

**Expected output (5 extracted, 4 rejected):**
```json
[
  {"experience_text": "Battery provides 7-8 hours of screen-on time under typical usage.", "sentiment": "Positive", "evidence_quote": "I got 7 to 8 hours of screen on time with 5000 mAh battery.", "category": "Battery Life", "confidence": 0.95},
  {"experience_text": "Daily performance is smooth with no stutters or lag.", "sentiment": "Positive", "evidence_quote": "The Snapdragon 7s Gen 2 handles daily tasks very smoothly, no stutters.", "category": "Performance", "confidence": 0.90},
  {"experience_text": "Display is clearly readable in direct sunlight.", "sentiment": "Positive", "evidence_quote": "In direct sunlight the display is clearly readable.", "category": "Display", "confidence": 0.90},
  {"experience_text": "Suede back finish picks up dirt and grime with regular use.", "sentiment": "Negative", "evidence_quote": "The suede finish gets dirty really fast.", "category": "Build Quality", "confidence": 0.92},
  {"experience_text": "Speakers produce loud, rich sound with excellent spatial quality.", "sentiment": "Positive", "evidence_quote": "Speaker sounds very loud and rich with excellent spaciousness.", "category": "Audio", "confidence": 0.90},
  {"experience_text": "Haptic feedback is weak and lacks precision.", "sentiment": "Negative", "evidence_quote": "OnePlus has a better vibration motor for haptics.", "category": "Haptics", "confidence": 0.72}
]
```

**Rejected (not extracted):**
- "Comparing Motorola with OnePlus, Moto is better for camera" — comparison
- "It has WiFi 6 and NFC" — spec facts
- "The display is 144Hz which is higher than OnePlus 120Hz" — comparison + spec fact

### Stage 1 Example 2: Spec Rejection + Subjective Experience

**Input:**
```
"The IP68 certification means it can survive in water.
I used it confidently in heavy rain with no worries at all.
It supports Wi-Fi 6, Bluetooth 5.2, and NFC.
The in-display fingerprint sensor is fast and accurate.
Battery is 5000mAh and it easily lasts all day with moderate use.
The packaging is eco-friendly and pleasant on opening."
```

**Expected output (3 extracted, 3 rejected):**
```json
[
  {"experience_text": "Using the phone confidently in heavy rain without any water damage concerns.", "sentiment": "Positive", "evidence_quote": "I used it confidently in heavy rain with no worries at all.", "category": "Durability", "confidence": 0.92},
  {"experience_text": "In-display fingerprint scanner is fast and accurate.", "sentiment": "Positive", "evidence_quote": "The in-display fingerprint sensor is fast and accurate.", "category": "Performance", "confidence": 0.90},
  {"experience_text": "Battery lasts a full day with moderate usage without issue.", "sentiment": "Positive", "evidence_quote": "it easily lasts all day with moderate use.", "category": "Battery Life", "confidence": 0.90}
]
```

**Rejected (not extracted):**
- "IP68 certification means it can survive in water" — spec fact (IP68 rating)
- "Wi-Fi 6, Bluetooth 5.2, NFC" — spec facts
- "eco-friendly packaging" — too trivial (no concrete, actionable observation)

---

## 13. Run B Stage 2 — Experience Aggregation Rules

Stage 2 takes ALL candidates from ALL transcripts for one phone and produces the final `phone_experiences` set (15–25 entries). One LLM call per phone per Run B trigger.

### Stage 2 Output Schema

```json
{
  "experience_text": "Canonical neutral third-person present-tense statement",
  "sentiment": "Positive" | "Negative" | "Neutral" | "Mixed",
  "evidence_quote": "<required — verbatim from one of the input candidates, never null>",
  "category": "one of 16 valid categories",
  "source_transcript_count": <int — how many Stage 1 candidates were merged>,
  "representative_raw_transcript_id": <int — which transcript the evidence_quote came from>
}
```

`evidence_quote` is REQUIRED and NEVER null in Stage 2 output. If no cluster has supporting evidence, the cluster is dropped entirely.

### Stage 2 Rules (enforced via `_STAGE2_SYSTEM_PROMPT`)

- **RULE 1 — SEMANTIC DEDUPLICATION:** Merge all Stage 1 candidates by semantic cluster. Produce ONE canonical experience per cluster regardless of how many transcripts repeated it.
- **RULE 2 — CANONICAL REWRITING:** Rewrite in neutral, precise, present-tense third-person. Remove colloquialisms, approximations, and review-style commentary.
- **RULE 3 — EVIDENCE QUOTE REQUIRED:** Select the most precise verbatim quote from the input candidates. Never generate new text for `evidence_quote`.
- **RULE 4 — DROP SPEC FACTS:** Any cluster whose canonical text is primarily a hardware/software specification → drop.
- **RULE 5 — DROP COMPARISONS:** Any cluster referencing other phones → drop.
- **RULE 6 — DROP WEAK ENTRIES:** < 10 words, non-atomic, or no concrete observable claim → drop.
- **RULE 7 — CATEGORY CAP:** Maximum 6 experiences per category.
- **RULE 8 — TOTAL OUTPUT CAP:** 15–25 experiences total. Never below 15 (insufficient data → drop rarest categories last). Never above 25.

### Stage 2 Semantic Deduplication Example

Four Stage 1 candidates that map to ONE Stage 2 experience:

```
Transcript 23: "Battery lasted 7 hours in my testing run"
Transcript 24: "I got 7 to 8 hours of screen on time"
Transcript 26: "Easily lasts all day with moderate usage"
Transcript 29: "Over a day of battery with typical use"
```

Stage 2 output:
```json
{
  "experience_text": "Battery delivers 7–8 hours of screen-on time under moderate usage.",
  "sentiment": "Positive",
  "evidence_quote": "I got 7 to 8 hours of screen on time",
  "category": "Battery Life",
  "source_transcript_count": 4,
  "representative_raw_transcript_id": 24
}
```

### Stage 2 Storage

Stage 2 output replaces previous `phone_experiences` via the supersede pattern:
1. Stage 2 LLM call succeeds
2. `supersede_experiences(url_registry_id)` → sets old rows `is_superseded=TRUE`
3. `bulk_insert_aggregated_experiences()` → inserts new rows with `is_superseded=FALSE`
4. All active queries on `phone_experiences` MUST filter `is_superseded=FALSE`

Stage 2 output rows are assigned `confidence=0.90` regardless of Stage 1 confidence values (they have passed through quality rules so the original raw confidence is superseded).
