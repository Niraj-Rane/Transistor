# Pipeline Upgrades — Implementation Roadmap (v2)

## Purpose

This document is the implementation contract for Antigravity. It specifies all DB migrations, code changes, and configuration updates required to implement the **next round of pipeline upgrades** for the TechAdvisor admin backend.

This v2 extends the original roadmap (Steps 3.5, 4-prefill, 8.7, 8.8, 8.9 — already documented) with three new upgrade areas:

- **A.** Pre-normalizer enrichment pass (launch price + chipset name fallback) and a mini price normalizer
- **B.** Chipset DB-injection branch inside the main normalizer
- **C.** Tier-driven gap analyzer + enrichment with two new pipeline config tables

Read the entire document before making any changes. Apply DB migrations first (Section 1), then code changes (Sections 2–5), then run the verification checklist (Section 7). Every DB migration must be applied via the Supabase MCP and then appended in full to `raw_pipeline_dev/context_files/Database_migration.md` using the same Why → SQL → Verification → Result → Rollback format as existing entries.

---

## Why these upgrades — one-line summary per change

| # | Upgrade | Reason in one line |
|---|---|---|
| 1 | Pre-normalizer launch price enrichment | Tier classification needs a verified price before normalizer/gap-analyzer/enrichment can branch on it. |
| 2 | Pre-normalizer chipset name enrichment (conditional) | Samsung's official site never lists chipset name; if missing, all downstream chipset-DB-injection fails. |
| 3 | Mini price normalizer (before main normalizer) | Pre-enrichment returns raw strings (`"₹20,999"`); tier comparisons need clean integers. |
| 4 | Chipset DB-injection branch in main normalizer | Eliminates duplicate enrichment for known chipsets (~95% of phones use already-cataloged SoCs). |
| 5 | Step 8.7 wireless cascade gated at ₹30,000 | Unconditional defaulting masks genuine missing data on premium phones where wireless charging is plausible. |
| 6 | New `pipeline.lookup_price_tiers` table | Tier thresholds change with inflation; in-code constants need a deploy to adjust, table rows don't. |
| 7 | New `pipeline.gap_enrichment_policy` table | Field × tier × threshold policy matrix is too large to be readable as hardcoded if/else; admin-editable rules win. |
| 8 | Gap analyzer reads policy + tier | Replaces per-field hardcoded priority strings with config-driven decisions. |
| 9 | Skip list extensions | Chipset detail fields and `colour_depth` are cheaper to fill manually than via Gemini (₹2.70/query). |
| 10 | Flag-only list (bands_2g/3g/4g/5g) | Bands are 99% reliably present in Run A after strict prompt rules — enrichment is wasteful, admin can fix the 1%. |
| 11 | Skip `audio_codecs` enrichment entirely | devicespecifications.com always lists codecs; if Run A misses them, admin fills manually. |
| 12 | Comma-split feature counting | `battery_and_charging_features` is a free-text comma-string, not an FK array — needs special threshold handling. |
| 13 | Per-tier enrichment caps | Budget/entry phones don't have flagship-level specs to fill — ₹30 cap vs ₹120 cap saves bulk-ingestion cost. |
| 14 | Mandatory queries outside the cap | SAR head + body + launch price are non-negotiable regardless of tier; counting them against the cap eats the budget. |
| 15 | CPU + GPU clock in one combined query | Both are phone-specific (binned per OEM), Gemini grounded handles multi-value extraction reliably. |
| 16 | Camera sensor query splits by `lens_type`, with MP disambiguator | Telephoto + Periscope are distinct lens types in DB; two telephotos on one phone (rare) disambiguated by megapixel. |
| 17 | `new_chipset_detected` flag on `normalized_spec_json` | Admin needs to know when a phone uses a chipset not yet in the `chipsets` table so they can add it. |

---

## Section 0 — Current pipeline state (read first)

**Existing pipeline order:**

```
Extraction Run A
  → spec_json_builder (merges Run A + Run B + Run C, strips _source tags)
  → normalizer.run_normalisation()
       Step 2.5  → chipset deduplication
       Step 3    → discard RUN_C_CALCULATED_FIELDS (displays[*].ppi, camera_lenses[*].sensor_size_decimal)
       Step 3.5  → rear camera setup derivation (NEW — v1)
       Step 4 pre-fill → Widevine defaults (NEW — v1)
       Step 4    → scalar FK resolution
       Step 5    → array FK resolution
       Step 6    → unit suffix stripping
       Step 7    → boolean coercion
       Step 8    → range constraint validation
       Step 8.5  → brand charging fallback
       Step 8.6  → BIS hardcode (true)
       Step 8.7  → boolean defaults + wireless cascade (NEW — v1)
       Step 8.8  → microphone + speaker position derivation (NEW — v1)
       Step 8.9  → buttons text cleanup (NEW — v1)
       Step 9    → persist normalized_spec_json
       Step 10   → mark run complete
  → gap_analyzer.analyze() — _walk_nulls, classify Type A/B, write missing_fields_log
  → enrichment_orchestrator — call_gemini_grounded() per gap row, conflict resolution
  → commit_orchestrator → mobile_specs schema (19-table upsert)
  → Admin UI
```

**Existing key files:**
- `app/services/normalizer.py` — main normalizer
- `app/services/gap_analyzer.py` — gap detection
- `app/services/enrichment_orchestrator.py` — Gemini grounded calls
- `app/config/field_mapping.py` — `SCALAR_FK_MAP`, `ARRAY_FK_MAP`, `FIELD_PRIORITY_MAP`, `FIELD_SITE_HINTS`
- `app/config/spec_template.yaml` — output schema
- `app/services/extraction_run_a.py` — Run A prompt (already includes chipset name strip rule 5a)

**Existing DB schemas:**
- `mobile_specs` — production tables (committed phones)
- `pipeline` — pipeline state, audit tables, `missing_fields_log`, `normalized_spec_json`, `extraction_run_logs`, etc.

**Existing relevant tables for this upgrade:**
- `mobile_specs.chipsets` — chipset catalog (one row per SoC, mapped to many phones)
- `pipeline.missing_fields_log` — gap analyzer output, enrichment input
- `pipeline.normalized_spec_json` — normalizer output, gap analyzer input

---

## Section 1 — DB Migrations

Apply all three migrations via the Supabase MCP (`apply_migration`), then append each to `Database_migration.md`. These extend the migrations 39, 39b, 40 from v1 of this roadmap.

---

### Migration 41 — `pipeline.lookup_price_tiers`

**Why:** Tier classification (Ultra Flagship / Flagship / Premium / Midrange / Budget / Entry Level) governs three downstream things:
1. Whether a field is gap-analyzed at all (e.g. wireless charging is only enrichment-eligible above Midrange).
2. The maximum enrichment cost cap per phone.
3. Threshold semantics for "less than N features" rules.

Putting tier thresholds in a DB table (instead of Python constants) means:
- When ₹25,000 stops being "Budget" in 2027, admin updates one row instead of deploying code.
- Admin UI can render the same tier labels users would see — single source of truth.
- Per-tier enrichment caps live next to the tier definition, not scattered across enrichment logic.

**Schema rationale:**
- `min_inr` and `max_inr` are exclusive at the boundary (a phone at exactly ₹25,000 is in the lower of two adjacent tiers — match by `min_inr <= price <= max_inr` with non-overlapping ranges).
- `max_inr` is nullable only for the top tier (Ultra Flagship — no upper bound).
- `enrichment_cap` is the discretionary cap **excluding** mandatory queries (SAR head, SAR body, launch price — see Section 4.3).
- `sort_order` lets admin UI render tiers from cheapest to most expensive without relying on `tier_id` ordering.

**SQL:**

```sql
CREATE TABLE pipeline.lookup_price_tiers (
    tier_id              SERIAL PRIMARY KEY,
    tier_name            TEXT NOT NULL UNIQUE,
    min_inr              INTEGER NOT NULL,
    max_inr              INTEGER,                          -- nullable for top tier
    enrichment_cap       INTEGER NOT NULL,                 -- discretionary cap, excludes mandatory queries
    sort_order           INTEGER NOT NULL UNIQUE,
    description          TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_price_tiers_range
        CHECK (max_inr IS NULL OR max_inr >= min_inr),
    CONSTRAINT chk_enrichment_cap_positive
        CHECK (enrichment_cap > 0)
);

COMMENT ON TABLE pipeline.lookup_price_tiers IS
'Price-tier definitions for gap analyzer and enrichment. The base variant launch_price
(variants.is_base_variant = true) of a phone determines its tier. enrichment_cap is the
discretionary enrichment query budget excluding mandatory queries (SAR head/body,
launch price verification). Ranges are inclusive non-overlapping: phone at exactly
min_inr falls into THIS tier, not the one below.';

COMMENT ON COLUMN pipeline.lookup_price_tiers.enrichment_cap IS
'Maximum number of discretionary Gemini grounded search queries for phones in this tier.
Mandatory queries (SAR head, SAR body, launch price verification) are NOT counted.
At ₹2.70/query, the cap translates directly to a per-phone enrichment cost ceiling.';

COMMENT ON COLUMN pipeline.lookup_price_tiers.sort_order IS
'1 = highest tier (Ultra Flagship), 6 = lowest (Entry Level). Gap analyzer compares
the phone tier sort_order against the field policy min_tier_id sort_order to decide
inclusion: phone tier sort_order <= field min_tier sort_order means enrich.';

-- Seed rows
INSERT INTO pipeline.lookup_price_tiers
    (tier_name, min_inr, max_inr, enrichment_cap, sort_order, description)
VALUES
    ('Ultra Flagship',  120001, NULL,   35, 1,
     'iPhone Pro Max, Galaxy S Ultra, Pixel Pro Fold range. All discretionary specs enriched.'),
    ('Flagship',        80001,  120000, 30, 2,
     'Standard flagship tier. iPhone Pro, Galaxy S+, Pixel Pro.'),
    ('Premium',         50001,  80000,  25, 3,
     'Flagship killer / premium midrange. OnePlus, iQOO, Realme GT, Nothing Phone.'),
    ('Midrange',        25001,  50000,  25, 4,
     'Bulk of Indian smartphone market. Redmi Note Pro, Motorola Edge series, Samsung A5x.'),
    ('Budget',          15001,  25000,  20, 5,
     'Entry-mainstream. Redmi Note base, Realme C-series mid, Samsung M-series.'),
    ('Entry Level',     5000,   15000,  10, 6,
     'Affordable / entry segment. Most enrichment skipped per gap_enrichment_policy.');
```

**Verification:**

```sql
SELECT tier_name, min_inr, max_inr, enrichment_cap, sort_order
FROM pipeline.lookup_price_tiers
ORDER BY sort_order;
-- Expected: 6 rows, non-overlapping ranges, Entry Level lowest, Ultra Flagship top
```

**Rollback:** `DROP TABLE pipeline.lookup_price_tiers;`

---

### Migration 42 — `pipeline.gap_enrichment_policy`

**Why:** The gap analyzer currently uses a flat `FIELD_PRIORITY_MAP` in `field_mapping.py` (values: `high` / `medium` / `skip`). The v2 logic needs four extensions to that map:

1. **Tier-gated enrichment** — some fields are only enriched if the phone is at or above a tier (e.g. `os_and_security.security_features` for Midrange and up only).
2. **Threshold-based gating** — some array fields are only enriched if their current length is below a threshold (e.g. `display_features < 3 elements`).
3. **Flag-only fields** — never enriched, but still surfaced in `missing_fields_log` so admin sees they need manual filling (e.g. `bands_4g` if Run A missed them).
4. **Comma-split string fields** — `battery_and_charging_features` is a free-text string, not an FK array; threshold counting splits on commas.

Putting this in a DB table makes the policy admin-editable and avoids 50+ lines of `if/elif` chains in `gap_analyzer.py`.

**Schema rationale:**
- `field_path` matches `missing_fields_log.field_path` notation (e.g. `displays[*].brightness_peak`, `os_and_security.security_features`).
- `min_tier_id` references `lookup_price_tiers`. A field with `min_tier_id` mapped to `Midrange (sort_order=4)` means "enrich for Midrange and above" — i.e., phones with tier `sort_order <= 4`.
- `policy` enum captures all four cases above. `enrich_always` is for fields like SAR/launch price (mandatory regardless of tier — but those run in pre/post enrichment, not the normal gap flow).
- `threshold_count` + `threshold_op` is nullable; only set for fields like `display_features < 3`.
- `comma_split` boolean tells gap analyzer to split a string field on commas before counting (for `battery_and_charging_features`).
- `enrichment_query_template` is optional — overrides the default query template for this field if set.

**SQL:**

```sql
CREATE TYPE pipeline.enrichment_policy_kind AS ENUM (
    'enrich',         -- standard: enrich if null/empty (or below threshold)
    'enrich_always',  -- mandatory, runs in pre/post pass (SAR, launch price) — not gap flow
    'flag_only',      -- log to missing_fields_log but skip enrichment (admin fills manually)
    'skip'            -- never log, never enrich (chipset details, colour_depth, audio_codecs)
);

CREATE TYPE pipeline.threshold_op_kind AS ENUM (
    'lt',             -- enrich if current count < threshold_count
    'lte',
    'eq',
    'is_null'         -- enrich only if currently null
);

CREATE TABLE pipeline.gap_enrichment_policy (
    policy_id             SERIAL PRIMARY KEY,
    field_path            TEXT NOT NULL UNIQUE,
    policy                pipeline.enrichment_policy_kind NOT NULL,
    min_tier_id           INTEGER REFERENCES pipeline.lookup_price_tiers(tier_id),
    threshold_count       INTEGER,
    threshold_op          pipeline.threshold_op_kind,
    comma_split           BOOLEAN NOT NULL DEFAULT FALSE,
    preferred_site_hint   TEXT,
    enrichment_query_template TEXT,
    notes                 TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_threshold_consistency CHECK (
        (threshold_count IS NULL AND threshold_op IS NULL) OR
        (threshold_count IS NOT NULL AND threshold_op IS NOT NULL)
    ),
    CONSTRAINT chk_tier_only_for_enrich CHECK (
        policy != 'enrich' OR min_tier_id IS NOT NULL
    )
);

COMMENT ON TABLE pipeline.gap_enrichment_policy IS
'Field-level policy controlling gap analyzer behavior. Replaces the static FIELD_PRIORITY_MAP
in field_mapping.py for the v2 upgrade. Gap analyzer reads this table at runtime, looks up
the phone tier from variants.launch_price + lookup_price_tiers, and decides per-field action:
- enrich: log to missing_fields_log if (phone tier sort_order <= field min_tier sort_order)
  AND threshold criteria met (if specified).
- enrich_always: never reaches gap flow — handled by mandatory pre/post enrichment.
- flag_only: log to missing_fields_log with is_flag_only=true, enrichment skips it.
- skip: do nothing (no log row, no enrichment).';

COMMENT ON COLUMN pipeline.gap_enrichment_policy.threshold_count IS
'For array fields: enrich only if current array length matches threshold_op against this
count. Example: display_features with threshold_op=lt, threshold_count=3 means
"enrich only when fewer than 3 features extracted". Null = no threshold gating.';

COMMENT ON COLUMN pipeline.gap_enrichment_policy.comma_split IS
'If TRUE, the gap analyzer splits the field value on commas before counting (used for
string fields like battery_and_charging_features that store comma-separated feature names).
If FALSE, length is taken from array length directly.';

-- Seed rows: the full INSERT block is in Section 4.5 below.
-- Antigravity: apply the schema (above) first, then apply the full Section 4.5
-- INSERT block as part of Migration 42. Do NOT skip the Section 4.5 seed.
```

**Verification:**

```sql
SELECT field_path, policy, min_tier_id, threshold_count, threshold_op
FROM pipeline.gap_enrichment_policy
ORDER BY policy, field_path;
-- Expected: ~40 rows seeded covering chipset, camera, display, charging, security, audio, certifications, extras
```

**Rollback:**
```sql
DROP TABLE pipeline.gap_enrichment_policy;
DROP TYPE pipeline.enrichment_policy_kind;
DROP TYPE pipeline.threshold_op_kind;
```

---

### Migration 43 — Add chipset & enrichment flag columns to `pipeline.normalized_spec_json`

**Why:** Three new per-phone flags need to live on `normalized_spec_json` because they're produced during normalization but consumed by gap analyzer and admin UI:

1. **`new_chipset_detected BOOLEAN`** — set TRUE by the chipset DB-injection branch (Section 2.2) when a chipset name resolves but no row exists in `mobile_specs.chipsets`. Admin UI surfaces this so admin can add the chipset row, after which a re-run injects the details automatically.

2. **`chipset_name_enriched BOOLEAN`** — set TRUE when the pre-normalizer chipset name enrichment (Section 2.1) had to run (i.e. Run A didn't extract a chipset name). Useful for tracking Samsung/other-OEM extraction quality over time.

3. **`tier_id INTEGER`** — cached tier classification (FK to `lookup_price_tiers`) computed once during gap analysis from `variants.is_base_variant=true → launch_price`. Caching avoids recomputing on every read.

Alternative considered: put these in a separate `pipeline.phone_pipeline_flags` table. Rejected because they're 1:1 with `normalized_spec_json` and adding a row in a join table for every phone is unnecessary I/O.

**SQL:**

```sql
ALTER TABLE pipeline.normalized_spec_json
    ADD COLUMN new_chipset_detected   BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN chipset_name_enriched  BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN tier_id                INTEGER REFERENCES pipeline.lookup_price_tiers(tier_id),
    ADD COLUMN price_verified_at      TIMESTAMPTZ;

COMMENT ON COLUMN pipeline.normalized_spec_json.new_chipset_detected IS
'TRUE when the chipset name was successfully resolved but no row exists in
mobile_specs.chipsets. Indicates admin must add the chipset row, after which
a normalizer re-run injects detail fields automatically.';

COMMENT ON COLUMN pipeline.normalized_spec_json.chipset_name_enriched IS
'TRUE when chipset.chipset_name was filled by the pre-normalizer Gemini enrichment pass
(typically for Samsung phones, where the OEM India site does not list the SoC).';

COMMENT ON COLUMN pipeline.normalized_spec_json.tier_id IS
'Cached price tier (from lookup_price_tiers) based on the base variant launch_price.
Populated by gap_analyzer at runtime. NULL until gap analysis runs.';

COMMENT ON COLUMN pipeline.normalized_spec_json.price_verified_at IS
'Timestamp of last successful launch price verification via Gemini grounded search.
NULL means price has never been verified. Set by pre_normalizer_enrichment on
successful price enrichment. Used by _needs_price_enrichment() to skip re-verification
on routine normalizer re-runs (saves ₹2.70 per skipped run).';
```

**Verification:**

```sql
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'normalized_spec_json'
  AND column_name IN ('new_chipset_detected', 'chipset_name_enriched', 'tier_id', 'price_verified_at');
-- Expected: 4 rows
```

**Rollback:**
```sql
ALTER TABLE pipeline.normalized_spec_json
    DROP COLUMN new_chipset_detected,
    DROP COLUMN chipset_name_enriched,
    DROP COLUMN tier_id,
    DROP COLUMN price_verified_at;
```

---

### Migration 44 — Add `is_flag_only` column to `pipeline.missing_fields_log`

**Why:** When the gap analyzer logs a flag-only field (bands_2g/3g/4g/5g), enrichment must know to skip it. The simplest signal is a column on the log row itself — enrichment filters `WHERE is_flag_only = FALSE` when claiming work.

**SQL:**

```sql
ALTER TABLE pipeline.missing_fields_log
    ADD COLUMN is_flag_only BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN pipeline.missing_fields_log.is_flag_only IS
'TRUE when the gap was logged for admin visibility only — enrichment must skip these.
Per pipeline.gap_enrichment_policy, fields like bands_2g/3g/4g/5g are flag_only because
Run A reliably extracts them (99%+) and the 1% missing case is faster to fix manually
than to spend ₹2.70 on a Gemini query.';
```

**Verification:**

```sql
SELECT column_name, data_type, column_default
FROM information_schema.columns
WHERE table_schema = 'pipeline'
  AND table_name = 'missing_fields_log'
  AND column_name = 'is_flag_only';
-- Expected: 1 row, data_type = boolean, default = false
```

**Rollback:** `ALTER TABLE pipeline.missing_fields_log DROP COLUMN is_flag_only;`

---

## Section 2 — Pre-normalizer enrichment pass

A new orchestration module — `app/services/pre_normalizer_enrichment.py` — runs immediately after `spec_json_builder` and before `normalizer.run_normalisation()`.

### 2.1 Launch price enrichment (mandatory, runs for every phone)

**Why this runs before normalization, not after:**
- The launch price determines the phone's tier.
- Tier governs all downstream gap analyzer + enrichment decisions.
- If tier is unknown at normalization time, every conditional check fails (e.g. Step 8.7's wireless cascade can't decide whether to default-false or leave-null without knowing the price).

**Why mandatory for every phone:**
- LLM extraction occasionally returns discounted prices (e.g. Flipkart sale price ₹16,999 instead of MRP ₹20,999) or hallucinated prices for new launches.
- Launch price is the primary commercial fact about the phone — users filter on it, tier classification depends on it.
- ₹2.70 per phone is acceptable cost for the field that gates everything else.

**Query template:**

```
"What is the official launch MRP (maximum retail price) in India for all RAM and storage
variants of the {brand} {model_name}? Return per-variant in format
'8GB/128GB: ₹X,XXX | 12GB/256GB: ₹Y,YYY' — list every distinct configuration."
```

**Behavior:**
- One Gemini grounded call per phone, parsed into per-variant prices.
- For each variant in `extracted_json.variants[]`, match by `ram_capacity` + `storage_capacity` and update `launch_price`.
- If Gemini returns a price within ±2% of the LLM-extracted value → keep LLM value (verified, no override).
- If Gemini returns a price outside ±2% → override with Gemini value, log `launch_price_corrected` issue.
- If Gemini fails or returns no parseable result → keep LLM values, log `launch_price_enrichment_failed` issue, continue pipeline.
- This call is **outside the per-phone enrichment cap** — counts as mandatory cost.

**Failure handling:** Never block the pipeline. A failed price enrichment falls back to LLM value, and if LLM value is also null, the gap analyzer flags it for manual admin fill.

**Trigger conditions:**
- First-time ingest of a new phone → always run.
- Admin re-trigger via Admin UI → run.
- Routine normalizer re-runs (e.g. after a chipset row is added) → **skip** (price already verified, don't pay ₹2.70 again).

This means `pre_normalizer_enrichment` needs a `force` flag and a way to check whether price was previously verified. This is handled by the `pipeline.normalized_spec_json.price_verified_at TIMESTAMPTZ` column (defined explicitly in Migration 43 above). The `_needs_price_enrichment()` function in Section 2.4 reads this column and short-circuits the enrichment when it's non-null and `force=False`.

### 2.2 Chipset name enrichment (conditional)

**Why this is conditional:**
- 99% of phones — chipset name is on the OEM site or aggregator. Run A's extraction (per rule 5a in `_EXTRACTION_RULES`) handles it correctly.
- 1% case — **all Samsung India phones**. The Samsung India product pages never list the SoC name (Samsung policy: only marketing names like "powerful processor"). Run A often falls back to transcript mentions, which are unreliable.

If `chipset.chipset_name` is missing at this stage, **everything downstream that depends on chipset DB-injection fails silently** — the phone enters the system with all chipset detail fields null, gap analyzer skips them (chipset details are `skip` policy), admin has to fill 8+ fields manually for what should be a 1-cell DB lookup.

**Behavior:**
- Check `extracted_json["chipset"]["chipset_name"]`. If null or empty string → run enrichment.
- Query template:
  ```
  "What is the exact SoC / chipset name in the {brand} {model_name} smartphone?
  Return only the canonical name in format 'Brand Marketing-Name' (e.g. 'Qualcomm Snapdragon 7s Gen 2',
  'MediaTek Dimensity 9200'). Strip any internal part numbers like SM7435-AB or MT6985."
  ```
- On success: write the string to `chipset.chipset_name`, set `normalized_spec_json.chipset_name_enriched = TRUE`.
- On failure: leave null, log `chipset_name_enrichment_failed`, continue pipeline. Normalizer's chipset injection branch will then leave all chipset details null, and gap analyzer's `new_chipset_detected` flag won't fire (because there's no name to look up). Admin UI surfaces "chipset name missing" as a flag-only issue.

**Mandatory but conditional:** Outside the per-phone enrichment cap (like launch price). Only runs when needed.

### 2.3 Mini price normalizer (between pre-enrichment and main normalizer)

**Why:** Gemini returns price strings like `"₹20,999"`, `"20,999 INR"`, `"INR 20999"`, `"20999"`. The main normalizer's Step 6 (unit stripping) and Step 8 (range validation) need clean integers. Running the mini normalizer immediately after price enrichment makes the data clean by the time `run_normalisation()` starts.

**Logic:**
```
For each variant in extracted_json["variants"]:
    raw = variant["launch_price"]
    if raw is None: continue
    if isinstance(raw, int): continue   # already clean
    # Strip currency, commas, whitespace, and trailing 'INR'
    cleaned = re.sub(r"[₹,\s]|INR", "", str(raw), flags=re.IGNORECASE).strip()
    try:
        variant["launch_price"] = int(cleaned)
    except ValueError:
        variant["launch_price"] = None
        # Log issue: price_parse_failed, raw_value=raw
```

This is 10 lines of Python, runs synchronously, no DB calls.

### 2.4 Pre-normalizer module skeleton

```python
# app/services/pre_normalizer_enrichment.py

import asyncio
import logging
import re
from datetime import datetime
from typing import Any

from app.services.gemini_client import call_gemini_grounded
from app.repositories.pipeline_run_repo import update_normalized_spec_flag

logger = logging.getLogger(__name__)

_PRICE_TOLERANCE_PCT = 0.02  # 2% — anything within this is "verified", not corrected


async def run_pre_normalizer_enrichment(
    extracted_json: dict[str, Any],
    *,
    brand: str,
    model_name: str,
    normalized_id: int,
    price_verified_at: datetime | None = None,
    force_price_check: bool = False,
) -> tuple[dict[str, Any], list[dict]]:
    """
    Runs immediately after spec_json_builder, before normalizer.run_normalisation().

    Args:
        price_verified_at: from pipeline.normalized_spec_json.price_verified_at. If
            non-null and force_price_check is False, launch price enrichment is
            skipped (price was previously verified — don't pay ₹2.70 again).

    Returns:
        (updated_extracted_json, issues_list)
    """
    issues: list[dict] = []

    # ─── 2.1 Launch price enrichment ─────────────────────────────────────
    if _needs_price_enrichment(extracted_json, force_price_check, price_verified_at):
        price_issues = await _enrich_launch_prices(extracted_json, brand, model_name, normalized_id)
        issues.extend(price_issues)

    # ─── 2.2 Chipset name enrichment (conditional) ───────────────────────
    chipset = extracted_json.get("chipset") or {}
    if not chipset.get("chipset_name"):
        chip_issues = await _enrich_chipset_name(extracted_json, brand, model_name, normalized_id)
        issues.extend(chip_issues)

    # ─── 2.3 Mini price normalizer (strip currency/commas, cast int) ─────
    parse_issues = _normalize_price_strings(extracted_json)
    issues.extend(parse_issues)

    return extracted_json, issues


def _needs_price_enrichment(
    extracted_json: dict,
    force: bool,
    price_verified_at: datetime | None,
) -> bool:
    """Return True if launch price enrichment should run.

    Order of checks:
      1. force=True overrides everything → run.
      2. Previously verified (price_verified_at IS NOT NULL) → skip.
      3. Otherwise, run only if any variant has a null launch_price.
    """
    if force:
        return True
    if price_verified_at is not None:
        return False  # already verified, don't re-pay ₹2.70
    variants = extracted_json.get("variants") or []
    return any(v.get("launch_price") is None for v in variants)


async def _enrich_launch_prices(
    extracted_json: dict, brand: str, model_name: str, normalized_id: int
) -> list[dict]:
    """Single Gemini grounded call, parses multi-variant pricing.

    On success → updates variants[*].launch_price + sets normalized_spec_json.price_verified_at = NOW().
    On match within ±2% of LLM value → keep LLM value, still update price_verified_at.
    On match outside ±2% → override + log launch_price_corrected.
    On no match / Gemini failure → log launch_price_enrichment_failed, do NOT set price_verified_at.
    """
    # Implementation: build query, call Gemini, parse response, match to variants by RAM+storage
    ...


async def _enrich_chipset_name(
    extracted_json: dict, brand: str, model_name: str, normalized_id: int
) -> list[dict]:
    """Single Gemini grounded call, fills chipset.chipset_name."""
    # On success: write name, mark normalized_spec_json.chipset_name_enriched = TRUE
    # On failure: log chipset_name_enrichment_failed
    ...


def _normalize_price_strings(extracted_json: dict) -> list[dict]:
    """Strip currency/commas/whitespace, cast int. Null on parse failure."""
    issues: list[dict] = []
    variants = extracted_json.get("variants") or []
    for i, variant in enumerate(variants):
        raw = variant.get("launch_price")
        if raw is None or isinstance(raw, int):
            continue
        cleaned = re.sub(r"[₹,\s]|INR", "", str(raw), flags=re.IGNORECASE).strip()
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
    return issues
```

---

## Section 3 — Normalizer changes (additions to v1)

### 3.1 Step 4 — Chipset DB-injection branch

**Why:** Today, `_resolve_scalar_fks` resolves `chipset.chipset_name` → `chipset_id` via LOOKUP_CACHE. But the LLM-extracted chipset detail fields (`gpu_name`, `cpu_architecture`, `fabrication_node`, `cpu_efficiency_cores`, `cpu_performance_cores`, `cpu_high_performance_cores`, `npu_tops`, `npu_details`) are kept as-is from extraction. That's a problem in two cases:

1. **Chipset already in DB** → LLM-extracted values are redundant at best, contradictory at worst. The DB row is the source of truth (admin-curated, verified). Inject the DB values, override LLM values.
2. **Chipset NOT in DB** → LLM-extracted values are unreliable for new chipsets (training cutoff, hallucinations). Leave them null, surface a flag for admin to add the chipset row.

**Logic — runs inside `_resolve_scalar_fks` immediately after `chipset.chipset_name` resolves:**

> **Implementation note on async pattern:** `run_normalisation()` is async but wraps sync DB calls via `asyncio.to_thread()` (per v1 convention). All new DB calls in the chipset injection branch must follow the same pattern. The `LOOKUP_CACHE.get_chipset_row(chipset_id)` lookup is in-memory and synchronous — loaded once at app startup, no I/O at runtime. The `update_normalized_spec_flag` call wraps a synchronous repository function via `asyncio.to_thread()` to match v1 convention.

```python
# Inside _resolve_scalar_fks, immediately AFTER chipset.chipset_name resolves to chipset_id:

if chipset_id is not None:
    # Inject DB values, overriding any LLM-extracted detail fields
    db_chipset = LOOKUP_CACHE.get_chipset_row(chipset_id)   # in-memory dict, no DB I/O
    chipset_block = normalized_json.setdefault("chipset", {})
    for col in (
        "gpu_name", "cpu_architecture", "fabrication_node",
        "cpu_efficiency_cores", "cpu_performance_cores", "cpu_high_performance_cores",
        "npu_tops", "npu_details",
        "gpu_unit_type", "gpu_unit_count", "number_of_cores",
    ):
        db_val = db_chipset.get(col)
        if db_val is not None:
            chipset_block[col] = db_val
    logger.info("chipset_db_injection: chipset_id=%d, injected from DB", chipset_id)
else:
    # chipset_name resolved to NULL (not in DB)
    chipset_name = normalized_json.get("chipset", {}).get("chipset_name")
    if chipset_name:
        # We have a name but no DB row — flag for admin
        # Sync repo function wrapped via to_thread to match existing v1 pattern.
        await asyncio.to_thread(
            update_normalized_spec_flag,
            normalized_id,
            new_chipset_detected=True,
        )
        logger.info("new_chipset_detected: %r — admin must add row to mobile_specs.chipsets", chipset_name)
    # else: chipset name is also null — leave everything null, gap analyzer will surface
```

**Important — `cpu_clock_speed` and `gpu_clock_speed` are NOT in the injection list.** These two are phone-specific (OEMs bin chipsets and underclock for thermals — Motorola's SD7s Gen 2 runs at 2.4 GHz, iQOO's at 2.5 GHz). They remain whatever the LLM extracted (or null), and gap analyzer logs them as enrichment targets for the combined CPU+GPU clock query (see Section 4.6).

**`LOOKUP_CACHE.get_chipset_row` requires a one-time startup load.** Add to `app/config/field_mapping.py` alongside the existing FK caches:

```python
class LookupCache:
    # ... existing scalar/array FK caches ...

    _chipset_rows: dict[int, dict] = {}  # chipset_id → full row dict

    @classmethod
    def warm_chipset_rows(cls, conn) -> None:
        """Called once at app startup. Loads entire mobile_specs.chipsets into memory.
        Table is small (~500 rows max), update frequency is low (~10/quarter),
        per-phone read frequency is high (every normalization). Caching is the right tradeoff."""
        rows = conn.execute("SELECT * FROM mobile_specs.chipsets").fetchall()
        cls._chipset_rows = {r["chipset_id"]: dict(r) for r in rows}
        logger.info("LOOKUP_CACHE: warmed %d chipset rows", len(cls._chipset_rows))

    @classmethod
    def get_chipset_row(cls, chipset_id: int) -> dict:
        return cls._chipset_rows.get(chipset_id, {})

    @classmethod
    def reload_chipset_rows(cls, conn) -> None:
        """Called by admin UI after manually adding/editing a chipset row,
        so the next normalization run picks up the change without an app restart."""
        cls.warm_chipset_rows(conn)
```

Hook `warm_chipset_rows()` into the existing FK cache warm-up in app startup (wherever `LookupCache.warm_*` is called today).

### 3.2 Step 8.7 — Wireless cascade gated at ₹30,000

**Why the change from v1:** v1's unconditional default `wireless_charging = null → False` breaks the pipeline for premium phones where wireless charging is plausibly present but the LLM missed it. After v1 Step 8.7 defaults it to False, gap analyzer's dependency filter then skips `wireless_charging_power` from enrichment because "no wireless charging means no power field" — and the phone gets committed with wireless charging set to False when it should be True.

**Why ₹30,000 specifically:** Wireless charging market data — phones below ₹30,000 in 2026 almost never have it (verified manually against current OnePlus, Realme, Vivo, Motorola, Samsung mid-range lineups). Above ₹30,000, it's a real possibility worth enriching. ₹30,000 is the boundary between **Budget tier (≤ ₹25k) + lower Midrange** and **upper Midrange + Premium + above** in your tier table. Realistically anything between ₹25k-30k is also unlikely to have wireless charging, so ₹30k is the right cutoff.

**New Step 8.7 cascade logic:**

```python
# Inside _apply_boolean_defaults(), replace the existing wireless cascade with:
charging = data.get("charging")
variants = data.get("variants") or []
base_variant_price = next(
    (v.get("launch_price") for v in variants if v.get("is_base_variant") is True),
    None
)

if isinstance(charging, dict):
    if charging.get("wireless_charging") is None:
        # Tier-gated: only default to False for phones < ₹30,000
        if base_variant_price is not None and base_variant_price < 30000:
            charging["wireless_charging"] = False
            charging["wireless_charging_power"] = None
            charging["wireless_charging_standard"] = None
            charging["reverse_wireless_charging"] = False
            charging["reverse_wireless_charging_power"] = None
        else:
            # ≥ ₹30,000 → leave null, gap analyzer will enrich
            pass
    elif charging.get("wireless_charging") is False:
        # Explicitly False → enforce cascade nulls
        charging["wireless_charging_power"] = None
        charging["wireless_charging_standard"] = None
        charging["reverse_wireless_charging"] = (
            False if charging.get("reverse_wireless_charging") is None
            else charging.get("reverse_wireless_charging")
        )
        if charging.get("reverse_wireless_charging") is False:
            charging["reverse_wireless_charging_power"] = None
```

This still satisfies the original v1 goal (cleaner outputs for budget phones) without masking genuine missing data on premium phones.

### 3.3 Updated `run_normalisation()` step sequence (final)

```python
# Step 2.5 — Chipset deduplication (existing)
# Step 3   — Discard RUN_C fields (existing)
# Step 3.5 — Rear camera lens count derivation (v1)
# Step 4 pre-fill — Widevine defaults (v1)
# Step 4   — Scalar FK resolution
#            ↳ INCLUDES new chipset DB-injection branch (Section 3.1)
# Step 5   — Array FK resolution (existing)
# Step 6   — Unit stripping (existing)
# Step 7   — Boolean coercion (existing)
# Step 8   — Range validation (existing)
# Step 8.5 — Brand charging fallback (existing)
# Step 8.6 — BIS hardcode (existing)
# Step 8.7 — Boolean defaults + wireless cascade (v2: tier-gated)
# Step 8.8 — Microphone + speaker positions (v1)
# Step 8.9 — Buttons cleanup (v1)
# Step 9   — Persist normalized_spec_json
# Step 10  — Mark run complete
```

---

## Section 4 — Gap analyzer changes

### 4.1 New flow

```
1. Fetch normalized_spec_json
2. Compute base variant launch_price → look up tier_id in lookup_price_tiers
3. UPDATE pipeline.normalized_spec_json SET tier_id = X
4. _walk_nulls() — same as today: collect all null + empty-array paths
5. Apply dependency filters — same as today (has_stylus, wireless_charging cascade)
6. For each gap path:
       Look up gap_enrichment_policy.field_path
       If no policy row → fall back to legacy FIELD_PRIORITY_MAP (transitional)
       Switch on policy.policy:
         skip          → drop, no log row
         enrich_always → drop (handled by pre/post enrichment), no gap row
         flag_only     → log to missing_fields_log with is_flag_only=TRUE
         enrich        → check tier eligibility + threshold
                         If phone_tier.sort_order > field.min_tier.sort_order → drop
                         If threshold specified:
                             length = (comma_split ? count_csv(value) : len(value or []))
                             if NOT threshold_op(length, threshold_count) → drop
                         else → log to missing_fields_log normally
7. If chipset_name resolved but no chipsets row → already flagged in normalizer (Section 3.1).
   Gap analyzer doesn't double-log chipset detail fields (they're policy=skip anyway).
8. Type B candidate logic — same as today
```

### 4.2 Tier lookup function

```python
def _classify_tier(base_variant_price: int | None) -> int | None:
    """Return tier_id from lookup_price_tiers, or None if price is null/out-of-range."""
    if base_variant_price is None or base_variant_price < 5000:
        return None  # out of supported range
    # Single query, can be cached at module level
    return _TIER_CACHE.get_tier_id_for_price(base_variant_price)
```

The cache is loaded at app startup from `SELECT tier_id, min_inr, max_inr FROM pipeline.lookup_price_tiers ORDER BY sort_order` and provides an in-memory `get_tier_id_for_price(price)` lookup. Same pattern as `LOOKUP_CACHE` in `field_mapping.py`.

### 4.3 Mandatory enrichment (outside the cap)

Three queries that **always run** regardless of tier:

| Query | When | Where |
|---|---|---|
| Launch price for all variants | Pre-normalizer (Section 2.1) | `pre_normalizer_enrichment.py` |
| SAR head value (India) | Post-normalizer enrichment, first call | `enrichment_orchestrator.py` |
| SAR body value (India) | Post-normalizer enrichment, second call | `enrichment_orchestrator.py` |

Plus the conditional one:

| Query | When | Where |
|---|---|---|
| Chipset name (only if null) | Pre-normalizer (Section 2.2) | `pre_normalizer_enrichment.py` |

These do **not** appear in `missing_fields_log` as standard rows. The pre-normalizer pass writes its own issue log entries; SAR queries run as the first two enrichment calls before the cap counter starts ticking. The cap counter in `enrichment_orchestrator` ignores rows where the field path matches `certifications.sar_head` or `certifications.sar_body`.

### 4.4 Per-tier enrichment cap enforcement

`enrichment_orchestrator` reads `normalized_spec_json.tier_id`, fetches the corresponding `enrichment_cap` from `lookup_price_tiers`, and processes `missing_fields_log` rows ordered by priority until either:
- All eligible rows are processed
- The cap is reached → remaining rows stay in `missing_fields_log` with status `pending_admin` for manual fill

The priority order within tier follows the hierarchy in Section 4.6.

### 4.5 `gap_enrichment_policy` seed data (full)

This is the full policy matrix derived from your hierarchy. Apply as an INSERT after Migration 42.

**Skip (never enriched, never logged):**

| field_path | reason |
|---|---|
| `chipset.gpu_name` | Filled by chipset DB-injection (Section 3.1). |
| `chipset.cpu_architecture` | Filled by chipset DB-injection. |
| `chipset.fabrication_node` | Filled by chipset DB-injection. |
| `chipset.cpu_efficiency_cores` | Filled by chipset DB-injection. |
| `chipset.cpu_performance_cores` | Filled by chipset DB-injection. |
| `chipset.cpu_high_performance_cores` | Filled by chipset DB-injection. |
| `chipset.npu_tops` | Filled by chipset DB-injection (or null + manual fill for new chipsets). |
| `chipset.npu_details` | Filled by chipset DB-injection. |
| `chipset.gpu_unit_type` | Filled by chipset DB-injection. |
| `chipset.gpu_unit_count` | Filled by chipset DB-injection. |
| `chipset.number_of_cores` | Filled by chipset DB-injection. |
| `displays[*].colour_depth` | Cheaper to fill manually in Admin UI than ₹2.70 per Gemini call. |
| `audio.audio_codecs` | devicespecifications.com always lists codecs in Run A. Missing case fills manually. |

**Flag-only (logged but never enriched):**

| field_path | reason |
|---|---|
| `network.bands_2g` | Run A 99%+ reliable after strict prompt rules; admin fixes the 1%. |
| `network.bands_3g` | Same as above. |
| `network.bands_4g` | Same as above. |
| `network.bands_5g` | Same as above. |

**Enrich always (mandatory, runs in pre/post pass — not gap flow):**

| field_path | when | reason |
|---|---|---|
| `variants[*].launch_price` | Pre-normalizer | Verifies + corrects discounted/hallucinated LLM prices. |
| `certifications.sar_head` | Post-normalizer, first | India-specific 0mm SAR not on GSMArena. Per-phone, regulatory-mandatory data. |
| `certifications.sar_body` | Post-normalizer, second | Same. |
| `chipset.chipset_name` | Pre-normalizer (conditional) | Samsung India site never lists SoC; required for DB-injection. |

**Enrich (tier-gated):**

| field_path | min_tier | threshold | reason |
|---|---|---|---|
| `chipset.cpu_clock_speed` | Entry Level (all) | — | Phone-specific (OEMs bin chipsets). Always enrich if chipset DB row left it null. |
| `chipset.gpu_clock_speed` | Entry Level (all) | — | Same. Combined with CPU clock in one query. |
| `camera_lenses[*].sensor_model` | Entry Level (all) | — | Sensor model is per-lens, per-phone. Excludes Macro + Depth lenses (always null per Run A rule 5f). |
| `camera_lenses[*].aperture` | Budget | — | Mid+ phones publish aperture; entry-level often don't have it. |
| `camera_lenses[*].focal_length` | Premium | — | Specialty info, only premium+ buyers care. |
| `camera_lenses[*].stabilization` | Budget | — | Important spec for mid+ phones. |
| `camera_lenses[*].sensor_size_denominator` | Premium | — | Niche spec, premium+ only. |
| `camera_lenses[*].pixel_size` | Premium | — | Niche spec, premium+ only. |
| `camera_lenses[*].fov` | Premium | — | Specialty spec for ultra-wide lenses; premium+ only. |
| `displays[*].pwm_frequency` | Entry Level (all) | — | Health-relevant spec for all users. |
| `displays[*].brightness_hbm` | Entry Level (all) | — | Outdoor-visibility spec, every user cares. |
| `displays[*].brightness_peak` | Entry Level (all) | — | Same. |
| `displays[*].display_features` | Entry Level (all) | `lt 3` (array) | Most phones have ≥3 features; if fewer extracted, likely missed. |
| `connectivity.usb_features` | Entry Level (all) | `lt 2` (array) | Universal info. |
| `os_and_security.security_features` | Budget | `lt 2` (array) | Mid+ phones have varied security suites. |
| `charging.battery_type` | Entry Level (all) | — | Li-Po vs Li-ion vs SiC matters for resale value. |
| `charging.battery_and_charging_features` | Budget | `lt 2` (comma-split string) | Premium+ phones have multiple features. |
| `charging.wireless_charging` | Midrange | — | Step 8.7 defaults False for <₹30k. Phones ≥₹30k (upper Midrange+) need enrichment — Midrange tier is correct cutoff to avoid data loss for ₹30k–₹50k phones. |
| `charging.wireless_charging_power` | Midrange | — | Only enriched if `wireless_charging` = True (cascade in orchestrator). |
| `charging.reverse_wireless_charging` | Midrange | — | Only enriched if `wireless_charging` = True. |
| `charging.reverse_wireless_charging_power` | Midrange | — | Only enriched if `reverse_wireless_charging` = True. |
| `certifications.ip_ratings` | Budget | — | Important spec from Budget+ tier. |
| `certifications.audio_certifications` | Budget | — | Dolby Atmos etc. — Budget+ phones often have these. |
| `certifications.video_certifications` | Premium | — | HDR10/Dolby Vision recording — Premium+ flagships. |
| `certifications.widevine_level` | Entry Level (all) | — | Defensive backup — Step 4 pre-fill defaults to L1 in 99% of cases. This row catches phones where pre-fill was skipped or overridden. |
| `extra_features` | Budget | `lt 4` (array) | Mid+ phones have richer feature lists. |

**SQL seed (complete, applied as part of Migration 42):**

```sql
-- Migration 42 seed — full policy matrix.
-- Apply this INSERT block immediately after the Migration 42 CREATE TABLE statement.

INSERT INTO pipeline.gap_enrichment_policy
    (field_path, policy, min_tier_id, threshold_count, threshold_op, comma_split, preferred_site_hint, notes)
VALUES
    -- ─── SKIP (never enriched, never logged) ─────────────────────────────────
    ('chipset.gpu_name',                       'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection in normalizer Step 4'),
    ('chipset.cpu_architecture',               'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.fabrication_node',               'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.cpu_efficiency_cores',           'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.cpu_performance_cores',          'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.cpu_high_performance_cores',     'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.npu_tops',                       'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection (or null + manual fill for new chipsets)'),
    ('chipset.npu_details',                    'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.gpu_unit_type',                  'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.gpu_unit_count',                 'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('chipset.number_of_cores',                'skip', NULL, NULL, NULL, FALSE, NULL,
     'Filled by chipset DB-injection'),
    ('displays[*].colour_depth',               'skip', NULL, NULL, NULL, FALSE, NULL,
     'Cheaper to fill manually in Admin UI than ₹2.70 per Gemini call'),
    ('audio.audio_codecs',                     'skip', NULL, NULL, NULL, FALSE, NULL,
     'devicespecifications.com always lists codecs in Run A; missing case fills manually'),

    -- ─── FLAG-ONLY (logged but never enriched) ───────────────────────────────
    ('network.bands_2g', 'flag_only', NULL, NULL, NULL, FALSE, 'oem-india',
     'Run A reliably extracts bands; flag admin if missed'),
    ('network.bands_3g', 'flag_only', NULL, NULL, NULL, FALSE, 'oem-india', NULL),
    ('network.bands_4g', 'flag_only', NULL, NULL, NULL, FALSE, 'oem-india', NULL),
    ('network.bands_5g', 'flag_only', NULL, NULL, NULL, FALSE, 'oem-india', NULL),

    -- ─── ENRICH_ALWAYS (mandatory pre/post — not in gap flow, recorded for reference) ─
    ('variants[*].launch_price',     'enrich_always', NULL, NULL, NULL, FALSE, 'flipkart.com|amazon.in',
     'Pre-normalizer launch price enrichment; verified per-variant'),
    ('certifications.sar_head',      'enrich_always', NULL, NULL, NULL, FALSE, 'tec.fptc.gov.in',
     'India 0mm SAR, mandatory regardless of tier'),
    ('certifications.sar_body',      'enrich_always', NULL, NULL, NULL, FALSE, 'tec.fptc.gov.in',
     'India 0mm SAR, mandatory regardless of tier'),
    ('chipset.chipset_name',         'enrich_always', NULL, NULL, NULL, FALSE, 'gsmarena.com',
     'Conditional: only runs if extracted_json.chipset.chipset_name is null'),

    -- ─── ENRICH — tier-gated (in gap flow, capped) ──────────────────────────
    -- Chipset clock speeds: ALL tiers (phone-specific, can''t be cached)
    ('chipset.cpu_clock_speed', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'qualcomm.com|mediatek.com',
     'Phone-specific (OEM binning). Combined with GPU clock in one query.'),
    ('chipset.gpu_clock_speed', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'qualcomm.com|mediatek.com',
     'Phone-specific. Combined with CPU clock in same query.'),

    -- Camera sensor names: ALL tiers (Macro/Depth excluded by enrichment logic, not by policy)
    ('camera_lenses[*].sensor_model', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Per-lens, per-phone. Excludes Macro + Depth (handled by enrichment orchestrator).'),

    -- Camera per-lens detail specs (premium niche specs)
    ('camera_lenses[*].aperture', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Mid+ phones reliably publish aperture'),
    ('camera_lenses[*].focal_length', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Specialty info, Premium+ buyers only'),
    ('camera_lenses[*].stabilization', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Important spec for mid+ phones'),
    ('camera_lenses[*].sensor_size_denominator', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Niche spec, Premium+ only'),
    ('camera_lenses[*].pixel_size', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Niche spec, Premium+ only'),
    ('camera_lenses[*].fov', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Specialty spec for ultra-wide; Premium+ only'),

    -- Display brightness + PWM (universal health-relevance)
    ('displays[*].pwm_frequency', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Health-relevant spec for all users'),
    ('displays[*].brightness_hbm', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Outdoor visibility, every user cares'),
    ('displays[*].brightness_peak', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Outdoor visibility, every user cares'),

    -- Display features (array, threshold lt 3)
    ('displays[*].display_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     3, 'lt', FALSE, 'gsmarena.com',
     'Enrich only if fewer than 3 features extracted'),

    -- USB features (array, threshold lt 2)
    ('connectivity.usb_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     2, 'lt', FALSE, 'gsmarena.com',
     'Universal info; enrich if fewer than 2 features'),

    -- Security features (array, threshold lt 2, Budget+)
    ('os_and_security.security_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     2, 'lt', FALSE, 'gsmarena.com',
     'Mid+ phones have varied security suites'),

    -- Battery type (universal: Li-Po / Li-ion / SiC)
    ('charging.battery_type', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Li-Po vs Li-ion vs SiC matters for resale value'),

    -- Battery and charging features (comma-split string, threshold lt 2, Budget+)
    ('charging.battery_and_charging_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     2, 'lt', TRUE, 'gsmarena.com',
     'Comma-separated string field — count by splitting on commas'),

    -- Wireless charging cascade — MIDRANGE min_tier (NOT Premium).
    -- Step 8.7 already defaults wireless_charging=False for phones <₹30,000.
    -- Phones ≥₹30,000 (i.e. upper Midrange + Premium + above) leave it null,
    -- and gap analyzer must enrich them. Setting min_tier=Midrange ensures
    -- a ₹35,000 phone is not lost between the Step 8.7 default and the policy.
    ('charging.wireless_charging', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'oem-india',
     'Step 8.7 defaults to False for <₹30k. Phones ≥₹30k (upper Midrange+) reach this policy.'),
    ('charging.wireless_charging_power', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'oem-india',
     'Only enriched when wireless_charging=True (cascade handled by orchestrator)'),
    ('charging.reverse_wireless_charging', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'oem-india',
     'Only enriched when wireless_charging=True'),
    ('charging.reverse_wireless_charging_power', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Midrange'),
     NULL, NULL, FALSE, 'oem-india',
     'Only enriched when reverse_wireless_charging=True'),

    -- Certifications (Budget+)
    ('certifications.ip_ratings', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Important from Budget+ tier'),
    ('certifications.audio_certifications', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Dolby Atmos etc. — Budget+ phones often have these'),
    ('certifications.video_certifications', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Premium'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'HDR10/Dolby Vision recording — Premium+ flagships'),

    -- Widevine level — defensive backup; Step 4 pre-fill (v1) handles 99% of cases.
    -- This row catches any phone where pre-fill was skipped (e.g. widevine_support=False
    -- with widevine_level still null, or pre-fill logic was overridden manually).
    ('certifications.widevine_level', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Entry Level'),
     NULL, NULL, FALSE, 'gsmarena.com',
     'Defensive: Step 4 pre-fill defaults to L1 — this catches edge cases where pre-fill was skipped'),

    -- Extra features (array, threshold lt 4, Budget+)
    ('extra_features', 'enrich',
     (SELECT tier_id FROM pipeline.lookup_price_tiers WHERE tier_name='Budget'),
     4, 'lt', FALSE, 'gsmarena.com',
     'Mid+ phones have richer feature lists; enrich if fewer than 4');
```

### 4.6 Enrichment hierarchy (order of queries inside the cap)

After SAR head + SAR body run (outside cap), discretionary queries process in this priority order until the cap is hit:

1. **Camera sensor names** — Main, Ultra-wide, Telephoto, Periscope (separate query per lens type present). For phones with ≥2 lenses of the same type (rare), append megapixel disambiguator: `"What is the sensor name of the 50MP telephoto camera on the Samsung Galaxy S24 Ultra?"`. Excludes Macro and Depth (always null).
2. **CPU + GPU clock speed** — single combined query per phone, only if chipset DB row left them null. Query template: `"What are the maximum CPU clock speed and GPU clock speed of the {chipset_name} chipset in the {brand} {model_name}?"`
3. **Display brightness fields** — PWM frequency, HBM brightness, peak brightness in a single query (or one query each if reliability suffers — test on 5 phones first).
4. **Battery type** — Li-Po vs Li-ion vs SiC.
5. **Wireless cascade** (Midrange+, when `wireless_charging` is null after normalizer Step 8.7 — i.e. base variant price ≥ ₹30,000):
   - Query 1: `wireless_charging` (boolean)
   - If True: Query 2: `wireless_charging_power`, `reverse_wireless_charging` (combined)
   - If reverse True: Query 3: `reverse_wireless_charging_power`
6. **Battery and charging features** (Budget+, if comma-split count < 2)
7. **Camera per-lens specs in order**: aperture → focal_length → stabilization → sensor_size_denominator → pixel_size → fov. One query per lens-spec combo. Excludes Macro and Depth.
8. **Certifications** (Budget+): IP ratings, audio certifications, video certifications.
9. **Display features** (if array length < 3)
10. **USB features** (if array length < 2)
11. **Security features** (Budget+, if array length < 2)
12. **Extra features** (Budget+, if array length < 4)
13. **All remaining policy-eligible fields** (Type A fillers).

When cap reached: remaining rows stay `pending_admin`, admin sees them in UI.

### 4.7 Cost projection per tier

At ₹2.70 per Gemini grounded query:

| Tier | Discretionary cap | Mandatory (SAR head + body + price) | Conditional (chipset name, ~0–1) | Max total cost |
|---|---|---|---|---|
| Ultra Flagship | 35 → ₹94.50 | 3 → ₹8.10 | 0–1 → ₹0–2.70 | ~₹105 |
| Flagship | 30 → ₹81.00 | 3 → ₹8.10 | 0–1 → ₹0–2.70 | ~₹92 |
| Premium | 25 → ₹67.50 | 3 → ₹8.10 | 0–1 → ₹0–2.70 | ~₹78 |
| Midrange | 25 → ₹67.50 | 3 → ₹8.10 | 0–1 → ₹0–2.70 | ~₹78 |
| Budget | 20 → ₹54.00 | 3 → ₹8.10 | 0–1 → ₹0–2.70 | ~₹65 |
| Entry Level | 10 → ₹27.00 | 3 → ₹8.10 | 0–1 → ₹0–2.70 | ~₹38 |

> Chipset name enrichment runs **only when `extracted_json.chipset.chipset_name` is null**. The most common case is Samsung phones (Samsung India never publishes SoC name), but it can fire for any brand if Run A failed to extract — e.g. new launches with sparse aggregator coverage, OCR failures, or transcript-only sources. Average rate across the catalog is roughly 5–15% of phones, dominated by Samsung.

For a target catalog of ~2000 phones (distributed roughly 5% Ultra Flagship, 10% Flagship, 15% Premium, 25% Midrange, 25% Budget, 20% Entry):
- Total ingest cost ≈ 2000 × weighted-average ≈ ₹140,000 one-time.
- Compared to "flagship cap (35) for every phone" → ₹210,000. Saves ₹70,000 on the bulk of cheap phones with thin spec sheets.

---

## Section 5 — Enrichment orchestrator changes

### 5.1 New responsibilities

1. **Read `normalized_spec_json.tier_id`** and corresponding `enrichment_cap`.
2. **Run mandatory queries first** (SAR head + SAR body) — these don't decrement the cap counter.
3. **Process `missing_fields_log`** in hierarchy order (Section 4.6), filtering `WHERE is_flag_only = FALSE`.
4. **Stop when cap hit** — remaining rows stay `pending_admin`.
5. **Combined queries** — group CPU+GPU clock into one Gemini call, brightness fields into one call (if reliability allows).
6. **Lens disambiguation** — when ≥2 lenses share `lens_type`, append MP to the query.
7. **Wireless cascade** — chain queries based on previous answer (don't run reverse_wireless_charging_power if reverse_wireless_charging came back False).

### 5.2 Cap counter logic

```python
class EnrichmentSession:
    def __init__(self, normalized_id: int, tier_id: int):
        self.normalized_id = normalized_id
        self.tier_id = tier_id
        self.cap = _fetch_cap_for_tier(tier_id)
        self.discretionary_count = 0

    async def run_mandatory(self, field_path: str, query: str):
        """SAR head, SAR body, etc. Outside cap."""
        result = await call_gemini_grounded(query)
        await _record_enrichment(self.normalized_id, field_path, result, mandatory=True)

    async def run_discretionary(self, field_path: str, query: str) -> bool:
        """Returns False if cap exhausted (caller stops)."""
        if self.discretionary_count >= self.cap:
            return False
        result = await call_gemini_grounded(query)
        await _record_enrichment(self.normalized_id, field_path, result, mandatory=False)
        self.discretionary_count += 1
        return True
```

### 5.3 Chipset detail skip logic

Enrichment must skip all `chipset.*` detail fields that aren't `chipset_name`, `cpu_clock_speed`, or `gpu_clock_speed`. The policy table already handles this (rows are `policy=skip` → no log row to begin with), but enrichment should also have a safety check: if a row somehow makes it to enrichment with a chipset detail path, drop it and log a warning.

---

## Section 6 — Run A prompt changes

Keep all existing rules. Add nothing — pre-normalizer chipset name enrichment is the safety net for Samsung; rule 5a (chipset name stripping) handles the rest at extraction time.

**Optionally remove** if confirmed redundant (token savings):

- Nothing in v2 makes any existing Run A rule redundant. Keep everything.

---

## Section 7 — Verification checklist

After all DB migrations and code changes are applied, run these checks:

### 7.1 DB integrity

```sql
-- All 4 new tables/columns exist
SELECT 1 FROM pipeline.lookup_price_tiers LIMIT 1;
SELECT 1 FROM pipeline.gap_enrichment_policy LIMIT 1;
SELECT new_chipset_detected, chipset_name_enriched, tier_id FROM pipeline.normalized_spec_json LIMIT 1;
SELECT is_flag_only FROM pipeline.missing_fields_log LIMIT 1;

-- Price tier coverage — every rupee in the supported range maps to exactly one tier
WITH gaps AS (
    SELECT
        a.tier_name AS a_name, a.min_inr, a.max_inr,
        b.tier_name AS b_name, b.min_inr AS b_min
    FROM pipeline.lookup_price_tiers a
    LEFT JOIN pipeline.lookup_price_tiers b
        ON b.sort_order = a.sort_order - 1
    WHERE a.sort_order > 1
      AND b.min_inr <> a.max_inr + 1
)
SELECT * FROM gaps;
-- Expected: 0 rows (no overlaps, no gaps)

-- Every gap_enrichment_policy with policy='enrich' has min_tier_id
SELECT field_path FROM pipeline.gap_enrichment_policy
WHERE policy = 'enrich' AND min_tier_id IS NULL;
-- Expected: 0 rows

-- Every flag-only row has preferred_site_hint set
SELECT field_path FROM pipeline.gap_enrichment_policy
WHERE policy = 'flag_only' AND preferred_site_hint IS NULL;
-- Expected: 0 rows (or accept this if not needed)
```

### 7.2 End-to-end smoke test

Pick three phones across tiers and run them through the full pipeline:

| Phone | Base price | Tier | Expected behavior |
|---|---|---|---|
| iPhone 15 Pro Max | ₹1,59,900 | Ultra Flagship | Cap=35, SAR+price (chipset name already on Apple India site so skipped), all camera/display/charging enriched, ~30+ queries used |
| Galaxy S24 Ultra | ₹1,29,999 | Ultra Flagship | Cap=35, SAR+price+chipset name (Samsung India omits SoC), full enrichment, ~30+ queries used. `chipset_name_enriched=TRUE` expected. |
| Motorola Edge 50 Fusion | ₹20,999 | Budget | Cap=20, no wireless enrichment (Step 8.7 defaults False since price < ₹30k), `wireless_charging_power` cascade-nulled, ~10–15 queries used |
| Redmi A3 | ₹7,499 | Entry Level | Cap=10, only critical fields enriched, `audio_codecs` skipped, `colour_depth` skipped, bands flag-only if missed |

Verify in each case:
- `normalized_spec_json.tier_id` set correctly
- `missing_fields_log` has rows only for `enrich` and `flag_only` policy fields
- Enrichment respects cap and skips chipset details
- For a Samsung phone, `normalized_spec_json.chipset_name_enriched = TRUE`
- For a phone with a new (uncataloged) chipset, `normalized_spec_json.new_chipset_detected = TRUE` and chipset detail fields all null

### 7.3 Cost verification

For each smoke-test phone, count actual Gemini queries from `enrichment_run_logs` and confirm total cost matches the tier cap × ₹2.70 + mandatory cost.

---

## Section 8 — Summary of all files changed

| File | Change |
|---|---|
| `pipeline.lookup_price_tiers` (new table) | Migration 41 — 6 seed rows |
| `pipeline.gap_enrichment_policy` (new table + 2 enums) | Migration 42 — ~40 seed rows (full INSERT block in Section 4.5) |
| `pipeline.normalized_spec_json` (existing) | Migration 43 — 4 new columns (`new_chipset_detected`, `chipset_name_enriched`, `tier_id`, `price_verified_at`) |
| `pipeline.missing_fields_log` (existing) | Migration 44 — 1 new column (`is_flag_only`) |
| `app/services/pre_normalizer_enrichment.py` (new file) | Section 2 — entry point for launch price + chipset name enrichment + mini price normalizer |
| `app/services/normalizer.py` | Section 3 — chipset DB-injection branch inside Step 4 (using `LOOKUP_CACHE.get_chipset_row`), tier-gated wireless cascade in Step 8.7 |
| `app/services/gap_analyzer.py` | Section 4 — policy table reads, tier lookup, threshold counting (incl. comma_split), flag_only handling |
| `app/services/enrichment_orchestrator.py` | Section 5 — cap counter, combined CPU+GPU clock query, lens disambiguation, mandatory-outside-cap split |
| `app/config/field_mapping.py` | Section 3.1 — new `LookupCache.warm_chipset_rows()` + `get_chipset_row()` + `reload_chipset_rows()`. Keep legacy `FIELD_PRIORITY_MAP` as fallback for transitional safety, but `gap_enrichment_policy` table wins when both are present. |
| `app/repositories/pipeline_run_repo.py` | New helper `update_normalized_spec_flag(normalized_id, **flag_kwargs)` — synchronous, called via `asyncio.to_thread` from normalizer. |
| Pipeline orchestrator entry point | Insert `pre_normalizer_enrichment` call between `spec_json_builder` and `normalizer.run_normalisation()`. **Antigravity: locate the actual orchestrator file before editing — confirmed candidates are `app/orchestrator/run_pipeline.py`, `app/services/pipeline_orchestrator.py`, or `app/main_pipeline.py`. Run `grep -rln "spec_json_builder" app/` to find the caller.** |
| `Database_migration.md` | Append Migrations 41, 42, 43, 44 with full Why/SQL/Verification/Result/Rollback |
| App startup hook | Wherever existing `LookupCache.warm_*` calls happen, add `LookupCache.warm_chipset_rows(conn)`. |

No changes required to:
- `commit_orchestrator.py`
- `extraction_run_a.py` / `extraction_run_b.py` / `extraction_run_c.py`
- `spec_template.yaml` (already correct from earlier migrations)
- `spec_json_builder.py`

### Pre-implementation discovery checklist (run before any edits)

```bash
# 1. Find the pipeline orchestrator (the file that calls spec_json_builder + normalizer in sequence)
grep -rln "spec_json_builder" app/

# 2. Find where LookupCache.warm_* is called at startup
grep -rn "warm_" app/ | grep -i lookup

# 3. Confirm normalizer.run_normalisation is async
grep -n "async def run_normalisation" app/services/normalizer.py

# 4. Confirm pipeline_run_repo exists or find its actual filename
ls app/repositories/ | grep -i pipeline
```

Antigravity must complete this checklist and confirm filenames before applying any code changes. The migrations (Section 1) can be applied independently of the filename discovery.

---

## Section 9 — Open design decisions (confirm before implementation)

These were resolved in conversation but should be stated explicitly for the implementing developer:

1. **Tier classification source** — base variant (`is_base_variant = true`) `launch_price`. Confirmed.
2. **`usb_features` threshold** — `< 2` (any phone has at least 2 USB features like OTG + Power Delivery). Confirmed.
3. **`audio_codecs` enrichment** — completely skipped. devicespecifications.com fills via Run A; missing case admin fills manually. Confirmed.
4. **`battery_and_charging_features`** — kept as comma-separated string (Option A). Gap analyzer splits on comma to count. No new lookup table this round. Future migration (Option B) deferred.
5. **`colour_depth` default** — neither hardcoded to 8 nor enriched. `policy=skip`. Admin fills manually. Confirmed.
6. **Mandatory queries outside cap** — SAR head, SAR body, launch price always. Chipset name conditional. Confirmed.
7. **Price tier boundaries** — Entry 5–15k, Budget 15–25k, Midrange 25–50k, Premium 50–80k, Flagship 80–120k, Ultra Flagship >120k. Confirmed.
8. **Per-tier caps** — Ultra 35, Flag 30, Premium 25, Mid 25, Budget 20, Entry 10. Confirmed.
9. **Wireless charging cutoff** — ₹30,000 base variant price. Phones below default `wireless_charging=False` in Step 8.7; phones above leave null for enrichment. Confirmed.
10. **CPU + GPU clock combined query** — yes, single Gemini call per phone. Test on 3 phones before bulk rollout. Confirmed in conversation.
11. **Camera sensor query disambiguation** — Telephoto and Periscope are separate `lens_type` values in the DB, so two-telephoto phones (S24 Ultra) self-disambiguate. MP disambiguator only kicks in when two lenses share the exact same `lens_type` (rare). Confirmed.
12. **Chipset detail enrichment** — entirely skipped (`policy=skip` for 11 chipset detail fields). Admin populates `mobile_specs.chipsets` once per new SoC; re-running normalizer on affected phones injects the data. Confirmed.

---

## Section 10 — Post-launch / deferred

- **`gap_enrichment_policy` admin UI** — surface this table in admin UI for live editing once the pipeline is stable. Until then, edit via SQL.
- **`battery_and_charging_features` → array migration** — deferred. The comma-split approach handles current need.
- **Price tier auto-recalibration** — yearly review of `lookup_price_tiers` thresholds against current OEM pricing. Manual UPDATE for now.
- **NPU details (when added to chipsets table)** — once admin adds NPU TOPS + name for new chipsets, those fields stay `skip` in `gap_enrichment_policy` and inherit values via DB-injection like all other chipset details.
- **GSMArena fallback for SAR** — if `tec.fptc.gov.in` consistently fails to return results, consider falling back to GSMArena × 4 conversion factor (EU 10mm → India 0mm approximation). Not in scope for this round.
- **Per-phone GPU/CPU clock confidence scoring** — Gemini sometimes returns reference spec instead of phone-specific. Add confidence parsing in v3.

End of roadmap.
