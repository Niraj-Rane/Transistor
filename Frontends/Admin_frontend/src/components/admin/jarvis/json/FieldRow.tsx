'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { cn } from '@/lib/utils'
import { getFkInfo } from '@/lib/fkMap'
import { getBoolInfo } from '@/lib/booleanMap'
import { FkArrayEditor } from './FkArrayEditor'
import { FkScalarEditor } from './FkScalarEditor'
import { RotateCcw, RotateCw, Loader2 } from 'lucide-react'
import type { LookupValuesResponse } from '@/types/staging'

// ── Types ──────────────────────────────────────────────────────────────────

interface OverrideResponse {
  override_id:           number
  field_path:            string
  previous_value:        unknown
  new_value:             unknown
  fields_remaining_null: number
}

export interface FieldRowProps {
  fieldPath: string
  label:     string
  value:     unknown
  depth?:    number
}

// ── Helpers ────────────────────────────────────────────────────────────────

/** Humanise a snake_case key → "Snake Case" */
export function toLabel(key: string): string {
  return key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

/** Stable DOM id for a rendered field row, derived from its field_path.
 *  Shared with the staging breadcrumb so it can scrollIntoView the right row.
 *  Brackets/dots are not valid in querySelector without escaping, so we encode. */
export function fieldRowDomId(fieldPath: string): string {
  return `fieldrow-${fieldPath.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

/** Format a scalar value for display — raw version used in the edit input */
function rawDisplay(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.join(', ')}]`
  return String(value)
}

/** Coerce the user's input string back to the appropriate JS type */
function coerceInput(input: string, original: unknown): unknown {
  const trimmed = input.trim()
  // Empty box or the literal word "null" both mean: clear the field to null.
  // (Without the empty check, Number('') === 0 would silently store 0.)
  if (trimmed === '' || trimmed === 'null') return null

  // Array originals — try to parse back as JSON array so the equality check works
  if (Array.isArray(original)) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return parsed
    } catch { /* fall through to string */ }
    return trimmed
  }

  if (original === null || original === undefined) {
    if (trimmed === 'true')  return true
    if (trimmed === 'false') return false
    const n = Number(trimmed)
    if (!isNaN(n) && trimmed !== '') return n
    return trimmed
  }
  if (typeof original === 'number') {
    const n = Number(trimmed)
    return isNaN(n) ? trimmed : n
  }
  if (typeof original === 'boolean') {
    return trimmed === 'true' || trimmed === '1' || trimmed === 'yes'
  }
  return trimmed
}

/** Source dot colour based on evidence */
function SourceDot({ grounded, enriched }: { grounded: boolean; enriched?: boolean }) {
  if (enriched) {
    return (
      <span
        className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--color-ai)]"
        title="AI-enriched value"
      />
    )
  }
  if (grounded) {
    return (
      <span
        className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--color-done)]"
        title="Grounded — character-cited from source"
      />
    )
  }
  return (
    <span
      className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--color-bg-elevated)]"
      title="No source recorded"
    />
  )
}

// ── Boolean segmented control ────────────────────────────────────────────
// Three-state (True / False / Null) or two-state (True / False) selector for
// boolean DB columns. Replaces the free-text input so an arbitrary string can
// never be written to a boolean column. Null is offered only when the column is
// nullable — for NOT NULL columns the Null button is omitted entirely.

interface BooleanSegmentedControlProps {
  value:     boolean | null
  allowNull: boolean
  disabled?: boolean
  onChange:  (next: boolean | null) => void
}

function BooleanSegmentedControl({ value, allowNull, disabled, onChange }: BooleanSegmentedControlProps) {
  const segments: Array<{ v: boolean | null; label: string }> = [
    { v: true,  label: 'True' },
    { v: false, label: 'False' },
    ...(allowNull ? [{ v: null, label: 'Null' }] : []),
  ]
  return (
    <div
      className="inline-flex items-center rounded-md border border-[var(--color-border)] overflow-hidden"
      role="group"
      onClick={(e) => e.stopPropagation()}  // don't trigger the row's highlight click
    >
      {segments.map((seg, i) => {
        const active = value === seg.v
        const isNullSeg = seg.v === null
        return (
          <button
            key={seg.label}
            type="button"
            disabled={disabled}
            onClick={(e) => { e.stopPropagation(); if (!active) onChange(seg.v) }}
            className={cn(
              'px-2 py-0.5 text-[11px] leading-none transition-colors',
              i > 0 && 'border-l border-[var(--color-border)]',
              disabled && 'opacity-50 cursor-not-allowed',
              active
                ? isNullSeg
                  ? 'bg-[var(--color-error)]/15 text-[var(--color-error)] font-medium'
                  : 'bg-[var(--color-blue-primary)]/15 text-[var(--color-blue-primary)] font-medium'
                : 'text-[var(--color-text-muted)] hover:bg-[var(--lp-accent-soft)] hover:text-[var(--color-text-body)]',
              isNullSeg && !active && 'italic',
            )}
            title={isNullSeg ? 'Not known / not extracted' : seg.label}
          >
            {seg.label}
          </button>
        )
      })}
    </div>
  )
}

// ── FK Value Display ─────────────────────────────────────────────────────
// Shows resolved human-readable names for FK fields.
// Falls back to raw IDs if the lookup map hasn't loaded yet.
// For array FK fields (junction tables), renders a pill per resolved name.

interface FkValueDisplayProps {
  value:     unknown
  lookupMap: Map<number, string> | null
  fkIsArray: boolean
  isNull:    boolean
  isEditable:boolean
}

function FkValueDisplay({ value, lookupMap, fkIsArray, isNull, isEditable }: FkValueDisplayProps) {
  // ── null / undefined ────────────────────────────────────────────────
  if (isNull) {
    return (
      <span className="text-[11px] font-mono text-[var(--color-error)]/60 italic"
            title={isEditable ? 'Double-click to edit' : undefined}>
        null
      </span>
    )
  }

  // ── Array FK (junction table) ────────────────────────────────────────
  // value is an array of integer (or string) IDs; render one pill per resolved name
  if (fkIsArray && Array.isArray(value) && value.length > 0) {
    const ids = (value as unknown[]).map(id =>
      typeof id === 'number' ? id
      : typeof id === 'string' ? parseInt(id, 10)
      : NaN
    ).filter(id => !isNaN(id))
    const allResolved = lookupMap != null

    return (
      <span
        className="flex flex-wrap gap-1"
        title={isEditable ? 'Double-click to edit' : undefined}
      >
        {ids.map((id) => {
          const name = lookupMap?.get(id)
          return (
            <span
              key={id}
              className={cn(
                'inline-flex items-center gap-1 px-1.5 py-0.5 rounded',
                'text-[10px] leading-none',
                allResolved
                  ? 'bg-[var(--color-blue-primary)]/10 text-[var(--color-text-body)] border border-[var(--color-blue-primary)]/20'
                  : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border border-[var(--color-border)]',
              )}
            >
              {/* Human-readable name */}
              <span className="font-medium">{name ?? `#${id}`}</span>
              {/* Raw FK ID shown subtly if resolved */}
              {name && (
                <span className="text-[var(--color-text-disabled)] font-mono text-[9px]">{id}</span>
              )}
            </span>
          )
        })}
      </span>
    )
  }

  // ── Empty array ──────────────────────────────────────────────────────
  if (Array.isArray(value) && value.length === 0) {
    return (
      <span className="text-[11px] font-mono text-[var(--color-text-disabled)]"
            title={isEditable ? 'Double-click to edit' : undefined}>
        []
      </span>
    )
  }

  // ── Scalar FK ────────────────────────────────────────────────────────
  // Accept both number (5) and string ("5") — final_json may store either
  if (lookupMap) {
    const numId =
      typeof value === 'number' ? value
      : typeof value === 'string' && value !== '' ? parseInt(value as string, 10)
      : null
    if (numId != null && !isNaN(numId)) {
      const name = lookupMap.get(numId)
      return (
        <span
          className="inline-flex items-baseline gap-1.5 cursor-default select-text"
          title={isEditable ? 'Double-click to edit' : undefined}
        >
          <span className="text-[11px] text-[var(--color-text-body)]">
            {name ?? rawDisplay(value)}
          </span>
          {name && (
            <span className="text-[9px] font-mono text-[var(--color-text-disabled)]">{numId}</span>
          )}
        </span>
      )
    }
  }

  // ── Non-FK / plain value ─────────────────────────────────────────────
  return (
    <span
      className={cn(
        'text-[11px] font-mono break-all cursor-default select-text',
        isNull     && 'text-[var(--color-error)]/60 italic',
        !isNull    && 'text-[var(--color-text-body)]',
        isEditable && 'group-hover:cursor-text',
      )}
      title={isEditable ? 'Double-click to edit' : undefined}
    >
      {rawDisplay(value)}
    </span>
  )
}

// ── FieldRow ───────────────────────────────────────────────────────────────

export function FieldRow({ fieldPath, label, value, depth = 0 }: FieldRowProps) {
  const sessionId         = useJarvisStore((s) => s.sessionId)
  const finalId           = useJarvisStore((s) => s.finalId)
  const evidenceMap       = useJarvisStore((s) => s.evidenceMap)
  const setHighlight      = useJarvisStore((s) => s.setHighlightRequest)
  const resolvedPreview   = useJarvisStore((s) => s.resolvedStagingPreview)
  const patchGate         = useJarvisStore((s) => s.patchGateConditions)
  const fieldFocusRequest = useJarvisStore((s) => s.fieldFocusRequest)
  const pendingStaging    = useJarvisStore((s) => s.phonePackage?.pending_staging)

  // staging_id → extracted_value, sourced from the phone package's pending_staging
  // (always fresh from the DB on every load). The extracted_value IS the brand
  // alias (the marketing name the pipeline pulled), so this is the authoritative
  // label for a staged feature — immune to any stale displayValue a localStorage
  // checkpoint may hold from older code.
  const extractedByStagingId = useMemo(() => {
    const m = new Map<number, string>()
    for (const e of pendingStaging ?? []) {
      if (e.extracted_value != null) m.set(e.staging_id, e.extracted_value)
    }
    return m
  }, [pendingStaging])

  // --- Staging preview overlay ---
  // The preview map is keyed by staging_id, and several staged values can target
  // the SAME field_path (array FK fields like displays[0].display_features).
  // Collect every preview whose field_path matches this row.
  const stagingPreviews = useMemo(
    () =>
      Object.values(resolvedPreview)
        .filter((p) => p.field_path === fieldPath)
        // Enrich each preview with the authoritative brand alias (extracted_value
        // from the DB), so the rendered pill shows the brand name even if the
        // stored displayValue is stale (older code wrote the canonical there).
        .map((p) => {
          const extracted = extractedByStagingId.get(p.staging_id)
          return extracted ? { ...p, aliasValue: extracted } : p
        }),
    [resolvedPreview, fieldPath, extractedByStagingId],
  )
  // For scalar / non-array fields there is at most one; use it for the inline overlay.
  const stagingPreview = stagingPreviews[0]

  const evidence = evidenceMap?.get(fieldPath)
  const isNull   = value === null || value === undefined
  const isObject = value !== null && typeof value === 'object' && !Array.isArray(value)
  const isEditable = !isObject

  // ── Edit state ────────────────────────────────────────────────────────
  const [editing,      setEditing]      = useState(false)
  const [scalarEditing, setScalarEditing] = useState(false)
  const [inputVal,     setInputVal]     = useState('')
  const [saving,       setSaving]       = useState(false)
  const [saveError,    setSaveError]    = useState<string | null>(null)
  const [currentValue, setCurrentValue] = useState<unknown>(value)
  const inputRef     = useRef<HTMLInputElement>(null)

  // ── Undo / redo history stacks ──────────────────────────────────────────
  // undoStack holds the values we can step BACK to (most recent at the end).
  // redoStack holds the values we can step FORWARD to after an undo.
  // Both support multiple steps. A fresh manual edit clears redoStack (you
  // can't redo into a branch you've abandoned). The history is per-field and
  // lives only for the session — it is NOT persisted.
  const [undoStack, setUndoStack] = useState<unknown[]>([])
  const [redoStack, setRedoStack] = useState<unknown[]>([])

  // ── FK resolution ─────────────────────────────────────────────────────
  // Detect if this field path maps to a lookup FK table.
  // useMemo so getFkInfo only re-runs when fieldPath changes.
  const fkInfo = useMemo(() => getFkInfo(fieldPath), [fieldPath])

  // ── Boolean column detection ──────────────────────────────────────────
  // If this field maps to a boolean DB column, render a segmented True/False
  // (/Null) control instead of a free-text input. This prevents typing an
  // arbitrary string into a boolean column (a datatype mismatch). Null is only
  // offered when the column is nullable. FK fields never overlap with booleans,
  // so fkInfo takes precedence and this is only consulted when fkInfo is null.
  const boolInfo = useMemo(() => (fkInfo ? null : getBoolInfo(fieldPath)), [fkInfo, fieldPath])

  const { data: lookupResp } = useQuery({
    queryKey: ['lookup-values', fkInfo?.table, fkInfo?.column],
    queryFn:  () => adminApi<LookupValuesResponse>('/admin/lookup/values', {
      query: { table: fkInfo!.table, column: fkInfo!.column },
    }),
    enabled:   !!fkInfo,
    staleTime: 10 * 60 * 1000, // lookup tables rarely change during a session
  })

  // id → human-readable name map, built once per lookup response
  const lookupMap = useMemo(() => {
    if (!lookupResp?.values) return null
    const m = new Map<number, string>()
    for (const row of lookupResp.values) {
      if (row.id != null) m.set(row.id, row.value)
    }
    return m
  }, [lookupResp])

  // For array FK fields: normalise currentValue to a number[] for FkArrayEditor
  const currentIds = useMemo<number[]>(() => {
    if (!fkInfo?.isArray || !Array.isArray(currentValue)) return []
    return (currentValue as unknown[])
      .map(id =>
        typeof id === 'number' ? id
        : typeof id === 'string' ? parseInt(id, 10)
        : NaN
      )
      .filter((id): id is number => !isNaN(id))
  }, [fkInfo?.isArray, currentValue])

  // ── Grouped-feature layout (camera + AI) ────────────────────────────────
  // Camera and AI features render as one labeled row PER UI display group, with
  // the group name in the far-left label column (like "Cable Type" / "Battery
  // Type"). Camera groups come from lookup_camera_features.ui_display_group; AI
  // groups come from lookup_ai_features.category, surfaced by the backend under
  // the same ui_display_group key so this one code path serves both.
  const isCameraFeaturesField =
    fkInfo?.isArray === true &&
    fkInfo?.table === 'mobile_specs.lookup_camera_features'

  const isAiFeaturesField =
    fkInfo?.isArray === true &&
    fkInfo?.table === 'mobile_specs.lookup_ai_features'

  const isGroupedFeaturesField = isCameraFeaturesField || isAiFeaturesField

  const CAMERA_UI_GROUP_ORDER = [
    'Core Photography Features',
    'Imaging Controls & Raw / Pro Features',
    'Zoom & Stabilization',
    'Location & Metadata',
    'Video Features',
    'Camera Assistance',
    'AI Features',
    'Special Effects & Filters',
    'Hardware Features',
  ]

  // AI display groups in canonical order. 'AI Camera Features' is intentionally
  // omitted here: those live under the Camera Features section, not this one.
  const AI_UI_GROUP_ORDER = [
    'AI Core Features',
    'AI Photo Features',
    'AI Display Features',
    'AI Battery Features',
    'AI Performance Features',
    'AI Audio Features',
    'AI System Features',
  ]

  const UI_GROUP_ORDER = isAiFeaturesField
    ? AI_UI_GROUP_ORDER
    : CAMERA_UI_GROUP_ORDER

  // id → ui_display_group from the lookup-values response (committed features).
  const idToGroup = useMemo(() => {
    const m = new Map<number, string>()
    for (const row of lookupResp?.values ?? []) {
      if (row.id != null && row.ui_display_group) m.set(row.id, row.ui_display_group)
    }
    return m
  }, [lookupResp])

  // Bucket committed ids + pending previews under their UI display group, in
  // canonical order. ALL groups in UI_GROUP_ORDER are emitted even when empty,
  // so the admin can Add an already-in-DB value into any group (an empty group
  // with no extracted value would otherwise be invisible and unfillable).
  // Leftover non-canonical groups (e.g. a stray 'Other') are appended last.
  const featureGroups = useMemo(() => {
    if (!isGroupedFeaturesField) return null
    const buckets = new Map<string, { ids: number[]; pending: typeof stagingPreviews }>()
    const ensure = (g: string) => {
      if (!buckets.has(g)) buckets.set(g, { ids: [], pending: [] })
      return buckets.get(g)!
    }
    // Seed every canonical group so it always renders (with its own Add button).
    for (const g of UI_GROUP_ORDER) ensure(g)

    for (const id of currentIds) ensure(idToGroup.get(id) ?? 'Other').ids.push(id)
    for (const p of stagingPreviews) {
      if (p.resolution === 'commit_as_null') continue
      // New canonicals carry their group in new_row_data. Mapped-to-existing
      // previews don't — their group is the resolved canonical's group, looked
      // up by resolved_lookup_id (the lookup-values response carries it).
      const groupFromNewRow = p.new_row_data?.ui_display_group as string | undefined
      const groupFromResolved =
        p.resolved_lookup_id != null ? idToGroup.get(p.resolved_lookup_id) : undefined
      const g = groupFromNewRow ?? groupFromResolved ?? 'Other'
      ensure(g).pending.push(p)
    }
    const ordered: Array<[string, { ids: number[]; pending: typeof stagingPreviews }]> = []
    for (const g of UI_GROUP_ORDER) {
      ordered.push([g, buckets.get(g)!])
      buckets.delete(g)
    }
    // Any non-canonical leftover group (only created if real data landed in it).
    for (const [g, v] of buckets) ordered.push([g, v])
    return ordered
  }, [isGroupedFeaturesField, currentIds, idToGroup, stagingPreviews]) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep currentValue in sync ONLY when the `value` prop genuinely changes
  // (a real package reload — switching phones, a conflict resolved elsewhere).
  //
  // CRITICAL: we must NOT resync on every render or whenever `editing` toggles.
  // After an optimistic save we set currentValue locally and deliberately skip
  // the full package refetch, so the `value` prop stays stale (e.g. null) while
  // currentValue holds the new value (e.g. 81). A naive `setCurrentValue(value)`
  // here would immediately clobber the optimistic value back to the stale prop
  // the instant `editing` flips to false — which is exactly the "reverts to
  // null, then self-corrects ~10s later when the package finally refetches" bug.
  //
  // By comparing against the previous prop value we only resync on a true
  // external change, leaving optimistic edits intact.
  const prevValueRef = useRef<unknown>(value)
  useEffect(() => {
    const prev = prevValueRef.current
    const changed = Array.isArray(value) || Array.isArray(prev)
      ? JSON.stringify(value) !== JSON.stringify(prev)
      : value !== prev
    if (changed) {
      prevValueRef.current = value
      // Don't stomp an in-progress text edit; otherwise adopt the new prop.
      if (!editing) setCurrentValue(value)
    }
  }, [value, editing])

  // Reset the per-field undo/redo history whenever the field identity changes
  // (e.g. switching phones), so stale history can't leak across phones.
  useEffect(() => {
    setUndoStack([])
    setRedoStack([])
  }, [fieldPath])

  // ── Tooltip ───────────────────────────────────────────────────────────
  const [tooltipVisible, setTooltipVisible] = useState(false)
  const [tooltipPos,     setTooltipPos]     = useState<{ bottom: number; left: number } | null>(null)
  const [mounted,        setMounted]        = useState(false)
  const valueRef = useRef<HTMLDivElement>(null)
  const rowRef   = useRef<HTMLDivElement>(null)
  useEffect(() => { setMounted(true) }, [])

  // ── Field focus (from staging breadcrumb) ────────────────────────────
  // When a staging card breadcrumb requests this field, scroll it into view
  // and flash it twice. Nonce makes re-clicking the same field re-fire.
  useEffect(() => {
    if (!fieldFocusRequest || fieldFocusRequest.fieldPath !== fieldPath) return
    const el = rowRef.current
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.remove('field-flash')
    // Force reflow so re-adding the class restarts the animation.
    void el.offsetWidth
    el.classList.add('field-flash')
    const t = setTimeout(() => el.classList.remove('field-flash'), 1300)
    return () => clearTimeout(t)
  }, [fieldFocusRequest, fieldPath])

  // ── Handlers ──────────────────────────────────────────────────────────

  function handleClick(e: React.MouseEvent) {
    // Single click = highlight request; don't fire during double-click
    if (e.detail === 1) {
      setHighlight(fieldPath)
    }
  }

  function handleDoubleClick() {
    if (!isEditable || saving) return
    // Boolean fields use the segmented control (always visible); no text edit.
    if (boolInfo) return
    // Array FK fields use FkArrayEditor (always visible, no double-click needed)
    if (fkInfo?.isArray) return
    // Scalar FK fields use the picker dropdown instead of a raw text input
    if (fkInfo && !fkInfo.isArray) {
      setScalarEditing(true)
      return
    }
    setInputVal(currentValue === null ? '' : rawDisplay(currentValue))
    setSaveError(null)
    setEditing(true)
    setTimeout(() => inputRef.current?.select(), 0)
  }

  // Persist a value to final_json via the override endpoint.
  // Returns the coerced value the server stored, or throws on failure.
  // This is the ONLY network call per edit. We deliberately do NOT call the
  // full refresh() afterwards — that re-fetches the entire phone package
  // (conflicts + staging + final_json) and was the main cause of the ~30s
  // per-edit latency. Instead we update currentValue optimistically and patch
  // just the gate's null counter from the endpoint's own response.
  async function persistValue(newValue: unknown, reason: string): Promise<unknown> {
    const res = await adminApi<OverrideResponse>('/approval/spec/override', {
      method: 'POST',
      body: {
        session_id:      sessionId,
        final_id:        finalId,
        field_path:      fieldPath,
        new_value:       newValue,
        override_reason: reason,
      },
    })
    // Update the live null counter in the store without a full refetch.
    if (typeof res.fields_remaining_null === 'number') {
      patchGate({ fields_remaining_null: res.fields_remaining_null })
    }
    return res.new_value
  }

  async function handleSave() {
    if (!sessionId || !finalId || !editing) return
    const newValue = coerceInput(inputVal, currentValue)

    // Deep-equality check: arrays can't be compared with === (reference differs)
    const isUnchanged = Array.isArray(newValue) && Array.isArray(currentValue)
      ? JSON.stringify(newValue) === JSON.stringify(currentValue)
      : newValue === currentValue
    if (isUnchanged) { setEditing(false); return }

    // Snapshot the value we're leaving so it can be undone. Capture BEFORE the
    // optimistic update so undo returns to exactly what was on screen.
    const previousValue = currentValue

    // Optimistic UI: show the new value immediately, close the editor.
    setCurrentValue(newValue)
    setEditing(false)
    setSaving(true)
    setSaveError(null)
    try {
      const stored = await persistValue(newValue, 'admin manual override')
      // Reconcile with the server's coerced value (e.g. "5" → 5).
      setCurrentValue(stored)
      // A new manual edit extends the undo stack and invalidates any redo branch.
      setUndoStack((s) => [...s, previousValue])
      setRedoStack([])
    } catch (err) {
      // Roll back the optimistic update on failure.
      setCurrentValue(previousValue)
      setSaveError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  async function handleUndo() {
    if (!sessionId || !finalId || undoStack.length === 0 || saving) return
    const target = undoStack[undoStack.length - 1]
    const fromValue = currentValue

    // Optimistic
    setCurrentValue(target)
    setSaving(true)
    try {
      const stored = await persistValue(target, 'admin undo')
      setCurrentValue(stored)
      // Pop from undo, push the value we left onto redo.
      setUndoStack((s) => s.slice(0, -1))
      setRedoStack((r) => [...r, fromValue])
    } catch (err) {
      setCurrentValue(fromValue)
      setSaveError(err instanceof Error ? err.message : 'Undo failed')
    } finally {
      setSaving(false)
    }
  }

  async function handleRedo() {
    if (!sessionId || !finalId || redoStack.length === 0 || saving) return
    const target = redoStack[redoStack.length - 1]
    const fromValue = currentValue

    // Optimistic
    setCurrentValue(target)
    setSaving(true)
    try {
      const stored = await persistValue(target, 'admin redo')
      setCurrentValue(stored)
      // Pop from redo, push the value we left back onto undo.
      setRedoStack((r) => r.slice(0, -1))
      setUndoStack((s) => [...s, fromValue])
    } catch (err) {
      setCurrentValue(fromValue)
      setSaveError(err instanceof Error ? err.message : 'Redo failed')
    } finally {
      setSaving(false)
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter')  handleSave()
    if (e.key === 'Escape') { setEditing(false); setSaveError(null) }
  }

  // Boolean segmented-control change: set true / false / null directly. Reuses
  // the same optimistic-save + undo/redo machinery as a manual text edit, so
  // boolean edits are undoable and update the gate's null counter identically.
  async function handleBoolChange(next: boolean | null) {
    if (!sessionId || !finalId || saving) return
    if (next === currentValue) return  // no-op if unchanged
    const previousValue = currentValue
    setCurrentValue(next)
    setSaving(true)
    setSaveError(null)
    try {
      const stored = await persistValue(next, 'admin manual override')
      setCurrentValue(stored)
      setUndoStack((s) => [...s, previousValue])
      setRedoStack([])
    } catch (err) {
      setCurrentValue(previousValue)
      setSaveError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  // ── Render ────────────────────────────────────────────────────────────

  // Grouped-feature layout (camera + AI): one labeled row per UI display group,
  // with the group name in the far-left label column (aligned with other field
  // labels like "Cable Type"). Each group reuses FkArrayEditor for its pills
  // (committed + pending) and Add control, scoped to that group's ids.
  if (isGroupedFeaturesField && fkInfo && featureGroups) {
    return (
      <div ref={rowRef} id={fieldRowDomId(fieldPath)} className="flex flex-col">
        {featureGroups.length === 0 ? (
          <div className="flex items-start gap-2 px-3 py-1.5">
            <span className="w-1.5 h-1.5 mt-[5px] rounded-full flex-shrink-0 bg-[var(--color-bg-elevated)]" />
            <span className="text-[11px] text-[var(--color-text-muted)] flex-shrink-0 w-44 truncate pt-[1px]">
              {label}
            </span>
            <div className="flex-1 min-w-0">
              <FkArrayEditor
                fieldPath={fieldPath}
                currentIds={currentIds}
                fkInfo={fkInfo}
                lookupMap={lookupMap}
                stagingPreviews={stagingPreviews}
              />
            </div>
          </div>
        ) : (
          featureGroups.map(([group, { ids, pending }]) => (
            <div
              key={group}
              className="group relative flex items-start gap-2 px-3 py-1.5 rounded-md hover:bg-[var(--lp-accent-soft)] transition-colors duration-100"
            >
              {/* Group name in the far-left label column (no source dot) */}
              <span
                className="text-[11px] text-[var(--color-text-muted)] flex-shrink-0 w-44 pt-[1px] leading-snug"
                title={group}
              >
                {group}
              </span>
              {/* Pills + Add for this group */}
              <div className="flex-1 min-w-0">
                <FkArrayEditor
                  fieldPath={fieldPath}
                  currentIds={ids}
                  baseIds={currentIds}
                  fkInfo={fkInfo}
                  lookupMap={lookupMap}
                  stagingPreviews={pending}
                />
              </div>
            </div>
          ))
        )}
      </div>
    )
  }

  return (
    <div
      ref={rowRef}
      id={fieldRowDomId(fieldPath)}
      className={cn(
        'group relative flex items-start gap-2 px-3 py-1.5 rounded-md',
        'hover:bg-[var(--lp-accent-soft)] transition-colors duration-100',
        depth > 0 && 'ml-4',
      )}
      style={{ paddingLeft: depth > 0 ? `${depth * 12 + 12}px` : undefined }}
      onClick={handleClick}
    >
      {/* Source dot */}
      <div className="mt-[5px] flex-shrink-0">
        {evidence ? (
          <SourceDot grounded={evidence.grounded} enriched={evidence.enriched} />
        ) : (
          <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--color-bg-elevated)]" />
        )}
      </div>

      {/* Label */}
      <span className="text-[11px] text-[var(--color-text-muted)] flex-shrink-0 w-44 truncate pt-[1px]" title={label}>
        {label}
      </span>

      {/* Value */}
      <div
        ref={valueRef}
        className="flex-1 min-w-0"
        onMouseEnter={() => {
          if (!evidence) return
          if (valueRef.current) {
            const r = valueRef.current.getBoundingClientRect()
            const left = Math.min(r.left, window.innerWidth - 296)
            setTooltipPos({ bottom: window.innerHeight - r.top + 6, left })
          }
          setTooltipVisible(true)
        }}
        onMouseLeave={() => { setTooltipVisible(false); setTooltipPos(null) }}
        onDoubleClick={handleDoubleClick}
      >
        {boolInfo ? (
          // Boolean column — segmented True / False (/ Null) control. Prevents
          // typing arbitrary strings into a boolean DB column. Null is offered
          // only when the column is nullable.
          <BooleanSegmentedControl
            value={
              currentValue === true ? true
              : currentValue === false ? false
              : null
            }
            allowNull={boolInfo.nullable}
            disabled={saving}
            onChange={handleBoolChange}
          />
        ) : scalarEditing && fkInfo && !fkInfo.isArray ? (
          <FkScalarEditor
            fieldPath={fieldPath}
            currentId={
              typeof currentValue === 'number' ? currentValue
              : typeof currentValue === 'string' && currentValue !== '' ? parseInt(currentValue, 10)
              : null
            }
            fkInfo={fkInfo}
            lookupMap={lookupMap}
            onSaved={(newId, previousValue) => {
              // Mirror the manual-edit history behaviour for the scalar FK picker:
              // record the previous value on the undo stack and clear redo.
              setCurrentValue(newId)
              setScalarEditing(false)
              setUndoStack((s) => [...s, previousValue])
              setRedoStack([])
            }}
            onCancel={() => setScalarEditing(false)}
          />
        ) : editing ? (
          <input
            ref={inputRef}
            value={inputVal}
            onChange={(e) => setInputVal(e.target.value)}
            onBlur={handleSave}
            onKeyDown={handleKeyDown}
            className={cn(
              'w-full text-[11px] font-mono rounded px-1.5 py-0.5 outline-none',
              'bg-[var(--color-bg-elevated)] border border-[var(--color-blue-primary)]/60',
              'text-[var(--color-text-primary)]',
            )}
            autoFocus
          />
        ) : fkInfo?.isArray ? (
          // Array FK fields use the interactive editor (add / remove pills).
          // ALL staged values for this field are passed in so each renders as
          // an EXTRA pending pill alongside the committed ones, rather than
          // replacing the field (which would hide committed values + Add).
          <FkArrayEditor
            fieldPath={fieldPath}
            currentIds={currentIds}
            fkInfo={fkInfo}
            lookupMap={lookupMap}
            stagingPreviews={stagingPreviews}
          />
        ) : stagingPreview ? (
          // Staging preview overlay (scalar / non-FK fields only): replaces the
          // raw LLM value until Lock in fires. Array FK fields are handled above
          // so their existing values stay visible.
          <span
            style={{
              color:     stagingPreview.resolution === 'commit_as_null'
                           ? 'var(--color-error)'
                           : 'var(--color-partial)',
              fontStyle: 'italic',
            }}
            className="text-[11px]"
          >
            {stagingPreview.displayValue}
            <span style={{ fontSize: '10px', opacity: 0.6, marginLeft: 4 }}>
              {stagingPreview.resolution === 'inserted_new'
                ? '(staged new)'
                : stagingPreview.resolution === 'mapped_to_existing'
                ? '(mapped)'
                : '(→ null)'}
            </span>
          </span>
        ) : (
          <FkValueDisplay
            value={currentValue}
            lookupMap={lookupMap}
            fkIsArray={false}
            isNull={isNull}
            isEditable={isEditable}
          />
        )}

        {/* Evidence callout — portalled to document.body to escape
             will-change:transform stacking contexts on panel ancestors */}
        {mounted && tooltipVisible && evidence && tooltipPos && createPortal(
          <div
            className="lp-scene lp-surface text-[10px] pointer-events-none"
            style={{
              position:  'fixed',
              bottom:    tooltipPos.bottom,
              left:      tooltipPos.left,
              width:     '18rem',
              zIndex:    9999,
              padding:   '10px 12px 10px',
              animation: 'fadeSlideIn 0.12s ease-out both',
            }}
          >
            {/* Source label */}
            <p className="text-[var(--color-blue-hover)] font-semibold mb-1.5 text-[10px] leading-tight">
              {evidence.source_label}
            </p>

            {/* Evidence text */}
            {evidence.evidence_text && (
              <p className="text-[var(--color-text-body)] leading-relaxed line-clamp-5 text-[10px]">
                &ldquo;{evidence.evidence_text}&rdquo;
              </p>
            )}

            {/* Char range */}
            {evidence.char_start != null && (
              <p className="text-[var(--color-text-disabled)] mt-2 font-mono text-[9px]">
                chars {evidence.char_start}&ndash;{evidence.char_end}
              </p>
            )}

            {/* Downward caret arrow pointing toward the field */}
            <div
              className="absolute"
              style={{
                bottom:      -6,
                left:        14,
                width:       12,
                height:      12,
                transform:   'rotate(45deg)',
                background:  'rgba(6, 8, 14, 0.82)',
                borderRight: '1px solid rgba(120, 160, 255, 0.12)',
                borderBottom:'1px solid rgba(120, 160, 255, 0.12)',
              }}
            />
          </div>,
          document.body,
        )}
      </div>

      {/* Saving spinner */}
      {saving && (
        <Loader2 className="w-3 h-3 text-[var(--color-blue-primary)] animate-spin flex-shrink-0 mt-[3px]" />
      )}

      {/* Undo / redo buttons — stack-based, support multiple steps. Persist
          for the whole session (no 30s timeout). Hidden while actively
          editing or saving to avoid mid-flight clicks. */}
      {!editing && !saving && (undoStack.length > 0 || redoStack.length > 0) && (
        <div className="flex-shrink-0 flex items-center gap-0.5">
          {undoStack.length > 0 && (
            <button
              onClick={(e) => { e.stopPropagation(); handleUndo() }}
              className={cn(
                'flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px]',
                'text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] hover:bg-[var(--lp-accent-soft)]',
                'transition-colors',
              )}
              title={`Undo (${undoStack.length} step${undoStack.length > 1 ? 's' : ''} available)`}
            >
              <RotateCcw className="w-2.5 h-2.5" /> undo
            </button>
          )}
          {redoStack.length > 0 && (
            <button
              onClick={(e) => { e.stopPropagation(); handleRedo() }}
              className={cn(
                'flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px]',
                'text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] hover:bg-[var(--lp-accent-soft)]',
                'transition-colors',
              )}
              title={`Redo (${redoStack.length} step${redoStack.length > 1 ? 's' : ''} available)`}
            >
              <RotateCw className="w-2.5 h-2.5" /> redo
            </button>
          )}
        </div>
      )}

      {/* Inline save error */}
      {saveError && (
        <span className="text-[10px] text-[var(--color-error)] flex-shrink-0 max-w-32 truncate">
          {saveError}
        </span>
      )}
    </div>
  )
}
