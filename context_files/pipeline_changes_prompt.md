# Antigravity — Pipeline Changes Prompt

Apply all changes below across four files. Read every section before writing any code.
Do not touch any file not listed here.

---

## Answer: Where does SIM dual standby enrichment go?

**Pre-normalizer enrichment, new Step 2.4** — immediately after chipset name
enrichment (Step 2.2) and before the normalizer runs.

Reason: after Step 4, `sim_configuration` is already an integer PK. Enrichment
cannot easily correct an integer. At Step 2.4 it is still a string, so the
enrichment writes the corrected canonical string, and Step 4 FK-resolves it
normally. The normalizer removes the ambiguity by converting the enrichment's
answer into the standard DB wording — the enrichment just has to produce the
right string.

---

## File 1 — `app/services/extraction_run_a.py`

Five changes to `_EXTRACTION_RULES`. Read all five before editing.

---

### Change 1 — Remove speaker positions instruction

Find any rule in `_EXTRACTION_RULES` that instructs the LLM to extract
`speaker_positions` or derive it from count. **Remove the entire rule block.**

The LLM must only extract `audio.speaker_count` (integer).
`audio.speaker_positions` is derived by the normalizer at Step 8.8.
If no such rule exists, confirm and skip.

---

### Change 2 — Widevine: verify example outputs are null

This is an example file check, not a rules change.
In `app/config/extraction_examples_run_a_v2.py`, confirm that in
`EXAMPLE_FLAGSHIP["expected_output"]["certifications"]`:

```python
"widevine_support": None,
"widevine_level":   None,
```

If either is non-null, set it to `None`. The DO NOT EXTRACT rule already
exists in `_EXTRACTION_RULES` — this just ensures the example doesn't
contradict it.

---

### Change 3 — Slow motion threshold: >60fps → ≥120fps

Find the slow motion rule in `_EXTRACTION_RULES`. It currently uses 60fps as
the threshold. Replace the entire rule with:

```
SLOW MOTION RESOLUTIONS (video_capabilities.slow_motion_resolutions):
  ONLY populate this field when a resolution is captured at ≥120fps.
  Standard frame rates (24, 30, 60fps) are NOT slow motion — leave null.
  The field is a free-text string listing only the qualifying entries.

  Rule:
    For each resolution/fps pair in the source:
      fps < 120  → exclude entirely, do not write it
      fps ≥ 120  → include in the field
    If no resolution reaches 120fps → leave null.

  Format: "1080p@240fps, 720p@960fps"  (comma-separated, descending fps order)

  Examples:
    Source says "4K@30fps, 1080p@60fps, 1080p@120fps, 720p@960fps"
      → "1080p@120fps, 720p@960fps"                              ✅
    Source says "4K@30fps, 1080p@60fps" with no higher fps
      → null                                                      ✅
    Source says "1080p@30fps slow motion"
      → null  (30fps is not slow motion regardless of labelling)  ✅
```

---

### Change 4 — Fingerprint sensor: ban "In-display", require specific type

Find the fingerprint sensor extraction rule. Replace it entirely with:

```
FINGERPRINT SENSOR (sensors.fingerprint_sensor):
  Always specify the exact technology and mounting. Never write "In-display"
  or "Fingerprint on display" — these are ambiguous and technically imprecise.

  Use exactly one of these canonical values:
    "Under Display (Optical)"      — optical sensor behind the display panel
    "Under Display (Ultrasonic)"   — ultrasonic sensor behind the display panel
    "Side-mounted"                 — integrated into the power button on the frame
    "Rear-mounted"                 — on the back of the phone
    "None"                         — phone has no fingerprint sensor

  Decision rules:
    - "In-display", "on-screen", or "under-display" without type stated
      → check source for "ultrasonic" or "Qualcomm Ultrasonic":
          found    → "Under Display (Ultrasonic)"
          not found → "Under Display (Optical)"  (optical is far more common;
                       ultrasonic is almost exclusively Qualcomm flagship only)
    - "Side fingerprint" / "power button fingerprint" → "Side-mounted"
    - "Rear fingerprint"                              → "Rear-mounted"
    - No fingerprint sensor mentioned                 → "None"

  If sensors.fingerprint_sensor is in biometrics[] instead — still populate
  the sensors.fingerprint_sensor field with the canonical value above.
```

---

### Change 5 — RAM type consistency across variants

Find the variants RAM type extraction rule or add a new rule immediately after
the variants extraction block:

```
VARIANTS — RAM TYPE CONSISTENCY (variants[*].ram_type):
  RAM technology (LPDDR4X, LPDDR5, LPDDR5X) is a chipset-level decision,
  not a storage-tier decision. All variants of the same phone use identical
  RAM technology regardless of RAM/storage capacity.

  Rule:
    If ram_type is identified for ANY variant, apply the same value to ALL
    variants. Never leave ram_type null for one variant when another variant's
    type is known from the same source.

  Only use different values across variants if the source EXPLICITLY states
  different RAM technologies per tier (extremely rare — document it if seen).
  In that case, extract as stated and note the discrepancy in a comment.
```

---

## File 2 — `app/services/normalizer.py`

Three changes. Apply in order.

---

### Change 1 — Speaker position canonicalization (Step 8.8)

In `_derive_audio_positions`, add a canonicalization block at the very
**start** of the function, before the null-fill logic. This corrects
non-null LLM values to a consistent order before the null-fill block
runs (which only fires if the field is still null after this).

Add immediately after the `audio = data.get("audio")` / `isinstance` guard:

```python
# ── Canonicalize speaker_positions if already filled by LLM ─────────────
# Normalizes word order so "Earpiece + Bottom (Stereo)" and
# "Bottom + Earpiece (Stereo)" both become the canonical form.
sp = audio.get("speaker_positions")
if isinstance(sp, str):
    sp_lower = sp.lower()
    if "earpiece" in sp_lower and "bottom" in sp_lower:
        audio["speaker_positions"] = "Bottom + Earpiece (Stereo)"
    elif "top" in sp_lower and "bottom" in sp_lower and "earpiece" not in sp_lower:
        audio["speaker_positions"] = "Bottom + Top (Stereo)"
    # Single-speaker variants: leave as-is ("Bottom", "Front", etc.)
```

The null-fill block below this is unchanged — it only fires when
`speaker_positions` is still null after canonicalization.

---

### Change 2 — Add missing SIM configuration aliases

In `_SIM_CONFIGURATION_ALIASES`, add these two entries:

```python
"Dual SIM (Nano-SIM)"      : "Dual SIM (Nano-SIM, dual stand-by)",
"Dual SIM (Nano SIM)"      : "Dual SIM (Nano-SIM, dual stand-by)",  # no-hyphen variant
"Dual SIM (Nano-SIM + eSIM)": "Dual SIM (Nano-SIM + eSIM)",         # keep as-is, already canonical
```

The third entry is defensive — if a foldable/eSIM phone produces this
string, don't accidentally remap it to the Nano-SIM standby canonical.

---

### Change 3 — Charging voltage/amperage injection (new Step 2.6)

**Step A — Add the DB query function** (add near the other `_inject_*`
helpers, before `run_normalisation`):

```python
def _query_charging_voltage_amperage(
    brand_name: str,
    technology_name: str,
    charging_power: int,
) -> dict | None:
    """
    Queries charging_specs of already-committed phones for a matching
    (brand, proprietary_charging, charging_power) triple.
    Returns {"charging_voltage": Decimal, "charging_ampere": Decimal} or None.

    Called inside asyncio.to_thread — synchronous DB call is safe here.
    Returns the first match found (values are deterministic for a given
    brand + technology + wattage triple).
    """
    try:
        result = (
            get_client()
            .schema("mobile_specs")
            .rpc(
                "get_charging_specs_by_brand_tech_wattage",
                {
                    "p_brand":      brand_name,
                    "p_technology": technology_name,
                    "p_power":      charging_power,
                },
            )
            .execute()
        )
        rows = result.data or []
        return rows[0] if rows else None
    except Exception as exc:
        logger.warning(
            "_query_charging_voltage_amperage: DB query failed for "
            "brand=%r tech=%r power=%r: %s",
            brand_name, technology_name, charging_power, exc,
        )
        return None


async def _inject_charging_specs(data: dict, brand_name: str) -> dict:
    """
    Step 2.6 — Charging voltage/amperage injection from committed phone history.

    Queries charging_specs of committed phones for a matching
    (brand, proprietary_charging_name, charging_power) triple.
    If found, injects charging_voltage and/or charging_ampere.

    No-op conditions:
      - charging_power or proprietary_charging is null (no match key)
      - Both charging_voltage and charging_ampere are already filled
      - No committed phone exists with the same triple (first of its kind)

    On first-of-kind: fields stay null, admin fills manually via Admin UI.
    All subsequent phones with the same triple auto-fill from that first commit.
    """
    charging = data.get("charging")
    if not isinstance(charging, dict):
        return data

    # Skip if both already filled
    if (charging.get("charging_voltage") is not None
            and charging.get("charging_ampere") is not None):
        return data

    prop  = charging.get("proprietary_charging")
    power = charging.get("charging_power")

    if not prop or power is None:
        return data  # can't match without both keys

    match = await asyncio.to_thread(
        _query_charging_voltage_amperage,
        brand_name,
        str(prop),
        int(power),
    )

    if match:
        if charging.get("charging_voltage") is None and match.get("charging_voltage") is not None:
            charging["charging_voltage"] = float(match["charging_voltage"])
        if charging.get("charging_ampere") is None and match.get("charging_ampere") is not None:
            charging["charging_ampere"] = float(match["charging_ampere"])
        logger.info(
            "_inject_charging_specs: matched %r %dW → V=%s A=%s",
            prop, power,
            charging.get("charging_voltage"),
            charging.get("charging_ampere"),
        )

    return data
```

**Step B — Wire Step 2.6 into `run_normalisation`** immediately after the
chipset DB injection block (Step 2.5). Add after the `if chipset_name_raw:`
block closes:

```python
        # Step 2.6 — Charging voltage/amperage injection
        # Queries committed phone history for matching (brand + tech + wattage).
        # No-op on first-of-kind — admin fills manually via Admin UI.
        if _pre_brand:
            normalized_json = await _inject_charging_specs(
                normalized_json, _pre_brand
            )
```

**Step C — Apply Migration 46** (Postgres helper function, run via Supabase MCP):

```sql
-- Migration 46: charging voltage/amperage lookup helper
CREATE OR REPLACE FUNCTION mobile_specs.get_charging_specs_by_brand_tech_wattage(
    p_brand      TEXT,
    p_technology TEXT,
    p_power      INTEGER
)
RETURNS TABLE(charging_voltage NUMERIC, charging_ampere NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
    SELECT cs.charging_voltage,
           cs.charging_ampere
    FROM   mobile_specs.charging_specs cs
    JOIN   mobile_specs.lookup_proprietary_charging lpc
               ON cs.proprietary_charging_id = lpc.proprietary_id
    JOIN   mobile_specs.phone_identity pi
               ON cs.model_id = pi.model_id
    JOIN   public.brands b
               ON pi.brand_id = b.brand_id
    WHERE  b.brand_name          = p_brand
      AND  lpc.technology_name   = p_technology
      AND  cs.charging_power     = p_power
      AND  cs.charging_voltage   IS NOT NULL
      AND  cs.charging_ampere    IS NOT NULL
    LIMIT  1;
$$;
```

Apply via `apply_migration` with name `charging_lookup_function`.
Append to `Database_migration.md` as **Migration 46**.

---

## File 3 — `app/services/spec_json_builder.py`

One change: fix `_source` leaking in `variants[*].is_base_variant`.

---

### Change — Add `is_base_variant` to `_STRUCTURAL_FIELDS`

**Find `_STRUCTURAL_FIELDS`** (the set/list of field names that the builder
treats as structural — no `_source` wrapper expected or stripped).

Add `"is_base_variant"` to that set.

**Why:** `is_base_variant` is a structural assignment (which variant is
cheapest/base), not an evidence-backed claim. The LLM should never need to
cite a source for it. Adding it to `_STRUCTURAL_FIELDS` means the builder's
`_walk_section` strips any `_source` wrapper the LLM accidentally adds,
storing just the plain boolean `True`/`False` in `partial_json`.

**Effect:** The `_apply_tier_gated_wireless_cascade` step in the normalizer
reads `v.get("is_base_variant") is True` — this will now correctly match
because the value is a plain `True` instead of `{"value": True, "_source": {...}}`.

Also fixes the gap analyzer's tier classification which reads the same field
to determine the base variant launch price.

**Verify** by confirming that after the fix, `partial_json["variants"][0]["is_base_variant"]`
stores `true` (plain boolean), not a dict.

---

## File 4 — `app/services/pre_normalizer_enrichment.py`

Three changes: one new step (SIM dual standby) and two enrichment policy
additions (RAM frequency, virtual RAM size).

---

### Change 1 — New Step 2.4: SIM dual standby verification

**Placement:** Add as Step 2.4, after chipset name enrichment (Step 2.2)
and mini price normalizer (Step 2.3), before returning from
`run_pre_normalizer_enrichment`.

**Why here and not gap enrichment:** After Step 4 (normalizer), `sim_configuration`
is an integer PK. Gap enrichment would need to decode the PK, verify,
re-encode — awkward. At Step 2.4 the field is still a string, so the
corrected canonical string flows directly into Step 4 FK resolution
as if the LLM had extracted it correctly from the start.

Add this function before `run_pre_normalizer_enrichment`:

```python
async def _verify_sim_dual_standby(
    data: dict,
    brand: str,
    model_name: str,
) -> list[dict]:
    """
    Step 2.4 — SIM dual standby verification via Gemini grounded search.

    Fired for ALL phones that have a Dual SIM configuration, regardless of
    tier. Verifies whether the phone supports Dual SIM Dual Standby (DSDS),
    then writes the canonical sim_configuration string.

    Canonical values after correction:
      DSDS confirmed → "Dual SIM (Nano-SIM, dual stand-by)"
      Not DSDS       → "Dual SIM (Nano-SIM)"  (rare; most modern phones are DSDS)
      eSIM variant   → leave unchanged (not a DSDS question)

    Only fires when sim_configuration is a string starting with "Dual SIM"
    and does NOT already contain "dual stand-by" (already canonical) or
    "eSIM" (separate eSIM handling, not a standby question).
    """
    issues: list[dict] = []
    network = data.get("network")
    if not isinstance(network, dict):
        return issues

    sim_config = network.get("sim_configuration")
    if not isinstance(sim_config, str):
        return issues

    # Skip if already canonical or eSIM variant
    sim_lower = sim_config.lower()
    if "dual stand-by" in sim_lower or "esim" in sim_lower.replace("-", ""):
        return issues
    if not sim_lower.startswith("dual sim"):
        return issues  # single SIM — not relevant

    prompt = (
        f"Does the {brand} {model_name} support Dual SIM Dual Standby (DSDS)? "
        f"DSDS means both SIM cards can simultaneously receive calls and data "
        f"without manually switching. Answer only YES or NO."
    )

    try:
        answer = await _call_gemini_grounded(prompt)  # reuse existing helper
        answer_clean = (answer or "").strip().upper()

        if answer_clean.startswith("YES"):
            canonical = "Dual SIM (Nano-SIM, dual stand-by)"
        else:
            canonical = "Dual SIM (Nano-SIM)"

        old_value = network["sim_configuration"]
        network["sim_configuration"] = canonical
        issues.append({
            "field":           "network.sim_configuration",
            "issue":           "sim_standby_verified",
            "raw_value":       old_value,
            "corrected_value": canonical,
        })
        logger.info(
            "_verify_sim_dual_standby: %s %s → %r (was %r)",
            brand, model_name, canonical, old_value,
        )
    except Exception as exc:
        logger.warning(
            "_verify_sim_dual_standby: Gemini call failed for %s %s: %s "
            "— sim_configuration left unchanged.",
            brand, model_name, exc,
        )

    return issues
```

**Wire into `run_pre_normalizer_enrichment`**, add after Step 2.3
(mini price normalizer):

```python
    # Step 2.4 — SIM dual standby verification
    # Runs for all phones with a Dual SIM config to confirm DSDS support.
    # Must run BEFORE normalizer Step 4 so the corrected string is FK-resolved.
    try:
        sim_issues = await _verify_sim_dual_standby(
            extracted_json, brand, model_name
        )
        issues.extend(sim_issues)
    except Exception as exc:
        logger.warning(
            "run_pre_normalizer_enrichment: SIM standby verification failed "
            "for %s %s: %s — continuing.", brand, model_name, exc,
        )
```

---

### Change 2 — RAM frequency enrichment policy

**Check `gap_enrichment_policy`** for a row with
`field_path = 'variants[*].ram_frequency'`.

If it does NOT exist, add a seed row via migration:

```sql
-- Add to Migration 42 seed or as a separate patch
INSERT INTO pipeline.gap_enrichment_policy
    (field_path, policy, min_tier_id, enrich_question_template, notes)
VALUES (
    'variants[*].ram_frequency',
    'enrich',
    (SELECT tier_id FROM pipeline.price_tiers WHERE tier_name = 'Entry Level'),
    'What is the RAM bus frequency (in MHz) for {brand} {model} with {ram_type} RAM? '
    'Return only the numeric MHz value. Standard values: LPDDR4X=2133, LPDDR5=3200, LPDDR5X=4266.',
    'RAM frequency is deterministic from RAM type. Enrichment derives it via Gemini '
    'if the LLM did not extract it. All tiers included.'
)
ON CONFLICT DO NOTHING;
```

**Note for implementation:** Since RAM frequency is deterministic from RAM
type, consider adding a `_RAM_TYPE_FREQUENCY_MAP` constant to the normalizer
as a future optimization to avoid a Gemini call:

```python
_RAM_TYPE_FREQUENCY_MAP: dict[str, int] = {
    "LPDDR4X": 2133,
    "LPDDR5":  3200,
    "LPDDR5X": 4266,
    "LPDDR4":  1866,
}
```

This map can be used in the normalizer at Step 8.7b — if `ram_type` is known
and `ram_frequency` is null, write the frequency directly without an LLM call.
Add this after `_apply_simple_boolean_defaults`. This is cheaper than an
enrichment Gemini call for a fully deterministic mapping.

---

### Change 3 — Virtual RAM size enrichment policy

**Check `gap_enrichment_policy`** for a row with
`field_path = 'variants[*].virtual_ram_size'`.

If it does NOT exist, add:

```sql
INSERT INTO pipeline.gap_enrichment_policy
    (field_path, policy, min_tier_id, enrich_question_template, notes)
VALUES (
    'variants[*].virtual_ram_size',
    'enrich',
    (SELECT tier_id FROM pipeline.price_tiers WHERE tier_name = 'Entry Level'),
    'For the {brand} {model} with {ram_capacity}GB RAM, what is the maximum '
    'virtual RAM / RAM Boost / Extended RAM size in GB that can be allocated? '
    'Return only the numeric GB value (e.g. 8, 12, 16). If the feature does not '
    'exist on this phone return 0.',
    'Only enriched when virtual_ram_availability = true and virtual_ram_size is null.'
)
ON CONFLICT DO NOTHING;
```

**Add a conditional trigger check** in the gap analyzer. The gap analyzer
normally fires enrichment on any null field matching the policy. For
`virtual_ram_size`, it must additionally check that
`variants[i].virtual_ram_availability = true`. Add this guard in
`gap_analyzer.py` where it evaluates enrichment eligibility:

```python
# Special conditional: virtual_ram_size only enriched when availability is true
if "virtual_ram_size" in field_path:
    # Find the parent variant
    variant_idx = _extract_variant_index(field_path)  # e.g. "variants[1]..." → 1
    if variant_idx is not None:
        parent_variant = normalized_json.get("variants", [])[variant_idx] if variant_idx < len(...) else {}
        if not parent_variant.get("virtual_ram_availability"):
            continue  # skip — virtual RAM not available on this phone
```

Implement `_extract_variant_index` as a small helper that parses the
`[N]` index from a `variants[N].field` path string.

---

## Verification checklist

After all changes:

1. **`_EXTRACTION_RULES`**: no `speaker_positions` extraction instruction present
2. **`EXAMPLE_FLAGSHIP`**: `widevine_support` and `widevine_level` are both `None`
3. **`_EXTRACTION_RULES`**: slow motion rule references `≥120fps` threshold
4. **`_EXTRACTION_RULES`**: fingerprint rule has four canonical values, bans "In-display"
5. **`_EXTRACTION_RULES`**: variants RAM type consistency rule is present
6. **`normalizer.py`** `_derive_audio_positions`: canonicalization block runs BEFORE null-fill block
7. **`normalizer.py`** `_SIM_CONFIGURATION_ALIASES`: contains `"Dual SIM (Nano-SIM)"` → canonical
8. **`normalizer.py`**: `_inject_charging_specs` and `_query_charging_voltage_amperage` functions exist
9. **`normalizer.py`** `run_normalisation`: Step 2.6 call is present after Step 2.5 block
10. **Migration 46**: `get_charging_specs_by_brand_tech_wattage` function exists in Supabase
11. **`Database_migration.md`**: Migration 46 appended
12. **`spec_json_builder.py`**: `"is_base_variant"` is in `_STRUCTURAL_FIELDS`
13. **`pre_normalizer_enrichment.py`**: `_verify_sim_dual_standby` function exists
14. **`pre_normalizer_enrichment.py`**: Step 2.4 call wired into `run_pre_normalizer_enrichment`
15. **`gap_enrichment_policy`**: rows exist for `variants[*].ram_frequency` and `variants[*].virtual_ram_size`
16. **`normalizer.py`**: `_RAM_TYPE_FREQUENCY_MAP` constant added, applied after Step 8.7b for null `ram_frequency` when `ram_type` is known
17. **`gap_analyzer.py`**: `virtual_ram_size` conditional trigger on `virtual_ram_availability = true`

You are working on the TechAdvisor admin backend (Jarvis). Fix two things in app/services/pre_normalizer_enrichment.py. Do not touch any other file.

Fix 1 — Float prices cause price_parse_failed in \_normalize_price_strings
Problem: The guard isinstance(raw, int) does not catch floats. When Gemini returns prices as 20999.0, the function tries int("20999.0") which raises ValueError, sets launch_price = None, and logs a spurious price_parse_failed warning. This has a downstream cascade: launch_price = None means the gap analyzer cannot classify the phone's price tier, and every tier-gated enrichment field gets silently skipped.
Replace the entire \_normalize_price_strings function with:
pythondef \_normalize_price_strings(extracted_json: dict) -> list[dict]:
"""
Strips currency symbols / commas / whitespace from launch_price values
and casts them to int. Runs synchronously — no DB or API calls.

    Handles: "₹20,999", "20,999 INR", "INR 20999", "20999", 20999 (int),
             20999.0 (float from Gemini grounded response).
    On parse failure: sets launch_price = None and logs a price_parse_failed issue.
    """
    issues: list[dict] = []
    variants: list[dict] = extracted_json.get("variants") or []
    for i, variant in enumerate(variants):
        raw = variant.get("launch_price")
        # Already a clean int — nothing to do
        if raw is None or isinstance(raw, int):
            continue
        # Whole-number float from Gemini (e.g. 20999.0) — cast directly
        if isinstance(raw, float):
            if raw.is_integer():
                variant["launch_price"] = int(raw)
            else:
                # Non-integer float is nonsensical for a price — null it
                variant["launch_price"] = None
                issues.append({
                    "field": f"variants[{i}].launch_price",
                    "issue": "price_parse_failed",
                    "raw_value": raw,
                    "corrected_value": None,
                })
                logger.warning(
                    "pre_normalizer: price_parse_failed variants[%d].launch_price=%r",
                    i, raw,
                )
            continue
        # String with currency symbols / commas — strip and parse
        cleaned = _PRICE_CLEAN_RE.sub("", str(raw)).strip()
        # Handle float strings like "20999.0"
        try:
            as_float = float(cleaned)
            if as_float.is_integer():
                variant["launch_price"] = int(as_float)
                continue
        except (ValueError, TypeError):
            pass
        try:
            variant["launch_price"] = int(cleaned)
        except (ValueError, TypeError):
            variant["launch_price"] = None
            issues.append({
                "field": f"variants[{i}].launch_price",
                "issue": "price_parse_failed",
                "raw_value": raw,
                "corrected_value": None,
            })
            logger.warning(
                "pre_normalizer: price_parse_failed variants[%d].launch_price=%r",
                i, raw,
            )
    return issues

Fix 2 — Price enrichment prompt is unreliable and anchors Gemini to wrong values
Problem: The current prompt asks for prices on flipkart.com|amazon.in which show current selling prices, not original launch MRP. The example "8GB/128GB = 20999" anchors Gemini to a specific number, biasing the result. Both cause Gemini to return incorrect or stale prices that pass the ±2% tolerance check and get written as "verified".
In \_enrich_launch_prices, make exactly two changes:
Change A — Replace the prompt (find the prompt = (...) assignment and replace it entirely):
pythonprompt = (
f"What was the official launch price announced by {brand} in India "
f"for each RAM and storage variant of the {brand} {model_name}? "
f"I need the ORIGINAL launch MRP in INR at the time of announcement, "
f"NOT the current selling price or any discounted price. "
f"Return ram_gb as integer, storage_gb as integer, launch_price as integer in INR. "
f"List only variants officially launched in India."
)
Change B — Remove the site_hint argument from the call_gemini_grounded call so Gemini searches freely without being anchored to retail sites:
Find:
pythonresult = await call_gemini_grounded(
prompt=prompt,
output_schema=\_PRICE_SCHEMA,
site_hint="flipkart.com|amazon.in",
)
Replace with:
pythonresult = await call_gemini_grounded(
prompt=prompt,
output_schema=\_PRICE_SCHEMA,
)

Verification checklist
After applying both fixes confirm:

\_normalize_price_strings — the guard handles isinstance(raw, float) explicitly before reaching the string-parse path
\_normalize_price_strings — 20999.0 produces 20999 with zero issues logged
\_enrich_launch_prices — prompt contains "ORIGINAL launch MRP" and "NOT the current selling price"
\_enrich_launch_prices — the call_gemini_grounded call has no site_hint argument
\_enrich_launch_prices — no example like "8GB/128GB = 20999" anywhere in the prompt string
