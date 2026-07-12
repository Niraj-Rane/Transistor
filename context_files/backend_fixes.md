# Backend Fix Spec — Admin API
**For:** Antigravity  
**Confirmed by:** Claude (audit) + Claude (verification)  
**Scope:** Backend only — `raw_pipeline_dev/admin_backend/app/`  
**Do not touch:** Frontend (`specai/`), services layer, repositories, DB schema

Apply fixes in the order listed. Each fix is self-contained.

---

## Fix 1 — CORS middleware (P0)

**File:** `app/main.py`  
**After:** the `app = FastAPI(...)` block  
**Before:** the slowapi lines

Add:

```python
from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
```

No other changes to `main.py`.

---

## Fix 2 — Staging back-propagation: patch `normalized_spec_json` (P0)

**File:** `app/api/approval.py`  
**Function:** `resolve_staging`  
**Location:** the back-propagation block that currently calls `update_final_json_direct`

After the existing `update_final_json_direct` call (and its logger.info), add a second patch that writes the resolved FK into `normalized_spec_json` as well.

**Step 1** — add a new repository function.

**File:** `app/repositories/extraction_repository.py`

Add:

```python
def update_normalized_json_field(normalized_id: int, field_path: str, new_value: Any) -> None:
    """
    Patches a single field inside normalized_spec_json.normalized_json using jsonb_set.
    Used by staging/resolve to keep normalized_json in sync with final_json after FK resolution.
    field_path uses dot notation: 'camera.megapixels', 'connectivity.bands_5g'
    """
    from app.services.conflict_resolver import _get_at_path, _set_at_path, _parse_path
    import copy

    client = get_client()
    row = (
        client
        .schema("pipeline")
        .table("normalized_spec_json")
        .select("normalized_json")
        .eq("normalized_id", normalized_id)
        .single()
        .execute()
    )
    if not row.data:
        return

    normalized_json = copy.deepcopy(row.data["normalized_json"] or {})
    current_val = _get_at_path(normalized_json, field_path)
    if isinstance(current_val, list):
        if new_value not in current_val:
            current_val.append(new_value)
    else:
        _set_at_path(normalized_json, field_path, new_value)

    client.schema("pipeline").table("normalized_spec_json").update(
        {"normalized_json": normalized_json}
    ).eq("normalized_id", normalized_id).execute()
```

**Step 2** — import the new function at the top of `approval.py` alongside the existing extraction_repository imports:

```python
from app.repositories.extraction_repository import (
    ...existing imports...,
    update_normalized_json_field,   # add this
)
```

**Step 3** — in `resolve_staging`, immediately after the existing `update_final_json_direct` call and its `logger.info`, add:

```python
# Back-propagate into normalized_spec_json so re-runs don't re-stage the same value.
normalized_id_for_patch: int | None = pkg.get("normalized_id")
if normalized_id_for_patch and field_path_to_patch and req.resolved_lookup_id is not None:
    try:
        await asyncio.to_thread(
            update_normalized_json_field,
            normalized_id_for_patch,
            field_path_to_patch,
            req.resolved_lookup_id,
        )
        logger.info(
            "staging/resolve: back-propagated resolved_lookup_id=%d "
            "into normalized_json field_path=%r for normalized_id=%d",
            req.resolved_lookup_id, field_path_to_patch, normalized_id_for_patch,
        )
    except Exception as _np_exc:
        logger.warning(
            "staging/resolve: normalized_json patch failed for normalized_id=%d "
            "field_path=%r — staging resolve still succeeded. Error: %s",
            normalized_id_for_patch, field_path_to_patch, _np_exc,
        )
```

The `pkg` variable is already fetched earlier in the function for the `final_json` patch. `pkg.get("normalized_id")` reads from `approval_package` which already contains `normalized_id`. No extra DB call.

---

## Fix 3 — Validation endpoints: return 200 with `passed: bool` instead of raising 400 (P1)

**File:** `app/api/approval.py`  
**Function:** `validate_pre_commit`

Replace the block:

```python
    if not result["passed"]:
        raise HTTPException(
            status_code=400,
            detail=result,
        )

    return result
```

With:

```python
    # Always return 200. passed=False is a valid query result, not a server error.
    # The frontend reads result["passed"] to decide whether to enable the commit button.
    return result
```

No other changes to the function. The `result` dict already contains `passed`, `errors`, `warnings`, `commit_val_id` — the frontend can read all of them from the 200 body.

---

## Fix 4 — Approval package: wrap gate fields in `gate_conditions` sub-object (P1)

**File:** `app/api/approval.py`  
**Function:** `get_approval_package`

The current function returns the raw `row` from `fetch_approval_package` as `"approval_package"`. Restructure the response so gate fields are nested under `gate_conditions`.

Replace the final `return` block in `get_approval_package`:

```python
    return {
        "approval_package":      row,
        "flagged_conflicts":     flagged_conflicts,
        "flagged_conflict_count": len(flagged_conflicts),
        "pending_staging":       staging_entries,
        "pending_staging_count": len(staging_entries),
    }
```

With:

```python
    _GATE_KEYS = (
        "spec_human_approved",
        "experience_human_approved",
        "experience_entries_reviewed",
        "has_unresolved_conflicts",
        "pending_staging_values",
        "fields_remaining_null",
        "ready_for_commit",
    )
    gate_conditions = {k: row.get(k) for k in _GATE_KEYS}
    base_package = {k: v for k, v in row.items() if k not in _GATE_KEYS}

    return {
        "final_id":               row["final_id"],
        "url_registry_id":        row["url_registry_id"],
        "normalized_id":          row["normalized_id"],
        "final_json":             row.get("final_json"),
        "gate_conditions":        gate_conditions,
        "approver_metadata":      base_package,
        "flagged_conflicts":      flagged_conflicts,
        "flagged_conflict_count": len(flagged_conflicts),
        "pending_staging":        staging_entries,
        "pending_staging_count":  len(staging_entries),
    }
```

**Important:** `fetch_approval_package` in the repository still returns the flat dict — do not touch the repository. The restructuring happens only in the router handler. Every other place in `approval.py` that calls `fetch_approval_package` directly (e.g. `override_spec_field`, `resolve_conflict`, `staging/resolve`) reads the flat dict from the repo, which is correct — they need direct field access.

---

## Fix 5 — Rename `pending_inserts` → `pending_deferred_inserts` in commit response (P1)

**File:** `app/api/approval.py`  
**Function:** `commit_to_db`

Find the first-press confirmation block and rename the key:

```python
    if pending and not req.confirmed_new_values:
        return {
            "requires_confirmation": True,
            "pending_deferred_inserts": [          # ← was "pending_inserts"
                {
                    "staging_id":              p["staging_id"],
                    "extracted_value":         p["extracted_value"],
                    "target_lookup_table":     p["target_lookup_table"],
                    "resolution_target_table": p.get("resolution_target_table"),
                    "field_path":              p["field_path"],
                    "new_row_data":            p.get("new_row_data"),
                }
                for p in pending
            ],
            "message": (
                f"{len(pending)} new lookup value(s) will be inserted on confirmation. "
                f"Re-submit with confirmed_new_values=true to proceed."
            ),
        }
```

---

## Fix 6 — Rename `model` → `model_name` in `EnrichRequest` (P1)

**File:** `app/api/extraction.py`

Find `EnrichRequest`:

```python
class EnrichRequest(BaseModel):
    normalized_id: int
    brand: str
    model: str
```

Change to:

```python
class EnrichRequest(BaseModel):
    normalized_id: int
    brand: str
    model_name: str
```

Then find the call site in `trigger_enrichment`:

```python
        result = await run_enrichment(
            normalized_id=body.normalized_id,
            brand=body.brand,
            model=body.model,
        )
```

Change to:

```python
        result = await run_enrichment(
            normalized_id=body.normalized_id,
            brand=body.brand,
            model=body.model_name,    # run_enrichment internally calls its param "model"
        )
```

`run_enrichment`'s own signature uses `model` — do not touch `enrichment_orchestrator.py`. Only the Pydantic request model and the call site in the router change.

---

## Fix 7 — Add `url_registry_id` to `GET /admin/models` response (P1)

**File:** `app/api/admin_lookup.py`  
**Function:** `get_models`

The current query selects `model_name, status`. Change to also select `url_id`:

```python
        result = (
            get_client()
            .schema("pipeline")
            .table("url_registry")
            .select("url_id, model_name, status")    # add url_id
            .eq("brand", brand)
            .execute()
        )
```

In the grouping loop, also collect one `url_registry_id` per model. Since all rows for a model share the same `url_id` (GSMArena anchor), take the first:

```python
    model_statuses: dict[str, list[str]] = defaultdict(list)
    model_url_ids:  dict[str, int]       = {}
    for row in result.data:
        model_statuses[row["model_name"]].append(row["status"])
        if row["model_name"] not in model_url_ids:
            model_url_ids[row["model_name"]] = row["url_id"]
```

Update the response list:

```python
    models = [
        {
            "model_name":       model_name,
            "url_registry_id":  model_url_ids[model_name],
            "color":            _compute_model_color(statuses),
        }
        for model_name, statuses in sorted(model_statuses.items())
    ]
    return {"models": models}
```

---

## Fix 8 — Add `resolve-final-id` endpoint (P1)

**File:** `app/api/approval.py`

Add a new GET endpoint before `list_phones_for_review`:

```python
@router.get("/resolve-final-id")
async def resolve_final_id(
    brand:      str = Query(..., description="Phone brand"),
    model_name: str = Query(..., description="Phone model name"),
):
    """
    GET /approval/resolve-final-id?brand=Samsung&model_name=Galaxy+S25

    Returns the most recent final_id for the given phone.
    Used by the frontend to enter Jarvis from a (brand, model_name) selection
    without having to load the full approval queue.

    Response:
        { "final_id": 42, "url_registry_id": 101, "normalized_id": 88, "ready_for_commit": bool }

    Raises 404 if no final_merged_json row exists for this phone.
    """
    from app.repositories.extraction_repository import fetch_canonical_id_by_brand_model

    brand      = brand.strip()
    model_name = model_name.strip()

    try:
        canonical_url_id = await asyncio.to_thread(
            fetch_canonical_id_by_brand_model, brand, model_name
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"error": "PHONE_NOT_FOUND", "message": str(exc)})

    client = get_client()
    from app.core.supabase_client import get_client

    try:
        row = (
            get_client()
            .schema("pipeline")
            .table("final_merged_json")
            .select("final_id, normalized_id, url_registry_id, ready_for_commit")
            .eq("url_registry_id", canonical_url_id)
            .order("final_id", desc=True)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    if not row.data:
        raise HTTPException(
            status_code=404,
            detail={
                "error": "NO_FINAL_JSON",
                "message": f"No final_merged_json found for {brand!r} {model_name!r}. Run the pipeline first.",
            },
        )

    r = row.data[0]
    return {
        "final_id":        r["final_id"],
        "url_registry_id": r["url_registry_id"],
        "normalized_id":   r["normalized_id"],
        "ready_for_commit": r.get("ready_for_commit", False),
    }
```

Also add `Query` to the `fastapi` import at the top of `approval.py` if it isn't already there (check the import line).

---

## Fix 9 — Add filtering to `GET /approval/phones` (P1)

**File:** `app/api/approval.py`  
**Function:** `list_phones_for_review`

Replace the current function:

```python
@router.get("/phones")
async def list_phones_for_review():
    phones = await asyncio.to_thread(fetch_phones_ready_for_review)
    return {"phones": phones, "count": len(phones)}
```

With:

```python
@router.get("/phones")
async def list_phones_for_review(
    ready_only:    bool      = Query(False, description="Only return phones where ready_for_commit=true"),
    has_conflicts: bool | None = Query(None, description="Filter by has_unresolved_conflicts"),
    limit:         int       = Query(100, ge=1, le=500),
    offset:        int       = Query(0, ge=0),
):
    """
    GET /approval/phones

    Returns phones in the pipeline that have a final_merged_json row.

    Query params:
        ready_only=true     → only phones where ready_for_commit=true
        has_conflicts=true  → only phones with unresolved conflicts
        has_conflicts=false → only phones with no unresolved conflicts
        limit, offset       → pagination
    """
    phones = await asyncio.to_thread(fetch_phones_ready_for_review)

    # Apply filters in Python (the repository returns all rows; push to SQL later if perf demands it)
    if ready_only:
        phones = [p for p in phones if p.get("ready_for_commit")]
    if has_conflicts is not None:
        phones = [p for p in phones if bool(p.get("has_unresolved_conflicts")) == has_conflicts]

    total = len(phones)
    phones = phones[offset: offset + limit]

    return {"phones": phones, "count": len(phones), "total": total, "offset": offset}
```

---

## Fix 10 — Accept `final_id` in `GET /approval/staging-queue` (P1)

**File:** `app/api/approval.py`  
**Function:** `get_staging_queue`

Replace:

```python
@router.get("/staging-queue")
async def get_staging_queue(url_registry_id: int):
```

With:

```python
@router.get("/staging-queue")
async def get_staging_queue(
    url_registry_id: int | None = Query(None),
    final_id:        int | None = Query(None),
):
    """
    GET /approval/staging-queue?url_registry_id=X
    GET /approval/staging-queue?final_id=X   ← resolves url_registry_id internally

    Accepts either param. If both are provided, url_registry_id takes precedence.
    """
    if url_registry_id is None and final_id is None:
        raise HTTPException(
            status_code=400,
            detail="Provide either url_registry_id or final_id as a query parameter.",
        )

    if url_registry_id is None:
        pkg = await asyncio.to_thread(fetch_approval_package, final_id)
        if not pkg:
            raise HTTPException(status_code=404, detail=f"final_id={final_id} not found.")
        url_registry_id = pkg["url_registry_id"]
```

Then continue with the existing body unchanged (it already uses `url_registry_id`).

---

## Fix 11 — Add gate condition constants (P2)

**File:** `app/core/constants.py`

Add at the end of the file:

```python
# Jarvis commit gate — the five conditions that must all be satisfied before a commit.
# Used by validate_pre_commit, fetch_approval_package, and the commit orchestrator.
GATE_CONDITION_KEYS: tuple[str, ...] = (
    "spec_human_approved",
    "experience_human_approved",
    "experience_entries_reviewed",
    "has_unresolved_conflicts",
    "pending_staging_values",
)
```

No other files need to import this now — it's groundwork for Phase 10 when the commit orchestrator re-reads gate state. Import it where needed at that time.

---

## Verification checklist

After applying all fixes, confirm:

1. `GET http://localhost:8000/admin/health/db` from a browser tab (not Swagger) returns 200 — confirms CORS is working.
2. `GET /admin/models?brand=Samsung` returns `[{ model_name, url_registry_id, color }]`.
3. `POST /approval/validate-pre-commit` with a valid `final_id` returns 200 (not 400) in all cases — `passed` field indicates pass/fail.
4. `GET /approval/phone/{final_id}` returns `{ gate_conditions: { spec_human_approved, ... } }` as a sub-object.
5. `POST /approval/commit` first-press response contains `pending_deferred_inserts` (not `pending_inserts`).
6. `POST /extraction/enrich` Swagger UI shows `model_name` field (not `model`).
7. `GET /approval/resolve-final-id?brand=Motorola&model_name=Edge+50+Fusion` returns 200 with `final_id`.
8. `GET /approval/staging-queue?final_id=X` resolves without needing `url_registry_id`.
9. `POST /approval/staging/resolve` with `resolution=mapped_to_existing` and a valid `field_path` results in both `final_merged_json.final_json` and `normalized_spec_json.normalized_json` being patched — verify by querying both tables in Supabase after resolving a staging entry.
