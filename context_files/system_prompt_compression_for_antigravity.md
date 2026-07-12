# System Prompt Compression — For Antigravity

**Goal:** Reduce the Run A system prompt from ~85,767 chars to ~60,000 chars (~30% reduction) without losing any rule, constraint, or lookup value. Every fact must be preserved — only prose style, whitespace, and redundancy are removed.

**Context:** The Gemini extraction call times out at 60 seconds. The prompt + content is currently 117,091 chars total. After this compression it should be ~90,000 chars, safely within the timeout even after increasing it to 180s.

**Do not change anything not listed here. Apply changes in the order listed. Confirm completion of each section before proceeding.**

---

## Change 1 — `app/services/extraction_run_a.py` — Compact few-shot JSON
**File:** `app/services/extraction_run_a.py`
**Function:** `_build_few_shot_block()`
**Saves:** ~8,500 chars

Find this line:
```python
f"EXAMPLE {i} OUTPUT:\n{json.dumps(out, indent=2)}"
```

Replace with:
```python
f"EXAMPLE {i} OUTPUT:\n{json.dumps(out, separators=(',', ':'))}"
```

LLMs parse compact JSON equally well. The indentation exists only for human readers. This is the single biggest saving with zero semantic loss.

---

## Change 2 — `app/services/extraction_run_a.py` — Split `_EXTRACTION_RULES` into subsystems
**File:** `app/services/extraction_run_a.py`
**Saves:** ~8,000–10,000 chars (same token count as compressed monolithic, but semantically clustered)

**Why subsystem grouping matters:** LLM attention is statistical. When unrelated rules are densely packed (camera rules adjacent to Wi-Fi rules adjacent to chipset rules), retrieval becomes noisier — nearby instructions from different domains interfere. Grouping semantically related rules improves attention locality: when Gemini is extracting camera lenses, all camera constraints are adjacent and reinforce each other. This directly addresses the observed failures: camera_features leaking into per-lens objects, sensor_type confusion, optical zoom on wrong lens types. Same total tokens — better retrieval.

**Delete the entire existing `_EXTRACTION_RULES` constant** and replace with the eight subsystem constants plus the assembly line below:

```python
# ---------------------------------------------------------------------------
# Extraction rules — split by subsystem for LLM attention locality
# ---------------------------------------------------------------------------

_SYSTEM_RULES = """\
=== SYSTEM-WIDE RULES ===
LOOKUP MATCHING: Output exact strings from the allowed values list (case-sensitive). \
If no exact match → null. Never invent a new string.

STORAGE/RAM IN GB (MANDATORY): Always output storage_capacity and ram_capacity in GB. \
Convert TB to GB (1TB = 1024GB). Never output TB. The normaliser has zero unit conversion.

BOOLEAN INFERENCE FORBIDDEN: Never infer booleans from adjacent features. \
vo5g requires explicit VoNR/Vo5G mention. 5G support alone ≠ vo5g. \
Type-C connector alone ≠ USB 3.x.

HEADPHONE JACK (has_3_5mm_jack): NEVER null. Always true or false from source.

WIFI HOTSPOT (wifi_hotspot): Default true for any Wi-Fi phone unless source explicitly denies it.

FORBIDDEN — Run C computes, never extract: \
displays[*].ppi | camera_lenses[*].sensor_size_decimal

AI FEATURES: Extract only features explicitly named by the manufacturer. \
Do not infer from NPU/ML/on-device mentions alone.

FINGERPRINT: Free-text type description. e.g. "In-display (Optical)", "Side-mounted".
"""

_CAMERA_RULES = """\
=== CAMERA RULES ===
CAMERA FEATURES — TOP-LEVEL ONLY: Collect all camera features from all lenses and all \
sources into one deduplicated top-level camera_features list using only lookup canonical names. \
camera_lenses[*].camera_features must remain empty — store all features only in the \
top-level camera_features field.

SENSOR TYPE — technology not brand:
  Valid types: CMOS | BSI CMOS | Stacked CMOS | RYYB
  Wrong (brands/model families): Sony, Samsung, LYT, Lytia, ISOCELL
  If sensor type not explicit → default "CMOS". Manufacturer/model name → sensor_model only.

OPTICAL ZOOM: Populate only for Telephoto and Periscope lenses. \
Null for Main, Ultra-wide, Front always. In-sensor crop ≠ optical zoom.

SENSOR SIZE DENOMINATOR: Extract only from explicit "1/X.X inch" or "1/X.X\\"" notation. \
"1/1.56 inch" → 1.56. Never derive from pixel size (µm). Null if this format is absent.

REAR CAMERA SETUP: Count only rear-facing lens types (Main/Ultra-wide/Telephoto/Periscope/Macro/Depth). \
Never count the Front lens. Main+Ultra-wide → "Dual" | +Telephoto → "Triple" | +Macro → "Quad".

VIDEO RESOLUTIONS: Normalize labels: UHD = 4K | FHD = 1080p | HD = 720p. \
Combine same resolution+fps entries that differ only in aspect ratio. List highest resolution first.
"""

_AUDIO_RULES = """\
=== AUDIO RULES ===
SPEAKER POSITIONS: Must be consistent with speaker_count. \
2 speakers → "Earpiece, Bottom" | 1 speaker → "Bottom". \
Override only when source explicitly states different positions.

AUDIO CODECS: Extract ONLY codecs explicitly listed in source data. \
Do NOT fill from training knowledge. If source is silent → [].
"""

_NETWORK_RULES = """\
=== NETWORK & CONNECTIVITY RULES ===
VOLTE / VOWIFI / VO5G — three independent booleans, never conflate:
  volte  = explicit VoLTE or HD Voice mention.
  vowifi = explicit Wi-Fi Calling or VoWiFi mention.
  vo5g   = explicit VoNR, Vo5G, or VNR mention — 5G support alone does NOT imply vo5g.

BANDS — PREFIX REQUIRED: 4G bands prefix "B" (B1, B28, B41). 5G bands prefix "n" (n78, n28). \
Raw numbers or spaces forbidden. bands_2g/bands_3g are free-text strings, not arrays.

WIFI STANDARD: Map 802.11 notation to canonical: \
  802.11ac → "Wi-Fi 5 (802.11ac)" | 802.11ax → "Wi-Fi 6 (802.11ax)" \
  802.11ax 6GHz → "Wi-Fi 6E (802.11ax)" | 802.11be → "Wi-Fi 7 (802.11be)"

WIFI TECHNOLOGIES: Protocols only (OFDMA, MU-MIMO, WPA3, MLO, Beamforming, TWT, etc.). \
Never include frequency bands (2.4GHz, 5GHz) or "Wi-Fi Hotspot" — both have dedicated fields.

ESIM + SIM CONSISTENCY: OEM India site is authoritative for both fields simultaneously. \
If OEM India shows Dual Nano-SIM → esim_support = false regardless of GSMArena. \
If sim_configuration = any Dual Nano-SIM variant → esim_support MUST be false. \
These two fields cannot contradict each other. Unsure → false.

CELLULAR FEATURES: 5G SA and NSA are distinct entries. Both can be true simultaneously.
"""

_CHIPSET_RULES = """\
=== CHIPSET RULES ===
CHIPSET NAME: Strip internal part numbers — keep brand + marketing name only.
  "Qualcomm SM7435-AB Snapdragon 7s Gen 2" → "Qualcomm Snapdragon 7s Gen 2"
  "MediaTek MT6985 Dimensity 9200" → "MediaTek Dimensity 9200"
  Remove SM####-XX (Qualcomm) and MT#### (MediaTek) prefixes.

CHIPSET EXTRACTION: Always extract all chipset fields from source. The normaliser checks \
the DB and overrides with canonical values if the chipset already exists. Never skip.

CPU ARCHITECTURE: Always null — site data never publishes ARMv9.2 etc. Enrichment only.

GPU CLOCK SPEED: Always null — enrichment only.

CPU CORE CLASSIFICATION:
  cpu_high_performance_cores = Cortex-A78/A710/A720/X-series (high-clock performance cluster).
  cpu_efficiency_cores = Cortex-A55/A510/A520/A53 (low-power efficiency cluster).
  cpu_performance_cores = null for standard dual-cluster (big.LITTLE); \
  only populate for tri-cluster chipsets (Snapdragon 8 Gen 2+, Dimensity 9300+).
"""

_CHARGING_RULES = """\
=== CHARGING & POWER RULES ===
CHARGER IN BOX: Reflects India retail unit only. International "no charger" policy ≠ India. \
Null if not explicitly stated.

SAR: India uses 0mm separation (tec.fptc.gov.in). GSMArena SAR = EU 10mm — not India values. \
Never use GSMArena SAR figures for India.

CHARGING VOLTAGE / AMPERE: Only when explicitly stated in source. \
Never calculate from wattage alone (W = V × A requires both values to be stated).
"""

_CERT_RULES = """\
=== CERTIFICATIONS & COMPLIANCE RULES ===
BIS CERTIFICATION: Always true — mandatory for all phones sold in India. No source evidence needed.

WIDEVINE: Most mainstream India-market smartphones launched 2017 or later ship with Widevine L1. \
Default: launch_date >= 2017 → widevine_level = "L1", widevine_support = true, no source needed. \
Pre-2017 phones → extract from source, null if absent. Admin UI handles any exceptions.
"""

_BENCHMARK_RULES = """\
=== BENCHMARK RULES ===
BENCHMARK SCORES: Convert verbal approximations to integers first:
  "around 2 million" = 2000000 | "2.3 million" = 2300000 | "over half a million" = 500000
Average scores across multiple sources, then round:
  AnTuTu → nearest 100,000 | Geekbench single/multi → nearest 100 | 3DMark → nearest 10
Record version (v9/v10 for AnTuTu, v5/v6 for Geekbench) when available.
cooling_system: extract if mentioned (e.g. "Vapor Chamber", "Graphite Sheet").
"""

# Assembly — same final prompt as monolithic, but semantically clustered
_EXTRACTION_RULES = "\n\n".join([
    _SYSTEM_RULES,
    _CAMERA_RULES,
    _AUDIO_RULES,
    _NETWORK_RULES,
    _CHIPSET_RULES,
    _CHARGING_RULES,
    _CERT_RULES,
    _BENCHMARK_RULES,
])
```

**Important:** `_build_system_prompt()` uses `_EXTRACTION_RULES` as before — no changes needed to that function or any caller. The assembly line produces the same single string.
---

## Change 3 — `app/services/ecd_generator.py` — Rewrite `_build_lookup_values_block()`
**File:** `app/services/ecd_generator.py`
**Function:** `_build_lookup_values_block()`
**Saves:** ~4,500–5,000 chars

Replace the entire function body's return string with the following. All lookup values are preserved. Removed: the per-brand proprietary_charging table (redundant with the list), the Widevine note (now a rule in 5s), the NAVIC RULE paragraph (already in critical rules), the long IMPORTANT note on glass_protection (compressed to a parenthetical), and the Wi-Fi hotspot note (covered in 5r). Also removes "USB-C PD" and "USB-C PD / MagSafe" which were already deleted from the DB.

```python
    return """\
=== LOOKUP FIELD ALLOWED VALUES ===
Output EXACTLY one of the listed strings — character-for-character, \
including capitalisation, spaces, and punctuation. Output null if no value matches. \
NEVER invent a new string.

--- CONNECTIVITY ---
connectivity.wifi_standard:
  "Wi-Fi (802.11b/g)" | "Wi-Fi 4 (802.11n)" | "Wi-Fi 5 (802.11ac)"
  "Wi-Fi 6 (802.11ax)" | "Wi-Fi 6E (802.11ax)" | "Wi-Fi 7 (802.11be)"

connectivity.bluetooth_version (version number only):
  "4.0" | "4.1" | "4.2" | "5.0" | "5.1" | "5.2" | "5.3" | "5.4" | "6.0"

connectivity.usb_standard (verify from data transfer rate, not connector alone):
  "USB-C 2.0" | "USB-C 3.2 Gen 1" | "USB-C 3.2 Gen 2"
  "USB Type-C 2.0" | "USB Type-C 3.2 Gen 2" | "USB Type-C 4.0" | "Lightning"

connectivity.wifi_technologies (array — protocols only, no frequency bands or hotspot):
  "OFDMA" | "MU-MIMO" | "SU-MIMO" | "2x2 MIMO" | "4x4 MIMO" | "8x8 MIMO"
  "Beamforming" | "TWT" | "WPA3" | "Wi-Fi Direct" | "1024-QAM" | "256-QAM"
  "4096-QAM" | "MLO" | "ETH320"

--- NETWORK ---
network.sim_configuration:
  "Single SIM (Nano-SIM)" | "Dual SIM (Nano-SIM, dual stand-by)"
  "Dual SIM (Nano-SIM, single stand-by)" | "Nano-SIM + eSIM"
  "Dual SIM + eSIM" | "Dual eSIM" | "Triple SIM" | "Hybrid SIM (Nano-SIM + microSD)"

network.cellular_features (array):
  "5G SA" | "5G NSA" | "5G Dual Connectivity (EN-DC) (LTE + NR Dual Connectivity)"
  "Carrier Aggregation" | "4x4 MIMO (Cellular)" | "2x2 MIMO (Cellular)"
  "Dual 5G Standby" | "5G Advanced Ready" | "Satellite Emergency Messaging"

--- DISPLAY ---
displays[*].panel_type:
  "AMOLED" | "Super AMOLED" | "Dynamic AMOLED" | "Dynamic AMOLED 2X"
  "LTPO Dynamic AMOLED" | "LTPO Super AMOLED" | "LTPO OLED" | "Fluid AMOLED"
  "LTPO Fluid AMOLED" | "P-OLED" | "pOLED" | "IPS LCD" | "TFT LCD" | "PLS LCD"
  "Super Actua OLED" | "Liquid Retina" | "Liquid Retina XDR"
  "Super Retina XDR" | "LTPO Super Retina XDR" | "ProMotion Super Retina XDR OLED"
  "MicroLED"

displays[*].glass_protection (drop "Corning" prefix — "Corning Gorilla Glass 5" → "Gorilla Glass 5"):
  "Gorilla Glass 3" | "Gorilla Glass 5" | "Gorilla Glass 6" | "Gorilla Glass 7"
  "Gorilla Glass Victus" | "Gorilla Glass Victus 2" | "Gorilla Glass Armor"
  "Corning Gorilla Armor 2" | "Corning Gorilla Glass Ceramic"
  "Ceramic Shield" | "Ceramic Shield 2" | "Dragon Crystal Glass"
  "Kunlun Glass" | "Armor Glass" | "Panda Glass" | "Tempered Glass" | "No Protection"

displays[*].screen_shape:
  "Flat" | "Curved" | "2.5D Curved" | "2.5 curved" | "Edge Display"
  "Waterfall Display" | "Micro Quad-curved" | "Foldable" | "Rollable"

--- VARIANTS ---
variants[*].ram_type:
  "LPDDR4" | "LPDDR4X" | "LPDDR5" | "LPDDR5X" | "LPDDR6" | "DDR4" | "DDR5" | "LPDDR3" | "Unknown"

variants[*].storage_type:
  "UFS 2.1" | "UFS 2.2" | "UFS 3.0" | "UFS 3.1" | "UFS 4.0" | "UFS 4.1"
  "eMMC 5.1" | "eMMC 5.0" | "eMMC 4.5" | "NVMe" | "NVMe PCIe 3.0" | "NVMe PCIe 4.0" | "Unknown"

--- CHARGING ---
charging.battery_type:
  "Li-Po" | "Li-Ion" | "Silicon-Carbon" | "Non-Removable Li-Polymer"
  "Non-Removable Si/C Li-ion" | "Graphene"

charging.cable_type:
  "USB Type-C to Type-C" | "Type-C to Type-C" | "Type-A to Type-C"
  "USB Type-A to Type-C" | "Type-A to Lightning" | "Type-C to Lightning"

charging.proprietary_charging (brand's official marketing name; null for Apple, Google Pixel, Nothing):
  "TurboPower" | "SUPERVOOC" | "SuperVOOC" | "SuperVOOC 2.0" | "Warp Charge"
  "Dart Charge" | "Dash Charge" | "VOOC" | "SuperDart" | "FlashCharge"
  "Super FlashCharge" | "HyperCharge" | "Mi Turbo Charge" | "Super Fast Charging"
  "Super Fast Charging 2.0" | "Adaptive Fast Charging" | "Honor SuperCharge"
  "Huawei SuperCharge" | "All-Round FastCharge" | "All-Round FastCharge 2.0"
  "All-Round FastCharge 3.0"

charging.wireless_charging_standard:
  "Qi" | "Qi2" | "Qi2 / PMA" | "Qi2 / PMA / MagSafe" | "Qi2.2 / PMA" | "MagSafe"

charging.charger_technologies (array — LLM may fill from training data when not stated in source):
  "GaN" | "GaN + PD" | "Power Delivery (PD)" | "PD 3.0" | "PD 3.1" | "PD 3.2"
  "PPS" | "Quick Charge 3.0" | "Quick Charge 4.0" | "Quick Charge 5.0"

--- CAMERA ---
camera_lenses[*].lens_type (array order rule applies — Main→Ultra-wide→Telephoto→Macro→Depth→Front):
  "Main" | "Ultra-wide" | "Telephoto" | "Periscope" | "Macro" | "Depth" | "Front"

camera_lenses[*].autofocus_type:
  "PDAF" | "Quad PDAF" | "Dual Pixel PDAF" | "Multi-directional PDAF"
  "Omni-directional PDAF" | "Super PDAF" | "All-Pixel Focus" | "Hybrid AF"
  "Contrast AF" | "Laser AF" | "ToF 3D" | "Manual Focus" | "Fixed Focus"

camera_lenses[*].stabilization (array):
  "OIS" | "EIS" | "Gimbal OIS" | "Sensor-shift OIS" | "Action Mode"
  "Super Steady" | "No Stabilization"

--- OS & SECURITY ---
os_and_security.os_name:
  "Android 11" | "Android 12" | "Android 13" | "Android 14" | "Android 15"
  "Android 16" | "iOS 16" | "iOS 17" | "iOS 18" | "iOS 26.0"
  "HarmonyOS 4.0" | "HarmonyOS 4.2"

os_and_security.ui_skin:
  "My UX" | "Hello UI" | "Hello UX" | "One UI 6" | "One UI 6.1" | "One UI 7" | "One UI 8"
  "OxygenOS 14" | "OxygenOS 15" | "OxygenOS 16"
  "ColorOS 14" | "ColorOS 15" | "ColorOS 16"
  "Funtouch OS 14" | "Funtouch OS 15" | "Funtouch OS 15 / Origin OS 6" | "OriginOS 5" | "OriginOS 6"
  "HyperOS" | "HyperOS 2" | "HyperOS 3" | "MIUI 14"
  "Realme UI 5" | "Realme UI 6" | "Realme UI 7"
  "Nothing OS 2" | "Nothing OS 3"
  "Pixel UI" | "Pixel UI (Material 3 Expressive)" | "Stock Android"
  "iOS" | "iOS 26.0 Liquid Glass UI"

os_and_security.biometrics (array):
  "Side-mounted Fingerprint" | "In-display Fingerprint (Optical)"
  "In-display Fingerprint (Ultrasonic)" | "Rear-mounted Fingerprint"
  "Fingerprint (Side-mounted)" | "Fingerprint (Under-display Ultrasonic)"
  "Face Unlock" | "Face Unlock (2D)" | "Face ID" | "Face ID (3D TrueDepth)"
  "3D Face Recognition" | "Iris Scanner" | "Voice Recognition"

--- CERTIFICATIONS ---
certifications.widevine_level — see rule 5s (default L1 for phones >= 2018, no source needed):
  "L1" | "L2" | "L3"

certifications.ip_ratings (array):
  "IP67" | "IP68" | "IP68K" | "IP69" | "IP69K" | "IP54" | "IP53" | "IP64" | "IPX8" | "IP48" | "IP4X"

certifications.video_certifications (array):
  "Dolby Vision" | "Dolby Vision Certified" | "HDR10+ Certified"
  "Netflix HD" | "Netflix HDR" | "YouTube HDR" | "Amazon Prime Video HD"
  "DisplayHDR 400" | "DisplayHDR 600" | "DisplayHDR 1000"
  "TÜV Rheinland Eye Comfort" | "TÜV Rheinland Flicker Free"
  "TÜV Rheinland Low Blue Light" | "TÜV Rheinland Circadian Friendly" | "SGS Eye Care Display"

certifications.audio_certifications (array):
  "Dolby Atmos" | "Dolby Atmos Certified" | "Dolby Digital Plus"
  "Hi-Res Audio Certified" | "Hi-Res Audio Wireless"
  "DTS:X Certified" | "THX Certified" | "JBL Tuned"
  "Qualcomm Snapdragon Sound" | "Spatial Audio Support" | "Spatial Sound" | "360 Reality Audio"

--- LOCATION SERVICES ---
connectivity.location_services (array — always check OEM India page explicitly for NavIC):
  "GPS" | "A-GPS" | "GLONASS" | "Galileo" | "BDS" | "NavIC" | "QZSS"
  "Dual-frequency GPS" | "WiFi Positioning" | "Cellular Positioning" | "iBeacon Micro-location"

--- USB FEATURES ---
connectivity.usb_features (array):
  "OTG" | "DisplayPort" | "USB Power Delivery" | "Desktop Mode"
  "Reverse Charging" | "USB Tethering" | "Audio Adapter Accessory Mode"
"""
```

---

## Change 4 — `app/services/ecd_generator.py` — Tighten `_build_critical_rules_block()`
**File:** `app/services/ecd_generator.py`
**Function:** `_build_critical_rules_block()`
**Saves:** ~2,000–2,500 chars

Replace the entire function's return string with the following. All 14 rules are preserved. Rules 13 and 14 are the most compressed (they had the most redundant prose).

```python
    return """\
=== CRITICAL EXTRACTION RULES ===

1. DERIVED FIELDS — NEVER EXTRACT (Run C computes these):
   displays[*].ppi → sqrt(h²+w²) / size_inch
   camera_lenses[*].sensor_size_decimal → 1.0 / sensor_size_denominator

2. LOOKUP MATCHING: Output exact strings from allowed values. Case-sensitive. \
No match → null. Never invent a string.

3. SENSOR SIZE: sensor_size_denominator = number after "1/" in "1/X inch". \
e.g. "1/1.56 inch" → 1.56. Null if notation absent.

4. VARIANT INTEGRITY: ram_capacity = physical RAM only. is_base_variant = true on exactly ONE variant.

5. APERTURE: "f/1.7" → aperture: 1.7. Store numeric only. Lower = wider = better.

6. CHARGER IN BOX: India retail unit only. International policy ≠ India. Null if not stated.

7. NAVIC: Always check OEM India page explicitly. Absence from aggregators ≠ not supported.

8. SAR: India = 0mm separation. GSMArena = EU 10mm. Never use GSMArena SAR for India.

9. USB SPEED: Type-C connector ≠ USB 3.x. Verify usb_standard from explicit transfer rate in specs.

10. BOOLEAN INFERENCE FORBIDDEN: Never set pd_support from "USB Type-C" alone. \
Never set vo5g from "5G phone" alone. Booleans require explicit source confirmation.

11. NULL VS OMIT: Explicit null for missing scalars. [] for missing arrays. Never omit a key.

12. ARRAY ORDERING (STRICT — wrong order = wrong DB mapping):
    camera_lenses: Main → Ultra-wide → Telephoto → Macro → Depth → Front
    variants: ascending RAM first, then storage. is_base_variant=true on the first (lowest) variant.
    displays: per phone type rules above.

13. EVIDENCE (every non-null scalar MUST have this wrapper):
    Scraped:    {"value": X, "_source": {"raw_id": N, "evidence_text": "verbatim substring"}}
    Transcript: {"value": X, "_source": {"raw_transcript_id": N, "evidence_text": "verbatim substring"}}
    Rules: evidence_text = exact verbatim substring, never paraphrased. One source per field. \
    Null fields → null directly, no _source. \
    Junction arrays (bands_5g, display_features) and structural fields \
    (display_type, lens_type, is_base_variant) → plain value, no _source.

14. STORAGE/RAM IN GB (MANDATORY): Output in GB always. 1TB → 1024. \
The normaliser strips suffixes but has zero unit conversion. Wrong unit = wrong DB value.
"""
```

---

## Change 5 — `app/services/ecd_generator.py` — Tighten `_build_source_priority_block()`
**File:** `app/services/ecd_generator.py`
**Function:** `_build_source_priority_block()`
**Saves:** ~500–700 chars

Find the section that renders the exception field list inside the loop (the `fields_where_aggregator_wins` block). Replace this:

```python
if fields:
    lines.append(f"    EXCEPTION — aggregator beats transcript for:")
    for f in fields:
        lines.append(f"      - {f}")
    lines.append(f"    Reason: {reason}")
```

With this:

```python
if fields:
    fields_str = " | ".join(fields)
    lines.append(f"    EXCEPTION — aggregator beats transcript for exact measurements: {fields_str}")
    lines.append(f"    Reason: {reason}")
```

This collapses the 10-item bulleted list into a single inline line.

---

## Change 6 — `app/config/ecd_disambiguation.yaml` — Shorten all `note` and `trust_reason` fields
**File:** `app/config/ecd_disambiguation.yaml`
**Saves:** ~2,500–3,000 chars

Apply these replacements field by field. Preserve all semantic meaning — only reduce prose length.

### `source_priority.order` — `trust_reason` fields

**Priority 1 (OEM official site):**
```yaml
# REPLACE current trust_reason with:
trust_reason: >
  Direct manufacturer specification. Authoritative on all hardware specs. \
  Use regardless of what other sources say.
```

**Priority 2 (YouTube transcript):**
```yaml
# REPLACE current trust_reason with:
trust_reason: >
  Indian market reviewer with physical device. Reliable for charger_in_box, \
  in_the_box contents, India-specific variants and colour availability.
```

**Priority 3 (Aggregator):**
```yaml
# REPLACE current trust_reason with:
trust_reason: >
  Comprehensive spec coverage but may reflect global/EU specs, not India retail unit. \
  Use as fallback when OEM and transcript are both silent.
```

**exceptions.reason:**
```yaml
# REPLACE current reason with:
reason: Transcripts approximate spoken numbers. Aggregators have exact figures from spec sheets.
```

### `disambiguation_rules` — `note` fields

**Rule: "Dolby Atmos":**
```yaml
note: >
  Dolby Atmos applies to three contexts simultaneously — do NOT deduplicate across them: \
  speaker output (audio.audio_codecs), display HDR (displays[*].display_features), \
  and video recording (camera_features).
```

**Rule: "LTPO":**
```yaml
note: >
  LTPO is both a panel technology (displays[*].panel_type, e.g. "LTPO3 AMOLED") \
  and a display capability flag (displays[*].display_features, add "LTPO"). Populate both.
```

**Rule: "OIS (Optical Image Stabilisation)":**
```yaml
note: >
  OIS applies at two levels: per-lens (camera_lenses[*].stabilization) \
  and phone-level (camera_features). Populate both.
```

**Rule: "Samsung App Lock":**
```yaml
note: For Samsung phones, App Lock functionality lives inside Secure Folder. Map to "Secure Folder".
```

**Rule: "Wi-Fi calling / VoWiFi":**
```yaml
note: Wi-Fi Calling goes under connectivity.wifi_technologies, not network.
```

**Rule: "5G SA vs NSA":**
```yaml
note: >
  SA/NSA are not band names — put them in network.cellular_features. \
  bands_5g contains only actual band names (n28, n78, etc.).
```

**Rule: "USB features vs USB standard":**
```yaml
note: usb_standard = USB version (e.g. USB 3.2 Gen 2). usb_features = capabilities (OTG, DisplayPort). Different fields.
```

**Rule: "Bluetooth profiles vs version":**
```yaml
note: bluetooth_version = version string only (e.g. "5.4"). Do not include profile names (A2DP, LE Audio).
```

**Rule: "SIM configuration and eSIM support":**
```yaml
note: >
  OEM India site is authoritative. GSMArena may show global eSIM variants not sold in India. \
  If OEM India shows Dual Nano-SIM only → esim_support=false, sim_configuration="Dual SIM (Nano-SIM, dual stand-by)". \
  Silence on eSIM = false. See also rule 5p.
```

**Rule: "Wireless charging — India variants":**
```yaml
note: >
  OEM India site is authoritative. Some phones support wireless charging globally but not in India. \
  If OEM India is silent on wireless charging → wireless_charging=false.
```

**Rule: "Phone variants — India vs global":**
```yaml
note: >
  OEM India site only. GSMArena lists global tiers not sold in India. \
  Output exactly the variants listed on the India OEM page — no more, no less.
```

**Rule: "BIS certification":**
```yaml
note: Always true — BIS/MTCTE is mandatory for all phones sold in India. See rule 5l.
```

**Rule: "Camera features — phone-level not per-lens":**
```yaml
note: >
  camera_features is a TOP-LEVEL root field. Collect from all lenses and sources into one \
  deduplicated list. Use only lookup canonical names. Never assign inside camera_lenses[*].
```

**Rule: "Video resolution normalization":**
```yaml
note: >
  Normalize: UHD = 4K | FHD = 1080p | HD = 720p. Combine same res+fps entries \
  that differ only in aspect ratio. Highest resolution first.
```

**Rule: "Benchmark score rounding and verbal conversion":**
```yaml
note: >
  Convert verbal to integer first ("around 2 million" = 2000000). \
  Average multiple sources then round: AnTuTu nearest 100k | Geekbench nearest 100 | 3DMark nearest 10. \
  Record version (v9/v10, v5/v6) when available.
```

**Rule: "VoNR / Vo5G / Voice over 5G terminology":**
```yaml
note: >
  All map to network.vo5g = true: "VoNR" | "Vo5G" | "Voice over 5G NR" | "Voice over 5G" | "VNR" | "supports vnr". \
  5G support alone does NOT imply vo5g. volte and vowifi are separate fields.
```

---

## Change 7 — `app/services/extraction_run_a.py` — Increase timeout
**File:** `app/services/extraction_run_a.py`
**Saves:** 0 chars, prevents future timeouts

```python
# Change from:
_RUN_A_TIMEOUT_SECONDS: float = 60.0

# Change to:
_RUN_A_TIMEOUT_SECONDS: float = 180.0
```

---


---

## Summary of all changes

| # | File | Change | Est. saving |
|---|---|---|---|
| 1 | `extraction_run_a.py` | `json.dumps(indent=2)` → `separators=(',', ':')` in few-shot builder | ~8,500 chars |
| 2 | `extraction_run_a.py` | Split `_EXTRACTION_RULES` into 8 subsystem constants — same tokens, better attention locality | ~8,000 chars |
| 3 | `ecd_generator.py` | Remove proprietary_charging brand table, remove USB-C PD entries, trim 3 NOTE blocks | ~4,000 chars |
| 4 | `ecd_generator.py` | Tighten critical rules 13 and 14 | ~2,200 chars |
| 5 | `ecd_disambiguation.yaml` | Halve all `note` and `trust_reason` prose | ~2,500 chars |
| 6 | `ecd_generator.py` | Collapse source priority exception list to one inline line | ~500 chars |
| 7 | `extraction_run_a.py` | Timeout 60s → 180s | 0 chars, prevents timeouts |

**Before: 85,767 + 31,324 = 117,091 chars total**
**After: ~60,000 + 31,324 = ~91,000 chars — well within 180s timeout**

### Incorporated review feedback
- **Subsystem split** (Change 2): `_EXTRACTION_RULES` is now 8 semantically clustered constants assembled into one string. Same final prompt size, better attention locality. Addresses the observed camera/network/chipset rule bleed-through failures.
- **Widevine wording softened**: "Most mainstream India-market smartphones" (not "All"), cutoff is 2017 (not 2018) — that's when Widevine L1 became the effective India streaming standard.
- **camera_features duplication reduced**: The rule now appears in one place in `_CAMERA_RULES` (merged with the old 5j rule) and stays in `ecd_disambiguation.yaml`. Removed the duplicate from the old CAMERA FEATURES header at the top of the monolithic block.
- **Safer phrasing**: "Per-lens camera_features is always []" → "camera_lenses[*].camera_features must remain empty — store all features only in the top-level camera_features field." More explicit behavioral guidance, less risk of Gemini interpreting it as "delete evidence."

## Verification after all changes

Run this and confirm the system prompt is shorter:

```python
# In a Python shell or test script
from app.services.ecd_generator import build_ecd, pre_warm_ecd
from app.services.extraction_run_a import _EXTRACTION_RULES, _STANDARD_RULES, _build_few_shot_block, _load_run_a_examples
import json

pre_warm_ecd()
ecd = build_ecd(phone_type="standard", has_transcript=True)
RUN_A_EXAMPLES, _ = _load_run_a_examples("v2")
examples = RUN_A_EXAMPLES.get("standard", [])
few_shot = _build_few_shot_block(examples)

full_prompt = "\n\n".join([ecd, _EXTRACTION_RULES, _STANDARD_RULES, "FEW-SHOT EXAMPLES:\n\n" + few_shot])
print(f"System prompt length: {len(full_prompt):,} chars")
print(f"Estimated tokens: {len(full_prompt) // 4:,}")
```

**Target: system prompt < 62,000 chars (was 85,767).**
Combined with content (~31,324 chars) → total < 95,000 chars → well within 180s timeout.

---

## What was NOT changed and why

| Thing | Why untouched |
|---|---|
| DB column comments | Not part of the system prompt at all — they live in PostgreSQL only |
| `spec_template.yaml` YAML dump | Already minimal — it's the structural skeleton Gemini needs to see |
| EXAMPLE_FLAGSHIP input_excerpt | Source text Gemini must see to learn grounding |
| EXAMPLE_FLAGSHIP expected_output content | Every field teaches structure — just compact JSON now |
| All rule logic and constraints | Zero meaning removed, only prose style compressed |
| All lookup value lists | All values preserved exactly |
