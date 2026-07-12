# Camera Features Architecture & New-Value Handling — Design Specification

## Purpose of this document

This document specifies the complete intended architecture for two intertwined concerns in the admin backend of the mobile-specs pipeline:

1. **The canonical + alias + UI-grouping ontology for camera features**, which has a non-standard three-table structure that differs from every other lookup field in the system.
2. **The system-wide behavior for handling new lookup values** that arrive from the LLM (or are added by the admin) for any field that uses a lookup table — not just camera features.

This document is written for a Claude session that has already examined the current state of `normalizer.py`, `commit_orchestrator.py`, `field_mapping.py`, and the `mobile_specs_repository.py` / `extraction_repository.py` repository files via the Obsidian MCP server, and understands the existing pipeline end-to-end.

The discussion that produced this specification covered both the normalizer and commit stages, the existing camera features DB schema (which I have the SQL for and will provide separately), and an iterative back-and-forth between Claude and ChatGPT on the architectural design. The conclusions in this document reflect points where both agreed, or where one was demonstrably correct after challenge.

---

## Section 1 — Current state of the relevant code

### 1.1 Normalizer (`app/services/normalizer.py`)

The normalizer is functionally complete and well-structured. The key points relevant to this specification:

- A global `LOOKUP_CACHE: dict[str, dict[str, int]]` is built at startup via `build_lookup_cache()` by querying every table referenced in `SCALAR_FK_MAP` and `ARRAY_FK_MAP` in `field_mapping.py`.
- During normalization, `_resolve_array_fks` walks every entry in `ARRAY_FK_MAP`, resolves each array element via `resolve_lookup_value()` (exact match → Levenshtein fuzzy with guards → `not_found`).
- On `not_found`, the value is excluded from the resolved array and `_send_to_staging()` writes a row to `pipeline.lookup_value_staging` with `extracted_value`, `target_lookup_table`, `field_path`, `url_registry_id`, and `source_stage="normalization"`.
- The cache is NOT auto-refreshed on staging inserts. An explicit `POST /extraction/cache/refresh` exists but is currently a manual call.

The current `field_mapping.py` entry for camera features is:

```python
"camera_features": "mobile_specs.lookup_camera_features.feature_name"
```

This means the normalizer only checks the canonical table. It has no knowledge of `lookup_feature_aliases`.

### 1.2 Commit orchestrator (`app/services/commit_orchestrator.py`)

The commit orchestrator runs in ordered steps (Step 1 through Step 20+) and writes to every `mobile_specs.*` table for a given phone. Each step calls into `mobile_specs_repository.py` which performs `UPSERT` operations.

Two important current behaviors:

- `_resolve_fk()` looks up values in `LOOKUP_CACHE`. If a value is not found at commit time, it logs a warning, appends to `unresolved_fields`, and **writes NULL** to the database column. The value is silently dropped.
- For `camera_features` specifically, `insert_camera_feature(model_id, feature_id)` writes a row to `phone_camera_features`. Marketing names from the staging queue never make it into the database because they're never resolved.

### 1.3 DB schema for camera features (current)

I will not reproduce the full SQL here — the user is providing it alongside this document. The relevant structural facts:

**`mobile_specs.lookup_camera_features`** — the canonical dictionary
- `feature_id SERIAL PK`
- `feature_name VARCHAR(100) NOT NULL UNIQUE`
- `category VARCHAR(50) NOT NULL` — one of ~16 internal ontology categories
- `subcategory VARCHAR(50)` nullable
- `description TEXT` nullable
- `feature_type VARCHAR(15) NOT NULL CHECK (...)` — `'Photography'` | `'Videography'` | `'Both'`
- `is_ai_powered BOOLEAN DEFAULT FALSE`
- Standard `created_at` / `updated_at` with trigger

**`mobile_specs.lookup_feature_aliases`** — the translator
- `alias_id SERIAL PK`
- `feature_id INT NOT NULL FK → lookup_camera_features`
- `brand_alias VARCHAR(100) NOT NULL`
- `brand_id INT NULLABLE FK → public.brands` — nullable for brand-agnostic aliases
- Partial unique indexes:
  - `(brand_alias, brand_id) WHERE brand_id IS NOT NULL`
  - `(brand_alias) WHERE brand_id IS NULL`

**`mobile_specs.phone_camera_features`** — the junction
- `model_id INT NOT NULL FK → phones`
- `feature_id INT NOT NULL FK → lookup_camera_features`
- `PRIMARY KEY (model_id, feature_id)`
- **Note: there is no `alias_id` column. This is correct and intentional — see Section 3.**

**Seeded data observation:** The current seed inserts ~150 rows into `lookup_camera_features`. About 15 of these violate the governance rule documented in the table's own comment by inserting brand-specific marketing names directly into the canonical table. Examples: `ProRAW Capture`, `Expert RAW`, `Apple Log`, `Deep Fusion`, `Photonic Engine`, `ZEISS Optics`, `Nightography`, `Super Steady`. These need to be moved to `lookup_feature_aliases` during a data cleanup pass. The structure is correct; the seeded data needs hygiene.

---

## Section 2 — What I want the system to do (high-level)

The system needs to handle four orthogonal concerns:

1. **Resolve canonical feature names** when the LLM extracts a string that matches a row in `lookup_camera_features.feature_name`.
2. **Resolve brand alias names** when the LLM extracts a brand-specific marketing term (e.g. `"Nightography"` from a Samsung phone) by translating it to the canonical `feature_id`.
3. **Handle new values gracefully** — when a value isn't in either table, flag it for admin review rather than silently dropping it, and provide a workflow for the admin to insert the new value into the appropriate lookup table at commit time. This behavior applies to **every lookup table in the system**, not just camera features. Camera features have additional metadata requirements that other tables don't.
4. **Render per-brand vocabulary** at the user-facing API layer — when a user queries a Samsung phone, the feature should display as "Nightography", not "Night Mode". This is a query-time concern using a `LEFT JOIN`.

The system must NOT:
- Silently drop unresolved values at commit time.
- Create new ontology categories or UI display groups automatically. Admin always picks from a fixed dropdown.
- Auto-assign a UI display group when inserting a new canonical feature. Admin specifies it explicitly.
- Pre-authorize commits with unresolved staging entries.

---

## Section 3 — The ontology hierarchy (conceptual)

The conceptual model has four layers, in this order of abstraction:

```
Camera Features (the entire concept)
    │
    ▼
UI Display Groups (5 — fixed, presentation only)
    │
    ▼
Ontology Categories (~16 — internal taxonomy, technical grouping)
    │
    ▼
Canonical Feature Names ("umbrellas" — rows in lookup_camera_features)
    │
    ▼
Brand Alias Names (rows in lookup_feature_aliases)
```

### 3.1 Concrete example using a real feature

```
UI Display Group:    "Core Photography Features"
    │
    └─ Ontology Category:    "Shooting Modes (Photography)"
           │
           └─ Canonical Feature ("umbrella"):    "Night Mode"
                  │
                  ├─ Samsung alias:    "Nightography"
                  ├─ Google alias:     "Night Sight"
                  ├─ OnePlus alias:    "Nightscape"
                  ├─ Xiaomi alias:     "Night Mode 2.0"
                  └─ Apple alias:      "Night Mode"    ← matches canonical, often the same string
```

A second example spanning UI groups:

```
UI Display Group:    "Video Features"
    │
    └─ Ontology Category:    "Stabilization"
           │
           └─ Canonical Feature ("umbrella"):    "Action Video Stabilization"
                  │
                  ├─ Samsung alias:    "Super Steady"
                  ├─ Apple alias:      "Action Mode"
                  └─ Google alias:     "Video Boost (stabilization)"
```

### 3.2 The "umbrella" terminology

During design discussion, the term "umbrella" was used informally to mean the **canonical feature**. Under one umbrella ("Night Mode") sit multiple brand-specific marketing names. The canonical feature is the brand-agnostic technical truth; the aliases are presentation vocabulary.

### 3.3 Why aliases must not live in the junction table

A previous discussion considered adding an `alias_id` column to `phone_camera_features`. This was rejected because:

- The alias is **derivable** from `(canonical feature_id, phone's brand_id)`. The junction storing `alias_id` would be redundant — `phone.brand_id` is already known, and `lookup_feature_aliases (feature_id, brand_id)` is unique.
- Storing `alias_id` couples capability truth (what the phone has) with presentation vocabulary (what the brand calls it). These are different concerns.
- If a brand renames a feature ("Nightography" → "Galaxy Night AI"), updating one alias row propagates everywhere. With `alias_id` stored, you'd need to update every historical junction row.
- The junction table is "this phone has this capability." Period.

The query that returns the correct per-brand name uses a `LEFT JOIN`:

```sql
SELECT
    COALESCE(a.brand_alias, f.feature_name) AS display_name,
    f.feature_name AS canonical_name,
    f.ui_display_group,
    f.category,
    f.feature_type,
    f.is_ai_powered
FROM mobile_specs.phone_camera_features pcf
JOIN mobile_specs.phones p USING (model_id)
JOIN mobile_specs.lookup_camera_features f USING (feature_id)
LEFT JOIN mobile_specs.lookup_feature_aliases a
    ON a.feature_id = f.feature_id
   AND a.brand_id = p.brand_id
WHERE pcf.model_id = $1
ORDER BY f.ui_display_group, f.category, f.feature_name;
```

For Samsung phones this returns "Nightography". For phones with no brand-specific alias, `COALESCE` falls back to the canonical name.

---

## Section 4 — UI Display Groups vs Ontology Categories

These are **different concerns** and they must not be confused. Both layers exist, both serve a purpose.

### 4.1 UI Display Groups — 5, fixed, presentation layer

```
1. Core Photography Features
2. Imaging Controls & Raw / Pro Features
3. Zoom & Stabilization
4. Location & Metadata
5. Video Features
```

These are the **only** groupings the user-facing UI ever shows. They are stable. They will not change with new feature additions. New features are always assigned to one of these five.

### 4.2 Ontology Categories — ~16, internal taxonomy, technical layer

These are the values currently in the `category` column of `lookup_camera_features`:

```
1.  Shooting Modes (Photography)
2.  Shooting Modes (Videography)
3.  Lens & Optics Technology
4.  Zoom Capabilities
5.  Stabilization
6.  Autofocus System
7.  Pro Mode/RAW/Manual
8.  HDR & Computational
9.  Audio Features
10. High Resolution
11. AI Powered Features
12. Special Effects & Filters
13. Multi-Capture
14. Metadata & Geotagging
15. Document Capture
16. Other Features/Miscellaneous
17. Video Format Features
```

These are used for internal organization, admin governance, filtering precision, and future querying capabilities like "show me all AI-powered photography features." They do not appear in the user-facing UI directly.

### 4.3 Why a single ontology category can span multiple UI groups

This is the key reason both layers must exist as separate columns rather than deriving one from the other.

Consider `"AI Powered Features"` as an ontology category. Its members span multiple UI groups:

- `Video Boost` → **Video Features**
- `Auto Frame` (AI framing for video) → **Video Features**
- `Photo Unblur` → **Core Photography Features**
- `AI Erase` → **Core Photography Features**
- `Face Unblur` → **Core Photography Features**

Similarly, `"Other Features/Miscellaneous"` contains:
- `Center Stage` (video calls) → **Video Features**
- `QR/Barcode Scanner` → could be **Core Photography Features** or **Location & Metadata** depending on UX intent

The mapping from `category` → `ui_display_group` is **not 1:1**. A separate column per feature row is the only clean way to handle this.

### 4.4 The chosen storage strategy

Add a `ui_display_group` column **directly to `lookup_camera_features`**. Not to a separate category-mapping table.

The category-level table was considered and rejected. The reasoning: a category table only works if every ontology category maps to exactly one UI group, but `AI Powered Features` and `Other Features/Miscellaneous` violate this. A hybrid (category mapping + feature-level override) adds query complexity for no real benefit at this scale. One column on the feature row handles every case uniformly.

---

## Section 5 — The 9 normalization scenarios

These are the cases the normalizer must handle when extracting `camera_features` from an LLM output. Each is named N1 through N9.

### N1 — Canonical name extracted directly

**Example:** Apple iPhone 16 Pro transcript says `"Night Mode"`.

- `"Night Mode"` is in `lookup_camera_features.feature_name` as the canonical name.
- Resolution: direct canonical lookup → `feature_id`.
- No staging. No admin action. No new rows.
- Frontend renders: `"Night Mode"` (no Apple-specific alias needed, or alias matches canonical).

**Eventually this becomes the most common scenario along with N2.**

### N2 — Known brand alias extracted

**Example:** Samsung Galaxy S25 Ultra transcript says `"Nightography"`.

- `"Nightography"` is in `lookup_feature_aliases.brand_alias` with `brand_id` = Samsung, `feature_id` → "Night Mode".
- Resolution: canonical lookup fails → alias lookup succeeds → `feature_id`.
- No staging. No admin action.
- Frontend renders: `"Nightography"` via the `LEFT JOIN` on alias table at query time.

**This becomes the dominant scenario in the mature steady state.**

### N3 — Canonical name extracted by a brand that didn't have it before

**Example:** Motorola Edge 60 Pro transcript says `"Night Mode"`, when Motorola previously had no entries for this canonical.

- Canonical lookup succeeds directly (same as N1).
- The phone gets the canonical `feature_id` in `phone_camera_features`.
- No alias needed. Motorola simply uses the canonical wording itself.
- No ontology change. No admin action.

**This applies to sub-brands like POCO using Xiaomi's terminology, generic Android terminology, etc.**

### N4 — New alias for an existing brand for an existing canonical

**Example:** Samsung Galaxy A80 transcript says `"Night Vision AI"` (Samsung's new sub-brand naming).

- Canonical lookup fails (not the canonical string).
- Alias lookup fails (not yet registered).
- **Staging triggered.**
- Admin UI presents the value with a "Map to canonical" dropdown of existing canonicals.
- Admin selects: canonical = "Night Mode", brand = Samsung (auto-detected), alias = "Night Vision AI".
- On commit: alias row inserted into `lookup_feature_aliases`. The phone's `camera_features` resolves to the canonical `feature_id`. Future Samsung A-series phones using this string resolve automatically (becomes N2).

### N5 — New alias for a new brand for an existing canonical

**Example:** Hypothetical "OpenAI Phone X" transcript says `"AI Night Vision"`.

- Canonical lookup fails. Alias lookup fails.
- Staging triggered.
- Admin maps the alias and adds the brand if it's new. Brand insertion into `public.brands` may need its own staging path or happen via a separate admin action.
- On commit: alias row inserted with the new brand_id. Future phones from this brand resolve automatically (becomes N2).

### N6 — Completely new canonical feature

**Example:** Motorola Razr Ultra 2027 transcript says `"Tilt Shift"`. This feature has never been seen for any brand.

- Canonical lookup fails. Alias lookup fails.
- Staging triggered.
- Admin UI presents an extended form with **required dropdowns**:
  - `feature_name` (pre-filled from extracted value, editable)
  - `category` — dropdown of the ~16 ontology categories (admin selects, never auto-filled)
  - `ui_display_group` — dropdown of the 5 UI display groups (admin selects, never auto-filled)
  - `feature_type` — dropdown: `Photography` / `Videography` / `Both`
  - `is_ai_powered` — checkbox
  - `subcategory` — optional free text
  - `description` — optional free text
- On commit: new row inserted into `lookup_camera_features` with all required metadata. Optionally an alias row is also inserted if the extracted string is brand-specific. Junction row inserted.
- **Future phones using this feature resolve automatically** (becomes N1 or N2 depending on whether the extracted string matches the canonical or an alias).

**This scenario is most common during early DB population. As the ontology matures, N6 becomes rare.**

### N7 — Alias collision (same string, different canonical meanings per brand)

**Example:** Samsung uses `"Vision Boost"` to mean HDR enhancement (canonical: "HDR Photography"). Xiaomi uses `"Vision Boost"` to mean AI sharpening (canonical: "AI Photo Enhancement").

- Alias resolution **must be brand-aware**.
- The normalizer needs access to `phones.brand_id` (available in `normalized_json["brand"]["brand_name"]`) during resolution.
- Resolution order:
  1. Brand-specific alias match `(brand_alias, brand_id)` → use that `feature_id`.
  2. Brand-agnostic alias match `(brand_alias, NULL)` → use that `feature_id`.
  3. Canonical name match → use that `feature_id`.
  4. None of the above → staging.

**Critical:** a simple flat merge of all aliases into one cache dict will produce wrong results when collisions exist. The cache structure must preserve brand information.

### N8 — Hallucinated/garbage extraction

**Example:** OnePlus 15 transcript extraction yields `"Quantum AI Photon Stabilizer"` — a made-up term, not a real feature.

- Both lookups fail. Staged.
- Admin reviews and rejects.
- Staging row marked as `rejected` (or equivalent). No ontology mutation. No junction row.
- Commit proceeds without this feature on the phone.

### N9 — Compound/malformed extraction

**Example:** Google Pixel 11 Pro transcript: LLM extracts `"Night Sight with Magic Eraser"` as a single string (two features fused).

- Both lookups fail (it's not a real single feature). Staged.
- Admin reviews. Two options:
  1. **Split** — admin enters two separate values: `"Night Sight"` and `"Magic Eraser"`. Each gets resolved individually (N2 if both already aliases exist, or N4/N6 if not).
  2. **Reject** — admin marks as garbage, similar to N8.

---

## Section 6 — Commit scenarios (C1–C9)

The commit scenarios mostly mirror the normalization scenarios. They describe what happens at commit time once admin has finished review.

### C1 — Fully resolved normal commit
Everything in `camera_features` already maps to existing canonical `feature_id`s. Commit inserts junction rows. No ontology changes.

### C2 — New alias inserted at commit
Admin mapped N4/N5 staging entries. Commit inserts the alias row(s) into `lookup_feature_aliases`, then inserts junction row(s) into `phone_camera_features` using the resolved canonical `feature_id`.

### C3 — New canonical feature inserted at commit
Admin filled the N6 form. Commit inserts the canonical row into `lookup_camera_features` with all required metadata (category, ui_display_group, feature_type), optionally inserts an alias row if the original extraction was brand-specific, then inserts the junction row.

### C4 — Admin rejects (from N8/N9)
Staging entry marked rejected. No ontology mutation. The corresponding entry is simply absent from the phone's resolved `camera_features` array. Commit proceeds without that feature.

### C5 — Admin remaps to a different canonical
Admin reviewed a staged alias and decided it actually belongs to a different canonical than initially suggested (or the LLM extracted a string that already exists under a different canonical than expected). Same as C2 mechanically — alias row inserted with admin's chosen `feature_id`.

### C6 — Admin edits metadata before insertion
For N6 commits, admin may revise the system's suggested category or UI group before pressing Commit. The form is the final source of truth.

### C7 — Duplicate ontology insertion race
Two admins simultaneously try to insert the same new canonical ("AI Reframe") from different phones. The UNIQUE constraint on `feature_name` prevents duplicates. One INSERT succeeds, the other fails — the orchestrator catches the conflict, fetches the now-existing `feature_id`, and proceeds with junction insertion using the existing row.

### C8 — Wrong alias correction
Discovered later: a previously inserted alias points to the wrong canonical. Admin manually corrects it via a separate admin tool (not part of the commit flow). The fix is an UPDATE to `lookup_feature_aliases.feature_id` for that row.

### C9 — Deprecated canonical (future scenario)
Years later, ontology cleanup may merge two canonicals or deprecate one. Not part of the current implementation scope; noted for future.

---

## Section 7 — The two commit flows

### 7.1 Normal commit flow (all values already resolved)

```
Admin checks values
    ↓
Admin presses Commit
    ↓
Resolver triggers — resolves FKs from LOOKUP_CACHE
    ↓
Insert/upsert values into mobile_specs.* tables
    ↓
Mark url_registry as stored_mainDB
    ↓
Done
```

This is the existing flow. No changes needed for fully-resolved phones.

### 7.2 New-value commit flow (one or more pending staging entries)

```
Normalizer flags unknown values (from LLM extraction)
    ↓
Values written to pipeline.lookup_value_staging with status='pending_review'
    ↓
Enrichment runs (independent of staging — fills nulls via LLM)
    ↓
Admin checks values on the Admin UI
    ↓
Admin may add new values manually (e.g. LLM missed something)
    │   → these are added to lookup_value_staging with source_stage='admin_override'
    │     if they don't resolve against the current LOOKUP_CACHE
    ↓
Admin presses Commit
    ↓
System raises a warning:
    "N new lookup value(s) will be automatically inserted into their
     respective lookup tables when you confirm. Review:
       - 'Tilt Shift' → mobile_specs.lookup_camera_features (new canonical)
       - 'AI Night Vision' → mobile_specs.lookup_feature_aliases (new Samsung alias)
       - 'NavIC' → mobile_specs.lookup_location_services (new value)"
    ↓
Admin presses Continue (confirmed_new_values = true)
    ↓
Auto-resolve step (commit orchestrator Step 2.5):
    For each pending_review staging entry:
      a. INSERT into target lookup table (with full metadata if camera_features)
      b. Hot-patch LOOKUP_CACHE with the new PK
      c. Back-patch final_json so the value is in the right place at commit time
      d. Mark staging entry resolved with new PK
    ↓
Resolver triggers — resolves remaining FKs (now everything is in LOOKUP_CACHE)
    ↓
Insert/upsert values into mobile_specs.* tables
    ↓
Mark url_registry as stored_mainDB
    ↓
Done
```

The warning is non-bypassable for the first Commit press. The admin must explicitly confirm with `confirmed_new_values = true` on the second press.

---

## Section 8 — Generic behavior applies to all lookup tables

The "new value at commit" flow is **not specific to camera features**. It applies uniformly to every lookup table referenced in `SCALAR_FK_MAP` and `ARRAY_FK_MAP`. Examples:

- New location service: `"NavIC"` → `lookup_location_services` (simple insert: only `location_system` is NOT NULL).
- New audio codec: `"LHDC 5.0"` → `lookup_audio_codecs` (simple insert).
- New Wi-Fi tech: `"Wi-Fi 8"` → `lookup_wifi_technologies` (simple insert).
- New band: `"n79"` → `lookup_network_bands` (simple insert).
- New camera feature: `"Tilt Shift"` → `lookup_camera_features` (**complex insert** — requires `category`, `ui_display_group`, `feature_type` from admin).

The auto-resolve step (Section 7.2 step 2.5) must:

1. Read all `pending_review` staging entries for the current `url_registry_id`.
2. For each entry, parse `target_lookup_table` → `(schema, table, value_column)`.
3. INSERT the value with whatever metadata the admin provided (most tables: just the value; camera features: full metadata payload).
4. Capture the returned PK.
5. Hot-patch `LOOKUP_CACHE[table_path][cleaned_value] = new_pk` so any later step in the commit can resolve through the cache without a DB roundtrip.
6. Back-patch `final_json`:
   - **Scalar FK fields** (`SCALAR_FK_MAP`): replace the string at `field_path` with the new PK.
   - **Array FK fields** (`ARRAY_FK_MAP`): APPEND the new PK to the existing array. **Do NOT replace the whole array — this is a current bug in `staging/resolve` that drops sibling resolved values.**
7. Update the staging row: `resolution='inserted_new'`, `resolved_lookup_id=<new_pk>`, `status='resolved'`.

For camera features specifically, step 3 needs additional metadata. The `StagingResolveRequest` payload (or the form on the admin UI for N6 commits) must include:

```json
{
  "staging_id": 123,
  "resolution": "inserted_new",
  "new_row_data": {
    "feature_name": "Tilt Shift",
    "category": "Special Effects & Filters",
    "ui_display_group": "Core Photography Features",
    "feature_type": "Photography",
    "is_ai_powered": false,
    "subcategory": "Creative",
    "description": "DSLR-style miniature effect via depth manipulation"
  },
  "also_insert_alias": {
    "brand_alias": "Tilt Shift",
    "brand_id": 7
  }
}
```

For all other lookup tables, `new_row_data` is optional or just `{value_column: extracted_value}`.

---

## Section 9 — Admin-typed values after normalization

If the admin types a new value into a lookup-backed field via the existing `spec/override` (or equivalent) endpoint **after normalization has finished**, the value enters `final_json` as a raw string. Two paths handle this:

1. **String matches an existing canonical or alias** — resolve immediately against `LOOKUP_CACHE` and write the PK. No staging needed.
2. **String matches nothing** — the override endpoint must automatically create a staging entry with `source_stage='admin_override'`. This ensures Phase 9 validation doesn't block the commit, and the same auto-resolve step in Section 7.2 handles it at commit time.

The override endpoint should look up the field in both `SCALAR_FK_MAP` and `ARRAY_FK_MAP`. If it's a lookup-backed field and the value doesn't resolve, create the staging entry transparently.

---

## Section 10 — DB migrations required

### Migration 1 — Add `ui_display_group` column to `lookup_camera_features`

```sql
ALTER TABLE mobile_specs.lookup_camera_features
ADD COLUMN ui_display_group VARCHAR(50)
    CHECK (ui_display_group IN (
        'Core Photography Features',
        'Imaging Controls & Raw / Pro Features',
        'Zoom & Stabilization',
        'Location & Metadata',
        'Video Features'
    ));

CREATE INDEX idx_camera_features_ui_group
ON mobile_specs.lookup_camera_features(ui_display_group);
```

### Migration 2 — Bulk-populate `ui_display_group` from existing `category`

Most rows map mechanically. Run these UPDATEs in order:

```sql
-- Video Features
UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Video Features'
WHERE category IN ('Shooting Modes (Videography)', 'Audio Features', 'Video Format Features')
   OR feature_type = 'Videography';

-- Zoom & Stabilization
UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Zoom & Stabilization'
WHERE category IN ('Zoom Capabilities', 'Stabilization', 'Autofocus System')
  AND ui_display_group IS NULL;

-- Imaging Controls & Raw / Pro Features
UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Imaging Controls & Raw / Pro Features'
WHERE category = 'Pro Mode/RAW/Manual'
  AND ui_display_group IS NULL;

-- Location & Metadata
UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Location & Metadata'
WHERE category = 'Metadata & Geotagging'
  AND ui_display_group IS NULL;

-- Everything else → Core Photography Features
UPDATE mobile_specs.lookup_camera_features
SET ui_display_group = 'Core Photography Features'
WHERE ui_display_group IS NULL;
```

### Migration 3 — Manual review of edge cases

After Migration 2, manually review ~15–20 rows where the bulk UPDATE may be wrong:

- `AI Powered Features` rows split across UI groups (Video Boost → Video Features, AI Erase → Core Photography Features, etc.).
- `Other Features/Miscellaneous` rows (Center Stage → Video Features, QR/Barcode Scanner → review).
- `Lens & Optics Technology` rows (Autofocus with Focus Pixels → Zoom & Stabilization).
- Anything that feels wrong on inspection.

### Migration 4 — Lock the column to NOT NULL

After every row has a value:

```sql
ALTER TABLE mobile_specs.lookup_camera_features
ALTER COLUMN ui_display_group SET NOT NULL;
```

### Migration 5 — Move brand-named canonical entries to aliases

The seed inserts ~15 brand-specific entries directly into `lookup_camera_features` that violate the governance rule. They need to be moved to `lookup_feature_aliases` pointing to the correct canonical, and the brand-named rows in `lookup_camera_features` need to be deleted (or merged if they would create new canonicals correctly named).

Examples requiring action:

| Current row in lookup_camera_features | Should become |
|---|---|
| `Nightography` | Alias for `Night Mode`, brand=Samsung |
| `Super Steady` | Alias for `Action Video Stabilization`, brand=Samsung |
| `ProRAW Capture` | Alias for `RAW Capture`, brand=Apple |
| `Expert RAW` | Alias for `RAW Capture`, brand=Samsung |
| `Apple Log` | Alias for `Log Video Recording`, brand=Apple |
| `Cinematic Blur` | Alias for `Cinematic Mode`, brand=Google |
| `ZEISS Optics` | Borderline — keep as canonical if treated as a hardware certification, otherwise move |
| `Deep Fusion` | Borderline — distinct computational system, may stay canonical |
| `Photonic Engine` | Borderline — distinct computational system, may stay canonical |

The borderline cases (`Deep Fusion`, `Photonic Engine`, `Magic Eraser`) are not just marketing names — they are proprietary computational systems. The user's call whether they get their own canonical row or get folded into a generic concept. This is a one-time ontology decision, not a recurring concern.

This migration is data-only and should be run carefully, ideally in a single transaction with verification.

---

## Section 11 — Code changes required

### 11.1 `field_mapping.py` — no change to the entry itself

`ARRAY_FK_MAP["camera_features"]` still points at `"mobile_specs.lookup_camera_features.feature_name"`. The alias resolution is handled inside the cache loader and resolver, not via a separate field mapping entry.

### 11.2 `normalizer.py` — load aliases into a brand-aware cache

Add a new global:

```python
# Structure: {cleaned_brand_alias: {brand_id_or_None: feature_id}}
# Allows brand-aware alias resolution for N7 collisions.
ALIAS_CACHE: dict[str, dict[int | None, int]] = {}
```

In `build_lookup_cache()`, after loading all the standard lookup tables, add:

```python
async def _load_aliases() -> None:
    """
    Load lookup_feature_aliases into ALIAS_CACHE.
    Structure preserves brand_id so brand-aware resolution works for N7.
    """
    client = get_client()
    result = (
        client.schema("mobile_specs")
        .table("lookup_feature_aliases")
        .select("brand_alias, brand_id, feature_id")
        .execute()
    )
    for row in (result.data or []):
        cleaned = clean_for_lookup(str(row["brand_alias"]))
        if cleaned not in ALIAS_CACHE:
            ALIAS_CACHE[cleaned] = {}
        ALIAS_CACHE[cleaned][row["brand_id"]] = row["feature_id"]
    logger.info("build_lookup_cache: loaded %d alias entries", sum(len(v) for v in ALIAS_CACHE.values()))
```

Modify `_resolve_array_fks()` so that for `concrete_path == "camera_features"` (or any path mapped to `lookup_camera_features.feature_name`), it uses an alias-aware resolution function:

```python
def resolve_camera_feature_value(
    raw_value: str,
    brand_id: int | None,
) -> tuple[int | None, str | None, str]:
    """
    Three-pass resolution for camera_features:
      1. Brand-specific alias match (brand_alias, brand_id)
      2. Brand-agnostic alias match (brand_alias, NULL)
      3. Canonical feature_name match
      4. Not found → staging
    """
    cleaned = clean_for_lookup(raw_value)

    # Pass 1: brand-specific alias
    if cleaned in ALIAS_CACHE and brand_id in ALIAS_CACHE[cleaned]:
        return ALIAS_CACHE[cleaned][brand_id], raw_value, "alias_brand_specific"

    # Pass 2: brand-agnostic alias
    if cleaned in ALIAS_CACHE and None in ALIAS_CACHE[cleaned]:
        return ALIAS_CACHE[cleaned][None], raw_value, "alias_global"

    # Pass 3: canonical
    table_path = "mobile_specs.lookup_camera_features.feature_name"
    return resolve_lookup_value(raw_value, table_path)
```

The normalizer must pass `brand_id` into this function. The `brand_id` is resolvable from `normalized_json["brand"]["brand_name"]` after Step 4 (scalar FK resolution) has resolved the brand to its PK — or by fetching from `public.brands` at the start of `_resolve_array_fks`.

### 11.3 `commit_orchestrator.py` — add Step 2.5 (auto-resolve staging)

Between the current Step 2 (chipset deduplication) and Step 3 (brand resolution), insert a new step that handles all pending staging entries for the current `url_registry_id`. For each entry:

1. INSERT into the target lookup table. For `lookup_camera_features` specifically, this requires the admin-provided metadata (`category`, `ui_display_group`, `feature_type`, etc.). For all other tables, a single value column is enough.
2. Hot-patch `LOOKUP_CACHE` (and `ALIAS_CACHE` if applicable).
3. Back-patch `final_json` (append for arrays, replace for scalars).
4. Mark the staging row resolved.

This is the function I sketched as `_resolve_and_insert_staging_values()` in our discussion.

For new aliases (N4, N5), the staging row contains an extracted brand-specific string. The auto-resolve inserts into `lookup_feature_aliases`, not `lookup_camera_features`. The admin's `new_row_data` must indicate which table — or the staging row itself should carry that distinction via `target_lookup_table`.

### 11.4 `approval.py` — commit endpoint: confirmation flag

Add `confirmed_new_values: bool = False` to `CommitRequest`. On first press without confirmation, if there are pending staging entries, return a structured warning payload listing every value that will be inserted. On second press with `confirmed_new_values=true`, proceed with commit including the auto-resolve step.

### 11.5 `approval.py` — staging resolve endpoint: support `new_row_data` and append for arrays

The current `staging/resolve` endpoint has two bugs documented earlier:

1. When `resolution='inserted_new'`, it expects the admin to pre-insert the lookup row and pass back the PK. It needs to do the insert itself when given `new_row_data`.
2. For array FK fields, it currently REPLACES the entire array in `final_json` with a single integer. It must APPEND.

Both need fixing. The fix is in scope of the changes for new-value handling.

### 11.6 `validation_service.py` — Phase 9 Check 2: downgrade staged FK strings to warnings

Currently Phase 9 Check 2 hard-blocks the commit if a SCALAR_FK_MAP field contains a string instead of an integer (meaning the FK is unresolved). With auto-resolve at commit time, this should be downgraded to a warning when:

- The string exists as a `pending_review` entry in `lookup_value_staging` for this `url_registry_id`.

If the string has no staging entry, keep it as a hard error (genuinely orphaned, admin needs to fix it).

### 11.7 `spec_template.yaml` / Run A — no changes needed

The extraction template already lists `camera_features: []` at the top level. The LLM extracts strings; the normalizer handles resolution. No schema-level changes to the extraction output.

---

## Section 12 — The eventual steady state

In the long term, after months of operation:

- N1 (canonical match) and N2 (known alias match) dominate. Most phones normalize fully automatically.
- N3 (new brand using existing canonical) is essentially free — no DB writes beyond junctions.
- N4 and N5 (new aliases) happen occasionally as new product lines launch.
- N6 (new canonical) becomes rare. The feature space stabilizes.
- N7 (collisions) are rare because most aliases are already brand-tagged.
- N8 and N9 (garbage / compound) are one-time admin actions.

The system is designed to make the steady state cheap (no DB writes for resolution, just cache hits) while making the early-population state safe (everything novel goes through admin review).

---

## Section 13 — Summary of deliverables

This document specifies a set of coordinated changes across the normalizer, commit orchestrator, validation service, approval endpoints, and DB schema. Implementation order:

1. DB migrations 1–4 (add `ui_display_group` column, populate, lock NOT NULL).
2. DB migration 5 (move brand-named canonicals to aliases, with manual review).
3. Normalizer changes: load `ALIAS_CACHE`, implement brand-aware resolution for `camera_features`.
4. Commit orchestrator: add Step 2.5 (auto-resolve staging at commit time, with hot-patching).
5. Approval endpoints: `confirmed_new_values` flag on commit; fix array append bug in `staging/resolve`; accept `new_row_data` for new canonical inserts.
6. Validation service: downgrade staged FK strings from error to warning.
7. Admin UI: extended form for N6 (new canonical), warning modal for new-value commit, basic CRUD for ongoing alias/canonical maintenance.

The user-facing backend (`user_backend/`) can begin construction in parallel with these changes, but the `GET /products/{slug}` endpoint and `GET /products/compare` endpoint should not be considered ready until step 1 is complete — without `ui_display_group`, the frontend cannot group camera features correctly.

---

## Section 14 — What this document does not cover

- The specific UI/UX of the admin warning modal or the N6 form.
- Brand insertion flow (N5 implies admin may add a new brand to `public.brands` — out of scope here).
- Bulk import or migration of historical phones (camera features for phones already committed before this change need a separate backfill pass).
- The `user_backend/` API design beyond the camera features rendering query.
- Cache refresh strategy for production scale (current single-process in-memory cache is sufficient for the admin backend's expected load).
- The borderline ontology decisions for `Deep Fusion`, `Photonic Engine`, `Magic Eraser`, `ZEISS Optics` — these need a human call.

End of specification.
