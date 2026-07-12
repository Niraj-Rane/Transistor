# Extraction Pipeline Fixes — For Antigravity
> Apply changes in the order listed. Each section states the file, the exact problem, and the exact fix.
> Do not change anything not explicitly listed. After applying each section, confirm before proceeding.

---

## Part 1 — Issue Register: Problems, Causes, Solutions, and Reasons

This section lists every identified issue from Run 2. Read this before touching any code.
The Changes (A–G) in Part 2 implement the solutions listed here.

---

### Issue 1 — `camera_features` still nested per-lens; top-level field empty

**Problem observed:**
`camera_lenses[0].camera_features` and `camera_lenses[2].camera_features` are populated with 20+ items each. The top-level `"camera_features": []` exists but is always empty.

**Root cause (3 layers, all must be fixed):**
1. `spec_template.yaml` still has `camera_features: []` inside the `camera_lenses` block. This file is serialized verbatim into the ECD system prompt by `ecd_generator.py → _build_spec_template_block()`. Gemini sees the schema template and treats it as the ground truth for field placement.
2. `EXAMPLE_FLAGSHIP` in `extraction_examples_run_a_v2.py` has `camera_features: [...]` inside every one of its 5 lens objects. Few-shot examples are the second most authoritative signal — they override prompt rules when they conflict.
3. `spec_json_builder.py → _walk_array_section()` processes each camera lens and writes any list field directly into the lens dict without checking if it should be promoted to root level. There is no logic to move lens-level `camera_features` up to the top.

**Solution:**
- Change A2: Remove `camera_features: []` from inside `camera_lenses` in `spec_template.yaml`
- Change A3: Add `camera_features: []` as a top-level root field in `spec_template.yaml`
- Change B2: Remove `camera_features` from all 5 lens objects in EXAMPLE_FLAGSHIP
- Change B3: Add `camera_features` at root level of EXAMPLE_FLAGSHIP expected_output with the merged deduplicated list

**Reason:**
Gemini's output structure is determined in order of precedence: (1) spec_template.yaml schema, (2) few-shot examples, (3) prompt rules. All three must agree. Fixing only the schema or only the examples will not work — Gemini will still follow whichever remaining signal says `camera_features` belongs inside lenses. All three layers must be updated simultaneously.

---

### Issue 2 — `gpu_architecture` still being extracted despite being removed from schema

**Problem observed:**
Output and evidence JSON both contain `"gpu_architecture": "Adreno"` with a valid source reference. DB Migration 14 (DROP COLUMN) has not been applied, and the commit will fail or write to a non-existent column.

**Root cause (2 layers):**
1. `spec_template.yaml` still has `gpu_architecture: null` in the chipset block. This directly tells Gemini to extract this field.
2. `EXAMPLE_FLAGSHIP` chipset section still has `"gpu_architecture": {"value": "Adreno", "_source": {...}}`. The example reinforces the behaviour even if the YAML is fixed.

**Solution:**
- Change A1: Remove `gpu_architecture: null` from `spec_template.yaml` chipset block
- Change B1: Remove `"gpu_architecture"` entry from EXAMPLE_FLAGSHIP chipset dict
- DB Migration 14: `ALTER TABLE mobile_specs.chipsets DROP COLUMN IF EXISTS gpu_architecture`

**Reason:**
As long as either the YAML template or the few-shot example mentions `gpu_architecture`, Gemini will output it. The DB migration alone does nothing to stop extraction — it only prevents committing. The fix must start at the extraction layer (YAML + examples), then the DB column can be safely dropped.

---

### Issue 3 — `cpu_high_performance` key in output instead of `cpu_high_performance_cores`

**Problem observed:**
Evidence JSON shows key `"chipset.cpu_high_performance"`. The DB column was renamed to `cpu_high_performance_cores` but the extracted JSON still uses the old key, causing a mismatch at commit time.

**Root cause (2 layers):**
1. `spec_template.yaml` still has `cpu_high_performance: null` — the old field name is still in the YAML schema, so Gemini outputs the old key.
2. `EXAMPLE_FLAGSHIP` uses `"cpu_high_performance"` as the key in the chipset dict.

**Solution:**
- Change A1: Rename `cpu_high_performance: null` → `cpu_high_performance_cores: null` in `spec_template.yaml`
- Change B1: Rename `"cpu_high_performance"` → `"cpu_high_performance_cores"` in EXAMPLE_FLAGSHIP
- Change G2: Verify `commit_orchestrator.py` uses `"cpu_high_performance_cores"` in its copy map
- Change G3: Verify `enrichment_orchestrator.py` uses `"chipset.cpu_high_performance_cores"` in `_FIELD_LABELS`
- DB Migration 15: `ALTER TABLE mobile_specs.chipsets RENAME COLUMN cpu_high_performance TO cpu_high_performance_cores`

**Reason:**
The Pydantic schema (`ChipsetData`) was already renamed in a prior session, but `spec_template.yaml` was missed. The DB migration must run before any commit; the YAML and examples must be fixed before any extraction.

---

### Issue 4 — `audio_codecs` hallucinated — 17-item list with zero source evidence

**Problem observed:**
`audio.audio_codecs` contains `["MP3", "AAC", "OGG", "WAV", "AMR", "FLAC", ...]` — a comprehensive list. The evidence JSON has no entry for `audio_codecs` at all. The source documents for the Motorola Edge 50 Fusion do not list audio codecs.

**Root cause (3 layers):**
1. `EXAMPLE_FLAGSHIP` has a 17-item codec list in its expected_output with no grounding in the input_excerpt either. This teaches Gemini: "always output a comprehensive codec list, even when not in source."
2. `spec_json_builder.py → _ARRAY_MINIMUMS` has `"audio.audio_codecs": 3`, which logs a warning if fewer than 3 codecs are found. This creates implicit pressure for the model to always populate at least 3 codecs.
3. Junction arrays in `spec_json_builder.py` bypass evidence checks entirely — `_walk_section()` writes any list field directly without a grounding check, and `_check_ungrounded_rate()` skips all string list items. So hallucinated codec lists produce no warnings in the logs.

**Solution:**
- Change B5: Replace the codec list in EXAMPLE_FLAGSHIP with `"audio_codecs": []` (the S25 Ultra input has no explicit codec list, so the example output should be empty)
- Change C4: Add extraction rule 5q — codecs must only come from explicit source listing
- Change D1: Remove `"audio.audio_codecs": 3` from `_ARRAY_MINIMUMS`
- Change D2: Add junction array grounding check that warns when none of the extracted values appear in the source text

**Reason:**
The example is the primary teacher. Showing an empty list when the source has no codecs teaches Gemini the correct behaviour: source-explicit only. The `_ARRAY_MINIMUMS` entry was a secondary incentive to pad. Removing it eliminates that pressure. The grounding check in D2 creates a detection mechanism that catches this in future runs even if the model regresses.

---

### Issue 5 — `sensor_size_denominator: 1` for main camera — pixel size confused with sensor format

**Problem observed:**
`camera_lenses[0].sensor_size_denominator: 1` with evidence `"1.0µm pixel size"`. The correct source for this field is the optical format notation `"1/X.X inch"`. The Motorola Edge 50 Fusion official site does not publish the main camera sensor format — only the pixel size.

**Root cause:**
The existing extraction rule (Critical Rule 3 in `_build_critical_rules_block()`) states: `sensor_size_denominator = the number after "1/" in "1/X inch"`. This is a positive constraint (what to do) but has no negative constraint (what NOT to do). Gemini saw `1.0` in `"1.0µm pixel size"`, knew it needed to fill `sensor_size_denominator`, and pattern-matched `1.0µm` → `1` because `1.0` is a plausible denominator value. The rule never said "never derive this from µm values."

**Solution:**
- Change C1: Add extraction rule 5n — explicit statement that sensor_size_denominator must be null if the source does not contain `"1/X.X\""` or `"1/X inch"` notation; must never be derived from pixel size (µm)

**Reason:**
LLMs follow rules best when given both a positive constraint ("do this") and a negative constraint ("never do this from these sources"). The positive rule already existed. Adding the negative constraint removes the ambiguity that allowed the pixel size value to be misappropriated.

---

### Issue 6 — `esim_support: true` contradicts `sim_configuration` — India priority not followed

**Problem observed:**
`esim_support: true` (sourced from GSMArena: "Nano-SIM + eSIM") but `sim_configuration: "Dual SIM (Nano-SIM, dual stand-by)"` (sourced from OEM India site). These two values are semantically contradictory — a dual nano-SIM config cannot have eSIM.

**Root cause (2 layers):**
1. The ECD disambiguation rule for SIM configuration says to use the OEM India site. The LLM applied this correctly for `sim_configuration` but not for `esim_support` — it treated them as independent fields and used different sources for each. There is no rule enforcing consistency between the two.
2. The ECD rule does not give the LLM an explicit decision procedure for when sources conflict on different fields that are semantically linked.

**Solution:**
- Change C3: Add extraction rule 5p — eSIM and SIM configuration must be logically consistent. If sim_configuration resolves to any dual-physical-SIM variant, esim_support must be false. Sources must not be mixed across semantically linked fields.

**Reason:**
Consistency constraints prevent the LLM from applying source priority rules at the field level in isolation. The rule makes the logical relationship explicit: these two fields are not independent. When one is determined, it constrains the other.

---

### Issue 7 — `rear_camera_setup: "Triple"` — front camera counted as rear

**Problem observed:**
The Motorola Edge 50 Fusion has 2 rear cameras (Main + Ultra-wide) and 1 front camera. The extracted value is "Triple" — the LLM counted all 3 cameras total.

**Root cause:**
No rule defines what "rear" means for this field. The prompt and ECD mention `rear_camera_setup` but never explicitly say "count only rear-facing lenses." The EXAMPLE_FLAGSHIP works incidentally (Quad = 4 rear + 1 front, and the model correctly outputs "Quad") but does not teach the exclusion explicitly. The Edge 50 Fusion case exposed the gap.

**Solution:**
- Change C2: Add extraction rule 5o — rear_camera_setup counts only rear-facing lens types (Main, Ultra-wide, Telephoto, Periscope, Macro, Depth). Front lens is always excluded.

**Reason:**
The LLM cannot infer "rear only" without being told. It is a reasonable interpretation to count all cameras on the device. An explicit rule removes the ambiguity entirely, and providing the valid lens type list gives a precise boundary condition.

---

### Issue 8 — `wifi_technologies` contains `"Wi-Fi Hotspot"`, `"2.4GHz"`, `"5GHz"`

**Problem observed:**
`connectivity.wifi_technologies: ["2.4GHz", "5GHz", "Wi-Fi Hotspot"]` — none of these are valid `lookup_wifi_technologies` entries. "2.4GHz" and "5GHz" are frequency bands; "Wi-Fi Hotspot" has a dedicated boolean column.

**Root cause (3 layers):**
1. DB Migration 16 (DELETE "Wi-Fi Hotspot" from `lookup_wifi_technologies`) has not been applied — the entry still exists in the DB lookup, so it appears valid to the normalizer.
2. `EXAMPLE_FLAGSHIP` still has `"Wi-Fi Hotspot"` inside `wifi_technologies` in the expected_output, teaching Gemini it belongs there.
3. No rule explicitly forbids frequency bands or hotspot from this field.

**Solution:**
- Change B4: Remove `"Wi-Fi Hotspot"` from `wifi_technologies` in EXAMPLE_FLAGSHIP
- Change C5: Add extraction rule 5r — wifi_technologies contains only protocol names from the lookup; never frequency bands or "Wi-Fi Hotspot"
- DB Migration 16: DELETE "Wi-Fi Hotspot" from `lookup_wifi_technologies` (normalizer cleanup)

**Reason:**
The example fix removes the primary teaching signal. The rule provides the negative constraint. The DB migration ensures the normalizer will reject it even if it slips through — defence in depth across all three layers.

---

### Issue 9 — `autofocus_type: "PDAF"` loses specificity — should be "Quad PDAF"

**Problem observed:**
Source says `"Quad PDAF - All Pixel Focus"`. Extracted value is `"PDAF"` — the most generic form. The normalizer alias `"Quad PDAF - All Pixel Focus" → "Quad PDAF"` exists but is never triggered because the LLM outputs "PDAF" before the normalizer runs.

**Root cause:**
The extraction rule says "prefer the most specific term from the source" but this is a soft instruction with no example showing autofocus degradation being wrong. Gemini simplified to the most common autofocus string it knows.

**Solution:**
- DB Migration 18: INSERT "Quad PDAF" into `lookup_autofocus_types` (ensures the canonical value exists)
- The normalizer alias (already in code) handles `"Quad PDAF - All Pixel Focus" → "Quad PDAF"` if the LLM outputs the full string
- The existing rule 5 in `_EXTRACTION_RULES` about autofocus specificity is sufficient — the primary fix is ensuring "Quad PDAF" exists in the lookup so Gemini's lookup-aware extraction can select it

**Reason:**
The normalizer alias is the safety net. The DB entry ensures "Quad PDAF" is a valid target. Together they handle the case whether Gemini outputs the full phrase or just "Quad PDAF" directly.

---

### Issue 10 — `audio_codecs` and `wifi_technologies` hallucinations undetectable in logs

**Problem observed:**
Hallucinated junction arrays (audio_codecs, wifi_technologies, sensors.other_sensors) produce zero warnings in the pipeline logs. The ungrounded rate checker in `spec_json_builder.py` is completely blind to them.

**Root cause:**
`spec_json_builder.py → _walk_section()` writes list fields directly with `continue` — no evidence check. `_check_ungrounded_rate() → _collect_non_null_scalar_paths()` skips all string items in lists (`if isinstance(v, str): continue`). Junction arrays can contain any values, hallucinated or not, and will never trigger a warning.

**Solution:**
- Change D2: Add `_check_junction_array_grounding()` function that checks whether at least one extracted value from a high-risk junction array appears anywhere in the assembled source string. Logs a `WARNING` if none match.

**Reason:**
Full evidence attribution for junction arrays is architecturally difficult (the `_source` wrapper pattern doesn't apply to plain lists). A source presence check is a practical proxy — if none of 17 extracted codecs appear anywhere in the source text, it is near-certain the list was hallucinated. This provides log-level detection without changing the data model.

---

### Issue 11 — `video_capabilities` and `performance_benchmarks` absent from `spec_template.yaml`

**Problem observed:**
These sections exist in the Pydantic schema (`RunAExtractionSchemaSimple`) and in `spec_json_builder._SINGLE_ENTITY_SECTIONS`, but the `spec_template.yaml` output block has them commented out or missing. The ECD system prompt therefore does not show Gemini these fields exist, so they are either missing or empty.

**Root cause:**
`video_capabilities` was commented out in the YAML with "DB table does not exist yet" — but the table already exists. `performance_benchmarks` was added to the Pydantic schema but never added to the YAML template.

**Solution:**
- Change A3: Add both `video_capabilities` and `performance_benchmarks` blocks to `spec_template.yaml`

**Reason:**
`ecd_generator.py → _build_spec_template_block()` serializes `spec_template.yaml` directly into the ECD. If a section is absent from the YAML, Gemini does not know the field exists and will not populate it regardless of what the Pydantic schema says.

---

### Issue 12 — VoNR spoken-language variants not handled consistently

**Problem observed:**
`network.vo5g: true` was correctly extracted in Run 2 from transcript: "supports vnr". However, this mapping is fragile — the ECD has no explicit rule listing all VoNR terminology variants, and a different transcript phrasing ("Voice over 5G", "VoNR enabled") might not be mapped correctly.

**Root cause:**
No disambiguation rule covers VoNR terminology. The correct extraction relied on the LLM's general knowledge rather than an explicit rule, making it inconsistent across runs.

**Solution:**
- Change E1: Add VoNR/Vo5G terminology disambiguation rule to `ecd_disambiguation.yaml`

**Reason:**
Transcript reviewers use inconsistent terminology for the same feature. An explicit rule listing all equivalent terms ensures consistent mapping regardless of which variant appears in the transcript. It also separates vo5g from volte and vowifi, preventing conflation.

---

### Issue 13 — Stale field references in commit_orchestrator.py and enrichment_orchestrator.py

**Problem observed (potential, not yet confirmed):**
`gpu_architecture` and `cpu_high_performance` (old key name) may still appear as string keys in `commit_orchestrator.py` copy maps and `enrichment_orchestrator.py _FIELD_LABELS`. If present, they would silently try to write to non-existent DB columns or look up enrichment priorities for non-existent field paths.

**Root cause:**
Prior sessions updated the Pydantic schema and field_mapping.py but may not have swept every downstream file that references these field names as string keys.

**Solution:**
- Change G: Grep and verify both files; fix any remaining stale references

**Reason:**
Silent failures at commit time (writing to a dropped column) or incorrect enrichment prioritization (looking up a path that doesn't exist) are harder to debug than extraction errors. Cleaning these up proactively prevents false gaps in enrichment and commit failures.

---

## Part 2 — Exact Changes: Files and Diffs

> Apply in order A → G. Confirm completion of each before starting the next.

---

## Change A — `app/config/spec_template.yaml`

**Fixes Issues: 1, 2, 3, 11**
**This is the highest priority change. Fix this first.**

### A1. Fix chipset block

**Current (wrong):**
```yaml
  chipset:
    chipset_name: null
    cpu_architecture: null
    fabrication_node: null
    number_of_cores: null
    cpu_high_performance: null
    cpu_performance_cores: null
    cpu_efficiency_cores: null
    cpu_clock_speed: null
    gpu_name: null
    gpu_architecture: null
    gpu_unit_count: null
    gpu_unit_type: null
    gpu_clock_speed: null
    npu_details: null
    npu_tops: null
```

**Replace with:**
```yaml
  chipset:
    chipset_name: null
    cpu_architecture: null
    fabrication_node: null
    number_of_cores: null
    cpu_high_performance_cores: null
    cpu_performance_cores: null
    cpu_efficiency_cores: null
    cpu_clock_speed: null
    gpu_name: null
    gpu_unit_count: null
    gpu_unit_type: null
    gpu_clock_speed: null
    npu_details: null
    npu_tops: null
```

Two changes: `cpu_high_performance` → `cpu_high_performance_cores`, and `gpu_architecture` removed entirely.

---

### A2. Fix camera_lenses block — remove camera_features

**Current (wrong):**
```yaml
  camera_lenses:
    - lens_type: null
      sensor_model: null
      sensor_type: null
      megapixels: null
      sensor_size_denominator: null
      pixel_size: null
      aperture: null
      focal_length: null
      fov: null
      optical_zoom_capacity: null
      digital_zoom_capacity: null
      autofocus_type: null
      is_macro_capable: null
      lens_features: null
      stabilization: []
      camera_features: []
```

**Replace with:**
```yaml
  camera_lenses:
    - lens_type: null
      sensor_model: null
      sensor_type: null
      megapixels: null
      sensor_size_denominator: null
      pixel_size: null
      aperture: null
      focal_length: null
      fov: null
      optical_zoom_capacity: null
      digital_zoom_capacity: null
      autofocus_type: null
      is_macro_capable: null
      lens_features: null
      stabilization: []
```

`camera_features: []` is removed from inside the lens template.

---

### A3. Add video_capabilities and performance_benchmarks blocks, and add top-level camera_features

**Current (wrong) — the section after camera_lenses:**
```yaml
  # video_capabilities removed — L7.3 Fix 1: DB table does not exist yet.
  # Migration 13 creates mobile_specs.video_capabilities. After that migration
  # is applied, restore this block and extend commit_orchestrator.py accordingly.

  os_and_security:
```

**Replace with:**
```yaml
  video_capabilities:
    rear_video_resolutions: null
    front_video_resolutions: null
    slow_motion: null

  os_and_security:
```

Then find the section after `extra_features: []` and before `in_the_box`:

**Current:**
```yaml
  extra_features: []

  in_the_box:
```

**Replace with:**
```yaml
  extra_features: []

  camera_features: []

  performance_benchmarks:
    antutu_version: null
    antutu_score: null
    geekbench_version: null
    geekbench_single_core: null
    geekbench_multi_core: null
    three_d_mark_test: null
    three_d_mark_score: null
    cooling_system: null

  in_the_box:
```

---

## Change B — `app/config/extraction_examples_run_a_v2.py` (EXAMPLE_FLAGSHIP)

**Fixes Issues: 1, 2, 3, 4, 8**

This is the second most critical change. EXAMPLE_FLAGSHIP is the main few-shot example for standard phones and directly teaches Gemini what fields to output and where.

### B1. Fix chipset section in EXAMPLE_FLAGSHIP expected_output

**Find and replace these two entries in the `"chipset"` dict:**

Remove this line entirely:
```python
"gpu_architecture": {"value": "Adreno", "_source": {"raw_id": 15, "evidence_text": "GPU: Qualcomm Adreno 830"}},
```

Replace this key:
```python
"cpu_high_performance": {"value": "2x4.47 GHz Oryon V2 Phoenix L", ...},
```
With:
```python
"cpu_high_performance_cores": {"value": "2x4.47 GHz Oryon V2 Phoenix L", "_source": {"raw_id": 15, "evidence_text": "2x4.47 GHz Oryon V2 Phoenix L + 6x3.53 GHz Oryon V2 Phoenix M"}},
```

---

### B2. Remove camera_features from ALL five lens objects in EXAMPLE_FLAGSHIP

In the `"camera_lenses"` list, each lens currently has a `"camera_features"` key. Remove it from all five:

- Main lens: remove `"camera_features": ["Night Mode", "Portrait Mode", ...]`
- Ultra-wide lens: remove `"camera_features": ["Ultra-Wide Macro", "Panorama Mode"]`
- Telephoto lens: remove `"camera_features": ["Optical Zoom"]`
- Periscope lens: remove `"camera_features": ["Optical Zoom", "Super Resolution Zoom"]`
- Front lens: remove `"camera_features": ["Portrait Mode", "Night Mode"]`

---

### B3. Add top-level camera_features to EXAMPLE_FLAGSHIP expected_output

After the `"extra_features"` key in the expected_output dict, add:

```python
"camera_features": [
    "Night Mode", "Portrait Mode", "RAW Capture", "Pro Mode", "HDR Photography",
    "Phase Detection Autofocus", "Object Tracking Autofocus",
    "High Resolution Photo", "Scene Detection", "Astrophotography",
    "Long Exposure", "Burst Mode", "Ultra-Wide Macro", "Panorama Mode",
    "Optical Zoom", "Super Resolution Zoom"
],
```

This is the merged, deduplicated list from all lens-level camera_features that were removed in B2. No `_source` wrapper — it is a plain junction array like `extra_features`.

---

### B4. Remove "Wi-Fi Hotspot" from wifi_technologies in EXAMPLE_FLAGSHIP

Find in the `"connectivity"` section:
```python
"wifi_technologies": ["ETH320", "4096-QAM", "MLO", "MU-MIMO", "OFDMA", "WPA3", "Wi-Fi Hotspot"],
```

Replace with:
```python
"wifi_technologies": ["ETH320", "4096-QAM", "MLO", "MU-MIMO", "OFDMA", "WPA3"],
```

---

### B5. Fix audio_codecs in EXAMPLE_FLAGSHIP

The current audio_codecs list in EXAMPLE_FLAGSHIP has no grounding — the S25 Ultra input source doesn't list these codecs explicitly. This teaches Gemini to hallucinate codec lists.

Find in `"audio"`:
```python
"audio_codecs": [
    "MP3", "AAC", "OGG", "WAV", "AMR", "FLAC",
    "MID", "MIDI", "XMF", "MXMF", "IMY", "RTTTL", "RTX", "OTA",
    "DFF", "DSF", "APE"
],
```

Replace with:
```python
"audio_codecs": [],
```

The input_excerpt for EXAMPLE_FLAGSHIP does not explicitly list audio codecs, so the example should output an empty list — teaching Gemini that codecs only appear when explicitly sourced.

---

### B6. Add video_capabilities and performance_benchmarks to EXAMPLE_FLAGSHIP expected_output

After `"certifications"` and before `"ai_capabilities"`, add:

```python
"video_capabilities": {
    "rear_video_resolutions": {"value": "8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps", "_source": {"raw_id": 15, "evidence_text": "8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps"}},
    "front_video_resolutions": {"value": "4K@30/60fps, 1080p@30/60fps", "_source": {"raw_id": 15, "evidence_text": "Front camera: 4K@30/60fps, 1080p@30/60fps"}},
    "slow_motion": {"value": "4K@120fps, 1080p@240fps", "_source": {"raw_id": 15, "evidence_text": "Slow-mo: 4K@120fps, 1080p@240fps"}}
},
"performance_benchmarks": {
    "antutu_version": None,
    "antutu_score": None,
    "geekbench_version": None,
    "geekbench_single_core": None,
    "geekbench_multi_core": None,
    "three_d_mark_test": None,
    "three_d_mark_score": None,
    "cooling_system": None
},
```

The S25 Ultra input doesn't mention benchmark scores so all fields are `None` — teaching Gemini that `performance_benchmarks` only gets populated when scores are explicitly present in sources.

---

## Change C — `app/services/extraction_run_a.py`

**Fixes Issues: 5, 6, 7, 8, 9**

Add the following instruction blocks to the `_EXTRACTION_RULES` string constant. Append them after the existing rules (after rule 5m, before the closing triple-quote).

---

### C1. Sensor size denominator — null when no explicit format

```python
SENSOR SIZE DENOMINATOR — EXACT FORMAT ONLY (5n):
  camera_lenses[*].sensor_size_denominator: Extract ONLY from explicit optical format
  notation "1/X.X\"" or "1/X.X inch" found verbatim in the source text.
    "1/1.56 inch" → sensor_size_denominator: 1.56
    "1/2.52\""   → sensor_size_denominator: 2.52
    "1/3.0\""    → sensor_size_denominator: 3.0
  FORBIDDEN SOURCES:
    • pixel size (µm) — "1.0µm pixel size" is NOT sensor size format. Never parse
      the number from a µm value as sensor_size_denominator.
    • Megapixels — MP count has no relation to sensor format.
    • Any number not preceded by "1/" in sensor format context.
  If the source does not contain "1/X" optical format for a lens: output null.
  Do NOT guess or approximate. null is correct when the data is absent.
```

---

### C2. rear_camera_setup — rear-facing lenses only

```python
REAR CAMERA SETUP — COUNT REAR LENSES ONLY (5o):
  camera_overview.rear_camera_setup counts ONLY rear-facing camera lenses:
    Valid rear lens types: Main, Ultra-wide, Telephoto, Periscope, Macro, Depth.
  NEVER count the Front lens — the front camera count goes in front_camera_setup.
  Examples:
    Main + Ultra-wide                     → "Dual"
    Main + Ultra-wide + Telephoto         → "Triple"
    Main + Ultra-wide + Telephoto + Macro → "Quad"
    Main only                             → "Single"
  If in doubt, count the lens_type entries in camera_lenses[] that are NOT "Front".
```

---

### C3. eSIM and SIM configuration consistency

```python
ESIM AND SIM CONFIGURATION — LOGICAL CONSISTENCY REQUIRED (5p):
  network.esim_support and network.sim_configuration MUST be logically consistent.
  They cannot contradict each other:

  Rule A — India OEM site is authoritative for BOTH fields:
    Always use the OEM official India site to determine SIM configuration.
    If OEM India site says "Dual SIM (2 Nano SIMs)" or "Dual SIM (Nano-SIM, dual stand-by)":
      → sim_configuration = "Dual SIM (Nano-SIM, dual stand-by)"
      → esim_support = false (regardless of what GSMArena says)
    GSMArena may list global/international variants that include eSIM not sold in India.
    If OEM India site is silent on eSIM: esim_support = false.

  Rule B — Consistency check:
    If sim_configuration resolves to any Dual Nano-SIM variant (no mention of eSIM):
      → esim_support MUST be false.
    If esim_support = true:
      → sim_configuration must include "eSIM" (e.g. "Nano-SIM + eSIM").
    Contradictory values (esim=true + Dual Nano-SIM config) are FORBIDDEN.
    If sources conflict, defer to OEM India site. Set esim_support = false when unsure.
```

---

### C4. audio_codecs — source-explicit only

```python
AUDIO CODECS — EXPLICIT SOURCE ONLY (5q):
  audio.audio_codecs: Extract ONLY codec names that are EXPLICITLY listed in the
  source documents. Do NOT infer, assume, or fill from training knowledge.

  CORRECT: Source says "Supports LDAC, aptX Adaptive, AAC" → extract those three.
  WRONG:   Source says nothing about codecs → do NOT output MP3, AAC, FLAC, etc.
           These are standard formats that all smartphones support, but they are
           not your data to add — they must come from the source.

  If the source does not list audio codecs explicitly: output [].
  The empty list is the correct answer when codec data is absent from sources.
```

---

### C5. wifi_technologies — protocols only, no frequency bands or hotspot

```python
WIFI TECHNOLOGIES — PROTOCOLS ONLY (5r):
  connectivity.wifi_technologies must contain ONLY technology protocol names
  from the lookup_wifi_technologies table (e.g., OFDMA, MU-MIMO, MLO, WPA3,
  Beamforming, TWT, Wi-Fi Direct, 4x4 MIMO, 1024-QAM, 4096-QAM, ETH320).

  NEVER include:
    • Frequency bands: "2.4GHz", "5GHz", "6GHz" are properties of wifi_standard,
      not technologies. Do not put them in this field.
    • "Wi-Fi Hotspot": this has a dedicated boolean column connectivity.wifi_hotspot.
      If the source mentions hotspot capability, set wifi_hotspot = true and do NOT
      add "Wi-Fi Hotspot" to wifi_technologies.

  If a source lists "2.4GHz & 5GHz": set wifi_hotspot from its own evidence;
  ignore the frequency bands for wifi_technologies.
```

---

## Change D — `app/services/spec_json_builder.py`

**Fixes Issues: 4, 10**

### D1. Remove the audio_codecs minimum from `_ARRAY_MINIMUMS`

Find:
```python
_ARRAY_MINIMUMS: dict[str, int] = {
    "network.bands_4g":             6,
    "network.bands_5g":             4,
    "displays[0].display_features": 2,
    "camera_lenses":                1,
    "audio.audio_codecs":           3,
}
```

Replace with:
```python
_ARRAY_MINIMUMS: dict[str, int] = {
    "network.bands_4g":             6,
    "network.bands_5g":             4,
    "displays[0].display_features": 2,
    "camera_lenses":                1,
}
```

**Reason:** The `audio.audio_codecs: 3` minimum was encouraging Gemini to pad codec lists. Codecs should only be present when explicitly sourced, so there is no legitimate minimum.

---

### D2. Add junction array hallucination check for high-risk fields

After Step 7 (array completeness monitor), add a new Step 8:

```python
# -------------------------------------------------------------------------
# Step 8 — Junction array source sanity check (log-only, never blocking)
# For high-risk junction arrays that are prone to hallucination from training
# data, check whether ANY of the extracted values appear in the
# assembled_source_string. If none match, log a critical warning.
# This does not modify partial_json — it only surfaces problems for review.
# -------------------------------------------------------------------------
_check_junction_array_grounding(partial_json, assembled_source_string, url_registry_id)
```

Then add the following function to the file (place it near `_check_array_completeness`):

```python
# Junction arrays that are high-risk for hallucination from training data.
# For these fields, at least one value should appear in the source text.
_HIGH_RISK_JUNCTION_ARRAYS: dict[str, str] = {
    "audio.audio_codecs":               "audio",
    "connectivity.wifi_technologies":   "connectivity",
    "sensors.other_sensors":            "sensors",
}


def _check_junction_array_grounding(
    partial_json: dict,
    assembled_source_string: str,
    url_registry_id: int | None,
) -> None:
    """
    For high-risk junction arrays, warns if none of the extracted values
    appear anywhere in the assembled source string.

    A junction array where zero values appear in the source is a strong
    signal that the model hallucinated the list from training knowledge.
    This does not block the pipeline — it surfaces the problem for review.
    """
    if not assembled_source_string:
        return

    source_lower = assembled_source_string.lower()

    for field_path, section_key in _HIGH_RISK_JUNCTION_ARRAYS.items():
        # Navigate to the value
        parts = field_path.split(".")
        obj = partial_json
        for part in parts:
            if not isinstance(obj, dict):
                obj = None
                break
            obj = obj.get(part)

        if not isinstance(obj, list) or not obj:
            continue  # empty or missing — nothing to check

        # Check if at least one value appears in the source
        found_any = any(
            isinstance(v, str) and v.lower() in source_lower
            for v in obj
        )

        if not found_any:
            logger.warning(
                "Junction array grounding check: NONE of the %d values in "
                "'%s' were found in the assembled source string. "
                "This strongly suggests hallucination from training data. "
                "url_registry_id=%s. Values: %s",
                len(obj), field_path, url_registry_id,
                obj[:5],  # show first 5 items only
            )
```

---

## Change E — `app/config/ecd_disambiguation.yaml`

**Fixes Issue: 12**

### E1. Add VoNR / Vo5G terminology normalization rule

In the `disambiguation_rules` section, add:

```yaml
  - rule: "VoNR / Vo5G / Voice over 5G terminology"
    note: >
      All of the following terms mean the same thing and map to network.vo5g = true:
        "VoNR" (Voice over New Radio — the 3GPP standard name)
        "Vo5G" (Voice over 5G — marketing name)
        "Voice over 5G NR"
        "Voice over 5G"
        "VNR" (non-standard abbreviation sometimes used in transcripts)
        "supports vnr" (transcript spoken language variant)
      Extract vo5g = true when ANY of these appear in ANY source.
      Note: 5G support alone does NOT imply vo5g. The term must be explicit.
      volte and vowifi are SEPARATE boolean fields — do NOT conflate them with vo5g.
    applies_to:
      - path: network.vo5g
```

---

## Change F — Verify `app/services/normalizer.py` range constraints

**Verifies fix for Issue: 3 (body dimension rename side-effect)**

The `_RANGE_CONSTRAINTS` dict in `normalizer.py` should have been updated in a previous session. Confirm the body dimension keys are correct:

```python
"body.height":    (50,  250),   # tallest dimension ~163mm
"body.width":     (30,  150),   # horizontal dimension ~77mm
"body.thickness": (3,   30),    # depth dimension ~8mm
"body.weight":    (50,  500),
```

If any still say `body.length`, `body.breadth`, or the old `body.height` with range `(3, 30)` mapped to the wrong name, fix them to the above. This was supposed to be done in a prior session but verify it is correct.

---

## Change G — Verify `app/services/commit_orchestrator.py` and `app/services/enrichment_orchestrator.py`

**Verifies fix for Issue: 13**

### G1. commit_orchestrator.py — gpu_architecture

Search for any reference to `gpu_architecture` in the `_copy_if_present` call for the chipset section. If it still appears as a key in the copy map, remove it.

### G2. commit_orchestrator.py — cpu_high_performance

Search for `"cpu_high_performance"` as a string key (not `"cpu_high_performance_cores"`). If found anywhere in the chipset copy map or DB insert logic, rename to `"cpu_high_performance_cores"`.

### G3. enrichment_orchestrator.py — _FIELD_LABELS

Search for `"chipset.cpu_high_performance"` in `_FIELD_LABELS`. If found, rename to `"chipset.cpu_high_performance_cores"`.

---

## Dependency order

Apply strictly in this sequence:

1. **Change A** (`spec_template.yaml`) — Issues 1, 2, 3, 11. Controls what Gemini sees as the field schema. Must be first.
2. **Change B** (`extraction_examples_run_a_v2.py`) — Issues 1, 2, 3, 4, 8. Controls what Gemini sees as correct output structure. Must be second.
3. **Change C** (`extraction_run_a.py` rules) — Issues 5, 6, 7, 8, 9. New negative constraints and consistency rules.
4. **Change D** (`spec_json_builder.py`) — Issues 4, 10. Removes padding incentive; adds hallucination detection.
5. **Change E** (`ecd_disambiguation.yaml`) — Issue 12. VoNR terminology normalisation rule.
6. **Change F** (verify `normalizer.py`) — Issue 3 side-effect. Range constraint key verification.
7. **Change G** (verify `commit_orchestrator.py`, `enrichment_orchestrator.py`) — Issue 13. Stale string key cleanup.

**Before the next extraction run, also apply DB migrations (separate file):**
- Migration 14 — DROP `gpu_architecture` from `chipsets` — required before Issue 2 commit attempt
- Migration 15 — RENAME `cpu_high_performance` → `cpu_high_performance_cores` in `chipsets` — required before Issue 3 commit attempt
- Migration 16 — DELETE "Wi-Fi Hotspot" from `lookup_wifi_technologies` — required for Issue 8 normalizer cleanup
- Migration 17 — CREATE `performance_benchmarks` table — required before Issue 11 commit attempt
- Migration 18 — INSERT "Quad PDAF" into `lookup_autofocus_types` — required for Issue 9 normalizer resolution

Migrations 14 and 15 must be applied **before** any commit attempt, as the commit orchestrator will try to write to the DB columns by their new names.

---

## Issue summary table

| # | Issue | Observed Symptom | Root Cause Layer | Fixed By |
|---|---|---|---|---|
| 1 | `camera_features` per-lens, empty at root | Features inside each lens; top-level `[]` always empty | `spec_template.yaml` + EXAMPLE_FLAGSHIP both show per-lens structure | A2, A3, B2, B3 |
| 2 | `gpu_architecture` still extracted | `"gpu_architecture": "Adreno"` in output despite schema removal | `spec_template.yaml` + EXAMPLE_FLAGSHIP still define it | A1, B1, Migration 14 |
| 3 | `cpu_high_performance` wrong key | Old key name used in output; mismatch at commit | `spec_template.yaml` + EXAMPLE_FLAGSHIP use old name | A1, B1, G2, G3, Migration 15 |
| 4 | `audio_codecs` hallucinated | 17 codecs with zero source evidence | EXAMPLE_FLAGSHIP teaches codec padding; `_ARRAY_MINIMUMS` incentivises ≥3; junction arrays bypass evidence check | B5, C4, D1, D2 |
| 5 | `sensor_size_denominator: 1` from pixel size | `1.0µm` parsed as `1/1.0"` sensor format | No negative constraint: rule says what to do but not what to avoid | C1 |
| 6 | `esim_support: true` contradicts `sim_configuration` | Sources mixed across semantically linked fields | No logical consistency rule between these two fields | C3 |
| 7 | `rear_camera_setup: "Triple"` counts front camera | Front lens counted as rear camera | No definition of "rear" for this field | C2 |
| 8 | `wifi_technologies` has `"2.4GHz"`, `"Wi-Fi Hotspot"` | Invalid values in junction table; hotspot duplicated | EXAMPLE_FLAGSHIP shows hotspot there; no rule forbids frequency bands; Migration 16 not applied | B4, C5, Migration 16 |
| 9 | `autofocus_type: "PDAF"` loses specificity | "Quad PDAF - All Pixel Focus" degraded to "PDAF" | LLM generalised; "Quad PDAF" not yet in lookup DB | Migration 18 (normalizer alias already in code) |
| 10 | Hallucinated junction arrays undetectable | No log warnings for fabricated codec/sensor lists | Junction arrays skip evidence checks entirely in `spec_json_builder.py` | D2 |
| 11 | `video_capabilities` and `performance_benchmarks` absent | Fields missing from ECD → Gemini doesn't know they exist | `spec_template.yaml` had them commented out or missing | A3 |
| 12 | `vo5g` mapping inconsistent across runs | VoNR/Vo5G terminology variants not explicitly mapped | No disambiguation rule for all spoken variants | E1 |
| 13 | Stale `gpu_architecture`, `cpu_high_performance` string keys | Silent commit failure or wrong enrichment priority | `commit_orchestrator.py` and `enrichment_orchestrator.py` not swept after schema renames | G1, G2, G3 |

---

## Verification checklist after applying all changes

Run a grep across the entire codebase and confirm zero remaining occurrences of:

| Search term | Expected count | File scope |
|---|---|---|
| `gpu_architecture` | 0 | All `.py` and `.yaml` files |
| `cpu_high_performance"` (without `_cores`) | 0 | All `.py` and `.yaml` files |
| `camera_features` inside a lens schema block | 0 | `spec_template.yaml` only |
| `"Wi-Fi Hotspot"` in few-shot expected outputs | 0 | `extraction_examples_run_a_v2.py` |
| `audio.audio_codecs.*3` in `_ARRAY_MINIMUMS` | 0 | `spec_json_builder.py` |

Also confirm presence of:

| Search term | Expected | File |
|---|---|---|
| `camera_features: []` at root level | 1 | `spec_template.yaml` |
| `cpu_high_performance_cores: null` | 1 | `spec_template.yaml` |
| `video_capabilities:` block | 1 | `spec_template.yaml` |
| `performance_benchmarks:` block | 1 | `spec_template.yaml` |
| `"camera_features"` at root of expected_output | 1 | `extraction_examples_run_a_v2.py` |
| `_check_junction_array_grounding` | 1 | `spec_json_builder.py` |
