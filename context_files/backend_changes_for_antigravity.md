# Backend Code Changes — TechAdvisor India Pipeline

> For Antigravity. Apply one section at a time and confirm before proceeding.
> Do not touch anything not explicitly listed here.

---

## Change 1 — `extraction_schema_run_a.py`: Schema restructure

**File:** `app/config/extraction_schema_run_a.py`

### 1a. Remove `camera_features` from `CameraLensData` and `SimpleCameraLensData`

Delete this field from both lens data classes:

```python
camera_features: Optional[List[str]] = None
```

### 1b. Add `camera_features` as top-level field on root schemas

In both `RunAExtractionSchema` and `RunAExtractionSchemaSimple`, add after `extra_features`:

```python
camera_features: Optional[List[str]] = None
```

**Reason:** `phone_camera_features` in `mobile_specs` links to `model_id`, not `lens_id`. Camera features are phone-level, not per-lens.

### 1c. Rename `cpu_high_performance` → `cpu_high_performance_cores` in `ChipsetData` and `SimpleChipsetData`

```python
# Before:
cpu_high_performance: Optional[ExtractedString] = None   # ChipsetData
cpu_high_performance: Optional[str] = None               # SimpleChipsetData

# After:
cpu_high_performance_cores: Optional[ExtractedString] = None   # ChipsetData
cpu_high_performance_cores: Optional[str] = None               # SimpleChipsetData
```

### 1d. Remove `gpu_architecture` from both chipset classes

Delete:

```python
gpu_architecture: Optional[ExtractedString] = None   # ChipsetData
gpu_architecture: Optional[str] = None               # SimpleChipsetData
```

### 1e. Re-enable `video_capabilities` in both root schemas

The comment says "DB table does not exist yet" but `mobile_specs.video_capabilities` already exists. Add these classes:

```python
class VideoCapabilitiesData(BaseModel):
    rear_video_resolutions: Optional[ExtractedString] = None
    front_video_resolutions: Optional[ExtractedString] = None
    slow_motion: Optional[ExtractedString] = None

class SimpleVideoCapabilitiesData(BaseModel):
    rear_video_resolutions: Optional[str] = None
    front_video_resolutions: Optional[str] = None
    slow_motion: Optional[str] = None
```

In both root schemas, replace the comment line with:

```python
video_capabilities: Optional[VideoCapabilitiesData] = None      # RunAExtractionSchema
video_capabilities: Optional[SimpleVideoCapabilitiesData] = None # RunAExtractionSchemaSimple
```

### 1f. Add `PerformanceBenchmarksData` classes and add to root schemas

```python
class PerformanceBenchmarksData(BaseModel):
    antutu_version: Optional[ExtractedString] = None
    antutu_score: Optional[ExtractedInt] = None
    geekbench_version: Optional[ExtractedString] = None
    geekbench_single_core: Optional[ExtractedInt] = None
    geekbench_multi_core: Optional[ExtractedInt] = None
    three_d_mark_test: Optional[ExtractedString] = None
    three_d_mark_score: Optional[ExtractedInt] = None
    cooling_system: Optional[ExtractedString] = None

class SimplePerformanceBenchmarksData(BaseModel):
    antutu_version: Optional[str] = None
    antutu_score: Optional[int] = None
    geekbench_version: Optional[str] = None
    geekbench_single_core: Optional[int] = None
    geekbench_multi_core: Optional[int] = None
    three_d_mark_test: Optional[str] = None
    three_d_mark_score: Optional[int] = None
    cooling_system: Optional[str] = None
```

Add to both root schemas:

```python
performance_benchmarks: Optional[PerformanceBenchmarksData] = None      # RunAExtractionSchema
performance_benchmarks: Optional[SimplePerformanceBenchmarksData] = None # RunAExtractionSchemaSimple
```

---

## Change 2 — `field_mapping.py`: Update field mappings

**File:** `app/config/field_mapping.py`

- Rename every occurrence of `cpu_high_performance` → `cpu_high_performance_cores`
- Remove every mapping that references `gpu_architecture`
- Add mappings for: `video_capabilities.*`, `performance_benchmarks.*`, top-level `camera_features`

---

## Change 3 — `normalizer.py`: Add alias mappings and remove Wi-Fi Hotspot

**File:** `app/services/normalizer.py`

### 3a. SIM configuration aliases

In the SIM configuration normalizer section:

```python
"Dual SIM (2 Nano SIMs)"           : "Dual SIM (Nano-SIM, dual stand-by)",
"Dual SIM (Nano-SIM + Nano-SIM)"   : "Dual SIM (Nano-SIM, dual stand-by)",
"Dual Nano-SIM"                    : "Dual SIM (Nano-SIM, dual stand-by)",
"Dual SIM (Nano, dual stand-by)"   : "Dual SIM (Nano-SIM, dual stand-by)",
```

### 3b. Autofocus type aliases

```python
"Quad PDAF - All Pixel Focus"  : "Quad PDAF",
"Quad PDAF – All Pixel Focus"  : "Quad PDAF",
"All Pixel Focus"              : "All-Pixel Focus",
"All-pixel Focus"              : "All-Pixel Focus",
```

Note: "PDAF", "Quad PDAF", and "All-Pixel Focus" are three distinct lookup entries — do NOT merge them. Only map the phrasing variants shown above.

### 3c. Exclude Wi-Fi Hotspot from wifi_technologies normalization

In the wifi_technologies normalizer, add explicit exclusion before writing to `phone_wifi_technologies`:

```python
# "Wi-Fi Hotspot" has a dedicated boolean column (connectivity.wifi_hotspot).
# Exclude it from the many-to-many junction table entirely.
WIFI_TECHNOLOGIES_EXCLUDE = {"Wi-Fi Hotspot", "Wi-Fi hotspot", "Hotspot", "WiFi Hotspot"}
```

Filter out any value in `WIFI_TECHNOLOGIES_EXCLUDE` before the junction table insert.

### 3d. Rename `cpu_high_performance` references

Update all occurrences of `cpu_high_performance` (string keys or attribute names) to `cpu_high_performance_cores`. Do not change `cpu_performance_cores` or `cpu_efficiency_cores`.

---

## Change 4 — `ecd_disambiguation.yaml`: Add new disambiguation rules

**File:** `app/config/ecd_disambiguation.yaml`

Add these entries to the `disambiguation_rules` section:

```yaml
  - rule: "SIM configuration and eSIM support"
    note: >
      Always use OEM official India site data for these fields.
      GSMArena lists global variants (including eSIM) which may not be available in India.
      If the OEM official India site shows only Dual Nano-SIM, set:
        network.esim_support = false
        network.sim_configuration = "Dual SIM (Nano-SIM, dual stand-by)"
      If the OEM India site does not mention eSIM, set esim_support = false.
    applies_to:
      - path: network.esim_support
      - path: network.sim_configuration
      - path: network.number_of_sims

  - rule: "Wireless charging — India variants"
    note: >
      Some phones support wireless charging globally but NOT in the India variant.
      Always use OEM official India site to determine wireless_charging.
      If the OEM India site does not mention wireless charging, set wireless_charging = false.
      Do NOT infer wireless charging from transcripts unless the reviewer explicitly
      confirms using the India retail unit.
    applies_to:
      - path: charging.wireless_charging
      - path: charging.wireless_charging_power
      - path: charging.wireless_charging_standard

  - rule: "Phone variants — India vs global"
    note: >
      Always extract variants from the OEM official India site ONLY.
      GSMArena lists global variants including storage tiers not sold in India.
      If the OEM India site lists only 2 variants (e.g. 8+128 and 12+256),
      output exactly 2 variant objects. Do not add GSMArena's additional global tiers.
    applies_to:
      - path: "variants[*]"

  - rule: "BIS certification"
    note: >
      All phones in this database are sold in India.
      BIS certification is mandatory for all phones sold in India under BIS/MTCTE regulations.
      Always set certifications.bis_certification = true without requiring explicit source evidence.
      No source citation needed for this field.
    applies_to:
      - path: certifications.bis_certification

  - rule: "Camera features — phone-level not per-lens"
    note: >
      camera_features is a TOP-LEVEL phone field, NOT a per-lens field.
      Collect ALL camera features from ALL lenses and ALL sources into one deduplicated
      list at the root camera_features key.
      Use ONLY canonical names from the lookup_camera_features lookup table.
      Do NOT assign features to individual lens objects in camera_lenses[*].
    applies_to:
      - path: camera_features

  - rule: "Video resolution normalization"
    note: >
      Normalize ALL video resolution labels before outputting:
        UHD = 4K  (3840×2160 — same at phone camera level, aspect ratio difference negligible)
        FHD = 1080p
        HD  = 720p
        8K  = 8K
      Combine duplicate resolution+fps entries that differ ONLY in aspect ratio.
      Example: "UHD @30fps, UHD 20:9@30fps 3840x1728, FHD@30fps, FHD@60fps"
               → "4K@30fps, 1080p@30fps, 1080p@60fps"
      Always list highest resolution first.
    applies_to:
      - path: video_capabilities.rear_video_resolutions
      - path: video_capabilities.front_video_resolutions

  - rule: "Benchmark score rounding and verbal conversion"
    note: >
      Benchmark scores come from aggregator sites (exact integers) and transcripts (verbal).
      VERBAL CONVERSION: Convert spoken approximations to integers before rounding.
        "around 2 million AnTuTu" = 2,000,000
        "around 2.3 million" = 2,300,000
        "over half a million" = 500,000
      ROUNDING RULES (applied after verbal conversion and multi-source averaging):
        AnTuTu: round to nearest 100,000
        Geekbench single/multi: round to nearest 100
        3DMark: round to nearest 10
      If multiple sources give different scores: average first, then round.
      Always record the benchmark version (v9/v10 for AnTuTu, v5/v6 for Geekbench) when available.
    applies_to:
      - path: performance_benchmarks.antutu_score
      - path: performance_benchmarks.geekbench_single_core
      - path: performance_benchmarks.geekbench_multi_core
      - path: performance_benchmarks.three_d_mark_score
```

---

## Change 5 — Extraction Run A prompt: Add/update field-level instructions

**File:** `app/services/extraction_run_a.py` (the system prompt section)

Add these instructions to the relevant field-level guidance section:

### 5a. Chipset name normalization — LLM-level cleaning

```
chipset.chipset_name: Extract the canonical marketing name. Strip internal model/part numbers.
  Qualcomm: "Qualcomm SM7435-AB Snapdragon 7s Gen 2" → "Qualcomm Snapdragon 7s Gen 2"
  Qualcomm: "Qualcomm SM8650 Snapdragon 8 Gen 3" → "Qualcomm Snapdragon 8 Gen 3"
  MediaTek: "MediaTek MT6985 Dimensity 9200" → "MediaTek Dimensity 9200"
  MediaTek: "MediaTek MT6893 Dimensity 1200" → "MediaTek Dimensity 1200"
  Apple: "Apple A17 Pro" → "Apple A17 Pro" (Apple chipsets have no part number to strip)
  Rule: Remove the "SM####-XX" (Qualcomm) or "MT####" (MediaTek) part number prefix/suffix.
        Keep brand + marketing name only.
```

### 5b. Chipset data — always extract, even if chipset may already be in DB

```
chipset.*: Always extract all available chipset fields from the source data.
  The normalizer will check if the chipset already exists in the database by name.
  If it exists, the DB values will override the extracted values before commit.
  If it does not exist, your extracted values create the new chipset record.
  Do NOT skip chipset extraction assuming it is already in the database.
  Extract all: chipset_name, fabrication_node, number_of_cores,
               cpu_high_performance_cores, cpu_efficiency_cores,
               cpu_performance_cores (null for dual-cluster),
               gpu_name, gpu_unit_count, gpu_unit_type, npu_details, npu_tops.
```

### 5c. CPU architecture — do NOT extract from site data

```
chipset.cpu_architecture: DO NOT attempt to extract from scraped site data or transcripts.
  Site data (GSMArena, OEM sites) does not mention ARMv9.2, ARMv8-A, etc.
  This field is sourced from chipset manufacturer datasheets (Qualcomm, MediaTek)
  during the ENRICHMENT phase using grounded Google Search — not extraction.
  Leave this field NULL in the extraction output.
```

### 5d. GPU clock speed — do NOT extract, enrichment handles it

```
chipset.gpu_clock_speed: DO NOT attempt to extract from scraped site data or transcripts.
  GPU clock speed for mobile chipsets is rarely published in consumer-facing specs.
  This field is sourced from chipset manufacturer technical documentation
  during the ENRICHMENT phase — not extraction.
  Leave this field NULL in the extraction output.
```

### 5e. Sensor type instruction — technology not brand

```
camera_lenses[*].sensor_type: Extract the image sensor TECHNOLOGY TYPE, not the manufacturer
  or product brand name.
  Valid technology types:
    "CMOS"          — standard complementary metal-oxide-semiconductor sensor (most phones)
    "BSI CMOS"      — Back-Side Illuminated CMOS (improved low-light)
    "Stacked CMOS"  — stacked BSI CMOS with separate logic layer (fastest readout, flagships)
    "RYYB"          — Huawei's alternative colour filter array (Red-Yellow-Yellow-Blue)
  WRONG (brands/product families, not sensor types):
    "Sony" → sensor_model = "Sony Lytia 700C", sensor_type = "CMOS"
    "Samsung" → sensor_model = "Samsung ISOCELL GN5", sensor_type = "BSI CMOS"
    "OmniVision" → brand, not type
    "LYT" or "Lytia" → Sony's product family name, not a sensor technology type
    "ISOCELL" → Samsung's product family name, not a sensor technology type
  The sensor manufacturer and model name always go in sensor_model.
  sensor_type must always be the underlying silicon technology.
  If the technology type is not explicitly stated in the source, default to "CMOS".
```

### 5f. Optical zoom — telephoto and periscope lenses only

```
camera_lenses[*].optical_zoom_capacity: ONLY populate for Telephoto and Periscope lens types.
  For Main, Ultra-wide, and Front lenses: always set optical_zoom_capacity = null.
  "In-sensor zoom" or "lossless crop zoom" on the main camera is NOT optical zoom — do not use here.
  Digital zoom is not optical zoom — never use digital zoom values here.
```

### 5g. Speaker positions — infer from count if not explicit

```
audio.speaker_positions: Must be consistent with audio.speaker_count.
  If speaker_count = 2 (stereo/dual speakers):
    Default positions = "Earpiece, Bottom"
    The earpiece doubles as a speaker in stereo configurations unless stated otherwise.
  If speaker_count = 1 (mono/single speaker):
    Default position = "Bottom"
  If source data explicitly states different positions, use those and override the default.
```

### 5h. Charging voltage and amperage — explicit only

```
charging.charging_voltage and charging.charging_ampere:
  Extract ONLY when explicitly stated by the manufacturer in the source data.
  DO NOT calculate, infer, or derive from wattage alone (W = V × A requires both values).
  DO NOT guess standard values (e.g. do not assume "5V/3A" for a 15W charger).
  If not explicitly stated: set null.
```

### 5i. CPU core classification

```
chipset.cpu_high_performance_cores: The high-clock Performance cluster.
  Cortex-A78, A710, A720, X-series (X1, X2, X3, X4) = Performance cores → goes here.
chipset.cpu_efficiency_cores: The low-power Efficiency cluster.
  Cortex-A55, A510, A520, A53 = Efficiency cores → goes here.
chipset.cpu_performance_cores: The mid-tier cluster.
  Only for tri-cluster designs (Snapdragon 8 Gen 2+, Dimensity 9300+).
  NULL for all standard dual-cluster (big.LITTLE) chipsets.
If you do not know which core type a specific model belongs to, leave the field null
— it will be corrected in Admin UI during the first-time chipset setup.
```

### 5j. Camera features — phone-level, lookup names only

```
camera_features (TOP-LEVEL field):
  Collect ALL camera features from ALL sources (OEM site, GSMArena, transcripts)
  into one deduplicated list at the root camera_features key.
  Use ONLY canonical feature names from the lookup_camera_features table provided.
  If a source feature name does not exactly match a lookup entry, map to the closest match.
  DO NOT add features to individual camera_lenses[*] objects — that field is removed.
```

### 5k. Performance benchmarks — verbal conversion and rounding

```
performance_benchmarks:
  Extract benchmark scores from aggregator scraped data (GSMArena "Our Tests" section).
  Transcripts may give verbal approximations:
    "around 2 million AnTuTu" → 2,000,000 (convert to integer first)
    "around 2.3 million" → 2,300,000
    "over half a million" → 500,000
  After converting verbal scores to integers:
    If multiple sources: average all values, then round.
    AnTuTu: round to nearest 100,000.
    Geekbench: round to nearest 100.
    3DMark: round to nearest 10.
  Always record antutu_version / geekbench_version when available (v9, v10, v5, v6).
  cooling_system: extract if mentioned (e.g. "Vapor Chamber", "Graphite Sheet").
```

### 5l. BIS certification — always true

```
certifications.bis_certification: Always set to true.
  All phones in this database are sold in India.
  BIS/MTCTE certification is mandatory for all phones sold legally in India.
  No source evidence is required. Set true unconditionally.
```

### 5m. Video resolution normalization

```
video_capabilities.rear_video_resolutions and front_video_resolutions:
  Normalize ALL resolution labels before outputting:
    UHD = 4K (both mean 3840×2160 at phone camera level — negligible aspect ratio difference)
    FHD = 1080p
    HD  = 720p
    8K  = 8K
  Combine entries at the same resolution+fps that only differ in aspect ratio (16:9 vs 20:9).
  Example: "UHD @30fps, UHD 20:9@30fps 3840x1728, FHD@30fps, FHD@60fps"
           → "4K@30fps, 1080p@30fps, 1080p@60fps"
  List highest resolution first. Do not duplicate the same resolution+fps combination.
```

---

## Change 6 — `normalizer.py` and `commit_orchestrator.py`: Chipset deduplication logic

**Files:** `app/services/normalizer.py`, `app/services/commit_orchestrator.py`

### 6a. Rename `cpu_high_performance` everywhere

Search for all occurrences of `"cpu_high_performance"` (as string key or attribute) and replace with `"cpu_high_performance_cores"`. Do NOT change `cpu_performance_cores` or `cpu_efficiency_cores`.

### 6b. Add chipset deduplication as the FIRST step in the normalizer

**Why this must be in the normalizer, not commit_orchestrator:**

The pipeline flow is:

```
extraction → store intermediate → trigger normalizer+gap
  → normalizer (chipset FIRST) → normalizer (other fields) → gap analyzer → enrichment → Admin UI
```

The gap analyzer runs AFTER normalization and uses the normalized data to decide what fields need enrichment. If the chipset already exists in the DB, all its fields are already known — they must be filled into `normalized_spec_json` BEFORE the gap analyzer runs, otherwise the gap analyzer will incorrectly flag chipset fields (cpu_architecture, gpu_clock_speed, etc.) as gaps and trigger unnecessary enrichment API calls.

**Implementation in `normalizer.py`:**

At the very start of the normalization function, before processing any other field:

```python
# ── STEP 1: Chipset deduplication (must run before gap analysis sees the data) ──

chipset_name_raw = spec_json.get("chipset", {}).get("chipset_name")
if chipset_name_raw:
    # Normalize the chipset name first (part number stripping already done by LLM,
    # but apply fuzzy matching to handle minor variations)
    canonical_chipset_name = _normalize_chipset_name(chipset_name_raw)

    # Check if this chipset already exists in mobile_specs.chipsets
    existing_chipset = query_chipset_by_name(canonical_chipset_name)

    if existing_chipset:
        # Chipset already in DB — override ALL chipset fields with DB values.
        # This prevents gap analyzer from flagging chipset fields as missing
        # and prevents enrichment from wasting API calls on known data.
        spec_json["chipset"] = {
            "chipset_name": existing_chipset["chipset_name"],
            "chipset_id": existing_chipset["chipset_id"],   # signal to commit: use existing row
            "cpu_architecture": existing_chipset["cpu_architecture"],
            "fabrication_node": existing_chipset["fabrication_node"],
            "number_of_cores": existing_chipset["number_of_cores"],
            "cpu_high_performance_cores": existing_chipset["cpu_high_performance_cores"],
            "cpu_performance_cores": existing_chipset["cpu_performance_cores"],
            "cpu_efficiency_cores": existing_chipset["cpu_efficiency_cores"],
            "cpu_clock_speed": existing_chipset["cpu_clock_speed"],
            "gpu_name": existing_chipset["gpu_name"],
            "gpu_unit_count": existing_chipset["gpu_unit_count"],
            "gpu_unit_type": existing_chipset["gpu_unit_type"],
            "gpu_clock_speed": existing_chipset["gpu_clock_speed"],
            "npu_details": existing_chipset["npu_details"],
            "npu_tops": existing_chipset["npu_tops"],
        }
        logger.info(
            "normalizer: chipset '%s' found in DB (chipset_id=%s) — "
            "overriding extracted values with DB values. Chipset fields will not appear in gap analysis.",
            canonical_chipset_name, existing_chipset["chipset_id"]
        )
    else:
        # New chipset — keep extracted values. They will flow through gap analysis
        # and enrichment normally (cpu_architecture and gpu_clock_speed will be enriched).
        spec_json["chipset"]["chipset_name"] = canonical_chipset_name
        logger.info(
            "normalizer: chipset '%s' is NEW — extracted values retained. "
            "Gap analysis will identify missing chipset fields for enrichment.",
            canonical_chipset_name
        )

# ── STEP 2: Continue with all other field normalization ──
# (display, network, audio, camera, etc.)
```

**In `commit_orchestrator.py`:**

When committing, check for the `chipset_id` key in the normalized chipset data:

- If `chipset_id` is present → use existing row, do not INSERT a new chipset
- If `chipset_id` is absent → this is a new chipset, INSERT and get the new ID

---

## Change 7 — `spec_json_builder.py`: Handle top-level `camera_features`

**File:** `app/services/spec_json_builder.py`

Add handling for the new top-level `camera_features` list. It is a junction array (plain `List[str]`, no `_source` wrapper) — same pattern as `extra_features`. Ensure it is written to `partial_json` at the root level and included in the evidence attribution correctly.

---

## Change 8 — Storage upload idempotency for raw SRT files

**File:** `app/services/youtube_transcript_orchestrator.py`

In the raw SRT upload step, catch `409 Duplicate` from Supabase Storage and treat it as success:

```python
try:
    await upload_file(paths["srt_path"], srt_bytes, content_type="text/plain")
    srt_uploaded = True
except StorageDuplicateError:  # 409
    logger.warning(
        "run_transcript_pipeline: raw SRT already exists at %r — "
        "reusing existing file (prior partial run). Continuing pipeline.",
        paths["srt_path"],
    )
    srt_uploaded = True  # File exists and is valid — treat as uploaded
```

Check `storage_service.py` for the existing 409 exception class — use whatever is already defined there.

---

## Dependency Order for Applying Changes

Apply in this order to avoid breaking the pipeline mid-test:

1. **Change 1 + Change 2 + Change 6a** — tightly coupled (schema rename + field_mapping + normalizer rename). Apply together.
2. **Change 3** (normalizer aliases) — independent, apply anytime.
3. **Change 4** (ECD YAML) — independent, apply anytime.
4. **Change 5** (extraction prompt) — apply after Change 1 is stable and tested.
5. **Change 6b** (chipset deduplication as normalizer first step) — apply after Change 1 is stable. This is the most important ordering constraint: the chipset DB check must run as the **first** step in the normalizer before gap analysis sees the data, otherwise enrichment will waste API calls on chipset fields that are already known.
6. **Change 7** (spec_json_builder) — apply after Change 1.
7. **Change 8** (SRT idempotency) — independent, apply anytime.

Database migrations (separate file) must be applied **before** the first extraction run after Changes 1–7.
