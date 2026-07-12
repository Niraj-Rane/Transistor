'use client'

import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import type {
  StagingEntry,
  LookupSchema,
  LookupColumnDef,
  LookupValuesResponse,
  StagingResolveRequest,
} from '@/types/staging'
import { Plus, Link2, XCircle, Loader2, Lock } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EnumSelect } from './EnumSelect'
import { useCameraFormFillBus, type CameraFormValues } from '@/store/cameraFormFillBus'

interface CameraFeatureWizardProps {
  entry:        StagingEntry
  onResolved:   () => void
  /** Manual draft mode: the admin is adding a feature the pipeline missed.
   *  No DB row exists yet (entry.staging_id is a sentinel like -1). The brand
   *  alias is an editable input (empty) rather than the locked extracted value,
   *  no field is pre-filled, and 'Insert new' first mints the staging row via
   *  POST /staging/manual before writing the resolution preview. */
  manualDraft?: boolean
}

/**
 * CameraFeatureWizard — alias-first N6/Case-C wizard for camera features.
 *
 * The extracted Value is the brand's marketing name (a Layer-5 brand alias),
 * shown LOCKED. The admin's job is to attach it to a brand-agnostic canonical
 * (Layer 4): the `canonical` field is pre-filled with the value but is editable
 * so the admin can type/replace it with the generic descriptor (e.g.
 * "Macro Vision" → "Macro Photography").
 *
 * On "Insert new", new_row_data carries the full canonical metadata PLUS
 * brand_alias (the locked value) + brand_name. The backend Case-C path
 * (staging_resolver._insert_canonical_with_alias) creates the canonical AND the
 * alias row pointing at it, then back-patches the junction with feature_id.
 * Per the master reference §8.1, every junction gets a matching alias row.
 *
 * "Map to existing" points the value at an existing canonical (alias-only).
 */
export function CameraFeatureWizard({ entry, onResolved, manualDraft = false }: CameraFeatureWizardProps) {
  const [formValues,         setFormValues]         = useState<Record<string, unknown>>({})
  const [selectedExistingId, setSelectedExistingId] = useState<number | null>(null)
  const [submitError,        setSubmitError]        = useState<string | null>(null)
  // Manual mode only: the editable brand alias (the user-facing marketing name)
  // and a flag while the mint+resolve round-trip is in flight.
  const [manualBrandAlias,   setManualBrandAlias]   = useState('')
  const [manualBusy,         setManualBusy]         = useState(false)

  // Existing resolution for this staging row (if the admin already resolved it
  // earlier in this session). Used to rehydrate the form on reopen so typed
  // values are not lost when the card collapses/unmounts. Keyed by staging_id.
  const savedResolution = useJarvisStore(
    (s) => s.resolvedStagingPreview[String(entry.staging_id)],
  )

  // Brand name from the phone package (final_json.brand.brand_name). The backend
  // resolves brand_name → brand_id at commit; the alias is brand-specific.
  const phonePackage = useJarvisStore((s) => s.phonePackage)
  const urlRegistryId = useJarvisStore((s) => s.phonePackage?.url_registry_id)
  const finalId       = useJarvisStore((s) => s.finalId)
  const brandName = useMemo<string | null>(() => {
    const fj = phonePackage?.final_json as Record<string, unknown> | null | undefined
    const brand = fj?.brand as Record<string, unknown> | undefined
    const name = brand?.brand_name
    return typeof name === 'string' && name.trim() ? name : null
  }, [phonePackage])

  // ── Derive clean "schema.table" from target_lookup_table ──────────────────
  // target_lookup_table is the 3-part FK-map value
  // "mobile_specs.lookup_camera_features.canonical"; /schema + /values want 2 parts.
  const lookupTable = useMemo(() => {
    const parts = entry.target_lookup_table.split('.')
    return parts.length === 3 ? `${parts[0]}.${parts[1]}` : entry.target_lookup_table
  }, [entry.target_lookup_table])

  // ── Schema query ──────────────────────────────────────────────────────────
  const { data: schema, isLoading: schemaLoading, error: schemaError } = useQuery({
    queryKey: ['lookup-schema', lookupTable],
    queryFn:  () => adminApi<LookupSchema>('/admin/lookup/schema', {
      query: { table: lookupTable },
    }),
  })

  // Editable columns: hide serial PKs and timestamps, then order per the form's
  // required top-down layout. Unlisted columns keep DB order at the end.
  const FIELD_ORDER: string[] = [
    'canonical',
    'subcategory',
    'ontology_category',
    'ui_display_group',
    'feature_type',
    'is_ai_powered',
    'description',
  ]
  const editableColumns = useMemo<LookupColumnDef[]>(() => {
    if (!schema) return []
    const cols = schema.columns.filter(
      (c) => !c.is_pk && c.type !== 'serial' && c.type !== 'timestamp',
    )
    const rank = (name: string) => {
      const i = FIELD_ORDER.indexOf(name)
      return i === -1 ? FIELD_ORDER.length : i
    }
    return [...cols].sort((a, b) => rank(a.name) - rank(b.name))
  }, [schema]) // eslint-disable-line react-hooks/exhaustive-deps

  // The display column = first non-PK, non-FK text column (the canonical name).
  const displayColumn = useMemo(() => {
    if (!schema) return null
    const col = schema.columns.find((c) => !c.is_pk && !c.is_fk && c.type === 'text')
    return col?.name ?? 'canonical'
  }, [schema])

  // ── Existing canonicals (for "Map to existing") ───────────────────────────
  const { data: valuesResp, isLoading: valuesLoading } = useQuery({
    queryKey: ['lookup-values', lookupTable, displayColumn],
    queryFn:  () => adminApi<LookupValuesResponse>('/admin/lookup/values', {
      query: { table: lookupTable, column: displayColumn! },
    }),
    enabled: !!displayColumn,
  })
  const existingValues = valuesResp?.values ?? []

  // ── Copilot fill bridge ─────────────────────────────────────────────────────
  // Register this open wizard with the camera-form fill bus so Qbit's classifier
  // proposal can populate these exact inputs. Only resolves enum values against
  // this form's real allowed_values (so a slightly-off enum is snapped to the
  // valid option, and an invalid one is dropped rather than written). Booleans
  // and free text pass through. Never submits.
  const fillForm = (values: CameraFormValues) => {
    setFormValues((prev) => {
      const next = { ...prev }
      const colByName = new Map(editableColumns.map((c) => [c.name, c]))
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined || v === null) continue
        const col = colByName.get(k)
        if (!col) {
          // canonical may not be in editableColumns under a different name; still set it.
          next[k] = v
          continue
        }
        if (col.allowed_values && col.allowed_values.length > 0) {
          // Snap to a valid enum option (exact, then case-insensitive).
          const opt =
            col.allowed_values.find((o) => o === v) ??
            col.allowed_values.find((o) => String(o).toLowerCase() === String(v).toLowerCase())
          if (opt) next[k] = opt
          // If no valid option matches, leave the field for the admin to pick.
        } else if (col.type === 'boolean') {
          next[k] = Boolean(v)
        } else {
          next[k] = v
        }
      }
      return next
    })
    setSubmitError(null)
  }

  useEffect(() => {
    const key = (entry.extracted_value || '').trim().toLowerCase()
    if (!key) return
    const bus = useCameraFormFillBus.getState()
    bus.register({ stagingId: entry.staging_id, featureKey: key, fill: fillForm })
    return () => useCameraFormFillBus.getState().unregister(entry.staging_id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.staging_id, entry.extracted_value, editableColumns.length])

  // Seed the form on mount / when the row's saved resolution changes.
  //
  // Priority:
  //   1. If this staging row was already resolved earlier (savedResolution),
  //      rehydrate every field from its new_row_data so reopening the card
  //      shows the admin's prior answers (editable). Alias-only keys
  //      (brand_alias, brand_name, feature_id) are NOT form fields — stripped.
  //   2. Otherwise pre-fill canonical with the extracted value and default
  //      boolean columns to explicit false (so the toggle's visible "No"
  //      matches the stored value).
  const ALIAS_ONLY_KEYS = ['brand_alias', 'brand_name', 'feature_id']
  useEffect(() => {
    if (!editableColumns.length) return

    // Restore the "map to existing" selection if that was the prior resolution.
    if (
      savedResolution?.resolution === 'mapped_to_existing' &&
      typeof savedResolution.resolved_lookup_id === 'number'
    ) {
      setSelectedExistingId(savedResolution.resolved_lookup_id)
    }

    setFormValues((prev) => {
      // Only seed once — don't clobber values the admin is actively editing.
      if (Object.keys(prev).length > 0) return prev

      // (1) Rehydrate from a prior resolution if present.
      const savedRow = savedResolution?.new_row_data
      if (savedRow && typeof savedRow === 'object') {
        const seeded: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(savedRow)) {
          if (!ALIAS_ONLY_KEYS.includes(k)) seeded[k] = v
        }
        // Ensure booleans are explicit (defensive) so toggles render correctly.
        for (const c of editableColumns) {
          if (c.type === 'boolean' && seeded[c.name] === undefined) {
            seeded[c.name] = false
          }
        }
        return seeded
      }

      // (2) Fresh card — pre-fill canonical + boolean defaults.
      const next: Record<string, unknown> = {}
      const hasCanonical = editableColumns.some((c) => c.name === 'canonical')
      const target = hasCanonical
        ? 'canonical'
        : editableColumns.find((c) => c.type === 'text' && !c.is_fk && !c.allowed_values)?.name
      if (target) {
        next[target] = entry.extracted_value
      }
      for (const c of editableColumns) {
        if (c.type === 'boolean' && next[c.name] === undefined) {
          next[c.name] = false
        }
      }
      return next
    })
  }, [editableColumns.length, entry.extracted_value, savedResolution]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Field renderer ────────────────────────────────────────────────────────
  function renderField(col: LookupColumnDef) {
    const value = formValues[col.name]

    // CHECK-enum → styled dropdown (ontology_category, ui_display_group, feature_type)
    if (col.allowed_values && col.allowed_values.length > 0) {
      return (
        <EnumSelect
          value={(value as string) ?? null}
          options={col.allowed_values}
          onChange={(v) => setFormValues((prev) => ({ ...prev, [col.name]: v }))}
        />
      )
    }

    // boolean → toggle (is_ai_powered)
    if (col.type === 'boolean') {
      return (
        <button
          type="button"
          onClick={() => setFormValues((prev) => ({ ...prev, [col.name]: !prev[col.name] }))}
          className={cn(
            'px-3 py-1.5 rounded-md text-sm transition-colors w-fit',
            value
              ? 'bg-[var(--color-done)]/20 text-[var(--color-done)] border border-[var(--color-done)]/30'
              : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border border-[var(--color-border)]',
          )}
        >
          {value ? 'Yes' : 'No'}
        </button>
      )
    }

    // integer
    if (col.type === 'integer') {
      return (
        <input
          type="number"
          value={(value as number) ?? ''}
          onChange={(e) => setFormValues((prev) => ({ ...prev, [col.name]: e.target.value ? parseInt(e.target.value, 10) : null }))}
          className="w-full px-2.5 py-1.5 rounded-md bg-[var(--color-bg-base)] border border-[var(--color-border)] text-sm text-[var(--color-text-body)] focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors"
        />
      )
    }

    // default: text
    return (
      <input
        type="text"
        value={(value as string) ?? ''}
        onChange={(e) => setFormValues((prev) => ({ ...prev, [col.name]: e.target.value || null }))}
        placeholder={col.name.replace(/_/g, ' ')}
        className="w-full px-2.5 py-1.5 rounded-md bg-[var(--color-bg-base)] border border-[var(--color-border)] text-sm text-[var(--color-text-body)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors"
      />
    )
  }

  // ── Resolution handler (store-only; DB insert happens at commit Step 2.5) ──
  // In manual-draft mode, 'inserted_new' first mints a real lookup_value_staging
  // row (POST /staging/manual) to obtain a staging_id, then writes the preview
  // keyed by that id. Map-to-existing in manual mode also needs a real row,
  // because Lock-in resolves by staging_id. commit_as_null is not offered for a
  // brand-new manual feature (a mistaken add is deleted, not committed as null).
  async function handleResolve(resolution: StagingResolveRequest['resolution']) {
    const setStagingPreview = useJarvisStore.getState().setStagingPreview

    if (resolution === 'mapped_to_existing' && !selectedExistingId) {
      setSubmitError('Select an existing canonical to map to')
      return
    }

    // Manual mode requires the brand alias (the user-facing value) for both
    // insert-new and map-to-existing.
    const aliasValue = manualDraft ? manualBrandAlias.trim() : entry.extracted_value
    if (manualDraft && !aliasValue) {
      setSubmitError('Brand alias is required (the user-facing name)')
      return
    }

    let displayValue             = aliasValue
    let resolved_lookup_id: number | null | undefined
    let new_row_data: Record<string, unknown> | undefined
    let resolution_target_table: string | undefined

    if (resolution === 'inserted_new') {
      // Validate required (NOT NULL, non-PK) columns are filled. Booleans are
      // EXEMPT: false is a valid answer (e.g. is_ai_powered=No), not "missing".
      const missing = editableColumns
        .filter((c) =>
          !c.nullable &&
          c.type !== 'boolean' &&
          (formValues[c.name] === undefined || formValues[c.name] === null || formValues[c.name] === ''),
        )
        .map((c) => c.name)
      if (missing.length > 0) {
        setSubmitError(`Required: ${missing.map((m) => m.replace(/_/g, ' ')).join(', ')}`)
        return
      }
      const canonicalName = editableColumns.some((c) => c.name === 'canonical')
        ? 'canonical'
        : editableColumns.find((c) => c.type === 'text' && !c.is_fk && !c.allowed_values)?.name
      displayValue = manualDraft
        ? aliasValue
        : (canonicalName ? String(formValues[canonicalName] ?? entry.extracted_value) : entry.extracted_value)

      // Case C payload: canonical metadata + brand alias + brand_name. In manual
      // mode the alias is the editable field; otherwise it's the locked value.
      new_row_data = {
        ...formValues,
        brand_alias: aliasValue,
        brand_name:  brandName,
      }
      resolution_target_table = lookupTable
    }

    if (resolution === 'mapped_to_existing') {
      // The pill shows the BRAND ALIAS (the brand's marketing name = the
      // extracted value), never the canonical it maps to. Mapping "Ultra-Wide
      // Macro" onto canonical "Macro Photography" must still read "Ultra-Wide
      // Macro" in the rendered panel. aliasValue is the extracted value (or the
      // manual alias input); the canonical is only used as the resolution target.
      displayValue            = aliasValue
      resolved_lookup_id      = selectedExistingId
      resolution_target_table = lookupTable

      // ALIAS BACK-PROPAGATION. The locked extracted value (or manual alias) is
      // this brand's marketing name for the chosen canonical — e.g. Vivo's
      // "Astro" mapped onto canonical "Astrophotography". Register it in
      // lookup_feature_aliases (feature_id = the mapped canonical) so every
      // future phone of this brand auto-matches the name instead of re-staging,
      // AND so the user frontend can show the per-brand name. Sent as
      // new_row_data; the backend (staging/resolve + commit Step 2.5) detects
      // brand_alias on a mapped_to_existing row and inserts an alias-only row
      // (no new canonical, no status flip). The (brand_alias, brand_id) unique
      // constraint + C7 race handler make a repeat map idempotent.
      new_row_data = {
        feature_id:  selectedExistingId,
        brand_alias: aliasValue,
        brand_name:  brandName,
      }
    }

    if (resolution === 'commit_as_null') {
      displayValue = 'null'
    }

    // ── Manual draft: mint the real staging row first, then key the preview to
    // the returned staging_id. Any failure aborts without writing a preview. ──
    let stagingId = entry.staging_id
    if (manualDraft) {
      if (!urlRegistryId) {
        setSubmitError('No phone loaded')
        return
      }
      const canonicalName = editableColumns.some((c) => c.name === 'canonical')
        ? 'canonical'
        : editableColumns.find((c) => c.type === 'text' && !c.is_fk && !c.allowed_values)?.name
      // extracted_value on the staging row is the canonical (insert-new) or the
      // alias (map-to-existing, where there's no new canonical being authored).
      const stagingExtractedValue =
        resolution === 'inserted_new' && canonicalName
          ? String(formValues[canonicalName] ?? aliasValue)
          : aliasValue
      setManualBusy(true)
      setSubmitError(null)
      try {
        const resp = await adminApi<{ staging_entry: { staging_id: number } }>(
          '/approval/staging/manual',
          {
            method: 'POST',
            body: {
              url_registry_id:     urlRegistryId,
              extracted_value:     stagingExtractedValue,
              field_path:          'camera_features',
              target_lookup_table: 'mobile_specs.lookup_camera_features.canonical',
            },
          },
        )
        stagingId = resp.staging_entry.staging_id
      } catch (err) {
        setManualBusy(false)
        setSubmitError(err instanceof Error ? err.message : 'Failed to create feature')
        return
      }
      setManualBusy(false)
    }

    setStagingPreview(stagingId, {
      staging_id: stagingId,
      field_path: entry.field_path,
      displayValue,
      resolution,
      resolved_lookup_id,
      new_row_data,
      resolution_target_table,
      // Brand alias = the extracted value (or manual alias). Lets the rendered
      // pill show the brand name for mapped features regardless of displayValue.
      aliasValue,
    })

    setSubmitError(null)
    onResolved()
  }

  // ── Loading / error ───────────────────────────────────────────────────────
  if (schemaLoading || valuesLoading) {
    return (
      <div className="flex items-center gap-2 py-4 text-[var(--color-text-muted)]">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span className="text-xs">Loading camera feature schema…</span>
      </div>
    )
  }

  if (schemaError) {
    return (
      <div className="py-3 px-3 rounded-md bg-[var(--color-error)]/5 border border-[var(--color-error)]/20">
        <p className="text-xs text-[var(--color-error)]">
          Failed to load schema for {entry.target_lookup_table}.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 pt-2">

      {/* Brand alias — in manual mode this is an editable input (the user-facing
          marketing name the admin is authoring). Otherwise it's the locked
          extracted Value (the brand marketing name the pipeline pulled). */}
      <div className="flex flex-col gap-1">
        <label className="text-[11px] text-[var(--color-text-muted)] flex items-center gap-1.5">
          brand alias
          {!manualDraft && <Lock className="w-2.5 h-2.5 text-[var(--color-text-disabled)]" />}
          {manualDraft && <span className="text-[var(--color-error)] text-[9px]">*</span>}
          {brandName && <span className="text-[var(--color-text-disabled)]">· {brandName}</span>}
        </label>
        {manualDraft ? (
          <input
            autoFocus
            type="text"
            value={manualBrandAlias}
            onChange={(e) => { setManualBrandAlias(e.target.value); setSubmitError(null) }}
            placeholder="User-facing name (e.g. Leveler)"
            className="w-full px-2.5 py-1.5 rounded-md bg-[var(--color-bg-base)] border border-[var(--color-border)] text-sm font-mono text-[var(--color-partial)] placeholder:text-[var(--color-text-muted)] placeholder:font-sans focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors"
          />
        ) : (
          <div className="flex items-center px-2.5 py-1.5 rounded-md bg-[var(--color-bg-elevated)] border border-[var(--color-border)] text-sm font-mono text-[var(--color-partial)] select-text">
            {entry.extracted_value}
          </div>
        )}
      </div>

      {/* ── Insert new canonical (the value maps to this generic descriptor) ── */}
      <div className="flex flex-col gap-2.5 p-3 rounded-lg bg-[var(--color-bg-elevated)] border border-[var(--color-border)]">
        <span className="text-[10px] text-[var(--color-text-disabled)] uppercase tracking-wider mb-1">Insert new canonical feature</span>
        {editableColumns.map((col) => {
          if (col.name === 'is_ai_powered') return null

          if (col.name === 'feature_type') {
            const aiCol = editableColumns.find((c) => c.name === 'is_ai_powered')
            return (
              <div key="feature_type__row" className="flex items-end gap-3">
                <div className="flex flex-col gap-1 flex-1 min-w-0">
                  <label className="text-[11px] text-[var(--color-text-muted)] flex items-center gap-1">
                    {col.name.replace(/_/g, ' ')}
                    {!col.nullable && <span className="text-[var(--color-error)] text-[9px]">*</span>}
                  </label>
                  {renderField(col)}
                </div>
                {aiCol && (
                  <div className="flex flex-col gap-1 flex-shrink-0">
                    <label className="text-[11px] text-[var(--color-text-muted)] flex items-center gap-1">
                      {aiCol.name.replace(/_/g, ' ')}
                      {!aiCol.nullable && <span className="text-[var(--color-error)] text-[9px]">*</span>}
                    </label>
                    {renderField(aiCol)}
                  </div>
                )}
              </div>
            )
          }

          return (
            <div key={col.name} className="flex flex-col gap-1">
              <label className="text-[11px] text-[var(--color-text-muted)] flex items-center gap-1">
                {col.name.replace(/_/g, ' ')}
                {!col.nullable && <span className="text-[var(--color-error)] text-[9px]">*</span>}
              </label>
              {renderField(col)}
            </div>
          )
        })}
      </div>

      {/* ── Map to existing canonical ────────────────────────────────────── */}
      <div className="flex flex-col gap-2 p-3 rounded-lg bg-[var(--color-bg-elevated)] border border-[var(--color-border)]">
        <span className="text-[10px] text-[var(--color-text-disabled)] uppercase tracking-wider mb-1">Map to existing</span>
        {existingValues.length > 0 ? (
          <div className="flex flex-col gap-0.5 max-h-32 overflow-y-auto panel-scroll-light">
            {existingValues.map((row) => (
              <button key={row.id ?? row.value}
                onClick={() => setSelectedExistingId(row.id)}
                className={cn(
                  'flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-xs transition-colors',
                  selectedExistingId === row.id
                    ? 'bg-[var(--color-blue-primary)]/15 text-[var(--color-text-primary)]'
                    : 'text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]',
                )}
              >
                <span className="truncate flex-1">{row.value}</span>
                {row.source === 'pending_staging' && (
                  <span className="text-[9px] px-1 py-0.5 rounded bg-[var(--color-partial)]/15 text-[var(--color-partial)] flex-shrink-0">
                    pending
                  </span>
                )}
              </button>
            ))}
          </div>
        ) : (
          <p className="text-xs text-[var(--color-text-disabled)] py-2">No existing camera features</p>
        )}
      </div>

      {/* Error */}
      {submitError && (
        <div className="px-3 py-2 rounded-md bg-[var(--color-error)]/5 border border-[var(--color-error)]/20">
          <p className="text-xs text-[var(--color-error)]">{submitError}</p>
        </div>
      )}

      {/* Action buttons */}
      <div className="flex items-center gap-2 pt-1">
        <button onClick={() => handleResolve('inserted_new')} disabled={manualBusy}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[var(--color-blue-primary)]/10 text-[var(--color-blue-primary)] border border-[var(--color-blue-primary)]/20 hover:bg-[var(--color-blue-primary)]/20 transition-colors disabled:opacity-40">
          {manualBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
          Insert new
        </button>
        <button onClick={() => handleResolve('mapped_to_existing')} disabled={!selectedExistingId || manualBusy}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[var(--color-done)]/10 text-[var(--color-done)] border border-[var(--color-done)]/20 hover:bg-[var(--color-done)]/20 transition-colors disabled:opacity-40">
          <Link2 className="w-3 h-3" />
          Map to existing
        </button>
        {!manualDraft && (
          <button onClick={() => handleResolve('commit_as_null')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[var(--color-error)]/10 text-[var(--color-error)] border border-[var(--color-error)]/20 hover:bg-[var(--color-error)]/20 transition-colors ml-auto">
            <XCircle className="w-3 h-3" />
            Commit as null
          </button>
        )}
      </div>

    </div>
  )
}
