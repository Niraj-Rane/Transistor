# Extraction Fix — For Antigravity
> Four targeted changes. Apply in order A → D. Confirm completion of each before proceeding.
> Do not change anything not explicitly listed here.

---

## Background — Why these issues are happening

Run 4 produced 7 variants (should be 2), wrong slow_motion_resolutions values, and "Smart Lock" in unlock_methods (not in the DB lookup). All three share a common root cause: the LLM cannot reliably distinguish source authority from the current `--- SOURCE: site_name ---` markdown headers because they carry no machine-readable metadata about what each source is allowed to be used for.

The fix is to replace those headers with structured XML tags that embed authority and restriction signals directly on the source data, then strengthen the rules and example that govern the specific failing fields.

---

## Change A — `app/services/extraction_run_a.py` — XML source tagging

**This is the most important change. Do this first.**

### A1 — Add two helper functions

Insert the following two functions immediately **before** the `assemble_run_a_input` function (before its docstring). Do not modify `assemble_run_a_input`'s signature or return type.

```python
# ---------------------------------------------------------------------------
# Source section formatters — XML tags with embedded authority metadata
# ---------------------------------------------------------------------------

# Site names that are OEM official India sources.
# Add new brands here as they are onboarded.
_OEM_OFFICIAL_SITE_NAMES: frozenset[str] = frozenset({
    "motorola_official",
    "samsung_official",
    "oneplus_official",
    "realme_official",
    "oppo_official",
    "vivo_official",
    "xiaomi_official",
    "apple_official",
    "google_official",
    "nothing_official",
    "iqoo_official",
    "tecno_official",
    "itel_official",
    "lava_official",
    "poco_official",
    "infinix_official",
    "nokia_official",
})

# Site names that are aggregators (global specs, not India-specific).
_AGGREGATOR_SITE_NAMES: frozenset[str] = frozenset({
    "gsmarena",
    "gsm",
    "smartprix",
    "91mobiles",
    "devicespecifications",
    "nanoreview",
    "kimovil",
    "phonearena",
})


def _format_scraped_section(site_name: str, raw_id: int, content: str) -> str:
    """
    Wraps a scraped source in an XML tag with authority metadata.

    OEM official sources are tagged as authoritative for all India-specific
    fields. Aggregator sources are tagged with explicit restrictions on which
    fields they are forbidden to supply.

    The XML tag attributes are read by Gemini as structured constraints, not
    prose rules — this gives much stronger source isolation than markdown headers.

    NOTE: The combined string (including these XML tags) is still passed to
    build_spec_json() for char offset evidence attribution — str.find() works
    correctly against content inside XML tags.
    """
    if site_name in _OEM_OFFICIAL_SITE_NAMES:
        return (
            f'<source type="oem_official" raw_id="{raw_id}" site="{site_name}"\n'
            f'  authority="HIGHEST — authoritative for all India specs"\n'
            f'  variants="AUTHORITATIVE — extract ONLY variants listed in this section"\n'
            f'  sim_config="AUTHORITATIVE — always prefer this over aggregators"\n'
            f'  charger_in_box="AUTHORITATIVE — reflects India retail unit"\n'
            f'  use_for="all fields">\n'
            f'{content}\n'
            f'</source>'
        )
    elif site_name in _AGGREGATOR_SITE_NAMES:
        return (
            f'<source type="aggregator" raw_id="{raw_id}" site="{site_name}"\n'
            f'  authority="LOW — global specs, may not reflect India retail"\n'
            f'  restrictions="FORBIDDEN for: variants, sim_configuration, esim_support,\n'
            f'    charger_in_box. Use only when oem_official and transcripts are both\n'
            f'    silent on a field. Never use to add or override variant objects.">\n'
            f'{content}\n'
            f'</source>'
        )
    else:
        # Unknown site — treat as low authority
        return (
            f'<source type="other" raw_id="{raw_id}" site="{site_name}"\n'
            f'  authority="LOW — use only as last resort fallback">\n'
            f'{content}\n'
            f'</source>'
        )


def _format_transcript_section(
    raw_transcript_id: int,
    rank: int,
    content: str,
) -> str:
    """
    Wraps a YouTube transcript in an XML tag with authority metadata.

    Transcripts are India-based reviewers with a physical unit. They are
    authoritative for India retail details and can CONFIRM variant counts
    from the OEM source but cannot INTRODUCE new variants.

    rank=1 is the highest-reliability transcript (by channel reliability score).
    """
    return (
        f'<source type="transcript" raw_transcript_id="{raw_transcript_id}"\n'
        f'  transcript_rank="{rank}"\n'
        f'  authority="HIGH for India retail details"\n'
        f'  use_for="charger_in_box, accessories, india_launch_price,\n'
        f'    volte_vo5g_vowifi, color_availability, variant_price_confirmation"\n'
        f'  variants="CAN CONFIRM prices for variants already found in oem_official.\n'
        f'    CANNOT introduce new variant objects not present in oem_official.\n'
        f'    If transcript mentions a storage tier not in OEM source, ignore it."\n'
        f'  restrictions="Approximate numbers — defer to oem_official for exact\n'
        f'    measurements (dimensions, resolution, battery capacity).">\n'
        f'{content}\n'
        f'</source>'
    )
```

---

### A2 — Replace the source section assembly inside `assemble_run_a_input`

**Find this exact block** (in the scraped source loop, Step 2):

```python
        file_map[site_name] = raw_id
        sections.append(
            f"--- SOURCE: {site_name} (raw_id={raw_id}) ---\n\n{content}"
        )
        logger.info(
            "assemble_run_a_input: fetched raw_id=%d site=%r (%d chars)",
            raw_id, site_name, len(content),
        )
```

**Replace with:**

```python
        file_map[site_name] = raw_id
        sections.append(_format_scraped_section(site_name, raw_id, content))
        logger.info(
            "assemble_run_a_input: fetched raw_id=%d site=%r (%d chars)",
            raw_id, site_name, len(content),
        )
```

---

### A3 — Replace the transcript section assembly inside `assemble_run_a_input`

**Find this exact block** (in the transcript loop, Step 3):

```python
            fetched_transcript_ids.append(raw_transcript_id)
            sections.append(
                f"--- SOURCE: transcript (raw_transcript_id={raw_transcript_id}) ---\n\n"
                f"{transcript_content}"
            )
            logger.info(
                "assemble_run_a_input: fetched transcript raw_transcript_id=%d (%d chars)",
                raw_transcript_id, len(transcript_content),
            )
```

**Replace with:**

```python
            fetched_transcript_ids.append(raw_transcript_id)
            transcript_rank = len(fetched_transcript_ids)  # 1-indexed rank (1 = best)
            sections.append(
                _format_transcript_section(raw_transcript_id, transcript_rank, transcript_content)
            )
            logger.info(
                "assemble_run_a_input: fetched transcript raw_transcript_id=%d rank=%d (%d chars)",
                raw_transcript_id, transcript_rank, len(transcript_content),
            )
```

---

### A4 — Update the `_EXTRACTION_RULES` string — replace the VARIANTS rule and add fixes

**Part 1: Find and replace the entire VARIANTS rule (5s).** Find this block in `_EXTRACTION_RULES`:

```
VARIANTS — OEM INDIA ONLY — SOURCE-ANCHORED (5s):
  The input has source sections labeled "--- SOURCE: {site_name} (raw_id=N) ---".
  1. Find the OEM official India site section (motorola_official, samsung_official, etc.).
  2. Extract ONLY variants explicitly listed in THAT section with INR prices.
  3. Variants from sections labeled "gsmarena", "smartprix", or other aggregators → IGNORE.
  4. Output exactly the variants from the OEM India section — no more.
  SELF-CHECK: Does any variant object have evidence_text from a gsmarena/aggregator section?
  If yes → delete it. Only OEM India raw_id is valid for variants.
```

**Replace with:**

```
VARIANTS — OEM OFFICIAL ONLY — XML SOURCE ANCHORED (5s):
  The input sources are wrapped in XML tags. Source authority is encoded in the tag:
    <source type="oem_official" ...>  — ONLY valid source for variants
    <source type="aggregator" ...>    — FORBIDDEN for variants (global tiers, not India)
    <source type="transcript" ...>    — can CONFIRM prices for OEM variants only

  PROCESS:
    Step 1 — Open the <source type="oem_official"> section.
    Step 2 — Count how many distinct RAM+Storage combinations are listed there.
    Step 3 — Output EXACTLY that many variant objects. Not one more.
    Step 4 — For each OEM variant, check transcripts to fill launch_price or
              ram_type if the OEM source is missing those details.
    Step 5 — If you output more variants than exist in the oem_official section,
              you have used aggregator data. Delete the excess variants.

  COUNT ANCHOR — HARD RULE:
    Count the variants in <source type="oem_official">. Call this N.
    Your variants[] array length MUST equal N.
    If the aggregator section shows 7 variants and OEM shows 2: output 2.
    If a transcript mentions a storage tier not in the OEM section: ignore it.

  SELF-CHECK before finalising variants[]:
    For every variant object: is its evidence_text from the oem_official raw_id?
    If any variant's evidence comes from an aggregator raw_id → delete that variant.
```

---

**Part 2: Find and replace the UNLOCK METHODS rule.** Find:

```
UNLOCK METHODS — ALWAYS INCLUDE DEFAULTS:
  All Android phones support PIN, Pattern, Password, and Swipe by default.
  Always include: ["PIN", "Pattern", "Password", "Swipe"]
  Add biometric methods on top when supported: "Fingerprint", "Face Unlock", "Smart Lock"
  For iOS: ["Face ID", "Passcode"] or ["Touch ID", "Passcode"] — no pattern/swipe.
  Never output an empty unlock_methods array for Android phones.
```

**Replace with:**

```
UNLOCK METHODS — ALWAYS INCLUDE DEFAULTS:
  All Android phones support PIN, Pattern, Password, and Swipe by default.
  Always include: ["PIN", "Pattern", "Password", "Swipe"]
  Add biometric methods on top when explicitly supported: "Fingerprint", "Face Unlock"
  For iOS: ["Face ID", "Passcode"] or ["Touch ID", "Passcode"] — no pattern/swipe.
  Never output an empty unlock_methods array for Android phones.
  FORBIDDEN: "Smart Lock" is NOT in the lookup table — never include it.
```

---

**Part 3: Add a new rule for slow_motion_resolutions.** Append this immediately after the existing `VIDEO RESOLUTIONS vs SLOW MOTION — SPLIT BY FPS THRESHOLD` block:

```
SLOW MOTION RESOLUTIONS — SOURCE LABEL REQUIRED:
  slow_motion_resolutions must ONLY contain fps values that the source EXPLICITLY
  labels as "Slow Motion", "Slow-mo", "Slo-mo", or "HFR" in the source text.

  CORRECT: Source says "Slow Motion: 1080p@120fps" → slow_motion_resolutions = "1080p@120fps"
  CORRECT: Source says "Slo-mo 720p@960fps" → slow_motion_resolutions = "720p@960fps"
  WRONG:   Source says "FHD@30fps, FHD@60fps" with no slow motion label →
           slow_motion_resolutions = null (these are regular video, not slow motion)

  NEVER copy regular video fps values into slow_motion_resolutions.
  NEVER infer slow motion capability from the phone's chipset, sensor, or video resolution alone.
  If the source mentions "Slow Motion" but gives no fps value → slow_motion_resolutions = null.
  If no source mentions slow motion at all → slow_motion_resolutions = null.
```

---

## Change B — `app/config/extraction_examples_run_a_v2.py` — Fix EXAMPLE_FLAGSHIP video

**Find** in EXAMPLE_FLAGSHIP `expected_output` → `"video_capabilities"`:

```python
"video_capabilities": {
    "rear_video_resolutions": {"value": "8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps", "_source": {"raw_id": 15, "evidence_text": "8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps"}},
    "front_video_resolutions": {"value": "4K@30/60fps, 1080p@30/60fps", "_source": {"raw_id": 15, "evidence_text": "Front camera: 4K@30/60fps, 1080p@30/60fps"}},
    "slow_motion_resolutions": {"value": "4K@120fps, 1080p@240fps", "_source": {"raw_id": 15, "evidence_text": "Slow-mo: 4K@120fps, 1080p@240fps"}}
},
```

**Replace with:**

```python
"video_capabilities": {
    "rear_video_resolutions": {"value": "8K@24/30fps, 4K@30/60fps, 1080p@30/60fps", "_source": {"raw_id": 15, "evidence_text": "8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps"}},
    "front_video_resolutions": {"value": "4K@30/60fps, 1080p@30/60fps", "_source": {"raw_id": 15, "evidence_text": "Front camera: 4K@30/60fps, 1080p@30/60fps"}},
    "slow_motion_resolutions": {"value": "4K@120fps, 1080p@240fps", "_source": {"raw_id": 15, "evidence_text": "Slow-mo: 4K@120fps, 1080p@240fps"}}
},
```

**What changed:** `rear_video_resolutions` value changed from
`"8K@24/30fps, 4K@30/60/120fps, 1080p@30/60/120/240fps"` to
`"8K@24/30fps, 4K@30/60fps, 1080p@30/60fps"`.

The 120fps entries at 4K and 1080p are removed from `rear_video_resolutions` because they are >60fps and belong exclusively in `slow_motion_resolutions`. The evidence_text (the verbatim source substring) is left unchanged — it reflects what was in the actual source document, not the normalized output.

`slow_motion_resolutions` is unchanged and already correct.

This teaches Gemini: >60fps framerates never appear in `rear_video_resolutions`, they go only into `slow_motion_resolutions`.

---

## Change C — `app/services/ecd_generator.py` — Fix Widevine year typo

**Find** in `_build_lookup_values_block()`:

```
certifications.widevine_level — see rule 5s (default L1 for phones >= 2018, no source needed):
```

**Replace with:**

```
certifications.widevine_level — see BIS/WIDEVINE rule (default L1 for phones >= 2017, no source needed):
```

Two changes: `2018` → `2017` to match the extraction rule, and `5s` → `BIS/WIDEVINE rule` because `5s` refers to the variants rule in the current extraction_run_a.py (the label collision is confusing).

---

## Change D — Update `assemble_run_a_input` docstring

**Find** the docstring line:

```python
    CONCATENATION ORDER:
      1. OEM official markdown  — structural anchor, clearest field layout
      2. GSMArena markdown
      3. Smartprix markdown
      4. DeviceSpecifications markdown
      5. Any other aggregator   — in fetch order
      99. Processed transcript(s) — contextual, always last; up to 3, in rank order
```

**Replace with:**

```python
    CONCATENATION ORDER:
      1. OEM official markdown  — wrapped in <source type="oem_official"> XML tag
      2. GSMArena markdown      — wrapped in <source type="aggregator"> XML tag
      3. Smartprix markdown     — wrapped in <source type="aggregator"> XML tag
      4. DeviceSpecifications   — wrapped in <source type="aggregator"> XML tag
      5. Any other aggregator   — wrapped in <source type="other"> XML tag
      99. Processed transcript(s) — wrapped in <source type="transcript" rank=N> XML tag;
                                    up to 3, in reliability rank order (rank=1 = best)

    XML source tags embed authority metadata and field-level restrictions directly
    on each source section. Gemini reads these as structured constraints, giving
    much stronger source isolation than plain markdown headers.

    The combined string (with XML tags) is passed to build_spec_json() unchanged —
    str.find() works correctly against content inside XML tags for char offsets.
```

---

## Verification after all changes

### 1. Grep checks — run these and confirm zero unexpected results:

```bash
# Old markdown headers should be gone from assemble_run_a_input
grep -n '--- SOURCE:' app/services/extraction_run_a.py
# Expected: 0 results

# XML helpers should exist
grep -n '_format_scraped_section\|_format_transcript_section' app/services/extraction_run_a.py
# Expected: definitions + 2 call sites (one per loop)

# Smart Lock must be gone from rules
grep -n 'Smart Lock' app/services/extraction_run_a.py
# Expected: 0 results

# Widevine year must be 2017 not 2018
grep -n '2018' app/services/ecd_generator.py
# Expected: 0 results

# Example rear_video_resolutions must not have 120fps entries
grep -n '4K@30/60/120fps\|1080p@30/60/120' app/config/extraction_examples_run_a_v2.py
# Expected: 0 results (the evidence_text still has it, but the value field must not)
```

### 2. Spot-check the assembled string format

Add a temporary `print(assembled_source_string[:500])` after the assembly in `run_spec_extraction` Step 4, run once, confirm the output starts with:

```xml
<source type="oem_official" raw_id="..." site="motorola_official"
  authority="HIGHEST ...
```

Remove the print after confirming.

### 3. Confirm py_compile passes on all changed files

```bash
python -m py_compile app/services/extraction_run_a.py
python -m py_compile app/config/extraction_examples_run_a_v2.py
python -m py_compile app/services/ecd_generator.py
```

---

## Summary

| Change | File | What | Why |
|---|---|---|---|
| A1 | `extraction_run_a.py` | Add `_format_scraped_section()` and `_format_transcript_section()` helpers | Replace markdown headers with XML tags that embed authority metadata |
| A2 | `extraction_run_a.py` | Replace scraped section assembly to call `_format_scraped_section()` | OEM and aggregator sources now carry machine-readable restrictions |
| A3 | `extraction_run_a.py` | Replace transcript section assembly to call `_format_transcript_section()` | Transcripts now carry explicit `variants` constraints |
| A4-part1 | `extraction_run_a.py` | Replace VARIANTS rule 5s with XML-aware COUNT ANCHOR version | LLM now has a hard count anchor: output exactly N variants where N = OEM official count |
| A4-part2 | `extraction_run_a.py` | Remove "Smart Lock" from unlock methods rule | Smart Lock is not in `lookup_unlock_methods` DB table |
| A4-part3 | `extraction_run_a.py` | Add SLOW MOTION RESOLUTIONS source-label rule | LLM must only populate this field from source text explicitly labelled as "Slow Motion" |
| B | `extraction_examples_run_a_v2.py` | Fix EXAMPLE_FLAGSHIP `rear_video_resolutions` to remove >60fps entries | Example was teaching LLM to put 120fps in both regular and slow motion fields |
| C | `ecd_generator.py` | Fix Widevine note year 2018 → 2017 | Inconsistency with extraction rule which correctly says 2017 |
| D | `extraction_run_a.py` | Update `assemble_run_a_input` docstring | Document the new XML tagging architecture |
