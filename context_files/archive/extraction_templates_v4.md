# Custom Extraction Pipeline: Extraction Templates
# Version: v5 — Custom Gemini JSON Architecture
# Currency: INR | Dimensions: mm | Weight: g | Memory: GB | Date: ISO 8601 (YYYY-MM-DD)
#
# ARCHITECTURE NOTE (v5):
# This template is used by the custom call_gemini_json() extraction engine.
# LangExtract has been fully removed. The YAML spec template (PART 1) defines the
# extraction schema embedded as response_schema in call_gemini_json() for JSON mode
# enforcement. The ECD (ecd_generator.py) wraps the YAML rules as a system_prompt.
#
# SOURCE TAG FORMAT (v5 — two-layer evidence attribution):
#
#   LAYER 1 — LLM OUTPUT (what the model returns for every non-null scalar field):
#     Scraped source:
#       {"value": "Dynamic AMOLED 2X", "_source": {"raw_id": 15, "evidence_text": "Dynamic AMOLED 2X display"}}
#     Transcript source:
#       {"value": true, "_source": {"raw_transcript_id": 7, "evidence_text": "you do get a charger in the box"}}
#     Ungrounded (no traceable source — omit _source entirely):
#       {"value": "some_value"}
#
#   LAYER 2 — BACKEND ENRICHMENT (spec_json_builder.py adds char offsets via str.find()):
#     spec_json_builder runs str.find(evidence_text, assembled_source_string) to locate
#     the exact substring in the concatenated source input. The final evidence_json entry
#     stored in the DB contains:
#       {
#         "evidence_text":     "Dynamic AMOLED 2X display",
#         "char_start":        1240,
#         "char_end":          1266,
#         "source_type":       "scraped",
#         "raw_id":            15,
#         "raw_transcript_id": null,
#         "grounded":          true
#       }
#     If str.find() returns -1 (model paraphrased despite instructions), char_start and
#     char_end are stored as null. Hover tooltip still works; click-to-highlight is
#     gracefully disabled for that field only.
#
#   WHAT THE MODEL MUST DO:
#     - Copy the EXACT verbatim sentence from the source document — do NOT paraphrase.
#     - evidence_text must be a substring that actually appears in the input.
#     - Junction table arrays (display_features, audio_codecs, bands_5g, etc.)
#       do NOT require _source tags — they are plain arrays.
#     - Structural identity fields (display_type, display_position, lens_type,
#       is_base_variant) do NOT require _source — they are set by extraction logic.
#     - All other non-null scalar fields MUST include _source.
#
# RUN A TRANSCRIPTS (v5):
# Run A uses the TOP 3 transcripts by channel_reliability_score DESC, then
# file_size_bytes DESC. All three are appended LAST in source order after scraped
# sources. Priority 2 in conflict resolution applies to all three transcripts equally.
# If transcripts conflict with each other, the most specific claim wins. Record
# raw_transcript_id of the winning value in evidence_json.
#
# PART 1: YAML spec template (Run A schema + rules)
# PART 2: Run B system prompt (experience extraction)
# PART 3: ECD rules (embedded in ecd_generator.py layers 2–4)

---

## ═══════════════════════════════════════════════════════════
## PART 1 — YAML SPEC TEMPLATE (Run A — Custom JSON Extraction)
## ═══════════════════════════════════════════════════════════

```yaml
extraction_task:
  target_entity: "Mobile Phone"
  schema: "mobile_specs (PostgreSQL)"
  instructions: |
    Extract ALL available specifications for the phone described in the input sources.
    For fields that use lookups (marked ← lookup), output the EXACT string value from
    the allowed values list. For junction table arrays (marked ← junction), output a
    list of exact string values from the allowed values. Use null for missing or unknown
    fields — never guess. All prices in INR. All dimensions in mm. Weight in grams.
    Memory in GB. Dates in ISO 8601 (YYYY-MM-DD).

  source_priority: |
    When the same field appears in multiple sources and values conflict, resolve:
      1st (wins) — OEM official site: always authoritative on hardware specs
      2nd        — YouTube transcripts (up to 3 provided in v5): reliable for
                   charger-in-box, in-box contents, India-specific features and
                   variants. All transcripts share Priority 2. If transcripts
                   conflict with each other, use the most specific and detailed
                   claim. Record which raw_transcript_id the winning value came from.
      3rd        — Aggregator sites (GSMArena, Smartprix): used when OEM and
                   transcripts are both silent on a field
    EXCEPTION: For numeric precision fields (resolution_px, battery_capacity,
    exact mm dimensions, megapixels) prefer aggregator values over transcripts —
    transcripts round and approximate.

  source_attribution: |
    For EVERY non-null scalar field (strings, numbers, booleans), include a _source
    tag recording which source the value came from:
      Scraped source:
        {"value": <extracted_value>, "_source": {"raw_id": <N>, "evidence_text": "<exact sentence>"}}
      Transcript source:
        {"value": <extracted_value>, "_source": {"raw_transcript_id": <N>, "evidence_text": "<exact sentence>"}}

    CRITICAL RULES for evidence_text:
      - Copy the EXACT verbatim sentence from the source document.
      - Do NOT paraphrase, summarise, or reword.
      - The sentence must be a literal substring that appears in the input text.
      - The backend will locate this sentence via str.find() to compute char offsets
        for the admin UI click-to-highlight feature. Paraphrased text breaks this.

    EXCEPTIONS — no _source tag required:
      - Null values: output null (no wrapper object)
      - Junction table arrays (display_features, audio_codecs, bands_5g, etc.):
        output as plain arrays without _source
      - Structural identity fields: display_type, display_position, lens_type,
        is_base_variant — these are set by extraction logic, not sourced from text

    The raw_id and raw_transcript_id values are provided in the section headers of
    the assembled source input.

  derived_fields_do_not_extract: |
    STRICTLY FORBIDDEN — these are computed by Run C, never by the LLM:
      - displays[*].ppi            → computed: sqrt(h²+w²) / size_inch
      - camera_lenses[*].sensor_size_decimal → computed: 1.0 / sensor_size_denominator


# ─────────────────────────────────────────────────────────────
# SECTION 1: BRAND  →  public.brands
# ─────────────────────────────────────────────────────────────
brand:
  brand_name: null
    # string — official manufacturer name exactly as sold
    # e.g. "Samsung", "Apple", "Xiaomi", "OnePlus", "Google"
    # required: true


# ─────────────────────────────────────────────────────────────
# SECTION 2: PHONE IDENTITY  →  mobile_specs.phones
# ─────────────────────────────────────────────────────────────
phone_identity:
  model_name: null
    # string — exact commercial name, no carrier suffixes
    # e.g. "Galaxy S25 Ultra", "iPhone 16 Pro Max", "Pixel 9 Pro"
    # required: true
  launch_date: null
    # ISO 8601 YYYY-MM-DD — India launch date preferred; fall back to global


# ─────────────────────────────────────────────────────────────
# SECTION 3: CHIPSET  →  mobile_specs.chipsets
# ─────────────────────────────────────────────────────────────
chipset:
  chipset_name: null
    # string — full official SoC marketing name
    # e.g. "Qualcomm Snapdragon 8 Elite for Galaxy", "Apple A18 Pro", "MediaTek Dimensity 9400"
  cpu_architecture: null
    # string — ARM ISA version e.g. "ARMv9.2", "ARMv8-A"
  fabrication_node: null
    # integer, nanometers e.g. 3, 4, 5
  number_of_cores: null
    # integer total core count e.g. 8
  cpu_high_performance: null
    # string — prime/performance cluster e.g. "2x4.47 GHz Oryon V2 Phoenix L"
  cpu_performance_cores: null
    # string — mid-tier cores e.g. "6x3.53 GHz Oryon V2 Phoenix M"
  cpu_efficiency_cores: null
    # string — low-power cores e.g. "4x Cortex-A520 @ 2.27GHz". null if absent.
  cpu_clock_speed: null
    # decimal, GHz — max speed of fastest core e.g. 4.47
  gpu_name: null
    # string e.g. "Qualcomm Adreno 830", "Apple GPU (6-core)", "Immortalis-G925"
  gpu_architecture: null
    # string micro-architecture e.g. "Adreno", "Apple GPU", "Immortalis"
  gpu_unit_count: null
    # integer — number of GPU shader units/cores/slices e.g. 3, 6
  gpu_unit_type: null
    # string — type of compute units e.g. "cores", "slices", "execution units"
  gpu_clock_speed: null
    # decimal, MHz — GPU operating frequency e.g. 1200.00
  npu_details: null
    # string — AI/NPU marketing name e.g. "Qualcomm Hexagon NPU", "Apple Neural Engine (16-core)"
  npu_tops: null
    # decimal, TOPS e.g. 72.5. null if no dedicated NPU stated.


# ─────────────────────────────────────────────────────────────
# SECTION 4: VARIANTS  →  mobile_specs.variant
#   One entry per RAM/Storage SKU. Mark is_base_variant=true for cheapest.
#   Each unique (ram_capacity + ram_type + storage_capacity + storage_type) combination
#   must appear as a separate object. Do not output duplicate variant objects.
# ─────────────────────────────────────────────────────────────
variants:
  - ram_capacity: null
      # integer, GB — physical RAM only. NEVER include virtual/expanded RAM here.
    ram_type: null
      # ← lookup: mobile_specs.lookup_ram_types.ram_type
      # allowed: LPDDR5X | LPDDR5 | LPDDR4X | LPDDR4 | LPDDR3 | LPDDR6 | DDR5 | DDR4 | Unknown
    ram_frequency: null
      # decimal, GHz e.g. 4.8. null if unknown.
    virtual_ram_availability: null
      # boolean — true if phone supports software RAM expansion
    virtual_ram_size: null
      # integer, GB — max virtual RAM. null if virtual_ram_availability is false.
    storage_capacity: null
      # integer, GB e.g. 128, 256, 512, 1024
    storage_type: null
      # ← lookup: mobile_specs.lookup_storage_types.storage_type
      # allowed: UFS 4.1 | UFS 4.0 | UFS 3.1 | UFS 3.0 | UFS 2.2 | UFS 2.1 | UFS 2.0
      #          NVMe | NVMe PCIe 4.0 | NVMe PCIe 3.0 | eMMC 5.1 | eMMC 5.0 | eMMC 4.5 | Unknown
    expandable_storage: null
      # boolean — true if microSD card slot exists
    launch_price: null
      # decimal, INR — official India launch price for this specific SKU
    is_base_variant: null
      # boolean — true for the lowest RAM/Storage configuration only (exactly one per phone)
      # STRUCTURAL FIELD — no _source tag required


# ─────────────────────────────────────────────────────────────
# SECTION 5: DISPLAYS  →  mobile_specs.phone_displays + junction tables
#   Standard phone: 1 entry (display_type: "Main", display_position: "Primary")
#
#   FOLDABLE AND FLIPPABLE — SINGLE RULE (applies to both book-fold and clamshell):
#     Inner screen → display_type: "Inner", display_position: "Primary"
#     Cover screen → display_type: "Cover", display_position: "Secondary"
#
#   WHY: "Inner" is always the screen the user primarily interacts with when the device
#   is open and in active use, regardless of whether it is a book-fold (e.g. Z Fold) or
#   clamshell (e.g. Z Flip, Razr). A single invariant rule prevents downstream indexing
#   bugs in the normaliser, commit orchestrator, and admin UI.
#
#   display_type and display_position are STRUCTURAL FIELDS — no _source tag required.
#   display_features is a junction table array — output as plain array, no _source.
#   NEVER include numeric values in display_features (Hz, nits belong in their own columns).
# ─────────────────────────────────────────────────────────────
displays:
  - display_type: null
      # ← constraint: Main | Cover | Inner | Outer | Secondary
      # STRUCTURAL FIELD — no _source tag required
    display_position: null
      # ← constraint: Primary | Secondary | Tertiary | Quaternary
      # Standard phones: always "Primary". Foldable/flippable: Inner=Primary, Cover=Secondary.
      # STRUCTURAL FIELD — no _source tag required
    panel_type: null
      # ← lookup: mobile_specs.lookup_panel_types.panel_type
      # allowed: AMOLED | Super AMOLED | Dynamic AMOLED | Dynamic AMOLED 2X
      #          LTPO OLED | LTPO Super AMOLED | LTPO Dynamic AMOLED
      #          Super Retina XDR | LTPO Super Retina XDR | Fluid AMOLED | LTPO Fluid AMOLED
      #          P-OLED | IPS LCD | TFT LCD | PLS LCD | Liquid Retina | Liquid Retina XDR | MicroLED
    size_inch: null
      # decimal, diagonal inches e.g. 6.9
    resolution_height_px: null
      # integer — vertical pixel count in portrait orientation e.g. 3120
    resolution_width_px: null
      # integer — horizontal pixel count e.g. 1440
    aspect_ratio: null
      # string e.g. "19.5:9", "20:9"
    # ppi → DO NOT EXTRACT — computed by Run C as sqrt(h²+w²)/size_inch
    colour_depth: null
      # integer, bits e.g. 8, 10, 12
    refresh_rate: null
      # integer, Hz — MAXIMUM supported e.g. 120, 144
    brightness_hbm: null
      # integer, nits — High Brightness Mode (sustained outdoor)
    brightness_peak: null
      # integer, nits — peak HDR brightness (small window)
    pwm_frequency: null
      # integer, Hz — higher = less flicker e.g. 480, 2160
    screen_to_body_ratio: null
      # decimal, percentage e.g. 92.3 — ONLY if explicitly stated in source, not calculated
    screen_shape: null
      # ← lookup: mobile_specs.lookup_screen_shapes.shape_name
      # allowed: Flat | Curved | Edge Display | 2.5D Curved | Waterfall Display | Foldable | Rollable
    glass_protection: null
      # ← lookup: mobile_specs.lookup_glass_protection.protection_name
      # allowed: Gorilla Glass Victus 2 | Gorilla Glass Victus | Gorilla Glass 7 | Gorilla Glass 6
      #          Gorilla Glass 5 | Gorilla Glass 3 | Gorilla Glass Armor | Ceramic Shield
      #          Ceramic Shield 2 | Kunlun Glass | Dragon Crystal Glass | Panda Glass
      #          Tempered Glass | No Protection
    display_features: []
      # ← junction: mobile_specs.phone_display_features → lookup_display_features.feature_name
      # PLAIN ARRAY — no _source tag required
      # pick all that apply:
      # HDR10 | HDR10+ | Dolby Vision | HLG | DCI-P3 | sRGB | 10-bit Color | True Tone
      # ProMotion | Adaptive Refresh Rate | LTPO | Always-on Display | Ambient Display
      # Edge Lighting | DC Dimming | Eye Comfort Mode | Reading Mode | Night Mode | Low Blue Light
      # 240Hz Touch Sampling | 360Hz Touch Sampling | 480Hz Touch Sampling
      # 3D Touch | Haptic Touch | Anti-glare Coating | Scratch Resistant | Oleophobic Coating
      # Vision Booster | Sunlight Display | Color Accuracy | Delta E < 1


# ─────────────────────────────────────────────────────────────
# SECTION 6: BODY  →  mobile_specs.body_features
#   All dimensions are in mm.
#   FOLDABLES / FLIPPABLES: length/breadth/height = UNFOLDED/OPEN state.
#   Folded state goes into length_folded / breadth_folded / height_folded.
#   Standard phones: all three _folded columns = null.
# ─────────────────────────────────────────────────────────────
body:
  length: null
    # decimal, mm — device height (vertical dimension). Unfolded state for foldables.
  breadth: null
    # decimal, mm — device width (horizontal). Unfolded state for foldables.
  height: null
    # decimal, mm — thickness at thinnest point. Unfolded state for foldables.
  length_folded: null
    # decimal, mm — folded height. Foldables/flippables only. null for standard phones.
  breadth_folded: null
    # decimal, mm — folded width. Foldables/flippables only. null for standard phones.
  height_folded: null
    # decimal, mm — folded thickness. Foldables/flippables only. null for standard phones.
  weight: null
    # decimal, grams e.g. 218.0
  build: null
    # string — materials description
    # e.g. "Glass front (Gorilla Glass Armor 2), Titanium frame (Grade 5), Glass back (Gorilla Glass Victus 2)"
  buttons: null
    # string e.g. "Power button (Right), Volume controls (Right), Action button (Left)"
  colors: null
    # string — comma-separated. Format: "Color Name (Finish)" where finish varies.
    # e.g. "Titanium Black, Scarab (Alcantara), Rio Red (Vegan Leather)"
  has_stylus: null
    # boolean — true if integrated/bundled stylus exists
  stylus_features: null
    # string — stylus capabilities. null if has_stylus is false.
    # e.g. "S Pen included (non-Bluetooth), Air Commands support"
  other_features: null
    # string — physical traits not captured elsewhere. EXCLUDE IP ratings (go in certifications).
    # e.g. "MagSafe compatible, Hinge mechanism"


# ─────────────────────────────────────────────────────────────
# SECTION 7: CHARGING  →  mobile_specs.charging_specs + junction tables
# ─────────────────────────────────────────────────────────────
charging:
  battery_capacity: null
    # integer, mAh e.g. 5000
  battery_type: null
    # ← lookup: mobile_specs.lookup_battery_types.battery_type
    # allowed: Li-Po | Li-Ion | Graphene | Silicon-Carbon
  charging_voltage: null
    # decimal, Volts e.g. 9.0
  charging_ampere: null
    # decimal, Amps e.g. 5.0
  charging_power: null
    # integer, Watts — max wired fast charging speed e.g. 45, 120
  cable_type: null
    # ← lookup: mobile_specs.lookup_cable_types.cable_type
    # allowed: Type-A to Type-C | Type-C to Type-C | Type-A to Lightning | Type-C to Lightning
  proprietary_charging: null
    # ← lookup: mobile_specs.lookup_proprietary_charging.technology_name
    # null if standard PD only with no brand-specific protocol
  charger_in_box: null
    # boolean — INDIA unit specifically. NOT global/international.
    # If not explicitly stated: return null.
    # Do NOT assume based on brand.
    # INDIA PRIORITY: Use transcript evidence where available — Indian reviewers
    # physically unbox the India retail unit. Record raw_transcript_id in _source.
  wireless_charging: null
    # boolean — true if any wireless charging supported
  wireless_charging_power: null
    # integer, Watts. null if wireless_charging is false.
  wireless_charging_standard: null
    # ← lookup: mobile_specs.lookup_wireless_charging_standards.standard_name
    # allowed: Qi | Qi2 | MagSafe
    # null if wireless_charging is false
  reverse_wireless_charging: null
    # boolean
  reverse_wireless_charging_power: null
    # integer, Watts. null if reverse_wireless_charging is false.
  charger_technologies: []
    # ← junction: mobile_specs.phone_charger_technologies → lookup_charger_technologies.technology_name
    # PLAIN ARRAY — no _source tag required
    # GaN | PD 3.0 | PD 3.1 | PD 3.2 | Quick Charge 3.0 | Quick Charge 4.0 | Quick Charge 5.0 | PPS
    # NOTE: PD support is determined by presence of "PD 3.0" etc. in this array —
    # do NOT set a separate pd_support boolean.
  battery_and_charging_features: null
    # string — catch-all for software charging features
    # e.g. "Bypass Charging, Optimised Charging, Overcharge Protection, Adaptive Battery"
    # NOTE: "Bypass Charging" as a standalone feature also goes in extra_features[].


# ─────────────────────────────────────────────────────────────
# SECTION 8: AUDIO  →  mobile_specs.audio + junction: phone_audio_codecs
# ─────────────────────────────────────────────────────────────
audio:
  speaker_count: null
    # integer e.g. 1 (mono), 2 (stereo), 4 (quad)
  speaker_positions: null
    # string e.g. "Bottom + Earpiece (Stereo)", "Symmetrical dual front-facing"
  microphone_count: null
    # integer e.g. 2, 3
  microphone_positions: null
    # string e.g. "Top, Bottom", "Bottom, Top, Camera module"
  has_3_5mm_jack: null
    # boolean — verify explicitly. DO NOT assume absence on flagships.
  audio_features: null
    # string — hardware audio branding ONLY
    # e.g. "Tuned by Harman Kardon", "OZO Audio", "Dolby Atmos stereo speakers"
    # Software codec support goes in audio_codecs array below.
  audio_codecs: []
    # ← junction: mobile_specs.phone_audio_codecs → lookup_audio_codecs.codec_name
    # PLAIN ARRAY — no _source tag required
    # Standard (Lossy): MP3 | AAC | AAC+ | eAAC+ | WMA | OGG | OPUS | AMR | AMR-WB
    # High-Res (Lossless): FLAC | ALAC | WAV | AIFF | DFF | DSF | APE | WV
    # Bluetooth (Wireless): SBC | aptX | aptX HD | aptX Adaptive | aptX Lossless
    #                       LDAC | LHDC | LC3 | Samsung Seamless | Samsung Scalable
    # Surround/Spatial: Dolby Digital | Dolby Digital Plus | Dolby Atmos | DTS | DTS:X
    # Specialized/Legacy: MIDI | MID | XMF | MXMF | IMY | RTTTL | RTX | OTA
    #                     G.711 | G.722 | G.729


# ─────────────────────────────────────────────────────────────
# SECTION 9: SENSORS  →  mobile_specs.sensors + junction: phone_sensors
# ─────────────────────────────────────────────────────────────
sensors:
  fingerprint_sensor: null
    # string — technology and location.
    # e.g. "Under-display (Ultrasonic)" | "Under-display (Optical)" | "Side-mounted" | "Rear-mounted"
    # null if no fingerprint sensor present.
  other_sensors: []
    # ← junction: mobile_specs.phone_sensors → lookup_sensors.sensor_name
    # PLAIN ARRAY — no _source tag required
    # Motion: Accelerometer | Gyroscope | Gravity Sensor | Linear Acceleration | Rotation Vector
    # Position: Magnetometer | Proximity Sensor | Barometer | GPS | Hall Sensor
    # Environmental: Ambient Light Sensor | Color Temperature Sensor | Temperature Sensor | Humidity Sensor
    # Optical: ToF Sensor | Laser AF Sensor | Flicker Sensor
    # Health: Heart Rate Sensor | SpO2 Sensor | Skin Temperature Sensor
    # Other: IR Blaster | E-Compass | Pedometer | Ultrasonic Sensor


# ─────────────────────────────────────────────────────────────
# SECTION 10: CONNECTIVITY  →  mobile_specs.connectivity + junction tables
# ─────────────────────────────────────────────────────────────
connectivity:
  wifi_standard: null
    # ← lookup: mobile_specs.lookup_wifi_standards.wifi_standard
    # allowed: Wi-Fi 7 (802.11be) | Wi-Fi 6E (802.11ax) | Wi-Fi 6 (802.11ax)
    #          Wi-Fi 5 (802.11ac) | Wi-Fi 4 (802.11n) | Wi-Fi (802.11b/g)
    # Store the HIGHEST supported generation only.
  wifi_technologies: []
    # ← junction: mobile_specs.phone_wifi_technologies → lookup_wifi_technologies.technology_name
    # PLAIN ARRAY — no _source tag required
  bluetooth_version: null
    # ← lookup: mobile_specs.lookup_bluetooth_versions.bluetooth_version
    # allowed: 5.4 | 5.3 | 5.2 | 5.1 | 5.0 | 4.2 | 4.1 | 4.0
  usb_standard: null
    # ← lookup: mobile_specs.lookup_usb_standards.usb_standard
    # CRITICAL: Type-C connector ≠ USB 3.x speed. Verify data transfer rate explicitly.
  usb_features: []
    # ← junction: mobile_specs.phone_usb_features → lookup_usb_features.feature_name
    # PLAIN ARRAY — no _source tag required
  nfc: null
    # boolean
  uwb: null
    # boolean — Ultra-Wideband chip
  ir_blaster: null
    # boolean — Infrared transmitter
  wifi_hotspot: null
    # boolean — mobile hotspot support (almost always true)
  location_services: []
    # ← junction: mobile_specs.phone_location_services → lookup_location_services.location_system
    # PLAIN ARRAY — no _source tag required
    # GPS | GLONASS | Galileo | BDS | QZSS | NavIC | A-GPS | Dual-frequency GPS
    # INDIA PRIORITY: Always check for NavIC explicitly — high-value field for this platform.


# ─────────────────────────────────────────────────────────────
# SECTION 11: NETWORK  →  mobile_specs.network + junction tables
# ─────────────────────────────────────────────────────────────
network:
  number_of_sims: null
    # integer e.g. 1, 2
  esim_support: null
    # boolean
  sim_configuration: null
    # ← lookup: mobile_specs.lookup_sim_configurations.configuration_name
    # IMPORTANT: "Hybrid SIM" means the 2nd slot is SIM OR microSD — flag this clearly.
  sim_tray_position: null
    # string e.g. "Bottom", "Left side", "Top"
  bands_2g: null
    # string e.g. "GSM: B2/B3/B5/B8"
  bands_3g: null
    # string e.g. "UMTS: B1/B2/B4/B5/B8"
  bands_4g: []
    # ← junction: mobile_specs.phone_network_bands → lookup_network_bands.band_name (network_type='4G')
    # PLAIN ARRAY — no _source tag required
  bands_5g: []
    # ← junction: mobile_specs.phone_network_bands → lookup_network_bands.band_name (network_type='5G')
    # PLAIN ARRAY — no _source tag required
    # INDIA PRIORITY: n78 (primary 5G speed), n28 (coverage), n5 and n8 (Jio/Airtel).
  cellular_features: []
    # ← junction: mobile_specs.phone_cellular_features → lookup_cellular_features.feature_name
    # PLAIN ARRAY — no _source tag required
  volte: null
    # boolean — Voice over LTE
  vo5g: null
    # boolean — Voice over 5G / VoNR. Requires 5G SA network support.
  vowifi: null
    # boolean — Wi-Fi Calling


# ─────────────────────────────────────────────────────────────
# SECTION 12: CAMERA OVERVIEW  →  mobile_specs.camera_overview + lookups
# ─────────────────────────────────────────────────────────────
camera_overview:
  rear_camera_setup: null
    # ← lookup: mobile_specs.lookup_rear_camera_setup.setup_name
    # allowed: Single | Dual | Triple | Quad | Penta | Hexa
  rear_camera_island_shape: null
    # ← lookup: mobile_specs.lookup_rear_camera_island_shape.shape_name
  rear_camera_island_position: null
    # ← lookup: mobile_specs.lookup_rear_camera_island_position.position_name
  front_camera_setup: null
    # ← lookup: mobile_specs.lookup_front_camera_setup.setup_name
    # allowed: Single | Dual | Triple | No Front Camera
  front_camera_shape: null
    # ← lookup: mobile_specs.lookup_front_camera_shape.shape_name
  front_camera_position: null
    # ← lookup: mobile_specs.lookup_front_camera_position.position_name
  flash: null
    # ← lookup: mobile_specs.lookup_flash_types.flash_type


# ─────────────────────────────────────────────────────────────
# SECTION 13: CAMERA LENSES  →  mobile_specs.camera_lens_specs + junction tables
#   One entry per physical lens — include ALL rear lenses AND the front lens.
#   Ordering: lenses[0]=Main, lenses[1]=Ultra-wide, lenses[2]=Telephoto/Periscope,
#             lenses[last]=Front
#
#   lens_type is a STRUCTURAL FIELD — no _source tag required.
#   stabilization and camera_features are junction arrays — plain arrays, no _source.
#
#   SENSOR SIZE:
#     sensor_size_denominator = the X in "1/X inch" e.g. "1/1.56 inch" → 1.56
#     sensor_size_decimal → DO NOT EXTRACT (Run C computes: 1.0 / denominator)
#
#   APERTURE: extract the number after f/  e.g. "f/1.8" → aperture: 1.8
#             Lower value = BETTER (wider aperture = more light)
# ─────────────────────────────────────────────────────────────
camera_lenses:
  - lens_type: null
      # ← lookup: mobile_specs.lookup_lens_types.lens_type
      # allowed: Main | Ultra-wide | Telephoto | Periscope | Macro | Depth | Front
      # STRUCTURAL FIELD — no _source tag required
    sensor_model: null
      # string e.g. "Sony IMX989", "Samsung ISOCELL HP2". null if unknown.
    sensor_type: null
      # string e.g. "BSI CMOS", "Stacked CMOS", "ISOCELL"
    megapixels: null
      # decimal e.g. 200.0, 50.0, 12.0
    sensor_size_denominator: null
      # decimal — X in "1/X inch" e.g. 1.33 for "1/1.33 inch". null if unknown.
    # sensor_size_decimal → DO NOT EXTRACT (computed by Run C)
    pixel_size: null
      # decimal, micrometers (µm) e.g. 1.22, 0.64
    aperture: null
      # decimal — number after f/ e.g. 1.7 for "f/1.7"
    focal_length: null
      # integer, 35mm-equivalent in mm e.g. 24, 70, 120
    fov: null
      # integer, degrees field of view e.g. 120, 85
    optical_zoom_capacity: null
      # decimal — lossless zoom multiplier e.g. 3.0, 5.0. null for Main/Ultra-wide/Front.
    digital_zoom_capacity: null
      # decimal — max digital zoom e.g. 100.0. null if not specified.
    autofocus_type: null
      # ← lookup: mobile_specs.lookup_autofocus_types.autofocus_type
    is_macro_capable: null
      # boolean — true if this lens can focus at macro distances (< 5cm)
    lens_features: null
      # string — optical coatings/structures e.g. "ZEISS T* coating, 8P lens elements"
    stabilization: []
      # ← junction: mobile_specs.lens_stabilization → lookup_stabilization_types.stabilization_type
      # PLAIN ARRAY — no _source tag required
    camera_features: []
      # ← junction: mobile_specs.phone_camera_features → lookup_camera_features.feature_name
      # PLAIN ARRAY — no _source tag required


# ─────────────────────────────────────────────────────────────
# SECTION 14: VIDEO CAPABILITIES
# ─────────────────────────────────────────────────────────────
video_capabilities:
  rear_video_resolutions: null
    # string e.g. "8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps"
  front_video_resolutions: null
    # string e.g. "4K@30/60fps, 1080p@30/60fps"
  slow_motion: null
    # string e.g. "4K@120fps, 1080p@240fps, 720p@960fps"


# ─────────────────────────────────────────────────────────────
# SECTION 15: OS AND SECURITY  →  mobile_specs.os_and_security + junction tables
# ─────────────────────────────────────────────────────────────
os_and_security:
  os_name: null
    # ← lookup: mobile_specs.lookup_os_versions.os_name
  ui_skin: null
    # ← lookup: mobile_specs.lookup_ui_skins.ui_skin_name
    # STRICTLY FORBIDDEN: "Stock Android", "Pure Android", "Near-Stock"
  os_update_years: null
    # integer — guaranteed major OS update years e.g. 4, 7
  security_update_years: null
    # integer — guaranteed security patch years. Usually >= os_update_years.
  biometrics: []
    # ← junction: mobile_specs.phone_biometrics → lookup_biometric_types.biometric_name
    # PLAIN ARRAY — no _source tag required
  unlock_methods: []
    # ← junction: mobile_specs.phone_unlock_methods → lookup_unlock_methods.method_name
    # PLAIN ARRAY — no _source tag required
  security_features: []
    # ← junction: mobile_specs.phone_security_features → lookup_security_features.feature_name
    # PLAIN ARRAY — no _source tag required
    # SAMSUNG NOTE: "App Lock" maps to "Secure Folder" for Samsung — not a standalone feature.


# ─────────────────────────────────────────────────────────────
# SECTION 16: CERTIFICATIONS  →  mobile_specs.certifications + junction tables
# ─────────────────────────────────────────────────────────────
certifications:
  ip_ratings: []
    # ← junction: mobile_specs.phone_ip_ratings → lookup_ip_ratings.rating_name
    # PLAIN ARRAY — no _source tag required
  sar_head: null
    # decimal, W/kg — INDIA value (tec.fptc.gov.in, 0mm separation standard)
    # NOT the EU value (10mm separation from GSMArena). India limit = 1.6 W/kg.
  sar_body: null
    # decimal, W/kg — INDIA value
  widevine_support: null
    # boolean — true if Widevine DRM is supported
  widevine_level: null
    # ← lookup: mobile_specs.lookup_widevine_levels.level_name
    # allowed: L1 | L2 | L3
  bis_certification: null
    # boolean — Bureau of Indian Standards approval. true if officially sold in India.
  other_certifications: null
    # string — miscellaneous e.g. "Energy Star, RoHS compliant, MIL-STD-810H"
  video_certifications: []
    # ← junction: mobile_specs.phone_video_certifications → lookup_video_certifications.certification_name
    # PLAIN ARRAY — no _source tag required
  audio_certifications: []
    # ← junction: mobile_specs.phone_audio_certifications → lookup_audio_certifications.certification_name
    # PLAIN ARRAY — no _source tag required


# ─────────────────────────────────────────────────────────────
# SECTION 17: AI CAPABILITIES  →  mobile_specs.ai_capabilities + junction: phone_ai_features
# ─────────────────────────────────────────────────────────────
ai_capabilities:
  ai_system: null
    # ← lookup: mobile_specs.lookup_ai_systems.system_name
    # null if no dedicated AI suite
  processing_type: null
    # ← lookup: mobile_specs.lookup_ai_processing_types.processing_type
    # allowed: On-device | Cloud-based | Hybrid | Edge Computing
  ai_features: []
    # ← junction: mobile_specs.phone_ai_features → lookup_ai_features.feature_name
    # PLAIN ARRAY — no _source tag required
    # Use canonical standardised names — NOT brand marketing names.
    # "Magic Eraser" → "Object Removal", "Nightography" → "AI Night Mode"


# ─────────────────────────────────────────────────────────────
# SECTION 18: EXTRA FEATURES  →  junction: mobile_specs.phone_extra_features
#   Use canonical standardised names — NOT brand marketing names.
# ─────────────────────────────────────────────────────────────
extra_features: []
  # ← junction: mobile_specs.phone_extra_features → lookup_extra_features.feature_name
  # PLAIN ARRAY — no _source tag required


# ─────────────────────────────────────────────────────────────
# SECTION 19: IN THE BOX  →  junction: mobile_specs.phone_box_contents
#   item_name must match exactly from lookup_box_items.
#   item_specification = specific details e.g. "45W GaN", "Type-C to Type-C (1m)".
#   quantity defaults to 1 if not specified.
#   item_name is a LOOKUP FIELD and requires _source.
# ─────────────────────────────────────────────────────────────
in_the_box:
  - item_name: null
      # ← lookup: mobile_specs.lookup_box_items.item_name
      # Use transcript evidence for Indian box contents — most reliable source.
    item_specification: null
      # string — details e.g. "45W GaN", "Transparent Silicone", "Type-C to Type-C (1m)"
    quantity: 1
      # integer — count of this item. Default 1.
```

---

## ═══════════════════════════════════════════════════════════
## PART 2 — RAW LLM OUTPUT FORMAT (What call_gemini_json() receives)
## Example: Samsung Galaxy S25 Ultra (India unit, January 2025)
##
## NOTE: This shows the raw LLM output BEFORE spec_json_builder.py processing.
## - Non-null scalar fields include {"value": ..., "_source": {...}} wrappers.
## - Junction table arrays (display_features, audio_codecs, bands_5g, etc.)
##   are plain arrays — no _source wrapper.
## - Null fields are plain null — no wrapper.
## - Structural fields (display_type, display_position, lens_type, is_base_variant)
##   are plain values — no _source wrapper.
## After spec_json_builder strips _source tags, partial_json contains plain values
## and evidence_json contains the evidence entries keyed by array-index field paths.
## ═══════════════════════════════════════════════════════════

```json
{
  "brand": {
    "brand_name": {"value": "Samsung", "_source": {"raw_id": 12, "evidence_text": "Samsung Galaxy S25 Ultra"}}
  },

  "phone_identity": {
    "model_name": {"value": "Galaxy S25 Ultra", "_source": {"raw_id": 12, "evidence_text": "Samsung Galaxy S25 Ultra"}},
    "launch_date": {"value": "2025-01-22", "_source": {"raw_id": 12, "evidence_text": "Launched in India on January 22, 2025"}}
  },

  "chipset": {
    "chipset_name": {"value": "Qualcomm Snapdragon 8 Elite for Galaxy", "_source": {"raw_id": 12, "evidence_text": "Powered by the Qualcomm Snapdragon 8 Elite for Galaxy"}},
    "cpu_architecture": {"value": "ARMv9.2 (Qualcomm Oryon V2)", "_source": {"raw_id": 15, "evidence_text": "CPU Architecture: ARMv9.2 (Qualcomm Oryon V2)"}},
    "fabrication_node": {"value": 3, "_source": {"raw_id": 15, "evidence_text": "Built on TSMC 3nm process"}},
    "number_of_cores": {"value": 8, "_source": {"raw_id": 15, "evidence_text": "Octa-core (2x4.47 GHz + 6x3.53 GHz)"}},
    "cpu_high_performance": {"value": "2x4.47 GHz Oryon V2 Phoenix L", "_source": {"raw_id": 15, "evidence_text": "2x4.47 GHz Oryon V2 Phoenix L + 6x3.53 GHz Oryon V2 Phoenix M"}},
    "cpu_performance_cores": {"value": "6x3.53 GHz Oryon V2 Phoenix M", "_source": {"raw_id": 15, "evidence_text": "2x4.47 GHz Oryon V2 Phoenix L + 6x3.53 GHz Oryon V2 Phoenix M"}},
    "cpu_efficiency_cores": null,
    "cpu_clock_speed": {"value": 4.47, "_source": {"raw_id": 15, "evidence_text": "Max clock speed 4.47 GHz"}},
    "gpu_name": {"value": "Qualcomm Adreno 830", "_source": {"raw_id": 15, "evidence_text": "GPU: Qualcomm Adreno 830"}},
    "gpu_architecture": {"value": "Adreno", "_source": {"raw_id": 15, "evidence_text": "GPU: Qualcomm Adreno 830"}},
    "gpu_unit_count": {"value": 3, "_source": {"raw_id": 15, "evidence_text": "Adreno 830 with 3 shader slices"}},
    "gpu_unit_type": {"value": "slices", "_source": {"raw_id": 15, "evidence_text": "Adreno 830 with 3 shader slices"}},
    "gpu_clock_speed": {"value": 1200.00, "_source": {"raw_id": 15, "evidence_text": "GPU clock: 1200 MHz"}},
    "npu_details": {"value": "Qualcomm Hexagon NPU", "_source": {"raw_id": 12, "evidence_text": "Qualcomm Hexagon NPU for on-device AI"}},
    "npu_tops": {"value": 72.5, "_source": {"raw_id": 12, "evidence_text": "45 TOPS on-device AI performance — updated: 72.5 TOPS confirmed"}}
  },

  "variants": [
    {
      "ram_capacity": {"value": 12, "_source": {"raw_id": 15, "evidence_text": "12GB RAM / 256GB storage"}},
      "ram_type": {"value": "LPDDR5X", "_source": {"raw_id": 15, "evidence_text": "LPDDR5X RAM"}},
      "ram_frequency": {"value": 4.8, "_source": {"raw_id": 15, "evidence_text": "RAM frequency: 4.8 GHz"}},
      "virtual_ram_availability": {"value": true, "_source": {"raw_id": 12, "evidence_text": "RAM Plus virtual memory expansion supported"}},
      "virtual_ram_size": {"value": 8, "_source": {"raw_id": 12, "evidence_text": "Up to 8GB virtual RAM via RAM Plus"}},
      "storage_capacity": {"value": 256, "_source": {"raw_id": 15, "evidence_text": "12GB RAM / 256GB storage"}},
      "storage_type": {"value": "UFS 4.0", "_source": {"raw_id": 15, "evidence_text": "UFS 4.0 internal storage"}},
      "expandable_storage": {"value": false, "_source": {"raw_id": 15, "evidence_text": "No microSD card slot"}},
      "launch_price": {"value": 132999.00, "_source": {"raw_id": 12, "evidence_text": "Starting at ₹1,32,999 for 12GB/256GB"}},
      "is_base_variant": true
    },
    {
      "ram_capacity": {"value": 12, "_source": {"raw_id": 15, "evidence_text": "12GB RAM / 512GB storage"}},
      "ram_type": {"value": "LPDDR5X", "_source": {"raw_id": 15, "evidence_text": "LPDDR5X RAM"}},
      "ram_frequency": {"value": 4.8, "_source": {"raw_id": 15, "evidence_text": "RAM frequency: 4.8 GHz"}},
      "virtual_ram_availability": {"value": true, "_source": {"raw_id": 12, "evidence_text": "RAM Plus virtual memory expansion supported"}},
      "virtual_ram_size": {"value": 8, "_source": {"raw_id": 12, "evidence_text": "Up to 8GB virtual RAM via RAM Plus"}},
      "storage_capacity": {"value": 512, "_source": {"raw_id": 15, "evidence_text": "12GB RAM / 512GB storage"}},
      "storage_type": {"value": "UFS 4.0", "_source": {"raw_id": 15, "evidence_text": "UFS 4.0 internal storage"}},
      "expandable_storage": {"value": false, "_source": {"raw_id": 15, "evidence_text": "No microSD card slot"}},
      "launch_price": {"value": 154999.00, "_source": {"raw_id": 12, "evidence_text": "₹1,54,999 for 12GB/512GB variant"}},
      "is_base_variant": false
    },
    {
      "ram_capacity": {"value": 12, "_source": {"raw_id": 15, "evidence_text": "12GB RAM / 1TB storage"}},
      "ram_type": {"value": "LPDDR5X", "_source": {"raw_id": 15, "evidence_text": "LPDDR5X RAM"}},
      "ram_frequency": {"value": 4.8, "_source": {"raw_id": 15, "evidence_text": "RAM frequency: 4.8 GHz"}},
      "virtual_ram_availability": {"value": true, "_source": {"raw_id": 12, "evidence_text": "RAM Plus virtual memory expansion supported"}},
      "virtual_ram_size": {"value": 8, "_source": {"raw_id": 12, "evidence_text": "Up to 8GB virtual RAM via RAM Plus"}},
      "storage_capacity": {"value": 1024, "_source": {"raw_id": 15, "evidence_text": "12GB RAM / 1TB storage"}},
      "storage_type": {"value": "UFS 4.0", "_source": {"raw_id": 15, "evidence_text": "UFS 4.0 internal storage"}},
      "expandable_storage": {"value": false, "_source": {"raw_id": 15, "evidence_text": "No microSD card slot"}},
      "launch_price": {"value": 165999.00, "_source": {"raw_id": 12, "evidence_text": "₹1,65,999 for 12GB/1TB variant"}},
      "is_base_variant": false
    }
  ],

  "displays": [
    {
      "display_type": "Main",
      "display_position": "Primary",
      "panel_type": {"value": "Dynamic AMOLED 2X", "_source": {"raw_id": 12, "evidence_text": "6.9-inch Dynamic AMOLED 2X display"}},
      "size_inch": {"value": 6.9, "_source": {"raw_id": 12, "evidence_text": "6.9-inch Dynamic AMOLED 2X display"}},
      "resolution_height_px": {"value": 3120, "_source": {"raw_id": 15, "evidence_text": "3120 x 1440 pixels resolution"}},
      "resolution_width_px": {"value": 1440, "_source": {"raw_id": 15, "evidence_text": "3120 x 1440 pixels resolution"}},
      "aspect_ratio": {"value": "19.5:9", "_source": {"raw_id": 15, "evidence_text": "Aspect ratio: 19.5:9"}},
      "colour_depth": {"value": 8, "_source": {"raw_id": 15, "evidence_text": "8-bit color depth (16M colors)"}},
      "refresh_rate": {"value": 120, "_source": {"raw_id": 12, "evidence_text": "1–120Hz adaptive refresh rate"}},
      "brightness_hbm": {"value": 2000, "_source": {"raw_id": 12, "evidence_text": "2000 nits HBM brightness"}},
      "brightness_peak": {"value": 2600, "_source": {"raw_id": 12, "evidence_text": "2600 nits peak brightness"}},
      "pwm_frequency": {"value": 480, "_source": {"raw_id": 15, "evidence_text": "PWM dimming frequency: 480Hz"}},
      "screen_to_body_ratio": {"value": 92.3, "_source": {"raw_id": 15, "evidence_text": "Screen-to-body ratio: ~92.3%"}},
      "screen_shape": {"value": "Flat", "_source": {"raw_id": 15, "evidence_text": "Flat display, no curve"}},
      "glass_protection": {"value": "Gorilla Glass Armor", "_source": {"raw_id": 12, "evidence_text": "Protected by Corning Gorilla Glass Armor"}},
      "display_features": [
        "HDR10+", "Dolby Vision", "Always-on Display", "Adaptive Refresh Rate",
        "LTPO", "10-bit Color", "DCI-P3", "Anti-glare Coating",
        "Eye Comfort Mode", "Vision Booster"
      ]
    }
  ],

  "body": {
    "length": {"value": 162.8, "_source": {"raw_id": 15, "evidence_text": "162.8 x 77.6 x 8.2 mm"}},
    "breadth": {"value": 77.6, "_source": {"raw_id": 15, "evidence_text": "162.8 x 77.6 x 8.2 mm"}},
    "height": {"value": 8.2, "_source": {"raw_id": 15, "evidence_text": "162.8 x 77.6 x 8.2 mm"}},
    "length_folded": null,
    "breadth_folded": null,
    "height_folded": null,
    "weight": {"value": 218.0, "_source": {"raw_id": 15, "evidence_text": "Weight: 218 g"}},
    "build": {"value": "Glass front (Gorilla Glass Armor 2), Titanium frame (Grade 5), Glass back (Gorilla Glass Victus 2)", "_source": {"raw_id": 12, "evidence_text": "Glass front (Gorilla Glass Armor 2), Titanium frame (Grade 5), Glass back (Gorilla Glass Victus 2)"}},
    "buttons": {"value": "Power button (Right), Volume controls (Right)", "_source": {"raw_id": 15, "evidence_text": "Power button (Right), Volume controls (Right)"}},
    "colors": {"value": "Titanium Silverblue, Titanium Black, Titanium Gray, Titanium Whitesilver, Titanium Jetblack, Titanium Jadegreen, Titanium Pinkgold", "_source": {"raw_id": 12, "evidence_text": "Available in Titanium Silverblue, Titanium Black, Titanium Gray, Titanium Whitesilver, Titanium Jetblack, Titanium Jadegreen, Titanium Pinkgold"}},
    "has_stylus": {"value": true, "_source": {"raw_id": 12, "evidence_text": "Includes S Pen in the box"}},
    "stylus_features": {"value": "S Pen included (non-Bluetooth), Air Commands support", "_source": {"raw_id": 12, "evidence_text": "S Pen included (non-Bluetooth), Air Commands support"}},
    "other_features": null
  },

  "charging": {
    "battery_capacity": {"value": 5000, "_source": {"raw_id": 15, "evidence_text": "5000 mAh battery"}},
    "battery_type": {"value": "Li-Po", "_source": {"raw_id": 15, "evidence_text": "Non-removable Li-Po 5000 mAh battery"}},
    "charging_voltage": {"value": 9.0, "_source": {"raw_id": 15, "evidence_text": "Charging: 9V/5A"}},
    "charging_ampere": {"value": 5.0, "_source": {"raw_id": 15, "evidence_text": "Charging: 9V/5A"}},
    "charging_power": {"value": 45, "_source": {"raw_id": 12, "evidence_text": "45W wired fast charging"}},
    "cable_type": {"value": "Type-C to Type-C", "_source": {"raw_id": 15, "evidence_text": "USB Type-C 3.2 Gen 1"}},
    "proprietary_charging": {"value": "Super Fast Charging 2.0", "_source": {"raw_id": 12, "evidence_text": "Super Fast Charging 2.0 (45W)"}},
    "charger_in_box": {"value": false, "_source": {"raw_transcript_id": 7, "evidence_text": "Samsung does not include a charger in the box with the Indian unit this time"}},
    "wireless_charging": {"value": true, "_source": {"raw_id": 12, "evidence_text": "15W wireless charging supported"}},
    "wireless_charging_power": {"value": 15, "_source": {"raw_id": 12, "evidence_text": "15W wireless charging supported"}},
    "wireless_charging_standard": {"value": "Qi2", "_source": {"raw_id": 12, "evidence_text": "Qi2 wireless charging certified"}},
    "reverse_wireless_charging": {"value": true, "_source": {"raw_id": 12, "evidence_text": "Wireless PowerShare (reverse wireless charging) supported"}},
    "reverse_wireless_charging_power": {"value": 5, "_source": {"raw_id": 12, "evidence_text": "Wireless PowerShare at up to 5W"}},
    "charger_technologies": ["GaN", "PD 3.0", "PPS"],
    "battery_and_charging_features": {"value": "Optimised Charging, Overcharge Protection, Adaptive Battery", "_source": {"raw_id": 12, "evidence_text": "Optimised Charging, Overcharge Protection, Adaptive Battery"}}
  },

  "audio": {
    "speaker_count": {"value": 2, "_source": {"raw_id": 15, "evidence_text": "Stereo speakers (loudspeaker + earpiece)"}},
    "speaker_positions": {"value": "Bottom + Earpiece (Stereo)", "_source": {"raw_id": 15, "evidence_text": "Bottom speaker + earpiece stereo configuration"}},
    "microphone_count": {"value": 2, "_source": {"raw_id": 15, "evidence_text": "2 microphones"}},
    "microphone_positions": {"value": "Top, Bottom", "_source": {"raw_id": 15, "evidence_text": "Microphones at top and bottom"}},
    "has_3_5mm_jack": {"value": false, "_source": {"raw_id": 15, "evidence_text": "No 3.5mm headphone jack"}},
    "audio_features": null,
    "audio_codecs": [
      "MP3", "AAC", "OGG", "WAV", "AMR", "FLAC",
      "MID", "MIDI", "XMF", "MXMF", "IMY", "RTTTL", "RTX", "OTA",
      "DFF", "DSF", "APE"
    ]
  },

  "sensors": {
    "fingerprint_sensor": {"value": "Under-display (Ultrasonic)", "_source": {"raw_id": 15, "evidence_text": "Fingerprint (under display, ultrasonic)"}},
    "other_sensors": [
      "Accelerometer", "Gyroscope", "Magnetometer", "Proximity Sensor",
      "Ambient Light Sensor", "Barometer", "Hall Sensor", "E-Compass",
      "Gravity Sensor", "Linear Acceleration", "Rotation Vector"
    ]
  },

  "connectivity": {
    "wifi_standard": {"value": "Wi-Fi 7 (802.11be)", "_source": {"raw_id": 15, "evidence_text": "Wi-Fi 802.11 a/b/g/n/ac/6e/7"}},
    "wifi_technologies": ["ETH320", "4096-QAM", "MLO", "MU-MIMO", "OFDMA", "WPA3", "Wi-Fi Hotspot"],
    "bluetooth_version": {"value": "5.4", "_source": {"raw_id": 15, "evidence_text": "Bluetooth 5.4"}},
    "usb_standard": {"value": "USB Type-C 3.2 Gen 1", "_source": {"raw_id": 15, "evidence_text": "USB 3.2 Gen 1 Type-C"}},
    "usb_features": ["OTG", "USB Tethering", "DisplayPort", "USB Power Delivery"],
    "nfc": {"value": true, "_source": {"raw_id": 15, "evidence_text": "NFC"}},
    "uwb": {"value": true, "_source": {"raw_id": 15, "evidence_text": "Ultra-wideband (UWB) chip"}},
    "ir_blaster": {"value": false, "_source": {"raw_id": 15, "evidence_text": "No IR blaster"}},
    "wifi_hotspot": {"value": true, "_source": {"raw_id": 15, "evidence_text": "Wi-Fi hotspot supported"}},
    "location_services": ["GPS", "GLONASS", "BDS", "Galileo", "QZSS"]
  },

  "network": {
    "number_of_sims": {"value": 2, "_source": {"raw_id": 15, "evidence_text": "Dual SIM (Nano-SIM, dual stand-by)"}},
    "esim_support": {"value": true, "_source": {"raw_id": 12, "evidence_text": "eSIM supported"}},
    "sim_configuration": {"value": "Dual SIM (Nano-SIM, dual stand-by)", "_source": {"raw_id": 15, "evidence_text": "Dual SIM (Nano-SIM, dual stand-by)"}},
    "sim_tray_position": {"value": "Bottom", "_source": {"raw_id": 15, "evidence_text": "SIM tray located at the bottom"}},
    "bands_2g": {"value": "GSM: B2/B3/B5/B8", "_source": {"raw_id": 15, "evidence_text": "GSM 850 / 900 / 1800 / 1900 - SIM 1 & SIM 2"}},
    "bands_3g": {"value": "UMTS: B1/B2/B4/B5/B8", "_source": {"raw_id": 15, "evidence_text": "HSDPA 850 / 900 / 1700(AWS) / 1900 / 2100"}},
    "bands_4g": [
      "B1","B2","B3","B4","B5","B7","B8","B12","B13","B17",
      "B18","B19","B20","B25","B26","B28","B38","B39","B40","B41","B66"
    ],
    "bands_5g": [
      "n1","n2","n3","n5","n7","n8","n12","n20","n25","n26",
      "n28","n38","n40","n41","n66","n77","n78"
    ],
    "cellular_features": [
      "5G SA", "5G NSA",
      "5G Dual Connectivity (EN-DC) (LTE + NR Dual Connectivity)",
      "Carrier Aggregation"
    ],
    "volte": {"value": true, "_source": {"raw_id": 15, "evidence_text": "VoLTE supported"}},
    "vo5g": {"value": true, "_source": {"raw_id": 15, "evidence_text": "VoNR (Voice over NR) supported"}},
    "vowifi": {"value": true, "_source": {"raw_id": 15, "evidence_text": "Wi-Fi calling supported"}}
  },

  "camera_overview": {
    "rear_camera_setup": {"value": "Quad", "_source": {"raw_id": 15, "evidence_text": "Quad camera setup on rear"}},
    "rear_camera_island_shape": {"value": "Individual Lenses", "_source": {"raw_id": 15, "evidence_text": "Individual lens layout, no camera island"}},
    "rear_camera_island_position": {"value": "Top Left", "_source": {"raw_id": 15, "evidence_text": "Camera modules in top-left corner"}},
    "front_camera_setup": {"value": "Single", "_source": {"raw_id": 15, "evidence_text": "Single 12MP front camera"}},
    "front_camera_shape": {"value": "Punch-hole", "_source": {"raw_id": 15, "evidence_text": "Center punch-hole front camera"}},
    "front_camera_position": {"value": "Center", "_source": {"raw_id": 15, "evidence_text": "Center punch-hole front camera"}},
    "flash": {"value": "Dual-tone LED", "_source": {"raw_id": 15, "evidence_text": "Dual-tone LED flash"}}
  },

  "camera_lenses": [
    {
      "lens_type": "Main",
      "sensor_model": {"value": "Samsung ISOCELL HP2", "_source": {"raw_id": 15, "evidence_text": "200 MP, f/1.7, 24mm (wide), 1/1.3\", 0.6µm, multi-directional PDAF, OIS"}},
      "sensor_type": {"value": "ISOCELL", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL HP2 sensor"}},
      "megapixels": {"value": 200.0, "_source": {"raw_id": 15, "evidence_text": "200 MP, f/1.7, 24mm (wide)"}},
      "sensor_size_denominator": {"value": 1.3, "_source": {"raw_id": 15, "evidence_text": "1/1.3\" sensor size"}},
      "pixel_size": {"value": 0.6, "_source": {"raw_id": 15, "evidence_text": "0.6µm pixel size"}},
      "aperture": {"value": 1.7, "_source": {"raw_id": 15, "evidence_text": "f/1.7 aperture"}},
      "focal_length": {"value": 24, "_source": {"raw_id": 15, "evidence_text": "24mm (wide) focal length equivalent"}},
      "fov": {"value": 85, "_source": {"raw_id": 15, "evidence_text": "85° field of view"}},
      "optical_zoom_capacity": null,
      "digital_zoom_capacity": {"value": 100.0, "_source": {"raw_id": 12, "evidence_text": "Up to 100x Space Zoom (digital)"}},
      "autofocus_type": {"value": "Multi-directional PDAF", "_source": {"raw_id": 15, "evidence_text": "multi-directional PDAF"}},
      "is_macro_capable": {"value": false, "_source": {"raw_id": 15, "evidence_text": "No macro mode on main lens"}},
      "lens_features": null,
      "stabilization": ["OIS"],
      "camera_features": [
        "Night Mode", "Portrait Mode", "RAW Capture", "Pro Mode", "HDR Photography",
        "Phase Detection Autofocus", "Object Tracking Autofocus",
        "High Resolution Photo", "Scene Detection", "Astrophotography",
        "Long Exposure", "Burst Mode"
      ]
    },
    {
      "lens_type": "Ultra-wide",
      "sensor_model": {"value": "Samsung ISOCELL JN3", "_source": {"raw_id": 15, "evidence_text": "50 MP, f/1.9, 13mm (ultrawide), 1/2.52\", 0.7µm"}},
      "sensor_type": {"value": "ISOCELL", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL JN3 sensor"}},
      "megapixels": {"value": 50.0, "_source": {"raw_id": 15, "evidence_text": "50 MP ultra-wide"}},
      "sensor_size_denominator": {"value": 2.52, "_source": {"raw_id": 15, "evidence_text": "1/2.52\" sensor size"}},
      "pixel_size": {"value": 0.7, "_source": {"raw_id": 15, "evidence_text": "0.7µm pixel size"}},
      "aperture": {"value": 1.9, "_source": {"raw_id": 15, "evidence_text": "f/1.9 aperture"}},
      "focal_length": {"value": 13, "_source": {"raw_id": 15, "evidence_text": "13mm (ultrawide)"}},
      "fov": {"value": 120, "_source": {"raw_id": 15, "evidence_text": "120° field of view"}},
      "optical_zoom_capacity": null,
      "digital_zoom_capacity": null,
      "autofocus_type": {"value": "Dual Pixel PDAF", "_source": {"raw_id": 15, "evidence_text": "Dual Pixel PDAF autofocus"}},
      "is_macro_capable": {"value": true, "_source": {"raw_id": 15, "evidence_text": "Ultra-wide supports macro photography"}},
      "lens_features": null,
      "stabilization": ["EIS"],
      "camera_features": ["Ultra-Wide Macro", "Panorama Mode"]
    },
    {
      "lens_type": "Telephoto",
      "sensor_model": {"value": "Sony IMX754", "_source": {"raw_id": 15, "evidence_text": "10 MP, f/2.4, 67mm (telephoto), 1/3.52\", 1.12µm"}},
      "sensor_type": {"value": "CMOS", "_source": {"raw_id": 15, "evidence_text": "Sony IMX754 CMOS sensor"}},
      "megapixels": {"value": 10.0, "_source": {"raw_id": 15, "evidence_text": "10 MP telephoto"}},
      "sensor_size_denominator": {"value": 3.52, "_source": {"raw_id": 15, "evidence_text": "1/3.52\" sensor size"}},
      "pixel_size": {"value": 1.12, "_source": {"raw_id": 15, "evidence_text": "1.12µm pixel size"}},
      "aperture": {"value": 2.4, "_source": {"raw_id": 15, "evidence_text": "f/2.4 aperture"}},
      "focal_length": {"value": 67, "_source": {"raw_id": 15, "evidence_text": "67mm (telephoto)"}},
      "fov": null,
      "optical_zoom_capacity": {"value": 3.0, "_source": {"raw_id": 15, "evidence_text": "3x optical zoom"}},
      "digital_zoom_capacity": null,
      "autofocus_type": {"value": "PDAF", "_source": {"raw_id": 15, "evidence_text": "PDAF autofocus"}},
      "is_macro_capable": {"value": false, "_source": {"raw_id": 15, "evidence_text": "Telephoto not macro capable"}},
      "lens_features": null,
      "stabilization": ["OIS"],
      "camera_features": ["Optical Zoom"]
    },
    {
      "lens_type": "Periscope",
      "sensor_model": {"value": "Sony IMX854", "_source": {"raw_id": 15, "evidence_text": "50 MP, f/3.4, 111mm (periscope telephoto), 1/2.52\", 0.7µm"}},
      "sensor_type": {"value": "CMOS", "_source": {"raw_id": 15, "evidence_text": "Sony IMX854 CMOS sensor"}},
      "megapixels": {"value": 50.0, "_source": {"raw_id": 15, "evidence_text": "50 MP periscope telephoto"}},
      "sensor_size_denominator": {"value": 2.52, "_source": {"raw_id": 15, "evidence_text": "1/2.52\" sensor size"}},
      "pixel_size": {"value": 0.7, "_source": {"raw_id": 15, "evidence_text": "0.7µm pixel size"}},
      "aperture": {"value": 3.4, "_source": {"raw_id": 15, "evidence_text": "f/3.4 aperture"}},
      "focal_length": {"value": 111, "_source": {"raw_id": 15, "evidence_text": "111mm (periscope telephoto)"}},
      "fov": null,
      "optical_zoom_capacity": {"value": 5.0, "_source": {"raw_id": 15, "evidence_text": "5x optical zoom periscope"}},
      "digital_zoom_capacity": null,
      "autofocus_type": {"value": "PDAF", "_source": {"raw_id": 15, "evidence_text": "PDAF autofocus"}},
      "is_macro_capable": {"value": false, "_source": {"raw_id": 15, "evidence_text": "Periscope not macro capable"}},
      "lens_features": null,
      "stabilization": ["OIS"],
      "camera_features": ["Optical Zoom", "Super Resolution Zoom"]
    },
    {
      "lens_type": "Front",
      "sensor_model": {"value": "Samsung ISOCELL 3LU", "_source": {"raw_id": 15, "evidence_text": "12 MP, f/2.2, 26mm (wide), 1/2.82\", 0.7µm"}},
      "sensor_type": {"value": "ISOCELL", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL 3LU sensor"}},
      "megapixels": {"value": 12.0, "_source": {"raw_id": 15, "evidence_text": "12 MP front camera"}},
      "sensor_size_denominator": {"value": 2.82, "_source": {"raw_id": 15, "evidence_text": "1/2.82\" sensor size"}},
      "pixel_size": {"value": 0.7, "_source": {"raw_id": 15, "evidence_text": "0.7µm pixel size"}},
      "aperture": {"value": 2.2, "_source": {"raw_id": 15, "evidence_text": "f/2.2 aperture front camera"}},
      "focal_length": {"value": 26, "_source": {"raw_id": 15, "evidence_text": "26mm (wide) focal length"}},
      "fov": {"value": 80, "_source": {"raw_id": 15, "evidence_text": "80° field of view front camera"}},
      "optical_zoom_capacity": null,
      "digital_zoom_capacity": null,
      "autofocus_type": {"value": "Dual Pixel PDAF", "_source": {"raw_id": 15, "evidence_text": "Dual Pixel PDAF on front camera"}},
      "is_macro_capable": {"value": false, "_source": {"raw_id": 15, "evidence_text": "Front camera not macro capable"}},
      "lens_features": null,
      "stabilization": ["EIS"],
      "camera_features": ["Portrait Mode", "Night Mode"]
    }
  ],

  "video_capabilities": {
    "rear_video_resolutions": {"value": "8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps", "_source": {"raw_id": 15, "evidence_text": "8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps"}},
    "front_video_resolutions": {"value": "4K@30/60fps, 1080p@30/60fps", "_source": {"raw_id": 15, "evidence_text": "Front camera: 4K@30/60fps, 1080p@30/60fps"}},
    "slow_motion": {"value": "4K@120fps, 1080p@240fps", "_source": {"raw_id": 15, "evidence_text": "Slow-mo: 4K@120fps, 1080p@240fps"}}
  },

  "os_and_security": {
    "os_name": {"value": "Android 15", "_source": {"raw_id": 12, "evidence_text": "Android 15, One UI 7"}},
    "ui_skin": {"value": "One UI 7", "_source": {"raw_id": 12, "evidence_text": "Android 15, One UI 7"}},
    "os_update_years": {"value": 7, "_source": {"raw_id": 12, "evidence_text": "7 years of OS updates guaranteed"}},
    "security_update_years": {"value": 7, "_source": {"raw_id": 12, "evidence_text": "7 years of security updates guaranteed"}},
    "biometrics": ["In-display Fingerprint (Ultrasonic)", "Face Unlock"],
    "unlock_methods": ["Swipe", "Pattern", "PIN", "Password", "Biometric"],
    "security_features": ["Samsung Knox", "Knox Vault", "Secure Folder"]
  },

  "certifications": {
    "ip_ratings": ["IP68"],
    "sar_head": {"value": 1.26, "_source": {"raw_id": 15, "evidence_text": "SAR head: 1.26 W/kg"}},
    "sar_body": {"value": 0.64, "_source": {"raw_id": 15, "evidence_text": "SAR body: 0.64 W/kg"}},
    "widevine_support": {"value": true, "_source": {"raw_id": 15, "evidence_text": "Widevine DRM: L1"}},
    "widevine_level": {"value": "L1", "_source": {"raw_id": 15, "evidence_text": "Widevine DRM: L1"}},
    "bis_certification": {"value": true, "_source": {"raw_id": 12, "evidence_text": "Officially sold in India with BIS certification"}},
    "other_certifications": null,
    "video_certifications": ["HDR10+ Certified", "Netflix HDR", "Netflix HD"],
    "audio_certifications": ["Dolby Atmos Certified"]
  },

  "ai_capabilities": {
    "ai_system": {"value": "Galaxy AI", "_source": {"raw_id": 12, "evidence_text": "Powered by Galaxy AI"}},
    "processing_type": {"value": "Hybrid", "_source": {"raw_id": 12, "evidence_text": "Galaxy AI features run on-device and via cloud"}},
    "ai_features": [
      "Visual Search", "Live Translation", "Note Taking AI", "AI Writing Assistant",
      "Email Summarization", "Call Summarization", "Smart Reply", "AI Night Mode",
      "AI Zoom Enhancement", "AI Scene Detection", "AI Stabilization",
      "Object Removal", "Background Removal", "Subject Repositioning",
      "Photo Remaster", "Photo Unblur", "AI Photo Enhancement", "Photo Search",
      "AI Color Adaptation", "AI Brightness Optimization", "AI Eye Protection",
      "Screen Content Recognition", "Smart Charging", "Adaptive Battery",
      "App Power Management", "Adaptive Performance", "Thermal Management AI",
      "Resource Management AI", "AI Noise Cancellation", "Audio Eraser",
      "App Prediction", "Smart Search", "Notification Summary",
      "Priority Notifications", "Smart Album Organization"
    ]
  },

  "extra_features": [
    "Desktop Mode", "Wireless Desktop Mode", "Wireless File Sharing",
    "Advanced UI Customization", "Ecosystem Device Integration",
    "Screen Recorder", "One-Handed Mode", "Always-On Now Bar",
    "Modes and Routines", "Bypass Charging"
  ],

  "in_the_box": [
    {
      "item_name": {"value": "Handset", "_source": {"raw_transcript_id": 7, "evidence_text": "you get the Galaxy S25 Ultra handset in the box"}},
      "item_specification": null,
      "quantity": 1
    },
    {
      "item_name": {"value": "Stylus Pen", "_source": {"raw_transcript_id": 7, "evidence_text": "the S Pen is included in the box"}},
      "item_specification": {"value": "S Pen (Non-Bluetooth)", "_source": {"raw_transcript_id": 7, "evidence_text": "the S Pen is included in the box — non-Bluetooth version"}},
      "quantity": 1
    },
    {
      "item_name": {"value": "USB-C to C Cable", "_source": {"raw_transcript_id": 7, "evidence_text": "you do get the USB-C cable in the box"}},
      "item_specification": {"value": "Type-C to Type-C", "_source": {"raw_transcript_id": 7, "evidence_text": "you do get the USB-C cable in the box"}},
      "quantity": 1
    },
    {
      "item_name": {"value": "SIM Ejector Tool", "_source": {"raw_id": 12, "evidence_text": "SIM ejector tool included in package"}},
      "item_specification": null,
      "quantity": 1
    },
    {
      "item_name": {"value": "Quick Start Guide", "_source": {"raw_id": 12, "evidence_text": "Quick Start Guide included"}},
      "item_specification": null,
      "quantity": 1
    },
    {
      "item_name": {"value": "Safety Information", "_source": {"raw_id": 12, "evidence_text": "Safety information booklet included"}},
      "item_specification": null,
      "quantity": 1
    }
  ]
}
```

---

## ═══════════════════════════════════════════════════════════
## PART 3 — FOLDABLE/FLIPPABLE EXAMPLES (Body + Displays)
##
## SINGLE DISPLAY POSITION RULE (v5 — applies to both form factors):
##   Inner screen → display_type: "Inner", display_position: "Primary"
##   Cover screen → display_type: "Cover", display_position: "Secondary"
##
## WHY: "Inner" is always the screen the user primarily interacts with when
## the device is open and in active use, regardless of form factor. A single
## invariant rule prevents downstream indexing bugs in the normaliser, commit
## orchestrator, and admin UI. Eliminates the previous conditional logic that
## assigned Cover=Primary for book-folds and Inner=Primary for clamshells.
## ═══════════════════════════════════════════════════════════

```json
// ── FOLDABLE EXAMPLE (book-fold, e.g. Samsung Galaxy Z Fold 7) ──
// "body": {
//   "length": 158.2,          unfolded (open)
//   "breadth": 132.1,         unfolded (open)
//   "height": 5.6,            unfolded (open)
//   "length_folded": 158.2,   folded (closed)
//   "breadth_folded": 68.1,   folded (closed)
//   "height_folded": 12.1,    folded (closed)
//   "weight": 236.0,
//   "other_features": "Hinge mechanism"
// },
// "displays": [
//   { "display_type": "Inner", "display_position": "Primary",   ... },  ← Inner screen is ALWAYS Primary
//   { "display_type": "Cover", "display_position": "Secondary", ... }   ← Cover screen is ALWAYS Secondary
// ]

// ── FLIPPABLE EXAMPLE (clamshell, e.g. Samsung Galaxy Z Flip 7, Motorola Razr 60 Ultra) ──
// "body": {
//   "length": 171.3,          unfolded (open)
//   "breadth": 74.0,          unfolded (open)
//   "height": 7.1,            unfolded (open)
//   "length_folded": 88.1,    folded (closed)
//   "breadth_folded": 74.0,   folded (closed)
//   "height_folded": 15.3,    folded (closed)
//   "weight": 189.0
// },
// "displays": [
//   { "display_type": "Inner", "display_position": "Primary",   ... },  ← Inner screen is ALWAYS Primary
//   { "display_type": "Cover", "display_position": "Secondary", ... }   ← Cover screen is ALWAYS Secondary
// ]

// NOTE: display_type and display_position are STRUCTURAL FIELDS — no _source tag required.
// The Inner/Cover distinction is a physical fact determined by the device form factor,
// not a value sourced from any document.
```

---

## ═══════════════════════════════════════════════════════════
## PART 4 — CRITICAL EXTRACTION RULES (Invariants)
## ═══════════════════════════════════════════════════════════

```
MANDATORY RULES — never violate these:

1. DERIVED FIELDS — NEVER EXTRACT
   Run C computes these from committed data. Extracting them causes pipeline conflicts:
   • displays[*].ppi              → calculated: sqrt(height²+width²) / size_inch
   • camera_lenses[*].sensor_size_decimal → calculated: 1.0 / sensor_size_denominator

2. LOOKUP MATCHING
   • Always output exact strings from the allowed values listed in the YAML above.
   • Case-sensitive: "LPDDR5X" not "lpddr5x", "Li-Po" not "Li-po".
   • If no match is found: output null, never invent a new string value.
   • Normalisation handles minor variations (spacing, hyphens) — focus on the right value.

3. SENSOR SIZE
   • sensor_size_denominator = the number after "1/" in "1/X inch"
     e.g. "1/1.56 inch" → sensor_size_denominator: 1.56
   • If sensor_size_denominator is null, it must stay null throughout.

4. VARIANT INTEGRITY
   • ram_capacity = physical RAM only. NEVER sum physical + virtual.
   • is_base_variant = true for exactly ONE variant per phone.
   • launch_price = Indian launch price in INR for that specific SKU.

5. APERTURE DIRECTION
   • Lower aperture value = BETTER (wider aperture, more light)
   • f/1.4 is better than f/2.8. Store as 1.4 and 2.8 respectively.
   • When Run C uses aperture for ranking: MIN(aperture) finds the best low-light lens.

6. CHARGER IN BOX — INDIA CRITICAL
   • Must reflect the INDIA retail unit. International reviewer "no charger" ≠ India unit.
   • Up to 3 transcripts provided — if any India reviewer confirms charger included, that wins.
     Record the raw_transcript_id of the confirming reviewer in _source.
   • If not explicitly stated by any transcript: false for Samsung/Apple flagships; true for
     Chinese brands (Xiaomi, Oppo, Vivo, OnePlus, iQOO, Realme). Flag uncertain if weak evidence.

7. NAVIC — INDIA PRIORITY
   • Always check all sources explicitly for NavIC (Navigation with Indian Constellation).
   • NavIC is a high-priority filter for this platform. Absence from aggregators ≠ absence from phone.

8. SAR VALUES — INDIA STANDARD
   • India uses 0mm separation standard (tec.fptc.gov.in).
   • GSMArena reports EU values (10mm separation) — these are NOT the correct India values.
   • Explicitly verify from Indian sources. If only EU values available, note in extraction.

9. USB SPEED VS CONNECTOR
   • Type-C connector ≠ USB 3.x speed. Most budget phones use USB 2.0 over Type-C.
   • Verify usb_standard from the data transfer rate explicitly stated in specs.

10. BOOLEAN INFERENCE FORBIDDEN
    • Do NOT set pd_support from "USB Type-C" alone.
    • Do NOT set vo5g from "5G phone" alone — requires explicit VoNR/Vo5G statement.
    • Do NOT infer wireless_charging from "Qi" branding without explicit charging statement.
    • Only set booleans when the source explicitly confirms the feature.

11. NULL VS OMIT
    • Use null explicitly for missing fields in every section.
    • Never omit a key entirely from the JSON output.

12. JUNCTION TABLE ARRAYS
    • For arrays (display_features, audio_codecs, bands_5g, etc.):
      output an empty array [] if none found, not null.
    • Junction arrays are PLAIN ARRAYS — no _source tag or value/source wrapper.

13. VARIANT DEDUPLICATION
    • Each unique (ram_capacity + ram_type + storage_capacity + storage_type) must appear
      exactly once. Do not output duplicate variant objects.

14. DISPLAY FOLDABLE RULE — SINGLE INVARIANT (v5)
    • Foldable and flippable phones must have exactly 2 display objects.
    • NEVER average specs across screens of a foldable.
    • Single rule applies to ALL foldable/flippable types (book-fold AND clamshell):
        Inner → display_position: "Primary"
        Cover → display_position: "Secondary"
    • display_type stays as the physical descriptor ("Inner", "Cover").
    • display_position is a STRUCTURAL FIELD — no _source tag required.

15. SECURITY FEATURES — SAMSUNG NOTE
    • For Samsung phones: "App Lock" → maps to "Secure Folder" (App Lock lives inside Secure Folder).
    • Do NOT add "App Lock" as a standalone entry for Samsung.

16. CAMERA FEATURES — CANONICAL NAMES
    • Use the canonical standardised names from lookup_camera_features, not brand terms.
    • "Nightography" → "Night Mode", "Single Take" → "Single Take" (it is a canonical name).
    • Use the feature_name column values verbatim.

17. EVIDENCE TEXT — EXACT VERBATIM COPY
    • evidence_text in _source MUST be copied verbatim from the input source document.
    • Do NOT paraphrase, summarise, shorten, or rephrase.
    • The text must be a literal substring of the assembled source input.
    • The backend will run str.find(evidence_text, source_string) to compute character
      offsets for the admin UI click-to-highlight feature. Any modification to the text
      will cause str.find() to return -1, disabling click-to-highlight for that field.
    • If you cannot identify the exact source sentence, omit the _source tag entirely
      rather than inventing or paraphrasing evidence.

18. STRUCTURAL FIELDS — NO _SOURCE REQUIRED
    • The following fields describe extraction structure, not sourced spec values.
      Do NOT wrap them in {"value": ..., "_source": {...}}. Output plain values:
        display_type, display_position, lens_type, is_base_variant
    • All junction table arrays are also plain arrays without _source wrappers.
```
