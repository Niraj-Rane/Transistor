# Transistor — Embedding Pipeline
## Development Roadmap

**Version:** 1.0
**Module:** Admin Backend — Embedding Pipeline (post Run C, pre user-side retrieval)
**Type:** AI Agent Implementation Roadmap
**Depends on (read before starting):**
- `EMBEDDING_PIPELINE_SYSTEM_DESIGN.md` — architecture, gating discipline, document structure, all invariants
- `Embeddings_schema_SQL_queries.md` — authoritative DDL for the `embeddings` schema (all CREATE/GRANT statements, indexes, RPC, operational queries). Cited heavily in EM0; referenced throughout.
- `RECOMMENDATION_ENGINE_SYSTEM_DESIGN.md` — for how the user backend consumes `embeddings.phone_embeddings`
- `Pipeline_schema_SQL_queries.md` — for `phone_experiences`, `inference_entries`, `inferred_specs` (the tables the pipeline READS from)
- `Mobile_schema_SQL_queries.md` — for the `[SPECS]` tail reads
**Last updated:** May 2026

---

## HOW TO USE THIS DOCUMENT

This document is written for an AI coding agent (Antigravity) implementing the
embedding pipeline from scratch. Each phase is self-contained. Complete phases
in order. Do not start a phase until the previous phase passes its verification
checklist. Build one task at a time.

**Reading order before any implementation:**
1. `EMBEDDING_PIPELINE_SYSTEM_DESIGN.md` (required — architecture and the 10 invariants)
2. The two existing schema files (required — every table column before writing any query)
3. This document (implementation tasks, phase by phase)

**This is an extension of the existing admin backend.** No new top-level
folder. The pipeline lives at
`raw_pipeline_dev/admin_backend/app/services/embedding_pipeline.py` and uses
existing infrastructure (`gemini_client.py`, `supabase_client.py`,
`commit_orchestrator.py`).

---

## Global Implementation Rules

Apply to every phase without exception:

1. **Layered architecture is strict.** Service layer calls repository layer.
   Repository layer calls `get_client()`. No DB calls in services. (Same
   discipline as Run C and the rest of the admin backend.)
2. **All synchronous DB calls are wrapped in `asyncio.to_thread()`** in the
   service layer. Never block the FastAPI event loop.
3. **Schema prefix always required.** `.schema("embeddings")` for the new
   schema, `.schema("pipeline")` for Run B/Run C reads, `.schema("mobile_specs")`
   for spec reads. The pipeline writes only to `embeddings.*`.
4. **The Gemini wrapper handles retry/error/JSON.** Add ONE new entry point
   for embeddings (`call_gemini_embedding`) in `gemini_client.py`; do not
   add retry logic to the pipeline itself.
5. **The embedding model is the only Gemini call.** No reasoning calls, no
   classifier calls, no "summarization", no "dedup" between Run C and
   embedding. (Invariant 3.)
6. **L2-normalize every vector before storage.** A helper in the pipeline,
   called immediately after the API returns. (Invariant 4.)
7. **No gating logic in the embedding pipeline.** Read
   `inference_entries WHERE emitted_to_embedding = TRUE` — Run C already
   handled the Run B / Run C gating. (Invariant 2.)
8. **`phone_experiences` read filter is mandatory:** every query MUST include
   `is_suppressed=FALSE AND is_superseded=FALSE AND confidence>=0.75`.
9. **Migrations:** Do NOT apply any migration without informing Sanket first.
   List the exact SQL, wait for confirmation, then apply.
10. **The trigger model is hybrid.** First embed auto-fires from
    `run_c_engine`; re-embeds go through `embeddings.embedding_queue`.
    (Invariant 7.)
11. **Content-hash short-circuit before every API call.** Same document =
    same hash = no embedding API call. Audit row written with
    `status='skipped_unchanged'`.
12. **Fire-and-forget contract.** The embedding pipeline never raises into
    the calling Run C or commit orchestrator. All errors are caught, logged,
    and audited.

---

## PHASE EM0 — Schema Migration and Foundations

Goal: the `embeddings` schema exists in the live DB with all three tables, the
`vector` extension is installed, grants are in place.

**The authoritative source for all DDL is `Embeddings_schema_SQL_queries.md`.**
This roadmap does not duplicate the SQL — it references the relevant section
of that file. If a statement here disagrees with the schema file, the schema
file wins (it is what gets applied).

**Migrations (inform Sanket, then apply):**
- `Embeddings_schema_SQL_queries.md` §1 — install pgvector + create schema.
- `Embeddings_schema_SQL_queries.md` §2 — create the three tables
  (`phone_embeddings`, `embedding_runs`, `embedding_queue`) and their indexes.
- `Embeddings_schema_SQL_queries.md` §3 — grants to `admin_backend` and
  `user_backend_rw` (and the verify + negative-test queries in §3.3 and §3.4).
- Optional: `Embeddings_schema_SQL_queries.md` §6 — the RPC function for the
  user-backend KNN query. This can be deferred until the recommendation
  engine's `embeddings_repository.py` is built, but applying it now keeps the
  embeddings layer self-contained.

Confirm the exact statements with Sanket before applying. Apply sections in
order (§1 → §2 → §3 → §6).

### Task EM0.1 — Apply the migration

Run §1, §2, §3 (and optionally §6) from `Embeddings_schema_SQL_queries.md`
against the live DB. After applying, verify with the queries in §3.3 and §3.4
of that file, plus:
- `\dx vector` shows installed.
- `\dt embeddings.*` shows the three tables.
- A test query as `user_backend_rw` against `embeddings.phone_embeddings`
  succeeds.
- A test write attempt as `user_backend_rw` against
  `embeddings.embedding_runs` **fails** (role proof — §3.4 covers this
  explicitly).

### Task EM0.2 — Record the migration in the schema file's change log

Append a row to `Embeddings_schema_SQL_queries.md` §8 (change log) with
date, author, and a one-line summary of what was applied. This is the
canonical record — no other file needs editing for the migration.

**Downstream doc updates** (track these separately; they are not migrations):
- `RECOMMENDATION_ENGINE_SYSTEM_DESIGN.md` §12 currently says
  `pipeline.phone_embeddings`. Change to `embeddings.phone_embeddings`.
- `RECOMMENDATION_ENGINE_SYSTEM_DESIGN.md` §6 schema list currently mentions
  two schemas (`mobile_specs`, `pipeline`) plus the new `user` schema. Add
  `embeddings` to the list with the read-only-on-phone_embeddings note.
- `RECOMMENDATION_ENGINE_SYSTEM_DESIGN.md` §12 also mentions HNSW and
  `text-embedding-004`. Change to `ivfflat` (the index pgvector actually
  builds for us) and `gemini-embedding-001`.
- `RECOMMENDATION_ENGINE_DEV_ROADMAP.md` Task U0.3 / U4 references to
  pgvector and the embeddings table should be re-scoped against the new
  `embeddings` schema.

### Task EM0.3 — Constants

File: `app/core/constants.py` (or a new `embedding_constants.py`)

Add:
```python
EMBEDDING_MODEL              = "gemini-embedding-001"
EMBEDDING_DIM                = 768
EMBEDDING_TOKEN_BUDGET_TARGET = 1900
EMBEDDING_TOKEN_HARD_CEILING  = 2048
RUN_B_CONFIDENCE_FLOOR        = 0.75
QUEUE_CLAIM_TIMEOUT_SECONDS   = 600   # stale-claim reaper threshold
```

**Verification checklist EM0**
- [ ] `vector` extension installed and visible in `pg_extension`.
- [ ] All three tables exist with the exact column types and constraints from
      `Embeddings_schema_SQL_queries.md` §2.
- [ ] `ivfflat` index exists on `phone_embeddings.embedding`.
- [ ] Partial unique index `embedding_queue_active_per_model` exists.
- [ ] Grants verified per §3.3 (`user_backend_rw` sees `phone_embeddings`
      only; `admin_backend` sees all three tables).
- [ ] Negative tests in §3.4 all FAIL as expected.
- [ ] Constants are present and importable.
- [ ] Change log row appended to `Embeddings_schema_SQL_queries.md` §8.

## PHASE EM1 — Gemini Embedding Wrapper

Goal: one new entry point in `gemini_client.py` that does the embedding call
with retry, model, normalization-ready output. Nothing else in the pipeline
calls the Gemini SDK directly.

**Migrations:** none.

### Task EM1.1 — Add `call_gemini_embedding`

File: `app/services/gemini_client.py`

Add a new async function next to the existing `call_gemini_json` /
`call_gemini_text` wrappers:

```python
async def call_gemini_embedding(
    text: str,
    *,
    task_type: str = "RETRIEVAL_DOCUMENT",
    output_dimensionality: int = 768,
    max_retries: int = 3,
) -> list[float]:
    """
    Single embedding call to gemini-embedding-001.

    task_type: 'RETRIEVAL_DOCUMENT' (default, used at index time) or
               'RETRIEVAL_QUERY' (used by user backend for buyer query).
    output_dimensionality: 768 (Matryoshka truncation from native 3072).

    Returns the raw float vector. Caller MUST L2-normalize before storage —
    gemini-embedding-001 does NOT auto-normalize truncated dimensions.

    Uses the existing retry/backoff and error-classification helpers in this
    module — does not duplicate them.
    """
```

Implementation notes:
- Use the same `genai.Client` already used by `call_gemini_json`.
- Call `client.aio.models.embed_content(model='models/gemini-embedding-001', contents=text, config={'task_type': task_type, 'output_dimensionality': output_dimensionality})`.
- Return `response.embeddings[0].values`.
- Wrap in the same `_retry_with_backoff` helper used by the other wrappers.

### Task EM1.2 — Normalization helper

File: `app/services/embedding_pipeline.py` (new — first task creates the file)

```python
def l2_normalize(vec: list[float] | np.ndarray) -> list[float]:
    """L2-normalize a vector. Returns a list[float] (json-serializable).
    Raises ValueError if the input norm is 0 (degenerate vector)."""
    arr = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm == 0.0:
        raise ValueError("l2_normalize: zero-norm vector")
    return (arr / norm).tolist()
```

Lives in the pipeline, not the wrapper — keeps the wrapper provider-agnostic.

### Task EM1.3 — Smoke test

A throwaway test script that calls `call_gemini_embedding("hello world")`,
prints the first 5 dimensions, asserts `len(vec) == 768`, runs the
normalization, asserts `abs(np.linalg.norm(normalized) - 1.0) < 1e-5`.

**Verification checklist EM1**
- [ ] `call_gemini_embedding` returns a 768-length list of floats.
- [ ] `l2_normalize` returns a unit-norm vector.
- [ ] A zero-norm input raises `ValueError`.
- [ ] Retry/backoff works (verify by temporarily breaking the API key —
      the wrapper should retry then fail cleanly).

---

## PHASE EM2 — Repository Layer

Goal: thin repository functions that own all DB access for the pipeline. No
business logic.

**Migrations:** none.

### Task EM2.1 — Embeddings repository

File: `app/repositories/embeddings_repository.py`

```python
async def get_phone_embedding_row(model_id: int) -> dict | None: ...
    # SELECT * FROM embeddings.phone_embeddings WHERE model_id = ?

async def upsert_phone_embedding(payload: dict) -> None: ...
    # ON CONFLICT (model_id) DO UPDATE SET ...

async def insert_embedding_run(payload: dict) -> int: ...
    # returns embedding_run_id

async def update_embedding_run(embedding_run_id: int, patch: dict) -> None: ...

async def enqueue_reembed(model_id: int, url_registry_id: int | None,
                          reason: str) -> int | None: ...
    # INSERT; on UNIQUE-constraint conflict (already pending/claimed),
    # log and return None.

async def claim_next_queue_row(worker_id: str | None = None) -> dict | None: ...
    # SELECT ... FOR UPDATE SKIP LOCKED ... LIMIT 1
    # then UPDATE status='claimed', claimed_at=now(), claimed_by=worker_id
    # Returns the row, or None if queue is empty.

async def mark_queue_row_done(queue_id: int) -> None: ...
async def mark_queue_row_failed(queue_id: int, error_message: str) -> None: ...

async def release_stale_claims(timeout_seconds: int) -> int: ...
    # UPDATE rows where status='claimed' AND claimed_at < now() - interval
    # → status='pending', claimed_at=NULL.
    # Returns the count of released rows.
```

### Task EM2.2 — Run B / Run C / spec reads

These join `pipeline.*` and `mobile_specs.*`. Where existing repository
helpers cover this (e.g. fetch a phone's specs for the admin UI), reuse them.
Where new, add thin functions to the existing `extraction_repository.py` or
a new `embedding_inputs_repository.py`:

```python
async def fetch_run_b_for_embedding(model_id: int) -> list[dict]: ...
    # IMPORTANT — phone_experiences has NO model_id column.
    # Join path (verified against live DB):
    #   pipeline.phone_experiences pe
    #   JOIN pipeline.db_commit_runs dcr
    #        ON  dcr.url_registry_id = pe.url_registry_id
    #        AND dcr.model_id        = $model_id
    #        AND dcr.status          = 'completed'
    #   JOIN pipeline.lookup_experience_categories lec
    #        ON  lec.category_id = pe.category_id
    #   WHERE pe.is_suppressed  = FALSE
    #     AND pe.is_superseded  = FALSE
    #     AND pe.confidence    >= 0.75
    #   ORDER BY lec.category_name, pe.confidence DESC
    #
    # Returns: [{experience_text, sentiment, confidence, category_name,
    #            source_transcript_count, experience_id}]

async def fetch_run_c_for_embedding(model_id: int) -> list[dict]: ...
    # inference_entries has model_id directly — simple query.
    # pipeline.inference_entries
    #   WHERE model_id            = $model_id
    #     AND emitted_to_embedding = TRUE
    #   ORDER BY rule_key
    #
    # Returns: [{inference_text, sentiment, rule_key, defers_to_runb_category,
    #            conflict_flag, id}]

async def fetch_spec_summary_inputs(model_id: int) -> dict: ...
    # Pulls the columns needed for the [SPECS] tail:
    #   brand_name, model_name, chipset_name, ram_gb_options,
    #   storage_gb_options, battery_capacity, charging_power,
    #   primary_camera_mp, primary_camera_aperture, panel_class,
    #   display_size_inch, refresh_rate, 5G presence
```

**Verification checklist EM2**
- [ ] Every repository function uses `.schema(...)` correctly.
- [ ] Every function is async and wraps DB calls with `asyncio.to_thread`.
- [ ] `enqueue_reembed` correctly returns `None` (not an exception) when the
      phone already has an active queue row.
- [ ] `claim_next_queue_row` is atomic under concurrent workers (`FOR UPDATE
      SKIP LOCKED`).

---

## PHASE EM3 — Document Assembler

Goal: the deterministic function that produces the embedding document. This
is the most critical function in the pipeline. No LLM. No API calls. Pure
data assembly.

**Migrations:** none.

### Task EM3.1 — Section taxonomy

File: `app/services/embedding_pipeline.py`

Define a fixed section order, matching Run B's category taxonomy plus
Run C narrative categories:

```python
_SECTION_ORDER = [
    "Battery Life", "Camera", "Display", "Performance",
    "Gaming", "Thermal", "Software", "Audio",
    "Connectivity", "Charging Speed", "Build Quality",
    "Durability", "Haptics", "Call Quality", "In the Box",
    "Overall",
]

# Maps Run C rule_key → section header label
_RUNC_RULE_TO_SECTION = {
    "jio_5g_compatibility":     "Connectivity",
    "airtel_5g_compatibility":  "Connectivity",
    "vi_5g_compatibility":      "Connectivity",
    "bsnl_5g_compatibility":    "Connectivity",
    "india_4g_band_coverage":   "Connectivity",
    "sim_connectivity_profile": "Connectivity",
    "charger_in_box":           "Charging Speed",
    # ... extend as Run C rules accumulate
}
```

Run C narrative entries appear in their section with the `— INFERENCE` suffix.

### Task EM3.2 — `assemble_embedding_document`

```python
@dataclass
class AssembledDocument:
    text: str
    hash: str
    char_length: int
    token_estimate: int
    run_b_count: int
    run_c_count: int
    trimmed_count: int
    sections: dict[str, list[int]]   # {section: [experience_id/entry_id]}

async def assemble_embedding_document(
    model_id: int,
    url_registry_id: int,
) -> AssembledDocument:
    """
    Deterministic assembly. No LLM.

    Steps:
      1. Fetch Run B entries via fetch_run_b_for_embedding.
      2. Fetch Run C narrative entries via fetch_run_c_for_embedding.
      3. Fetch spec summary inputs via fetch_spec_summary_inputs.
      4. Group Run B by category; sort within category by confidence desc.
      5. Group Run C by section using _RUNC_RULE_TO_SECTION.
      6. Render document sections in _SECTION_ORDER. Skip empty sections.
      7. Append the [SPECS] tail using the deterministic template.
      8. Estimate tokens. If > EMBEDDING_TOKEN_BUDGET_TARGET, run trim algorithm.
      9. Compute sha256 of the final text.
      10. Return AssembledDocument.
    """
```

### Task EM3.3 — `[SPECS]` tail template

```python
def _render_spec_tail(spec_inputs: dict) -> str:
    """
    Deterministic 4–6 sentence summary, NOT a spec dump.

    Example:
      "Motorola Edge 50 Fusion. Snapdragon 7s Gen 2 chipset with 8/12 GB RAM
       and 128/256 GB storage. 5000 mAh battery with 68W charging. 50 MP main
       camera at f/1.8 with OIS. 6.7-inch pOLED display at 144Hz. Supports
       5G across major Indian carriers."
    """
```

Built from `spec_inputs` with `.get()` defaults; never fails on missing fields,
just elides the relevant sentence.

### Task EM3.4 — Trim algorithm

Implement the four-step trim from System Design §4:
1. Drop `confidence < 0.75` Run B entries.
2. Drop single-source Run B entries before multi-source.
3. Drop lowest-confidence remaining entries one at a time, longest category
   first.
4. Never trim the `[SPECS]` tail.

Token estimate: use a simple heuristic (chars / 4) for the initial budget
check. A tiktoken-style precise count is over-engineering — the embedding
model truncates at its window, the heuristic is good enough to stay clear.

### Task EM3.5 — Hashing

```python
def _hash_document(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
```

**Verification checklist EM3**
- [ ] Assembling the same `model_id` twice produces identical text + identical
      hash (determinism).
- [ ] An empty `[CAMERA]` section is omitted entirely (no blank header).
- [ ] The `[SPECS]` tail is always present.
- [ ] Run C entries with `defers_to_runb_category` pointing to a category that
      Run B does cover are **never** in the document (Run C already gated them
      via `emitted_to_embedding`).
- [ ] On a synthetic over-budget input, the trim algorithm reduces the doc
      below the target, increments `trimmed_count`, and leaves `[SPECS]` intact.
- [ ] Run on the Motorola Edge 50 Fusion (post Stage 2 cleanup): the assembled
      document reads cleanly, ~1500–1900 tokens, recognisable sections.

---

## PHASE EM4 — Pipeline Orchestrator (Single-Phone Path)

Goal: the end-to-end function that takes one `model_id`, assembles, checks the
hash, embeds, normalizes, upserts, audits. The single source of truth for
"embed this phone."

**Migrations:** none.

### Task EM4.1 — `run_embedding_for_model`

File: `app/services/embedding_pipeline.py`

```python
async def run_embedding_for_model(
    model_id: int,
    url_registry_id: int | None,
    triggered_by: str,
) -> dict:
    """
    End-to-end pipeline for one phone. Idempotent. Safe to call multiple
    times — the content-hash short-circuit prevents wasted API calls.

    triggered_by: 'first_embed' | 'run_b_updated' | 'run_c_updated'
                | 'manual' | 'model_change'

    Returns:
      { "status": str,             # completed | skipped_unchanged | skipped_no_signal | failed
        "model_id": int,
        "embedding_run_id": int,
        "new_document_hash": str | None,
        "error_message": str | None }

    Never raises. All exceptions are caught, logged, audited.
    """
```

Implementation sequence:

```python
# 1. Open audit row (status='running')
embedding_run_id = await insert_embedding_run({
    "model_id": model_id, "url_registry_id": url_registry_id,
    "triggered_by": triggered_by, "status": "running",
})

try:
    # 2. Assemble document
    doc = await assemble_embedding_document(model_id, url_registry_id)

    # 3. Empty-document guard
    if doc.run_b_count == 0 and doc.run_c_count == 0:
        await update_embedding_run(embedding_run_id, {
            "status": "skipped_no_signal",
            "new_run_b_count": 0, "new_run_c_count": 0,
            "finished_at": now(),
        })
        return { "status": "skipped_no_signal", ... }

    # 4. Hash short-circuit
    prior = await get_phone_embedding_row(model_id)
    if prior and prior["document_hash"] == doc.hash:
        await update_embedding_run(embedding_run_id, {
            "status": "skipped_unchanged",
            "prior_document_hash": prior["document_hash"],
            "new_document_hash":   doc.hash,
            "new_run_b_count": doc.run_b_count,
            "new_run_c_count": doc.run_c_count,
            "finished_at": now(),
        })
        return { "status": "skipped_unchanged", ... }

    # 5. Embed
    raw_vec = await call_gemini_embedding(
        doc.text, task_type="RETRIEVAL_DOCUMENT", output_dimensionality=768,
    )
    if len(raw_vec) != 768:
        raise RuntimeError(f"dimension mismatch: got {len(raw_vec)}, expected 768")

    # 6. Normalize
    vec = l2_normalize(raw_vec)

    # 7. Upsert phone_embeddings
    await upsert_phone_embedding({
        "model_id": model_id,
        "embedding": vec,
        "embedding_model": EMBEDDING_MODEL,
        "embedding_dim": EMBEDDING_DIM,
        "document_text": doc.text,
        "document_hash": doc.hash,
        "document_char_length": doc.char_length,
        "document_token_estimate": doc.token_estimate,
        "run_b_count": doc.run_b_count,
        "run_c_count": doc.run_c_count,
        "trimmed_entry_count": doc.trimmed_count,
        "embedded_at": now(),
    })

    # 8. Close audit row
    await update_embedding_run(embedding_run_id, {
        "status": "completed",
        "prior_document_hash": prior["document_hash"] if prior else None,
        "new_document_hash":   doc.hash,
        "prior_run_b_count":   prior["run_b_count"] if prior else None,
        "new_run_b_count":     doc.run_b_count,
        "prior_run_c_count":   prior["run_c_count"] if prior else None,
        "new_run_c_count":     doc.run_c_count,
        "trimmed_entry_count": doc.trimmed_count,
        "embedding_model":     EMBEDDING_MODEL,
        "embedding_dim":       EMBEDDING_DIM,
        "finished_at":         now(),
    })

    return { "status": "completed", "embedding_run_id": embedding_run_id,
             "new_document_hash": doc.hash, ... }

except Exception as exc:
    logger.error("run_embedding_for_model: FAILED model_id=%d: %s", model_id, exc, exc_info=True)
    await update_embedding_run(embedding_run_id, {
        "status": "failed",
        "error_message": str(exc)[:1000],
        "finished_at": now(),
    })
    return { "status": "failed", "embedding_run_id": embedding_run_id,
             "error_message": str(exc), ... }
```

### Task EM4.2 — Fire-and-forget wrapper

```python
async def run_embedding_safely(
    model_id: int, url_registry_id: int | None, triggered_by: str,
) -> None:
    """For asyncio.create_task. Catches everything, logs nothing into the caller."""
    try:
        await run_embedding_for_model(model_id, url_registry_id, triggered_by)
    except Exception as exc:
        logger.error(
            "run_embedding_safely: UNHANDLED model_id=%d: %s",
            model_id, exc, exc_info=True,
        )
```

**Verification checklist EM4**
- [ ] Calling `run_embedding_for_model` on a phone with no `phone_embeddings`
      row produces a `completed` row with a 768-dim vector.
- [ ] Calling it a second time on the same unchanged data returns
      `skipped_unchanged` and writes an audit row but makes no API call.
- [ ] Forcing a document change (e.g. add a Run B entry) and re-calling
      produces a fresh embedding with a new hash.
- [ ] A phone with zero Run B + zero Run C returns `skipped_no_signal`.
- [ ] Stored vectors are L2-normalized (verify with a SQL query:
      `SELECT vector_norm(embedding) FROM ...` should return 1.0 ±1e-5).

---

## PHASE EM5 — Trigger Wiring (First Embed Auto-Fire)

Goal: after a successful Run C, the first embed for a phone fires
automatically. Re-embeds enqueue rather than running inline.

**Migrations:** none.

### Task EM5.1 — Add the post-Run-C hook

File: `app/services/run_c_orchestrator.py`

At the end of `run_c_engine`, after the audit row is written and
`success=True`, add (do NOT remove anything from the existing function):

```python
# ── Step 11: Embedding pipeline trigger (fire-and-forget) ─────────────
if success:
    try:
        from app.services.embedding_pipeline import (
            run_embedding_safely, enqueue_or_first_embed,
        )
        await enqueue_or_first_embed(
            model_id=model_id,
            url_registry_id=url_registry_id,
            triggered_by="run_c_updated",
        )
    except Exception as embed_exc:
        # Never raise into the caller; Run C must report its own outcome
        logger.error(
            "run_c: embedding trigger failed model_id=%d: %s",
            model_id, embed_exc,
        )
```

### Task EM5.2 — `enqueue_or_first_embed` decision function

File: `app/services/embedding_pipeline.py`

```python
async def enqueue_or_first_embed(
    model_id: int, url_registry_id: int | None, triggered_by: str,
) -> None:
    """
    Decide whether to fire the pipeline immediately (first embed) or
    enqueue it (re-embed).

    - If no phone_embeddings row exists → fire-and-forget inline
      (asyncio.create_task) with triggered_by='first_embed'.
    - If a row exists → enqueue with the original reason
      ('run_b_updated' | 'run_c_updated' | 'manual' | 'model_change').
    """
    prior = await get_phone_embedding_row(model_id)
    if prior is None:
        asyncio.create_task(
            run_embedding_safely(model_id, url_registry_id, "first_embed")
        )
    else:
        # Map run_c-side reason to queue reason (run_c_updated is fine)
        await enqueue_reembed(model_id, url_registry_id, triggered_by)
```

**Verification checklist EM5**
- [ ] On a freshly committed phone, Run C completes → first embed fires →
      `phone_embeddings` row appears within a few seconds.
- [ ] Re-running Run C on the same phone enqueues a row in
      `embedding_queue` (status='pending') and does NOT call the embedding
      pipeline inline.
- [ ] If the embedding pipeline crashes, Run C still reports
      `success=True` in its own audit row.

---

## PHASE EM6 — Queue Worker

Goal: a long-running asyncio task in the admin backend that drains the
queue. Sequential (one phone at a time) by default.

**Migrations:** none.

### Task EM6.1 — Worker loop

File: `app/services/embedding_queue_worker.py`

```python
async def queue_worker_loop(
    poll_interval_seconds: float = 5.0,
    worker_id: str = "default",
) -> None:
    """
    Long-running loop. On each tick:
      1. Reaper: release_stale_claims(QUEUE_CLAIM_TIMEOUT_SECONDS).
      2. Claim next pending row.
      3. If a row was claimed:
           - run run_embedding_for_model
           - on completion → mark_queue_row_done
           - on failure → mark_queue_row_failed(queue_id, error_message)
      4. If queue empty → sleep poll_interval_seconds, loop.

    Runs sequentially by default — one embed at a time. Concurrent workers
    are safe (claim_next_queue_row uses FOR UPDATE SKIP LOCKED) but the
    default deployment is a single worker.
    """
```

### Task EM6.2 — Wire into `main.py` startup

The worker starts at app boot:

```python
# main.py (admin backend)
@app.on_event("startup")
async def _start_embedding_worker():
    asyncio.create_task(queue_worker_loop(worker_id="admin_backend_default"))
```

(Or behind a feature flag if Sanket prefers explicit enable.)

### Task EM6.3 — Manual enqueue endpoint

File: `app/api/embeddings.py` (new admin router)

```
POST /admin/embeddings/enqueue
Body: { model_id: int, reason: "manual" }
→ { queue_id: int | null, "already_active": bool }

POST /admin/embeddings/enqueue-all-for-model-change
Body: { confirm: true }
→ { enqueued_count: int }
   # Enqueues every model_id in mobile_specs.phones with reason='model_change'.
   # Used for a full catalogue re-embed after upgrading the embedding model.
```

**Verification checklist EM6**
- [ ] Enqueuing a row via `enqueue_reembed` causes the worker to pick it up,
      run the pipeline, and mark it `done` within `poll_interval_seconds`.
- [ ] A failing embed (e.g. model_id with no Run B/Run C) is recorded as
      `failed` with an error message; the queue keeps moving.
- [ ] Killing the admin backend mid-claim leaves a row in `claimed`; on
      restart the reaper releases it within `QUEUE_CLAIM_TIMEOUT_SECONDS`.
- [ ] `POST /admin/embeddings/enqueue-all-for-model-change` enqueues a row
      per phone (or skips phones with an existing active job).

---

## PHASE EM7 — Sutradhar Console Surface (Admin Visibility)

Goal: the admin can see embedding state in the existing review console. Read
the audit + queue + the conflict_flag rows from `inference_entries`. No new
table reads beyond those already granted.

**Migrations:** none.

### Tasks

1. Add an "Embeddings" tab/panel to the Sutradhar console for a phone:
   - Current `phone_embeddings` row: model, hash, run_b_count, run_c_count,
     trimmed_count, embedded_at.
   - Last N `embedding_runs` rows for this phone (most recent first).
   - Any `embedding_queue` row currently `pending` or `claimed`.
   - Run C `inference_entries` for this phone where `conflict_flag = TRUE`
     (deferred to Run B, surfaced for admin review per Invariant 9 / Run C §8).
2. A "Re-embed this phone" button that calls `POST /admin/embeddings/enqueue`
   with `reason='manual'`.
3. A "Re-embed entire catalogue (model change)" button on a settings page,
   gated behind a confirmation modal — calls
   `POST /admin/embeddings/enqueue-all-for-model-change`.

**Verification checklist EM7**
- [ ] The embeddings panel renders for every phone with or without an
      existing embedding.
- [ ] Manual re-embed enqueues a row visible in the panel.
- [ ] Conflict-flag rows are visible and link to the relevant
      `inference_entries` for context.

---

## PHASE EM8 — Smoke Tests and Quality Audit

Goal: confidence that the pipeline produces sensible vectors on real data
before the user backend depends on it.

**Migrations:** none.

### Tasks

1. **First-phone smoke test.** Pick the Motorola Edge 50 Fusion (the
   Run-B-cleanup test phone). Run the full pipeline. Inspect the
   `document_text`. Confirm:
   - Sections are in `_SECTION_ORDER`.
   - Run B sections contain the post-Stage-2 cleaned entries.
   - Run C narrative appears in Connectivity (Jio/Airtel/Vi 5G) — these
     categories Run B does not cover.
   - The `[SPECS]` tail is recognisable, 4–6 sentences.
   - Total document length is within budget; `trimmed_entry_count = 0` on this
     phone.

2. **Determinism test.** Re-run the pipeline on the same phone with no Run B
   or Run C changes. Expect `status='skipped_unchanged'`. No new
   `phone_embeddings` row (just an audit row).

3. **Sanity-check the vector space.** Pick 4–5 phones across price tiers
   (a budget phone, a midrange gamer, a flagship camera phone). Run the
   pipeline on each. Compute pairwise cosine similarities by hand:
   ```sql
   SELECT a.model_id, b.model_id,
          1 - (a.embedding <=> b.embedding) AS sim
   FROM   embeddings.phone_embeddings a, embeddings.phone_embeddings b
   WHERE  a.model_id < b.model_id;
   ```
   Confirm phones in the same tier with similar use cases score higher than
   cross-tier pairs.

4. **Trim test.** Synthesize a phone with 200 Run B experiences (or use a
   flagship with heavy review coverage). Run the pipeline. Confirm
   `trimmed_entry_count > 0` and the document is under the hard ceiling.

5. **Audit invariants vs the live DB.**
   - Every vector has `embedding_dim = 768`.
   - Every vector has L2 norm 1.0 (±1e-5).
   - No row has `emitted_to_embedding = TRUE` appearing as Run B narrative
     in the document for a category Run B already covered.

**Verification checklist EM8**
- [ ] All 5 tasks pass on real data.
- [ ] The 10 System Design invariants hold under audit.
- [ ] A short markdown report of the audit lives next to this roadmap.

---

## Build-Order Summary

| Phase | Deliverable | LLM? | Migration? |
|-------|-------------|------|------------|
| EM0 | `embeddings` schema + extension + grants | no | yes (§1 above) |
| EM1 | `call_gemini_embedding` wrapper + normalize | embed only | no |
| EM2 | Repository layer (read + write + queue) | no | no |
| EM3 | Document assembler (deterministic) | no | no |
| EM4 | `run_embedding_for_model` orchestrator | embed only | no |
| EM5 | Post-Run-C trigger (auto first; enqueue rest) | no | no |
| EM6 | Queue worker + manual enqueue endpoints | no | no |
| EM7 | Sutradhar console visibility panel | no | no |
| EM8 | Smoke tests, quality audit, invariant check | — | no |

**Critical path:** EM0 → EM1 → EM2 → EM3 → EM4 = a working pipeline that can
be triggered manually. EM5 = automatic first embed after Run C. EM6 = the
re-embed lifecycle. EM7 = admin visibility. EM8 = readiness for the user
backend to depend on this data.

Each phase is shippable and testable on its own. After EM4, you can
manually trigger an embedding for any phone and the user backend's
recommendation engine could (in principle) start reading from
`embeddings.phone_embeddings`.

---

## Dependencies (no new packages)

Already in `admin_backend/requirements.txt`:
- `google-genai` — the embedding call uses the existing SDK.
- `numpy` — for L2 normalization.
- `supabase` — DB access via the existing client.

`pgvector` is a Postgres extension — no Python package. The Supabase client
sends raw vector literals (Python lists of floats) and Postgres parses them.
For the user-side KNN query, the recommendation engine roadmap notes the
need for either a Postgres function (RPC) or raw SQL via the Supabase
client's `.rpc()` — same applies if the admin backend ever needs to query
the vector store (it shouldn't; only the user backend does).
