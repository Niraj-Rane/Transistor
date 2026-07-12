# Transistor — Embedding Pipeline System Design

> **Purpose of this document.** This is the canonical reference for how the
> Semantic Embedding Pipeline of Transistor works. It is written for two
> audiences: humans who need to understand the system, and LLMs/agents (Claude,
> Antigravity, ChatGPT) that need accurate context before reasoning about or
> modifying it. It describes the *target architecture* of the pipeline. It is a
> design reference, not an implementation checklist — for build order see
> `EMBEDDING_PIPELINE_DEV_ROADMAP.md`.

---

## 0. Scope and relationship to the rest of Transistor

The Embedding Pipeline is the bridge between Sutradhar (which produces
trustworthy phone data) and the Recommendation Engine (which retrieves phones
by semantic match). It runs **after Run C** in the admin backend, builds one
vector per phone from Run A spec summary + Run B experience + Run C narrative
inference, and stores the result for the user backend to query.

- **Generation** — admin-side. Lives in
  `raw_pipeline_dev/admin_backend/app/services/embedding_pipeline.py`. Fires
  after `run_c_engine` completes successfully. Uses the existing Gemini wrapper
  (`gemini_client.py`).
- **Consumption** — user-side. The user backend's
  `repositories/embeddings_repository.py` reads `embeddings.phone_embeddings`
  through a pgvector cosine KNN query. No shared Python imports between the two
  backends; coupling is database-only (the same discipline as
  `mobile_specs` / `pipeline`).

**Core design philosophy (inherited from Sutradhar and Run C):**
*Deterministic by default; LLMs are used only for language tasks, never for
decisions.* The pipeline has exactly one LLM call: the embedding model itself,
which is not a reasoning call. Document assembly, gating, hashing, queueing,
and the conflict flag are all deterministic Python.

---

## 1. Why one embedding per phone (and not one per chunk)

This is not traditional chunk-level RAG. There is **one embedding per
`model_id`**, derived from one merged document combining all three data
classes Sutradhar produces:

| Source | Role in the document |
|--------|----------------------|
| **Run B experience** (`pipeline.phone_experiences`) | Primary voice — what the phone is actually like to use |
| **Run C narrative inference** (`pipeline.inference_entries`) | Fills categories Run B did not cover (e.g. Jio 5G band coverage, charger-in-box value) |
| **Run A spec summary** (built from `mobile_specs.*`) | A short factual tail (chipset, battery, cameras, display, storage) so the embedding has hard-spec anchors |

Why one vector per phone:
- The retrieval unit is the phone, not the paragraph. A buyer's query
  describes a *phone*, not a feature.
- pgvector's KNN search returns one row at a time. Multiple vectors per phone
  would require fan-out + dedup, which is slower and adds zero precision at
  catalogue sizes under ~10,000.
- Every storage variant of a phone shares the same real-world experience, so
  the same vector serves every variant. The vector is keyed on `model_id`,
  not on `variant_id`.

---

## 2. The Run B / Run C gating discipline (already implemented in Run C)

The "Run B is the senior voice" rule is enforced **inside Run C**, not in the
embedding pipeline. The embedding pipeline only **reads** the result of that
gating. This is a deliberate separation: gating is part of inference, not part
of embedding.

How Run C applies it (verified in `run_c_orchestrator.py`):

1. Each rule handler declares a `defers_to_runb_category` value — the Run B
   category name this inference would conflict with (e.g.
   `battery_endurance` rule defers to `Battery Life`). May be `None` if the
   inference is in territory Run B never covers (e.g. Jio 5G band counting).
2. Run C loads the set of Run B categories present for this phone (from
   `phone_experiences` JOIN `lookup_experience_categories`, filtered
   `is_suppressed=FALSE AND is_superseded=FALSE`).
3. For each rule, Run C sets `emitted_to_embedding` on the
   `inference_entries` row:
   - `conflict_flag = TRUE` → `emitted_to_embedding = FALSE` (Run B wins; the
     conflict is logged for HITL).
   - `defers_to_runb_category IS NULL` → `emitted_to_embedding = TRUE`.
   - `defers_to_runb_category IN runb_categories_present` →
     `emitted_to_embedding = FALSE` (Run B already speaks to this; suppress to
     avoid embedding redundancy).
   - otherwise → `emitted_to_embedding = TRUE`.

**Consequence for the embedding pipeline:** it reads
`inference_entries WHERE emitted_to_embedding = TRUE` and asks no questions.
There is no second gating layer in the embedding pipeline.

The `conflict_flag = TRUE` cases are visible in the Sutradhar console for
admin review; they are deterministic Python comparisons of Run B's sentiment
vs Run C's sentiment in the deferred category. No LLM is involved in
detecting or resolving them.

---

## 3. The embedding document structure

The document is **structured prose** — labelled sections in a fixed order, not
free-form. Labels act as anchors the embedding model can use to associate
content with category. The format is deliberate and matches the section taxonomy
the Stage 2 dedup prompt already enforces in Run B.

```
[BATTERY LIFE]
<merged Run B experiences for this category, in confidence order>

[CAMERA]
<merged Run B experiences for camera aspects>

[DISPLAY]
<merged Run B experiences for display aspects>

[PERFORMANCE / GAMING]
<merged Run B experiences>

[THERMAL]
<merged Run B experiences>

[SOFTWARE]
<merged Run B experiences>

[AUDIO]
<merged Run B experiences>

[CONNECTIVITY — INFERENCE]
<Run C narrative for connectivity (Jio/Airtel/Vi 5G coverage, rural bands, SIM profile)>

[CHARGING — INFERENCE]
<Run C narrative for charger-in-box value if not covered by Run B>

[OVERALL]
<merged Run B experiences for Overall>

[SPECS]
<Run A summary: 4–6 plain-English sentences covering chipset, battery, cameras, display, storage, key connectivity>
```

Three rules govern the document:

1. **Section order is fixed.** Categories appear in the same order for every
   phone so the embedding model sees a consistent shape. Empty sections are
   omitted (do not emit `[CAMERA]\n\n` if no camera entries exist).
2. **Run B entries come first within their category, Run C narrative second.**
   The `— INFERENCE` suffix on a section header marks Run C narrative for
   debugging; it does not change semantic retrieval quality. In practice
   Run C narrative only appears in sections Run B did not cover (because
   `emitted_to_embedding` is gated upstream).
3. **The `[SPECS]` tail is always last.** It is a small, deterministic block
   so the embedding always has hard-spec grounding even when Run B is thin.

The `[SPECS]` summary is built from `mobile_specs.*` reads (chipset name,
battery mAh, primary camera MP and aperture, display panel + size + refresh
rate, storage tier, key India-relevant connectivity). It is a few sentences,
not a spec dump. It is not generated by an LLM — a deterministic template fills
it from columns.

---

## 4. Token budget and trimming policy

The embedding model has a hard token limit (see §6). The document assembler
targets ≤ 1900 tokens with a hard ceiling matching the model's input window
(2048 tokens for `gemini-embedding-001`). This leaves a ~148-token buffer
between the target and the hard limit — enough headroom for the deterministic
[SPECS] tail plus minor over-trimming variance.

**Why trimming matters:** if the document exceeds the model's input window,
the model silently truncates from the end. The `[SPECS]` tail would be lost
first, then `[OVERALL]`, then category sections in reverse order. That is
silent quality loss the pipeline cannot detect after the fact.

**Trim algorithm (deterministic, in this order):**

1. Drop Run B entries with `confidence < 0.75` (already filtered by the
   read query, but defence in depth).
2. If still over budget: drop Run B entries with `source_transcript_count = 1`
   before ones with `source_transcript_count > 1` (single-source observations
   are less corroborated).
3. If still over budget: drop the lowest-confidence remaining entry in each
   category, one at a time, longest category first. Stop when under budget.
4. The `[SPECS]` tail is never trimmed.

A **defensive hard-ceiling guard** runs after the trim algorithm:
if the final assembled document still exceeds `EMBEDDING_TOKEN_HARD_CEILING`
(2048), the assembler logs an error-level alert. This should never fire if
the trim worked correctly, but it is the last detectable signal before the
embedding model silently truncates the input.

Trimming is recorded in the audit row (`trimmed_entry_count`) so the
quality-monitoring queries can flag phones whose embedding represented a
truncated view of available data.

---

## 5. The embedding model

**`gemini-embedding-001`** (Gemini API, GA). Two reasons it is the right model:

- **Task-aligned.** Accepts a `task_type` parameter:
  `RETRIEVAL_DOCUMENT` at index time and `RETRIEVAL_QUERY` at query time.
  Gemini's embedding model is trained so document vectors and query vectors
  share an asymmetric retrieval space — the user backend will use
  `RETRIEVAL_QUERY` for the buyer's query string.
- **Provider continuity.** All Gemini work in Sutradhar already goes through
  `gemini_client.py`. No second SDK, no second billing relationship, no
  second auth boundary.

**Dimensions: 768** via Matryoshka truncation (`output_dimensionality=768`).

The native output is 3072 dimensions, but:
- pgvector's `ivfflat` index has a hard limit of 2000 dimensions — a 3072-dim
  vector cannot be indexed with `ivfflat` at all.
- `gemini-embedding-001` is trained with Matryoshka Representation Learning,
  so the first 768 dimensions are an independently coherent embedding, not a
  lossy compression.
- MTEB benchmark loss from 3072 → 768 is < 0.2 points — imperceptible at
  Transistor's catalogue size.

**Critical implementation note.** `gemini-embedding-001` does NOT
auto-normalize truncated output. Every vector must be L2-normalized in the
pipeline **before** storage:

```python
import numpy as np
vec = np.array(api_response.embeddings[0].values, dtype=np.float32)
vec = vec / np.linalg.norm(vec)
```

Without normalization, cosine similarity returns wrong rankings silently.

Cost is negligible: at $0.00001 per 1k characters, a ~4k-character document
costs ~$0.00004 to embed; the whole catalogue at 1000 phones costs ~$0.04.
Query-side embedding (one short string per recommendation) is even cheaper.

A future upgrade path exists to `gemini-embedding-2` (multimodal, 8k token
window, currently public preview). Switching is a one-line model change plus a
full catalogue re-embed — the architecture supports it without redesign.

---

## 6. Storage — the `embeddings` schema

A new third schema, `embeddings`, sits alongside `mobile_specs` and `pipeline`.
This is intentional: embeddings are neither intermediate pipeline state
(which belongs in `pipeline`) nor user-facing spec data (which belongs in
`mobile_specs`). They are durable derived artifacts owned by their own
pipeline, with a different update cadence than either.

> **DDL source of truth.** All `CREATE`, `GRANT`, `INDEX`, and operational
> SQL for the `embeddings` schema lives in **`Embeddings_schema_SQL_queries.md`**.
> This section is the **conceptual summary** — table purpose, columns at a
> glance, design rationale. Always check the schema file for the exact
> statement that gets applied.

The schema is initialised with:

```sql
CREATE EXTENSION IF NOT EXISTS vector;     -- pgvector 0.8.0
CREATE SCHEMA    IF NOT EXISTS embeddings;
```

### `embeddings.phone_embeddings`
One row per phone model. The user backend reads from this table.

- `model_id` BIGINT PRIMARY KEY, FK → `mobile_specs.phones(model_id)` ON DELETE CASCADE
- `embedding` VECTOR(768) NOT NULL — L2-normalized, cosine ops
- `embedding_model` TEXT NOT NULL DEFAULT 'gemini-embedding-001'
- `embedding_dim` INT NOT NULL DEFAULT 768
- `document_text` TEXT — the assembled document (debug/audit; can be nulled
  in production if storage matters)
- `document_hash` TEXT NOT NULL — SHA-256 of `document_text`; the re-embedding
  trigger uses this
- `document_char_length` INT NOT NULL
- `document_token_estimate` INT — rough token count from a tiktoken
  approximation
- `run_b_count` INT NOT NULL — number of Run B experience entries included
- `run_c_count` INT NOT NULL — number of `emitted_to_embedding=TRUE` Run C
  entries included
- `trimmed_entry_count` INT NOT NULL DEFAULT 0 — entries dropped by the trim
  algorithm
- `embedded_at` TIMESTAMPTZ NOT NULL DEFAULT now()

Index:
```sql
CREATE INDEX phone_embeddings_ivfflat
  ON embeddings.phone_embeddings
  USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 32);
```

`lists = 32` is correct for ~1k phones (`sqrt(1000) ≈ 32`). Re-tune when the
catalogue passes ~10k rows. Query time always sets
`SET LOCAL ivfflat.probes = 10` for good recall/speed balance.

### `embeddings.embedding_runs`
Audit log. One row per embedding-pipeline invocation. The user backend never
reads this.

- `embedding_run_id` BIGSERIAL PRIMARY KEY
- `model_id` BIGINT, `url_registry_id` BIGINT
- `triggered_by` TEXT — `first_embed` | `run_b_updated` | `run_c_updated` |
  `manual` | `model_change`
- `status` TEXT — `running` | `completed` | `failed` | `skipped_unchanged`
- `prior_document_hash` TEXT, `new_document_hash` TEXT
- `prior_run_b_count` INT, `new_run_b_count` INT
- `prior_run_c_count` INT, `new_run_c_count` INT
- `trimmed_entry_count` INT
- `embedding_model` TEXT, `embedding_dim` INT
- `error_message` TEXT
- `started_at` TIMESTAMPTZ DEFAULT now(), `finished_at` TIMESTAMPTZ
- `triggered_run_id` BIGINT — FK to the `inference_runs` row or the queue id

### `embeddings.embedding_queue`
Pending re-embedding jobs. The post–first-embed lifecycle is queue-driven (see
§7).

- `queue_id` BIGSERIAL PRIMARY KEY
- `model_id` BIGINT NOT NULL
- `url_registry_id` BIGINT
- `reason` TEXT — `run_b_updated` | `run_c_updated` | `manual` | `model_change`
- `status` TEXT — `pending` | `claimed` | `done` | `failed`
- `claimed_at` TIMESTAMPTZ, `claimed_by` TEXT (worker id, optional)
- `queued_at` TIMESTAMPTZ DEFAULT now()
- `processed_at` TIMESTAMPTZ
- `error_message` TEXT
- UNIQUE `(model_id, status) WHERE status IN ('pending','claimed')` —
  prevents duplicate active jobs for the same phone.

### Grants (the security boundary)

```sql
-- Admin backend service role: full access on embeddings.*
GRANT USAGE  ON SCHEMA embeddings TO admin_backend;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA embeddings TO admin_backend;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA embeddings TO admin_backend;

-- User backend role: read-only on phone_embeddings ONLY (not the audit/queue)
GRANT USAGE  ON SCHEMA embeddings TO user_backend_rw;
GRANT SELECT ON embeddings.phone_embeddings TO user_backend_rw;
-- explicitly NOT granting embedding_runs / embedding_queue to the user role
```

> **Downstream doc update:** `RECOMMENDATION_ENGINE_SYSTEM_DESIGN.md` currently
> references `pipeline.phone_embeddings`. When this pipeline ships, update that
> reference to `embeddings.phone_embeddings`. The recommendation engine's
> read repository will need this schema name.

---

## 7. The trigger model — hybrid auto + queue

The pipeline must run when something a phone's vector depends on changes. The
trigger model is **hybrid**:

- **First embed → auto fires.** Inside `run_c_engine`, after the audit row is
  written and `success=True`, an `asyncio.create_task()` calls
  `embedding_pipeline.run_embedding_for_model(model_id)`. Fire-and-forget,
  non-blocking. If the phone has no existing `phone_embeddings` row, this is a
  first embed and the pipeline runs unconditionally.

- **Re-embeds → queue-driven.** When Run B is updated (a re-run, new
  transcripts, admin edit) or Run C is updated, the orchestrator enqueues a row
  in `embeddings.embedding_queue` rather than re-embedding inline. A queue
  worker (a long-running asyncio task in the admin backend, or a cron job)
  pulls pending rows, runs the pipeline for each, and updates the queue row to
  `done` or `failed`.

Why hybrid: a first embed has no risk (nothing to overwrite, no version
conflict), so a direct trigger is fine. A re-embed could overwrite a working
vector mid-day during a Run B re-run, so funneling it through a queue lets the
admin see, batch, and (if desired) gate it.

**Content-hash short-circuit.** Whether triggered directly or via the queue,
the pipeline first assembles the document, computes
`new_hash = sha256(document_text)`, and compares it to the stored
`document_hash`:
- Match → `status = 'skipped_unchanged'`, no API call, audit row written,
  return. A minor Run B re-run that produced no document-level change costs
  nothing.
- Mismatch → embed, upsert `phone_embeddings`, write audit row with both
  hashes for traceability.

**Manual triggers** are also supported: an admin can enqueue a phone (or a
batch) via the Sutradhar console with `reason = 'manual'`. The lifecycle is
the same as `run_b_updated` / `run_c_updated`.

**Model-change triggers** (`reason = 'model_change'`) are a special case:
when the embedding model itself changes (e.g. upgrading to
`gemini-embedding-2`), every phone needs re-embedding because old and new
vectors live in incompatible spaces. This is a deliberate catalogue-wide
operation triggered explicitly by an admin, never automatic. The queue handles
it by enqueueing all `model_id` rows at once; the worker drains it.

---

## 8. The end-to-end flow

```
                ┌────────────────────────────┐
                │ Admin commits a phone      │
                │  → commit_orchestrator     │
                └─────────────┬──────────────┘
                              │
                              ▼
                ┌────────────────────────────┐
                │ Run C (run_c_engine)        │
                │  - writes inference_entries │
                │  - sets emitted_to_embedding│
                │    per the gating rule      │
                └─────────────┬──────────────┘
                              │  success
                              ▼
                ┌────────────────────────────┐
                │ First embed?                │
                │  YES → auto-fire pipeline   │
                │  NO  → enqueue (re-embed)   │
                └─────────────┬──────────────┘
                              │
                              ▼
                ┌────────────────────────────┐
                │ embedding_pipeline          │
                │  1. assemble document       │
                │  2. compute hash            │
                │  3. compare to stored hash  │
                │     match → skip (audit)    │
                │     diff  → continue        │
                │  4. trim if over budget     │
                │  5. call gemini-embedding-001│
                │     output_dimensionality=768│
                │     task_type=RETRIEVAL_DOC │
                │  6. L2-normalize vector     │
                │  7. upsert phone_embeddings │
                │  8. write audit row         │
                └─────────────┬──────────────┘
                              │
                              ▼
                ┌────────────────────────────┐
                │ embeddings.phone_embeddings │
                │  ← read by user backend     │
                │    (cosine KNN within hard- │
                │     filtered candidate set) │
                └────────────────────────────┘
```

---

## 9. The document-assembly contract

The document assembler is the most critical function in the pipeline. Its
contract:

```python
async def assemble_embedding_document(
    model_id: int,
    url_registry_id: int,
) -> AssembledDocument:
    """
    Returns an AssembledDocument with:
      - text: str           the final assembled document
      - hash: str           sha256(text)
      - char_length: int
      - token_estimate: int
      - run_b_count: int    number of phone_experiences rows included
      - run_c_count: int    number of inference_entries rows included
      - trimmed_count: int  number of entries dropped by the trim algorithm
      - sections: dict      {section_name: included_entry_ids} for audit
    """
```

Inputs read (all from existing tables — no new joins needed):
- `mobile_specs.phones` JOIN brands/chipsets/displays/charging_specs/etc. for
  the `[SPECS]` tail (one read assembled by `phone_read_repository`-style
  helpers that already exist in the admin backend).
- `pipeline.phone_experiences` WHERE `model_id = ?` AND
  `is_suppressed = FALSE` AND `is_superseded = FALSE` AND `confidence >= 0.75`,
  joined to `lookup_experience_categories` for the section header.
- `pipeline.inference_entries` WHERE `model_id = ?` AND
  `emitted_to_embedding = TRUE`.

Outputs are deterministic given the same inputs (no randomness, no time, no
LLM). This is what makes the content-hash short-circuit safe.

---

## 10. What the user backend does with the embedding

The user backend's `vector_search_service` runs cosine KNN against
`embeddings.phone_embeddings`, **always within the hard-filtered candidate set
produced by the recommendation orchestrator's hard filter stage**:

```sql
SET LOCAL ivfflat.probes = 10;

SELECT pe.model_id,
       1 - (pe.embedding <=> $query_vector) AS similarity
FROM   embeddings.phone_embeddings pe
WHERE  pe.model_id = ANY($candidate_model_ids)
ORDER  BY pe.embedding <=> $query_vector
LIMIT  20;
```

`$query_vector` is the buyer's composed query string, embedded with
`task_type=RETRIEVAL_QUERY` (one Gemini call, ~50 tokens). The recommendation
orchestrator then re-ranks the 20 results with structured signals (price fit,
recency, support runway) per the recommendation system design.

The embedding pipeline knows nothing about queries; it only produces
document vectors. Query embedding lives in the recommendation orchestrator,
not here.

---

## 11. Failure modes and how the pipeline handles each

| Failure | Detection | Handling |
|---------|-----------|----------|
| Document is empty (no Run B, no Run C) | `run_b_count == 0 AND run_c_count == 0` in assembler | Skip embedding, write audit row with `status='skipped_no_signal'`, log warning. Never embed a vector that represents nothing. |
| Document exceeds token budget | Estimate before API call | Run trim algorithm (§4). If still over after trim, embed the trimmed version and record `trimmed_entry_count > 0`. |
| Gemini API call fails | Exception from `gemini_client` | Retry per the wrapper's retry logic. If still failing, audit row `status='failed'`, queue row stays claimed and is retried by the next worker pass. The old vector (if any) is **not** overwritten. |
| Gemini returns wrong-dimension vector | Length check post-call | Audit row `status='failed'`, `error_message='dimension mismatch'`. Do not store. |
| Normalization yields a zero vector (degenerate) | Norm check before storage | Audit row `status='failed'`. Should never happen in practice but the guard exists. |
| Queue worker dies mid-job | `claimed` rows older than N minutes | A reaper releases stale `claimed` rows back to `pending` after a configurable timeout. |
| Schema upsert conflict (race) | Postgres UNIQUE constraint | Upsert is `ON CONFLICT (model_id) DO UPDATE` — last write wins, audit row records both hashes for forensic. |

---

## 12. Operational characteristics

- **Cost per phone:** ~$0.00004 USD (one ~4k-character embedding).
- **Cost per catalogue (1000 phones, first embed):** ~$0.04 USD.
- **Cost of re-embeds:** mostly zero — the content-hash short-circuit means
  Run B/C re-runs that produced no semantic change are free.
- **Latency:** ~300–800ms per phone end to end (the Gemini call dominates).
  Run C does not wait for it; the embedding pipeline is fire-and-forget.
- **Throughput:** the queue worker processes phones sequentially by default
  to stay within Gemini rate limits. Concurrency can be added later via a
  semaphore if needed.
- **Storage:** ~3KB per vector + ~4KB document text + audit row ≈ 8KB per
  phone. For 1000 phones, ~8MB — trivially small.

---

## 13. Design invariants (do not violate)

1. **One vector per `model_id`.** Never per variant, per chunk, or per
   category.
2. **No gating logic in the embedding pipeline.** Gating lives in Run C; the
   embedding pipeline only reads `emitted_to_embedding = TRUE`.
3. **No LLM reasoning calls.** The embedding model is the only Gemini call.
   No "summarization", no "deduplication", no "conflict resolution" LLM
   between Run C and embedding.
4. **L2-normalize every vector before storage.** Without it, cosine ranking is
   silently wrong.
5. **Content-hash short-circuit.** Re-embed only when the assembled document
   text differs. Never re-embed because of "policy" or "freshness."
6. **The `[SPECS]` tail is never trimmed.** Hard-spec grounding survives even
   when Run B is thin.
7. **First embed auto-fires; re-embeds are queued.** Never embed inline as
   part of a Run B or Run C re-run.
8. **The user backend reads only `embeddings.phone_embeddings`.** Not the
   audit, not the queue.
9. **Run C owns `emitted_to_embedding`.** The embedding pipeline reads it,
   never sets or overrides it.
10. **Model upgrade = full catalogue re-embed.** Vectors from different
    embedding models do not coexist in the same index.

---

## 14. Technology stack (pipeline-relevant)

- **Python 3.11 / asyncio** — same as the rest of the admin backend.
- **Gemini SDK** — already wired in `gemini_client.py`; one new entry point
  for embeddings (`call_gemini_embedding`).
- **NumPy** — already in the admin backend; used for L2 normalization.
- **Supabase PostgreSQL 17** with the **`vector` 0.8.0 extension**. The
  extension is **available but not installed** on the project; the embedding
  schema migration installs it (`CREATE EXTENSION IF NOT EXISTS vector`).
- **pgvector `ivfflat` index** with `lists=32` at current catalogue size.
- **No new services, no new queues, no Redis.** The queue is a Postgres
  table; the worker is an asyncio task inside the existing admin backend
  process.
