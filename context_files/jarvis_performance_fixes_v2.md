# Jarvis UI Performance Fixes — v2 (Verified)
**Target: 7 minutes → ~2–3 seconds load time**

Verified by two independent audits of the live codebase and uvicorn logs.
Apply fixes in the order listed. Each section states exactly what file to touch and what to change.

---

## Context

Two completely separate systems both involve lookup tables — do not confuse them:

- **`LOOKUP_CACHE` in `normalizer.py`** — in-memory dict built at startup, used exclusively by `run_normalisation` to resolve LLM strings → PKs with zero DB calls per phone. Required by the normalization pipeline. Has nothing to do with the Jarvis UI.
- **`GET /admin/lookup/values` in `admin_lookup.py`** — live DB endpoint called by the Jarvis UI to populate edit-mode dropdowns. Completely separate from `LOOKUP_CACHE`.

Fix 3 speeds up `LOOKUP_CACHE` startup loading. Fixes 1, 2, 4 fix the Jarvis UI endpoint performance. They do not interact.

---

## Fix 1 — SQL: resync stale `pending_staging_values` counter

**Run directly against the database. Not a migration — one-time data fix.**

**Problem:** `final_merged_json.pending_staging_values = 0` and `ready_for_commit = TRUE` for `url_registry_id=2026`, but there are 66 actual pending rows in `lookup_value_staging`. The commit gate is open when it should be hard-blocked. The GateBar reads the stale cached value so the admin sees no staging badge and a green ready-to-commit state.

```sql
UPDATE pipeline.final_merged_json fmj
SET
    pending_staging_values = (
        SELECT COUNT(*)
        FROM pipeline.lookup_value_staging lvs
        WHERE lvs.url_registry_id = fmj.url_registry_id
          AND lvs.status = 'pending_review'
    ),
    ready_for_commit = CASE
        WHEN (
            SELECT COUNT(*)
            FROM pipeline.lookup_value_staging lvs
            WHERE lvs.url_registry_id = fmj.url_registry_id
              AND lvs.status = 'pending_review'
        ) > 0 THEN FALSE
        ELSE ready_for_commit
    END;
```

**Verify after running:**

```sql
SELECT
    final_id,
    url_registry_id,
    pending_staging_values,
    ready_for_commit,
    (
        SELECT COUNT(*) FROM pipeline.lookup_value_staging lvs
        WHERE lvs.url_registry_id = fmj.url_registry_id
          AND lvs.status = 'pending_review'
    ) AS actual_pending
FROM pipeline.final_merged_json fmj;
```

`pending_staging_values` and `actual_pending` must match for every row. `ready_for_commit` must be `FALSE` for any phone with `actual_pending > 0`.

---

## Fix 2 — `useJarvisSession.ts`: fix StrictMode double-mount

**File:** `src/components/admin/jarvis/useJarvisSession.ts`

**Problem:** React StrictMode runs `effect → cleanup → effect` synchronously in dev. `bootedRef.current = false` in cleanup resets the guard right before the second mount fires, allowing `bootstrap()` to run twice. Result: 2 orphaned sessions created (`session_id=28` and `session_id=29` visible in logs) and 4 redundant `fetch_approval_package` calls on every Jarvis page load.

**Find the cleanup `return` inside the `useEffect`:**

```ts
return () => {
  cancelled = true
  const sid = sessionIdRef.current
  if (sid != null) {
    adminApi('/approval/session/close', {
      method: 'POST',
      body:   { session_id: sid, outcome: 'deferred' },
    }).catch(() => { /* swallow — session close is best effort */ })
  }
  reset()
  bootedRef.current = false   // ← REMOVE THIS LINE
}
```

**Remove `bootedRef.current = false` entirely.** The ref must stay `true` for the component's full lifetime — resetting it in cleanup defeats its purpose under StrictMode. Result:

```ts
return () => {
  cancelled = true
  const sid = sessionIdRef.current
  if (sid != null) {
    adminApi('/approval/session/close', {
      method: 'POST',
      body:   { session_id: sid, outcome: 'deferred' },
    }).catch(() => { /* swallow — session close is best effort */ })
  }
  reset()
}
```

No other changes to this file.

---

## Fix 3 — `admin_lookup.py`: wrap ALL supabase calls in `asyncio.to_thread`

**File:** `app/api/admin_lookup.py`

**Problem:** Every endpoint in this file calls supabase-py synchronously inside `async def` without `asyncio.to_thread`. Supabase-py is a synchronous library. Calling it directly inside `async def` blocks the entire event loop — while one supabase call is in flight, uvicorn cannot process any other incoming request at all. This is why the logs show requests serialising so cleanly: they are literally blocking the event loop, not just queueing. `approval.py` wraps all calls correctly; `admin_lookup.py` never did. Without this fix, Fix 4's parallelisation does nothing.

**Add `import asyncio` at the top of the file** if not already present.

**Important:** `_validate_lookup_table` raises `HTTPException(400)` and is CPU-only. Leave it OUTSIDE the `asyncio.to_thread` lambda — do not accidentally move it inside.

**Wrap every supabase call in the file. There are five affected endpoints:**

### `get_brands`

```python
# BEFORE
result = (
    get_client()
    .schema("pipeline")
    .table("url_registry")
    .select("brand")
    .execute()
)

# AFTER
result = await asyncio.to_thread(
    lambda: get_client()
    .schema("pipeline")
    .table("url_registry")
    .select("brand")
    .execute()
)
```

### `get_models`

```python
# BEFORE
result = (
    get_client()
    .schema("pipeline")
    .table("url_registry")
    .select("url_id, model_name, status")
    .eq("brand", brand)
    .execute()
)

# AFTER
result = await asyncio.to_thread(
    lambda: get_client()
    .schema("pipeline")
    .table("url_registry")
    .select("url_id, model_name, status")
    .eq("brand", brand)
    .execute()
)
```

### `get_sites`

```python
# BEFORE
result = (
    get_client()
    .schema("pipeline")
    .table("url_registry")
    .select("url_id, site_name, status, lookup_source_registry(display_name)")
    .eq("brand", brand)
    .eq("model_name", model)
    .execute()
)

# AFTER
result = await asyncio.to_thread(
    lambda: get_client()
    .schema("pipeline")
    .table("url_registry")
    .select("url_id, site_name, status, lookup_source_registry(display_name)")
    .eq("brand", brand)
    .eq("model_name", model)
    .execute()
)
```

### `get_lookup_schema`

```python
# BEFORE
result = (
    get_client()
    .rpc(
        "get_lookup_table_schema",
        {"p_schema": schema_name, "p_table": table_name},
    )
    .execute()
)

# AFTER
result = await asyncio.to_thread(
    lambda: get_client()
    .rpc(
        "get_lookup_table_schema",
        {"p_schema": schema_name, "p_table": table_name},
    )
    .execute()
)
```

### `insert_lookup_value`

```python
# BEFORE
result = (
    get_client()
    .schema(schema_name)
    .table(table_name)
    .insert(req.row_data)
    .execute()
)

# AFTER
result = await asyncio.to_thread(
    lambda: get_client()
    .schema(schema_name)
    .table(table_name)
    .insert(req.row_data)
    .execute()
)
```

**Verify after applying:** the file must have zero bare supabase `.execute()` calls outside `asyncio.to_thread`. Search for `.execute()` in the file — every occurrence must be inside a `lambda:` that is inside `asyncio.to_thread(...)`.

---

## Fix 4 — `GET /admin/lookup/values`: parallel I/O + module-level schema cache

**File:** `app/api/admin_lookup.py`

**Problem:** After Fix 3 unblocks the event loop, the 3 I/O calls inside `get_lookup_values` still run sequentially (~1.5s each = ~4.5s per call). Also `get_lookup_table_schema` RPC is called on every request just to detect the PK column — schema is invariant per table and is pure waste to re-fetch every time.

### 4a — Add module-level schema cache

Add this immediately after `_ALLOWED_LOOKUP_TABLES` is defined (before `_PG_TYPE_MAP`):

```python
# Schema RPC result cache — populated on first call per table, cleared on cache/refresh.
# Lookup table schema never changes without a migration + restart, so no TTL needed.
_SCHEMA_CACHE: dict[str, list] = {}
```

### 4b — Replace the entire body of `get_lookup_values`

Keep the function signature and docstring unchanged. Replace only the implementation:

```python
@router.get("/lookup/values")
async def get_lookup_values(
    table:  str = Query(..., description="Fully qualified table name, e.g. mobile_specs.lookup_camera_features"),
    column: str = Query(..., description="Column to return values for, e.g. feature_name"),
):
    """
    Returns all existing canonical values for one column in a lookup table,
    plus any pending `inserted_new` staging rows for the same table so that
    values staged earlier in the same review session appear immediately.

    Response shape:
        {
          "table":   "mobile_specs.lookup_camera_features",
          "column":  "feature_name",
          "values": [
            { "id": 1, "value": "OIS",           "source": "committed" },
            { "id": null, "value": "Macro mode", "source": "pending_staging" }
          ],
          "includes_pending_staging": true
        }
    """
    schema_name, table_name = _validate_lookup_table(table)

    # --- Schema: from cache or RPC (schema is invariant per table) ---
    async def _fetch_schema() -> list:
        if table not in _SCHEMA_CACHE:
            try:
                result = await asyncio.to_thread(
                    lambda: get_client()
                    .rpc(
                        "get_lookup_table_schema",
                        {"p_schema": schema_name, "p_table": table_name},
                    )
                    .execute()
                )
                _SCHEMA_CACHE[table] = result.data or []
            except Exception as e:
                logger.warning(
                    "get_lookup_values: schema RPC failed for %s: %s "
                    "— row IDs will be null.", table, e,
                )
                # Do NOT cache on failure if you want retry-on-next-call behaviour.
                # Current behaviour: cache empty list so thundering-herd retries are avoided.
                # Trade-off: a transient failure permanently nulls row IDs until cache/refresh.
                _SCHEMA_CACHE[table] = []
        return _SCHEMA_CACHE[table]

    # --- Run all 3 I/O calls in parallel ---
    try:
        committed_result, schema_rows, staging_result = await asyncio.gather(
            asyncio.to_thread(
                lambda: get_client()
                .schema(schema_name)
                .table(table_name)
                .select("*")
                .execute()
            ),
            _fetch_schema(),
            asyncio.to_thread(
                lambda: get_client()
                .schema("pipeline")
                .table("lookup_value_staging")
                .select("staging_id, extracted_value")
                .eq("target_lookup_table", table)
                .eq("status", "inserted_new")
                .execute()
            ),
        )
    except Exception as e:
        logger.error(
            "get_lookup_values: parallel fetch failed (table=%s): %s", table, e
        )
        raise HTTPException(status_code=500, detail=f"DB error querying {table}: {e}")

    committed_rows = committed_result.data or []

    # Resolve PK column from cached schema
    pk_col: str | None = next(
        (r["column_name"] for r in schema_rows if r.get("is_pk")),
        None,
    )
    if not pk_col:
        logger.warning(
            "get_lookup_values: could not resolve PK column for %s "
            "— row IDs will be null.", table
        )

    values = []
    for row in committed_rows:
        val = row.get(column)
        if val is None:
            continue
        values.append({
            "id":     row.get(pk_col) if pk_col else None,
            "value":  val,
            "source": "committed",
        })

    # Union with pending staging rows, deduplicating
    staging_rows = staging_result.data or []
    committed_vals = {v["value"] for v in values}
    for srow in staging_rows:
        extracted = srow.get("extracted_value")
        if extracted and extracted not in committed_vals:
            values.append({
                "id":     None,
                "value":  extracted,
                "source": "pending_staging",
            })
            committed_vals.add(extracted)

    return {
        "table":                    table,
        "column":                   column,
        "values":                   values,
        "includes_pending_staging": True,
    }
```

### 4c — Clear `_SCHEMA_CACHE` on cache refresh

**File:** `app/api/extraction.py`

Find the `POST /extraction/cache/refresh` endpoint handler. At the very top of its body, before the `build_lookup_cache()` call, add:

```python
from app.api.admin_lookup import _SCHEMA_CACHE
_SCHEMA_CACHE.clear()
logger.info("cache/refresh: _SCHEMA_CACHE cleared.")
```

---

## Fix 5 — `build_lookup_cache`: sequential → parallel with semaphore

**File:** `app/services/normalizer.py`

**Problem:** `build_lookup_cache()` fetches 44 lookup tables one at a time with `await asyncio.to_thread(...)` in a `for` loop. Takes ~112 seconds on every startup and every `uvicorn` reload during development.

**Important:** This fix is only for startup speed. The `LOOKUP_CACHE` still loads at startup as before — it is still required by the normalization pipeline before any `run_normalisation` call. You are only making it load faster. Expected result after fix: ~8–12 seconds instead of 112 seconds (realistic for ap-south-1 from India with 10-wide concurrency).

**Find this exact block inside `build_lookup_cache()`:**

```python
for table_path in all_table_paths:
    try:
        await asyncio.to_thread(_load_one_table, table_path)
    except Exception as exc:
        logger.error(
            "build_lookup_cache: failed to load table_path=%r: %s",
            table_path, exc,
        )
```

**Replace with:**

```python
_sem = asyncio.Semaphore(10)  # cap concurrent Supabase connections to free-tier safe limit

async def _load_safe(table_path: str) -> None:
    async with _sem:
        try:
            await asyncio.to_thread(_load_one_table, table_path)
        except Exception as exc:
            logger.error(
                "build_lookup_cache: failed to load table_path=%r: %s",
                table_path, exc,
            )

await asyncio.gather(*[_load_safe(tp) for tp in all_table_paths])
```

No other changes to this function or anywhere else in `normalizer.py`.

---

## Fix 6 — `JsonRenderedView.tsx`: collapse sections by default

**File:** `src/components/admin/jarvis/json/JsonRenderedView.tsx`

**Problem:** The `Section` component has `defaultOpen = true`. This means on Jarvis load, every section is open, every `FieldRow` mounts, and every FK `useQuery` (with `enabled: !!fkInfo`) fires immediately — producing the 44-call simultaneous burst visible in the logs.

**Do NOT change `FieldRow`'s `useQuery` or add an `isEditing` state.** The `editing` state in `FieldRow` only covers scalar inline editing and never flips to `true` for array FK fields. Gating `enabled` on `editing` would permanently break `lookupMap` for all array FK pills (`camera_features`, `audio_codecs`, `display_features`, `wifi_technologies`, `location_services`, `usb_features`, `stabilization`, etc.) — they would show as raw integer IDs forever. Do not do this.

**The correct fix is one line.** Find the `Section` component definition:

```tsx
function Section({
  title,
  children,
  defaultOpen = true,   // ← change this
  ...
}: { ... }) {
```

**Change `defaultOpen = true` to `defaultOpen = false`:**

```tsx
function Section({
  title,
  children,
  defaultOpen = false,   // ← was true
  ...
}: { ... }) {
```

That is the entire change. Do not modify anything else in this file.

**Behaviour after fix:**
- Jarvis left panel loads instantly — sections are collapsed, no `FieldRow`s mount, zero `/admin/lookup/values` calls fire on load.
- Admin clicks to open a section — the 8–12 FK fields in that section fire their `useQuery` calls. With Fixes 3 and 4 applied, each resolves in ~1.5s (parallel, non-blocking). React Query's `staleTime: 10 * 60 * 1000` means opening other sections later in the same review session is mostly free.
- This is correct UX — the admin always opens the section they want to review first. The one-time per-section cost (~1.5s) is imperceptible as normal loading behaviour.

---

## Verification checklist

Apply all six fixes, restart the backend, hard-reload the frontend, then confirm:

- [ ] **Fix 1 (SQL):** Staging badge on GateBar shows `66` for Motorola Edge 50 Fusion, not `0`. `ready_for_commit` pill is not green.
- [ ] **Fix 2 (bootedRef):** Uvicorn logs show exactly one `POST /approval/session/start` per Jarvis page load, not two.
- [ ] **Fix 3 (to_thread):** All five endpoints in `admin_lookup.py` have zero bare `.execute()` calls outside `asyncio.to_thread`. Search for `.execute()` to confirm.
- [ ] **Fix 4 (parallel + cache):** A single `/admin/lookup/values` call returns in ~1.5s (check browser Network tab). Second call for the same table (open a different staging card) returns instantly with no network request.
- [ ] **Fix 5 (build_lookup_cache):** `build_lookup_cache: complete` log line appears within ~10s of server start.
- [ ] **Fix 6 (defaultOpen):** Jarvis left panel renders with all sections collapsed. No `/admin/lookup/values` requests appear in uvicorn logs on page load. Opening a section triggers its FK queries. Array FK pills (e.g. `camera_features`) show human-readable names, not raw integers.

---

## Deferred (do not apply now)

These are real issues identified during the audit but not critical for the current fix scope:

**`/approval/sources/{url_registry_id}` — 6 sequential queries adding ~12s to first source-tab open.** Steps 4 (videos), 5 (transcripts), and 6 (channels) can be `asyncio.gather`-ed after step 1 resolves brand/model. Defer until source tab latency becomes a complaint.

**`SourceFileViewer` auto-select on mount.** The first chip auto-selects when sources load, triggering a signed-URL fetch + file download. File sizes are small (3–22 KB for scraped) so this is minor. Defer.

**`--workers 1` is still the underlying amplifier.** The fixes drop load from 7 min → ~2s for a single admin. For multi-admin use, bump to `--workers 2` minimum in the start script. Defer until you have concurrent admin usage.

**`pending_staging_values` has no reconciliation guard.** Fix 1 is a one-time resync. If a pipeline re-run repopulates staging rows without a counter update, the gate will drift again. A guard on `session/start` that resyncs the counter would catch this. Defer.

---

## Expected outcome

| Phase | Before | After |
|---|---|---|
| Backend startup (`build_lookup_cache`) | ~112s | ~8–12s |
| Jarvis initial load (all sections collapsed) | ~7 min | ~1–2s |
| First section expand (8–12 FK fields) | — | ~1.5s |
| Subsequent section expand, same session | — | instant (React Query cache) |
| Single `/admin/lookup/values` call | ~4.5s (event-loop blocking) | ~1.5s (parallel, non-blocking) |
| StrictMode duplicate sessions | 2 sessions, 4 DB calls | 1 session, 2 DB calls |
| Staging gate accuracy | wrong (0, gate open) | correct (66, gate closed) |
| Array FK pill display | correct | correct (unchanged — not broken by fix) |
| **Total Jarvis time to interactive** | **~7 minutes** | **~2–3 seconds** |
