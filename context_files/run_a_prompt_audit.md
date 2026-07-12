# Run A Prompt Audit — Redundancy Removal

## Purpose

This document tells Antigravity exactly what to change in the Run A prompt system after the normalizer, gap analyzer, and enrichment upgrades (Roadmap v2). Each change has a reason grounded in the new pipeline design.

**Files in scope:**

- `app/services/extraction_run_a.py` — `_EXTRACTION_RULES` string
- `app/services/ecd_generator.py` — `_build_critical_rules_block()` and `_build_lookup_values_block()`
- `app/config/ecd_disambiguation.yaml` — disambiguation rules section
- `app/config/extraction_examples_run_a_v2.py` — `EXAMPLE_FLAGSHIP` expected output

**Files NOT touched:**

- `extraction_schema_run_a.py` — output format fields are never removed per the brief
- `spec_template.yaml` — not changing
- `EXAMPLE_FOLDABLE`, `EXAMPLE_BUDGET` — no changes needed

---

## Decision framework used

Three categories determine what happens to each prompt instruction:

- **REMOVE** — The pipeline now handles this unconditionally and the LLM's extracted value is either hardcoded over or never used. Keeping the instruction wastes tokens and teaches the LLM to invent evidence for rule-based defaults.
- **MODIFY** — The instruction is partially right but needs to reflect the new pipeline reality.
- **KEEP** — The normalizer is a safety net; the primary prevention is the prompt instruction. Removing it would degrade extraction quality even though the normalizer would catch the error.

---

## File 1 — `app/services/extraction_run_a.py`

### `_EXTRACTION_RULES` string

---

#### ❌ REMOVE — `SAR VALUES — INDIA STANDARD` rule

**Current text:**

```
SAR VALUES — INDIA STANDARD: India uses 0 mm separation (tec.fptc.gov.in). \
GSMArena SAR values use EU 10 mm separation — NOT India values.
```

**Reason:** SAR head and body are now `enrich_always` — a dedicated Gemini grounded query targeting `tec.fptc.gov.in` runs for every phone regardless of tier, and its result is the authoritative value. Any LLM-extracted SAR from Run A (which would come from GSMArena using EU 10mm standard) would be wrong anyway and will be overridden by enrichment. Telling the LLM to extract SAR therefore wastes its attention and creates false evidence entries for a field that will be replaced. **Replace with** the new DO NOT EXTRACT rule below.

**Replace with:**

```
SAR VALUES — DO NOT EXTRACT:
  certifications.sar_head and certifications.sar_body: Leave both null.
  SAR values for India (0mm separation) are always fetched during enrichment
  from tec.fptc.gov.in. GSMArena SAR values use EU 10mm standard and are
  never valid for India. Do not extract from any source.
```

---

#### ❌ REMOVE — `BIS CERTIFICATION AND WIDEVINE DEFAULTS` rule (at the bottom of `_EXTRACTION_RULES`)

**Current text:**

```
BIS CERTIFICATION AND WIDEVINE DEFAULTS (reinforce 5l and 5s):
  BIS CERTIFICATION: Always output {\"value\": true} with NO _source tag.
  BIS is mandatory for all India phones — the rule IS the evidence. Never null.

  WIDEVINE: Default for phones launched 2017 or later:
    widevine_level → {\"value\": \"L1\"} with NO _source tag.
    widevine_support → {\"value\": true} with NO _source tag.
    Do not search for evidence. Do not output null. The rule is the source.
    Pre-2017 → extract from source, null if absent.
```

**Reason:** Both are handled unconditionally by the normalizer and never need LLM extraction:

- `bis_certification` — normalizer Step 8.6 hardcodes `true` for every phone, overriding anything the LLM outputs. Teaching the LLM to inject a sourceless true value is bad practice that trains it to manufacture evidence.
- `widevine_support` / `widevine_level` — normalizer Step 4 pre-fill sets `true` / `"L1"` for all phones >= 2017 (100% of the catalog). The enrichment policy marks `widevine_level` as a defensive-only `enrich` fallback for edge cases. The LLM should output null; the normalizer fills it.

**Replace with:**

```
BIS AND WIDEVINE — DO NOT EXTRACT:
  certifications.bis_certification: Leave null. Normalizer sets true unconditionally.
  certifications.widevine_support: Leave null. Normalizer sets true for all phones >= 2017.
  certifications.widevine_level: Leave null. Normalizer sets "L1" for all phones >= 2017.
  Do not output evidence-free values for these fields. Null is the correct extraction output.
```

---

#### ✏️ MODIFY — `CHIPSET — ALWAYS EXTRACT ALL FIELDS (5b)`

**Current text:**

```
CHIPSET — ALWAYS EXTRACT ALL FIELDS (5b):
  Always extract all available chipset fields from source data.
  The normalizer checks if the chipset already exists in the DB by name.
  If it exists, the DB values will override your extracted values before commit.
  If it does not exist, your extracted values create the new chipset record.
  Do NOT skip chipset extraction assuming it is already in the database.
  Extract all: chipset_name, fabrication_node, number_of_cores,
               cpu_ultra_high_performance_cores, cpu_efficiency_cores,
               cpu_high_performance_cores (null for dual-cluster),
               gpu_name, gpu_unit_count, gpu_unit_type, npu_details, npu_tops.
```

**Reason:** The new normalizer Step 4 chipset DB-injection branch changes the fate of every chipset detail field:

- **Known chipset (in DB):** All detail fields (`fabrication_node`, `number_of_cores`, `cpu_*_cores`, `gpu_name`, `gpu_unit_count`, `gpu_unit_type`, `npu_details`, `npu_tops`) are overwritten with DB values regardless of what the LLM extracted. LLM values are discarded.
- **New chipset (not in DB):** Pipeline sets `new_chipset_detected = true` and leaves all detail fields null. Admin fills them manually in Admin UI. LLM values are still discarded.
- **`cpu_clock_speed`:** Phone-specific (OEM bins chipsets). Not in the chipset DB row (intentionally excluded from injection list). Gap analyzer enriches it per-phone if null. LLM should extract if stated in source.
- **`gpu_clock_speed`:** Existing rule 5d says DO NOT EXTRACT — this is still correct. Leave null, enrichment fills it per-phone.
- **`chipset_name`:** MUST be extracted — it is the lookup key for DB injection.

**Replace with:**

```
CHIPSET — EXTRACT NAME AND CLOCK SPEED ONLY (5b):
  chipset_name: MUST extract. This is the DB lookup key. Apply part-number stripping (rule 5a).
  cpu_clock_speed: Extract if explicitly stated in source. This is phone-specific (OEMs bin
    the same chipset at different clock speeds across different phones).
  Leave ALL other chipset fields null:
    fabrication_node, number_of_cores, cpu_ultra_high_performance_cores, cpu_efficiency_cores,
    cpu_high_performance_cores, cpu_architecture, gpu_name, gpu_unit_count, gpu_unit_type,
    gpu_clock_speed, npu_details, npu_tops.
  For known chipsets: normalizer injects all these from the chipset DB, overriding anything extracted.
  For new chipsets: admin fills these via Admin UI after the pipeline flags new_chipset_detected.
  In both cases your extracted values for these fields are never committed — leave them null.
```

---

#### ❌ REMOVE — Old `CPU CORE CLASSIFICATION (5i)` — REPLACED with new rule below

**Current text:**

```
CPU CORE CLASSIFICATION (5i):
  chipset.cpu_ultra_high_performance_cores: The high-clock Performance cluster.
    Cortex-A78, A710, A720, X-series (X1, X2, X3, X4) = Performance cores.
  chipset.cpu_efficiency_cores: The low-power Efficiency cluster.
    Cortex-A55, A510, A520, A53 = Efficiency cores.
  chipset.cpu_high_performance_cores: The mid-tier cluster.
    ONLY for tri-cluster designs (Snapdragon 8 Gen 2+, Dimensity 9300+).
    NULL for all standard dual-cluster (big.LITTLE) chipsets.
  If you do not know which core type a specific model belongs to, leave the field null.
  It will be corrected in Admin UI during the first-time chipset setup.
```

**Reason:** This rule has multiple classification errors (A6x missing entirely, Kryo scope wrong, Apple codename approach unusable in extraction context, Oryon scope too narrow). Replace with the verified rule below. Since rule 5b now tells the LLM to leave all CPU core fields null regardless, this rule is strictly for the chipset DB admin entry context — but if it remains, it must be correct.

**➕ ADD — New `CPU CORE CLASSIFICATION (5i)` to replace old rule**

This is the corrected replacement text to INSERT in `_EXTRACTION_RULES` in place of the old 5i block:

```
CPU CORE CLASSIFIER — HIERARCHICAL LOGIC (5i):
  Apply these rules in priority order. Stop at the first matching rule.
  Classify each core cluster into one of three tiers:
    [ULTRA]  → cpu_ultra_high_performance_cores  (prime/X-series, highest-clock cluster)
    [PERF]   → cpu_high_performance_cores         (mid-tier cluster — tri-cluster only, else null)
    [EFF]    → cpu_efficiency_cores               (low-power cluster)

  RULE 1 — ARM Cortex-X series (unambiguously ULTRA):
    Any core starting with "Cortex-X" (X1, X2, X3, X4, X925, X1-Extreme etc.) → [ULTRA]
    These are Prime/Ultra-Prime cores. Always the highest-clocked cluster.

  RULE 2 — ARM Cortex-A series (classify by number range):
    A7x (A72, A73, A75, A76, A77, A78, A710, A715, A720, A725, A78C, A78AE) → [PERF]
      In a standard dual-cluster design: these are the PERF/big cluster → [PERF] slot
      In a tri-cluster design as the middle tier → [PERF] slot
      In an All-Big design filling the efficiency slot (Dimensity 9400) → [PERF] slot
      See Rules 4–5 for which slot applies.
    A5x (A53, A55, A510, A520) → [EFF] always.
    A3x / A7 (A35, A37, A7) → [EFF] always (old 32-bit efficiency-class cores).

  RULE 3 — Qualcomm Oryon (found in any chipset where the spec says "Oryon"):
    Oryon Phoenix L (Prime cores, typically 2 cores) → [ULTRA]
    Oryon Phoenix M (Performance cores, typically 6 cores) → [PERF]
    No Efficiency cores — cpu_efficiency_cores = null (mandatory, not optional).
    Applies to: Snapdragon 8 Elite (Gen 4, Gen 5)

  RULE 4 — Apple (always 2-cluster, always 6 cores total):
    2 ultra_high-performance cores (P-cores) → [ULTRA]
    4 energy-efficient cores (E-cores) → [EFF]
    cpu_high_performance_cores = null (Apple never uses tri-cluster).
    Apple internal core codenames never appear in consumer spec sheets.
    Classify purely by count: 2 cores = ULTRA, 4 cores = EFF.

  RULE 5 — MediaTek All-Big designs (Dimensity 9300, 9400):
    These chipsets have no traditional efficiency cores. cpu_efficiency_cores = null ALWAYS.
    Never force a big/performance Cortex-A core into the efficiency field for these chips.

    Dimensity 9300:
      4×Cortex-X4 → [ULTRA]
      4×Cortex-A720 → [PERF]
      cpu_efficiency_cores = null

    Dimensity 9400:
      1×Cortex-X925 (up to 3.62 GHz) → [ULTRA]
      3×Cortex-X4 → [ULTRA] as well (second ULTRA group, same slot category)
      4×Cortex-A720 → [PERF]
      cpu_efficiency_cores = null
      Note: Dimensity 9400 has NO efficiency cores. All 8 cores are performance-class.
      The 4×Cortex-A720 run at lower clock than the X-series but are still A7x generation
      performance cores — they go in cpu_high_performance_cores, not efficiency.

  RULE 6 — Qualcomm Kryo legacy naming (Kryo 2xx–4xx era only):
    Kryo Prime (single boosted core, if present) → [ULTRA]
    Kryo Gold (performance cluster) → [PERF]
    Kryo Silver (efficiency cluster) → [EFF]
    Applies ONLY to Kryo 200–490 series (~2017–2021, Snapdragon 6xx–8xx Gen 0 era).
    Kryo 5xx and newer use direct Cortex-X/A naming — apply Rule 1/2 instead.

  RULE 7 — Samsung Exynos custom cores:
    "Mongoose" / "Exynos M" series cores → [ULTRA]
    Paired standard Cortex-A efficiency cores → apply Rule 2 for those.

  RULE 8 — Fallback:
    If the core name matches none of the above, leave the field null.
    Admin fills it manually via chipset DB entry.
```

---

#### ❌ REMOVE — `CPU CORE FIELDS — FULL CLUSTER DESCRIPTION REQUIRED` rule (near bottom of `_EXTRACTION_RULES`)

**Current text:**

```
CPU CORE FIELDS — FULL CLUSTER DESCRIPTION REQUIRED:
  cpu_ultra_high_performance_cores and cpu_efficiency_cores must be the FULL cluster
  description string, not a bare integer count.
  CORRECT: "4x2.40 GHz Cortex-A78" | "2x3.36 GHz Oryon V2"
  WRONG:   4  (bare count is useless without clock speed and core name)
  Source format "Octa-core (4x2.40 GHz Cortex-A78 & 4x1.95 GHz Cortex-A55)":
    cpu_ultra_high_performance_cores = "4x2.40 GHz Cortex-A78"
    cpu_efficiency_cores = "4x1.95 GHz Cortex-A55"
    cpu_high_performance_cores = null (dual-cluster design)
```

**Reason:** Rule 5b (modified above) now tells the LLM to leave all CPU core fields null — they are DB-injected or admin-filled. Since the LLM is no longer asked to extract these fields, this format guide is dead code. The new 5i classifier rule above is for admin reference when populating the chipset DB, not for extraction. The "full cluster description" format guidance is still valid for admin use — it stays in the chipset DB entry Admin UI documentation, not in the extraction prompt.

---

#### ✅ KEEP (unchanged) — All other rules

The following rules must not be touched. In all cases the normalizer operates as a safety net but the primary quality gate is the prompt instruction. Removing any of these would degrade extraction quality:

| Rule                                                 | Why keep                                                                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| CAMERA FEATURES (top)                                | Primary classification gate between lens-level and phone-level features                                        |
| AI FEATURES                                          | Prevents hallucinated AI feature lists                                                                         |
| CELLULAR FEATURES                                    | Prevents SA/NSA/VoLTE conflation                                                                               |
| LOOKUP VALUES                                        | Without this, normalizer falls back to fuzzy matching, creating staging queue noise                            |
| STORAGE AND RAM — GB                                 | Normalizer Step 6 strips unit suffixes but does zero conversion; wrong unit = wrong value                      |
| CHARGER IN BOX — INDIA UNIT                          | Normalizer cannot determine India retail policy                                                                |
| BAND FORMAT — ALWAYS PREFIX                          | Bands without prefix produce wrong FK lookups                                                                  |
| FORBIDDEN — NEVER EXTRACT (ppi, sensor_size_decimal) | Run C computes these; extraction contamination breaks the pipeline                                             |
| VOLTE / VOWIFI / VO5G                                | Three distinct boolean fields; easy to conflate                                                                |
| HEADPHONE JACK                                       | Must always be true/false, never null; normalizer Step 8.7 handles null but extraction should be correct first |
| WIFI HOTSPOT                                         | Default-true logic; prompt ensures correct extraction before normalizer guard                                  |
| WIFI STANDARD FORMAT                                 | Canonical format required for FK lookup                                                                        |
| BANDS_2G AND BANDS_3G                                | Plain text, not junction arrays — format matters                                                               |
| FINGERPRINT SENSOR                                   | Free-text field, no FK                                                                                         |
| CHIPSET NAME — STRIP PART NUMBERS (5a)               | Critical for DB lookup; wrong name = missed injection                                                          |
| CPU ARCHITECTURE — DO NOT EXTRACT (5c)               | Still valid; enrichment fills this from manufacturer datasheets                                                |
| GPU CLOCK SPEED — DO NOT EXTRACT (5d)                | Still valid; enrichment fills per-phone                                                                        |
| CAMERA SENSOR TYPE (5e)                              | Prevents brand name in technology field                                                                        |
| OPTICAL ZOOM (5f)                                    | Prevents main/ultra-wide from getting optical zoom values                                                      |
| SPEAKER POSITIONS (5g)                               | Step 8.8 derives positions from count if null; this prevents a wrong first extraction                          |
| CHARGING VOLTAGE AND AMPERAGE (5h)                   | Prevents calculated/guessed values                                                                             |
| CAMERA FEATURES — PHONE-LEVEL (5j)                   | Step 3.5 reads lens count from extraction; correct lenses = correct count                                      |
| PERFORMANCE BENCHMARKS (5k)                          | Complex multi-source averaging logic                                                                           |
| VIDEO RESOLUTION NORMALIZATION (5m)                  | Pre-normalization formatting                                                                                   |
| SENSOR SIZE DENOMINATOR (5n)                         | Strict format; wrong source = wrong denominator                                                                |
| REAR CAMERA SETUP                                    | Step 3.5 corrects the count but correct extraction reduces issue-log noise                                     |
| ESIM AND SIM CONFIGURATION (5p)                      | Source disambiguation for India vs global                                                                      |
| AUDIO CODECS (5q)                                    | devicespecifications.com is in Run A sources; LLM should extract from it                                       |
| WIFI TECHNOLOGIES (5r)                               | Prevents frequency bands in protocol array                                                                     |
| VARIANTS — OEM OFFICIAL ONLY (5s)                    | Most critical accuracy rule; normalizer cannot recover from extra variants                                     |
| BODY BUTTONS (5t)                                    | Step 8.9 cleans up but prompt prevents the mistake first                                                       |
| DISPLAY FEATURES (5u)                                | Prevents IP/Widevine in display_features array                                                                 |
| EXTRA_FEATURES vs CAMERA_FEATURES (5v)               | Prevents overlap between two lists                                                                             |
| AUTOFOCUS SPECIFICITY (5w)                           | Prevents degrading Quad PDAF to PDAF                                                                           |
| MACRO AND DEPTH LENS (5x)                            | Prevents phantom lens entries                                                                                  |
| FRONT CAMERA SHAPE vs POSITION (5y)                  | Two different fields, commonly conflated                                                                       |
| AI CAPABILITIES (5z)                                 | Prevents hallucinated AI feature lists                                                                         |
| STRUCTURAL FIELDS — NO \_source WRAPPER              | Schema contract                                                                                                |
| SENSOR DEDUPLICATION — COMPASS                       | Canonical name enforcement                                                                                     |
| DISPLAY FEATURES — EXCLUSIONS                        | Prevents numeric fields from appearing in features array                                                       |
| BIOMETRICS — EXACT LOOKUP VALUES                     | FK lookup requires exact strings                                                                               |
| UNLOCK METHODS — ALWAYS INCLUDE DEFAULTS             | Android always has PIN/Pattern/Password/Swipe                                                                  |
| VIDEO RESOLUTIONS vs SLOW MOTION                     | FPS split rule                                                                                                 |
| SLOW MOTION RESOLUTIONS                              | Prevents regular video fps in slow_motion field                                                                |
| VARIANT DEDUPLICATION                                | Prevents duplicate SKUs                                                                                        |
| VIDEO RESOLUTIONS — ONLY FROM SOURCE                 | Prevents chipset-tier inference                                                                                |
| LTEPP IN LOCATION SERVICES                           | Specific OEM India site feature                                                                                |

---

## File 2 — `app/services/ecd_generator.py`

### `_build_critical_rules_block()` function

#### ✏️ MODIFY — Rule 8 (SAR)

**Current text (inside the multi-line string):**

```
8. SAR: India = 0mm separation. GSMArena = EU 10mm. Never use GSMArena SAR for India.
```

**Reason:** Same as the SAR removal in \_EXTRACTION_RULES. SAR is `enrich_always`. LLM should not extract it.

**Replace with:**

```
8. SAR: Do not extract sar_head or sar_body. Both are filled by enrichment from
   tec.fptc.gov.in. GSMArena SAR uses EU 10mm separation — never valid for India.
   Leave both null.
```

---

### `_build_lookup_values_block()` function

#### ✏️ MODIFY — Widevine comment line

**Current text:**

```
certifications.widevine_level — see BIS/WIDEVINE rule (default L1 for phones >= 2017, no source needed):
  "L1" | "L2" | "L3"
```

**Reason:** The BIS/Widevine extraction rule has been replaced with a DO NOT EXTRACT rule. The comment is now misleading. The lookup values list should still stay (in case of edge-case phones) but the comment must reflect the new directive.

**Replace comment with:**

```
certifications.widevine_level — Leave null during extraction. Normalizer defaults to "L1" for
all phones >= 2017. Lookup values listed for reference only:
  "L1" | "L2" | "L3"
```

---

## File 3 — `app/config/ecd_disambiguation.yaml`

### `disambiguation_rules` section

#### ❌ REMOVE — `BIS certification` disambiguation rule

**Current entry:**

```yaml
- rule: "BIS certification"
  note: Always true — BIS/MTCTE is mandatory for all phones sold in India. See rule 5l.
  applies_to:
    - path: certifications.bis_certification
```

**Reason:** With the extraction instruction changed to DO NOT EXTRACT, there is no extraction-phase decision to disambiguate. The normalizer Step 8.6 handles this unconditionally. Having a disambiguation rule for a field the LLM is told to leave null is dead YAML.

---

#### ✅ KEEP ALL OTHER disambiguation rules unchanged

All other rules address genuine extraction-phase decisions that the normalizer cannot resolve on its own:

- Source priority for eSIM/SIM config (OEM India wins over GSMArena global)
- Wireless charging India variants
- India-only variants (OEM source only)
- Camera features at phone level
- Video resolution normalization
- Benchmark rounding
- VoNR/Vo5G terminology mapping
- All Dolby Atmos, LTPO, OIS, USB ambiguity rules

---

## File 4 — `app/config/extraction_examples_run_a_v2.py`

### `EXAMPLE_FLAGSHIP` — `expected_output` section only

The few-shot example output is the strongest signal to the LLM. If it contradicts the new rules, the LLM ignores the rules and copies the example. Every changed rule must be reflected in the example.

> **Important:** Do NOT modify `input_excerpt`. The SAR/Widevine/chipset lines can stay in the input — the LLM needs to learn to _ignore_ them for those specific fields, and keeping them in input while showing null in output is the correct teaching signal.

---

#### ❌ SET TO NULL — `certifications.sar_head`

**Current:** `{"value": 1.26, "_source": {"raw_id": 15, "evidence_text": "SAR head: 1.26 W/kg"}}`

**Change to:** `null`

**Reason:** DO NOT EXTRACT rule added. Showing an extracted SAR value contradicts the new instruction.

---

#### ❌ SET TO NULL — `certifications.sar_body`

**Current:** `{"value": 0.64, "_source": {"raw_id": 15, "evidence_text": "SAR body: 0.64 W/kg"}}`

**Change to:** `null`

**Reason:** Same as sar_head.

---

#### ❌ SET TO NULL — `certifications.widevine_support`

**Current:** `{"value": True}`

**Change to:** `null`

**Reason:** DO NOT EXTRACT rule added. The no-source wrapper version (`{"value": True}` without `_source`) was already teaching the LLM to output sourceless values, which is bad practice regardless. Normalizer handles this.

---

#### ❌ SET TO NULL — `certifications.widevine_level`

**Current:** `{"value": "L1"}`

**Change to:** `null`

**Reason:** Same as widevine_support.

---

#### ❌ SET TO NULL — `certifications.bis_certification`

**Current:** `{"value": True}`

**Change to:** `null`

**Reason:** DO NOT EXTRACT rule added. Normalizer Step 8.6 handles unconditionally.

---

#### ❌ SET TO NULL — `chipset.gpu_clock_speed`

**Current:** `{"value": 1200.00, "_source": {"raw_id": 15, "evidence_text": "GPU clock: 1200 MHz"}}`

**Change to:** `null`

**Reason:** Existing rule 5d (DO NOT EXTRACT gpu_clock_speed) was already in the prompt, but the example contradicted it — this is a pre-existing inconsistency. Fix to align example with the existing rule 5d. Enrichment fills this per-phone.

---

#### ❌ SET TO NULL — `chipset.npu_details`

**Current:** `{"value": "Qualcomm Hexagon NPU", "_source": {"raw_id": 12, "evidence_text": "Qualcomm Hexagon NPU for on-device AI"}}`

**Change to:** `null`

**Reason:** New rule 5b — DB-injected for known chipsets.

---

#### ❌ SET TO NULL — `chipset.npu_tops`

**Current:** `{"value": 72.5, "_source": {"raw_id": 12, "evidence_text": "45 TOPS on-device AI performance — updated: 72.5 TOPS confirmed"}}`

**Change to:** `null`

**Reason:** New rule 5b — DB-injected for known chipsets.

---

#### ✏️ FIX `sensor_type` on three Samsung lenses — `"ISOCELL"` → `"BSI CMOS"`

**Pre-existing inconsistency between rule 5e and the example output. Verified in cross-review.**

Rule 5e states explicitly:

> `"ISOCELL"` → Samsung's product family name, not a sensor technology type. Correct mapping: `sensor_model = "Samsung ISOCELL HP2"`, `sensor_type = "BSI CMOS"`.

EXAMPLE_FLAGSHIP currently outputs `"ISOCELL"` as `sensor_type` on three Samsung lenses, directly contradicting rule 5e and training the LLM to repeat the mistake.

**Main lens (`Samsung ISOCELL HP2`):**

- Current: `"sensor_type": {"value": "ISOCELL", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL HP2 sensor"}}`
- Change to: `"sensor_type": {"value": "BSI CMOS", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL HP2 sensor"}}`

**Ultra-wide lens (`Samsung ISOCELL JN3`):**

- Current: `"sensor_type": {"value": "ISOCELL", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL JN3 sensor"}}`
- Change to: `"sensor_type": {"value": "BSI CMOS", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL JN3 sensor"}}`

**Front lens (`Samsung ISOCELL 3LU`):**

- Current: `"sensor_type": {"value": "ISOCELL", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL 3LU sensor"}}`
- Change to: `"sensor_type": {"value": "BSI CMOS", "_source": {"raw_id": 15, "evidence_text": "Samsung ISOCELL 3LU sensor"}}`

The `evidence_text` stays the same in all three — the source correctly names the Samsung ISOCELL product family which implies BSI CMOS technology. Only `value` changes. The Telephoto (Sony IMX754, `"CMOS"`) and Periscope (Sony IMX854, `"CMOS"`) lenses are already correct and unchanged.

---

#### ✏️ FIX evidence attribution on `ram_type`, `ram_frequency`, `storage_type` — all three variants

**Pre-existing wrong evidence attribution. Verified in cross-review.**

`ram_type` (`"LPDDR5X"`), `ram_frequency` (`4.8`), and `storage_type` (`"UFS 4.0"`) are all currently attributed to raw_id=12 with launch price text as evidence. The actual data comes from raw_id=15 which contains `"LPDDR5X RAM"`, `"RAM frequency: 4.8 GHz"`, and `"UFS 4.0 internal storage"`. raw_id=12's launch price text (`"Starting at ₹1,32,999 for 12GB/256GB"` etc.) says nothing about memory type, frequency, or storage type.

This applies identically to all three variant objects. For each variant, make these three `_source` changes:

**`ram_type`** (current evidence is the launch price string per variant):

- Change `_source` to: `{"raw_id": 15, "evidence_text": "LPDDR5X RAM"}`

**`ram_frequency`** (current evidence is the launch price string per variant):

- Change `_source` to: `{"raw_id": 15, "evidence_text": "RAM frequency: 4.8 GHz"}`

**`storage_type`** (current evidence is the launch price string per variant):

- Change `_source` to: `{"raw_id": 15, "evidence_text": "UFS 4.0 internal storage"}`

`ram_capacity`, `storage_capacity`, `launch_price`, `is_base_variant`, and `expandable_storage` are correctly attributed to raw_id=12 and must not be touched.

---

## Section 5 — CPU core field renames (all files)

These renames apply everywhere the three CPU core fields appear. DB migration 45 has already been applied. Antigravity must apply all code-file renames before any chipset-related code runs.

**Rename map:**

| Old name                     | New name                           | Meaning                              |
| ---------------------------- | ---------------------------------- | ------------------------------------ |
| `cpu_high_performance_cores` | `cpu_ultra_high_performance_cores` | Prime/X-series cores (highest clock) |
| `cpu_performance_cores`      | `cpu_high_performance_cores`       | Mid-tier cluster (tri-cluster only)  |
| `cpu_efficiency_cores`       | `cpu_efficiency_cores`             | No change                            |

**DB — already done (Migration 45, 2026-05-14):**

- `mobile_specs.chipsets`: both columns renamed ✅
- `pipeline.gap_enrichment_policy`: both field_path rows updated ✅

**Backend code files — Antigravity must apply:**

### `app/config/extraction_schema_run_a.py`

In both `ChipsetData` and `SimpleChipsetData`:

- Rename field `cpu_high_performance_cores` → `cpu_ultra_high_performance_cores`
- Rename field `cpu_performance_cores` → `cpu_high_performance_cores`

### `app/config/spec_template.yaml`

In the chipset block:

- Rename key `cpu_high_performance_cores` → `cpu_ultra_high_performance_cores`
- Rename key `cpu_performance_cores` → `cpu_high_performance_cores`

### `app/services/normalizer.py`

In the chipset DB-injection column list (the tuple of column names in the injection branch — see Section 3.1 of pipeline_upgrades_roadmap_v2_fixed.md):

- Rename `"cpu_high_performance_cores"` → `"cpu_ultra_high_performance_cores"`
- Rename `"cpu_performance_cores"` → `"cpu_high_performance_cores"`

### `app/config/field_mapping.py`

Search for any string literal `"cpu_high_performance_cores"` or `"cpu_performance_cores"` in `SCALAR_FK_MAP`, `ARRAY_FK_MAP`, `FIELD_PRIORITY_MAP`, `FIELD_SITE_HINTS`, or any other dict — rename both.

### `app/services/commit_orchestrator.py`

Search for `"cpu_high_performance_cores"` and `"cpu_performance_cores"` in the chipset copy map (the dict that maps JSON keys to DB column names). Rename both.

### `app/services/enrichment_orchestrator.py`

Search for `"chipset.cpu_high_performance_cores"` and `"chipset.cpu_performance_cores"` in `_FIELD_LABELS` or any other constant. Rename both.

### `app/services/gap_analyzer.py`

Search for any hardcoded string `"chipset.cpu_high_performance_cores"` or `"chipset.cpu_performance_cores"`. Rename both. (Most gap analyzer logic now reads from `gap_enrichment_policy` table, but there may be hardcoded fallback paths.)

### Context/doc files (low priority, for correctness):

These are documentation files that Antigravity reads for context. Not runtime code, but should be updated for consistency. Apply the same rename map to:

- `raw_pipeline_dev/context_files/backend_changes_for_antigravity.md`
- `raw_pipeline_dev/context_files/system_prompt_compression_for_antigravity.md`
- `raw_pipeline_dev/context_files/pipeline_upgrades_roadmap_v2_fixed.md`
- (Archive files `extraction_templates_v1.md`, `extraction_templates_v4.md` — optional, they are historical)

---

## Summary table

| File                              | Location                           | Action        | Fields / Rules affected                                                                                 |
| --------------------------------- | ---------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------- |
| `extraction_run_a.py`             | `_EXTRACTION_RULES`                | REMOVE        | `SAR VALUES — INDIA STANDARD`                                                                           |
| `extraction_run_a.py`             | `_EXTRACTION_RULES`                | REPLACE       | `SAR VALUES — INDIA STANDARD` → new DO NOT EXTRACT rule                                                 |
| `extraction_run_a.py`             | `_EXTRACTION_RULES`                | REMOVE        | `BIS CERTIFICATION AND WIDEVINE DEFAULTS`                                                               |
| `extraction_run_a.py`             | `_EXTRACTION_RULES`                | REPLACE       | `BIS CERTIFICATION AND WIDEVINE DEFAULTS` → new DO NOT EXTRACT rule                                     |
| `extraction_run_a.py`             | `_EXTRACTION_RULES`                | MODIFY        | `CHIPSET — ALWAYS EXTRACT ALL FIELDS (5b)` → narrow to chipset_name + cpu_clock_speed only              |
| `extraction_run_a.py`             | `_EXTRACTION_RULES`                | REMOVE        | `CPU CORE CLASSIFICATION (5i)` old block                                                                |
| `extraction_run_a.py`             | `_EXTRACTION_RULES`                | ADD           | New `CPU CORE CLASSIFIER — HIERARCHICAL LOGIC (5i)` with 8 verified rules (replaces old rule)           |
| `extraction_run_a.py`             | `_EXTRACTION_RULES`                | REMOVE        | `CPU CORE FIELDS — FULL CLUSTER DESCRIPTION REQUIRED` entire block                                      |
| `ecd_generator.py`                | `_build_critical_rules_block()`    | MODIFY        | Rule 8 — change SAR note to DO NOT EXTRACT                                                              |
| `ecd_generator.py`                | `_build_lookup_values_block()`     | MODIFY        | Widevine comment line only                                                                              |
| `ecd_disambiguation.yaml`         | `disambiguation_rules`             | REMOVE        | `BIS certification` rule entry                                                                          |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.cpu_architecture`                                                                              |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.fabrication_node`                                                                              |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.number_of_cores`                                                                               |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.cpu_ultra_high_performance_cores`                                                              |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.cpu_high_performance_cores`                                                                    |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.gpu_name`                                                                                      |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.gpu_unit_count`                                                                                |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.gpu_unit_type`                                                                                 |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.gpu_clock_speed` (pre-existing inconsistency with rule 5d)                                     |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.npu_details`                                                                                   |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `chipset.npu_tops`                                                                                      |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `certifications.sar_head`                                                                               |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `certifications.sar_body`                                                                               |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `certifications.widevine_support`                                                                       |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `certifications.widevine_level`                                                                         |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | SET NULL      | `certifications.bis_certification`                                                                      |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | FIX value     | `camera_lenses[Main].sensor_type`: `"ISOCELL"` → `"BSI CMOS"` (pre-existing contradiction with rule 5e) |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | FIX value     | `camera_lenses[Ultra-wide].sensor_type`: `"ISOCELL"` → `"BSI CMOS"` (same)                              |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | FIX value     | `camera_lenses[Front].sensor_type`: `"ISOCELL"` → `"BSI CMOS"` (same)                                   |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | FIX `_source` | `variants[0,1,2].ram_type`: evidence raw_id 12 → 15, text → `"LPDDR5X RAM"`                             |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | FIX `_source` | `variants[0,1,2].ram_frequency`: evidence raw_id 12 → 15, text → `"RAM frequency: 4.8 GHz"`             |
| `extraction_examples_run_a_v2.py` | `EXAMPLE_FLAGSHIP.expected_output` | FIX `_source` | `variants[0,1,2].storage_type`: evidence raw_id 12 → 15, text → `"UFS 4.0 internal storage"`            |

| **DB** | `mobile_specs.chipsets` | RENAME COLUMN | `cpu_high_performance_cores` → `cpu_ultra_high_performance_cores` ✅ (Migration 45, done) |
| **DB** | `mobile_specs.chipsets` | RENAME COLUMN | `cpu_performance_cores` → `cpu_high_performance_cores` ✅ (Migration 45, done) |
| **DB** | `pipeline.gap_enrichment_policy` | UPDATE rows | field_path values updated ✅ (done) |
| `extraction_schema_run_a.py` | `ChipsetData` + `SimpleChipsetData` | RENAME fields | `cpu_high_performance_cores` → `cpu_ultra_high_performance_cores`; `cpu_performance_cores` → `cpu_high_performance_cores` |
| `spec_template.yaml` | chipset block | RENAME keys | Same two renames |
| `normalizer.py` | chipset injection column list | RENAME strings | Same two renames |
| `field_mapping.py` | all dicts | RENAME string keys | Same two renames wherever they appear |
| `commit_orchestrator.py` | chipset copy map | RENAME string keys | Same two renames |
| `enrichment_orchestrator.py` | `_FIELD_LABELS` | RENAME string keys | `"chipset.cpu_high_performance_cores"` → `"chipset.cpu_ultra_high_performance_cores"`; `"chipset.cpu_performance_cores"` → `"chipset.cpu_high_performance_cores"` |
| `gap_analyzer.py` | any hardcoded field paths | RENAME strings | Same two renames if present |

**Total: 4 rules removed + 1 rule replaced with corrected version (5i) + 3 rule replacements (SAR, BIS/Widevine, 5b) + 1 rule modified (ECD rule 8) + 1 comment modified + 16 example null fields + 3 example value corrections (sensor_type) + 9 example evidence corrections + 2 DB column renames ✅ (Migration 45) + 2 live DB policy rows updated ✅ + 7 code files with field renames (Antigravity).**

---

## Cross-review verdict — what was raised and whether it was accepted

| Issue raised                                                                                            | Accepted                  | Reason                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Issue 1 — Three new foldable lens types (`Front (Cover Display)` etc.) missing from lookup values block | **REJECTED**              | Verified against live DB: `lookup_lens_types` has exactly 7 rows, none of the three claimed types exist. Reviewer cited migrations 39b and 40 which do not exist in `Database_migration.md`. Fabricated. |
| Issue 2 — Extend rule 5y for foldable front camera position                                             | **REJECTED**              | Predicated entirely on Issue 1. The lens types that would trigger this rule do not exist in the DB. No extension needed.                                                                                 |
| Issue 3 — `sensor_type` ISOCELL → BSI CMOS on Samsung lenses                                            | **ACCEPTED**              | Confirmed against rule 5e and EXAMPLE_FLAGSHIP output. Three Samsung lenses show `"ISOCELL"` when they should show `"BSI CMOS"`. Added to audit.                                                         |
| Minor note — `ram_frequency` wrong evidence attribution                                                 | **ACCEPTED AND EXTENDED** | Confirmed, and extended: `ram_type` and `storage_type` have the same wrong attribution on all three variants. Nine total `_source` fixes added to audit.                                                 |

---

## What is intentionally NOT changed and why

| Prompt element                 | Why NOT changed                                                                                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audio_codecs` rule (5q)       | devicespecifications.com is a Run A source; LLM should extract codecs from it. Gap policy `skip` means no enrichment, but extraction is still valid and useful. |
| `has_3_5mm_jack` NOT NULL rule | Step 8.7 normalizer handles null → false, but the rule produces better first-pass extraction quality.                                                           |
| `REAR CAMERA SETUP` rule       | Step 3.5 corrects the count anyway, but a correct first extraction means no issue is logged.                                                                    |
| `BODY BUTTONS (5t)`            | Step 8.9 cleans up, but the rule prevents the mistake being made in the first place.                                                                            |
| `wireless_charging` rules      | Step 8.7 gate applies only below ₹30k. Above ₹30k gap analyzer enriches it. The LLM should still try to extract the correct value.                              |
| `SPEAKER POSITIONS (5g)`       | Step 8.8 derives from count if null, but a source-backed value is better than a rule-derived default.                                                           |
| `DISPLAY FEATURES (5u)`        | Does not mention Widevine as a display feature — already correct. No change needed.                                                                             |
| `CHARGER IN BOX` rule          | Normalizer cannot determine India retail charger policy from source text — only the LLM can.                                                                    |
| `cpu_clock_speed` extraction   | Kept in new rule 5b. Phone-specific (OEM binning), enriched if null, extracted if present in source.                                                            |
