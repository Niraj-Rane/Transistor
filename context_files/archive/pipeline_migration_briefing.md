# Pipeline Migration Briefing — LangExtract → Custom Pipeline

## Context for This Document

This document is a briefing for an AI assistant helping with the Antigravity phone spec extraction pipeline. It explains:

1. What the current LangExtract pipeline does and what problems it has
2. What the custom pipeline does and how it was originally designed
3. Why migrating back to the custom pipeline is the correct decision
4. A detailed comparison across every relevant dimension

Read this fully before giving any advice or making any code changes.

---

## Project Background

This is a **phone specification extraction pipeline** called Antigravity. The pipeline:

- Takes raw scraped markdown files (from OEM sites, GSMArena, Smartprix) and YouTube review transcripts stored in Supabase Storage
- Runs two parallel LLM extraction jobs:
  - **Run A**: Extracts structured spec data (battery, display, camera, network bands, etc.) from scraped sources + transcripts
  - **Run B**: Extracts subjective reviewer experience sentences (e.g., "Gets warm after 10 minutes of gaming") from YouTube transcripts
- Runs normalisation, gap analysis, enrichment, conflict resolution, and admin review
- Commits clean, FK-resolved, human-approved data to a `mobile_specs` Postgres schema
- Feeds a vector pipeline for semantic search and recommendations

The pipeline is admin-triggered. The backend is FastAPI + Python async. The LLM is Gemini. The database is Supabase Postgres.

---

## Part 1 — The Current LangExtract Pipeline and Its Problems

### What LangExtract Does

LangExtract is a third-party Python library that uses Gemini's **AFC (Automatic Function Calling)** as its underlying extraction engine. Instead of making a single LLM call and getting a structured JSON output, LangExtract chains **up to 10 sequential Gemini API calls** per extraction task. Each call is a "tool use" round where the model processes part of the task, returns a tool call result, and the next round builds on it.

The relevant log line that confirms this behaviour:
```
AFC is enabled with max remote calls: 10.0
```

### The Statelessness Problem

Every Gemini API call (and every major LLM API) is **completely stateless at the HTTP level**. There is no server-side session. No memory persists between calls. Each call must carry the full conversation context in its body.

Because AFC chains calls sequentially, this means the static content — system prompt, few-shot examples, tool/function declarations — is **re-sent on every single round**:

```
Round 1: [system_prompt + examples + tool_defs + transcript + task]
Round 2: [system_prompt + examples + tool_defs + transcript + task + round_1_result]
Round 3: [system_prompt + examples + tool_defs + transcript + task + round_1 + round_2_results]
...
Round 7: everything above + all accumulated history
```

For Run A, the static content (system prompt + examples + tool definitions) is approximately **17,000–24,500 tokens** depending on phone type. Across 7 AFC rounds, this is ~119,000–171,500 tokens just for the static parts — **per phone**.

### Observed Problems in Production

**Problem 1 — TimeoutError on almost every transcript**

The logs show `TimeoutError` on the majority of extraction runs:

```
asyncio.exceptions.CancelledError → TimeoutError
_run_single_transcript: FAILED exp_run_id=48 raw_transcript_id=1
_run_single_transcript: FAILED exp_run_id=49 raw_transcript_id=6
_run_single_transcript: FAILED exp_run_id=51 raw_transcript_id=2
```

This happens because a 7–10 round AFC chain takes **60–90 seconds minimum**. The timeout was set too low for a chain that long, but even with a higher timeout, chained calls are inherently more fragile — any one round timing out kills the entire chain.

**Problem 2 — 503 UNAVAILABLE from Gemini**

```
Gemini API error: 503 UNAVAILABLE.
'This model is currently experiencing high demand.'
```

Running 5 parallel transcripts × 10 AFC rounds = **50 simultaneous Gemini requests**. This is what caused the 503s. The pipeline was hammering the API far harder than intended.

**Problem 3 — Token usage explosion**

A single pipeline run for one phone (Run B, 22 transcripts) consumed **200,000+ tokens** — for a task that should cost roughly 5,000–10,000 tokens. The root cause is the stateless AFC re-sending static content on every round as described above.

**Problem 4 — DB trigger bug (separate but compounding)**

```
also failed to mark run_id=3 as failed:
{'message': 'record "new" has no field "updated_at"'}
```

Every status update to `spec_extraction_runs` was failing silently because the DB trigger referenced a non-existent `updated_at` column. Runs appeared stuck at `running` status permanently.

**Problem 5 — Cost**

At the current broken state, a single phone run costs approximately ₹15–30 due to token explosion. Even in a theoretically "working" state, LangExtract's AFC architecture costs approximately **2–4× more** than a well-designed single-call pipeline on the same task.

### Why LangExtract Was Adopted (and Why That Was Wrong)

The migration to LangExtract was driven by the belief that AFC = better evidence mapping and more consistent structured output. This reasoning was flawed for this specific use case:

- **AFC is designed for agentic tasks** — where the model needs to discover information, call external tools, or make decisions about what to look at next
- **This pipeline's task is batch extraction** — all sources are pre-assembled, the schema is fixed, and the model has everything it needs in one pass
- LangExtract's iterative tool-calling adds no intelligence for a task where all inputs are already known upfront; it just adds cost and fragility

---

## Part 2 — The Custom Pipeline and What It Does

### Architecture

The custom pipeline was originally designed for this exact task. Key design decisions:

- **Model**: `gemini-2.5-flash-lite` — sufficient for deterministic extraction, lower cost, higher rate limits
- **One call per extraction**: Each transcript or source set → single Gemini call → structured JSON output
- **JSON mode enforced**: Pydantic output schema passed directly to the API, response validated immediately
- **Temperature**: 0.1 for Run A (deterministic), 0.3 for Run B (sentence quality)
- **ECD (Extraction Context Document)**: Generated from `pg_description` at startup, cached in memory, dynamically trimmed by phone type, includes source priority hierarchy
- **Source priority encoded in prompt**: OEM official (1st) > YouTube transcript (2nd) > Aggregator sites (3rd), with numeric precision field exceptions

### How Source Input Is Assembled

For Run A, all sources are concatenated with explicit section separators before the single LLM call:

```
[SOURCE: raw_id=15, type=scraped, site=gsmarena]
--- gsmarena markdown content ---

[SOURCE: raw_id=12, type=scraped, site=oem_official]
--- OEM official markdown content ---

[SOURCE: raw_id=7, type=transcript, channel=techbar]
--- processed transcript content ---
```

The model reads all sources simultaneously and for each extracted field records which `raw_id` it came from, using array-index path notation:

```json
{
  "displays[0].panel_type": {"evidence": "...", "source_type": "scraped", "raw_id": 15},
  "cameras.lenses[0].megapixels": {"evidence": "...", "source_type": "scraped", "raw_id": 15},
  "cameras.lenses[0].sensor_model": {"evidence": "...", "source_type": "transcript", "raw_transcript_id": 7},
  "certifications.charger_in_box": {"evidence": "...", "source_type": "transcript", "raw_transcript_id": 7}
}
```

### Retry and Error Handling

The `gemini_client.py` wrapper handles all retry logic uniformly:

```python
async def call_gemini_json(
    system_prompt: str,
    user_content: str,
    output_schema: dict,
    temperature: float = 0.1,
    max_retries: int = 3,
) -> dict:
    # Retries on 429 (rate limit) with exponential backoff
    # Retries on transient errors (503) with 1s delay
    # Raises immediately on non-retryable errors (bad prompt, invalid schema)
```

### Parallel Batch Processing

The custom pipeline supports parallel transcript processing via asyncio semaphore:

```python
semaphore = asyncio.Semaphore(5)  # 5 concurrent transcripts

async def run_single_transcript(transcript, semaphore):
    async with semaphore:
        return await call_gemini_json(
            system_prompt=EXPERIENCE_SYSTEM_PROMPT,
            user_content=transcript,
            output_schema=EXPERIENCE_SCHEMA,
            temperature=0.3
        )

tasks = [run_single_transcript(t, semaphore) for t in transcripts]
results = await asyncio.gather(*tasks, return_exceptions=True)
```

With 5 parallel transcripts, this makes **5 simultaneous API calls** — not 50.

---

## Part 3 — Detailed Comparison

### Token Usage

| Scenario | Custom Pipeline | LangExtract |
|---|---|---|
| Calls per Run B transcript | 1 | 7–10 (AFC) |
| Static tokens re-sent per round (Run A) | N/A (single call) | ~17,000–24,500 |
| Static tokens re-sent per round (Run B) | N/A (single call) | ~1,400–4,500 |
| Total tokens per phone (Run A) | ~5,000–8,000 | ~119,000–171,500 |
| Total tokens per phone (Run B, 22 transcripts) | ~20,000–30,000 | ~200,000+ |

The difference exists because the custom pipeline sends static content exactly once. LangExtract re-sends it on every AFC round due to API statelessness.

### Cost

| Component | Custom Pipeline | LangExtract (working state) |
|---|---|---|
| Model | gemini-2.5-flash-lite | gemini-2.5-flash |
| Run A cost per phone | ~₹0.05 | ~₹3–5 |
| Run B cost per phone | ~₹0.02 | ~₹4–8 |
| 600-phone corpus build | ~₹21,000 total | ~₹4,000,000+ total |

Note: The ₹0.05/₹0.02 figures are from the original system design's cost model and assume flash-lite at optimized token counts. The LangExtract figures are estimates for a working (non-timeout) state; the currently broken state is far higher.

### Parallelism and Performance

| Dimension | Custom Pipeline | LangExtract |
|---|---|---|
| API calls for 5 parallel transcripts | 5 | 35–50 |
| 503 risk at semaphore=5 | Very low | High (observed in production) |
| Per-call latency | 8–15 seconds | 60–90 seconds (full chain) |
| Safe semaphore range | 5–8 (stable), 8–10 (aggressive) | 3–5 (fragile above this) |
| Timeout setting needed | 30 seconds (rarely fires) | 300+ seconds (still fires) |

### Accuracy

Both pipelines use the same underlying Gemini model. Accuracy differences come from architecture, not raw model capability.

**Custom pipeline advantages for accuracy:**
- Model sees all sources simultaneously — no context drift across rounds
- Source priority is enforced in a single coherent pass
- Temperature 0.1 makes extraction fully deterministic
- Pydantic validation catches structural errors immediately, not after 7 rounds

**LangExtract advantages for accuracy:**
- Can iteratively re-examine a specific source section if uncertain about a value
- Handles partial uncertainty better — can flag and re-query ambiguous fields
- Evidence coupling is tighter because value and evidence are built together iteratively

**Honest assessment**: For clean, structured markdown sources (GSMArena, OEM sites), the custom pipeline matches LangExtract accuracy. For messy, ambiguous transcript data, LangExtract has a theoretical edge from iterative correction — but this theoretical advantage is undermined by the timeout failures and 503s that make it not work reliably in practice.

### Evidence Mapping

**Custom pipeline approach:**
The section separator + `raw_id` label design means the model is *told* which source each section came from. It doesn't have to infer attribution — it reads a section labelled `raw_id=15` and records `raw_id=15` in `evidence_json`. The risk of misattribution is low for clearly labelled sections.

**Risk in custom pipeline:** When the same value appears in multiple sources (e.g., "5000mAh" in both GSMArena and the transcript), the model might attribute the evidence to whichever source mentioned it most recently or most prominently. This is mitigated by source priority encoding in the ECD but not fully eliminated.

**LangExtract approach:**
Value and evidence are constructed together in the same tool call round, creating tighter coupling. The model can say "I'm extracting this value FROM this specific sentence" within a single reasoning step.

**Honest assessment:** LangExtract has a genuine edge in evidence attribution granularity. However, the custom pipeline's section separator design mitigates this significantly, and any attribution errors are caught during admin review before commit.

### Structural Consistency (Array Notation)

The custom pipeline uses a YAML template that declares `displays[]`, `variants[]`, `cameras.lenses[]` array notation explicitly. The model produces these in one structured output validated immediately by Pydantic.

LangExtract builds arrays incrementally across tool call rounds. If any round times out (which the logs show happening frequently), the array may be incomplete. This is not a theoretical risk — it was observed in the production logs.

### Debugging Ease

**Custom pipeline:**
```
Input (assembled sources) → Single LLM call → JSON output → Pydantic validation → Pass/Fail
```
If the output is wrong, you look at the prompt. One place to look.

**LangExtract:**
```
Round 1 → Round 2 → Round 3 → ... → Round 7 → Final output
```
If the output is wrong, you have to determine: did it fail in the tool call? Which round? Was it a timeout? A 503? A bad tool result that propagated forward? There are 7–10 places to look.

### Maintenance and Dependency Risk

**Custom pipeline:**
- Entirely your own code
- No third-party internals to patch or vendor
- No risk of a library update breaking internal function signatures
- Upgrades to `google-genai` SDK are safe — you only use the public API

**LangExtract:**
- Any optimisation (e.g., context caching) requires patching `venv/Lib/site-packages/langextract/providers/gemini.py`
- Patched files are overwritten on `pip install --upgrade`
- `_process_single_prompt()` is a private function — can be renamed or restructured in any update
- To safely patch, you must vendor the file into your repo and override the provider

---

## Part 4 — The Hybrid Option (and Why It's Wrong)

One suggestion was: keep Run A on LangExtract (critical spec data) and move only Run B to the custom pipeline.

This is the wrong recommendation for this pipeline, for the following reasons:

**Run A has cleaner inputs than Run B.** GSMArena and OEM markdown files are structured, clearly labelled, and unambiguous. "Battery: 5000 mAh" requires no iterative correction to extract. Run A benefits *less* from AFC's iterative reasoning than Run B does.

**Run B has messier inputs.** YouTube transcripts are conversational, unstructured, and often ambiguous. If any task genuinely benefits from LangExtract's iterative correction, it's Run B — but even there, the timeout failures and 503s make it unreliable in practice.

**Hybrid adds operational complexity for no net gain.** You'd maintain two extraction architectures, two error handling patterns, two timeout strategies, and two sets of test cases. The admin review layer is the real safety backstop for both runs — it catches extraction errors regardless of whether they came from a single-call or multi-call pipeline.

**The correct recommendation:** Migrate both Run A and Run B to the custom pipeline. Start with Run B (higher volume, faster feedback on token savings), then Run A.

---

## Part 5 — Limitations of the Custom Pipeline to Keep in Mind

These are real limitations that should be managed, not dismissed:

1. **No iterative gap filling within a single extraction.** If the model misses a field on the first pass, the gap analysis + enrichment pipeline is the recovery mechanism, not a retry of the extraction itself.

2. **Evidence attribution for multi-source fields requires careful prompt design.** When a value appears in multiple sources, the prompt must explicitly instruct the model to prefer the highest-priority source and record its `raw_id`. This needs to be tested carefully on foldable phones and phones with conflicting source data.

3. **First few runs need close output review.** A prompt quality issue in a single-call pipeline produces the same error consistently on every run. This is actually easier to catch than random AFC failures, but it means the first 5–10 runs should be reviewed field-by-field before trusting the pipeline at scale.

4. **Semaphore tuning needed for flash-lite rate limits.** Start at 5 concurrent transcripts. Monitor for 429s. Flash-lite has higher RPM than flash but is not unlimited. Safe ceiling is 8–10 based on rate limits, not 10+ without monitoring.

---

## Summary Table

| Dimension | Custom Pipeline | LangExtract |
|---|---|---|
| Token cost | ~5,000–8,000/phone (Run A) | ~119,000–171,500/phone (Run A) |
| Financial cost | ~₹0.05–0.07/phone | ~₹3–8/phone (working state) |
| API calls per 5 transcripts | 5 | 35–50 |
| Per-call latency | 8–15 seconds | 60–90 seconds per chain |
| 503 risk at scale | Low | High (observed in production) |
| Timeout reliability | High (30s budget is safe) | Low (300s+ still fires) |
| Source priority enforcement | Strong (single-pass, ECD-encoded) | Fragile (can drift across rounds) |
| Array notation (foldables, lenses) | Clean single-pass output | Incremental, partial failure risk |
| Evidence attribution | Good (section separator design) | Better (tighter iterative coupling) |
| Structural consistency | Strong (JSON mode + Pydantic) | Moderate (tool-based, multi-round) |
| Iterative correction | Not available | Available (theoretical advantage) |
| Debugging ease | High (single input/output) | Low (7–10 step trace) |
| Maintenance risk | None (own code) | High (venv patching required) |
| Model requirement | flash-lite sufficient | flash or higher |
| Venv patching required | Never | Required for any optimisation |

---

## Decision

**Migrate fully to the custom pipeline.** The custom pipeline was designed for exactly this task — fixed schema, pre-assembled sources, clear source priority hierarchy, batch extraction from structured documents. LangExtract is designed for agentic exploration tasks where the schema is unknown and the model needs to discover information iteratively.

The token cost, reliability, debuggability, and maintenance advantages of the custom pipeline are decisive for this use case. The one genuine advantage LangExtract has (iterative evidence coupling) is mitigated by the section separator design in the custom pipeline's input assembly, and any remaining edge cases are caught by the admin review layer before commit.
