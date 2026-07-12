# TechAdvisor — Phase L8: Two-Stage Experience System + Bug Fixes

**Prepared for:** Antigravity (AI coding agent)
**Stack:** FastAPI + Supabase (PostgreSQL) + Python 3.11
**Admin backend root:** `raw_pipeline_dev/admin_backend/`
**Migration file:** `raw_pipeline_dev/context_files/Database_migration.md`

---

## CRITICAL: Read Before Touching Any File

1. Read **every target file in full** before writing a single line of code. Use Obsidian MCP.
2. **DB migrations 15–18 are already applied to the DB** (applied 2026-05-03 during spec session). Do NOT re-apply them. Append their blocks to `Database_migration.md` only.
3. Apply code changes in the exact **phase order** listed below.
4. When appending to `Database_migration.md`, never overwrite migrations 1–13.
5. Do not run the pipeline to test. Code and DB changes only.
6. If any existing code contradicts this document, follow this document.

---

## BACKGROUND: What This Document Addresses

### Quick Fixes (L8.1) — Apply first, independent of L8.2

**Fix A — `_EXAMPLES_MODULE_MAP_B` missing `'v2'` key**
Every Run B call emits `WARNING: schema_version='v2' not in _EXAMPLES_MODULE_MAP_B. Falling back to 'v1'.` because the map has no `'v2'` entry. The extraction router passes `schema_version='v2'` by default. One-line fix in `extraction_run_b.py`.

**Fix B — Document `channel_reliability_score` migration (already applied)**
The column `channel_reliability_score` was missing from `pipeline.youtube_channels`. This caused an HTTP 400 on every top-3 transcript selection query. The column was applied to the DB on 2026-05-03. The code already handles this correctly (the `try/except` in `fetch_sources_for_run_phone` now succeeds). No code change needed — only document it as Migration 14 in `Database_migration.md`.

### Two-Stage Experience System (L8.2) — Major architecture change

**Problem:** The current single-stage Run B produces excessive, low-quality experience data. From the first live run (Motorola Edge 50 Fusion 5G, 10 transcripts):

| Issue | Evidence from live data |
|---|---|
| Cross-transcript duplication | "Stereo speakers + Dolby Atmos, sounds good" — 10 rows, one per transcript |
| Spec fact leakage | "Phone supports LDAC and LHDC codecs" stored as an experience |
| Confidence never filters | `filtered=0` on all 10 runs — model gives everything ≥0.75 |
| Null / mismatched evidence | `experience_id=457` has `evidence_quote=null`; `experience_id=445` has unrelated quote |
| Comparison contamination | `experience_id=511` is about OnePlus, stored under Motorola's `url_registry_id` |
| Non-atomic bundles | `experience_id=492` packs 5 signals (design + IP68 + software + camera + battery) |
| Result | 228 experiences from 10 transcripts. Target: 20–25 high-quality distinct observations |

**Root cause:** Each transcript runs in isolation with no cross-transcript deduplication. No code-side filter catches spec facts. Confidence is biased by few-shot examples toward 0.90+.

**Solution:** Two-stage pipeline.

```
Stage 1 (per transcript, parallel, NEW prompt):
  → Stricter extraction: no specs, no comparisons, atomic, max 12 per transcript
  → Output stored in pipeline.phone_experience_candidates (NEW TABLE)
  → Skipped if candidates already exist for (url_registry_id, raw_transcript_id)

Stage 2 (per phone, single LLM call):
  → Input: ALL candidates for this phone from phone_experience_candidates
  → Semantic deduplication + spec filtering + evidence selection + canonical rewriting
  → Output stored in pipeline.phone_experiences
  → Supersedes old phone_experiences after successful aggregation
```

---

## DB MIGRATIONS STATUS

### Already applied to DB — document only (DO NOT re-run SQL):

**Migration 14 — `pipeline.youtube_channels.channel_reliability_score`** (applied 2026-05-03)
**Migration 15 — `pipeline.phone_experience_candidates`** (applied 2026-05-03)
**Migration 16 — `pipeline.experience_aggregation_runs`** (applied 2026-05-03)
**Migration 17 — `pipeline.phone_experiences` modifications** (applied 2026-05-03)
**Migration 18 — `pipeline.youtube_video_url_registry.video_type`** (applied 2026-05-03)

**Verification (run these to confirm before starting code changes):**
```sql
SELECT column_name FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='youtube_channels' AND column_name='channel_reliability_score';
-- Expected: 1 row

SELECT table_name FROM information_schema.tables
WHERE table_schema='pipeline' AND table_name IN ('phone_experience_candidates','experience_aggregation_runs');
-- Expected: 2 rows

SELECT column_name, is_nullable FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='phone_experiences'
  AND column_name IN ('exp_run_id','aggregation_run_id','source_transcript_count');
-- Expected: 3 rows; exp_run_id is_nullable=YES

SELECT column_name FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='youtube_video_url_registry'
  AND column_name='video_type';
-- Expected: 1 row
```

---

## PART 1: QUICK FIXES (L8.1)

### Fix A — `_EXAMPLES_MODULE_MAP_B` + default schema version

**File:** `app/services/extraction_run_b.py`

Read the file in full. Find and replace exactly this block:

```python
_EXAMPLES_MODULE_MAP_B: dict[str, str] = {
    "v1": "app.config.extraction_examples_run_b_v1",
}

_DEFAULT_SCHEMA_VERSION_B = "v1"
```

Replace with:

```python
_EXAMPLES_MODULE_MAP_B: dict[str, str] = {
    "v1": "app.config.extraction_examples_run_b_v1",
    # v2 uses dedicated Stage 1 examples (L8.2 Phase 5).
    "v2": "app.config.extraction_examples_run_b_v2_stage1",
}

_DEFAULT_SCHEMA_VERSION_B = "v2"
```

Also find the `run_experience_extraction_batch` function signature. Change the default:

```python
# BEFORE:
async def run_experience_extraction_batch(
    ...
    schema_version: str = "v1",
    ...

# AFTER:
async def run_experience_extraction_batch(
    ...
    schema_version: str = "v2",
    ...
```

**Verification:** After this change plus L8.2, no WARNING log about `schema_version='v2' not in _EXAMPLES_MODULE_MAP_B` should appear.

---

### Fix B — Append Migration 14 to Database_migration.md

**File:** `raw_pipeline_dev/context_files/Database_migration.md`

Append the following block after Migration 13:

```markdown
## Migration 14 — pipeline.youtube_channels: Add channel_reliability_score

### Status
ALREADY APPLIED TO DB on 2026-05-03 via execute_sql (not via apply_migration).
Column confirmed present. DO NOT re-run this SQL.

### Why This Was Needed
The column `channel_reliability_score` was missing from `pipeline.youtube_channels`.
`fetch_sources_for_run_phone()` in `extraction_repository.py` queries:
  SELECT channel_id, channel_reliability_score FROM pipeline.youtube_channels
  WHERE channel_id IN (...)
Supabase returned HTTP 400 (column does not exist). The try/except in the function
swallowed the error and fell back to ranking by file_size_bytes only.
With the column present, top-3 transcript selection uses both reliability score
and file_size_bytes as the tiebreaker, as designed.

### No code change required
The existing code in fetch_sources_for_run_phone() already handles this column
correctly. The try/except fallback now succeeds instead of silently degrading.

### SQL (applied 2026-05-03)
ALTER TABLE pipeline.youtube_channels
ADD COLUMN IF NOT EXISTS channel_reliability_score NUMERIC(3,2) DEFAULT NULL;

-- Initial seed values (all 15 channels)
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.90 WHERE channel_name = 'Trakin Tech English';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.85 WHERE channel_name = 'Marques Brownlee (MKBHD)';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.80 WHERE channel_name = 'Beebom';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.80 WHERE channel_name = 'Mrwhosetheboss';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.75 WHERE channel_name = 'Trakin Tech';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.75 WHERE channel_name = 'JerryRigEverything';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_name = 'Technical Guruji';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_name = 'TechBar';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_name = 'TechWiser';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_id = 9; -- Techburner
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.65 WHERE channel_name = 'Gyan Therapy';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.65 WHERE channel_name = 'MobiScrub';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'Technology Gyan';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'MobiScrub Hindi';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'Sillycorns';

COMMENT ON COLUMN pipeline.youtube_channels.channel_reliability_score IS
'Score 0.0-1.0 for Run A top-3 transcript ranking. Higher = preferred.
NULL falls back to file_size_bytes ranking only. English channels scored higher
than Hindi (better ASR quality for extraction). Seed values applied 2026-05-03.';

### Verification
SELECT channel_name, channel_reliability_score
FROM pipeline.youtube_channels
ORDER BY channel_reliability_score DESC NULLS LAST;
-- Expected: 15 rows, all with non-null scores

### Rollback
ALTER TABLE pipeline.youtube_channels
DROP COLUMN IF EXISTS channel_reliability_score;
```

---

## PART 2: TWO-STAGE EXPERIENCE EXTRACTION SYSTEM (L8.2)

### Key Decisions (read before implementing)

| Decision | Choice | Reason |
|---|---|---|
| Where Stage 1 outputs go | `pipeline.phone_experience_candidates` (new table) | Enables incremental updates without re-extraction; full audit trail |
| Stage 2 is LLM-based | Yes, Gemini JSON mode | Semantic equivalence detection is NLP; rule-based synonym systems don't scale |
| Stage 2 is embedding-based | No | Embeddings serve the recommendation layer, not pipeline preprocessing |
| Spec-to-inference conversion | NOT in Stage 2 | Run C already does this; Stage 2 DROPS spec entries |
| Comparison video filtering | Primary: `youtube_llm_filter.py`; Backstop: Stage 1 prompt + Stage 2 drop rule | Defence in depth |
| Same `POST /extraction/run-b` endpoint | Yes | No caller-side awareness of phone state needed |
| Supersede timing | INSIDE Stage 2, after LLM succeeds | Prevents data loss if Stage 2 call fails |
| Admin review | Full review of entire new aggregated set | Stage 2 re-runs may change cluster counts and phrasing |
| `filtered=0 deduped=0` in logs | Fixed architecturally | Stage 2 is the dedup pass; Stage 1 logs are per-transcript only |

### How Long-Term Reviews Are Handled

When Run B is triggered for a phone that already has Stage 1 candidates:
- For each transcript ID: check `phone_experience_candidates`
- If rows exist for `(url_registry_id, raw_transcript_id)` → **skip Stage 1, reuse**
- If no rows exist (new transcript) → **run Stage 1, store candidates**
- Stage 2 runs on ALL candidates (old + new combined)
- Old `phone_experiences` superseded, new aggregated experiences inserted
- Admin re-reviews the full updated set

This is transparent to the caller. Same endpoint, same request format, always produces correct output.

---

### L8.2 Phase 1 — New Repository Functions

**File:** `app/repositories/extraction_repository.py`

Read the file in full. Add these functions at the **end of the file**, after the last existing function. Do NOT modify any existing function.

```python
# ===========================================================================
# Phase L8.2 — Two-Stage Experience System
# ===========================================================================


def fetch_existing_candidates_for_transcript(
    url_registry_id: int,
    raw_transcript_id: int,
) -> list[dict]:
    """
    Returns all phone_experience_candidates rows for a specific
    (url_registry_id, raw_transcript_id) pair.

    Empty return = Stage 1 not yet run for this transcript → run Stage 1.
    Non-empty return = candidates already exist → skip Stage 1, reuse.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_experience_candidates")
        .select(
            "candidate_id, experience_text, sentiment, evidence_quote, "
            "category, confidence, raw_transcript_id"
        )
        .eq("url_registry_id", url_registry_id)
        .eq("raw_transcript_id", raw_transcript_id)
        .execute()
    )
    return result.data or []


def fetch_all_candidates_for_phone(url_registry_id: int) -> list[dict]:
    """
    Returns ALL phone_experience_candidates rows for a phone.
    Fed to Stage 2 aggregation as the full candidate set.
    Ordered by raw_transcript_id then candidate_id for deterministic input.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_experience_candidates")
        .select(
            "candidate_id, raw_transcript_id, experience_text, sentiment, "
            "evidence_quote, category, confidence"
        )
        .eq("url_registry_id", url_registry_id)
        .order("raw_transcript_id")
        .order("candidate_id")
        .execute()
    )
    return result.data or []


def bulk_insert_experience_candidates(rows: list[dict]) -> int:
    """
    Bulk inserts Stage 1 candidate rows into phone_experience_candidates.

    Expected keys per row:
        url_registry_id   int
        raw_transcript_id int
        exp_run_id        int
        experience_text   str
        sentiment         str
        evidence_quote    str | None
        category          str
        confidence        float

    Returns count of rows inserted.
    Raises RuntimeError if insert returns no data.
    """
    if not rows:
        return 0
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_experience_candidates")
        .insert(rows)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"bulk_insert_experience_candidates: insert returned no data for "
            f"exp_run_id={rows[0].get('exp_run_id')}."
        )
    return len(result.data)


def insert_aggregation_run(payload: dict) -> int:
    """
    Inserts a new row into pipeline.experience_aggregation_runs with status='running'.

    Expected payload keys:
        url_registry_id          int
        model_used               str
        schema_version           str
        total_candidates_input   int
        transcripts_input        int
        new_transcripts_count    int
        reused_transcripts_count int
        status                   str  — 'running'

    Returns aggregation_run_id (int).
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("experience_aggregation_runs")
        .insert(payload)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"insert_aggregation_run: no data returned for "
            f"url_registry_id={payload.get('url_registry_id')}."
        )
    return result.data[0]["aggregation_run_id"]


def update_aggregation_run(run_id: int, updates: dict) -> None:
    """
    Updates an experience_aggregation_runs row by aggregation_run_id.

    Common patterns:
        Success: {"status": "completed", "finished_at": "now()", "total_experiences_output": N}
        Failure: {"status": "failed", "error_message": str, "finished_at": "now()"}

    "now()" sentinel is resolved to a real UTC timestamp before insert.
    """
    import datetime
    safe_updates = {}
    for k, v in updates.items():
        if v == "now()":
            safe_updates[k] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        else:
            safe_updates[k] = v
    result = (
        get_client()
        .schema("pipeline")
        .table("experience_aggregation_runs")
        .update(safe_updates)
        .eq("aggregation_run_id", run_id)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"update_aggregation_run: aggregation_run_id={run_id} not found or no update applied."
        )


def bulk_insert_aggregated_experiences(rows: list[dict]) -> int:
    """
    Bulk inserts Stage 2-aggregated experience rows into phone_experiences.

    Expected keys per row:
        url_registry_id          int
        aggregation_run_id       int
        exp_run_id               None  — always None for Stage 2 rows
        raw_transcript_id        int   — transcript that provided the evidence_quote
        category_id              int   — FK to lookup_experience_categories
        experience_text          str
        sentiment                str
        evidence_quote           str   — verbatim from representative transcript
        confidence               float
        source_transcript_count  int

    Returns count of rows inserted.
    Raises RuntimeError if insert returns no data.
    """
    if not rows:
        return 0
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_experiences")
        .insert(rows)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"bulk_insert_aggregated_experiences: insert returned no data for "
            f"aggregation_run_id={rows[0].get('aggregation_run_id')}."
        )
    return len(result.data)
```

---

### L8.2 Phase 2 — Stage 1 System Prompt (Stricter v2)

**File:** `app/services/extraction_run_b.py`

Read the file in full. Find the `EXPERIENCE_SYSTEM_PROMPT` constant and **replace its entire string content** with the v2 prompt below. Keep the variable name `EXPERIENCE_SYSTEM_PROMPT` unchanged.

```python
EXPERIENCE_SYSTEM_PROMPT = """\
Extract subjective, experiential observations from a YouTube phone review transcript.
This is Stage 1 of a two-stage pipeline. Your output feeds a multi-transcript
aggregation stage (Stage 2) that will deduplicate and filter further.

AIM: 8–12 high-quality observations. HARD MAXIMUM: 15. Never exceed 15.

=== EXTRACT ONLY — Real subjective experiences ===
Things the reviewer personally observed, felt, or experienced during use.
Examples to EXTRACT:
  "battery easily lasts a full day with heavy usage"
  "photos in low light are surprisingly sharp"
  "display gets uncomfortably warm during extended gaming"
  "speakers are loud but slightly tinny at maximum volume"

=== NEVER EXTRACT ===

RULE 1 — NO SPEC FACTS
Do not extract any statement that is an objective fact about the phone's hardware or software.
A spec fact is equally true for every unit of this phone regardless of how anyone uses it.

SPEC FACTS — DO NOT EXTRACT:
  "phone has a 5000mAh battery"          → spec
  "supports Wi-Fi 6 and NFC"             → spec
  "has IP68 rating"                      → spec
  "comes with 68W charger in box"        → spec
  "supports LDAC and LHDC codecs"        → spec
  "has Gorilla Glass 5"                  → spec
  "144Hz refresh rate display"           → spec
  "phone has Snapdragon 7s Gen 2"        → spec

REAL EXPERIENCES derived from specs — DO EXTRACT:
  "the IP68 rating gave genuine peace of mind when using it in rain"  → EXTRACT (subjective)
  "the 68W charging is noticeably fast — full charge in under an hour" → EXTRACT (felt speed)
  "the 144Hz display makes scrolling feel exceptionally fluid"         → EXTRACT (felt smoothness)

RULE 2 — NO COMPARISONS WITH OTHER PHONES
Do not extract any statement referencing a competing phone brand or model by name.

DO NOT EXTRACT:
  "battery is better than OnePlus"        → comparison
  "Moto beats Samsung in camera quality"  → comparison
  "OnePlus has a better vibration motor"  → comparison (this is about the competitor)
  "display is brighter than the Nord CE4" → comparison

DO EXTRACT (no competitor named):
  "display is bright enough to read comfortably in direct sunlight" → EXTRACT

RULE 3 — ATOMIC OBSERVATIONS ONLY
One entry = one aspect of the phone's real-world experience.

DO NOT EXTRACT multi-signal bundles:
  "the design, display, battery and camera all impressed me" → bundles 4 signals, skip
  "good connectivity with strong signal indoors and outdoors" → too vague, skip

Camera has many sub-aspects — keep them separate:
  "portrait mode captures excellent background blur" → EXTRACT (portrait)
  "low-light photos retain good detail without noise" → EXTRACT (low light)
  "video stabilisation is smooth while walking"        → EXTRACT (video)
  These are three separate observations, not one.

RULE 4 — NO GENERIC STATEMENTS
Drop observations under 10 words or with no concrete claim.

DO NOT EXTRACT:
  "overall nice phone"               → generic
  "performance is decent"            → vague
  "phone is good for the price"      → no specific aspect
  "camera is impressive"             → too vague

DO EXTRACT:
  "app opening animations feel instant with no stutter during daily use" → EXTRACT (specific)

=== EVIDENCE QUOTE ===
Verbatim sentence(s) from the transcript that directly support the observation.
Copy exactly — do not paraphrase.
Set to null ONLY if no single sentence clearly supports the observation.

=== CATEGORIES ===
Thermal | Camera | Battery Life | Charging Speed | Display | Performance |
Audio | Build Quality | Software | Gaming | Call Quality | Haptics |
Connectivity | In the Box | Durability | Overall
"""
```

---

### L8.2 Phase 3 — Stage 2 Schema + Prompt + Aggregation Function

**File:** `app/services/extraction_run_b.py`

**Step A:** Add Stage 2 Pydantic schema directly **after** the `RunBExtractionSchema` class:

```python
class AggregatedExperienceItem(BaseModel):
    """
    One final experience produced by Stage 2 aggregation.
    All fields are required — Stage 2 must always provide them.
    """
    experience_text: str
    sentiment: str
    evidence_quote: str                      # Required — never null in Stage 2 output
    category: str
    source_transcript_count: int             # How many input candidates covered this
    representative_raw_transcript_id: int    # transcript the evidence_quote came from


class RunBStage2Schema(BaseModel):
    """Top-level wrapper for Stage 2 aggregation output."""
    experiences: list[AggregatedExperienceItem]
```

**Step B:** Add Stage 2 constants **after** `EXPERIENCE_SYSTEM_PROMPT`:

```python
_STAGE2_TIMEOUT_SECONDS: float = 120.0
_STAGE2_MAX_INPUT_CANDIDATES: int = 200

_STAGE2_SYSTEM_PROMPT = """\
You receive Stage 1 candidate experiences from multiple YouTube phone review transcripts
of the SAME phone. Aggregate, deduplicate, filter, and produce a final high-quality set.

=== MANDATORY RULES ===

RULE 1 — SEMANTIC DEDUPLICATION
Merge candidates expressing the same underlying observation, even if worded differently.
Produce ONE canonical experience per semantic cluster.

MERGE THESE (same idea, different words):
  Candidates:
    transcript=23: "Battery lasted 7 hours in my testing run"
    transcript=24: "I got 7 to 8 hours of screen on time"
    transcript=26: "Easily lasts all day with moderate usage"
    transcript=29: "Battery backup fully justifies itself, over a day with typical use"
  → ONE experience: "Battery provides 7–8 hours of screen-on time under typical usage."
  → source_transcript_count = 4

KEEP SEPARATE (genuinely different camera sub-aspects):
  "Portrait mode edge detection is precise and sharp"  → keep
  "Low-light photos retain good detail with minimal noise"  → keep
  "Video stabilisation is smooth while walking outdoors"    → keep
  These are distinct experiential observations — not duplicates.

RULE 2 — CANONICAL REWRITING
Write experience_text as a neutral, precise, present-tense third-person statement.
Use the most specific and informative phrasing from the cluster.
Avoid: "phone is good", "overall balanced", "quite decent", "feels nice".
Prefer: specific observable claims grounded in the evidence quotes.

RULE 3 — EVIDENCE QUOTE (REQUIRED — NEVER NULL)
Select ONE verbatim quote from the input candidates best supporting the experience_text.
NEVER generate a new quote. Copy it character-for-character from the input.
The representative_raw_transcript_id must match the transcript that provided the quote.
If NO candidate in a cluster has an evidence_quote, DROP the entire cluster.

RULE 4 — DROP SPEC FACTS
Drop any candidate whose core content is an objective specification.
A spec fact is true for every unit of this phone regardless of usage.

DROP:
  "Phone supports Wi-Fi 6"                        → spec fact
  "Has IP68 rating"                               → spec fact
  "Includes 68W charger in box"                   → spec fact
  "Supports LDAC codec"                           → spec fact
  "Has Gorilla Glass 5"                           → spec fact
  "Phone has 5000mAh battery"                     → spec fact
  "Supports 4K video recording"                   → spec fact
  "Phone comes with 3 years of OS updates"        → spec/policy fact
  "Has 15 5G bands and NFC"                       → spec fact

KEEP (spec fact experienced subjectively):
  "IP68 protection gave genuine peace of mind using it in rain" → KEEP
  "Fast charging fills the battery in under an hour"            → KEEP

RULE 5 — DROP COMPARISONS
Drop any candidate referencing another phone brand or model by name.
  "Better camera than OnePlus"               → DROP
  "Motorola beats Samsung in battery"        → DROP
  "OnePlus has superior haptics than this"   → DROP (about competitor)
Keep only statements describing this phone's experience independently.

RULE 6 — DROP WEAK ENTRIES
Drop entries under 10 words in experience_text.
Drop non-atomic bundles (multiple unrelated aspects in one statement).

RULE 7 — CATEGORY DISTRIBUTION
Maximum 6 experiences per category.
If a category has more clusters than 6, keep only the 6 most distinct and informative.

RULE 8 — OUTPUT CAP
Produce 15–25 final experiences.
Prioritise breadth of category coverage over redundant depth in one category.
If fewer than 15 distinct high-quality observations exist, output all of them.

RULE 9 — source_transcript_count
Count distinct raw_transcript_ids from merged input candidates.
Minimum: 1. A single specific observation from one high-quality transcript is valid.

=== INPUT FORMAT ===
Each candidate is presented as:
[CANDIDATE] transcript={raw_transcript_id} category={category} conf={confidence}
experience_text: {text}
evidence_quote: {verbatim quote or null}

=== OUTPUT ===
JSON object with key "experiences" (list).
Each item MUST have: experience_text, sentiment, evidence_quote (required — not null),
category, source_transcript_count (int ≥ 1), representative_raw_transcript_id (int).
"""
```

**Step C:** Add the `_run_stage2_aggregation` function **immediately before** `run_experience_extraction_batch`:

```python
async def _run_stage2_aggregation(
    url_registry_id: int,
    all_candidates: list[dict],
    brand: str,
    model_name: str,
    schema_version: str,
    new_transcripts_count: int,
    reused_transcripts_count: int,
) -> dict:
    """
    Stage 2: aggregates all Stage 1 candidates into a final clean experience set.
    One LLM call per phone per run-b trigger.

    Supersedes old phone_experiences AFTER Stage 2 succeeds.
    If Stage 2 fails, old phone_experiences are untouched.

    Returns:
        {"success": bool, "aggregation_run_id": int, "experiences_output": int, "message": str}
    """
    from app.repositories.extraction_repository import (
        insert_aggregation_run,
        update_aggregation_run,
        fetch_experience_category_map,
        bulk_insert_aggregated_experiences,
        supersede_experiences,
    )

    unique_transcripts = len({c["raw_transcript_id"] for c in all_candidates})

    aggregation_run_id = await asyncio.to_thread(
        insert_aggregation_run,
        {
            "url_registry_id":          url_registry_id,
            "model_used":               EXTRACTION_MODEL,
            "schema_version":           schema_version,
            "total_candidates_input":   len(all_candidates),
            "transcripts_input":        unique_transcripts,
            "new_transcripts_count":    new_transcripts_count,
            "reused_transcripts_count": reused_transcripts_count,
            "status":                   "running",
        },
    )
    logger.info(
        "_run_stage2_aggregation: aggregation_run_id=%d created "
        "(url_registry_id=%d, %d candidates from %d transcripts)",
        aggregation_run_id, url_registry_id, len(all_candidates), unique_transcripts,
    )

    try:
        # Safety cap
        candidates_to_use = all_candidates[:_STAGE2_MAX_INPUT_CANDIDATES]
        if len(all_candidates) > _STAGE2_MAX_INPUT_CANDIDATES:
            logger.warning(
                "_run_stage2_aggregation: aggregation_run_id=%d — input capped %d→%d",
                aggregation_run_id, len(all_candidates), _STAGE2_MAX_INPUT_CANDIDATES,
            )

        # Build labeled candidate list for user_content
        lines: list[str] = []
        for c in candidates_to_use:
            eq = c.get("evidence_quote") or "null"
            lines.append(
                f"[CANDIDATE] transcript={c['raw_transcript_id']} "
                f"category={c['category']} conf={c['confidence']}\n"
                f"experience_text: {c['experience_text']}\n"
                f"evidence_quote: {eq}\n"
            )
        user_content = (
            f"Phone: {brand} {model_name}\n"
            f"Total candidates: {len(candidates_to_use)} from "
            f"{unique_transcripts} transcripts\n\n"
            + "\n".join(lines)
        )

        logger.info(
            "_run_stage2_aggregation: aggregation_run_id=%d — launching Stage 2 "
            "(%d candidates, %d chars)",
            aggregation_run_id, len(candidates_to_use), len(user_content),
        )

        async with _RUN_B_SEMAPHORE:
            raw_output: dict = await asyncio.wait_for(
                call_gemini_json(
                    system_prompt=_STAGE2_SYSTEM_PROMPT,
                    user_content=user_content,
                    output_schema=RunBStage2Schema,
                    temperature=0.1,
                ),
                timeout=_STAGE2_TIMEOUT_SECONDS,
            )

        logger.info(
            "_run_stage2_aggregation: aggregation_run_id=%d — Stage 2 complete, "
            "%d top-level keys in output",
            aggregation_run_id, len(raw_output),
        )

        raw_experiences = raw_output.get("experiences", [])
        if not isinstance(raw_experiences, list):
            raise ValueError(
                f"_run_stage2_aggregation: raw_output['experiences'] is not a list "
                f"(got {type(raw_experiences).__name__})"
            )

        category_map = await asyncio.to_thread(fetch_experience_category_map)
        fallback_category_id = category_map.get("Overall")
        if fallback_category_id is None:
            raise RuntimeError(
                "_run_stage2_aggregation: 'Overall' category missing from "
                "lookup_experience_categories."
            )

        experience_rows: list[dict] = []
        dropped = 0

        for item in raw_experiences:
            if not isinstance(item, dict):
                dropped += 1
                continue

            # evidence_quote required in Stage 2
            eq = item.get("evidence_quote")
            if not eq or not str(eq).strip():
                logger.warning(
                    "_run_stage2_aggregation: aggregation_run_id=%d — dropping "
                    "experience with null/empty evidence_quote: %r",
                    aggregation_run_id, str(item.get("experience_text", ""))[:80],
                )
                dropped += 1
                continue

            # representative_raw_transcript_id required
            rep_tid = item.get("representative_raw_transcript_id")
            if rep_tid is None:
                logger.warning(
                    "_run_stage2_aggregation: aggregation_run_id=%d — dropping "
                    "experience missing representative_raw_transcript_id",
                    aggregation_run_id,
                )
                dropped += 1
                continue

            # Category normalisation
            raw_cat = str(item.get("category") or "").lower().strip()
            normalised_cat = _CATEGORY_NORMALISE.get(raw_cat)
            if normalised_cat:
                category_id = category_map.get(normalised_cat, fallback_category_id)
            else:
                logger.warning(
                    "_run_stage2_aggregation: aggregation_run_id=%d — unknown "
                    "category %r, remapping to 'Overall'",
                    aggregation_run_id, item.get("category"),
                )
                category_id = fallback_category_id

            source_count = max(1, int(item.get("source_transcript_count") or 1))

            experience_rows.append({
                "url_registry_id":         url_registry_id,
                "aggregation_run_id":      aggregation_run_id,
                "exp_run_id":              None,
                "raw_transcript_id":       int(rep_tid),
                "category_id":             category_id,
                "experience_text":         str(item.get("experience_text", "")).strip(),
                "sentiment":               str(item.get("sentiment", "Neutral")),
                "evidence_quote":          str(eq).strip(),
                "confidence":              0.90,
                "source_transcript_count": source_count,
            })

        if dropped:
            logger.info(
                "_run_stage2_aggregation: aggregation_run_id=%d — dropped %d experiences",
                aggregation_run_id, dropped,
            )

        # Supersede old phone_experiences AFTER Stage 2 succeeds
        # (not before — this prevents data loss if Stage 2 fails)
        superseded_count = await asyncio.to_thread(supersede_experiences, url_registry_id)
        logger.info(
            "_run_stage2_aggregation: aggregation_run_id=%d — superseded %d old rows",
            aggregation_run_id, superseded_count,
        )

        if experience_rows:
            await asyncio.to_thread(bulk_insert_aggregated_experiences, experience_rows)

        await asyncio.to_thread(
            update_aggregation_run,
            aggregation_run_id,
            {
                "status":                   "completed",
                "finished_at":              "now()",
                "total_experiences_output": len(experience_rows),
            },
        )

        logger.info(
            "_run_stage2_aggregation: COMPLETE aggregation_run_id=%d output=%d dropped=%d",
            aggregation_run_id, len(experience_rows), dropped,
        )

        return {
            "success":            True,
            "aggregation_run_id": aggregation_run_id,
            "experiences_output": len(experience_rows),
            "message": (
                f"Stage 2 complete. {len(experience_rows)} experiences aggregated "
                f"from {len(candidates_to_use)} candidates across "
                f"{unique_transcripts} transcripts. {dropped} dropped."
            ),
        }

    except Exception as exc:
        logger.exception(
            "_run_stage2_aggregation: FAILED aggregation_run_id=%d: %s",
            aggregation_run_id, exc,
        )
        try:
            await asyncio.to_thread(
                update_aggregation_run,
                aggregation_run_id,
                {"status": "failed", "error_message": str(exc), "finished_at": "now()"},
            )
        except Exception as db_exc:
            logger.error(
                "_run_stage2_aggregation: also failed to mark run as failed: %s", db_exc
            )
        raise
```

---

### L8.2 Phase 4 — Rename + Update Stage 1 Per-Transcript Function

**File:** `app/services/extraction_run_b.py`

**Rename** the existing `_run_single_transcript` function to `_run_single_transcript_stage1`.

**Replace its entire body** with the version below. Key differences from the old version:
- Accepts pre-loaded `examples` and `category_map` parameters (not re-loaded per call)
- Stores results in `phone_experience_candidates` instead of `phone_experiences`
- No supersede logic (supersede is now in Stage 2)
- Returns `{"success": bool, "exp_run_id": int, "candidates_stored": int}`

```python
async def _run_single_transcript_stage1(
    url_registry_id: int,
    raw_transcript_id: int,
    brand: str,
    model_name: str,
    schema_version: str,
    category_map: dict[str, int],
    examples: list[dict],
) -> dict:
    """
    Stage 1: extracts candidate experiences from one transcript.
    Stores results in phone_experience_candidates (NOT phone_experiences).
    Logs run in experience_extraction_runs for audit.

    Returns: {"success": bool, "exp_run_id": int, "candidates_stored": int}
    """
    from app.repositories.extraction_repository import bulk_insert_experience_candidates

    exp_run_id = await asyncio.to_thread(
        insert_experience_run,
        {
            "url_registry_id":           url_registry_id,
            "raw_transcript_id":         raw_transcript_id,
            "model_used":                EXTRACTION_MODEL,
            "extraction_schema_version": schema_version,
            "status":                    "running",
        },
    )
    logger.info(
        "_run_single_transcript_stage1: exp_run_id=%d created "
        "(url_registry_id=%d raw_transcript_id=%d)",
        exp_run_id, url_registry_id, raw_transcript_id,
    )

    try:
        # Resolve transcript path
        transcript_row = await asyncio.to_thread(fetch_transcript_row, raw_transcript_id)
        translation_status = transcript_row.get("translation_status")
        if translation_status == "translation_complete":
            transcript_path = (
                transcript_row.get("translated_transcript_path")
                or transcript_row.get("processed_transcript_path")
            )
        else:
            transcript_path = transcript_row.get("processed_transcript_path")

        if not transcript_path:
            raise ValueError(
                f"_run_single_transcript_stage1: raw_transcript_id={raw_transcript_id} "
                f"has no usable path (translation_status={translation_status!r})."
            )

        async with _RUN_B_STORAGE_SEMAPHORE:
            transcript_content = await fetch_file_content(transcript_path)

        original_len = len(transcript_content)
        few_shot_block = _build_few_shot_block(examples)
        _reserved_chars = len(few_shot_block) + 500
        _effective_cap = max(_MAX_TRANSCRIPT_CHARS - _reserved_chars, 60_000)

        if len(transcript_content) > _effective_cap:
            logger.warning(
                "_run_single_transcript_stage1: exp_run_id=%d transcript truncated %d→%d",
                exp_run_id, len(transcript_content), _effective_cap,
            )
            transcript_content = transcript_content[:_effective_cap]

        logger.info(
            "_run_single_transcript_stage1: exp_run_id=%d transcript ready "
            "(%d chars → %d sent to Gemini)",
            exp_run_id, original_len, len(transcript_content),
        )

        if few_shot_block:
            user_content = (
                f"FEW-SHOT EXAMPLES:\n\n{few_shot_block}"
                f"\n\n---\n\nTRANSCRIPT TO EXTRACT:\n\n{transcript_content}"
            )
        else:
            user_content = transcript_content

        logger.info(
            "_run_single_transcript_stage1: exp_run_id=%d — acquiring semaphore, "
            "launching Stage 1 call (%d chars)",
            exp_run_id, len(user_content),
        )

        async with _RUN_B_SEMAPHORE:
            raw_output: dict = await asyncio.wait_for(
                call_gemini_json(
                    system_prompt=EXPERIENCE_SYSTEM_PROMPT,
                    user_content=user_content,
                    output_schema=RunBExtractionSchema,
                    temperature=0.3,
                ),
                timeout=_RUN_B_TIMEOUT_SECONDS,
            )

        logger.info(
            "_run_single_transcript_stage1: exp_run_id=%d — Stage 1 call complete, "
            "%d top-level keys",
            exp_run_id, len(raw_output),
        )

        passing, filtered_count = _parse_experiences(raw_output=raw_output, exp_run_id=exp_run_id)

        # Store in phone_experience_candidates (not phone_experiences)
        candidate_rows = [
            {
                "url_registry_id":   url_registry_id,
                "raw_transcript_id": raw_transcript_id,
                "exp_run_id":        exp_run_id,
                "experience_text":   e.get("experience_text", ""),
                "sentiment":         e.get("sentiment", "Neutral"),
                "evidence_quote":    e.get("evidence_quote") or None,
                "category":          e.get("category", "Overall"),
                "confidence":        float(e.get("confidence", 0.0)),
            }
            for e in passing
        ]

        candidates_stored = 0
        if candidate_rows:
            candidates_stored = await asyncio.to_thread(
                bulk_insert_experience_candidates, candidate_rows
            )

        await asyncio.to_thread(
            update_experience_run,
            exp_run_id,
            {
                "status":                "completed",
                "finished_at":           "now()",
                "experiences_extracted": candidates_stored,
            },
        )

        logger.info(
            "_run_single_transcript_stage1: COMPLETE exp_run_id=%d "
            "candidates_stored=%d filtered=%d",
            exp_run_id, candidates_stored, filtered_count,
        )

        return {
            "success":           True,
            "exp_run_id":        exp_run_id,
            "candidates_stored": candidates_stored,
        }

    except Exception as exc:
        logger.exception(
            "_run_single_transcript_stage1: FAILED exp_run_id=%d: %s",
            exp_run_id, exc,
        )
        try:
            await asyncio.to_thread(
                update_experience_run,
                exp_run_id,
                {"status": "failed", "error_message": str(exc), "finished_at": "now()"},
            )
        except Exception as db_exc:
            logger.error(
                "_run_single_transcript_stage1: also failed to mark exp_run_id=%d failed: %s",
                exp_run_id, db_exc,
            )
        raise
```

---

### L8.2 Phase 5 — Replace `run_experience_extraction_batch`

**File:** `app/services/extraction_run_b.py`

**Replace the entire `run_experience_extraction_batch` function** with the new two-stage orchestration. The function signature is unchanged — the router requires no updates to call it.

```python
async def run_experience_extraction_batch(
    url_registry_id: int,
    raw_transcript_ids: list[int],
    brand: str,
    model_name: str,
    schema_version: str = "v2",
    pipeline_run_id: str | None = None,
) -> dict:
    """
    Two-stage Run B orchestration. Same signature as the old single-stage function.

    Stage 1 (parallel, per transcript):
      - Check phone_experience_candidates for (url_registry_id, raw_transcript_id)
      - If rows exist: skip Stage 1 (reuse stored candidates)
      - If no rows: run Stage 1, store candidates in phone_experience_candidates

    Stage 2 (single call, per phone):
      - Fetch ALL candidates from phone_experience_candidates
      - Run aggregation LLM call → produces 15-25 final experiences
      - Supersede old phone_experiences (AFTER Stage 2 succeeds)
      - Insert new aggregated experiences into phone_experiences

    Returns a dict (not a list — callers must be updated).
    """
    if not raw_transcript_ids:
        raise ValueError(
            "run_experience_extraction_batch: raw_transcript_ids is empty."
        )

    logger.info(
        "run_experience_extraction_batch: START url_registry_id=%d "
        "brand=%r model=%r transcripts=%s schema=%s",
        url_registry_id, brand, model_name, raw_transcript_ids, schema_version,
    )

    from app.repositories.extraction_repository import (
        fetch_existing_candidates_for_transcript,
        fetch_all_candidates_for_phone,
        bulk_insert_experience_candidates,
        fetch_experience_category_map,
    )

    # -------------------------------------------------------------------------
    # Step 1 — Gate check (ONCE for entire batch, BEFORE supersede)
    # -------------------------------------------------------------------------
    validation = await asyncio.to_thread(fetch_latest_validation, url_registry_id)
    if not validation or not validation.get("can_proceed"):
        raise ValueError(
            f"{_GATE_ERROR_PREFIX} for url_registry_id={url_registry_id}. "
            "Run POST /extraction/validate first and ensure can_proceed=true."
        )

    total = len(raw_transcript_ids)
    await _track(pipeline_run_id,
                 total_items=total,
                 current_stage=PipelineStage.EXPERIENCE_EXTRACTION,
                 current_step=f"Checking existing candidates for {total} transcripts...")

    # -------------------------------------------------------------------------
    # Step 2 — Classify transcripts: need Stage 1 vs. reuse existing candidates
    # -------------------------------------------------------------------------
    transcripts_needing_stage1: list[int] = []
    transcripts_reusing: list[int] = []

    for tid in raw_transcript_ids:
        existing = await asyncio.to_thread(
            fetch_existing_candidates_for_transcript, url_registry_id, tid
        )
        if existing:
            transcripts_reusing.append(tid)
            logger.info(
                "run_experience_extraction_batch: transcript=%d has %d existing "
                "candidates — Stage 1 skipped",
                tid, len(existing),
            )
        else:
            transcripts_needing_stage1.append(tid)

    logger.info(
        "run_experience_extraction_batch: url_registry_id=%d — "
        "Stage 1 needed: %d | Stage 1 skipped (reuse): %d",
        url_registry_id,
        len(transcripts_needing_stage1),
        len(transcripts_reusing),
    )

    # -------------------------------------------------------------------------
    # Step 3 — Load Stage 1 examples and category map (once for all tasks)
    # -------------------------------------------------------------------------
    RUN_B_EXAMPLES, schema_version_used = _load_run_b_examples(schema_version)
    category_map = await asyncio.to_thread(fetch_experience_category_map)

    # -------------------------------------------------------------------------
    # Step 4 — Run Stage 1 for new transcripts (parallel, semaphore-gated)
    # -------------------------------------------------------------------------
    stage1_failed: list[int] = []

    if transcripts_needing_stage1:
        await _track(pipeline_run_id,
                     current_step=f"Running Stage 1 on "
                                  f"{len(transcripts_needing_stage1)} new transcripts...")

        stage1_tasks = [
            _run_single_transcript_stage1(
                url_registry_id=url_registry_id,
                raw_transcript_id=tid,
                brand=brand,
                model_name=model_name,
                schema_version=schema_version_used,
                category_map=category_map,
                examples=RUN_B_EXAMPLES,
            )
            for tid in transcripts_needing_stage1
        ]

        stage1_results = await asyncio.gather(*stage1_tasks, return_exceptions=True)

        for tid, result in zip(transcripts_needing_stage1, stage1_results):
            if isinstance(result, Exception):
                logger.error(
                    "run_experience_extraction_batch: Stage 1 FAILED transcript=%d: %s",
                    tid, result,
                )
                stage1_failed.append(tid)
            else:
                logger.info(
                    "run_experience_extraction_batch: Stage 1 OK transcript=%d "
                    "candidates_stored=%d",
                    tid, result.get("candidates_stored", 0),
                )

    # -------------------------------------------------------------------------
    # Step 5 — Fetch ALL candidates for Stage 2
    # -------------------------------------------------------------------------
    await _track(pipeline_run_id,
                 current_step="Fetching all candidates for Stage 2 aggregation...")

    all_candidates = await asyncio.to_thread(
        fetch_all_candidates_for_phone, url_registry_id
    )

    if not all_candidates:
        logger.warning(
            "run_experience_extraction_batch: url_registry_id=%d — "
            "no candidates for Stage 2. All Stage 1 runs may have failed.",
            url_registry_id,
        )
        return {
            "success":            False,
            "aggregation_run_id": None,
            "experiences_output": 0,
            "new_transcripts":    len(transcripts_needing_stage1) - len(stage1_failed),
            "reused_transcripts": len(transcripts_reusing),
            "message":            "No candidates available for Stage 2.",
            "error":              "No candidates",
        }

    logger.info(
        "run_experience_extraction_batch: url_registry_id=%d — "
        "%d candidates from %d unique transcripts ready for Stage 2",
        url_registry_id,
        len(all_candidates),
        len({c["raw_transcript_id"] for c in all_candidates}),
    )

    # -------------------------------------------------------------------------
    # Step 6 — Run Stage 2 aggregation
    # -------------------------------------------------------------------------
    await _track(pipeline_run_id,
                 current_step="Running Stage 2 aggregation across all transcripts...")

    stage2_result = await _run_stage2_aggregation(
        url_registry_id=url_registry_id,
        all_candidates=all_candidates,
        brand=brand,
        model_name=model_name,
        schema_version=schema_version_used,
        new_transcripts_count=len(transcripts_needing_stage1) - len(stage1_failed),
        reused_transcripts_count=len(transcripts_reusing),
    )

    final_status = "completed" if stage2_result["success"] else "failed"
    await _track(pipeline_run_id,
                 status=final_status,
                 processed_items=len(transcripts_needing_stage1) - len(stage1_failed),
                 failed_items=len(stage1_failed),
                 current_step="Done.",
                 completed_at=_now_iso())

    logger.info(
        "run_experience_extraction_batch: COMPLETE url_registry_id=%d — "
        "Stage1 new=%d failed=%d reused=%d | Stage2 output=%d",
        url_registry_id,
        len(transcripts_needing_stage1),
        len(stage1_failed),
        len(transcripts_reusing),
        stage2_result.get("experiences_output", 0),
    )

    return {
        "success":            stage2_result["success"],
        "aggregation_run_id": stage2_result.get("aggregation_run_id"),
        "experiences_output": stage2_result.get("experiences_output", 0),
        "new_transcripts":    len(transcripts_needing_stage1) - len(stage1_failed),
        "reused_transcripts": len(transcripts_reusing),
        "message":            stage2_result["message"],
        "error":              stage2_result.get("error"),
    }
```

---

### L8.2 Phase 6 — New Examples File

**Create:** `app/config/extraction_examples_run_b_v2_stage1.py`

```python
"""
Run B Stage 1 Examples — Version 2

Teaches Stage 1 v2 key behaviors:
  - Maximum 12 observations per transcript
  - No spec facts extracted
  - No comparisons extracted
  - Atomic observations only
  - Evidence quotes required
"""

EXAMPLE_B2_STRICT_EXTRACTION = {
    "description": (
        "Demonstrates Stage 1 v2: no specs, no comparisons, atomic only."
    ),
    "input_excerpt": (
        "<source raw_transcript_id=\"24\">\n"
        "Comparing Motorola with OnePlus, Moto is definitely better for camera. "
        "Low light shots are incredible, better than OnePlus. "
        "I got 7 to 8 hours of screen on time on Moto with 5000 mAh battery. "
        "The Snapdragon 7s Gen 2 handles daily tasks very smoothly, no stutters. "
        "It has WiFi 6 and NFC which OnePlus does not. "
        "The display is 144Hz which is higher than OnePlus 120Hz. "
        "In direct sunlight the display is clearly readable. "
        "The suede finish gets dirty really fast. "
        "Speaker sounds very loud rich and the spaciousness is excellent. "
        "OnePlus has a better vibration motor for haptics. "
        "</source>"
    ),
    "expected_output": [
        {
            "experience_text": "Battery provides 7-8 hours of screen-on time under typical usage.",
            "sentiment": "Positive",
            "evidence_quote": "I got 7 to 8 hours of screen on time on Moto with 5000 mAh battery.",
            "category": "Battery Life",
            "confidence": 0.95
        },
        {
            "experience_text": "Daily performance is smooth with no stutters or lag.",
            "sentiment": "Positive",
            "evidence_quote": "The Snapdragon 7s Gen 2 handles daily tasks very smoothly, no stutters.",
            "category": "Performance",
            "confidence": 0.90
        },
        {
            "experience_text": "Display is clearly readable in direct sunlight.",
            "sentiment": "Positive",
            "evidence_quote": "In direct sunlight the display is clearly readable.",
            "category": "Display",
            "confidence": 0.90
        },
        {
            "experience_text": "The suede back finish picks up dirt and grime quickly.",
            "sentiment": "Negative",
            "evidence_quote": "The suede finish gets dirty really fast.",
            "category": "Build Quality",
            "confidence": 0.92
        },
        {
            "experience_text": "Speakers produce loud, rich sound with excellent spatial quality.",
            "sentiment": "Positive",
            "evidence_quote": "Speaker sounds very loud rich and the spaciousness is excellent.",
            "category": "Audio",
            "confidence": 0.90
        },
        {
            "experience_text": "Haptic feedback lacks precision and is below expectations.",
            "sentiment": "Negative",
            "evidence_quote": "OnePlus has a better vibration motor for haptics.",
            "category": "Haptics",
            "confidence": 0.72
        }
    ]
    # WiFi 6 / NFC (specs) NOT extracted.
    # "better camera than OnePlus" (direct comparison) NOT extracted.
    # "144Hz higher than OnePlus" (spec + comparison) NOT extracted.
    # Low light "better than OnePlus" (comparison) NOT extracted.
}

EXAMPLE_B2_SPEC_REJECTION = {
    "description": (
        "Demonstrates rejection of spec facts while keeping "
        "the subjective experience derived from them."
    ),
    "input_excerpt": (
        "<source raw_transcript_id=\"26\">\n"
        "The IP68 certification means it can survive in water. "
        "I used it confidently in heavy rain with no worries at all. "
        "It supports Wi-Fi 6, Bluetooth 5.2, and has NFC. "
        "The in-display fingerprint sensor is fast and accurate. "
        "Battery is 5000mAh and it will easily last you all day with moderate use. "
        "Packaging is environmentally friendly and smells pleasant on opening. "
        "</source>"
    ),
    "expected_output": [
        {
            "experience_text": "Using the phone confidently in heavy rain without water damage concerns.",
            "sentiment": "Positive",
            "evidence_quote": "I used it confidently in heavy rain with no worries at all.",
            "category": "Durability",
            "confidence": 0.92
        },
        {
            "experience_text": "In-display fingerprint scanner is fast and accurate.",
            "sentiment": "Positive",
            "evidence_quote": "The in-display fingerprint sensor is fast and accurate.",
            "category": "Performance",
            "confidence": 0.90
        },
        {
            "experience_text": "Battery lasts a full day with moderate usage without issue.",
            "sentiment": "Positive",
            "evidence_quote": "it will easily last you all day with moderate use.",
            "category": "Battery Life",
            "confidence": 0.90
        }
    ]
    # "IP68 certification means it can survive in water" (spec) NOT extracted.
    # "Wi-Fi 6, Bluetooth 5.2, NFC" (specs) NOT extracted.
    # "5000mAh" (spec) NOT extracted.
    # "packaging smells pleasant" NOT extracted (trivial, insufficient signal).
}

RUN_B_STAGE1_EXAMPLES = [
    EXAMPLE_B2_STRICT_EXTRACTION,
    EXAMPLE_B2_SPEC_REJECTION,
]
```

---

### L8.2 Phase 7 — Update Router Response Models

**File:** `app/api/extraction.py`

Read the file in full.

**Step A: Replace `RunBResult` model:**

Find `RunBResult` class and replace it entirely:

```python
class RunBResult(BaseModel):
    success: bool
    aggregation_run_id: int | None = None       # Stage 2 run ID (two-stage system)
    exp_run_id: int | None = None               # Kept for backward compat (legacy field)
    pipeline_run_id: str | None = None
    experiences_extracted: int = 0              # Final Stage 2 output count
    new_transcripts: int = 0                    # Transcripts that had Stage 1 run
    reused_transcripts: int = 0                 # Transcripts with reused candidates
    transcripts_processed: int = 0              # new + reused
    transcripts_failed: int = 0
    message: str
    error: str | None = None
```

**Step B: Update Run B result construction in `trigger_run_b`:**

Find the section in `trigger_run_b` after `run_b_raw = await run_experience_extraction_batch(...)`. The old code processes `run_b_raw` as a list. Replace the entire result processing block with:

```python
    # run_b_raw is now a dict (two-stage system, not a list)
    if isinstance(run_b_raw, Exception):
        return RunBResult(
            success=False,
            pipeline_run_id=pipeline_run_id,
            message=f"Run B failed: {run_b_raw}",
            error=str(run_b_raw),
        )

    new_t   = run_b_raw.get("new_transcripts", 0)
    reused_t = run_b_raw.get("reused_transcripts", 0)
    return RunBResult(
        success=run_b_raw.get("success", False),
        aggregation_run_id=run_b_raw.get("aggregation_run_id"),
        pipeline_run_id=pipeline_run_id,
        experiences_extracted=run_b_raw.get("experiences_output", 0),
        new_transcripts=new_t,
        reused_transcripts=reused_t,
        transcripts_processed=new_t + reused_t,
        transcripts_failed=len(raw_transcript_ids) - (new_t + reused_t),
        message=run_b_raw.get("message", ""),
        error=run_b_raw.get("error"),
    )
```

**Step C: Update Run B result construction in `trigger_run_all`:**

In `trigger_run_all`, find the `# Process Run B` block. The old code processes `run_b_raw` as a list. Replace the else branch:

```python
    # Process Run B
    if isinstance(run_b_raw, Exception):
        exc = run_b_raw
        run_b_response = RunBResult(
            success=False,
            message=f"Run B batch failed: {exc}",
            error=str(exc),
        )
    elif not run_b_raw:
        run_b_response = RunBResult(
            success=True,
            message="No transcripts provided — Run B skipped.",
        )
    else:
        # run_b_raw is now a dict (two-stage system)
        new_t    = run_b_raw.get("new_transcripts", 0)
        reused_t = run_b_raw.get("reused_transcripts", 0)
        run_b_response = RunBResult(
            success=run_b_raw.get("success", False),
            aggregation_run_id=run_b_raw.get("aggregation_run_id"),
            experiences_extracted=run_b_raw.get("experiences_output", 0),
            new_transcripts=new_t,
            reused_transcripts=reused_t,
            transcripts_processed=new_t + reused_t,
            transcripts_failed=len(raw_transcript_ids) - (new_t + reused_t),
            message=run_b_raw.get("message", ""),
            error=run_b_raw.get("error"),
        )
```

---

### L8.2 Phase 8 — YouTube Filter Update (video_type)

**File:** `app/services/youtube_llm_filter.py`

Read the file in full.

**Step A: Update `_SYSTEM_PROMPT`**

Find the JSON response schema in `_SYSTEM_PROMPT`. After the `"signal_strength"` field entry and before `"reason"`, add `"video_type"`. Also add VIDEO TYPE RULES after SIGNAL STRENGTH RULES. The full updated response schema block:

```
Respond ONLY with a JSON object. No preamble. No markdown fences:
{
  "is_relevant": true or false,
  "primary_subject": "the phone this video is primarily about",
  "confidence": "high" or "medium" or "low",
  "signal_strength": "high" or "medium" or "low",
  "video_type": "dedicated_review" or "comparison" or "group_review",
  "reason": "one sentence, plain English"
}

VIDEO TYPE RULES:
  dedicated_review — this video reviews ONLY this one phone
                     (full review, unboxing, long-term review, camera test,
                      hands-on of this phone exclusively)
  comparison       — head-to-head comparison with exactly ONE other phone
  group_review     — this phone appears alongside 3 or more other phones
                     (e.g. "top 5 phones under 25000", "best phones 2024")
```

Keep ALL existing content (SIGNAL STRENGTH RULES, is_relevant rules, etc.) unchanged.

**Step B: Extract `video_type` from filter result**

Find where the LLM response is parsed (where `signal_strength` is extracted). In the same location, add `video_type` extraction:

```python
video_type = str(result_dict.get("video_type", "unknown")).lower().strip()
if video_type not in ("dedicated_review", "comparison", "group_review"):
    video_type = "unknown"
```

**Step C: Store `video_type` on `youtube_video_url_registry`**

In `app/services/youtube_search_orchestrator.py`, find where filtered video results are upserted into `youtube_video_url_registry`. Add `"video_type": video_type` to the upsert data dict. The exact location depends on how the filter result is threaded through — read the file to find the right place.

**Step D: Filter comparison videos from Run B**

In `app/repositories/extraction_repository.py`, in `fetch_sources_for_run_phone`, find the `video_result` query that fetches `youtube_video_url_registry` rows. Add a filter to exclude `comparison` and `group_review` types:

```python
# BEFORE:
video_result = (
    client
    .schema("pipeline")
    .table("youtube_video_url_registry")
    .select("video_registry_id, channel_id")
    .eq("url_registry_id", canonical_url_id)
    .eq("status", "fetched_raw")
    .execute()
)

# AFTER (add the not_.in_ filter):
video_result = (
    client
    .schema("pipeline")
    .table("youtube_video_url_registry")
    .select("video_registry_id, channel_id")
    .eq("url_registry_id", canonical_url_id)
    .eq("status", "fetched_raw")
    .not_.in_("video_type", ["comparison", "group_review"])
    .execute()
)
```

Note: Existing rows have `video_type = 'unknown'` (the DB default). `unknown` is NOT excluded, so all existing transcripts continue to work. Only rows explicitly classified as `comparison` or `group_review` are filtered. This preserves full backward compatibility.

---

### L8.2 Phase 9 — Append Migrations 15–18 to Database_migration.md

**File:** `raw_pipeline_dev/context_files/Database_migration.md`

Append the following four migration blocks after Migration 14:

---

**Migration 15 — `pipeline.phone_experience_candidates`: Stage 1 output storage**

```markdown
## Migration 15 — pipeline.phone_experience_candidates: Stage 1 output table

### Why
Supports the two-stage Run B pipeline. Stage 1 (per-transcript extraction) stores
candidate experiences here instead of directly in phone_experiences. When Run B is
re-triggered, Stage 1 is skipped for transcripts that already have rows here,
enabling incremental updates without re-extraction.

### SQL (already applied 2026-05-03)
CREATE TABLE pipeline.phone_experience_candidates (
    candidate_id SERIAL PRIMARY KEY,
    url_registry_id INTEGER NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    raw_transcript_id INTEGER NOT NULL REFERENCES pipeline.youtube_raw_transcript_data(raw_transcript_id) ON DELETE CASCADE,
    exp_run_id INTEGER NOT NULL REFERENCES pipeline.experience_extraction_runs(exp_run_id) ON DELETE CASCADE,
    experience_text TEXT NOT NULL,
    sentiment VARCHAR(10) NOT NULL CHECK (sentiment IN ('Positive','Negative','Neutral','Mixed')),
    evidence_quote TEXT,
    category VARCHAR(50) NOT NULL,
    confidence DECIMAL(3,2) NOT NULL CHECK (confidence BETWEEN 0.00 AND 1.00),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_candidate_text_nonempty CHECK (LENGTH(TRIM(experience_text)) > 0)
);
CREATE INDEX idx_candidates_url_transcript ON pipeline.phone_experience_candidates (url_registry_id, raw_transcript_id);
CREATE INDEX idx_candidates_url ON pipeline.phone_experience_candidates (url_registry_id);
CREATE INDEX idx_candidates_exp_run ON pipeline.phone_experience_candidates (exp_run_id);

### Verification
SELECT table_name FROM information_schema.tables
WHERE table_schema='pipeline' AND table_name='phone_experience_candidates';
-- Expected: 1 row

### Rollback
DROP TABLE IF EXISTS pipeline.phone_experience_candidates CASCADE;
```

**Migration 16 — `pipeline.experience_aggregation_runs`: Stage 2 audit trail**

```markdown
## Migration 16 — pipeline.experience_aggregation_runs: Stage 2 audit table

### Why
Audit trail for Stage 2 aggregation LLM calls. One row per time Stage 2 runs
for a phone. Tracks input/output counts, model used, new vs reused transcripts.

### SQL (already applied 2026-05-03)
CREATE TABLE pipeline.experience_aggregation_runs (
    aggregation_run_id SERIAL PRIMARY KEY,
    url_registry_id INTEGER NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    model_used TEXT NOT NULL,
    schema_version TEXT NOT NULL DEFAULT 'v2',
    total_candidates_input INTEGER NOT NULL DEFAULT 0,
    transcripts_input INTEGER NOT NULL DEFAULT 0,
    new_transcripts_count INTEGER NOT NULL DEFAULT 0,
    reused_transcripts_count INTEGER NOT NULL DEFAULT 0,
    total_experiences_output INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
    error_message TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    CONSTRAINT chk_agg_run_counts CHECK (total_candidates_input>=0 AND transcripts_input>=0 AND total_experiences_output>=0)
);
CREATE INDEX idx_agg_runs_url ON pipeline.experience_aggregation_runs (url_registry_id);
CREATE INDEX idx_agg_runs_status ON pipeline.experience_aggregation_runs (status);

### Rollback
DROP TABLE IF EXISTS pipeline.experience_aggregation_runs CASCADE;
```

**Migration 17 — `pipeline.phone_experiences`: Two-stage model columns**

```markdown
## Migration 17 — pipeline.phone_experiences: Add two-stage columns

### Why
Three changes to support the two-stage pipeline:
1. exp_run_id made nullable — Stage 2 rows reference aggregation_run_id instead
2. aggregation_run_id added — FK to experience_aggregation_runs for Stage 2 rows
3. source_transcript_count added — consensus signal (how many transcripts mentioned this)

### SQL (already applied 2026-05-03)
ALTER TABLE pipeline.phone_experiences ALTER COLUMN exp_run_id DROP NOT NULL;
ALTER TABLE pipeline.phone_experiences DROP CONSTRAINT IF EXISTS phone_experiences_exp_run_id_fkey;
ALTER TABLE pipeline.phone_experiences ADD CONSTRAINT phone_experiences_exp_run_id_fkey
    FOREIGN KEY (exp_run_id) REFERENCES pipeline.experience_extraction_runs(exp_run_id) ON DELETE SET NULL;
ALTER TABLE pipeline.phone_experiences ADD COLUMN IF NOT EXISTS aggregation_run_id INTEGER
    REFERENCES pipeline.experience_aggregation_runs(aggregation_run_id) ON DELETE SET NULL;
ALTER TABLE pipeline.phone_experiences ADD COLUMN IF NOT EXISTS source_transcript_count INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_exp_aggregation_run ON pipeline.phone_experiences (aggregation_run_id) WHERE aggregation_run_id IS NOT NULL;

### Verification
SELECT column_name, is_nullable FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='phone_experiences'
  AND column_name IN ('exp_run_id','aggregation_run_id','source_transcript_count');
-- Expected: exp_run_id is_nullable=YES; other two exist

### Rollback
ALTER TABLE pipeline.phone_experiences ALTER COLUMN exp_run_id SET NOT NULL;
ALTER TABLE pipeline.phone_experiences DROP COLUMN IF EXISTS aggregation_run_id;
ALTER TABLE pipeline.phone_experiences DROP COLUMN IF EXISTS source_transcript_count;
```

**Migration 18 — `pipeline.youtube_video_url_registry`: Add `video_type` column**

```markdown
## Migration 18 — youtube_video_url_registry: Add video_type column

### Why
The youtube_llm_filter Stage 2 now classifies videos as dedicated_review,
comparison, or group_review. Run B Stage 1 excludes comparison and group_review
transcripts to prevent contamination from comparison-video observations.

### SQL (already applied 2026-05-03)
ALTER TABLE pipeline.youtube_video_url_registry
    ADD COLUMN IF NOT EXISTS video_type TEXT
        CHECK (video_type IN ('dedicated_review','comparison','group_review','unknown'))
        DEFAULT 'unknown';

### Note on backward compatibility
Existing rows get video_type='unknown' (the DEFAULT). The not_.in_ filter in
fetch_sources_for_run_phone excludes only 'comparison' and 'group_review'.
'unknown' rows pass through, so all existing transcripts continue to work normally.

### Verification
SELECT column_name FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='youtube_video_url_registry'
  AND column_name='video_type';
-- Expected: 1 row

### Rollback
ALTER TABLE pipeline.youtube_video_url_registry DROP COLUMN IF EXISTS video_type;
```

---

## DO NOT TOUCH

These files must not be modified in this phase:

- `app/services/commit_orchestrator.py`
- `app/services/normalizer.py`
- `app/services/gap_analyzer.py`
- `app/services/enrichment_orchestrator.py`
- `app/services/inference_engine.py`
- `app/services/extraction_run_a.py`
- `app/services/ecd_generator.py`
- `app/api/approval.py`
- `app/api/inference.py`
- `app/config/extraction_examples_run_b_v1.py` — do not modify, stays as-is
- `app/config/field_mapping.py`
- `Database_migration.md` — append only, never overwrite migrations 1–13

---

## IMPLEMENTATION ORDER

Apply in this exact sequence:

1. **Verify DB migrations 15–18 are applied** (run the verification SQL above)
2. **L8.1 Fix A** — Update `_EXAMPLES_MODULE_MAP_B` and default version in `extraction_run_b.py`
3. **L8.1 Fix B** — Append Migration 14 block to `Database_migration.md`
4. **L8.2 Phase 1** — Add 6 new repository functions to `extraction_repository.py`
5. **L8.2 Phase 2** — Replace `EXPERIENCE_SYSTEM_PROMPT` in `extraction_run_b.py`
6. **L8.2 Phase 3** — Add Stage 2 schema, `_STAGE2_SYSTEM_PROMPT`, `_STAGE2_TIMEOUT_SECONDS`, `_STAGE2_MAX_INPUT_CANDIDATES`, and `_run_stage2_aggregation()` to `extraction_run_b.py`
7. **L8.2 Phase 4** — Rename `_run_single_transcript` → `_run_single_transcript_stage1` and replace its body in `extraction_run_b.py`
8. **L8.2 Phase 5** — Replace `run_experience_extraction_batch()` in `extraction_run_b.py`
9. **L8.2 Phase 6** — Create `app/config/extraction_examples_run_b_v2_stage1.py`
10. **L8.2 Phase 7** — Update `RunBResult`, `trigger_run_b`, and `trigger_run_all` in `extraction.py`
11. **L8.2 Phase 8** — Update `youtube_llm_filter.py`, `youtube_search_orchestrator.py`, and `extraction_repository.py` (video_type)
12. **L8.2 Phase 9** — Append Migrations 15–18 blocks to `Database_migration.md`

---

## VERIFICATION CHECKLIST

After all changes, verify each item:

### DB State
```sql
-- All 4 new tables/columns exist
SELECT
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='pipeline' AND table_name='phone_experience_candidates') AS candidates_table,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='pipeline' AND table_name='experience_aggregation_runs') AS agg_runs_table,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline' AND table_name='phone_experiences' AND column_name='aggregation_run_id') AS agg_run_id_col,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline' AND table_name='phone_experiences' AND column_name='source_transcript_count') AS src_count_col,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline' AND table_name='phone_experiences' AND column_name='exp_run_id' AND is_nullable='YES') AS exp_run_nullable,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline' AND table_name='youtube_video_url_registry' AND column_name='video_type') AS video_type_col,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline' AND table_name='youtube_channels' AND column_name='channel_reliability_score') AS reliability_col;
-- Expected: all values = 1
```

### Code State
1. `extraction_run_b.py`: `_EXAMPLES_MODULE_MAP_B` has both `'v1'` and `'v2'` keys. `_DEFAULT_SCHEMA_VERSION_B = "v2"`. No WARNING about v2 fallback.
2. `extraction_run_b.py`: `EXPERIENCE_SYSTEM_PROMPT` contains "RULE 1 — NO SPEC FACTS", "RULE 2 — NO COMPARISONS", "HARD MAXIMUM: 15".
3. `extraction_run_b.py`: `_STAGE2_SYSTEM_PROMPT`, `_STAGE2_TIMEOUT_SECONDS`, `_STAGE2_MAX_INPUT_CANDIDATES` exist as module-level constants.
4. `extraction_run_b.py`: `AggregatedExperienceItem` and `RunBStage2Schema` Pydantic models exist.
5. `extraction_run_b.py`: `_run_stage2_aggregation()` exists. `_run_single_transcript_stage1()` exists. Old `_run_single_transcript` removed.
6. `extraction_run_b.py`: `run_experience_extraction_batch()` returns a `dict`, not a `list`.
7. `extraction_repository.py`: All 6 new functions exist: `fetch_existing_candidates_for_transcript`, `fetch_all_candidates_for_phone`, `bulk_insert_experience_candidates`, `insert_aggregation_run`, `update_aggregation_run`, `bulk_insert_aggregated_experiences`.
8. `extraction_examples_run_b_v2_stage1.py` exists in `app/config/` with `RUN_B_STAGE1_EXAMPLES`.
9. `youtube_llm_filter.py`: `_SYSTEM_PROMPT` contains `"video_type"` field and "VIDEO TYPE RULES".
10. `extraction.py`: `RunBResult` has `aggregation_run_id` field. Both `trigger_run_b` and `trigger_run_all` process `run_b_raw` as a dict.
11. `extraction_repository.py`: `fetch_sources_for_run_phone` video query includes `.not_.in_("video_type", ["comparison", "group_review"])`.
12. `Database_migration.md`: Migrations 14–18 blocks appended.
# TechAdvisor — Phase L8: Two-Stage Experience System + Bug Fixes

**Prepared for:** Antigravity (AI coding agent)
**Stack:** FastAPI + Supabase (PostgreSQL) + Python 3.11
**Admin backend root:** `raw_pipeline_dev/admin_backend/`
**Migration file:** `raw_pipeline_dev/context_files/Database_migration.md`

---

## CRITICAL: Read Before Touching Any File

1. Read **every target file in full** before writing a single line. Use Obsidian MCP.
2. **DB migrations 14–18 are already applied to the DB** (applied 2026-05-03). Do NOT re-apply them via `execute_sql`. Use Supabase MCP `apply_migration` only to append them to the migration tracking table, then append the blocks to `Database_migration.md`.
3. Apply all code changes in the exact **phase order** listed.
4. When appending to `Database_migration.md`, never overwrite or modify migrations 1–13.
5. Do not run the pipeline to test. Code and DB changes only.
6. If anything in an existing file contradicts this document, follow this document — it is the authoritative specification.

---

## BACKGROUND: What This Document Addresses

### Quick Fixes (L8.1) — Apply first, independent of L8.2

**Problem A — `_EXAMPLES_MODULE_MAP_B` missing `'v2'` key**

- **What is happening:** Every Run B call logs `WARNING: schema_version='v2' not in _EXAMPLES_MODULE_MAP_B. Falling back to 'v1'.`
- **Root cause:** The extraction router passes `schema_version='v2'` by default (the current default for `ExtractionRequest`). But `_EXAMPLES_MODULE_MAP_B` in `extraction_run_b.py` only has the key `'v1'`. The `_load_run_b_examples()` function falls back silently.
- **Impact:** Every Run B invocation uses v1 examples despite the schema version being v2. The WARNING is noise. Once the v2 examples file is created in L8.2, the map must point to it correctly or the new examples are never loaded.
- **Fix:** Add `'v2'` key to the map. Update `_DEFAULT_SCHEMA_VERSION_B` to `'v2'`.

**Problem B — HTTP 400 on `youtube_channels` query (channel_reliability_score)**

- **What is happening:** `fetch_sources_for_run_phone()` in `extraction_repository.py` queries `SELECT channel_id, channel_reliability_score FROM pipeline.youtube_channels WHERE channel_id IN (...)`. The column `channel_reliability_score` did not exist → Supabase returned HTTP 400.
- **Root cause:** The column was never added to `pipeline.youtube_channels`.
- **Impact:** Every top-3 transcript selection fell back to ranking by `file_size_bytes` only (the `try/except` swallowed the error silently). Channel quality was ignored entirely. This affected every Run B invocation.
- **Fix applied 2026-05-03:** Column added directly via `execute_sql`. All 15 channels seeded with scores 0.60–0.90. No code change needed — the query now succeeds. Action: document as Migration 14 and append block to `Database_migration.md`.

**Problem C — `filtered=0 deduped=0` across all Run B runs**

- **What is happening:** Every Run B invocation logs `filtered=0 deduped=0` for every transcript, even when 228 experiences are extracted from 10 transcripts.
- **Root cause:** This is not a code bug — it is an architectural consequence. The single-stage per-transcript extraction has no cross-transcript deduplication pass. The `filtered=0` log means the LLM confidence filter never fires because the model returns everything at ≥0.75. The `deduped=0` log means no in-batch dedup ever runs because each transcript is isolated.
- **Impact:** 228 experiences from 10 transcripts. Target: 20–25 final observations. This is the primary motivation for the two-stage redesign in L8.2.
- **Fix:** Architectural — addressed by the two-stage system in L8.2. `filtered=0 deduped=0` will no longer appear once Stage 1/Stage 2 separation is in place (Stage 1 extracts candidates, Stage 2 does the dedup pass).

### Two-Stage Experience System (L8.2) — Major architectural change

**Root cause analysis of Run B quality problems (from live data — Motorola Edge 50 Fusion 5G, 10 transcripts, 228 raw experiences):**

| Problem | Evidence | Count |
|---|---|---|
| Cross-transcript duplication | "Stereo speakers + Dolby Atmos, sounds good" — one row per transcript | ~40–50% of rows |
| Spec fact leakage | "Phone supports LDAC and LHDC codecs" stored as experience | ~20–25% of rows |
| Comparison contamination | `experience_id=511` is about OnePlus, stored under Motorola's url_registry_id | present |
| Non-atomic bundles | `experience_id=492` packs 5 signals (design + IP68 + software + camera + battery) | present |
| Null / mismatched evidence | `experience_id=457` has `evidence_quote=null`; `experience_id=445` has unrelated quote | present |
| Over-extraction | 228 total — target is 20–25 high-quality distinct observations | systemic |

**Structural root cause:** Each transcript is processed in isolation. No cross-transcript deduplication is possible within a single-stage architecture. Spec facts and comparison leakage require a filtering pass that has global awareness of the phone's full experience landscape.

**Solution: Two-stage pipeline**

```
Stage 1 (per transcript, parallel, stricter prompt):
  Input:  One transcript text
  Output: 8–12 atomic experiential candidate observations
  Store:  pipeline.phone_experience_candidates (NEW TABLE, persisted)
  Skip:   If candidates already exist for (url_registry_id, raw_transcript_id)

Stage 2 (per phone, single LLM call):
  Input:  ALL candidates for this phone from phone_experience_candidates
  Output: 15–25 final aggregated experiences (stored in phone_experiences)
  Role:   Semantic deduplication + spec drop + evidence selection + canonical rewriting
  Timing: Supersedes old phone_experiences AFTER Stage 2 LLM succeeds
```

---

## DB MIGRATIONS STATUS

### Already applied to DB (2026-05-03) — DO NOT re-run the SQL

Migrations 14–18 were applied via `execute_sql` during the design session. They are confirmed present.

**Apply via Supabase MCP `apply_migration` if needed for migration tracking, then append blocks to `Database_migration.md`.**

Pre-flight verification — run this first:
```sql
SELECT
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='youtube_channels' AND column_name='channel_reliability_score') AS mig14,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='pipeline'
    AND table_name='phone_experience_candidates') AS mig15,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='pipeline'
    AND table_name='experience_aggregation_runs') AS mig16,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='phone_experiences' AND column_name='aggregation_run_id') AS mig17a,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='phone_experiences' AND column_name='source_transcript_count') AS mig17b,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='phone_experiences' AND column_name='exp_run_id'
    AND is_nullable='YES') AS mig17c,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='youtube_video_url_registry' AND column_name='video_type') AS mig18;
-- Expected: all values = 1
```

---

## PART 1: QUICK FIXES (L8.1)

### Fix A — `_EXAMPLES_MODULE_MAP_B` + default schema version

**File:** `app/services/extraction_run_b.py`

Read the full file. Find and replace exactly this block:

```python
_EXAMPLES_MODULE_MAP_B: dict[str, str] = {
    "v1": "app.config.extraction_examples_run_b_v1",
}

_DEFAULT_SCHEMA_VERSION_B = "v1"
```

Replace with:

```python
_EXAMPLES_MODULE_MAP_B: dict[str, str] = {
    "v1": "app.config.extraction_examples_run_b_v1",
    # v2 uses dedicated Stage 1 examples created in L8.2 Phase 6.
    "v2": "app.config.extraction_examples_run_b_v2_stage1",
}

_DEFAULT_SCHEMA_VERSION_B = "v2"
```

Also find the `run_experience_extraction_batch` function signature and change the default:

```python
# BEFORE:
async def run_experience_extraction_batch(
    ...
    schema_version: str = "v1",
    ...

# AFTER:
async def run_experience_extraction_batch(
    ...
    schema_version: str = "v2",
    ...
```

Also update `_load_run_b_examples` to load `RUN_B_STAGE1_EXAMPLES` for v2 (since the new examples file uses that constant name, not `RUN_B_EXAMPLES`). Find the `_load_run_b_examples` function. After `mod = importlib.import_module(module_path)`, update the examples fetch line:

```python
# BEFORE:
examples = getattr(mod, "RUN_B_EXAMPLES", [])

# AFTER:
# v2 examples file uses RUN_B_STAGE1_EXAMPLES; v1 uses RUN_B_EXAMPLES
examples = (
    getattr(mod, "RUN_B_STAGE1_EXAMPLES", None)
    or getattr(mod, "RUN_B_EXAMPLES", [])
)
```

---

### Fix B — Append Migration 14 to Database_migration.md

**File:** `raw_pipeline_dev/context_files/Database_migration.md`

Append the following block after Migration 13. The SQL is provided for documentation only — do NOT re-run it.

```markdown
## Migration 14 — pipeline.youtube_channels: Add channel_reliability_score

### Status
ALREADY APPLIED TO DB on 2026-05-03 via execute_sql.
Column confirmed present. DO NOT re-run the SQL.

### Problem It Fixed
`fetch_sources_for_run_phone()` queries:
  SELECT channel_id, channel_reliability_score FROM pipeline.youtube_channels
  WHERE channel_id IN (...)
The column did not exist → Supabase returned HTTP 400.
The try/except in fetch_sources_for_run_phone() swallowed the error silently,
falling back to ranking by file_size_bytes only. Channel quality was ignored
for every top-3 transcript selection across all Run B invocations.

### No Code Change Required
The existing code handles the column correctly. The query now succeeds.

### SQL (applied 2026-05-03)
ALTER TABLE pipeline.youtube_channels
ADD COLUMN IF NOT EXISTS channel_reliability_score NUMERIC(3,2) DEFAULT NULL;

UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.90 WHERE channel_name = 'Trakin Tech English';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.85 WHERE channel_name = 'Marques Brownlee (MKBHD)';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.80 WHERE channel_name = 'Beebom';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.80 WHERE channel_name = 'Mrwhosetheboss';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.75 WHERE channel_name = 'Trakin Tech';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.75 WHERE channel_name = 'JerryRigEverything';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_name = 'Technical Guruji';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_name = 'TechBar';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_name = 'TechWiser';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.70 WHERE channel_id = 9;
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.65 WHERE channel_name = 'Gyan Therapy';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.65 WHERE channel_name = 'MobiScrub';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'Technology Gyan';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'MobiScrub Hindi';
UPDATE pipeline.youtube_channels SET channel_reliability_score = 0.60 WHERE channel_name = 'Sillycorns';

COMMENT ON COLUMN pipeline.youtube_channels.channel_reliability_score IS
'Score 0.0-1.0 for Run A top-3 transcript ranking. NULL falls back to
file_size_bytes. English channels scored higher (better ASR quality).
Seed values applied 2026-05-03.';

### Verification
SELECT channel_name, channel_reliability_score
FROM pipeline.youtube_channels ORDER BY channel_reliability_score DESC NULLS LAST;
-- Expected: 15 rows, all with non-null scores

### Rollback
ALTER TABLE pipeline.youtube_channels DROP COLUMN IF EXISTS channel_reliability_score;
```

---

## PART 2: TWO-STAGE EXPERIENCE EXTRACTION SYSTEM (L8.2)

### Key Design Decisions

| Decision | Choice | Reason |
|---|---|---|
| Stage 1 output storage | `pipeline.phone_experience_candidates` new table | Enables skip-on-reuse for incremental updates; full audit trail |
| Stage 2 approach | LLM JSON mode (not embedding-based, not rule-based) | Semantic equivalence across diverse reviewer vocabulary requires NLU |
| Spec-to-inference conversion | NOT in Stage 2 — Run C does this | Stage 2 DROPS spec entries. Run C inference is downstream and separate. |
| Comparison video filtering | Primary: `youtube_llm_filter.py`; Backstop: Stage 1 prompt + Stage 2 drop rule | Defence in depth |
| Same `POST /extraction/run-b` endpoint | Yes, always | No caller-side awareness of phone state needed. Logic is internal. |
| Supersede timing | INSIDE Stage 2, after LLM succeeds | If Stage 2 fails, old phone_experiences are untouched — no data loss |
| Admin review after incremental update | Full review of entire new aggregated set | Stage 2 re-runs change cluster counts, phrasing, and evidence quotes — partial review is incomplete |
| Long-term reviews | Trigger same run-b endpoint; Stage 1 only on new transcript | Stage 1 skips existing candidates. Stage 2 runs on old + new combined. |

### How Incremental Updates Work (Long-Term Reviews)

When Run B is triggered again for a phone that already has Stage 1 candidates:
```
For each transcript ID:
  → Check phone_experience_candidates for (url_registry_id, raw_transcript_id)
  → If rows exist: SKIP Stage 1, reuse stored candidates
  → If no rows: RUN Stage 1, store candidates

Stage 2 runs on ALL candidates (old + new combined)
Old phone_experiences → is_superseded = TRUE
New aggregated experiences → inserted into phone_experiences
experience_human_approved → reset to FALSE
Admin reviews the full updated set
```
The caller does nothing different. The endpoint is identical. The system detects state internally.

---

### L8.2 Phase 1 — New Repository Functions

**File:** `app/repositories/extraction_repository.py`

Read the file in full. Append the following 6 functions at the **end of the file**. Do NOT modify any existing function.

```python
# ===========================================================================
# Phase L8.2 — Two-Stage Experience System
# ===========================================================================


def fetch_existing_candidates_for_transcript(
    url_registry_id: int,
    raw_transcript_id: int,
) -> list[dict]:
    """
    Check whether Stage 1 has already been run for this (phone, transcript) pair.
    Returns all phone_experience_candidates rows for the pair.
    Empty list  → Stage 1 not yet run → run Stage 1.
    Non-empty   → candidates exist   → skip Stage 1, reuse.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_experience_candidates")
        .select(
            "candidate_id, experience_text, sentiment, evidence_quote, "
            "category, confidence, raw_transcript_id"
        )
        .eq("url_registry_id", url_registry_id)
        .eq("raw_transcript_id", raw_transcript_id)
        .execute()
    )
    return result.data or []


def fetch_all_candidates_for_phone(url_registry_id: int) -> list[dict]:
    """
    Fetch ALL Stage 1 candidates for a phone.
    Fed to Stage 2 aggregation as the complete candidate set.
    Ordered by raw_transcript_id then candidate_id for deterministic input.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_experience_candidates")
        .select(
            "candidate_id, raw_transcript_id, experience_text, sentiment, "
            "evidence_quote, category, confidence"
        )
        .eq("url_registry_id", url_registry_id)
        .order("raw_transcript_id")
        .order("candidate_id")
        .execute()
    )
    return result.data or []


def bulk_insert_experience_candidates(rows: list[dict]) -> int:
    """
    Bulk insert Stage 1 candidates into phone_experience_candidates.
    Expected keys per row:
        url_registry_id, raw_transcript_id, exp_run_id,
        experience_text, sentiment, evidence_quote (str|None),
        category, confidence (float)
    Returns count inserted.
    """
    if not rows:
        return 0
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_experience_candidates")
        .insert(rows)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"bulk_insert_experience_candidates: insert returned no data "
            f"(exp_run_id={rows[0].get('exp_run_id')})."
        )
    return len(result.data)


def insert_aggregation_run(payload: dict) -> int:
    """
    Insert a new experience_aggregation_runs row (status='running').
    Expected keys: url_registry_id, model_used, schema_version,
        total_candidates_input, transcripts_input,
        new_transcripts_count, reused_transcripts_count, status.
    Returns aggregation_run_id.
    """
    result = (
        get_client()
        .schema("pipeline")
        .table("experience_aggregation_runs")
        .insert(payload)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"insert_aggregation_run: no data returned "
            f"(url_registry_id={payload.get('url_registry_id')})."
        )
    return result.data[0]["aggregation_run_id"]


def update_aggregation_run(run_id: int, updates: dict) -> None:
    """
    Update an experience_aggregation_runs row by aggregation_run_id.
    Pass "now()" as a string value for any timestamp field — this function
    resolves it to a real UTC ISO timestamp before inserting.
    """
    import datetime
    safe = {}
    for k, v in updates.items():
        if v == "now()":
            safe[k] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        else:
            safe[k] = v
    result = (
        get_client()
        .schema("pipeline")
        .table("experience_aggregation_runs")
        .update(safe)
        .eq("aggregation_run_id", run_id)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"update_aggregation_run: aggregation_run_id={run_id} not found."
        )


def bulk_insert_aggregated_experiences(rows: list[dict]) -> int:
    """
    Bulk insert Stage 2-aggregated experiences into phone_experiences.
    Expected keys per row:
        url_registry_id, aggregation_run_id, exp_run_id (None for Stage 2 rows),
        raw_transcript_id, category_id, experience_text, sentiment,
        evidence_quote (required — never None), confidence,
        source_transcript_count (int)
    Returns count inserted.
    """
    if not rows:
        return 0
    result = (
        get_client()
        .schema("pipeline")
        .table("phone_experiences")
        .insert(rows)
        .execute()
    )
    if not result.data:
        raise RuntimeError(
            f"bulk_insert_aggregated_experiences: insert returned no data "
            f"(aggregation_run_id={rows[0].get('aggregation_run_id')})."
        )
    return len(result.data)
```

Also add a `video_type` filter to `fetch_sources_for_run_phone`. Find the `youtube_video_url_registry` select query in that function and add `.not_.in_("video_type", ["comparison", "group_review"])` before `.execute()`:

```python
# BEFORE (find the exact query in the file and add the filter):
video_result = (
    client
    .schema("pipeline")
    .table("youtube_video_url_registry")
    .select("video_registry_id, channel_id")
    .eq("url_registry_id", canonical_url_id)
    .eq("status", "fetched_raw")
    .execute()
)

# AFTER:
video_result = (
    client
    .schema("pipeline")
    .table("youtube_video_url_registry")
    .select("video_registry_id, channel_id")
    .eq("url_registry_id", canonical_url_id)
    .eq("status", "fetched_raw")
    .not_.in_("video_type", ["comparison", "group_review"])
    .execute()
)
```

**Why:** Comparison and group_review videos produce contaminated Stage 1 candidates (mentions of competing phones, diluted per-phone signals). `video_type='unknown'` (the DB default for all existing rows) is NOT excluded, so all existing transcripts continue working. Only rows explicitly classified as comparison/group_review are filtered.

---

### L8.2 Phase 2 — Replace Stage 1 System Prompt

**File:** `app/services/extraction_run_b.py`

Find `EXPERIENCE_SYSTEM_PROMPT` and **replace its entire string content** with the v2 Stage 1 prompt. Keep the variable name unchanged.

```python
EXPERIENCE_SYSTEM_PROMPT = """\
Extract subjective experiential observations from a YouTube phone review transcript.
This is Stage 1. Your output feeds Stage 2 which deduplicates across all transcripts.

AIM: 8–12 distinct observations. HARD MAXIMUM: 15. Never exceed 15.
Quality over quantity. If you find fewer than 8 worthy observations, output only those.

=== EXTRACT ONLY — real subjective experiences ===
Things the reviewer personally observed, felt, or experienced during actual use:
  "battery easily lasts a full day with heavy usage"
  "photos in low light are surprisingly sharp"
  "display becomes warm during extended gaming sessions"
  "speaker sounds loud but slightly tinny at maximum volume"

=== NEVER EXTRACT ===

RULE 1 — NO SPEC FACTS
A spec fact is an objective property of the hardware/software, true for every
unit of this phone regardless of how it is used.

DO NOT EXTRACT (spec facts):
  "phone has a 5000mAh battery"             → spec
  "supports Wi-Fi 6 and NFC"                → spec
  "has IP68 rating"                         → spec
  "comes with 68W charger in box"           → spec
  "supports LDAC and LHDC codecs"           → spec
  "has Gorilla Glass 5"                     → spec
  "144Hz refresh rate display"              → spec
  "runs Snapdragon 7s Gen 2"                → spec
  "supports 4K video at 30fps"              → spec

DO EXTRACT (subjective experience from a spec):
  "the IP68 rating gave real peace of mind using it in the rain" → EXTRACT
  "the 68W charging is noticeably fast — full charge in under an hour" → EXTRACT
  "the 144Hz display makes scrolling feel exceptionally fluid" → EXTRACT

RULE 2 — NO COMPARISONS WITH OTHER PHONES
Do not extract any statement that names a competing brand or model.

DO NOT EXTRACT:
  "battery is better than OnePlus"             → comparison
  "Moto beats Samsung in camera quality"       → comparison
  "OnePlus has a better vibration motor"       → about competitor — skip
  "display is brighter than the Nord CE4"      → comparison

DO EXTRACT (no competitor named):
  "display is bright enough to use in direct sunlight" → EXTRACT

RULE 3 — ATOMIC OBSERVATIONS ONLY
One entry = one distinct aspect of the phone's real-world experience.

DO NOT EXTRACT (multiple signals bundled):
  "the design, display, battery and camera all impressed me" → 4 signals, skip
  "solid phone with good connectivity and smooth performance" → too vague, skip

Camera has many sub-aspects — each is a separate observation:
  "portrait mode captures excellent background blur"      → EXTRACT (portrait)
  "low-light photos retain detail with minimal noise"     → EXTRACT (low light)
  "video stabilisation is smooth while walking outdoors"  → EXTRACT (video)

RULE 4 — NO GENERIC STATEMENTS
Drop statements under 10 words or with no concrete claim.

DO NOT EXTRACT:
  "overall nice phone"                → generic
  "performance is decent"             → vague
  "good for the price"                → no specific aspect

DO EXTRACT:
  "app launches feel instant with no stutter during typical daily use" → EXTRACT

=== EVIDENCE QUOTE ===
Verbatim sentence(s) from the transcript directly supporting the observation.
Copy exactly — do not paraphrase or construct a composite.
Set to null ONLY if no single sentence clearly supports the observation.

=== CATEGORIES ===
Thermal | Camera | Battery Life | Charging Speed | Display | Performance |
Audio | Build Quality | Software | Gaming | Call Quality | Haptics |
Connectivity | In the Box | Durability | Overall
"""
```

---

### L8.2 Phase 3 — Stage 2 Schema + Prompt + Aggregation Function

**File:** `app/services/extraction_run_b.py`

**Step A: Add Stage 2 Pydantic schema** immediately after the `RunBExtractionSchema` class:

```python
class AggregatedExperienceItem(BaseModel):
    """One final experience produced by Stage 2 aggregation. All fields required."""
    experience_text: str
    sentiment: str
    evidence_quote: str                      # Required — never null in Stage 2
    category: str
    source_transcript_count: int             # Distinct candidates merged into this
    representative_raw_transcript_id: int    # Transcript that provided the evidence_quote


class RunBStage2Schema(BaseModel):
    """Top-level wrapper for Stage 2 aggregation output."""
    experiences: list[AggregatedExperienceItem]
```

**Step B: Add Stage 2 constants** immediately after `EXPERIENCE_SYSTEM_PROMPT`:

```python
_STAGE2_TIMEOUT_SECONDS: float = 120.0
_STAGE2_MAX_INPUT_CANDIDATES: int = 200

_STAGE2_SYSTEM_PROMPT = """\
You receive Stage 1 candidate experiences extracted from multiple YouTube phone review
transcripts of the SAME phone. Aggregate, deduplicate, filter, and produce a final
high-quality set.

=== MANDATORY RULES ===

RULE 1 — SEMANTIC DEDUPLICATION
Merge candidates that express the same underlying observation, even if worded differently.
Produce ONE canonical experience per semantic cluster.

MERGE THESE (same idea, different words):
  [CANDIDATE] transcript=23: "Battery lasted 7 hours in my testing run"
  [CANDIDATE] transcript=24: "I got 7 to 8 hours of screen on time"
  [CANDIDATE] transcript=26: "Easily lasts all day with moderate usage"
  [CANDIDATE] transcript=29: "Over a day of battery with typical use"
  → ONE experience: "Battery provides 7–8 hours of screen-on time under typical usage."
  → source_transcript_count = 4

KEEP SEPARATE (genuinely different sub-aspects):
  "Portrait mode edge detection is precise and sharp"          → keep separate
  "Low-light photos retain detail with minimal noise"          → keep separate
  "Video stabilisation is smooth while walking outdoors"       → keep separate
  These are distinct experiential aspects of the camera — not duplicates.

RULE 2 — CANONICAL REWRITING
Write experience_text as a neutral, precise, present-tense third-person statement.
Use the most specific and informative phrasing from the candidate cluster.
Avoid vague phrases: "phone is good", "overall balanced", "quite decent".
Prefer specific observable claims grounded in the best evidence quote.

RULE 3 — EVIDENCE QUOTE (REQUIRED — NEVER NULL)
Select ONE verbatim quote from the input candidates.
NEVER generate a new quote. Copy it character-for-character from the input.
representative_raw_transcript_id must match the transcript that provided the quote.
If NO candidate in a cluster has an evidence_quote, DROP the entire cluster.

RULE 4 — DROP SPEC FACTS
Drop any candidate whose core content is an objective specification.
A spec fact is equally true for every unit of this phone regardless of usage.

DROP (spec facts):
  "Phone supports Wi-Fi 6"                  → DROP
  "Has IP68 rating"                         → DROP
  "Includes 68W charger in box"             → DROP
  "Supports LDAC codec"                     → DROP
  "Has Gorilla Glass 5"                     → DROP
  "Phone has 5000mAh battery"               → DROP
  "Supports 4K video recording"             → DROP
  "3 years of OS update guarantee"          → DROP

KEEP (spec fact as subjective experience):
  "IP68 protection gave real peace of mind using it in rain" → KEEP
  "Fast charging fills the battery in under an hour"         → KEEP

RULE 5 — DROP COMPARISONS
Drop any candidate naming another phone brand or model.
  "Better than OnePlus"                    → DROP
  "Motorola beats Samsung in battery"      → DROP
  "OnePlus has superior haptics"           → DROP (about competitor)

RULE 6 — DROP WEAK ENTRIES
Drop entries with fewer than 10 words in experience_text.
Drop non-atomic bundles (multiple unrelated aspects combined).

RULE 7 — CATEGORY CAP
Maximum 6 experiences per category.
If a category has more clusters than 6, keep the 6 most distinct and informative.

RULE 8 — TOTAL OUTPUT CAP
Produce 15–25 final experiences total.
Prioritise breadth of category coverage over deep redundancy in one category.
If fewer than 15 worthy observations exist, output only those — do not pad.

RULE 9 — source_transcript_count
Count distinct raw_transcript_ids from the input candidates merged into this cluster.
Minimum: 1. A single specific observation from one high-quality transcript is valid.

=== INPUT FORMAT ===
[CANDIDATE] transcript={raw_transcript_id} category={category} conf={confidence}
experience_text: {text}
evidence_quote: {verbatim quote or null}

=== OUTPUT FORMAT ===
Return JSON with key "experiences" (list). Each item must have:
  experience_text (str), sentiment (str), evidence_quote (str — NOT null),
  category (str), source_transcript_count (int ≥ 1),
  representative_raw_transcript_id (int)
"""
```

**Step C: Add `_run_stage2_aggregation` function** immediately before `run_experience_extraction_batch`:

```python
async def _run_stage2_aggregation(
    url_registry_id: int,
    all_candidates: list[dict],
    brand: str,
    model_name: str,
    schema_version: str,
    new_transcripts_count: int,
    reused_transcripts_count: int,
) -> dict:
    """
    Stage 2: aggregates all Stage 1 candidates into the final experience set.
    One LLM call per phone per run-b trigger.

    Supersedes old phone_experiences AFTER Stage 2 LLM call succeeds.
    If Stage 2 fails for any reason, old phone_experiences are untouched.

    Returns: {"success": bool, "aggregation_run_id": int, "experiences_output": int, "message": str}
    """
    from app.repositories.extraction_repository import (
        insert_aggregation_run,
        update_aggregation_run,
        fetch_experience_category_map,
        bulk_insert_aggregated_experiences,
        supersede_experiences,
    )

    unique_transcript_count = len({c["raw_transcript_id"] for c in all_candidates})

    aggregation_run_id = await asyncio.to_thread(
        insert_aggregation_run,
        {
            "url_registry_id":          url_registry_id,
            "model_used":               EXTRACTION_MODEL,
            "schema_version":           schema_version,
            "total_candidates_input":   len(all_candidates),
            "transcripts_input":        unique_transcript_count,
            "new_transcripts_count":    new_transcripts_count,
            "reused_transcripts_count": reused_transcripts_count,
            "status":                   "running",
        },
    )
    logger.info(
        "_run_stage2_aggregation: aggregation_run_id=%d created "
        "(url_registry_id=%d, %d candidates from %d transcripts)",
        aggregation_run_id, url_registry_id, len(all_candidates), unique_transcript_count,
    )

    try:
        # Cap input size
        candidates_to_use = all_candidates[:_STAGE2_MAX_INPUT_CANDIDATES]
        if len(all_candidates) > _STAGE2_MAX_INPUT_CANDIDATES:
            logger.warning(
                "_run_stage2_aggregation: aggregation_run_id=%d — "
                "input capped %d→%d candidates",
                aggregation_run_id, len(all_candidates), _STAGE2_MAX_INPUT_CANDIDATES,
            )

        # Build labeled candidate list
        lines: list[str] = []
        for c in candidates_to_use:
            eq = c.get("evidence_quote") or "null"
            lines.append(
                f"[CANDIDATE] transcript={c['raw_transcript_id']} "
                f"category={c['category']} conf={c['confidence']}\n"
                f"experience_text: {c['experience_text']}\n"
                f"evidence_quote: {eq}\n"
            )
        user_content = (
            f"Phone: {brand} {model_name}\n"
            f"Total candidates: {len(candidates_to_use)} "
            f"from {unique_transcript_count} transcripts\n\n"
            + "\n".join(lines)
        )

        logger.info(
            "_run_stage2_aggregation: aggregation_run_id=%d — "
            "launching Stage 2 LLM call (%d candidates, %d chars)",
            aggregation_run_id, len(candidates_to_use), len(user_content),
        )

        async with _RUN_B_SEMAPHORE:
            raw_output: dict = await asyncio.wait_for(
                call_gemini_json(
                    system_prompt=_STAGE2_SYSTEM_PROMPT,
                    user_content=user_content,
                    output_schema=RunBStage2Schema,
                    temperature=0.1,
                ),
                timeout=_STAGE2_TIMEOUT_SECONDS,
            )

        logger.info(
            "_run_stage2_aggregation: aggregation_run_id=%d — Stage 2 call complete",
            aggregation_run_id,
        )

        raw_experiences = raw_output.get("experiences", [])
        if not isinstance(raw_experiences, list):
            raise ValueError(
                f"_run_stage2_aggregation: raw_output['experiences'] is not a list "
                f"(got {type(raw_experiences).__name__})"
            )

        category_map = await asyncio.to_thread(fetch_experience_category_map)
        fallback_category_id = category_map.get("Overall")
        if fallback_category_id is None:
            raise RuntimeError(
                "_run_stage2_aggregation: 'Overall' category missing from "
                "lookup_experience_categories. Seed this row before running Run B."
            )

        experience_rows: list[dict] = []
        dropped = 0

        for item in raw_experiences:
            if not isinstance(item, dict):
                dropped += 1
                continue

            # evidence_quote required in Stage 2 output
            eq = item.get("evidence_quote")
            if not eq or not str(eq).strip():
                logger.warning(
                    "_run_stage2_aggregation: aggregation_run_id=%d — "
                    "dropping experience with null/empty evidence_quote: %r",
                    aggregation_run_id, str(item.get("experience_text", ""))[:80],
                )
                dropped += 1
                continue

            # representative_raw_transcript_id required
            rep_tid = item.get("representative_raw_transcript_id")
            if rep_tid is None:
                logger.warning(
                    "_run_stage2_aggregation: aggregation_run_id=%d — "
                    "dropping experience missing representative_raw_transcript_id",
                    aggregation_run_id,
                )
                dropped += 1
                continue

            # Category → FK resolution
            raw_cat = str(item.get("category") or "").lower().strip()
            normalised_cat = _CATEGORY_NORMALISE.get(raw_cat)
            if normalised_cat:
                category_id = category_map.get(normalised_cat, fallback_category_id)
            else:
                logger.warning(
                    "_run_stage2_aggregation: aggregation_run_id=%d — "
                    "unknown category %r, remapping to 'Overall'",
                    aggregation_run_id, item.get("category"),
                )
                category_id = fallback_category_id

            source_count = max(1, int(item.get("source_transcript_count") or 1))

            experience_rows.append({
                "url_registry_id":         url_registry_id,
                "aggregation_run_id":      aggregation_run_id,
                "exp_run_id":              None,   # Stage 2 rows always have None here
                "raw_transcript_id":       int(rep_tid),
                "category_id":             category_id,
                "experience_text":         str(item.get("experience_text", "")).strip(),
                "sentiment":               str(item.get("sentiment", "Neutral")),
                "evidence_quote":          str(eq).strip(),
                "confidence":              0.90,   # Post-filtered Stage 2 output — high fixed confidence
                "source_transcript_count": source_count,
            })

        if dropped:
            logger.info(
                "_run_stage2_aggregation: aggregation_run_id=%d — "
                "dropped %d experiences (missing evidence or transcript ID)",
                aggregation_run_id, dropped,
            )

        # Supersede AFTER Stage 2 succeeds — old data is safe until now
        superseded_count = await asyncio.to_thread(supersede_experiences, url_registry_id)
        logger.info(
            "_run_stage2_aggregation: aggregation_run_id=%d — "
            "superseded %d old phone_experiences rows",
            aggregation_run_id, superseded_count,
        )

        if experience_rows:
            await asyncio.to_thread(bulk_insert_aggregated_experiences, experience_rows)

        await asyncio.to_thread(
            update_aggregation_run,
            aggregation_run_id,
            {
                "status":                   "completed",
                "finished_at":              "now()",
                "total_experiences_output": len(experience_rows),
            },
        )

        logger.info(
            "_run_stage2_aggregation: COMPLETE aggregation_run_id=%d "
            "output=%d dropped=%d",
            aggregation_run_id, len(experience_rows), dropped,
        )

        return {
            "success":            True,
            "aggregation_run_id": aggregation_run_id,
            "experiences_output": len(experience_rows),
            "message": (
                f"Stage 2 complete. {len(experience_rows)} experiences aggregated "
                f"from {len(candidates_to_use)} candidates across "
                f"{unique_transcript_count} transcripts. {dropped} dropped."
            ),
        }

    except Exception as exc:
        logger.exception(
            "_run_stage2_aggregation: FAILED aggregation_run_id=%d: %s",
            aggregation_run_id, exc,
        )
        try:
            await asyncio.to_thread(
                update_aggregation_run,
                aggregation_run_id,
                {"status": "failed", "error_message": str(exc), "finished_at": "now()"},
            )
        except Exception as db_exc:
            logger.error(
                "_run_stage2_aggregation: also failed to mark aggregation_run_id=%d as failed: %s",
                aggregation_run_id, db_exc,
            )
        raise
```

---

### L8.2 Phase 4 — Rename + Rewrite the Stage 1 Per-Transcript Function

**File:** `app/services/extraction_run_b.py`

**Rename** `_run_single_transcript` → `_run_single_transcript_stage1`.

**Replace its entire body** with the version below. Key differences from the old function:
- Accepts pre-loaded `examples` and `category_map` (not re-loaded per call — loaded once in the batch orchestrator)
- Stores results in `phone_experience_candidates` (not `phone_experiences`)
- No supersede logic (supersede is in Stage 2 only)
- Returns `{"success": bool, "exp_run_id": int, "candidates_stored": int}`

```python
async def _run_single_transcript_stage1(
    url_registry_id: int,
    raw_transcript_id: int,
    brand: str,
    model_name: str,
    schema_version: str,
    category_map: dict[str, int],
    examples: list[dict],
) -> dict:
    """
    Stage 1: extracts candidate experiences from one transcript.
    Stores candidates in phone_experience_candidates (NOT phone_experiences).
    Logs the run in experience_extraction_runs for audit.
    Returns: {"success": bool, "exp_run_id": int, "candidates_stored": int}
    """
    from app.repositories.extraction_repository import bulk_insert_experience_candidates

    exp_run_id = await asyncio.to_thread(
        insert_experience_run,
        {
            "url_registry_id":           url_registry_id,
            "raw_transcript_id":         raw_transcript_id,
            "model_used":                EXTRACTION_MODEL,
            "extraction_schema_version": schema_version,
            "status":                    "running",
        },
    )
    logger.info(
        "_run_single_transcript_stage1: exp_run_id=%d created "
        "(url_registry_id=%d raw_transcript_id=%d)",
        exp_run_id, url_registry_id, raw_transcript_id,
    )

    try:
        # Resolve transcript path
        transcript_row = await asyncio.to_thread(fetch_transcript_row, raw_transcript_id)
        translation_status = transcript_row.get("translation_status")
        if translation_status == "translation_complete":
            transcript_path = (
                transcript_row.get("translated_transcript_path")
                or transcript_row.get("processed_transcript_path")
            )
        else:
            transcript_path = transcript_row.get("processed_transcript_path")

        if not transcript_path:
            raise ValueError(
                f"_run_single_transcript_stage1: raw_transcript_id={raw_transcript_id} "
                f"has no usable path (translation_status={translation_status!r})."
            )

        async with _RUN_B_STORAGE_SEMAPHORE:
            transcript_content = await fetch_file_content(transcript_path)

        original_len = len(transcript_content)
        few_shot_block = _build_few_shot_block(examples)
        _reserved_chars = len(few_shot_block) + 500
        _effective_cap = max(_MAX_TRANSCRIPT_CHARS - _reserved_chars, 60_000)

        if len(transcript_content) > _effective_cap:
            logger.warning(
                "_run_single_transcript_stage1: exp_run_id=%d transcript truncated %d→%d",
                exp_run_id, len(transcript_content), _effective_cap,
            )
            transcript_content = transcript_content[:_effective_cap]

        if few_shot_block:
            user_content = (
                f"FEW-SHOT EXAMPLES:\n\n{few_shot_block}"
                f"\n\n---\n\nTRANSCRIPT TO EXTRACT:\n\n{transcript_content}"
            )
        else:
            user_content = transcript_content

        logger.info(
            "_run_single_transcript_stage1: exp_run_id=%d — "
            "launching Stage 1 call (%d chars original, %d chars sent)",
            exp_run_id, original_len, len(user_content),
        )

        async with _RUN_B_SEMAPHORE:
            raw_output: dict = await asyncio.wait_for(
                call_gemini_json(
                    system_prompt=EXPERIENCE_SYSTEM_PROMPT,
                    user_content=user_content,
                    output_schema=RunBExtractionSchema,
                    temperature=0.3,
                ),
                timeout=_RUN_B_TIMEOUT_SECONDS,
            )

        logger.info(
            "_run_single_transcript_stage1: exp_run_id=%d — Stage 1 call complete",
            exp_run_id,
        )

        passing, filtered_count = _parse_experiences(raw_output=raw_output, exp_run_id=exp_run_id)

        # Store in phone_experience_candidates — NOT phone_experiences
        candidate_rows = [
            {
                "url_registry_id":   url_registry_id,
                "raw_transcript_id": raw_transcript_id,
                "exp_run_id":        exp_run_id,
                "experience_text":   e.get("experience_text", ""),
                "sentiment":         e.get("sentiment", "Neutral"),
                "evidence_quote":    e.get("evidence_quote") or None,
                "category":          e.get("category", "Overall"),
                "confidence":        float(e.get("confidence", 0.0)),
            }
            for e in passing
        ]

        candidates_stored = 0
        if candidate_rows:
            candidates_stored = await asyncio.to_thread(
                bulk_insert_experience_candidates, candidate_rows
            )

        await asyncio.to_thread(
            update_experience_run,
            exp_run_id,
            {
                "status":                "completed",
                "finished_at":           "now()",
                "experiences_extracted": candidates_stored,
            },
        )

        logger.info(
            "_run_single_transcript_stage1: COMPLETE exp_run_id=%d "
            "candidates_stored=%d filtered=%d",
            exp_run_id, candidates_stored, filtered_count,
        )

        return {"success": True, "exp_run_id": exp_run_id, "candidates_stored": candidates_stored}

    except Exception as exc:
        logger.exception(
            "_run_single_transcript_stage1: FAILED exp_run_id=%d raw_transcript_id=%d: %s",
            exp_run_id, raw_transcript_id, exc,
        )
        try:
            await asyncio.to_thread(
                update_experience_run,
                exp_run_id,
                {"status": "failed", "error_message": str(exc), "finished_at": "now()"},
            )
        except Exception as db_exc:
            logger.error(
                "_run_single_transcript_stage1: failed to mark exp_run_id=%d as failed: %s",
                exp_run_id, db_exc,
            )
        raise
```

---

### L8.2 Phase 5 — Replace `run_experience_extraction_batch`

**File:** `app/services/extraction_run_b.py`

**Replace the entire `run_experience_extraction_batch` function** with the two-stage orchestration below. The function **signature is unchanged** — callers do not need updating for the call itself. The **return type changes from `list[dict]` to `dict`** — callers (the router) must be updated in Phase 7.

```python
async def run_experience_extraction_batch(
    url_registry_id: int,
    raw_transcript_ids: list[int],
    brand: str,
    model_name: str,
    schema_version: str = "v2",
    pipeline_run_id: str | None = None,
) -> dict:
    """
    Two-stage Run B orchestration. Same endpoint, transparent to the caller.

    First run:   all transcripts go through Stage 1 → Stage 2 → phone_experiences
    Incremental: only new transcripts run Stage 1; existing candidates reused in Stage 2

    Returns a dict (not a list — update RunBResult construction in extraction.py).
    """
    if not raw_transcript_ids:
        raise ValueError(
            "run_experience_extraction_batch: raw_transcript_ids is empty."
        )

    logger.info(
        "run_experience_extraction_batch: START url_registry_id=%d "
        "brand=%r model=%r transcripts=%s schema=%s",
        url_registry_id, brand, model_name, raw_transcript_ids, schema_version,
    )

    from app.repositories.extraction_repository import (
        fetch_existing_candidates_for_transcript,
        fetch_all_candidates_for_phone,
        bulk_insert_experience_candidates,
        fetch_experience_category_map,
    )

    # -------------------------------------------------------------------------
    # Step 1 — Gate check ONCE before anything else (and before supersede)
    # -------------------------------------------------------------------------
    validation = await asyncio.to_thread(fetch_latest_validation, url_registry_id)
    if not validation or not validation.get("can_proceed"):
        raise ValueError(
            f"{_GATE_ERROR_PREFIX} for url_registry_id={url_registry_id}. "
            "Run POST /extraction/validate first."
        )

    await _track(pipeline_run_id,
                 total_items=len(raw_transcript_ids),
                 current_stage=PipelineStage.EXPERIENCE_EXTRACTION,
                 current_step=f"Checking existing candidates for "
                              f"{len(raw_transcript_ids)} transcripts...")

    # -------------------------------------------------------------------------
    # Step 2 — Classify: need Stage 1 vs. reuse existing candidates
    # -------------------------------------------------------------------------
    transcripts_needing_stage1: list[int] = []
    transcripts_reusing: list[int] = []

    for tid in raw_transcript_ids:
        existing = await asyncio.to_thread(
            fetch_existing_candidates_for_transcript, url_registry_id, tid
        )
        if existing:
            transcripts_reusing.append(tid)
            logger.info(
                "run_experience_extraction_batch: transcript=%d — %d existing "
                "candidates found, Stage 1 skipped",
                tid, len(existing),
            )
        else:
            transcripts_needing_stage1.append(tid)

    logger.info(
        "run_experience_extraction_batch: url_registry_id=%d — "
        "Stage 1 needed: %d | reused: %d",
        url_registry_id, len(transcripts_needing_stage1), len(transcripts_reusing),
    )

    # -------------------------------------------------------------------------
    # Step 3 — Load Stage 1 examples and category map (once for all tasks)
    # -------------------------------------------------------------------------
    RUN_B_EXAMPLES, schema_version_used = _load_run_b_examples(schema_version)
    category_map = await asyncio.to_thread(fetch_experience_category_map)

    # -------------------------------------------------------------------------
    # Step 4 — Run Stage 1 in parallel for new transcripts only
    # -------------------------------------------------------------------------
    stage1_failed: list[int] = []

    if transcripts_needing_stage1:
        await _track(pipeline_run_id,
                     current_step=f"Running Stage 1 on "
                                  f"{len(transcripts_needing_stage1)} new transcripts...")

        tasks = [
            _run_single_transcript_stage1(
                url_registry_id=url_registry_id,
                raw_transcript_id=tid,
                brand=brand,
                model_name=model_name,
                schema_version=schema_version_used,
                category_map=category_map,
                examples=RUN_B_EXAMPLES,
            )
            for tid in transcripts_needing_stage1
        ]

        results = await asyncio.gather(*tasks, return_exceptions=True)

        for tid, result in zip(transcripts_needing_stage1, results):
            if isinstance(result, Exception):
                logger.error(
                    "run_experience_extraction_batch: Stage 1 FAILED transcript=%d: %s",
                    tid, result,
                )
                stage1_failed.append(tid)
            else:
                logger.info(
                    "run_experience_extraction_batch: Stage 1 OK transcript=%d "
                    "candidates_stored=%d",
                    tid, result.get("candidates_stored", 0),
                )

    # -------------------------------------------------------------------------
    # Step 5 — Fetch ALL candidates (old + new) for Stage 2
    # -------------------------------------------------------------------------
    await _track(pipeline_run_id,
                 current_step="Fetching all candidates for Stage 2 aggregation...")

    all_candidates = await asyncio.to_thread(fetch_all_candidates_for_phone, url_registry_id)

    if not all_candidates:
        logger.warning(
            "run_experience_extraction_batch: url_registry_id=%d — "
            "no candidates available for Stage 2.",
            url_registry_id,
        )
        return {
            "success":            False,
            "aggregation_run_id": None,
            "experiences_output": 0,
            "new_transcripts":    len(transcripts_needing_stage1) - len(stage1_failed),
            "reused_transcripts": len(transcripts_reusing),
            "message":            "No candidates available for Stage 2.",
            "error":              "No candidates",
        }

    logger.info(
        "run_experience_extraction_batch: url_registry_id=%d — "
        "%d candidates from %d unique transcripts ready for Stage 2",
        url_registry_id,
        len(all_candidates),
        len({c["raw_transcript_id"] for c in all_candidates}),
    )

    # -------------------------------------------------------------------------
    # Step 6 — Stage 2 aggregation
    # -------------------------------------------------------------------------
    await _track(pipeline_run_id,
                 current_step="Running Stage 2 aggregation across all transcripts...")

    stage2_result = await _run_stage2_aggregation(
        url_registry_id=url_registry_id,
        all_candidates=all_candidates,
        brand=brand,
        model_name=model_name,
        schema_version=schema_version_used,
        new_transcripts_count=len(transcripts_needing_stage1) - len(stage1_failed),
        reused_transcripts_count=len(transcripts_reusing),
    )

    final_status = "completed" if stage2_result["success"] else "failed"
    await _track(pipeline_run_id,
                 status=final_status,
                 processed_items=len(transcripts_needing_stage1) - len(stage1_failed),
                 failed_items=len(stage1_failed),
                 current_step="Done.",
                 completed_at=_now_iso())

    logger.info(
        "run_experience_extraction_batch: COMPLETE url_registry_id=%d — "
        "Stage1 new=%d failed=%d reused=%d | Stage2 output=%d",
        url_registry_id,
        len(transcripts_needing_stage1),
        len(stage1_failed),
        len(transcripts_reusing),
        stage2_result.get("experiences_output", 0),
    )

    return {
        "success":            stage2_result["success"],
        "aggregation_run_id": stage2_result.get("aggregation_run_id"),
        "experiences_output": stage2_result.get("experiences_output", 0),
        "new_transcripts":    len(transcripts_needing_stage1) - len(stage1_failed),
        "reused_transcripts": len(transcripts_reusing),
        "message":            stage2_result["message"],
        "error":              stage2_result.get("error"),
    }
```

---

### L8.2 Phase 6 — Create New Examples File

**Create new file:** `app/config/extraction_examples_run_b_v2_stage1.py`

```python
"""
Run B Stage 1 Examples — Version 2

Teaches Stage 1 v2 key behaviors:
  - No spec facts extracted
  - No competitor comparisons extracted
  - Atomic observations only
  - Hard maximum of ~12 per transcript
"""


EXAMPLE_B2_STRICT_EXTRACTION = {
    "description": "Demonstrates v2 Stage 1: no specs, no comparisons, atomic, max ~10.",
    "input_excerpt": (
        "<source raw_transcript_id=\"24\">\n"
        "Comparing Motorola with OnePlus, Moto is definitely better for camera. "
        "I got 7 to 8 hours of screen on time with 5000 mAh battery. "
        "The Snapdragon 7s Gen 2 handles daily tasks very smoothly, no stutters. "
        "It has WiFi 6 and NFC which OnePlus does not have. "
        "The display is 144Hz which is higher than OnePlus 120Hz. "
        "In direct sunlight the display is clearly readable. "
        "The suede finish gets dirty really fast. "
        "Speaker sounds very loud and rich with excellent spaciousness. "
        "OnePlus has a better vibration motor for haptics. "
        "</source>"
    ),
    "expected_output": [
        {
            "experience_text": "Battery provides 7-8 hours of screen-on time under typical usage.",
            "sentiment": "Positive",
            "evidence_quote": "I got 7 to 8 hours of screen on time with 5000 mAh battery.",
            "category": "Battery Life",
            "confidence": 0.95,
        },
        {
            "experience_text": "Daily performance is smooth with no stutters or lag.",
            "sentiment": "Positive",
            "evidence_quote": "The Snapdragon 7s Gen 2 handles daily tasks very smoothly, no stutters.",
            "category": "Performance",
            "confidence": 0.90,
        },
        {
            "experience_text": "Display is clearly readable in direct sunlight.",
            "sentiment": "Positive",
            "evidence_quote": "In direct sunlight the display is clearly readable.",
            "category": "Display",
            "confidence": 0.90,
        },
        {
            "experience_text": "Suede back finish picks up dirt and grime with regular use.",
            "sentiment": "Negative",
            "evidence_quote": "The suede finish gets dirty really fast.",
            "category": "Build Quality",
            "confidence": 0.92,
        },
        {
            "experience_text": "Speakers produce loud, rich sound with excellent spatial quality.",
            "sentiment": "Positive",
            "evidence_quote": "Speaker sounds very loud and rich with excellent spaciousness.",
            "category": "Audio",
            "confidence": 0.90,
        },
        {
            "experience_text": "Haptic feedback is weak and lacks precision.",
            "sentiment": "Negative",
            "evidence_quote": "OnePlus has a better vibration motor for haptics.",
            "category": "Haptics",
            "confidence": 0.72,
        },
    ],
    # WiFi 6 / NFC / 5000mAh / 144Hz — spec facts, NOT extracted.
    # "better camera than OnePlus", "144Hz vs 120Hz" — comparisons, NOT extracted.
}


EXAMPLE_B2_SPEC_REJECTION = {
    "description": "Demonstrates rejection of spec facts while keeping the subjective experience.",
    "input_excerpt": (
        "<source raw_transcript_id=\"26\">\n"
        "The IP68 certification means it can survive in water. "
        "I used it confidently in heavy rain with no worries at all. "
        "It supports Wi-Fi 6, Bluetooth 5.2, and NFC. "
        "The in-display fingerprint sensor is fast and accurate. "
        "Battery is 5000mAh and it easily lasts all day with moderate use. "
        "The packaging is eco-friendly and pleasant on opening. "
        "</source>"
    ),
    "expected_output": [
        {
            "experience_text": "Using the phone confidently in heavy rain without any water damage concerns.",
            "sentiment": "Positive",
            "evidence_quote": "I used it confidently in heavy rain with no worries at all.",
            "category": "Durability",
            "confidence": 0.92,
        },
        {
            "experience_text": "In-display fingerprint scanner is fast and accurate.",
            "sentiment": "Positive",
            "evidence_quote": "The in-display fingerprint sensor is fast and accurate.",
            "category": "Performance",
            "confidence": 0.90,
        },
        {
            "experience_text": "Battery lasts a full day with moderate usage without issue.",
            "sentiment": "Positive",
            "evidence_quote": "it easily lasts all day with moderate use.",
            "category": "Battery Life",
            "confidence": 0.90,
        },
    ],
    # "IP68 certification means it can survive in water" — spec fact, NOT extracted.
    # "Wi-Fi 6, Bluetooth 5.2, NFC" — spec facts, NOT extracted.
    # "5000mAh" — spec fact inside battery sentence, NOT extracted standalone.
    # "eco-friendly packaging" — too trivial (under 10 meaningful words of observation).
}


RUN_B_STAGE1_EXAMPLES = [
    EXAMPLE_B2_STRICT_EXTRACTION,
    EXAMPLE_B2_SPEC_REJECTION,
]
```

---

### L8.2 Phase 7 — Update Router Response Models

**File:** `app/api/extraction.py`

Read the full file.

**Step A: Replace `RunBResult` model entirely:**

```python
class RunBResult(BaseModel):
    success: bool
    aggregation_run_id: int | None = None       # Stage 2 run ID (two-stage system)
    exp_run_id: int | None = None               # Legacy field — kept for compat, now unused
    pipeline_run_id: str | None = None
    experiences_extracted: int = 0              # Final Stage 2 output count
    new_transcripts: int = 0                    # Transcripts that ran Stage 1 fresh
    reused_transcripts: int = 0                 # Transcripts whose candidates were reused
    transcripts_processed: int = 0              # new_transcripts + reused_transcripts
    transcripts_failed: int = 0
    message: str
    error: str | None = None
```

**Step B: Update result construction in `trigger_run_b`.**

Find the section after `run_b_raw = await run_experience_extraction_batch(...)`. The old code treats `run_b_raw` as a list. Replace the entire result-building block:

```python
    # run_b_raw is now a dict (two-stage system)
    if isinstance(run_b_raw, Exception):
        return RunBResult(
            success=False,
            pipeline_run_id=pipeline_run_id,
            message=f"Run B failed: {run_b_raw}",
            error=str(run_b_raw),
        )

    new_t    = run_b_raw.get("new_transcripts", 0)
    reused_t = run_b_raw.get("reused_transcripts", 0)
    return RunBResult(
        success=run_b_raw.get("success", False),
        aggregation_run_id=run_b_raw.get("aggregation_run_id"),
        pipeline_run_id=pipeline_run_id,
        experiences_extracted=run_b_raw.get("experiences_output", 0),
        new_transcripts=new_t,
        reused_transcripts=reused_t,
        transcripts_processed=new_t + reused_t,
        transcripts_failed=len(raw_transcript_ids) - (new_t + reused_t),
        message=run_b_raw.get("message", ""),
        error=run_b_raw.get("error"),
    )
```

**Step C: Update result construction in `trigger_run_all`.**

Find the `# Process Run B` section. The old code processes `run_b_raw` as a list. Update the else branch:

```python
    # run_b_raw is now a dict (two-stage system — not a list)
    if isinstance(run_b_raw, Exception):
        run_b_response = RunBResult(
            success=False,
            message=f"Run B batch failed: {run_b_raw}",
            error=str(run_b_raw),
        )
    elif not run_b_raw:
        run_b_response = RunBResult(
            success=True,
            message="No transcripts provided — Run B skipped.",
        )
    else:
        new_t    = run_b_raw.get("new_transcripts", 0)
        reused_t = run_b_raw.get("reused_transcripts", 0)
        run_b_response = RunBResult(
            success=run_b_raw.get("success", False),
            aggregation_run_id=run_b_raw.get("aggregation_run_id"),
            experiences_extracted=run_b_raw.get("experiences_output", 0),
            new_transcripts=new_t,
            reused_transcripts=reused_t,
            transcripts_processed=new_t + reused_t,
            transcripts_failed=len(raw_transcript_ids) - (new_t + reused_t),
            message=run_b_raw.get("message", ""),
            error=run_b_raw.get("error"),
        )
```

---

### L8.2 Phase 8 — YouTube Filter Update (video_type)

**File:** `app/services/youtube_llm_filter.py`

Read the file in full.

**Step A: Add `video_type` to the JSON schema in `_SYSTEM_PROMPT`.**

Find the response JSON block in the prompt (the one that defines `is_relevant`, `signal_strength`, `reason` etc.). Add `"video_type"` as a new field, and append VIDEO TYPE RULES after the existing SIGNAL STRENGTH RULES block:

```
  "video_type": "dedicated_review" or "comparison" or "group_review",

VIDEO TYPE RULES:
  dedicated_review — the video reviews ONLY this one phone
                     (full review, unboxing, long-term review, camera test,
                      hands-on of this phone exclusively)
  comparison       — head-to-head with exactly ONE other phone
  group_review     — this phone appears alongside 3 or more other phones
                     (e.g. "top 5 phones under 25000", "best phones 2024")
```

Keep ALL existing content in `_SYSTEM_PROMPT` unchanged.

**Step B: Extract `video_type` from the LLM filter response.**

Find where `signal_strength` is extracted from the result dict. In the same block, add:

```python
video_type = str(result_dict.get("video_type", "unknown")).lower().strip()
if video_type not in ("dedicated_review", "comparison", "group_review"):
    video_type = "unknown"
```

**Step C: Store `video_type` in `youtube_video_url_registry`.**

In `app/services/youtube_search_orchestrator.py`, find the upsert that writes results to `youtube_video_url_registry`. Add `"video_type": video_type` to the upsert data dict. Read the file to find the exact location — it will be where the filter result fields (like `signal_strength`) are assembled into the upsert payload.

---

### L8.2 Phase 9 — Append Migrations 15–18 to Database_migration.md

**File:** `raw_pipeline_dev/context_files/Database_migration.md`

Append the following four blocks after Migration 14. SQL is provided for documentation — the columns/tables already exist in the DB.

---

**Append Migration 15 block:**

```markdown
## Migration 15 — pipeline.phone_experience_candidates: Stage 1 output table

### Why
The two-stage Run B pipeline needs persistent storage for Stage 1 (per-transcript)
candidate experiences. When Run B is triggered again for a phone, Stage 1 is
skipped for any (url_registry_id, raw_transcript_id) pair that already has rows here.
This enables incremental updates without re-extraction — a new long-term review
triggers Stage 1 only for the new transcript, then Stage 2 aggregates everything.

### SQL (already applied 2026-05-03)
CREATE TABLE pipeline.phone_experience_candidates (
    candidate_id SERIAL PRIMARY KEY,
    url_registry_id INTEGER NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    raw_transcript_id INTEGER NOT NULL REFERENCES pipeline.youtube_raw_transcript_data(raw_transcript_id) ON DELETE CASCADE,
    exp_run_id INTEGER NOT NULL REFERENCES pipeline.experience_extraction_runs(exp_run_id) ON DELETE CASCADE,
    experience_text TEXT NOT NULL,
    sentiment VARCHAR(10) NOT NULL CHECK (sentiment IN ('Positive','Negative','Neutral','Mixed')),
    evidence_quote TEXT,
    category VARCHAR(50) NOT NULL,
    confidence DECIMAL(3,2) NOT NULL CHECK (confidence BETWEEN 0.00 AND 1.00),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_candidate_text_nonempty CHECK (LENGTH(TRIM(experience_text)) > 0)
);
CREATE INDEX idx_candidates_url_transcript ON pipeline.phone_experience_candidates (url_registry_id, raw_transcript_id);
CREATE INDEX idx_candidates_url ON pipeline.phone_experience_candidates (url_registry_id);
CREATE INDEX idx_candidates_exp_run ON pipeline.phone_experience_candidates (exp_run_id);

### Verification
SELECT table_name FROM information_schema.tables
WHERE table_schema='pipeline' AND table_name='phone_experience_candidates';
-- Expected: 1 row

### Rollback
DROP TABLE IF EXISTS pipeline.phone_experience_candidates CASCADE;
```

---

**Append Migration 16 block:**

```markdown
## Migration 16 — pipeline.experience_aggregation_runs: Stage 2 audit table

### Why
Audit trail for Stage 2 LLM aggregation calls. One row per time Stage 2 runs for
a phone. Tracks model used, input/output counts, new vs reused transcript counts.
Linked from phone_experiences.aggregation_run_id so each final experience is
traceable back to the aggregation run that produced it.

### SQL (already applied 2026-05-03)
CREATE TABLE pipeline.experience_aggregation_runs (
    aggregation_run_id SERIAL PRIMARY KEY,
    url_registry_id INTEGER NOT NULL REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    model_used TEXT NOT NULL,
    schema_version TEXT NOT NULL DEFAULT 'v2',
    total_candidates_input INTEGER NOT NULL DEFAULT 0,
    transcripts_input INTEGER NOT NULL DEFAULT 0,
    new_transcripts_count INTEGER NOT NULL DEFAULT 0,
    reused_transcripts_count INTEGER NOT NULL DEFAULT 0,
    total_experiences_output INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
    error_message TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    CONSTRAINT chk_agg_run_counts CHECK (
        total_candidates_input>=0 AND transcripts_input>=0 AND total_experiences_output>=0)
);
CREATE INDEX idx_agg_runs_url ON pipeline.experience_aggregation_runs (url_registry_id);
CREATE INDEX idx_agg_runs_status ON pipeline.experience_aggregation_runs (status);

### Verification
SELECT table_name FROM information_schema.tables
WHERE table_schema='pipeline' AND table_name='experience_aggregation_runs';
-- Expected: 1 row

### Rollback
DROP TABLE IF EXISTS pipeline.experience_aggregation_runs CASCADE;
```

---

**Append Migration 17 block:**

```markdown
## Migration 17 — pipeline.phone_experiences: Two-stage model columns

### Why
Three schema changes to support the two-stage pipeline:
1. exp_run_id made nullable: Stage 2-produced rows set this to NULL and use
   aggregation_run_id instead. Legacy rows (pre-two-stage) still have exp_run_id set.
2. aggregation_run_id added: FK to experience_aggregation_runs. Set for all
   Stage 2-produced rows. NULL for legacy rows.
3. source_transcript_count added: how many Stage 1 candidates were merged into
   this experience by Stage 2. Consensus signal — higher = stronger agreement
   across reviewers. Used downstream for recommendation weighting.

### SQL (already applied 2026-05-03)
ALTER TABLE pipeline.phone_experiences ALTER COLUMN exp_run_id DROP NOT NULL;
ALTER TABLE pipeline.phone_experiences DROP CONSTRAINT IF EXISTS phone_experiences_exp_run_id_fkey;
ALTER TABLE pipeline.phone_experiences ADD CONSTRAINT phone_experiences_exp_run_id_fkey
    FOREIGN KEY (exp_run_id) REFERENCES pipeline.experience_extraction_runs(exp_run_id) ON DELETE SET NULL;
ALTER TABLE pipeline.phone_experiences ADD COLUMN IF NOT EXISTS aggregation_run_id INTEGER
    REFERENCES pipeline.experience_aggregation_runs(aggregation_run_id) ON DELETE SET NULL;
ALTER TABLE pipeline.phone_experiences ADD COLUMN IF NOT EXISTS source_transcript_count INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_exp_aggregation_run ON pipeline.phone_experiences (aggregation_run_id) WHERE aggregation_run_id IS NOT NULL;

### Verification
SELECT column_name, is_nullable FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='phone_experiences'
  AND column_name IN ('exp_run_id','aggregation_run_id','source_transcript_count');
-- Expected: 3 rows; exp_run_id is_nullable=YES

### Rollback
ALTER TABLE pipeline.phone_experiences ALTER COLUMN exp_run_id SET NOT NULL;
ALTER TABLE pipeline.phone_experiences DROP COLUMN IF EXISTS aggregation_run_id;
ALTER TABLE pipeline.phone_experiences DROP COLUMN IF EXISTS source_transcript_count;
```

---

**Append Migration 18 block:**

```markdown
## Migration 18 — pipeline.youtube_video_url_registry: Add video_type column

### Why
The youtube_llm_filter Stage 2 prompt now classifies videos as dedicated_review,
comparison, or group_review. This is stored here and used by fetch_sources_for_run_phone
to exclude comparison and group_review videos from Run B Stage 1 extraction.
Prevents competitor-referencing observations from entering the candidate table.

### SQL (already applied 2026-05-03)
ALTER TABLE pipeline.youtube_video_url_registry
    ADD COLUMN IF NOT EXISTS video_type TEXT
        CHECK (video_type IN ('dedicated_review','comparison','group_review','unknown'))
        DEFAULT 'unknown';

COMMENT ON COLUMN pipeline.youtube_video_url_registry.video_type IS
'Classified by Stage 2 LLM filter. dedicated_review = single-phone only.
comparison = head-to-head with one other phone. group_review = 3+ phones.
unknown = not yet classified (default for all pre-migration rows).
Run B Stage 1 excludes comparison and group_review via not_.in_ filter.';

### Backward compatibility
All existing rows get video_type=''unknown'' (the DEFAULT).
The not_.in_ filter excludes only ''comparison'' and ''group_review''.
''unknown'' rows are NOT excluded, so all existing transcripts continue to work.

### Verification
SELECT column_name FROM information_schema.columns
WHERE table_schema='pipeline' AND table_name='youtube_video_url_registry'
  AND column_name='video_type';
-- Expected: 1 row

### Rollback
ALTER TABLE pipeline.youtube_video_url_registry DROP COLUMN IF EXISTS video_type;
```

---

## DO NOT TOUCH

Must not be modified in this phase:

- `app/services/commit_orchestrator.py`
- `app/services/normalizer.py`
- `app/services/gap_analyzer.py`
- `app/services/enrichment_orchestrator.py`
- `app/services/inference_engine.py`
- `app/services/extraction_run_a.py`
- `app/services/ecd_generator.py`
- `app/api/approval.py`
- `app/api/inference.py`
- `app/config/extraction_examples_run_b_v1.py` — untouched, stays as-is
- `app/config/field_mapping.py`
- `Database_migration.md` migrations 1–13 — append only, never modify

---

## IMPLEMENTATION ORDER (follow exactly)

1. Run the pre-flight DB verification SQL above — confirm all 7 checks return 1
2. **L8.1 Fix A** — Update `_EXAMPLES_MODULE_MAP_B`, `_DEFAULT_SCHEMA_VERSION_B`, and `_load_run_b_examples` in `extraction_run_b.py`
3. **L8.1 Fix B** — Append Migration 14 block to `Database_migration.md`
4. **L8.2 Phase 1** — Add 6 new functions to `extraction_repository.py` + add video_type filter to `fetch_sources_for_run_phone`
5. **L8.2 Phase 2** — Replace `EXPERIENCE_SYSTEM_PROMPT` in `extraction_run_b.py`
6. **L8.2 Phase 3** — Add `AggregatedExperienceItem`, `RunBStage2Schema`, `_STAGE2_TIMEOUT_SECONDS`, `_STAGE2_MAX_INPUT_CANDIDATES`, `_STAGE2_SYSTEM_PROMPT`, and `_run_stage2_aggregation()` to `extraction_run_b.py`
7. **L8.2 Phase 4** — Rename `_run_single_transcript` → `_run_single_transcript_stage1` and replace its body in `extraction_run_b.py`
8. **L8.2 Phase 5** — Replace `run_experience_extraction_batch()` in `extraction_run_b.py`
9. **L8.2 Phase 6** — Create `app/config/extraction_examples_run_b_v2_stage1.py`
10. **L8.2 Phase 7** — Update `RunBResult`, `trigger_run_b`, and `trigger_run_all` in `extraction.py`
11. **L8.2 Phase 8** — Update `_SYSTEM_PROMPT` and result parsing in `youtube_llm_filter.py`; add `video_type` to upsert in `youtube_search_orchestrator.py`
12. **L8.2 Phase 9** — Append Migrations 15–18 blocks to `Database_migration.md`

---

## VERIFICATION CHECKLIST

Run after all phases complete:

### DB
```sql
-- All migrations present
SELECT
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='youtube_channels' AND column_name='channel_reliability_score') AS m14,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='pipeline'
    AND table_name='phone_experience_candidates') AS m15,
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='pipeline'
    AND table_name='experience_aggregation_runs') AS m16,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='phone_experiences' AND column_name='aggregation_run_id') AS m17a,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='phone_experiences' AND column_name='source_transcript_count') AS m17b,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='phone_experiences' AND column_name='exp_run_id'
    AND is_nullable='YES') AS m17c,
  (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='pipeline'
    AND table_name='youtube_video_url_registry' AND column_name='video_type') AS m18;
-- Expected: all 7 values = 1
```

### Code
1. `extraction_run_b.py`: `_EXAMPLES_MODULE_MAP_B` has both `'v1'` and `'v2'` keys. `_DEFAULT_SCHEMA_VERSION_B = "v2"`. No WARNING logged about v2 fallback.
2. `extraction_run_b.py`: `EXPERIENCE_SYSTEM_PROMPT` contains "RULE 1 — NO SPEC FACTS", "RULE 2 — NO COMPARISONS", "HARD MAXIMUM: 15".
3. `extraction_run_b.py`: `AggregatedExperienceItem`, `RunBStage2Schema` Pydantic models exist after `RunBExtractionSchema`.
4. `extraction_run_b.py`: `_STAGE2_SYSTEM_PROMPT`, `_STAGE2_TIMEOUT_SECONDS`, `_STAGE2_MAX_INPUT_CANDIDATES` are module-level constants.
5. `extraction_run_b.py`: `_run_stage2_aggregation()` function exists. `_run_single_transcript_stage1()` exists. Old `_run_single_transcript` is REMOVED.
6. `extraction_run_b.py`: `run_experience_extraction_batch()` returns `dict`, not `list`. No `for r in run_b_raw` anywhere in this function.
7. `extraction_repository.py`: All 6 new functions exist. `fetch_sources_for_run_phone` video query has `.not_.in_("video_type", ["comparison", "group_review"])`.
8. `extraction_examples_run_b_v2_stage1.py` exists in `app/config/` with `RUN_B_STAGE1_EXAMPLES` containing 2 examples.
9. `youtube_llm_filter.py`: `_SYSTEM_PROMPT` contains `"video_type"` field and "VIDEO TYPE RULES". Result parsing extracts `video_type` as a string.
10. `youtube_search_orchestrator.py`: `video_type` field is included in the `youtube_video_url_registry` upsert payload.
11. `extraction.py`: `RunBResult` has `aggregation_run_id` field. Both `trigger_run_b` and `trigger_run_all` process `run_b_raw` as a dict using `.get()`.
12. `Database_migration.md`: Migrations 14–18 appended after Migration 13. Migrations 1–13 unchanged.
