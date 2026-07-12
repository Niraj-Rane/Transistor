# Pending Database Migrations — TechAdvisor India (mobile_specs schema)

> Apply in order. Each migration is self-contained.
> Run in Supabase SQL Editor unless marked otherwise.

---

## Migration 14 — Drop `gpu_architecture` from `chipsets`

**Reason:** `gpu_architecture` (Adreno, Mali, Immortalis, IMG) is already embedded verbatim inside `gpu_name` (e.g. "Adreno 710", "Mali-G615 MC6"). Storing it as a separate column is redundant — both must always agree, and the column adds no queryable information that is not already in `gpu_name`.

```sql
ALTER TABLE mobile_specs.chipsets
DROP COLUMN IF EXISTS gpu_architecture;
```

**Schema impact:** Remove `gpu_architecture` from `ChipsetData` and `SimpleChipsetData` in `extraction_schema_run_a.py` and from the extraction prompt after applying this migration.

---

## Migration 15 — Rename `cpu_high_performance` to `cpu_high_performance_cores` in `chipsets`

**Reason:** The current name is ambiguous — it reads as a boolean flag. The column stores the Performance cluster configuration string (e.g. "4x2.40 GHz Cortex-A78"). Renaming makes it unambiguous and consistent with `cpu_performance_cores` and `cpu_efficiency_cores`.

```sql
ALTER TABLE mobile_specs.chipsets
RENAME COLUMN cpu_high_performance TO cpu_high_performance_cores;
```

**Update column comments after renaming:**

```sql
COMMENT ON COLUMN mobile_specs.chipsets.cpu_high_performance_cores IS
'DEFINITION: Configuration of the high-clock Performance CPU cluster (the "big" cores).
EXAMPLE: "4x2.40 GHz Cortex-A78", "1x Cortex-X4 @ 3.3GHz".
UNIT: String descriptor (count × clock × core type).
CONSTRAINTS: NOT NULL when chipset CPU data is available.
AI LOGIC:
- Cortex-A78, A710, A720, X-series = Performance cores. These go here.
- For standard big.LITTLE dual-cluster designs, this is the only high-power cluster.
- For tri-cluster designs (Snapdragon 8 Gen 2+), this field holds the Prime/X-series core row only.
- Used for single-core performance estimation and burst workload scoring.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_performance_cores IS
'DEFINITION: Configuration of the mid-tier balanced CPU cluster (only for tri-cluster SoCs).
EXAMPLE: "3x Cortex-A720 @ 3.15GHz".
UNIT: String descriptor.
CONSTRAINTS: NULL for standard dual-cluster (big.LITTLE) designs. Only populated for tri-cluster chipsets.
AI LOGIC:
- Present on: Snapdragon 8 Gen 2+, Dimensity 9300+, and similar tri-cluster designs.
- NULL on: All standard dual-cluster mid-range/budget chipsets (Snapdragon 7s Gen 2, Dimensity 7050, etc.).
- Used alongside performance and efficiency cores to estimate sustained multi-core performance.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_efficiency_cores IS
'DEFINITION: Configuration of the low-power Efficiency CPU cluster (the "little" cores).
EXAMPLE: "4x1.95 GHz Cortex-A55", "4x Cortex-A520 @ 2.27GHz".
UNIT: String descriptor.
CONSTRAINTS: Present in virtually all modern mobile chipsets.
AI LOGIC:
- Cortex-A55, A510, A520 = Efficiency cores. These go here.
- Determines battery life during idle/low-load tasks (ambient, notifications, standby).
- A wider clock gap between performance and efficiency clusters = more aggressive power gating.';
```

**Schema impact:** Rename field in `ChipsetData` and `SimpleChipsetData` in `extraction_schema_run_a.py`, and update all references in `normalizer.py`, `commit_orchestrator.py`, `field_mapping.py`.

---

## Migration 16 — Remove "Wi-Fi Hotspot" from `lookup_wifi_technologies`

**Reason:** `mobile_specs.connectivity` has a dedicated `wifi_hotspot` boolean column. Having "Wi-Fi Hotspot" also in `lookup_wifi_technologies` causes duplicate data — the normalizer would write it to both the boolean column and the many-to-many junction table. The boolean column is the correct and only home.

```sql
-- Step 1: Remove from junction table first (child before parent)
DELETE FROM mobile_specs.phone_wifi_technologies pwt
USING mobile_specs.lookup_wifi_technologies lwt
WHERE pwt.wifi_tech_id = lwt.wifi_tech_id
AND lwt.technology_name = 'Wi-Fi Hotspot';

-- Step 2: Remove the lookup entry itself
DELETE FROM mobile_specs.lookup_wifi_technologies
WHERE technology_name = 'Wi-Fi Hotspot';
```

---

## Migration 17 — Create `performance_benchmarks` table

**Reason:** AnTuTu, Geekbench, 3DMark scores, and thermal/cooling info appear in scraped aggregator data and transcripts but have no home in the schema. Aggregator sites provide exact scores; transcripts provide verbal approximations ("around 2 million AnTuTu"). The pipeline rounds all scores to reduce false precision from multi-source averaging.

```sql
CREATE TABLE IF NOT EXISTS mobile_specs.performance_benchmarks (
    benchmark_id    BIGSERIAL PRIMARY KEY,
    model_id        BIGINT NOT NULL REFERENCES mobile_specs.phones(model_id) ON DELETE CASCADE,
    antutu_version  TEXT,
    antutu_score    INTEGER,
    geekbench_version       TEXT,
    geekbench_single_core   INTEGER,
    geekbench_multi_core    INTEGER,
    three_d_mark_test   TEXT,
    three_d_mark_score  INTEGER,
    cooling_system  TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

COMMENT ON TABLE mobile_specs.performance_benchmarks IS
'ENTITY: Benchmark scores and thermal specifications for phones.
RELATIONSHIP: One-to-One with mobile_specs.phones.
GOVERNANCE: RESTRICTED.
- SOURCE PRIORITY: Aggregator sites (exact integer scores) > Transcripts (verbal approximations).
- Admin AI must NOT fabricate or infer scores. Only store what is explicitly provided by a source.
- If multiple sources provide different scores for the same test, average first then round.
SCORE ROUNDING RULES (enforced by pipeline before insert):
- AnTuTu: round to nearest 100,000. Example: 2,346,597 → 2,300,000.
- Geekbench single/multi: round to nearest 100.
- 3DMark: round to nearest 10.
VERBAL TRANSCRIPT CONVERSION:
- "around 2 million" = 2,000,000 → round to 2,000,000.
- "around 2.3 million" = 2,300,000 → round to 2,300,000.
Convert verbal to integer first, then include in the averaging step before rounding.
SAFETY: Deletion Cascades on Phone deletion.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.benchmark_id IS
'DEFINITION: Primary Key. System-generated unique identifier.
LOGIC: Use this ID for all FK references.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.model_id IS
'DEFINITION: Foreign Key linking to the parent phone.
CONSTRAINTS: Unique (enforced by unique index below). NOT NULL.
AI LOGIC: Central anchor. All benchmark queries must resolve to model_id first.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.antutu_version IS
'DEFINITION: AnTuTu benchmark suite version used to produce the score.
EXAMPLES: "v9", "v10".
CONSTRAINTS: Required when antutu_score is NOT NULL.
AI LOGIC:
- v9 and v10 are NOT directly comparable (v10 typically scores 10-20% higher).
- Always display version alongside score. Never compare cross-version without flagging the discrepancy.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.antutu_score IS
'DEFINITION: AnTuTu total benchmark score (CPU + GPU + memory + storage subtests combined).
UNIT: Integer (dimensionless score). Rounded to nearest 100,000.
EXAMPLES: 1,500,000 (flagship), 800,000 (upper mid-range), 400,000 (budget).
AI LOGIC:
- Primary metric for "Overall Performance" tier classification.
- Budget: 200K–500K. Mid-range: 500K–1M. Flagship: 1M+.
- Cross-reference with Geekbench for CPU-specific queries.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.geekbench_version IS
'DEFINITION: Geekbench version used to produce the CPU scores.
EXAMPLES: "v5", "v6".
CONSTRAINTS: Required when either geekbench column is NOT NULL.
AI LOGIC: v5 and v6 use different workloads and are NOT comparable. Always show version.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.geekbench_single_core IS
'DEFINITION: Geekbench single-core CPU performance score.
UNIT: Integer. Rounded to nearest 100.
AI LOGIC:
- Best indicator of "Snappy feel" — app launch speed, UI responsiveness, keyboard latency.
- Apple A-series and Qualcomm Oryon cores dominate this metric.
- A phone with high single-core often feels faster despite lower multi-core.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.geekbench_multi_core IS
'DEFINITION: Geekbench multi-core CPU performance score.
UNIT: Integer. Rounded to nearest 100.
AI LOGIC:
- Better for sustained workloads: video export, photo processing, compilation.
- Use together with single-core. High multi + low single = good for tasks, not for feel.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.three_d_mark_test IS
'DEFINITION: Name of the 3DMark GPU test suite used.
EXAMPLES: "Wild Life Extreme", "Steel Nomad Light", "Solar Bay".
CONSTRAINTS: Required when three_d_mark_score is NOT NULL.
AI LOGIC:
- Different tests target different GPU tiers. "Wild Life Extreme" = mid/flagship. "Steel Nomad Light" = next-gen.
- Never compare scores from different test suites.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.three_d_mark_score IS
'DEFINITION: 3DMark GPU benchmark score for the specified test.
UNIT: Integer. Rounded to nearest 10.
AI LOGIC:
- Primary metric for "Gaming GPU Performance" queries.
- Use alongside AnTuTu GPU sub-score. Higher = better GPU throughput.';

COMMENT ON COLUMN mobile_specs.performance_benchmarks.cooling_system IS
'DEFINITION: Primary thermal management technology used in the device chassis.
EXAMPLES: "Vapor Chamber", "Graphite Sheet", "Stainless Steel Frame (passive)", "None".
CONSTRAINTS: NULL if not disclosed by the manufacturer.
AI LOGIC:
- "Vapor Chamber": Premium standard. Distributes heat across larger area. Found in gaming phones and flagships.
- "Graphite Sheet": Mid-range standard. Lightweight, decent heat spreading.
- "None" / NULL: Relies on passive chassis dissipation only. Common on budget phones.
- Use to answer "Is this good for sustained gaming?" queries.';

CREATE UNIQUE INDEX IF NOT EXISTS ux_benchmarks_model
    ON mobile_specs.performance_benchmarks(model_id);

CREATE TRIGGER set_performance_benchmarks_timestamp
BEFORE UPDATE ON mobile_specs.performance_benchmarks
FOR EACH ROW EXECUTE FUNCTION trigger_set_timestamp();
```

---

## Migration 18 — Add "Quad PDAF" to `lookup_autofocus_types`

**Reason:** Motorola's official India site uses "Quad PDAF - All Pixel Focus". The existing lookup has "PDAF", "All-Pixel Focus", and "Multi-directional PDAF" as separate distinct entries — all three are different technologies and must remain separate. "Quad PDAF" is Motorola's specific marketing name that needs its own entry.

```sql
INSERT INTO mobile_specs.lookup_autofocus_types (autofocus_type, description)
VALUES (
    'Quad PDAF',
    'Quad-pixel phase detection autofocus. All four photodiodes in each quad-pixel cluster participate in phase detection. Motorola marketing name used on Edge 50 series. Distinct from: Multi-directional PDAF (Samsung/omnidirectional coverage), All-Pixel Focus (OmniVision/Sony branding for similar but separate implementation), and standard PDAF (partial pixel coverage).'
)
ON CONFLICT DO NOTHING;
```

**Normalizer alias mappings (add in `normalizer.py`, not DB):**
```
"Quad PDAF - All Pixel Focus"  → "Quad PDAF"
"Quad PDAF – All Pixel Focus"  → "Quad PDAF"
"All Pixel Focus"              → "All-Pixel Focus"
"All-pixel Focus"              → "All-Pixel Focus"
```

---

## Migration 19 — SIM configuration normalizer aliases

No DB change needed — the canonical lookup values are correct. These aliases are handled in the normalizer's alias dictionary in code.

**Add in `normalizer.py`:**
```
"Dual SIM (2 Nano SIMs)"         → "Dual SIM (Nano-SIM, dual stand-by)"
"Dual SIM (Nano-SIM + Nano-SIM)" → "Dual SIM (Nano-SIM, dual stand-by)"
"Dual Nano-SIM"                  → "Dual SIM (Nano-SIM, dual stand-by)"
"Dual SIM (Nano, dual stand-by)" → "Dual SIM (Nano-SIM, dual stand-by)"
```

---

## Migration 20 — Add missing column comments (rich format, consistent with schema style)

`created_at` / `updated_at` columns are self-evident audit columns — no comment needed. The following business-logic columns are missing comments.

```sql
-- ── chipsets ──────────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.chipsets.gpu_unit_count IS
'DEFINITION: Number of GPU shader cores or execution units (if publicly disclosed by the manufacturer).
UNIT: Integer count.
EXAMPLES: 6 (Apple GPU 6-core), 10 (Adreno 740 approximate).
CONSTRAINTS: Often NOT published for Qualcomm/MediaTek chipsets. Set NULL if unknown.
AI LOGIC:
- Not suitable for cross-vendor comparison. Adreno "cores" and Mali "cores" are architecturally incompatible units.
- Only reliable for Apple silicon where core count is officially stated.
- Use 3DMark scores for GPU performance comparison instead.';

COMMENT ON COLUMN mobile_specs.chipsets.gpu_unit_type IS
'DEFINITION: The type label for the GPU execution units (vendor-specific terminology).
EXAMPLES: "Shader Cores" (Mali/Immortalis), "Execution Units" (Intel), "GPU Cores" (Apple).
CONSTRAINTS: NULL if unknown or not disclosed.
AI LOGIC:
- Informational/reference only. Different vendors use incompatible terminology for functionally similar units.
- Do NOT compare gpu_unit_count across vendors using this label as a basis.';

-- ── body_features ─────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.body_features.length_folded IS
'DEFINITION: Vertical height of the device in its folded/closed state.
UNIT: Millimeters (mm).
CONSTRAINTS: NULL for all standard (non-foldable) phones. Only populated for flip and book-style foldables.
AI LOGIC:
- For flip phones (Z Flip style): folded height is typically ~half the unfolded height.
- Critical for answering "Will this fit in my pocket?" queries about foldables.
- FOLDABLE RULE: Unfolded dimensions are stored in the standard length/breadth/height columns.';

COMMENT ON COLUMN mobile_specs.body_features.breadth_folded IS
'DEFINITION: Horizontal width of the device in its folded/closed state.
UNIT: Millimeters (mm).
CONSTRAINTS: NULL for all standard phones.
AI LOGIC: For book-style foldables (Z Fold style), folded width ≈ half the unfolded width. Critical for one-handed grip width assessment.';

COMMENT ON COLUMN mobile_specs.body_features.height_folded IS
'DEFINITION: Thickness/depth of the device in its folded/closed state.
UNIT: Millimeters (mm).
CONSTRAINTS: NULL for all standard phones. Foldables are typically 2× thicker when closed vs unfolded.
AI LOGIC:
- Critical differentiator for foldables. A thick folded profile (>15mm) feels bulky in a pocket.
- Compare against standard phones (~8mm) to explain the foldable thickness trade-off in recommendations.';

-- ── phone_displays ────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.phone_displays.model_id IS
'DEFINITION: Foreign Key linking this display record to its parent phone.
CONSTRAINTS: NOT NULL. Cascades on Phone deletion.
AI LOGIC: Always filter by model_id first, then display_position for multi-screen phones.';

COMMENT ON COLUMN mobile_specs.phone_displays.display_position IS
'DEFINITION: Logical position label for the screen in multi-display configurations.
VALUES:
- "Primary": The main screen (inner screen for foldables, the only screen for standard phones).
- "Secondary": The cover/outer screen on book-style foldables.
- "Tertiary": Rare third screen (tri-fold devices — currently hypothetical).
CONSTRAINTS: Check constraint enforces allowed values.
AI LOGIC:
- For ALL "Screen Size", brightness, and display quality queries, ALWAYS filter WHERE display_position = "Primary".
- NEVER sum or average specs across Primary and Secondary screens.
- For foldables: Inner = Primary, Outer = Secondary. Apply consistently.';

COMMENT ON COLUMN mobile_specs.phone_displays.resolution_width_px IS
'DEFINITION: Horizontal pixel count (the shorter dimension in standard portrait orientation).
UNIT: Pixels.
EXAMPLES: 1080 (FHD+), 1440 (QHD+), 1812 (typical foldable inner unfolded width).
AI LOGIC:
- Combined with resolution_height_px: PPI = sqrt(w² + h²) / size_inch.
- For foldables, the inner screen width is unusually wide (near-square when unfolded).';

COMMENT ON COLUMN mobile_specs.phone_displays.aspect_ratio IS
'DEFINITION: The display width-to-height ratio as a colon-separated string.
EXAMPLES: "20:9" (standard Android), "21:9" (Sony Xperia cinematic), "22:9" (tall/gaming).
AI LOGIC:
- "20:9" is the modern Android standard. Taller ratios allow more content but require scrolling.
- Foldable inner screens often approach square (e.g., "4:3") when fully unfolded.
- Use resolution columns for numeric comparison — do not parse this string mathematically.';

COMMENT ON COLUMN mobile_specs.phone_displays.colour_depth IS
'DEFINITION: Number of bits per color channel, determining the total displayable color range.
UNIT: Bits per channel.
EXAMPLES: 8 (16.7M colors, standard), 10 (1.07B colors, HDR-capable), 12 (4.3B, high-end).
AI LOGIC:
- 10-bit minimum required for true HDR content (Dolby Vision, HDR10+).
- Budget phones: 8-bit. Mid-range+: 10-bit.
- Answer "Can this phone display HDR properly?" by checking this value.';

COMMENT ON COLUMN mobile_specs.phone_displays.shape_id IS
'DEFINITION: Foreign Key to screen curvature/form factor classification (lookup_screen_shapes).
AI LOGIC:
- "Curved Edge": Premium feel indicator. Can cause accidental touches. Screen protectors harder to apply.
- "Flat": Preferred for screen protector and case compatibility.
- "Waterfall": Extreme curve. Difficult edge touch rejection. Polarizing aesthetics.
- Use to filter for user preferences: "flat screen phones only" or "curved display phones".';

-- ── phones ────────────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.phones.model_name_lower IS
'DEFINITION: Auto-generated lowercase version of model_name for case-insensitive deduplication and search.
CONSTRAINTS: GENERATED ALWAYS AS (LOWER(model_name)) STORED. Cannot be manually set or updated.
AI LOGIC:
- Used internally by the UNIQUE constraint (uq_phone_brand_model) to prevent entries like
  "Galaxy S24 Ultra" and "galaxy s24 ultra" from coexisting.
- NEVER display this column to users — always use model_name for all display purposes.
- Useful for fuzzy matching and normalization during pipeline ingestion.';

-- ── charging_specs ────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.charging_specs.charging_voltage IS
'DEFINITION: Peak input voltage supported by the wired charging circuit.
UNIT: Volts (V).
CONSTRAINTS: Positive decimal. Typical consumer range: 4.5V–20V.
AI LOGIC:
- Technical detail for engineers and power users. Use charging_power (W) for general speed comparisons.
- CRITICAL: Only populate when EXPLICITLY stated by the manufacturer in official spec sheets.
  DO NOT calculate or infer from wattage alone — W = V × A requires both values to be known.
- If unknown or not stated, set NULL. Do not guess or derive.';

COMMENT ON COLUMN mobile_specs.charging_specs.charging_ampere IS
'DEFINITION: Peak input current supported by the wired charging circuit.
UNIT: Amperes (A).
CONSTRAINTS: Positive decimal. Typical consumer range: 1A–10A.
AI LOGIC:
- Technical detail. Use charging_power (W) for general speed comparisons.
- CRITICAL: Only populate when EXPLICITLY stated by the manufacturer in official spec sheets.
  DO NOT calculate or infer from wattage alone.
- High-current proprietary systems (e.g., 6A VOOC, 10A HyperCharge) require a specific cable.
- If unknown or not stated, set NULL. Do not guess or derive.';

-- ── video_capabilities ────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.video_capabilities.video_id IS
'DEFINITION: Primary Key. System-generated unique identifier for this video capabilities record.';

COMMENT ON COLUMN mobile_specs.video_capabilities.model_id IS
'DEFINITION: Foreign Key linking to the parent phone.
CONSTRAINTS: Unique (1:1 Relationship). NOT NULL. Cascades on Phone deletion.';

COMMENT ON COLUMN mobile_specs.video_capabilities.rear_video_resolutions IS
'DEFINITION: Normalized text summary of rear camera video recording modes.
FORMAT: "4K@30fps, 1080p@60fps, 1080p@30fps" — highest resolution first, comma-separated.
NORMALIZATION RULES (applied by pipeline before storage):
- UHD = 4K (3840×2160 for phones — the aspect ratio difference is negligible at phone camera level).
- FHD = 1080p. HD = 720p. 8K = 8K.
- Combine duplicate resolution+fps entries that only differ in aspect ratio (16:9 vs 20:9 same fps).
  Example: "UHD @30fps, UHD 20:9@30fps 3840x1728, FHD@60fps" → "4K@30fps, 1080p@60fps".
AI LOGIC:
- "4K@60fps" = current flagship standard.
- "1080p@240fps" or "720p@960fps" = slow-motion capable (store in slow_motion column instead).
- Use to answer "Can this phone shoot 4K?" directly.';

COMMENT ON COLUMN mobile_specs.video_capabilities.front_video_resolutions IS
'DEFINITION: Normalized text summary of front (selfie) camera video recording modes.
FORMAT: Same as rear_video_resolutions. Highest resolution first.
NORMALIZATION: Same UHD→4K, FHD→1080p rules apply.
AI LOGIC:
- Most flagship front cameras support 4K@30fps.
- Budget phones are typically limited to 1080p@30fps.
- Use for "Best selfie video" queries.';

COMMENT ON COLUMN mobile_specs.video_capabilities.slow_motion IS
'DEFINITION: Slow motion recording capabilities expressed as fps@resolution.
FORMAT: Multiple modes comma-separated. Example: "960fps@720p, 240fps@1080p".
CONSTRAINTS: NULL if the phone does not support dedicated slow-motion modes.
AI LOGIC:
- "960fps@720p" = High-speed slow-motion (Qualcomm ISP feature, premium phones).
- "240fps@1080p" = Standard slow-motion. Most mid-range phones.
- "120fps@1080p" = Basic slow-motion. Entry-level capability.
- Higher FPS = smoother slow-motion BUT at lower resolution.';

-- ── lookup_youtube_channels ───────────────────────────────────────

COMMENT ON COLUMN mobile_specs.lookup_youtube_channels.subscriber_count IS
'DEFINITION: Approximate subscriber count at time of last manual update. Not auto-synced.
UNIT: Integer count. Non-negative.
AI LOGIC:
- Used for channel authority tier classification only. Not real-time — treat as approximate.
- Rough tiers: >1M = Major channel, 100K–1M = Established, <100K = Niche/emerging.
- Do NOT use for live comparisons or exact ranking.';

-- ── youtube_videos ────────────────────────────────────────────────

COMMENT ON COLUMN mobile_specs.youtube_videos.video_title IS
'DEFINITION: YouTube video title at time of ingestion into the database.
CONSTRAINTS: NOT NULL.
AI LOGIC:
- Primary text for display and keyword search in the Reviews tab.
- May drift from the live YouTube title if the creator edits it post-ingestion. Update periodically.';

COMMENT ON COLUMN mobile_specs.youtube_videos.video_description IS
'DEFINITION: Full YouTube video description at time of ingestion.
CONSTRAINTS: NULL if the creator uses no description or minimal text.
AI LOGIC: Internal use for content classification. Not displayed to end users.';

COMMENT ON COLUMN mobile_specs.youtube_videos.thumbnail_url IS
'DEFINITION: CDN URL of the video thumbnail image from the YouTube API.
FORMAT: Valid HTTPS URL. Typically ends in /maxresdefault.jpg or /hqdefault.jpg.
AI LOGIC: Pure UI display asset for the Reviews tab video cards. Do not analyze content.';

COMMENT ON COLUMN mobile_specs.youtube_videos.duration_seconds IS
'DEFINITION: Video duration in seconds at time of ingestion.
UNIT: Seconds (integer). Max 86400 (24h) enforced by check constraint.
EXAMPLES: 600 (10 min review), 1800 (30 min deep dive).
AI LOGIC:
- Used to filter out Shorts (<60s) and distinguish long-form reviews from quick takes.
- "Long-term review" classification requires duration >5 min AND published_date >3 months after launch.';

COMMENT ON COLUMN mobile_specs.youtube_videos.view_count IS
'DEFINITION: View count at time of ingestion (not live).
UNIT: Non-negative integer.
AI LOGIC:
- Used for default "Most Popular First" sort. NOT real-time — use as a relative indicator only.
- A video with 500K views at ingestion may have 2M now.';

COMMENT ON COLUMN mobile_specs.youtube_videos.like_count IS
'DEFINITION: Like count at time of ingestion (not live). NULL if creator disabled like counts.
UNIT: Non-negative integer.
AI LOGIC:
- Secondary quality signal. Like/view ratio can indicate audience satisfaction.
- Not a reliable sole ranking signal — entertainment content inflates likes artificially.';

COMMENT ON COLUMN mobile_specs.youtube_videos.display_order IS
'DEFINITION: Manual admin sort weight for the Reviews tab display order.
UNIT: Small integer (0–9999). Lower = displayed first.
CONSTRAINTS: Default 0 = no override (falls back to published_date DESC or view_count sort).
AI LOGIC:
- Set by admin to surface the most authoritative review at the top regardless of date.
- Example: A JerryRigEverything durability test should appear before a 3-year-old first-impressions video.';

COMMENT ON COLUMN mobile_specs.youtube_videos.is_approved IS
'DEFINITION: Admin moderation flag. Only approved videos are served to the public-facing UI.
DEFAULT: TRUE (auto-approve pipeline-sourced videos from trusted channels).
AI LOGIC:
- Set FALSE to soft-delete without removing the DB row (broken links, misleading content).
- Always filter WHERE is_approved = TRUE in all user-facing queries.';

COMMENT ON COLUMN mobile_specs.youtube_videos.added_by IS
'DEFINITION: Identifier of the admin account or pipeline that ingested this video.
EXAMPLES: "admin_jarvis", "pipeline_auto".
AI LOGIC: Audit trail only. Never exposed to end users.';

COMMENT ON COLUMN mobile_specs.youtube_videos.notes IS
'DEFINITION: Internal admin notes about this specific video entry.
EXAMPLES: "Best camera test available", "Hindi only — pair with English review", "Incorrect price mentioned — do not feature".
AI LOGIC: Internal context for admin workflow. Never displayed to end users.';

-- ── lookup description columns ────────────────────────────────────

COMMENT ON COLUMN mobile_specs.lookup_ai_features.description IS
'DEFINITION: Human-readable explanation of what this AI feature does and how it is triggered.
AI LOGIC: Admin reference and UI tooltips. Not indexed for user search.';

COMMENT ON COLUMN mobile_specs.lookup_bluetooth_versions.description IS
'DEFINITION: Key capabilities and protocol improvements introduced in this Bluetooth version.
EXAMPLE: "v5.3: LE Audio and Auracast multi-stream audio, improved connection stability".
AI LOGIC: Contextual reference. Higher version implies better efficiency, NOT better audio quality — codec support determines audio quality.';

COMMENT ON COLUMN mobile_specs.lookup_box_items.description IS
'DEFINITION: Clarification of what this accessory category includes and how to classify it.
AI LOGIC: Admin reference. For per-phone specifics (e.g. "68W GaN"), use item_specification in phone_box_contents.';

COMMENT ON COLUMN mobile_specs.lookup_camera_features.description IS
'DEFINITION: Technical explanation of the feature and its practical use case.
AI LOGIC: Used to disambiguate between similarly-named features and to resolve brand alias mapping.';

COMMENT ON COLUMN mobile_specs.lookup_glass_protection.description IS
'DEFINITION: Scratch resistance and drop protection characteristics of this glass type.
AI LOGIC: Use for "Most durable screen" queries by comparing version hierarchy (Victus 2 > Victus > GG6 > GG5).';

COMMENT ON COLUMN mobile_specs.lookup_image_types.description IS
'DEFINITION: What this image type captures and where it is rendered in the UI.
AI LOGIC: Controls which query fetches which images (Hero Image for search cards, Camera Feature for camera tab).';

COMMENT ON COLUMN mobile_specs.lookup_ip_ratings.description IS
'DEFINITION: Plain-language explanation of the protection level in human-readable form.
EXAMPLE: "Dust tight (IP6X) + water immersion up to 1.5m for 30 minutes (IPX8)".
AI LOGIC: Use for natural language summaries. Use dust_protection/water_protection integer columns for numeric filtering/sorting.';

COMMENT ON COLUMN mobile_specs.lookup_location_services.description IS
'DEFINITION: Coverage region, satellite operator, and frequency band for this positioning system.
EXAMPLE: "Navigation with Indian Constellation (ISRO) — 7 satellites, optimized for South Asia".
AI LOGIC: Critical for India-specific GPS queries. NavIC support is a high-value differentiator for government and navigation app users.';

COMMENT ON COLUMN mobile_specs.lookup_os_versions.description IS
'DEFINITION: Notable headline features and improvements introduced in this major OS release.
AI LOGIC: Use to answer "What is new in Android 15?" queries. Show this text in OS version tooltips on the product page.';

COMMENT ON COLUMN mobile_specs.lookup_screen_shapes.description IS
'DEFINITION: Physical description of the display curvature and edge treatment style.
AI LOGIC: Use to filter by user aesthetic preference. "Flat" phones are more compatible with screen protectors and cases.';

COMMENT ON COLUMN mobile_specs.lookup_security_features.description IS
'DEFINITION: What this security feature protects against and its hardware vs. software implementation level.
AI LOGIC:
- CRITICAL distinction: Hardware-backed security (Titan M2, Knox Vault, Secure Enclave) qualifies for banking/crypto recommendations.
- Software-only security (App Lock, Secure Folder) does NOT imply hardware isolation.';

COMMENT ON COLUMN mobile_specs.lookup_usb_features.description IS
'DEFINITION: What capability this USB feature enables and any hardware/standard prerequisites.
EXAMPLE: "DisplayPort: video output to external monitors. Requires USB 3.x or higher — does NOT work on USB 2.0 Type-C."
AI LOGIC: Do not assume USB-C implies any specific feature. Each capability must be explicitly linked in phone_usb_features.';

COMMENT ON COLUMN mobile_specs.lookup_usb_standards.description IS
'DEFINITION: Maximum data transfer speed and key characteristics of this USB standard.
EXAMPLE: "USB 2.0 (Type-C): 480 Mbps. No DisplayPort. The majority of mid-range and budget Type-C phones."
AI LOGIC:
- CRITICAL: USB Type-C connector ≠ USB 3.x speed. Many phones have Type-C but only USB 2.0 speeds.
- Always check usb_id in the connectivity table to determine actual transfer capability.';

COMMENT ON COLUMN mobile_specs.lookup_wifi_standards.description IS
'DEFINITION: Theoretical maximum throughput, supported frequency bands, and key protocol features.
EXAMPLE: "Wi-Fi 6 (802.11ax): up to 9.6 Gbps. 2.4GHz + 5GHz. Introduces OFDMA and TWT for dense networks."
AI LOGIC:
- Actual throughput is always significantly lower than theoretical maximum.
- Wi-Fi 6E adds the 6GHz band — requires BOTH the phone AND the router to support 6GHz.';

COMMENT ON COLUMN mobile_specs.lookup_wifi_technologies.description IS
'DEFINITION: Technical explanation of what this Wi-Fi sub-feature enables in practice.
EXAMPLE: "MLO (Multi-Link Operation): Wi-Fi 7 only. Aggregates 2.4GHz + 5GHz + 6GHz simultaneously for higher throughput and lower latency."
AI LOGIC: Distinguish from the generation (in lookup_wifi_standards). Use to answer capability-specific queries like "Does this phone support Wi-Fi 7 MLO?".';
```

---

## Summary Table

| Migration | Type | Blocking? | Status |
|---|---|---|---|
| 14 — Drop `gpu_architecture` | Schema change | After schema code updated | Pending |
| 15 — Rename `cpu_high_performance` | Schema change | After schema code updated | Pending |
| 16 — Remove Wi-Fi Hotspot from lookup | Data cleanup | No | Pending |
| 17 — Create `performance_benchmarks` | New table | After extraction schema updated | Pending |
| 18 — Add Quad PDAF to autofocus lookup | Data insert | No | Pending |
| 19 — SIM config normalizer aliases | Normalizer only | No | Pending |
| 20 — Add missing column comments | Documentation | No | Pending |
