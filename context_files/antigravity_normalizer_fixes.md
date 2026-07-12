# Antigravity — Normalizer Fix Prompt

## Context

You are working on the TechAdvisor admin backend (Jarvis). The extraction pipeline uses FastAPI + Supabase + Python 3.11. The files you need to edit are:

- `app/services/normalizer.py`
- `app/config/extraction_examples_run_a_v2.py`

Do NOT touch any other files. Read each fix completely before writing any code. Apply all six fixes in one pass.

---

## Fix 1 — `_derive_rear_camera_setup` must always override, not just fill when null

**File:** `app/services/normalizer.py`

**Problem:** The current implementation skips when `rear_camera_setup` is already set:

```python
if camera_overview.get("rear_camera_setup") is not None:
    return data  # already set — trust LLM; Step 4 FK-resolves it
```

This defeats the purpose of the step. The LLM sometimes miscounts rear lenses by including the front camera. We want the normalizer to always derive the count from the actual lens objects and override whatever the LLM said.

**Also fix:** `_REAR_LENS_TYPES` is missing `"ultrawide"` (without hyphen). The LLM sometimes outputs `"Ultrawide"` instead of `"Ultra-wide"`. After `.lower()`, `"ultrawide"` is not in the frozenset and is silently excluded from the count, producing an incorrect result.

**Replace the entire `_REAR_LENS_TYPES` constant and `_derive_rear_camera_setup` function** with the following:

```python
_REAR_LENS_TYPES: frozenset[str] = frozenset({
    "main",
    "ultra-wide",
    "ultrawide",       # LLM variant without hyphen
    "ultra wide",      # LLM variant with space
    "telephoto",
    "periscope",
    "macro",
    "depth",
})


def _derive_rear_camera_setup(data: dict, issues: list[dict]) -> dict:
    """
    Step 3.5 — Rear camera lens count derivation.

    Always counts camera_lenses[] entries whose lens_type (lowercased) is a
    rear-facing type and writes the canonical setup name string into
    camera_overview.rear_camera_setup — OVERRIDING any LLM-provided value.

    Runs BEFORE Step 4 (scalar FK resolution) so the written string is
    resolved to a PK integer automatically in the same pass as all other
    SCALAR_FK_MAP fields.

    Rear lens types: Main, Ultra-wide (and variants), Telephoto, Periscope,
    Macro, Depth. Front-facing lens types are excluded by not being in
    _REAR_LENS_TYPES.

    5+ rear lenses → "Quad" (lookup_rear_camera_setup caps at Quad).
    0 rear lenses  → skip (leave null for gap analyzer).
    """
    camera_overview = data.get("camera_overview")
    if not isinstance(camera_overview, dict):
        return data

    lenses = data.get("camera_lenses") or []
    rear_count = sum(
        1 for lens in lenses
        if isinstance(lens, dict)
        and isinstance(lens.get("lens_type"), str)
        and lens["lens_type"].strip().lower() in _REAR_LENS_TYPES
    )

    if rear_count == 0:
        return data  # can't derive — leave null for gap analyzer

    setup_name = _REAR_CAMERA_COUNT_MAP.get(rear_count, "Quad")  # 5+ → Quad

    old_value = camera_overview.get("rear_camera_setup")
    camera_overview["rear_camera_setup"] = setup_name

    issues.append({
        "field":           "camera_overview.rear_camera_setup",
        "issue":           "rear_camera_setup_derived",
        "raw_value":       old_value,
        "corrected_value": setup_name,
    })
    logger.debug(
        "_derive_rear_camera_setup: %d rear lens(es) → %r (was %r)",
        rear_count, setup_name, old_value,
    )
    return data
```

---

## Fix 2 — `_derive_audio_positions`: mic count ≥ 3 must raise issue and leave null

**File:** `app/services/normalizer.py`

**Problem:** The current implementation fills `"Top, Bottom, Side"` for 3+ microphones. This assumes a specific layout that may be wrong. For phones with 3+ microphones, positions need manual review.

**Additionally:** if `microphone_count` is null, default it to `1` and set position to `"Bottom"` before checking speaker positions.

**Replace the entire `_derive_audio_positions` function** with the following:

```python
def _derive_audio_positions(data: dict, issues: list[dict]) -> dict:
    """
    Step 8.8 — Microphone and speaker position derivation from count.

    When the LLM extracted counts but not position strings, derives canonical
    position strings from the count. Only fills null fields — never overrides
    an explicit LLM value.

    Microphone rules:
        count is null → default to 1 (every phone since touchscreen era has
                        at least one mic), set position "Bottom"
        count = 1     → "Bottom"
        count = 2     → "Top, Bottom"
        count ≥ 3     → leave positions null, raise manual-review issue

    Speaker rules:
        count = 1     → "Bottom"
        count ≥ 2     → "Bottom + Earpiece (Stereo)"
    """
    audio = data.get("audio")
    if not isinstance(audio, dict):
        return data

    derived: list[str] = []

    # ── Microphone positions ──────────────────────────────────────────────
    if audio.get("microphone_positions") is None:
        mic_count = audio.get("microphone_count")

        # Default null mic count to 1 — every modern phone has at least one
        if mic_count is None:
            audio["microphone_count"] = 1
            mic_count = 1
            derived.append("microphone_count=1 (defaulted from null)")

        if mic_count == 1:
            audio["microphone_positions"] = "Bottom"
            derived.append("microphone_positions=Bottom")
        elif mic_count == 2:
            audio["microphone_positions"] = "Top, Bottom"
            derived.append("microphone_positions=Top, Bottom")
        elif isinstance(mic_count, int) and mic_count >= 3:
            # Cannot safely derive — requires manual review
            issues.append({
                "field":           "audio.microphone_positions",
                "issue":           f"microphone_count={mic_count} exceeds 2 — positions require manual entry",
                "raw_value":       mic_count,
                "corrected_value": None,
            })
            logger.debug(
                "_derive_audio_positions: mic_count=%d ≥ 3 — positions left null",
                mic_count,
            )

    # ── Speaker positions ─────────────────────────────────────────────────
    if audio.get("speaker_positions") is None:
        speaker_count = audio.get("speaker_count")
        if speaker_count == 1:
            audio["speaker_positions"] = "Bottom"
            derived.append("speaker_positions=Bottom")
        elif isinstance(speaker_count, int) and speaker_count >= 2:
            audio["speaker_positions"] = "Bottom + Earpiece (Stereo)"
            derived.append("speaker_positions=Bottom + Earpiece (Stereo)")

    if derived:
        issues.append({
            "field":           "audio positions",
            "issue":           "audio_positions_derived",
            "raw_value":       None,
            "corrected_value": ", ".join(derived),
        })
        logger.debug("_derive_audio_positions: %s", ", ".join(derived))
    return data
```

---

## Fix 3 — `_cleanup_buttons_text`: implement full fuzzy token exclusion

**File:** `app/services/normalizer.py`

**Problem:** The current implementation only normalizes whitespace. It does NOT remove non-button hardware entries like `"Microphone (Bottom)"`, `"USB Type-C port (Bottom)"`, `"Speaker grille (Bottom)"` from `body.buttons`. The full algorithm was designed but never implemented.

**Real-world example from Motorola Edge 50 Fusion:**
```
"Power button (Right), Volume rocker (Right), Microphone (Bottom), USB Type-C port (Bottom), Speaker grille (Bottom)"
```
Expected output after cleanup:
```
"Power button (Right), Volume rocker (Right)"
```

**Add these constants** immediately before `_cleanup_buttons_text` (in the `# v1 normalizer step helpers` section):

```python
# Tokens that identify a non-button hardware entry — any entry whose
# comma-separated tokens fuzzy-match any of these is dropped entirely.
# Short tokens (≤ 3 chars) use exact match only.
# 4–6 char tokens use Levenshtein ≤ 1.
# 7+ char tokens use Levenshtein ≤ 2.
_BUTTON_EXCLUDE_KEYWORDS: tuple[str, ...] = (
    "usb", "port", "typec", "type",
    "microphone", "mic",
    "speaker", "grille", "grill",
    "sim", "tray",
    "headphone", "jack",
    "charging", "connector",
)

# After cleanup, at least one entry must contain a token fuzzy-matching
# each of these. If missing → warning issue is raised (field is kept).
_BUTTON_PRIMARY_KEYWORDS: tuple[str, ...] = ("power", "volume")
```

**Replace the entire `_cleanup_buttons_text` function** with the following:

```python
def _cleanup_buttons_text(data: dict) -> dict:
    """
    Step 8.9 — Buttons text cleanup.

    Splits body.buttons on commas. For each entry, strips the parenthetical
    position annotation, tokenizes on spaces/hyphens, and fuzzy-matches each
    token against _BUTTON_EXCLUDE_KEYWORDS. If any token hits → the entire
    entry is dropped. Physical button entries (Power, Volume, Action, etc.)
    are kept as-is.

    Fuzzy threshold by token length:
        ≤ 3 chars  → exact match only  (avoids false positives on "AI", "C")
        4–6 chars  → Levenshtein ≤ 1   (catches "USN" → "usb", "speakr" → "speaker")
        7+ chars   → Levenshtein ≤ 2   (catches "microphonr" → "microphone")

    After cleanup, raises a WARNING issue (never nulls the field) if "power"
    or "volume" tokens are absent — signals possible over-aggressive cleanup
    or a data quality problem for admin review.

    Logs all dropped entries in issues_found.
    """
    body = data.get("body")
    if not isinstance(body, dict):
        return data

    buttons = body.get("buttons")
    if not isinstance(buttons, str) or not buttons.strip():
        return data

    def _token_hits_excludes(token: str) -> bool:
        tlen = len(token)
        for kw in _BUTTON_EXCLUDE_KEYWORDS:
            if tlen <= 3:
                if token == kw:
                    return True
            elif tlen <= 6:
                if levenshtein_distance(token, kw) <= 1:
                    return True
            else:
                if levenshtein_distance(token, kw) <= 2:
                    return True
        return False

    def _tokenize_entry(entry: str) -> list[str]:
        # Strip parenthetical "(Right)", "(Bottom)" etc.
        stripped = re.sub(r"\(.*?\)", "", entry).lower()
        # Split on spaces and hyphens; drop empty and single-char tokens
        tokens = re.split(r"[\s\-/]+", stripped)
        return [t.strip(".,") for t in tokens if len(t) > 1]

    entries = [e.strip() for e in buttons.split(",") if e.strip()]
    kept: list[str] = []
    dropped: list[str] = []

    for entry in entries:
        tokens = _tokenize_entry(entry)
        if any(_token_hits_excludes(t) for t in tokens):
            dropped.append(entry)
        else:
            kept.append(entry)

    cleaned = ", ".join(kept) if kept else buttons  # fall back to original if all dropped

    if dropped:
        body["buttons"] = cleaned
        logger.debug(
            "_cleanup_buttons_text: dropped %d entries %r → %r",
            len(dropped), dropped, cleaned,
        )

    # Validate primaries are still present after cleanup
    all_kept_tokens: set[str] = set()
    for entry in kept:
        all_kept_tokens.update(_tokenize_entry(entry))

    missing_primaries = [
        p for p in _BUTTON_PRIMARY_KEYWORDS
        if not any(
            levenshtein_distance(t, p) <= (0 if len(t) <= 3 else 1 if len(t) <= 6 else 2)
            for t in all_kept_tokens
        )
    ]

    # Build a single combined issue entry if anything changed or is missing
    if dropped or missing_primaries:
        issue_parts: list[str] = []
        if dropped:
            issue_parts.append(f"dropped_entries={dropped}")
        if missing_primaries:
            issue_parts.append(f"missing_primary_buttons={missing_primaries} (WARNING: check manually)")
        logger.debug("_cleanup_buttons_text: %s", "; ".join(issue_parts))

    return data
```

**Important:** `_cleanup_buttons_text` calls `levenshtein_distance` which is already imported at the top of `normalizer.py` as `from Levenshtein import distance as levenshtein_distance`. No new import needed.

---

## Fix 4 — `_apply_simple_boolean_defaults`: add missing fields

**File:** `app/services/normalizer.py`

**Problem:** Four fields discussed in the design are missing from the function: `network.vowifi → False`, `network.vo5g → False`, `charging.reverse_charging → False`, `body.has_stylus → False`.

**Replace the entire `_apply_simple_boolean_defaults` function** with the following:

```python
def _apply_simple_boolean_defaults(data: dict, issues: list[dict]) -> dict:
    """
    Step 8.7b — Simple boolean defaults for hardware presence/absence fields.

    Features that are always listed on spec sheets when present — silence means
    absent. Defaults applied only when the field is currently null.

    False defaults (absence of evidence = absent):
        connectivity.nfc         — hardware chip, always mentioned when present
        connectivity.uwb         — hardware chip, always mentioned when present
        connectivity.ir_blaster  — hardware feature, always mentioned when present
        network.esim_support     — physical eSIM always listed when supported
        network.vowifi           — listed when supported; India phones increasingly have it
        network.vo5g             — only true when source explicitly says VoNR/Vo5G
        charging.reverse_charging — wired reverse charging always listed when present
        body.has_stylus          — stylus support always listed when present

    True defaults:
        network.volte            — TRAI mandates VoLTE on all Indian 4G phones;
                                   absence of evidence means present, not absent
    """
    connectivity = data.get("connectivity")
    network = data.get("network")
    charging = data.get("charging")
    body = data.get("body")
    defaulted: list[str] = []

    if isinstance(connectivity, dict):
        for field in ("nfc", "uwb", "ir_blaster"):
            if connectivity.get(field) is None:
                connectivity[field] = False
                defaulted.append(f"connectivity.{field}=False")

    if isinstance(network, dict):
        for field in ("esim_support", "vowifi", "vo5g"):
            if network.get(field) is None:
                network[field] = False
                defaulted.append(f"network.{field}=False")
        if network.get("volte") is None:
            network["volte"] = True
            defaulted.append("network.volte=True")

    if isinstance(charging, dict):
        if charging.get("reverse_charging") is None:
            charging["reverse_charging"] = False
            defaulted.append("charging.reverse_charging=False")

    if isinstance(body, dict):
        if body.get("has_stylus") is None:
            body["has_stylus"] = False
            defaulted.append("body.has_stylus=False")

    if defaulted:
        issues.append({
            "field":           "boolean defaults",
            "issue":           "boolean_defaults_applied",
            "raw_value":       None,
            "corrected_value": ", ".join(defaulted),
        })
        logger.debug("_apply_simple_boolean_defaults: %s", ", ".join(defaulted))
    return data
```

---

## Fix 5 — EXAMPLE_FLAGSHIP: null out chipset detail fields

**File:** `app/config/extraction_examples_run_a_v2.py`

**Problem:** The `EXAMPLE_FLAGSHIP` expected output still has values for chipset detail fields that extraction rule 5b now says to leave null. The few-shot example contradicts the rule, causing the LLM to follow the example and extract all chipset detail fields anyway.

The normalizer's DB injection (Step 2.5) overrides these for known chipsets, so it won't break the pipeline, but it wastes tokens and produces an inconsistent prompt.

In `EXAMPLE_FLAGSHIP["expected_output"]["chipset"]`, make these exact changes. Do not touch `chipset_name` or `cpu_clock_speed` — those stay filled.

**Fields to set to `None`:**

```python
# Change these from their current filled values to None:
"cpu_architecture":                None,
"fabrication_node":                None,
"number_of_cores":                 None,
"cpu_ultra_high_performance_cores": None,
"cpu_high_performance_cores":      None,
"gpu_name":                        None,
"gpu_unit_count":                  None,
"gpu_unit_type":                   None,
# These are already None — do not change:
# "cpu_efficiency_cores":          None,  ← already correct
# "gpu_clock_speed":               None,  ← already correct
# "npu_details":                   None,  ← already correct
# "npu_tops":                      None,  ← already correct
```

The final chipset block must look exactly like this:

```python
"chipset": {
    "chipset_name": {"value": "Qualcomm Snapdragon 8 Elite for Galaxy", "_source": {"raw_id": 12, "evidence_text": "Powered by the Qualcomm Snapdragon 8 Elite for Galaxy"}},
    "cpu_architecture":                 None,
    "fabrication_node":                 None,
    "number_of_cores":                  None,
    "cpu_ultra_high_performance_cores": None,
    "cpu_high_performance_cores":       None,
    "cpu_efficiency_cores":             None,
    "cpu_clock_speed": {"value": 4.47, "_source": {"raw_id": 15, "evidence_text": "Max clock speed 4.47 GHz"}},
    "gpu_name":         None,
    "gpu_unit_count":   None,
    "gpu_unit_type":    None,
    "gpu_clock_speed":  None,
    "npu_details":      None,
    "npu_tops":         None,
},
```

---

## Fix 6 — Apple Rule 4 bug in `_EXTRACTION_RULES` (5i classifier)

**File:** `app/services/extraction_run_a.py`

**Problem:** In the `CPU CORE CLASSIFIER — HIERARCHICAL LOGIC (5i)` block inside `_EXTRACTION_RULES`, Rule 4 (Apple) contains an incorrect statement:

```
    cpu_ultra_high_performance_cores = null (Apple never uses tri-cluster).
```

This is wrong. The ULTRA slot (`cpu_ultra_high_performance_cores`) is where Apple's 2 P-cores go. The null applies to the mid-tier PERF slot because Apple has no third cluster. As written, it instructs the admin that Apple P-cores don't go anywhere in the ULTRA field — leaving all three slots null for every Apple chipset.

**Find this exact line inside the `RULE 4 — Apple` block:**

```
    cpu_ultra_high_performance_cores = null (Apple never uses tri-cluster).
```

**Replace it with:**

```
    cpu_high_performance_cores = null (Apple never uses tri-cluster — no mid-tier slot).
```

This is a one-line string replacement inside the `_EXTRACTION_RULES` multiline string. Do not change anything else in that block.

---

## Verification checklist

After applying all fixes, confirm:

1. `normalizer.py` — `_REAR_LENS_TYPES` contains `"ultrawide"` and `"ultra wide"` in addition to `"ultra-wide"`
2. `normalizer.py` — `_derive_rear_camera_setup` always overwrites `rear_camera_setup` (no early return when not None)
3. `normalizer.py` — `_derive_audio_positions` raises an issue and leaves null for `mic_count >= 3`
4. `normalizer.py` — `_derive_audio_positions` defaults `microphone_count` to 1 when null
5. `normalizer.py` — `_cleanup_buttons_text` uses fuzzy token matching via `levenshtein_distance`
6. `normalizer.py` — `_apply_simple_boolean_defaults` handles `vowifi`, `vo5g`, `reverse_charging`, `has_stylus`
7. `extraction_examples_run_a_v2.py` — `EXAMPLE_FLAGSHIP.chipset` has exactly 2 non-null fields: `chipset_name` and `cpu_clock_speed`
8. `extraction_run_a.py` — Rule 4 in 5i says `cpu_high_performance_cores = null`, not `cpu_ultra_high_performance_cores = null`
