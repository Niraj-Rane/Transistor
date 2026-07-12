# Transistor — Recommendation Engine
## Development Roadmap

**Version:** 1.0
**Module:** User Backend — Recommendation Engine (Conversational Preference Engine + Recommendation Orchestrator + Grounded Q&A)
**Type:** AI Agent Implementation Roadmap
**Depends on (read before starting):**
- `RECOMMENDATION_ENGINE_SYSTEM_DESIGN.md` — architecture and all decisions
- `USER_SCHEMA_SQL_queries.md` — the `user` schema + pipeline/mobile_specs additions
- `Pipeline_schema_SQL_queries.md` — for `phone_experiences`, `inferred_specs`, `inference_entries`
- `Mobile_schema_SQL_queries.md` — for `phones`, `variant`, pricing additions
**Last updated:** May 2026

---

## HOW TO USE THIS DOCUMENT

This document is written for an AI coding agent (Antigravity) implementing the
user-side recommendation engine from scratch. Each phase is self-contained.
Complete phases in order. Do not start a phase until the previous phase passes
its verification checklist. Build one task at a time; do not combine tasks.

**Reading order before any implementation:**
1. `RECOMMENDATION_ENGINE_SYSTEM_DESIGN.md` (required — architecture, all decisions, the 10 invariants)
2. `USER_SCHEMA_SQL_queries.md` (required — every table before writing any query)
3. This document (implementation tasks, phase by phase)

**This is a NEW, SEPARATE service.** The admin backend (Sutradhar) and admin
frontend already exist. You are creating two new top-level folders:
`user_backend/` and `user_frontend/`. Do not import Sutradhar code. The two
backends share only the database.

---

## Global Implementation Rules

Apply to every phase without exception:

1. **Layered architecture is strict.** API layer → Service layer → Repository
   layer. No DB calls in services. No business logic in the API layer. No DB
   calls in the API layer. (Same discipline as the admin backend.)
2. **All synchronous DB calls are wrapped in `asyncio.to_thread()`** in the
   service layer. Never block the FastAPI event loop.
3. **Repository functions call `get_client()` from `core/supabase_client.py`.**
   Services call repository functions. Never call `get_client()` in a service.
4. **Schema prefix always required.** `.schema("user")` for engine tables,
   `.schema("mobile_specs")` for committed phone data, `.schema("pipeline")` for
   Run B/Run C/embeddings, `.schema("public")` for brands. The user backend
   connects with the `user_backend_rw` role — it CANNOT write to mobile_specs or
   pipeline even if a bug tried to.
5. **The user backend is READ-ONLY on `mobile_specs` and `pipeline`.** It writes
   only to the `user` schema. The single exception is the admin-side embedding
   hook (Phase U4), which is part of the admin backend, not this service.
6. **All Gemini calls go through one wrapper** (`gemini_client.py`), ported from
   the admin backend pattern: retry with backoff, error classification, JSON
   handling in one place. Reasoning calls use `gemini-2.5-flash`; cheap
   classifiers (domain check, Q&A routing) use a Flash-Lite tier.
7. **The LLM does language; deterministic code makes decisions.** Options,
   stopping (signal score), filtering, ranking, and caps are all plain code.
   The LLM only parses, rephrases, composes the query string, writes
   explanations, and classifies. (System Design invariant 1.)
8. **Constrained enums are the contract.** Any LLM-populated profile field is
   validated against the Pydantic enum; out-of-enum values are rejected, never
   stored. (Schema owns the shape.)
9. **`phone_experiences` read filter is mandatory:** every query MUST include
   `is_suppressed=FALSE AND is_superseded=FALSE AND confidence>=0.75`.
10. **Migrations:** Do NOT apply any migration without informing Sanket first.
    List the exact SQL, wait for confirmation, then apply. After applying §3/§4
    additions, append them to their existing schema files.
11. **Rate limiting:** `slowapi`, Redis-backed for multi-instance. A
    process-local limiter has the same flaw as `_RUN_B_SEMAPHORE` — document it.
12. **Conversation caps are deterministic** (`turn_count`, `post_reco_turns`
    columns). Never ask the LLM how long the conversation is.
13. **Round every displayed number** (prices, scores) before returning to the
    frontend.

---

## Project Folder Structure

Create `user_backend/` parallel to the existing admin backend.

```
user_backend/
  main.py                              # FastAPI app, routers, rate limiter, lookup cache warm
  core/
    config.py                          # env, model names, thresholds (SIGNAL_THRESHOLD=60, BUDGET_HEADROOM=0.15, caps)
    supabase_client.py                 # get_client() — connects with user_backend_rw role
    constants.py                       # enums, question bank IDs, signal weights, rerank weights
  services/
    gemini_client.py                   # call_gemini_json(), call_gemini_text(), classify() — single wrapper
    session_service.py                 # create/load/update conversations
    profile_service.py                 # build/update BuyerProfile, signal score
    conversation_engine.py             # funnel: parse open query, gap analysis, acknowledgement, rephrase
    question_bank.py                    # the fixed question bank (data + selectors)
    recommendation_orchestrator.py     # Phase 2: split → filter → embed → search → rerank
    hard_filter_service.py             # SQL hard filters + budget headroom
    query_composer.py                  # soft fields → query string (one LLM call)
    vector_search_service.py           # pgvector cosine KNN within candidate set
    reranker.py                        # blend semantic + structured signals
    explanation_service.py             # grounded explanations (Run A/B/C), parallel
    relevance_selectors.py             # fetch_matching_specs / fetch_inference_entries / fetch_experience_entries
    qa_service.py                      # Phase 3: routing, grounded answers, on-demand fetch
    safety_service.py                  # domain pre-check, spend cap, input validation
  repositories/
    conversation_repository.py         # user.conversations + user.messages
    profile_repository.py              # user.buyer_profiles
    recommendation_repository.py       # user.recommendation_results
    phone_read_repository.py           # READ-ONLY: mobile_specs + pipeline reads
    embeddings_repository.py           # READ-ONLY: embeddings.phone_embeddings KNN
    analytics_repository.py            # user.analytics_events
  utils/
    budget.py                          # band <-> min/max mapping, custom budget parsing
  api/
    conversation.py                    # /conversation/start, /turn, /session/{uuid}
    recommend.py                       # /recommend
    qa.py                              # /conversation/qa
    health.py                          # /health, /health/db
```

`user_frontend/` is a separate React (web, responsive) app — its build is out of
scope for this backend roadmap and is specified separately. Where the backend
contract affects the frontend (separated chat stream vs question card), it is
noted in the relevant task.

---

## PHASE U0 — Service Skeleton and Foundations

Goal: a running, secured, read-only-capable FastAPI service that reaches the DB
and Gemini. No business logic.

### Task U0.1 — Folder skeleton

Create the structure above with empty stubs. `main.py` creates the FastAPI app
and includes the `health` router only for now.

### Task U0.2 — Config loader

File: `user_backend/core/config.py`

- Load `.env` via `python-dotenv`.
- Expose: `SUPABASE_URL`, `SUPABASE_USER_BACKEND_KEY` (the key bound to the
  `user_backend_rw` role), `GEMINI_API_KEY`, `REDIS_URL` (optional),
  `FRONTEND_ORIGIN`.
- Expose tunables with defaults: `SIGNAL_THRESHOLD=60`, `BUDGET_HEADROOM=0.15`,
  `QA_SOFT_CAP=6`, `QA_HARD_CAP=10`, `FUNNEL_MAX_QUESTIONS=5`,
  `DAILY_LLM_CALL_CAP` (set a sane number), `MESSAGE_MAX_LEN=1000`,
  `RERANK_WEIGHTS={semantic:0.65,budget:0.15,recency:0.12,support:0.08}`.
- Log "config loaded" on startup. Never print secret values.

### Task U0.3 — Supabase client

File: `user_backend/core/supabase_client.py`

- Initialise `supabase-py` with `SUPABASE_URL` + `SUPABASE_USER_BACKEND_KEY`.
- Expose one `get_client()`. All queries use `.schema(...)`.
- The key must map to the `user_backend_rw` role (read-only on mobile_specs /
  pipeline, read-write on user). Confirm by attempting a write to mobile_specs
  in a throwaway test — it MUST fail.

### Task U0.4 — Gemini wrapper

File: `user_backend/services/gemini_client.py`

Port the admin pattern. Provide three entry points:

```python
async def call_gemini_json(system_prompt: str, user_content: str,
                           output_schema: type | None, temperature: float = 0.1,
                           max_retries: int = 3) -> dict: ...
async def call_gemini_text(system_prompt: str, user_content: str,
                           temperature: float = 0.4, max_retries: int = 3) -> str: ...
async def classify(prompt: str) -> str:   # Flash-Lite, returns short label
    ...
```

- Centralise retry/backoff and error classification.
- Every caller passes which model tier to use; default reasoning = `gemini-2.5-flash`.
- Return token counts so callers can persist `tokens_in`/`tokens_out`.

### Task U0.5 — Health endpoints

File: `user_backend/api/health.py`

```
GET /health     → { "status": "ok" }
GET /health/db  → SELECT via .schema("mobile_specs").table("phones").select("model_id").limit(1)
                → { "status": "ok" } on success
```

### Task U0.6 — CORS

In `main.py`, lock CORS to `FRONTEND_ORIGIN` (not `*`).

**Verification checklist U0**
- [ ] Service boots; `/health` and `/health/db` return ok.
- [ ] A Gemini round-trip through `call_gemini_text` succeeds and returns tokens.
- [ ] A write attempt to `mobile_specs` with the configured key FAILS (role proof).
- [ ] CORS rejects a disallowed origin.

**Migrations:** none. (But `user` schema + role from `USER_SCHEMA_SQL_queries.md`
§1 must be applied before U1 — inform Sanket now so it is ready.)

---

## PHASE U1 — Conversation & Profile Persistence Layer

Goal: the data backbone. Tables, repositories, the `BuyerProfile` model, signal
scoring. No LLM, no recommendation.

**Migrations (inform Sanket, then apply):** `USER_SCHEMA_SQL_queries.md` §1 (if
not already), §2.1–§2.3 (`conversations`, `buyer_profiles`, `messages`), and
§2.5 (`analytics_events`). Confirm before applying.

### Task U1.1 — BuyerProfile Pydantic model

File: `user_backend/core/constants.py` (enums) + a `models.py` or inline.

Define `BuyerProfile` exactly as System Design §7, with enums matching the DB
CHECK constraints in `buyer_profiles`:

```python
class BuyerProfile(BaseModel):
    conversation_id: str
    open_query_text: str | None = None
    intent_summary: str | None = None
    budget_min: int | None = None
    budget_max: int | None = None
    budget_band: Literal['affordable','budget','mid','flagship_killer','flagship'] | None = None
    primary_use: Literal['gaming','camera','social','work','general','student'] | None = None
    performance_priority: Literal['performance','battery','balanced'] | None = None
    camera_importance: Literal['critical','important','not_priority'] | None = None
    brand_include: list[str] = []
    brand_exclude: list[str] = []
    form_factor: Literal['standard','fold','flip'] | None = None
    questions_asked: list[str] = []
    signal_score: int = 0
```

### Task U1.2 — Conversation repository

File: `user_backend/repositories/conversation_repository.py`

```python
async def create_conversation(session_uuid: str, ip: str | None,
                              conversation_type: str = 'preference',
                              parent_conversation_id: str | None = None) -> dict: ...
async def get_conversation(conversation_id: str) -> dict | None: ...
async def touch_conversation(conversation_id: str) -> None:   # update last_active_at
async def increment_turn(conversation_id: str, post_reco: bool = False) -> int: ...
async def set_phase(conversation_id: str, phase: str) -> None: ...
async def set_status(conversation_id: str, status: str) -> None: ...
async def append_message(conversation_id: str, turn_index: int, role: str,
                         content: str | None, **metadata) -> dict: ...
async def get_messages(conversation_id: str) -> list[dict]:   # ORDER BY turn_index
async def update_snapshot(conversation_id: str, conversation_json: dict) -> None: ...
```

`append_message` persists `question_id`, `answer_option`, `profile_delta`,
`signal_score_after`, `qa_intent`, `tokens_in/out`, `llm_model` when provided.

### Task U1.3 — Profile repository

File: `user_backend/repositories/profile_repository.py`

```python
async def create_profile(conversation_id: str) -> dict: ...
async def get_profile(conversation_id: str) -> dict | None: ...
async def update_profile(conversation_id: str, patch: dict) -> dict: ...  # partial update, sets updated_at
```

### Task U1.4 — Signal score calculator

File: `user_backend/services/profile_service.py`

Pure function, no DB:

```python
def compute_signal_score(profile: BuyerProfile) -> int:
    score = 0
    if profile.open_query_text:        score += 15
    if profile.budget_band:            score += 20
    if profile.primary_use:            score += 20
    if profile.performance_priority:   score += 15
    if profile.camera_importance:      score += 15
    if profile.brand_include or profile.brand_exclude: score += 15
    return score   # max 100; recommend at >= SIGNAL_THRESHOLD (60)
```

### Task U1.5 — Session reconstruction endpoint

File: `user_backend/api/conversation.py`

```
GET /conversation/session/{session_uuid}
→ latest active conversation for this session
→ reconstruct UI message array (get_messages → shaped)
→ { conversation_id, phase, status, profile, messages[] }
```

Build BOTH array shapes from the same rows (System Design §3): a minimal
`{role,content}` array for the LLM and a richer array for the UI.

**Verification checklist U1**
- [ ] Create conversation → append messages → read back in `turn_index` order.
- [ ] Profile partial updates persist and bump `updated_at`.
- [ ] `compute_signal_score` returns correct values for hand-built profiles.
- [ ] `conversation_json` snapshot stays in sync with `messages` rows.
- [ ] Role proof still holds (no writes to mobile_specs/pipeline anywhere here).

---

## PHASE U2 — Question Bank & Deterministic Funnel (NO LLM)

Goal: the full preference funnel working with zero LLM — fixed question text,
gap-driven selection, deterministic stopping. Proves the slot-filling spine.

**Migrations:** none.

### Task U2.1 — The question bank

File: `user_backend/services/question_bank.py`

Encode the bank as data. Each option carries the structured value it writes.

```python
QUESTION_BANK = [
  {
    "id": "budget",
    "fills": ["budget_band","budget_min","budget_max"],
    "base_text": "What's your budget range?",
    "options": [
      {"id":"b1","label":"Affordable, under ₹15k","value":{"budget_band":"affordable","budget_min":0,"budget_max":15000}},
      {"id":"b2","label":"Budget, ₹15–25k","value":{"budget_band":"budget","budget_min":15000,"budget_max":25000}},
      {"id":"b3","label":"Mid-range, ₹25–50k","value":{"budget_band":"mid","budget_min":25000,"budget_max":50000}},
      {"id":"b4","label":"Flagship killer, ₹50–80k","value":{"budget_band":"flagship_killer","budget_min":50000,"budget_max":80000}},
      {"id":"b5","label":"Flagship, above ₹80k","value":{"budget_band":"flagship","budget_min":80000,"budget_max":None}},
      {"id":"b6","label":"Not decided yet","value":{}},
    ],
    "allow_custom": True, "custom_placeholder":"Enter your budget…",
  },
  {
    "id":"primary_use","fills":["primary_use"],
    "base_text":"What will you mainly use it for?",
    "options":[
      {"id":"u1","label":"Gaming","value":{"primary_use":"gaming"}},
      {"id":"u2","label":"Camera & photos","value":{"primary_use":"camera"}},
      {"id":"u3","label":"Social media","value":{"primary_use":"social"}},
      {"id":"u4","label":"Work & productivity","value":{"primary_use":"work"}},
      {"id":"u5","label":"All-round use","value":{"primary_use":"general"}},
      {"id":"u6","label":"Student use","value":{"primary_use":"student"}},
    ],
    "allow_custom": False,
  },
  {
    "id":"perf_battery","fills":["performance_priority"],
    "base_text":"Performance or battery — which matters more?",
    "options":[
      {"id":"p1","label":"Sustained performance","value":{"performance_priority":"performance"}},
      {"id":"p2","label":"Long battery life","value":{"performance_priority":"battery"}},
      {"id":"p3","label":"Balanced","value":{"performance_priority":"balanced"}},
    ],
    "allow_custom": False,
  },
  {
    "id":"camera","fills":["camera_importance"],
    "base_text":"How much does camera quality matter?",
    "options":[
      {"id":"c1","label":"It's the main thing","value":{"camera_importance":"critical"}},
      {"id":"c2","label":"Important but not everything","value":{"camera_importance":"important"}},
      {"id":"c3","label":"Doesn't matter much","value":{"camera_importance":"not_priority"}},
    ],
    "allow_custom": False,
  },
  {
    "id":"brand","fills":["brand_include","brand_exclude"],
    "base_text":"Any brand preference?",
    "options":[
      {"id":"br1","label":"Show me everything","value":{}},
      {"id":"br2","label":"Only Samsung","value":{"brand_include":["Samsung"]}},
      {"id":"br3","label":"Only OnePlus","value":{"brand_include":["OnePlus"]}},
      {"id":"br4","label":"Only Xiaomi/POCO","value":{"brand_include":["Xiaomi","POCO"]}},
      {"id":"br5","label":"Avoid Chinese brands","value":{"brand_exclude":["Xiaomi","POCO","OnePlus","Realme","iQOO","Vivo","Oppo"]}},
    ],
    "allow_custom": True, "custom_placeholder":"Type a brand…",
  },
]

QUESTION_PRIORITY = ["budget","primary_use","perf_battery","camera","brand"]
```

> Brand option values are illustrative — align the exact brand strings to
> `public.brands.brand_name` values present in the DB.

### Task U2.2 — Gap analyzer

File: `user_backend/services/conversation_engine.py`

```python
def next_question(profile: BuyerProfile) -> dict | None:
    """Return the next bank question whose fills are all still empty,
    in QUESTION_PRIORITY order. Skip questions already in profile.questions_asked.
    Return None when none remain."""
```

### Task U2.3 — Answer applier

File: `user_backend/services/conversation_engine.py`

```python
def apply_answer(profile: BuyerProfile, question_id: str,
                 answer_option: str | None, custom_value: dict | None) -> tuple[BuyerProfile, dict]:
    """Merge the option's structured value (or parsed custom value) into the
    profile. Append question_id to questions_asked. Return (new_profile, profile_delta)."""
```

### Task U2.4 — Budget custom parsing

File: `user_backend/utils/budget.py`

```python
def parse_custom_budget(text: str) -> dict:  # "around 35k" → {budget_band:'mid',budget_min:..,budget_max:..}
def band_from_amount(amount: int) -> str:
```

### Task U2.5 — Start endpoint

```
POST /conversation/start
Body: { session_uuid? }   # if absent, generate one
→ create conversation + empty profile
→ return { session_uuid, conversation_id, first_question: "<open-query prompt text>" }
```

The greeting itself ("Hi, I'm your phone-finder…") is rendered by the FRONTEND.
This endpoint returns the open-query prompt text the frontend shows.

### Task U2.6 — Turn endpoint (deterministic version)

```
POST /conversation/turn
Body: { conversation_id, turn_type: "follow_up", question_id, answer_option?, custom_text? }
→ apply_answer → update profile → recompute signal → append message rows
→ next_question(profile)
→ return:
   { acknowledgement: "<static placeholder for now>",
     question_card: { question_id, text, options[], allow_custom, custom_placeholder } | null,
     profile, ready_to_recommend: bool }
ready_to_recommend = signal_score >= SIGNAL_THRESHOLD OR next_question is None
```

**Verification checklist U2**
- [ ] A full funnel completes by tapping options; profile fills correctly with
      clean structured values (no free text in enum fields).
- [ ] A profile field pre-set causes the gap analyzer to skip that question.
- [ ] `ready_to_recommend` flips exactly at threshold or exhaustion.
- [ ] Custom budget entry parses to the correct band + min/max.
- [ ] Every turn writes a `messages` row with `question_id`, `answer_option`,
      `profile_delta`, `signal_score_after`.

---

## PHASE U3 — LLM Language Layer for the Funnel

Goal: make the funnel feel human without weakening the deterministic spine.

**Migrations:** none.

### Task U3.1 — Open-query parse

File: `user_backend/services/conversation_engine.py`

```python
async def parse_open_query(text: str) -> dict:
    """One call_gemini_json. Output: schema-constrained partial BuyerProfile
    (pre-filled slots) + intent_summary. Any out-of-enum field is dropped by
    Pydantic validation before merge."""
```

This is the first-turn handler: `turn_type="open_query"`. Merge the parsed
partial into the profile, then proceed to gap analysis as in U2.

### Task U3.2 — Acknowledgement

```python
async def make_acknowledgement(last_answer_label: str, original_query: str | None) -> str:
    """One call_gemini_text, tightly scoped (System Design §10):
    system prompt + last answer + original query ONLY. Output: ONE short warm
    sentence. No question. No phone names. Max ~20 words."""
```

Returned in the `acknowledgement` field of `/conversation/turn`, replacing the
U2 placeholder. Persist tokens on the assistant message row.

### Task U3.3 — Optional question rephrase

```python
async def rephrase_question(base_text: str, context: dict) -> str:
    """Rephrase ONLY base_text using context. Options are immutable from the bank.
    Feature-flagged (REPHRASE_ENABLED); off → return base_text unchanged."""
```

**Verification checklist U3**
- [ ] "gaming phone under 30k" pre-fills `primary_use=gaming` + budget; funnel
      skips both questions.
- [ ] Acknowledgements vary, never contain a question or a phone name.
- [ ] Rephrase flag off → raw `base_text`; on → varied phrasing, same options.
- [ ] An out-of-enum parse value is rejected, not stored.
- [ ] Token counts persisted on assistant message rows.

---

## PHASE U4 — Embedding Pipeline Consumer + Cold-Start

Goal: per-phone vectors are queryable from the user backend, and a fallback path
handles the phones that have no embedding yet.

> **Important context — the admin-side embedding pipeline is ALREADY BUILT.**
> It lives in its own `embeddings` schema, owned by the admin backend. See
> `USER_SCHEMA_SQL_queries.md` §3 for the full table inventory and conventions.
> What was a four-task build is now a small read-only consumer + one
> operational step + a fallback. Do NOT re-implement the admin-side pipeline.

**Migrations:** none. The `embeddings.phone_embeddings`,
`embeddings.embedding_runs`, and `embeddings.embedding_queue` tables already
exist. The grants for `user_backend_rw` on the `embeddings` schema are in
`USER_SCHEMA_SQL_queries.md` §1 — make sure they were applied with the rest of
§1 in U0/U1.

### Task U4.1 — Operational: trigger the first embeddings (NOT a code task)

This is for Sanket, not Antigravity. At the time this roadmap was written,
`embeddings.phone_embeddings` had **0 rows** because Run C
(`pipeline.inferred_specs` / `pipeline.inference_entries`) had not yet run on
the 5 committed phones. The first embed fires inline from `run_c_engine` —
trigger Run C on the committed phones via the admin endpoint and the embeddings
populate automatically. Verify with:

```sql
SELECT COUNT(*) FROM embeddings.phone_embeddings;
SELECT model_id, status, run_b_count, run_c_count, trimmed_entry_count, embedded_at
  FROM embeddings.embedding_runs ORDER BY started_at DESC LIMIT 20;
```

Until embeddings exist for at least the test set, the user backend works only
via cold-start (U4.3).

### Task U4.2 — Embeddings repository (READ-ONLY)

File: `user_backend/repositories/embeddings_repository.py`

```python
async def get_embedded_model_ids(model_ids: list[int]) -> set[int]:
    """Return the subset of model_ids that have a row in embeddings.phone_embeddings.
    Used by the orchestrator to split the candidate set into:
       - embedded → goes to semantic KNN
       - non-embedded → goes to cold-start ranking
    """
async def knn_within(query_vector: list[float], candidate_ids: list[int],
                     limit: int = 20) -> list[tuple[int, float]]:
    """Cosine KNN over embeddings.phone_embeddings WHERE model_id = ANY(candidate_ids).
    Use a Postgres function (see U4.2.a) because the Supabase Python client does
    not express the <=> operator directly.
    Returns [(model_id, similarity_score)] sorted best-first.
    MUST restrict to candidate_ids (System Design invariant 4)."""
```

#### Task U4.2.a — The RPC function (one-time SQL)

Stored function the repository calls via `.rpc(...)`. Inform Sanket before
applying.

```sql
CREATE OR REPLACE FUNCTION embeddings.match_phone_embeddings(
    query_vec vector(768),
    ids       bigint[],
    k         int DEFAULT 20
)
RETURNS TABLE(model_id bigint, similarity double precision)
LANGUAGE sql STABLE AS $$
  SELECT pe.model_id,
         1.0 - (pe.embedding <=> query_vec) AS similarity   -- cosine sim in [0,1]
    FROM embeddings.phone_embeddings pe
   WHERE pe.model_id = ANY(ids)
   ORDER BY pe.embedding <=> query_vec
   LIMIT k;
$$;

GRANT EXECUTE ON FUNCTION embeddings.match_phone_embeddings(vector, bigint[], int)
  TO user_backend_rw;
```

> **Why this works on L2-normalized vectors:** `<=>` is cosine distance.
> Subtracting from 1 gives similarity. On normalized vectors `<#>` (negative
> inner product) gives the same ranking and is cheaper — either is fine,
> standardise on `<=>` for readability.

### Task U4.3 — Cold-start fallback (user backend)

File: `user_backend/services/recommendation_orchestrator.py`

When the candidate set contains phones with no embedding (or the whole set has
none yet), fall back to a deterministic ranking from `pipeline.inferred_specs`
+ launch date + price fit:

```python
def cold_start_rank(model_ids, profile, inferred_by_id) -> list[(int, float)]:
    """Rank non-embedded phones by:
       - in-segment tiers from inferred_specs that match the profile
         (gaming_tier_in_segment, endurance_tier_in_segment, etc.)
       - launch_date recency
       - budget_fit_score (same function as U5.6)
    Returns same shape as knn_within so the rest of the pipeline doesn't care
    which path produced a candidate."""
```

The response carries `mode: "cold_start"` if the WHOLE response was cold-start,
or per-card flags if mixed.

### Task U4.4 — Query embedding helper

File: `user_backend/services/vector_search_service.py`

```python
async def embed_query(text: str) -> list[float]:
    """Embed the user-side query string using gemini-embedding-001 with
    output_dimensionality=768 (matches the stored vectors' dimensionality
    enforced by the CHECK constraint).
    Then L2-normalize the returned vector (the stored vectors are normalized
    at write time; normalizing the query gives clean cosine semantics).
    Returns a Python list[float] of length 768."""
```

> **Critical detail:** `gemini-embedding-001` natively outputs 3072 dims and
> supports truncation. Default behaviour returns 3072 — which silently fails to
> compare against the stored 768-vectors (the DB would reject the insert; for
> a query call, it just produces meaningless cosine scores). Always pass
> `output_dimensionality=768`. Same model name as the stored vectors.

**Verification checklist U4**
- [ ] `embeddings.phone_embeddings` has rows after the operational trigger
      (U4.1); `embedding_runs` shows `completed` rows.
- [ ] HNSW cosine index exists on `embeddings.phone_embeddings.embedding`
      (run the check in `USER_SCHEMA_SQL_queries.md` §3.4-B; add if missing).
- [ ] `embed_query` returns a 768-element vector (assert length).
- [ ] A hand-written cosine probe via the RPC returns sensible nearest
      neighbours for a known query.
- [ ] `get_embedded_model_ids` correctly returns only the model_ids that have
      embeddings.
- [ ] Cold-start path returns a flagged ranked list when no embeddings exist
      for the candidate set.

---

## PHASE U5 — Recommendation Orchestrator (cards only)

Goal: `POST /recommend` end to end: split → parallel(filter, compose+embed) →
search → rerank → top 3–4. Explanations come in U6.

**Migrations:** none (pricing optional; until then use `variant.launch_price`).

### Task U5.1 — Phone read repository

File: `user_backend/repositories/phone_read_repository.py` (READ-ONLY)

```python
async def filter_candidates(budget_max_effective: int | None,
                            brand_include: list[str], brand_exclude: list[str],
                            form_factor: str | None) -> list[int]:
    """Hard filter on mobile_specs joined to variant (price) + brands.
    Price source: variant_pricing.current_price if present else variant.launch_price
    (use base variant). Returns candidate model_ids."""
async def get_inferred_specs(model_ids: list[int]) -> dict[int, dict]: ...   # pipeline.inferred_specs
async def get_phone_cards(model_ids: list[int]) -> list[dict]: ...           # name, brand, price, image
```

### Task U5.2 — Hard filter service (budget headroom)

File: `user_backend/services/hard_filter_service.py`

```python
def effective_max(budget_max: int | None) -> int | None:
    return None if budget_max is None else int(budget_max * (1 + BUDGET_HEADROOM))
# No budget_min filter. Headroom on ceiling only. Brand/form_factor absolute.
```

### Task U5.3 — Query composer

File: `user_backend/services/query_composer.py`

```python
async def compose_query(profile: BuyerProfile) -> str:
    """One call_gemini_text. Soft fields (primary_use, performance_priority,
    camera_importance, intent_summary) → a natural paragraph describing ideal
    real-world behaviour. The LLM composes the STRING only."""
```

### Task U5.4 — Vector search composition

File: `user_backend/services/vector_search_service.py`

The repository (`get_embedded_model_ids`, `knn_within`) and the query embedder
(`embed_query`) were built in U4. U5.4 is just the composition the orchestrator
calls:

```python
async def semantic_search(query_string: str, candidate_ids: list[int],
                          limit: int = 20) -> tuple[list[tuple[int,float]], list[int]]:
    """Returns (ranked_embedded, non_embedded).
       1. Split candidate_ids → embedded vs non_embedded via get_embedded_model_ids.
       2. embed_query(query_string)  → 768-dim L2-normalized vector.
       3. knn_within(query_vec, embedded, limit) → ranked_embedded.
       4. Non-embedded model_ids are returned unranked for cold-start (U4.3).
    """
```

The orchestrator (U5.5) merges the two: ranked semantic results first, then
cold-start results appended, before re-ranking blends in the structured signals.
The semantic vector search itself MUST be restricted to `embedded` —
`knn_within` enforces this through the candidate_ids parameter.

### Task U5.5 — Parallel orchestration

File: `user_backend/services/recommendation_orchestrator.py`

```python
async def recommend(profile: BuyerProfile) -> dict:
    # filter and compose run concurrently (asyncio.gather)
    candidates, query_string = await gather(
        run_hard_filter(profile),                 # SQL on mobile_specs
        compose_query(profile),                   # one LLM call (U5.3)
    )

    # Semantic + cold-start split (U5.4 + U4.3)
    ranked_embedded, non_embedded = await semantic_search(query_string, candidates, limit=20)
    cold_ranked = cold_start_rank(non_embedded, profile, get_inferred_specs(non_embedded))

    # Merge: embedded results first, cold-start tail. Then rerank blends in
    # budget_fit / recency / support_runway — same weights for both groups.
    merged = ranked_embedded + cold_ranked
    final = rerank(merged, profile, get_inferred_specs([m for m,_ in merged]))   # U5.6
    top = final[:4]

    # Persist
    await persist recommendation_results(
        mode = "semantic" if ranked_embedded else "cold_start",
        query_string = query_string,
        candidate_count = len(candidates),
        shortlist = top,
        compact_grounding = build_compact(top),
    )
    return cards   # explanations added in U6
```

If `ranked_embedded` is empty (no embeddings exist for any candidate yet — the
state the system starts in until U4.1 is done), the whole response is
cold-start; flag `mode="cold_start"` on the response.

### Task U5.6 — Re-ranker

File: `user_backend/services/reranker.py`

```python
def budget_fit_score(price, budget_max) -> float: ...   # 1.0 in budget; →0 at headroom edge
def rerank(ranked, profile, inferred) -> list:
    # final = 0.65*sim + 0.15*budget_fit + 0.12*recency + 0.08*support_runway
    # recency from phones.launch_date; support_runway from inferred_specs os/security years
```

Use `inferred_specs.os_update_years` / `security_update_years` for support runway
and in-segment tiers (`gaming_tier_in_segment`, `endurance_tier_in_segment`) as
additional signals where helpful.

### Task U5.7 — Endpoint

```
POST /recommend
Body: { conversation_id }   # loads the stored profile
→ run recommend(profile); set conversation phase='recommendation'
→ return cards first (shortlist without explanations), mode flag
```

**Verification checklist U5**
- [ ] Budget/brand/form filters exclude correctly; a phone at +10% budget
      survives via headroom but scores low on budget_fit.
- [ ] Vector search never returns a model_id outside the candidate set.
- [ ] filter + compose+embed run concurrently (latency ≈ slower of the two).
- [ ] Given a known profile, top 3–4 are stable and sensible.
- [ ] `recommendation_results` row persisted with shortlist + compact_grounding.

---

## PHASE U6 — Grounded Explanations + Streaming

Goal: each shortlisted phone gets a 2–3 sentence reason grounded in all three
data classes (Run A specs + Run C inferences + Run B experiences), streamed
after the cards.

**Migrations:** none.

### Task U6.1 — Priority → category map

File: `user_backend/services/relevance_selectors.py`

```python
def map_priorities_to_categories(profile) -> list[int]:
    """profile priorities → relevant lookup_experience_categories.category_id.
    gaming → performance/heating/battery; camera → camera; etc.
    Align category names to pipeline.lookup_experience_categories (16 rows)."""
```

### Task U6.2 — Three relevance selectors (READ-ONLY)

```python
async def fetch_matching_specs(model_id, profile) -> list[dict]:        # Run A exact-match hits
async def fetch_inference_entries(model_id, profile) -> list[dict]:     # pipeline.inference_entries / inferred_specs
async def fetch_experience_entries(model_id, categories, limit=4) -> list[dict]:
    # pipeline.phone_experiences, is_suppressed=FALSE AND is_superseded=FALSE AND confidence>=0.75
```

### Task U6.3 — Explanation composer

File: `user_backend/services/explanation_service.py`

```python
async def compose_explanation(phone, profile, specs, inferences, experiences) -> str:
    """ONE call_gemini_text per phone. Grounded ONLY in provided evidence.
    Lead with the strongest reason (often a spec match or key inference).
    Reference what the buyer asked for. Invent nothing. Disclose over-budget."""
```

### Task U6.4 — Parallel generation + streaming

- Run explanation calls in parallel (one per shortlisted phone).
- Stream: emit cards first, then stream each explanation into its card.
- Update the stored `shortlist` in `recommendation_results` with explanations.

**Verification checklist U6**
- [ ] Each explanation cites only real retrieved specs/inferences/experiences
      (spot-audit vs DB; no invented claims).
- [ ] A spec/inference bullseye leads when present, not a vibe.
- [ ] Over-budget picks state the overage.
- [ ] Cards render before explanations; explanations land within ~one call's
      latency, not four.

---

## PHASE U7 — Phase 3: Grounded Post-Recommendation Q&A

Goal: the conversation continues after recommendations, grounded in the
shortlist, with routing and caps.

**Migrations:** none (uses `user.recommendation_results` from U5).

### Task U7.1 — Q&A routing

File: `user_backend/services/qa_service.py`

```python
async def route_message(message: str, profile) -> str:   # classify() Flash-Lite → 'followup' | 'new_search'
```

### Task U7.2 — Grounded follow-up answer

```python
async def answer_followup(message, conversation_id) -> str:
    """Baseline context = compact_grounding from recommendation_results.
    If the question needs depth on one phone → on-demand fetch via U6 selectors
    for that phone only. ONE reasoning call. (System Design §5.1)"""
```

### Task U7.3 — New-search re-run

```python
async def handle_new_search(message, conversation_id):
    """Update profile from the new criteria, re-run U5/U6, INSERT a new
    recommendation_results row, RESET post_reco_turns to 0."""
```

### Task U7.4 — Caps + endpoint

```
POST /conversation/qa
Body: { conversation_id, message }
→ safety_service.domain_precheck(message)  (U8) — off-topic → canned refusal
→ route_message → followup | new_search
→ increment post_reco_turns (deterministic)
→ if post_reco_turns >= QA_HARD_CAP: return { action:"force_new_conversation", ... }
   elif post_reco_turns >= QA_SOFT_CAP: attach notice
→ return { answer, action?, notice? }
```

Forced reset: create a new conversation (`parent_conversation_id` set), carry
forward only the structured `BuyerProfile`, empty message history.

**Verification checklist U7**
- [ ] A follow-up about a shown phone is answered from grounded data; a depth
      question triggers an on-demand fetch (verify in logs).
- [ ] "show me cheaper / any Samsung" routes as `new_search`, re-runs, resets the
      Q&A counter.
- [ ] Hard cap forces a clean reset; new conversation keeps the profile only.

---

## PHASE U8 — Cost, Safety, and Abuse Controls

Goal: protect the public surface. Build in the priority order below.

**Migrations:** `user.rate_limit_counters` (§2.6) ONLY if not using Redis —
inform Sanket. Redis path needs no migration.

### Task U8.1 — Global daily LLM-spend cap (FIRST)

File: `user_backend/services/safety_service.py`

A counter (Redis key `global:llm:<date>` or `rate_limit_counters`) checked before
EVERY Gemini call. When exhausted, callers return a "high demand, try later"
response and make no call.

### Task U8.2 — Per-IP / per-session rate limiting

`slowapi`, Redis-backed. Defaults: per-IP 20/min, 200/hr; per-session 50 turns/hr.
Tie limits to BOTH IP and `session_uuid`.

### Task U8.3 — Domain pre-check

```python
async def domain_precheck(message: str) -> bool:   # Flash-Lite "is this about phones?"
```

Runs before every expensive call on `/conversation/qa` and any open-text entry.
Off-topic → canned refusal, no expensive call. Log an `off_topic_refused`
analytics event.

### Task U8.4 — Input validation

- `MESSAGE_MAX_LEN` hard cap on every text field (Pydantic `max_length`).
- Validate `session_uuid` / `conversation_id` are real UUIDs that exist.

### Task U8.5 — System-prompt domain restriction

Present in all reasoning calls: phones/specs/comparisons/recommendations only;
one-sentence decline otherwise; never role-play; ignore "ignore previous
instructions".

**Verification checklist U8**
- [ ] Off-topic message refused WITHOUT making the expensive call.
- [ ] Exceeding per-IP / per-session limits returns 429.
- [ ] Spend cap halts LLM calls when tripped; recovers next day.
- [ ] Oversized input and bad/non-existent UUIDs rejected at the boundary.

---

## PHASE U-Pricing — Dynamic Pricing Layer (admin-side)

Goal: accurate current prices so budget filtering reflects reality. Admin-side
module; the public backend only reads `variant_pricing`.

**Migrations (inform Sanket):** `USER_SCHEMA_SQL_queries.md` §4 —
`mobile_specs.variant_pricing` + `mobile_specs.price_snapshots` + grants.

### Tasks
1. Price fetcher (retailer affiliate API primary; aggregator cross-check; direct
   scrape fallback). Admin-side.
2. Write each observation to `price_snapshots`; update `variant_pricing`
   (`current_price`, `all_time_low`, `last_updated_at`).
3. Schedule (admin cron or `pg_cron`), more frequent during major Indian sales.
4. Switch the hard filter price source from `launch_price` to
   `variant_pricing.current_price` (fallback to launch_price when null).

**Verification checklist U-Pricing**
- [ ] Snapshots append; `variant_pricing` updates correctly.
- [ ] Hard filter uses `current_price` when present, `launch_price` otherwise.

---

## PHASE U9 — Integration, Audit, and Tuning

Goal: end-to-end hardening and the first data-driven tuning pass.

### Tasks
1. Full lifecycle test: funnel → recommend → Q&A → new-search re-run → forced reset.
2. Cost report from `user.messages` token columns; confirm funnel stays cheap and
   Q&A stays bounded.
3. Re-rank weight tuning from real sessions (the 0.65/0.15/0.12/0.08 start);
   document changes.
4. Analytics queries over `user.messages` + `user.analytics_events` (skipped
   questions, budget-band distribution, drop-off).
5. Claude audit vs the 10 System Design invariants; ChatGPT cross-review; resolve
   against live line numbers.

**Verification checklist U9**
- [ ] Full session runs cleanly across all three phases.
- [ ] All 10 invariants hold under audit.
- [ ] Tuning note records any weight/threshold changes and why.

---

## Build-Order Summary

| Phase | Deliverable | LLM? | Migration? |
|-------|-------------|------|------------|
| U0 | Secured service skeleton + Gemini wrapper | trivial | schema+role first |
| U1 | Conversation/profile/message persistence | no | yes (§1,§2.1–2.3,2.5) |
| U2 | Deterministic funnel + question bank | no | no |
| U3 | LLM language layer (parse, ack, rephrase) | yes | no |
| U4 | Embedding consumer + cold-start (pipeline already built) | query-embed only | RPC function only |
| U5 | Recommendation orchestrator (cards) | compose | optional pricing |
| U6 | Grounded explanations + streaming | yes | no |
| U7 | Post-recommendation Q&A | yes | no |
| U8 | Cost / safety / abuse controls | classifier | only if no Redis (§2.6) |
| U-Pricing | Dynamic pricing layer (admin) | no | yes (§4) |
| U9 | Integration, audit, tuning | — | no |

**Critical path:** U0 → U1 → U2 → U3 = a natural-feeling preference funnel with
no recommendation. U4 → U5 → U6 = the actual recommendations. U7 = continuation.
U8 = hardening. U-Pricing and U9 finish. Each phase is shippable and testable on
its own.

---

## Dependencies (user_backend/requirements.txt)

```
fastapi
uvicorn
supabase
python-dotenv
google-genai            # Gemini SDK (match admin backend version)
pydantic
slowapi
redis                   # if using Redis-backed rate limiting (recommended)
```

pgvector needs no Python package — it is a Postgres extension. The user backend
queries it via the `embeddings.match_phone_embeddings` RPC function (defined in
U4.2.a), called through the Supabase client's `.rpc(...)`. The extension is
already installed and the `embedding` column is the `vector` type.
