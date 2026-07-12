# Run C — Deterministic Inference Engine: Implementation Spec

**Target implementer:** Antigravity  
**Phase:** Admin backend, post-commit (runs after `stored_mainDB`)  
**Owner module:** `app/services/inference_engine.py` (extend existing)  
**Status:** Implementation-ready. Read all sections before writing code.

---

## 1. Purpose and Scope

Run C derives India-specific, decision-relevant facts from **committed** `mobile_specs` data using **pure deterministic Python — zero LLM calls**. It runs as a non-blocking background task after a successful atomic commit.

Run C output has **two destinations**:

1. **`pipeline.inferred_specs`** — one row per phone, structured columns (enums, booleans, scores). Consumed by user-side hard filters, price-segment scoring, and re-ranking. **Every rule writes here, always.**
2. **`pipeline.inference_entries`** — one row per rule per phone, narrative + traceability. Consumed by the Semantic Embedding Pipeline. **Gated** — a rule's narrative is only emitted if Run B does NOT already cover that category (Section 7).

### 1.1 What Run C must NOT do

- **Do not echo Run B.** Run B experience data is dense and observational (SOT in hours, per-game FPS, throttling %, heating). Run C must not re-state what Run B already says better. If Run B covers a category, Run C's structured column is still written but its narrative is suppressed.
- **Do not overclaim camera quality.** MP count, aperture, and OIS-presence are weak proxies. A 48MP flagship sensor beats a 200MP budget sensor. All camera spec rules are `confidence: low` and defer to Run B.
- **Do not infer what only reviewers can know.** Real-world camera output, heating behaviour, and software smoothness belong to Run B.

### 1.2 The three tests every rule must pass

A rule earns its place only if it satisfies at least one:
1. **Run B structurally cannot know it** — e.g. Jio band coverage. Reviewers say "15 bands", never "covers 2 of Jio's 3 deployed bands."
2. **It is a cross-spec synthesis** no single reviewer states — price-performance verdict, segment positioning, longevity outlook.
3. **It is a structured filterable value** the user-side query layer needs as a column.

---

## 2. Core Design Principles

### 2.1 Gate before you add
Conjunctive logic. One factor can veto others. A 144Hz screen on a weak chipset is NOT a gaming phone — chipset gates, refresh rate boosts. Never sum independent specs into a score without a gating primary factor.

### 2.2 Threshold / saturate every gradient
No infinite "higher is better". Every numeric input maps through a saturation curve. See Section 6. Examples:
- PPI → double-sigmoid (steep 200–330, plateau 330–440, gentle 440–550, flat after)
- Touch sampling → saturates ~360 Hz
- Charging wattage → steep gains to ~67 W, flattens after

### 2.3 Score twice — absolute and segment-relative
Every tiered rule emits both:
- `*_tier_absolute` — against the whole dataset
- `*_tier_in_segment` — percentile rank against price-tier peers ONLY

Segment scoring is **computed dynamically** by querying tier peers at runtime, never from hardcoded cutoffs. See Section 5.

### 2.4 Soft segment boundaries
A phone within ±15% of a price-tier edge is scored against **both** adjacent tiers. A ₹34,500 phone scores against both Lower Midrange and Upper Midrange. Prevents cliff-edge scores at tier boundaries.

### 2.5 Confidence levels
Every rule carries `high` / `medium` / `low`. A wrong high-confidence inference is worse than no inference. Camera spec rules are always `low`. Band coverage rules are `high`. Synthesis rules are `medium`.

### 2.6 Run B precedence on contradiction
If Run C contradicts Run B (e.g. Run C infers excellent endurance from 5000 mAh, but Run B reviewers report poor battery), **Run B wins in the embedding** and Run C logs a `conflict_flag` for the HITL admin queue.

---

## 3. Price Tiers (canonical)

```python
# core/constants.py

PRICE_TIERS = {
    "ULTRA_FLAGSHIP":   (120001, None),
    "FLAGSHIP":         (80000,  120000),
    "PREMIUM_MIDRANGE": (50000,  80000),   # "Flagship Killer"
    "UPPER_MIDRANGE":   (35000,  50000),
    "LOWER_MIDRANGE":   (25000,  35000),
    "BUDGET":           (15000,  25000),
    "ENTRY":            (5000,   15000),
    "ULTRA_BUDGET":     (0,      5000),    # optional, sparse data
}

SOFT_BOUNDARY_PCT = 0.15  # ±15% price overlap at tier edges
```

Use the base variant's current price (launch price until the Dynamic Pricing Layer is built).

---

## 4. India Telecom Band Reference

> This section is the most critical input to Group A rules. It must be baked into `core/constants.py` verbatim. All operator band sets reflect **actively deployed consumer service** as of 2025–2026, not just spectrum holdings.

### 4.1 The core principle

Phones list 20–25 bands covering global markets. The rule engine must:
1. **Intersect** the phone's band list against India-relevant bands only.
2. **Score** against each operator's deployed subset.
3. **Never score on raw band count** — a phone with 25 bands, all US/Europe, scores zero for India.

### 4.2 Complete India-relevant 5G NR band map

```python
# Every 5G NR band that carries or is planned to carry
# consumer traffic in India, with operator ownership.
# mmWave (n258) excluded from scoring — allocated, not consumer-live.

INDIA_5G_BAND_MAP = {
    # ── Low-band (coverage, indoor penetration, rural) ──────────────
    "n28":  {
        "freq_mhz": 700,
        "type": "low",
        "operators": ["Jio", "BSNL"],
        "note": "Premium coverage band. Jio & BSNL only — Airtel/Vi did not buy 700 MHz."
    },

    # ── Mid-band (the workhorse — ~84% of India 5G traffic) ─────────
    "n78":  {
        "freq_mhz": 3500,
        "type": "mid",
        "operators": ["Jio", "Airtel", "Vi", "BSNL"],
        "note": "THE make-or-break India 5G band. All four operators. Gate every rule on this."
    },
    "n77":  {
        "freq_mhz": 3700,
        "type": "mid",
        "operators": ["BSNL"],
        "note": "BSNL uses n77 (3300–3800 overlap with n78). Treat as n78-equivalent for BSNL only."
    },
    "n41":  {
        "freq_mhz": 2500,
        "type": "mid",
        "operators": ["Jio"],
        "note": "Jio carrier aggregation in dense urban. Boosts CA tier for Jio scoring."
    },
    "n40":  {
        "freq_mhz": 2300,
        "type": "mid",
        "operators": ["Airtel", "Vi", "BSNL"],
        "note": "TDD mid-band. Used for CA by Airtel/Vi in metros."
    },
    "n38":  {
        "freq_mhz": 2600,
        "type": "mid",
        "operators": ["Airtel"],
        "note": "TDD mid-band. Airtel supplementary CA."
    },

    # ── NSA anchor bands (5G NR needs a 4G anchor for NSA architecture) ─
    "n1":   {
        "freq_mhz": 2100,
        "type": "mid",
        "operators": ["Airtel", "Vi", "BSNL"],
        "note": "Primary NSA anchor for Airtel and Vi 5G. Also carries 4G traffic."
    },
    "n3":   {
        "freq_mhz": 1800,
        "type": "mid",
        "operators": ["Airtel", "Vi"],
        "note": "Secondary NSA anchor. Airtel uses in select circles."
    },
    "n8":   {
        "freq_mhz": 900,
        "type": "low",
        "operators": ["Airtel", "Vi", "BSNL"],
        "note": "Low-band. NSA anchor in some circles, also 4G fallback."
    },
    "n5":   {
        "freq_mhz": 850,
        "type": "low",
        "operators": ["Jio"],
        "note": "Jio low-band. Coverage/rural."
    },
}

# Bands NOT in INDIA_5G_BAND_MAP are irrelevant to India scoring.
# Examples of globally common but India-irrelevant 5G bands:
# n2 (1900 MHz, USA), n7 (2600 MHz, Europe), n12 (700 MHz, USA),
# n20 (800 MHz, Europe), n25 (1900 MHz, USA), n66 (AWS-3, USA),
# n71 (600 MHz, USA), n75/n76 (Europe), n79 (4700 MHz, Japan/China),
# n48 (CBRS, USA), n53 (USA), n30 (WCS, USA).
# These are IGNORED for India scoring even if the phone lists them.

# Derived sets for rule logic
INDIA_5G_ALL_RELEVANT   = set(INDIA_5G_BAND_MAP.keys())
INDIA_5G_CRITICAL_BAND  = "n78"   # Gate every operator rule on this
INDIA_5G_COVERAGE_BANDS = {"n28", "n8", "n5"}  # Low-band = indoor/rural
INDIA_5G_CA_BANDS       = {"n41", "n40", "n38"} # Carrier aggregation boosters

JIO_5G_BANDS    = {"n28", "n78", "n41", "n5"}
AIRTEL_5G_BANDS = {"n78", "n1", "n3", "n40", "n38", "n8"}
VI_5G_BANDS     = {"n78", "n1", "n3", "n40"}
BSNL_5G_BANDS   = {"n28", "n78", "n77", "n40", "n1"}  # n77 counts for BSNL
```

### 4.3 Complete India-relevant 4G LTE band map

4G matters for two reasons: (a) NSA 5G runs on a 4G anchor, and (b) 4G is the fallback everywhere 5G hasn't reached — which is most of India.

```python
INDIA_4G_BAND_MAP = {
    # ── Low-band (coverage, rural, indoor) ──────────────────────────
    "B5":  {
        "freq_mhz": 850,
        "type": "low",
        "operators": ["Jio"],
        "note": "Jio low-band. Best rural/indoor penetration."
    },
    "B8":  {
        "freq_mhz": 900,
        "type": "low",
        "operators": ["Airtel", "Vi", "BSNL"],
        "note": "Low-band coverage for Airtel, Vi, BSNL."
    },
    "B28": {
        "freq_mhz": 700,
        "type": "low",
        "operators": ["Jio", "BSNL"],
        "note": "700 MHz 4G. Jio & BSNL only. Same freq as n28 5G."
    },

    # ── Mid-band (primary data carrying, nationwide) ─────────────────
    "B1":  {
        "freq_mhz": 2100,
        "type": "mid",
        "operators": ["Jio", "Airtel", "Vi", "BSNL"],
        "note": "All operators. Primary NSA 5G anchor for Airtel/Vi."
    },
    "B3":  {
        "freq_mhz": 1800,
        "type": "mid",
        "operators": ["Jio", "Airtel", "Vi", "BSNL"],
        "note": "All operators. The single most widely deployed 4G band in India."
    },

    # ── TDD mid-band (urban capacity) ───────────────────────────────
    "B40": {
        "freq_mhz": 2300,
        "type": "tdd_mid",
        "operators": ["Airtel", "Vi", "BSNL"],
        "note": "TDD. Urban capacity. Airtel/Vi primary capacity band."
    },
    "B41": {
        "freq_mhz": 2500,
        "type": "tdd_mid",
        "operators": ["Jio", "BSNL"],
        "note": "TDD. Jio primary urban capacity band."
    },
    "B39": {
        "freq_mhz": 1900,
        "type": "tdd_mid",
        "operators": ["Jio"],
        "note": "TDD. Jio supplementary."
    },
    "B42": {
        "freq_mhz": 3500,
        "type": "tdd_mid",
        "operators": ["Airtel"],
        "note": "TDD 3500 MHz. Airtel capacity in some circles."
    },
}

# Bands NOT in INDIA_4G_BAND_MAP are globally common but India-irrelevant.
# Examples of ignored bands:
# B2 (1900 MHz, USA), B4 (AWS-1, USA), B7 (2600 MHz, Europe),
# B12/B13/B17 (USA 700 MHz variants), B18/B19 (Japan),
# B20 (800 MHz, Europe), B25 (1900 MHz, USA), B26 (850 MHz extended, USA),
# B29/B30/B32/B34 (USA/niche), B38 (2600 TDD, limited India deployment),
# B43/B48 (CBRS/niche, no India deployment), B66 (AWS-3, USA).
# IGNORE all of these for India scoring.

# Derived sets
INDIA_4G_ALL_RELEVANT   = set(INDIA_4G_BAND_MAP.keys())
INDIA_4G_PRIORITY_BANDS = {"B1", "B3", "B5", "B8", "B28", "B40", "B41"}
INDIA_4G_COVERAGE_BANDS = {"B5", "B8", "B28"}   # Low-band = rural/indoor

JIO_4G_BANDS    = {"B1", "B3", "B5", "B28", "B39", "B41"}
AIRTEL_4G_BANDS = {"B1", "B3", "B8", "B40", "B42"}
VI_4G_BANDS     = {"B1", "B3", "B8", "B40"}
BSNL_4G_BANDS   = {"B1", "B3", "B28", "B40", "B41"}
```

### 4.4 Worked example — Motorola Edge 50 Fusion

The phone lists 15 5G bands in its spec. Running the intersection:

```
Phone's 5G bands (from spec):
  n1, n3, n5, n8, n28, n38, n40, n41, n77, n78, ...

India-relevant bands from phone:
  n1 ✓, n3 ✓, n5 ✓, n8 ✓, n28 ✓, n38 ✓, n40 ✓, n41 ✓, n77 ✓, n78 ✓

Jio:    phone has {n28 ✓, n78 ✓, n41 ✓, n5 ✓}  → 4/4 → excellent
Airtel: phone has {n78 ✓, n1 ✓, n3 ✓, n40 ✓}   → 4/4 → excellent
Vi:     phone has {n78 ✓, n1 ✓, n3 ✓, n40 ✓}   → 4/4 → excellent
BSNL:   phone has {n28 ✓, n78 ✓, n77 ✓, n40 ✓} → 4/4 → excellent
```

This is why the intersection matters. A naive "15 bands = good" score misses that most of those 15 are US/EU bands that Jio and Airtel never use.

### 4.5 Samsung S25 Ultra, Vivo X200 Pro, iPhone 17 Pro Max, Motorola Razr 60 Ultra, Pixel 10 Pro XL — band scoring

For reference, all five phones in your sample data would score `excellent` across all four operators on both 4G and 5G because they all include the critical India bands (n78, n28, n1, n3, n41, B1, B3, B5/B8). This is expected for flagship/premium phones — band coverage differentiation happens more in Budget and Entry tier phones where chipset cost forces manufacturers to cut band support.

---

## 5. Segment-Relative Scoring

```python
async def compute_segment_percentile(
    model_id: int,
    metric_column: str,
    price_tier: str,
    higher_is_better: bool = True,
) -> float:
    """
    Returns percentile (0.0–1.0) for metric_column among all committed phones
    in price_tier. Soft boundary: include phones within ±15% of tier edges.

    If fewer than 4 peers: return 0.5 (neutral) and set confidence = 'low'.
    """

def percentile_to_tier(p: float) -> str:
    if p >= 0.85: return "excellent"
    if p >= 0.60: return "good"
    if p >= 0.35: return "adequate"
    return "weak"
```

`*_tier_absolute` uses the same function over the entire committed dataset.

---

## 6. Shared Saturation Curve Library (`app/services/inference_curves.py`)

```python
def threshold_curve(value, low, high) -> float:
    """Linear ramp 0→1 between low and high. Clamped."""

def single_sigmoid(value, midpoint, steepness) -> float:
    """One S-curve. Single 'good enough' transition."""

def double_sigmoid(value, m1, s1, plateau_lo, plateau_hi, m2, s2) -> float:
    """
    Two stacked sigmoids with a flat plateau between.
    PPI params: m1=265, s1=0.05, plateau_lo=330, plateau_hi=440, m2=490, s2=0.03
    Most weight in the first sigmoid. Output bounded [0,1].
    """

def saturating_curve(value, knee, ceiling) -> float:
    """Steep gain to `knee`, flattening toward `ceiling`.
    Charging W: knee=67, ceiling=120
    Touch sampling: knee=360, ceiling=720
    Refresh rate: knee=120, ceiling=165
    """
```

---

## 7. Embedding Narrative Gate

After all rules run, the embedding assembler gates each rule's narrative:

```
1. Collect Run B experience categories present for this phone.
   e.g. {Battery, Display, Camera, Performance, Software, Audio, Build}

2. For each inference_entries row:
   - Check its defers_to_runb_category field
   - If that category is in Run B's set → emitted_to_embedding = FALSE
     (structured column kept, narrative suppressed)
   - If absent → emitted_to_embedding = TRUE
     (narrative goes into the embedding document)

3. On contradiction (conflict_flag=TRUE):
   - Run B wins in the embedding
   - Entry goes to HITL admin queue
```

Run B is the senior voice. Run C fills silence.

---

## 8. Rule Return Schema

Every rule handler returns:

```python
{
    "rule_key": str,
    "structured_value": Any,
    "inference_text": str,
    "sentiment": str,              # Positive | Neutral | Negative
    "confidence": str,             # high | medium | low
    "defers_to_runb_category": str | None,
    "input_field_snapshot": dict,
    "conflict_flag": bool,         # default False
}
```

Group H rules run **after** Groups A–G. Enforce via `rule_order` integer in the
`pipeline.inference_rules` table.

---

## 9. Rule Catalog (~24 rules)

---

### GROUP A — Connectivity (India-specific) — 6 rules

All Group A rules use the band sets from Section 4. They score by **intersecting the
phone's spec bands with India-relevant bands** then comparing against operator subsets.
Never score on raw band count.

---

**A1. `jio_5g_compatibility`**

```
Inputs:  phone.bands_5g (from mobile_specs)
Logic:
  india_bands = phone.bands_5g ∩ INDIA_5G_ALL_RELEVANT
  Gate: if "n78" not in india_bands → "incompatible", stop.
  jio_covered = india_bands ∩ JIO_5G_BANDS
  count = len(jio_covered)
  "excellent"    if count == 4  (n28 + n78 + n41 + n5)
  "very_good"    if count == 3
  "good"         if count == 2  (n78 + one other)
  "basic"        if count == 1  (n78 only — usable but no CA, no coverage band)
  "incompatible" if n78 absent

Output column:  jio_5g_tier  TEXT
Confidence:     high
Defers to RunB: None
```

**A2. `airtel_5g_compatibility`**

```
Inputs:  phone.bands_5g
Logic:
  Gate: if "n78" not in india_bands → "incompatible", stop.
  airtel_covered = india_bands ∩ AIRTEL_5G_BANDS
  count = len(airtel_covered)
  "excellent"    if count >= 4  (n78 + n1 + n3 + n40/n38)
  "good"         if count >= 2  (n78 + at least one CA/anchor band)
  "basic"        if count == 1  (n78 only)
  "incompatible" if n78 absent

Output column:  airtel_5g_tier  TEXT
Confidence:     high
Defers to RunB: None
```

**A3. `vi_5g_compatibility`**

```
Inputs:  phone.bands_5g
Logic:
  Gate: if "n78" not in india_bands → "incompatible", stop.
  vi_covered = india_bands ∩ VI_5G_BANDS
  count = len(vi_covered)
  "good"         if count >= 3  (n78 + n1 + n3/n40)
  "basic"        if count >= 1  (n78 only — Vi's network is n78-centric)
  "incompatible" if n78 absent
  Note: Vi's 5G is NSA and limited to ~28 cities as of 2025.
        Emit this context in inference_text.

Output column:  vi_5g_tier  TEXT
Confidence:     high
Defers to RunB: None
```

**A4. `bsnl_5g_compatibility`**

```
Inputs:  phone.bands_5g
Logic:
  Treat n77 as satisfying n78 for BSNL only (3300–3800 overlap).
  effective_n78 = "n78" in india_bands or "n77" in india_bands
  Gate: if not effective_n78 → "incompatible", stop.
  bsnl_covered = india_bands ∩ BSNL_5G_BANDS
  count = len(bsnl_covered)
  "excellent"    if count >= 3  (n28 + n78/n77 + n40)
  "good"         if count >= 2
  "basic"        if count == 1
  "incompatible" if not effective_n78
  Note: BSNL 5G is SA (better architecture than NSA) but network
        is still rolling out, ~100k towers as of 2025.

Output column:  bsnl_5g_tier  TEXT
Confidence:     high
Defers to RunB: None
```

**A5. `india_4g_band_coverage`**

```
Inputs:  phone.bands_4g
Logic:
  india_4g = phone.bands_4g ∩ INDIA_4G_ALL_RELEVANT
  priority_covered = india_4g ∩ INDIA_4G_PRIORITY_BANDS
  coverage_covered = india_4g ∩ INDIA_4G_COVERAGE_BANDS  # low-band
  count_priority = len(priority_covered)

  4g_coverage_tier:
    "comprehensive" if count_priority >= 6
    "solid"         if count_priority >= 4
    "adequate"      if count_priority >= 2
    "limited"       if count_priority < 2

  has_low_band_4g = len(coverage_covered) > 0

  Also compute per-operator 4G coverage:
    jio_4g_covered    = india_4g ∩ JIO_4G_BANDS
    airtel_4g_covered = india_4g ∩ AIRTEL_4G_BANDS
    vi_4g_covered     = india_4g ∩ VI_4G_BANDS
    bsnl_4g_covered   = india_4g ∩ BSNL_4G_BANDS
  Store counts in input_field_snapshot.

Output columns: india_4g_coverage TEXT, has_low_band_4g BOOLEAN
Confidence:     high
Defers to RunB: None
```

**A6. `sim_connectivity_profile`**

```
Inputs:  sim_count, esim_support, sim_slot_type (dedicated/hybrid),
         microsd_slot
Logic:
  dual_sim = sim_count >= 2
  storage_without_sacrifice = (
      dedicated microSD slot, not hybrid shared with SIM2
  )
Output: JSONB {
    dual_sim: bool,
    esim: bool,
    storage_expandable_without_sacrifice: bool
}
Confidence:     high
Defers to RunB: None
```

---

### GROUP B — Performance & Gaming — 4 rules

**B1. `chipset_tier`**

```
Inputs:  chipset name (FK to lookup table)
Logic:
  Look up chipset in pipeline.chipset_tier_map
  (maintained table: chipset_name → tier + reference AnTuTu band)
  DO NOT infer tier from the chipset name string.

  Tier enum: flagship | upper_mid | mid | entry
  confidence = "high" if found in map, "low" if not (log as gap)

Output column:  chipset_tier  TEXT
Confidence:     high (if in map)
Defers to RunB: None (structural anchor — no narrative)
```

**B2. `gaming_capability`**

```
Inputs:  chipset_tier (from B1), refresh_rate_hz, ram_gb,
         has_vapor_chamber
Logic:
  Gate on chipset_tier first:
    flagship   → base = 4
    upper_mid  → base = 3
    mid        → base = 2
    entry      → base = 1

  Boosts (additive, max total = 5):
    refresh_rate via saturating_curve(hz, knee=120, ceiling=165): +0 to +0.5
    ram via threshold_curve(gb, low=8, high=16):                  +0 to +0.3
    has_vapor_chamber:                                             +0.2

  Map score → tier:
    4.5–5.0 → "excellent"
    3.5–4.4 → "good"
    2.0–3.4 → "adequate"
    < 2.0   → "weak"

  Compute gaming_tier_absolute and gaming_tier_in_segment (Section 5).

Output columns:  gaming_tier_absolute TEXT, gaming_tier_in_segment TEXT
Confidence:      medium
Defers to RunB:  Performance  ← suppress narrative if Run B has this category
```

**B3. `memory_performance`**

```
Inputs:  ram_gb, storage_type (UFS 4.0 / 3.1 / 2.2 / eMMC),
         virtual_ram_gb
Logic:
  RAM tier (do NOT count virtual/expandable RAM):
    ram_tier_in_segment via compute_segment_percentile(ram_gb)

  Storage speed class:
    "UFS_4_0" | "UFS_3_1" | "UFS_2_2" | "eMMC"
    (eMMC is a real bottleneck for app loading at any price tier)

  Note virtual_ram in snapshot but discount in scoring.

Output columns:  ram_tier_in_segment TEXT, storage_speed_class TEXT
Confidence:      medium
Defers to RunB:  Performance
```

**B4. `multitasking_longevity`**

```
Inputs:  ram_gb, storage_speed_class (from B3), chipset_tier (B1),
         price_segment (H1 — run H1 before this if needed, or read price directly)
Logic:
  Predicts 3–4 year usability.
  Score from ram + storage + chipset vs segment expectation.

  "future_ready"  if (ram >= 12 AND storage >= UFS_3_1 AND chipset >= upper_mid)
                  OR top quartile in segment on all three
  "adequate"      if mid-range on all three
  "will_age"      if any of: ram < 6, eMMC storage, entry chipset

Output column:   multitasking_longevity  TEXT
Confidence:      medium
Defers to RunB:  None (reviewers rarely predict longevity)
```

---

### GROUP C — Display & Multimedia — 5 rules

**C1. `display_panel_quality`**

```
Inputs:  display_type (panel family), hdr_certification, peak_brightness_nits
Logic:
  panel_class:
    "oled_family" if type ∈ {OLED, pOLED, AMOLED, Super AMOLED, LTPO AMOLED}
    "lcd_family"  if type ∈ {IPS LCD, LCD, TFT}

  hdr_effective:
    True ONLY if: hdr_certification present
                  AND peak_brightness_nits >= 1000
    (HDR cert on a <1000 nit panel is nearly useless in practice)

Output: panel_class TEXT, hdr_effective BOOLEAN
Confidence:     high (panel_class), medium (hdr_effective)
Defers to RunB: Display
```

**C2. `display_sharpness`**

```
Inputs:  ppi (derived from resolution + screen_size_inches if not stored)
Logic:
  score = double_sigmoid(ppi,
      m1=265, s1=0.05,          # first steep rise ~200→330
      plateau_lo=330,
      plateau_hi=440,
      m2=490, s2=0.03           # gentle second rise ~440→550
  )
  Bounded [0,1].
  WEIGHT LOW in any display aggregate — sharpness matters far less
  than panel type and brightness past the first sigmoid.

Output column:  display_sharpness_score  NUMERIC
Confidence:     high
Defers to RunB: Display
```

**C3. `display_smoothness`**

```
Inputs:  refresh_rate_hz, touch_sampling_hz
Logic:
  refresh_score  = saturating_curve(refresh_rate_hz, knee=120, ceiling=165)
  sampling_score = saturating_curve(touch_sampling_hz, knee=360, ceiling=720)
  combined = (refresh_score * 0.7) + (sampling_score * 0.3)

  refresh_rate_class:
    "high"     if >= 120 Hz
    "standard" if >= 90 Hz
    "basic"    if < 90 Hz

Output columns:  display_smoothness_score NUMERIC, refresh_rate_class TEXT
Confidence:      high
Defers to RunB:  Display
```

**C4. `outdoor_visibility`**

```
⚠️  CRITICAL — READ HBM, NOT PEAK BRIGHTNESS.

HBM (High Brightness Mode) = sustained full-screen auto-boost in bright
ambient light. THIS is what determines outdoor readability in Indian sunlight.

Peak brightness = small-window, split-second, HDR-content figure.
DO NOT use peak_brightness for this rule.

Inputs:  hbm_brightness_nits  (field: display.hbm_brightness)
Logic:
  if hbm_brightness_nits is None:
      confidence = "low"
      flag as enrichment gap
      DO NOT score "excellent" from peak_brightness as a substitute
  else:
      tier = threshold_curve(hbm_brightness_nits, low=600, high=1000)
      "excellent" if >= 1000 HBM nits
      "good"      if 600–999
      "poor"      if < 600

Output column:  outdoor_visibility  TEXT
Confidence:     "high" if HBM present, "low" if only peak available
Defers to RunB: Display
```

**C5. `multimedia_experience`**

```
Inputs:  speaker_count, stereo_speaker, dolby_atmos, dts_support,
         screen_size_inches, panel_class (C1), hdr_effective (C1)
Logic:
  base from speakers:
    dual_stereo = 2, mono = 1, no_speaker = 0

  display_boost: panel_class == "oled_family" +1, hdr_effective +0.5
  screen_size_boost: saturating_curve(size_inches, knee=6.5, ceiling=7.0)
  audio_boost: dolby_atmos or dts_support +0.5

  total_score → map to:
    "premium"   (top tier)
    "good"
    "basic"

Output column:  multimedia_tier  TEXT
Confidence:     medium
Defers to RunB: Audio, Display  ← suppress if either category present in Run B
```

---

### GROUP D — Battery & Charging — 3 rules

**D1. `battery_endurance`**

```
Inputs:  battery_capacity_mah, refresh_rate_hz,
         has_adaptive_refresh, chipset_tier (B1)
Logic:
  base_score = threshold_curve(battery_capacity_mah, low=3500, high=6000)

  Refresh rate correction (higher rate drains faster):
    if refresh_rate_hz >= 120 AND NOT has_adaptive_refresh: base_score *= 0.88
    if refresh_rate_hz >= 144 AND NOT has_adaptive_refresh: base_score *= 0.83
    if has_adaptive_refresh: no penalty (LTPO compensates)

  Chipset efficiency correction:
    flagship chipset (modern node): base_score *= 1.08
    entry chipset (older node):     base_score *= 0.92

  Compute endurance_tier_absolute + endurance_tier_in_segment.

  CONFLICT CHECK:
    If Run B has Battery category entries with negative sentiment
    AND this rule produces "excellent" → conflict_flag = True

Output columns:  endurance_tier_absolute TEXT, endurance_tier_in_segment TEXT
Confidence:      medium
Defers to RunB:  Battery  ← almost always suppressed (Run B reports real SOT)
```

**D2. `charging_speed`**

```
NOTE: Charging speed reduces DOWNTIME. It does NOT add screen time.
      Keep conceptually separate from D1.

Inputs:  max_charging_wattage
Logic:
  score = saturating_curve(max_charging_wattage, knee=67, ceiling=120)
  "very_fast"  if >= 100W
  "fast"       if >= 67W
  "moderate"   if >= 33W
  "slow"       if < 33W

Output column:  charging_speed_tier  TEXT
Confidence:     high
Defers to RunB: Battery
```

**D3. `charger_in_box_value`**

```
Inputs:  charger_in_box (bool, India retail unit only),
         in_box_charger_wattage
Logic:
  Straightforward — store both values.
  Flag if charger_in_box is null (enrichment gap, important for India).

Output column:  charger_in_box  JSONB {included: bool, wattage: int|null}
Confidence:     high
Defers to RunB: None
```

---

### GROUP E — Camera — 4 rules (ALL low confidence, defer to Run B)

> Camera spec rules describe hardware POTENTIAL, not output quality. They are weak
> proxies. A 48MP flagship sensor beats a 200MP budget sensor. All Group E rules are
> confidence: low and defer to Camera. They exist to produce filter columns
> (e.g. "has telephoto"), not embedding narrative.

**E1. `main_camera_hardware`**

```
Inputs:  main_sensor_mp, main_sensor_size, main_aperture, main_ois
Logic:
  If sensor_size available: weight it above MP.
  OIS presence matters more than aperture f-number at this confidence level.
  Output a coarse tier: "capable_hardware" | "standard_hardware" | "basic_hardware"
  Do not attempt to rank within "capable" — that is Run B's job.

Confidence:     low
Defers to RunB: Camera
```

**E2. `camera_versatility`**

```
Inputs:  lens array (count + types)
Logic:
  has_ultrawide = any lens with type "ultrawide"
  has_telephoto = any lens with type "telephoto"
  has_macro     = any lens with type "macro" OR macro_vision via ultrawide
  lens_count    = total distinct lenses

Output: JSONB {has_ultrawide, has_telephoto, has_macro, lens_count}
Confidence:     medium (presence is factual, quality is not)
Defers to RunB: Camera
```

**E3. `zoom_capability`**

```
Inputs:  telephoto lens specs (if present)
Logic:
  "periscope"    if periscope/folded optical design
  "optical"      if standard optical telephoto
  "digital_only" if no optical telephoto

Confidence:     low
Defers to RunB: Camera
```

**E4. `video_capability`**

```
Inputs:  max_video_resolution, max_video_fps, ois, eis
Logic:
  max_video = "4K_60" | "4K_30" | "1080_60" | "1080_30"
  has_stabilization = ois OR eis
  front_4k = front camera supports 4K recording (flag as notable if present)

Output: JSONB {max_video, has_stabilization, front_4k}
Confidence:     low
Defers to RunB: Camera
```

---

### GROUP F — Build & Durability — 4 rules

**F1. `water_dust_resistance`**

```
Inputs:  ip_rating
Logic:
  ip_tier:
    "IP68" | "IP67" | "IP65" | "IP54" | "IP52" | "none"
    (treat IPX8 as IP68-equivalent)

  rare_for_segment:
    True if ip_tier in {"IP67","IP68"} AND price_segment in {"BUDGET","ENTRY"}
    (IP68 in BUDGET tier — e.g. Motorola Edge 50 Fusion — is a genuine standout)

Output: JSONB {ip_tier, rare_for_segment}
Confidence:     high
Defers to RunB: None
```

**F2. `build_material_quality`**

```
Inputs:  frame_material, back_material, protective_glass (type + version)
Logic:
  vs segment expectation:
    "premium"   if metal frame + glass/vegan_leather back + GG5 or above
    "standard"  if plastic frame OR average glass
    "basic"     if all plastic, no protective glass

Output column:  build_material_tier  TEXT
Confidence:     medium
Defers to RunB: Build
```

**F3. `portability`**

```
Inputs:  weight_grams, height_mm
Logic:
  weight_score  = threshold_curve(weight_grams, low=155, high=215)  # inverted
  height_score  = threshold_curve(height_mm,    low=145, high=170)  # inverted
  combined = (weight_score * 0.6) + (height_score * 0.4)

  "compact"   if combined >= 0.75
  "balanced"  if combined >= 0.45
  "bulky"     if combined < 0.45

Output column:  portability  TEXT
Confidence:     high
Defers to RunB: Build
```

**F4. `display_durability`**

```
Inputs:  protective_glass_type, protective_glass_version
Logic:
  Map to tier:
    Gorilla Glass Victus 2 / Ceramic Shield → "top"
    Gorilla Glass Victus / GG7i            → "high"
    Gorilla Glass 5 / GG6                  → "standard"
    Gorilla Glass 3 / unspecified          → "basic"
    None                                    → "none"

Output column:  display_durability  TEXT
Confidence:     high
Defers to RunB: None
```

---

### GROUP G — Software & Ecosystem — 5 rules

**G1. `os_update_longevity`**

```
Inputs:  brand, price_segment
Logic:
  Read from pipeline.brand_update_policy table (maintained separately).
  DO NOT hardcode brand policies — they change.
  Table keys: brand + segment → os_update_years + security_update_years.

Output column:  os_update_years  INT
Confidence:     medium
Defers to RunB: None
```

**G2. `security_update_longevity`**

```
Same table as G1.
Output column:  security_update_years  INT
Confidence:     medium
Defers to RunB: None
```

**G3. `software_cleanliness`**

```
Inputs:  brand (weak prior only)
Logic:
  Brand-reputation-based estimate of bloatware/ad burden.
  THIS IS A WEAK PRIOR. Output:
    "clean" | "moderate" | "heavy"

  IMPORTANT: If Run B has ANY Software category entries, this rule's
  narrative is suppressed and the Run B verdict overrides.
  The structured column is still written for filtering.

Confidence:     low
Defers to RunB: Software  ← almost always suppressed
```

**G4. `ecosystem_depth`**

```
Inputs:  brand, supported_features (cross-device feature list)
Logic:
  Count first-party cross-device continuity features:
    cross_device_clipboard, call_sms_handoff, desktop_mode,
    companion_wearable_pairing, fast_pair_audio, file_beam,
    cloud_sync_suite, second_screen

  "deep"     if count >= 5
  "moderate" if count >= 2
  "minimal"  if count < 2

  NOT folded into productivity — separate dimension.

Output: ecosystem_depth TEXT + feature_list in snapshot
Confidence:     medium
Defers to RunB: None
```

**G5. `ecosystem_breadth_and_lockin`**

```
Inputs:  brand, open_standard_support (BT standard, USB-C, etc.)
Logic:
  breadth_tier: how well it works with non-brand gear
    "open"   if strong cross-brand compatibility
    "mixed"  if some proprietary + some open
    "locked" if heavy proprietary ecosystem

  lock_in_risk:
    High if ecosystem_depth = "deep" AND breadth_tier = "locked"
    (paying for deep features but can't leave the ecosystem)

Output: JSONB {breadth_tier, lock_in_risk}
Confidence:     medium
Defers to RunB: None
```

---

### GROUP H — Derived Positioning — 6 rules (RUN LAST, consume A–G)

> These rules do NOT read raw specs. They consume structured outputs from Groups A–G.
> Enforced via rule_order in pipeline.inference_rules.

**H1. `price_segment`**

```
Inputs:  base variant current price (₹)
Logic:
  Assign tier from Section 3 constants.
  Apply soft boundary: if within ±15% of a tier edge,
  also compute scores against adjacent tier.

Output column:  price_segment  TEXT
Confidence:     high
Defers to RunB: None
```

**H2. `price_performance_verdict`**

```
Inputs:  chipset_tier (B1), price_segment (H1)
Logic:
  over_spec    → chipset one+ tier above price segment
                 (flagship killer pattern — a real Indian buying signal)
  well_rounded → chipset matches price segment
  brand_premium→ chipset tier below price segment
                 (paying for brand/design, not silicon)

Output column:  price_performance  TEXT
Confidence:     medium
Defers to RunB: None
```

**H3. `use_case_fitness`**

```
Inputs:  outputs of Groups B–F + G
Logic:
  Per-activity fitness using segment-relative tiers:
    gaming        → from B2 gaming_tier_in_segment
    photography   → from E1–E4 (low confidence, defer to Run B)
    battery       → from D1 endurance_tier_in_segment
    multimedia    → from C5
    productivity  → RAM (B3) + sustained performance (B2) +
                    screen_size + software features
                    ECOSYSTEM IS NOT PART OF PRODUCTIVITY (G4/G5 separate)
    portability   → from F3

  Each activity → "excellent" | "good" | "adequate" | "weak"

Output column:  use_case_fitness  JSONB
Confidence:     medium
Defers to RunB: None
```

**H4. `target_audience`**

```
Inputs:  use_case_fitness (H3), price_segment (H1)
Logic:
  Multi-label. A phone can have multiple tags.
  Examples (not exhaustive):
    "student_gamer"       if gaming=good AND segment in {BUDGET, LOWER_MID}
    "casual_creator"      if photography=good AND multimedia=good
    "working_professional"if productivity=good AND segment >= LOWER_MID
    "first_time_buyer"    if segment in {ENTRY, ULTRA_BUDGET}
    "value_seeker"        if price_performance = over_spec
    "battery_focused"     if battery=excellent
    "minimalist_user"     if portability=compact AND segment >= BUDGET

Output column:  target_audience  TEXT[]
Confidence:     medium
Defers to RunB: None
```

**H5. `strengths_and_compromises`**

```
Inputs:  all Group A–G structured outputs + H3 use_case_fitness
Logic:
  Strengths: auto-populate from any rule that scored top tier.

  Compromises: populate from WEAK scores RELATIVE TO SEGMENT ONLY.
    A weak camera in ENTRY tier is expected — NOT a compromise.
    A weak camera in UPPER_MIDRANGE is a compromise.
    A phone with no IP rating in BUDGET is expected — not flagged.
    A phone with no IP rating in FLAGSHIP is a compromise.
    Missing n78 in any tier = connectivity compromise.

Output: {strengths: TEXT[], compromises: TEXT[]}
Confidence:     medium
Defers to RunB: None
```

**H6. `value_verdict`**

```
Inputs:  H2, H3, H5
Logic:
  "segment_leader" if top-decile in segment on primary use cases
  "strong_value"   if above average on most dimensions
  "competitive"    if average — holds its own but not a standout
  "compromised"    if clear weaknesses relative to segment peers

  HONESTY RULE: When the segment is weak (e.g. best camera under ₹10k),
  the narrative must explicitly state the verdict is relative:
  "strongest battery in this price range, though the segment ceiling
  is modest compared to mid-range competition."
  Never oversell a segment win as an absolute win.

Output column:  value_verdict  TEXT
Confidence:     medium
Defers to RunB: None
```

---

## 10. Database Schema

```sql
CREATE TABLE pipeline.inferred_specs (
    id                        BIGSERIAL PRIMARY KEY,
    model_id                  BIGINT NOT NULL,
    url_registry_id           BIGINT NOT NULL,

    -- Group A: Connectivity
    jio_5g_tier               TEXT,
    airtel_5g_tier            TEXT,
    vi_5g_tier                TEXT,
    bsnl_5g_tier              TEXT,
    india_4g_coverage         TEXT,
    has_low_band_4g           BOOLEAN,
    sim_profile               JSONB,

    -- Group B: Performance
    chipset_tier              TEXT,
    gaming_tier_absolute      TEXT,
    gaming_tier_in_segment    TEXT,
    ram_tier_in_segment       TEXT,
    storage_speed_class       TEXT,
    multitasking_longevity    TEXT,

    -- Group C: Display
    panel_class               TEXT,
    hdr_effective             BOOLEAN,
    display_sharpness_score   NUMERIC,
    display_smoothness_score  NUMERIC,
    refresh_rate_class        TEXT,
    outdoor_visibility        TEXT,  -- from HBM, NOT peak brightness
    multimedia_tier           TEXT,

    -- Group D: Battery
    endurance_tier_absolute   TEXT,
    endurance_tier_in_segment TEXT,
    charging_speed_tier       TEXT,
    charger_in_box            JSONB,

    -- Group E: Camera (all low confidence)
    main_camera_hw            TEXT,
    camera_versatility        JSONB,
    zoom_capability           TEXT,
    video_capability          JSONB,

    -- Group F: Build
    ip_resistance             JSONB,
    build_material_tier       TEXT,
    portability               TEXT,
    display_durability        TEXT,

    -- Group G: Software & Ecosystem
    os_update_years           INT,
    security_update_years     INT,
    software_cleanliness      TEXT,
    ecosystem_depth           TEXT,
    ecosystem_profile         JSONB,

    -- Group H: Positioning
    price_segment             TEXT,
    price_performance         TEXT,
    use_case_fitness          JSONB,
    target_audience           TEXT[],
    strengths                 TEXT[],
    compromises               TEXT[],
    value_verdict             TEXT,

    rule_engine_version       TEXT NOT NULL DEFAULT 'v1',
    created_at                TIMESTAMPTZ DEFAULT NOW(),
    updated_at                TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(model_id)
);

CREATE TABLE pipeline.inference_entries (
    id                        BIGSERIAL PRIMARY KEY,
    model_id                  BIGINT NOT NULL,
    url_registry_id           BIGINT NOT NULL,
    rule_key                  TEXT NOT NULL,
    inference_text            TEXT NOT NULL,
    sentiment                 TEXT,
    confidence                TEXT NOT NULL,
    defers_to_runb_category   TEXT,
    emitted_to_embedding      BOOLEAN DEFAULT FALSE,
    conflict_flag             BOOLEAN DEFAULT FALSE,
    input_field_snapshot      JSONB,
    rule_engine_version       TEXT NOT NULL DEFAULT 'v1',
    created_at                TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(model_id, rule_key)
);

-- Lookup tables Run C depends on (seed separately):
-- pipeline.chipset_tier_map      (chipset_name → tier, antutu_band)
-- pipeline.brand_update_policy   (brand, segment → os_years, security_years)
```

---

## 11. Orchestration

```
POST /admin/inference/run-c/{url_registry_id}
  │
  ├─ 1.  Load committed mobile_specs for model_id
  ├─ 2.  Load Run B experience categories for this phone
  ├─ 3.  Run Groups A–G (any order within group, respect rule_order)
  ├─ 4.  Run Group H (consumes A–G outputs)
  ├─ 5.  Upsert pipeline.inferred_specs (one row, idempotent)
  ├─ 6.  Upsert pipeline.inference_entries (one row per rule, idempotent)
  ├─ 7.  Apply embedding narrative gate → set emitted_to_embedding
  ├─ 8.  conflict_flag=TRUE rows → log to HITL admin queue
  └─ 9.  url_registry status → run_c_complete
```

Run C is fire-and-forget. Wrap in try/except. Never raise into the commit response.
All writes are idempotent upserts — re-running produces identical rows.

---

## 12. Implementation Order

1. `core/constants.py` — price tiers + verified band maps (Sections 3, 4)
2. `inference_curves.py` — saturation curve library (Section 6)
3. DB migration — both tables + two lookup tables (Section 10)
4. `compute_segment_percentile` + `percentile_to_tier` helpers (Section 5)
5. Seed `chipset_tier_map` and `brand_update_policy`
6. Group A rules (highest confidence, no dependencies, immediate India value)
7. Groups B–G rules
8. Group H rules (last — depend on A–G)
9. Embedding narrative gate (Section 7)
10. Orchestration wiring + HITL conflict-flag logging

---

## 13. Acceptance Checks (Motorola Edge 50 Fusion, url_registry_id=2026)

- All four operator 5G tiers produce `excellent` (phone has n28, n78, n41, n1, n3, n40)
- `outdoor_visibility` reads HBM. If only peak_brightness (1600 nits) is in the spec,
  confidence = "low" and an enrichment gap is flagged. Must NOT score "excellent"
  from peak figure.
- `hdr_effective` = False (Run B entry 21 reports HDR non-functional on YouTube/Netflix)
  → conflict_flag set, Run B verdict wins in embedding
- `endurance_tier` column is written, narrative suppressed (Run B Battery category present
  with explicit SOT figures — 7–8h)
- `ip_resistance.rare_for_segment` = True (IP68 in BUDGET tier)
- All Group E rows: confidence="low", emitted_to_embedding=False
- `price_segment` = BUDGET; `price_performance` = well_rounded (segment-typical chipset,
  confirmed by Run B AnTuTu ~560k entry)
- `value_verdict` narrative is relative: "segment leader in BUDGET tier" not
  "excellent phone overall"
