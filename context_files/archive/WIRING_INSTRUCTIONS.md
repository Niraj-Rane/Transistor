# Stage 2 Wiring Patch — extraction_run_b.py

Three small edits. All are surgical. No structural changes to the orchestrator.

---

## Edit 1 — Replace the `_STAGE2_SYSTEM_PROMPT` constant

The current `_STAGE2_SYSTEM_PROMPT = """..."""` block (the big triple-quoted
string near the top of the file, just below the `_STAGE2_MAX_INPUT_CANDIDATES`
constant) should be replaced wholesale with the contents of
`_STAGE2_SYSTEM_PROMPT_V2.py` (the body of the `_STAGE2_SYSTEM_PROMPT_V2`
constant in that file).

Two ways to do this:

**Option A (preferred — keep the old prompt for comparison):**
Rename the existing constant to `_STAGE2_SYSTEM_PROMPT_V1` and add the new
constant as `_STAGE2_SYSTEM_PROMPT` so the rest of the file does not need to
change. This makes it trivial to roll back by swapping the name.

**Option B (cleaner — overwrite in place):**
Replace the body of `_STAGE2_SYSTEM_PROMPT` directly with the V2 body.

Either works. Option A is safer for a first run on a sample phone.

---

## Edit 2 — Add the Stage 2 examples loader

Below the existing `_load_run_b_examples()` function (which loads Stage 1
examples), add a parallel loader for Stage 2:

```python
_EXAMPLES_MODULE_MAP_B_STAGE2: dict[str, str] = {
    "v2": "app.config.extraction_examples_run_b_v2_stage2",
}

_DEFAULT_SCHEMA_VERSION_B_STAGE2 = "v2"


@functools.lru_cache(maxsize=None)
def _load_run_b_stage2_examples(schema_version: str):
    """
    Loads RUN_B_STAGE2_EXAMPLES from the module for schema_version.
    Falls back to _DEFAULT_SCHEMA_VERSION_B_STAGE2 with a warning if not found.
    Mirrors _load_run_b_examples() but for the Stage 2 aggregator.

    Returns:
        (examples_list, actual_schema_version_used)
    """
    import importlib
    module_path = _EXAMPLES_MODULE_MAP_B_STAGE2.get(schema_version)
    if module_path is None:
        logger.warning(
            "_load_run_b_stage2_examples: schema_version=%r not in "
            "_EXAMPLES_MODULE_MAP_B_STAGE2. Falling back to %r.",
            schema_version, _DEFAULT_SCHEMA_VERSION_B_STAGE2,
        )
        module_path = _EXAMPLES_MODULE_MAP_B_STAGE2[_DEFAULT_SCHEMA_VERSION_B_STAGE2]
        schema_version = _DEFAULT_SCHEMA_VERSION_B_STAGE2
    mod = importlib.import_module(module_path)
    examples = getattr(mod, "RUN_B_STAGE2_EXAMPLES", [])
    return examples, schema_version
```

---

## Edit 3 — Prepend examples to Stage 2 `user_content`

Inside `_run_stage2_aggregation()`, locate the block that builds `user_content`.
Current code:

```python
        user_content = (
            f"Phone: {brand} {model_name}\n"
            f"Total candidates: {len(candidates_to_use)} "
            f"from {unique_transcript_count} transcripts\n\n"
            + "\n".join(lines)
        )
```

Replace with:

```python
        # Load Stage 2 few-shot examples (cached after first call)
        stage2_examples, _ = _load_run_b_stage2_examples(schema_version)
        few_shot_block = _build_few_shot_block(stage2_examples)

        candidates_block = (
            f"Phone: {brand} {model_name}\n"
            f"Total candidates: {len(candidates_to_use)} "
            f"from {unique_transcript_count} transcripts\n\n"
            + "\n".join(lines)
        )

        if few_shot_block:
            user_content = (
                f"FEW-SHOT EXAMPLES OF CORRECT AGGREGATION:\n\n"
                f"{few_shot_block}\n\n---\n\n"
                f"CANDIDATES TO AGGREGATE:\n\n{candidates_block}"
            )
        else:
            user_content = candidates_block
```

`_build_few_shot_block()` already exists in the file (used by Stage 1) and
handles the formatting — no need to reimplement it.

---

## Edit 4 — Drop the example file into config

Copy `extraction_examples_run_b_v2_stage2.py` (also in this patch directory)
to:

    D:\Antigravity\raw_pipeline_dev\admin_backend\app\config\extraction_examples_run_b_v2_stage2.py

No `__init__.py` edits needed (the existing config dir already has one).

---

## Verification checklist after applying

  [ ] `app/config/extraction_examples_run_b_v2_stage2.py` exists and imports cleanly
      (`python -c "from app.config.extraction_examples_run_b_v2_stage2 import RUN_B_STAGE2_EXAMPLES; print(len(RUN_B_STAGE2_EXAMPLES))"` should print 5)
  [ ] `_STAGE2_SYSTEM_PROMPT` body is the V2 text (or `_STAGE2_SYSTEM_PROMPT_V1` exists as backup)
  [ ] `_load_run_b_stage2_examples` is defined and uses `functools.lru_cache`
  [ ] `_run_stage2_aggregation` prepends `few_shot_block` to `user_content`
  [ ] One sample run on Edge 50 Fusion (or any phone with existing candidates) —
      Stage 1 reuses cached candidates so this is fast and cheap, only Stage 2
      re-runs with the new prompt.

## Expected before/after on Motorola Edge 50 Fusion

  Before patch: 90 final experiences
  After patch:  approximately 50-60 final experiences

  Camera count should stay roughly the same (~18-22 entries — those are real
  independent aspects). The drop happens in Software (4→2), Audio (3→1),
  Haptics (3→1), Battery (5→3), Thermal (2→1), and especially OVERALL (7→2).
  Spec-fact leakage (lines 70, 84, parts of 87) should disappear entirely.

If the count comes out far below 50 the prompt is over-merging; far above 70
it is under-merging. Either outcome is a signal that one of the examples
needs adjustment, not the prompt rules.
