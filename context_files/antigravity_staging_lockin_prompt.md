# Antigravity Implementation Prompt — Jarvis Staging Resolution Refactor

## Goal

Refactor the Jarvis staging queue so that resolving a staged value (Insert new / Map to existing / Commit as null) becomes a **frontend-only, deferred operation**. No `POST /approval/staging/resolve` call fires on button click. All resolution choices are held in local store state and the admin can freely change them. Resolutions are flushed to the backend in one batch only when the admin clicks a new **"Lock in staging"** button, which acts as a hard gate before pre-commit validation and commit.

This is a surgical refactor — do not restructure unrelated code. Do not change the commit orchestrator or `staging_resolver.py`.

---

## Architecture: the three-stage gate

```
Resolve all staged values (counter -> 0)   [frontend-only, freely editable]
        |
  [ Lock in staging ]   -> fires all POST /approval/staging/resolve in one batch
        |
  [ Pre-commit validate ]   -> POST /approval/validate-pre-commit
        |
  [ Commit ]   -> POST /approval/commit  (enabled only if both above passed)
```

Each stage unlocks the next. Each can be reversed (Unlock staging).

---

## Task 0 — Behaviour spec: what each button must do (READ FIRST)

This is the core requirement. The three buttons resolve a staged value **without any DB write** but the resolution must be **immediately visible in the Rendered JSON tab**. Nothing is committed to the database until the admin clicks Commit. Tasks 1–8 are the mechanics; this section is the intended user-facing behaviour they must produce.

For all three: when a staged value is resolved, the raw LLM-extracted string must **no longer appear** at its field path in the Rendered JSON. It is replaced by the resolved preview value (or by `null`). Do not render both the original string and the preview — the preview replaces it.

### Button 1 — "Insert new" (deferred new lookup row)

Scenario: the staged value `"Hi-Res Audio"` does not exist in the target lookup table and the admin wants to create it as a new canonical row.

Flow:
1. The admin fills in the row fields in the wizard — the first text field is pre-filled with the extracted value (`Hi-Res Audio`), plus any side metadata fields (e.g. `description`).
2. The admin clicks **Insert new**.
3. **No API call.** The wizard writes the choice into `resolvedStagingPreview` keyed by `field_path`, with `resolution = 'inserted_new'`, `new_row_data = {...formValues}`, `resolution_target_table`, and `displayValue` = the first text field value.
4. The staging card turns green, the unresolved counter drops by 1.
5. In the **Rendered JSON tab**, the value now appears at its correct field path (e.g. `certifications.audio_certifications`) shown in **amber italic** as `Hi-Res Audio (staged new)`. The raw string is gone from that field.
6. The actual `INSERT` into the lookup table happens later — at commit Step 2.5 in `staging_resolver.py` — which is when the real FK integer is generated and written into `final_json`. The admin never sees the integer pre-commit; they see the human-readable amber preview.

### Button 2 — "Map to existing" (deferred FK map, NOT immediate)

Scenario: the staged value `"Hi-Res Audio"` is a synonym of an existing lookup row `"Hi-Res Audio Certified"` that already lives in the table. The admin maps the staged value to that existing row.

Flow:
1. The admin selects an existing value from the list (e.g. `Hi-Res Audio Certified`).
2. The admin clicks **Map to existing**.
3. **No API call. No FK is written to `final_json` at this point.** The wizard writes into `resolvedStagingPreview` with `resolution = 'mapped_to_existing'`, `resolved_lookup_id` = the selected row's id, and `displayValue` = the selected row's human-readable value (`Hi-Res Audio Certified`).
4. The staging card turns green, the counter drops by 1.
5. In the **Rendered JSON tab**, the field at the correct path now shows **amber italic** `Hi-Res Audio Certified (mapped)`. The raw staged string `Hi-Res Audio` is replaced in the display — the admin sees the value they mapped to, not the original.
6. The real FK integer is written into `final_json` / `normalized_spec_json` only when Lock in staging fires the batch `POST /approval/staging/resolve` calls. The staged string `Hi-Res Audio` is effectively discarded (its staging row is marked `mapped_to_existing`).

Key point: mapping is **deferred** exactly like Insert new. The previous design wrote the FK immediately on click — that is wrong. The only difference between the two buttons is that Map-to-existing already knows the lookup id (the row exists) while Insert new does not (the row is created at commit).

### Button 3 — "Commit as null"

Scenario: the LLM extracted a wrong/garbage value, or the value is genuinely unverifiable, and the admin wants the field dropped entirely.

Flow:
1. The admin clicks **Commit as null**.
2. **No API call.** The wizard writes into `resolvedStagingPreview` with `resolution = 'commit_as_null'`, `displayValue = 'null'`.
3. The staging card turns green, the counter drops by 1.
4. In the **Rendered JSON tab**, the field shows **red italic** `null (→ null)`. The raw staged string is removed from the display.
5. At commit, the field resolves to a real `NULL` in the DB column and is listed in the commit response `unresolved_fields`. It does not block the commit.

### Common rules for all three

- The staged row stays visible in the Staged tab after resolution (greyed only once staging is locked). Before lock-in, a resolved card is still expandable so the admin can change the choice — re-resolving overwrites the `resolvedStagingPreview` entry and the Rendered JSON updates instantly.
- The counter and the green state are derived purely from `resolvedStagingPreview` — frontend only.
- Nothing in this section touches the database. The DB only changes at Lock in staging (staging rows) and Commit (lookup inserts + `final_json`).

---

## Task 1 — Backend: fix the `resolved_lookup_id` validation bug

**File:** `raw_pipeline_dev/admin_backend/app/api/approval.py`
**Function:** `resolve_staging` (the `POST /approval/staging/resolve` handler)

The current validation incorrectly requires `resolved_lookup_id` for `inserted_new`. The `inserted_new` path is a deferred insert (the lookup row is created at commit Step 2.5), so `resolved_lookup_id` is legitimately `None` at resolve time.

Change:
```python
# BEFORE (wrong — blocks Insert new)
if req.resolution in ("inserted_new", "mapped_to_existing") and req.resolved_lookup_id is None:
    raise HTTPException(
        status_code=400,
        detail=f"resolved_lookup_id is required for resolution='{req.resolution}'.",
    )

# AFTER (only mapped_to_existing needs a pre-existing lookup id)
if req.resolution == "mapped_to_existing" and req.resolved_lookup_id is None:
    raise HTTPException(
        status_code=400,
        detail="resolved_lookup_id is required for resolution='mapped_to_existing'.",
    )
```

Do not change anything else in this handler.

---

## Task 2 — Backend: add a staging reset endpoint

This supports the "Unlock staging" flow — the admin must be able to revert locked rows back to `pending_review`.

**File:** `raw_pipeline_dev/admin_backend/app/api/approval.py`

Add a Pydantic model and endpoint:

```python
class StagingResetRequest(BaseModel):
    url_registry_id: int
    final_id:        int


@router.post("/staging/reset")
async def reset_staging(
    req: StagingResetRequest,
    x_admin_user: str | None = Header(default=None),
):
    """
    POST /approval/staging/reset

    Reverts ALL resolved staging entries for a phone back to status='pending_review'.
    Clears resolution, resolved_lookup_id, resolution_target_table, new_row_data.
    Used by the 'Unlock staging' button. Recounts and updates the
    pending_staging_values gate counter.
    """
    admin = _admin_user(x_admin_user)
    reset_count = await asyncio.to_thread(reset_staging_entries, req.url_registry_id)

    remaining = await asyncio.to_thread(
        fetch_pending_staging_entries, req.url_registry_id
    )
    await asyncio.to_thread(
        update_gate_conditions,
        req.final_id,
        {"pending_staging_values": len(remaining)},
    )
    logger.info(
        "staging/reset: url_registry_id=%d reset_count=%d admin=%s",
        req.url_registry_id, reset_count, admin,
    )
    return {
        "url_registry_id":       req.url_registry_id,
        "reset_count":           reset_count,
        "pending_staging_values": len(remaining),
    }
```

Add `reset_staging_entries` to the import block from `extraction_repository`.

**File:** `raw_pipeline_dev/admin_backend/app/repositories/extraction_repository.py`

Add a new repository function next to `resolve_staging_entry`:

```python
def reset_staging_entries(url_registry_id: int) -> int:
    """
    Revert all non-pending staging rows for a phone back to 'pending_review'.
    Clears resolution metadata. Returns the number of rows reset.
    """
    from app.core.supabase_client import get_client
    client = get_client()
    result = (
        client
        .schema("pipeline")
        .table("lookup_value_staging")
        .update({
            "status":                  "pending_review",
            "resolution":              None,
            "resolved_lookup_id":      None,
            "resolution_target_table": None,
            "new_row_data":            None,
        })
        .eq("url_registry_id", url_registry_id)
        .neq("status", "pending_review")
        .execute()
    )
    return len(result.data or [])
```

---

## Task 3 — Frontend: extend `jarvisStore`

**File:** `specai/src/store/jarvisStore.ts`

Add state and actions:

```ts
// --- Staging resolution preview (ephemeral, session-only) ---
resolvedStagingPreview: Record<string, {
  staging_id:               number
  displayValue:             string                    // human-readable value for rendered JSON
  resolution:               'inserted_new' | 'mapped_to_existing' | 'commit_as_null'
  resolved_lookup_id?:      number | null
  new_row_data?:            Record<string, unknown> | null
  resolution_target_table?: string | null
}>
stagingLockedIn:  boolean
stagingLockError: string | null

setStagingPreview: (fieldPath: string, payload: {
  staging_id: number
  displayValue: string
  resolution: 'inserted_new' | 'mapped_to_existing' | 'commit_as_null'
  resolved_lookup_id?: number | null
  new_row_data?: Record<string, unknown> | null
  resolution_target_table?: string | null
}) => void
clearStagingPreviewEntry: (fieldPath: string) => void   // remove one (re-resolve / undo single card)
clearStagingPreview:      () => void                     // remove all
setStagingLockedIn:       (v: boolean) => void
setStagingLockError:      (v: string | null) => void
```

Implementation notes:
- `resolvedStagingPreview` is keyed by `field_path`.
- `setStagingPreview` overwrites any existing entry at that `field_path` (allows re-resolving).
- All of this is ephemeral session state — never persisted, never sent except during Lock In.
- When `phonePackage` is (re)loaded into the store, reset `resolvedStagingPreview = {}`, `stagingLockedIn = false`, `stagingLockError = null`.

---

## Task 4 — Frontend: `DynamicWizard` — remove immediate API call

**File:** `specai/src/components/admin/jarvis/staging/DynamicWizard.tsx`

Replace `handleResolve` so it **does NOT call `adminApi`**. It only writes to the store and calls `onResolved()`.

```ts
function handleResolve(resolution: StagingResolveRequest['resolution']) {
  const setStagingPreview = useJarvisStore.getState().setStagingPreview

  if (resolution === 'mapped_to_existing' && !selectedExistingId) {
    setSubmitError('Select an existing value to map to')
    return
  }

  let displayValue = entry.extracted_value
  let resolved_lookup_id: number | null | undefined
  let new_row_data: Record<string, unknown> | undefined
  let resolution_target_table: string | undefined

  if (resolution === 'inserted_new') {
    const firstText = editableColumns.find((c) => c.type === 'text' && !c.is_fk)
    displayValue = firstText ? String(formValues[firstText.name] ?? entry.extracted_value)
                             : entry.extracted_value
    new_row_data = { ...formValues }
    resolution_target_table = lookupTable
  }

  if (resolution === 'mapped_to_existing') {
    const matched = existingValues.find((r) => r.id === selectedExistingId)
    displayValue = matched?.value ?? String(selectedExistingId)
    resolved_lookup_id = selectedExistingId
    resolution_target_table = lookupTable
  }

  if (resolution === 'commit_as_null') {
    displayValue = 'null'
  }

  setStagingPreview(entry.field_path, {
    staging_id: entry.staging_id,
    displayValue,
    resolution,
    resolved_lookup_id,
    new_row_data,
    resolution_target_table,
  })

  setSubmitError(null)
  onResolved()
}
```

Remove `isSubmitting` usage tied to the network call (the button spinners are no longer needed since there is no async call here — keep buttons simple). Keep the `finalId` / `urlRegistryId` null-guard only if still referenced elsewhere; the resolve payload is now built at Lock In time, not here.

**Apply the identical pattern to `CameraFeatureWizard.tsx`** — it also resolves staging entries and must write to the store instead of calling the API. Same `setStagingPreview` call, same removal of the immediate `adminApi('/approval/staging/resolve')` call.

---

## Task 5 — Frontend: `StagingCard` — stay editable until locked

**File:** `specai/src/components/admin/jarvis/staging/StagingCard.tsx`

A card is "resolved" if its `field_path` exists in `resolvedStagingPreview`. A resolved card must remain **expandable and re-clickable** so the admin can change their choice — UNLESS `stagingLockedIn` is true, in which case it becomes fully locked.

```tsx
const preview   = useJarvisStore((s) => s.resolvedStagingPreview[entry.field_path])
const lockedIn  = useJarvisStore((s) => s.stagingLockedIn)
const isResolved = preview !== undefined
const isLocked   = lockedIn   // hard lock — no interaction at all
```

- When `isResolved && !isLocked`: show a green check + the `preview.displayValue` chip, but keep the card expandable. Do NOT apply `pointer-events-none`.
- When `isLocked`: apply `opacity-50 pointer-events-none` (the existing locked styling), regardless of resolved state.
- The expanded wizard should still render when a resolved-but-unlocked card is expanded, so the admin can pick a different value.

Show the resolved display value in the header chip:
```tsx
{isResolved && (
  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--color-done)]/15 text-[var(--color-done)] flex-shrink-0 truncate max-w-[160px]">
    {preview.displayValue}
  </span>
)}
```

---

## Task 6 — Frontend: `StagingQueueTab` — Lock in / Unlock buttons

**File:** `specai/src/components/admin/jarvis/staging/StagingQueueTab.tsx`

The "resolved" count must now be derived from `resolvedStagingPreview`, not from `entry.status` or the old `resolvedIds` set. Remove the `resolvedIds` state entirely.

```tsx
const resolvedPreview = useJarvisStore((s) => s.resolvedStagingPreview)
const lockedIn        = useJarvisStore((s) => s.stagingLockedIn)
const lockError       = useJarvisStore((s) => s.stagingLockError)
const finalId         = useJarvisStore((s) => s.finalId)

// A card counts as resolved if it has a preview entry
const isEntryResolved = (e: StagingEntry) => resolvedPreview[e.field_path] !== undefined
```

Recompute `resolvedCount` / `totalUnresolved` using `isEntryResolved`.

Add a footer bar with the Lock in / Unlock button:

```tsx
const isAllResolved = totalUnresolved === 0
const [locking, setLocking] = useState(false)

async function handleLockIn() {
  if (!finalId || !urlRegistryId) return
  setLocking(true)
  useJarvisStore.getState().setStagingLockError(null)
  try {
    const previews = Object.values(resolvedPreview)
    await Promise.all(previews.map((p) =>
      adminApi('/approval/staging/resolve', {
        method: 'POST',
        body: {
          staging_id:               p.staging_id,
          final_id:                 finalId,
          url_registry_id:          urlRegistryId,
          resolution:               p.resolution,
          resolved_lookup_id:       p.resolved_lookup_id ?? null,
          new_row_data:             p.new_row_data ?? null,
          resolution_target_table:  p.resolution_target_table ?? null,
        },
      })
    ))
    useJarvisStore.getState().setStagingLockedIn(true)
    refreshPhonePackage()   // pulls pending_staging_values = 0 into the gate
  } catch (err) {
    useJarvisStore.getState().setStagingLockError(
      err instanceof Error ? err.message : 'Lock in failed'
    )
  } finally {
    setLocking(false)
  }
}

async function handleUnlock() {
  if (!finalId || !urlRegistryId) return
  setLocking(true)
  try {
    await adminApi('/approval/staging/reset', {
      method: 'POST',
      body: { url_registry_id: urlRegistryId, final_id: finalId },
    })
    useJarvisStore.getState().setStagingLockedIn(false)
    useJarvisStore.getState().clearStagingPreview()
    refreshPhonePackage()
    refetch()
  } catch (err) {
    useJarvisStore.getState().setStagingLockError(
      err instanceof Error ? err.message : 'Unlock failed'
    )
  } finally {
    setLocking(false)
  }
}
```

Button rendering — dull/disabled until counter reaches 0, mirroring the pre-commit validation button style:

```tsx
{!lockedIn ? (
  <button
    onClick={handleLockIn}
    disabled={!isAllResolved || locking}
    className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
      isAllResolved
        ? 'bg-[var(--color-done)]/15 text-[var(--color-done)] border border-[var(--color-done)]/30 hover:bg-[var(--color-done)]/25'
        : 'bg-white/[0.04] text-white/25 border border-white/[0.08] cursor-not-allowed'
    }`}
  >
    {locking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LockOpen className="w-3.5 h-3.5" />}
    Lock in staging
  </button>
) : (
  <button
    onClick={handleUnlock}
    disabled={locking}
    className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-[var(--color-partial)]/15 text-[var(--color-partial)] border border-[var(--color-partial)]/30 hover:bg-[var(--color-partial)]/25 transition-all"
  >
    {locking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
    Staging locked — unlock
  </button>
)}
{lockError && <p className="text-xs text-[var(--color-error)] mt-1">{lockError}</p>}
```

`handleResolved` no longer needs to call `refreshPhonePackage()` / `refetch()` per-card — resolution is now store-only. It should just collapse the expanded card.

Import `Lock`, `LockOpen`, `Loader2` from `lucide-react`.

---

## Task 7 — Frontend: Rendered JSON preview coloring

**Locate** the component that renders the "Rendered" tab field values (search `specai/src/components/admin/jarvis/` for the rendered spec view — likely a `RenderedView` / `RenderedTab` / spec tree component).

For each field rendered at a known `field_path`, check the preview map and override the display:

```tsx
const resolvedPreview = useJarvisStore((s) => s.resolvedStagingPreview)
const preview = resolvedPreview[fieldPath]

if (preview) {
  const isNull = preview.resolution === 'commit_as_null'
  return (
    <span
      style={{
        color: isNull ? 'var(--color-error)' : 'var(--color-partial)',  // red for null, amber for resolved
        fontStyle: 'italic',
      }}
    >
      {preview.displayValue}
      <span style={{ fontSize: '10px', opacity: 0.6, marginLeft: 4 }}>
        {preview.resolution === 'inserted_new'      ? '(staged new)'
         : preview.resolution === 'mapped_to_existing' ? '(mapped)'
         : '(\u2192 null)'}
      </span>
    </span>
  )
}
// else: render the field normally (raw LLM string / existing value)
```

Notes:
- Amber (`--color-partial`) = resolved via Insert new or Map to existing. Red (`--color-error`) = Commit as null.
- This is purely a visual preview overlay. It does not mutate `final_json` in the store.
- After commit succeeds and `refreshPhonePackage()` runs, `resolvedStagingPreview` is cleared, so these fields fall back to rendering the real committed DB state.

---

## Task 8 — Frontend: pre-commit + commit button gating

**Locate** the bottom action bar component (contains "Pre-commit validation" and "Commit" — see the Jarvis editor footer).

Gate the two buttons:

```tsx
const stagingLockedIn = useJarvisStore((s) => s.stagingLockedIn)

// Pre-commit validation button:
disabled={!stagingLockedIn || isValidating}
// dull styling when !stagingLockedIn, same pattern as Lock in staging

// Commit button:
disabled={!stagingLockedIn || !validationPassed || isCommitting}
```

The commit handler itself does NOT need to flush staging — Lock in staging already did that. Commit just calls `POST /approval/commit` as before. After a successful commit, call `clearStagingPreview()` and `setStagingLockedIn(false)` so the session resets cleanly.

If there are zero staged values for the phone, `isAllResolved` is trivially true, Lock in staging is immediately enabled, and the flow still works (locking in an empty set is a no-op batch).

---

## Files to touch (summary)

Backend:
- `raw_pipeline_dev/admin_backend/app/api/approval.py` — fix validation, add `/staging/reset`
- `raw_pipeline_dev/admin_backend/app/repositories/extraction_repository.py` — add `reset_staging_entries`

Frontend:
- `specai/src/store/jarvisStore.ts` — preview map + lock state
- `specai/src/components/admin/jarvis/staging/DynamicWizard.tsx` — store-only resolve
- `specai/src/components/admin/jarvis/staging/CameraFeatureWizard.tsx` — store-only resolve
- `specai/src/components/admin/jarvis/staging/StagingCard.tsx` — editable-until-locked
- `specai/src/components/admin/jarvis/staging/StagingQueueTab.tsx` — Lock in / Unlock buttons
- Rendered JSON tab component — preview coloring (locate it)
- Jarvis footer action bar component — button gating (locate it)

Do NOT touch: `commit_orchestrator.py`, `staging_resolver.py`, `validation_service.py`.

---

## Acceptance criteria

1. Clicking Insert new / Map to existing / Commit as null fires **no network request** — only updates `resolvedStagingPreview`. Map to existing is deferred exactly like Insert new — no FK is written to `final_json` on click.
2. A resolved card turns green and the unresolved counter decrements, but the card stays expandable so the choice can be changed.
3. After resolution, the raw LLM string **no longer appears** at its field path in the Rendered tab — it is replaced by the resolved preview value: amber `Hi-Res Audio (staged new)` for Insert new, amber `Hi-Res Audio Certified (mapped)` for Map to existing, red `null (\u2192 null)` for Commit as null. Both the original string and the preview must NOT show at once.
3a. Re-resolving an unlocked card (picking a different value) overwrites the preview and the Rendered tab updates immediately.
4. "Lock in staging" is dull/disabled until the unresolved counter hits 0.
5. Clicking Lock in staging batches all `POST /approval/staging/resolve` calls, succeeds without a 400 on `inserted_new`, and freezes all staging cards (`pointer-events-none`).
6. "Unlock staging" calls `POST /approval/staging/reset`, clears the preview map, un-freezes cards, and re-enables editing.
7. Pre-commit validation button is disabled until staging is locked in.
8. Commit button is disabled until both staging is locked in AND pre-commit validation has passed.
9. After a successful commit, the preview map and lock state reset; the Rendered tab shows real committed DB state.
