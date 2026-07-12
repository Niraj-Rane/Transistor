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
import { Plus, Link2, XCircle, Loader2 } from 'lucide-react'
import { EnumSelect } from './EnumSelect'

interface DynamicWizardProps {
  entry:      StagingEntry
  onResolved: () => void
}

export function DynamicWizard({ entry, onResolved }: DynamicWizardProps) {
  const finalId        = useJarvisStore((s) => s.finalId)
  const urlRegistryId  = useJarvisStore((s) => s.phonePackage?.url_registry_id)

  // Existing resolution for this staging row (if the admin already resolved it
  // earlier in this session, or it rehydrated from the localStorage checkpoint).
  // Used to restore EVERY entered field on reopen — not just the canonical name —
  // so non-primary inputs like `description` don't vanish after "Insert new".
  const savedResolution = useJarvisStore(
    (s) => s.resolvedStagingPreview[String(entry.staging_id)],
  )

  // ── Parse extracted_value ─────────────────────────────────────────────────
  // in_the_box staging entries created before the dict-handling normalizer fix
  // store a Python dict repr like "{'quantity': 1, 'item_name': 'USB Cable', ...}"
  // as extracted_value. Parse out the item_name so the wizard is usable.
  const parsedExtractedValue = useMemo(() => {
    const v = entry.extracted_value
    if (v.startsWith("{")) {
      const m = v.match(/['"]item_name['"\s]*:\s*['"]([^'"]+)['"]/)
      if (m) return m[1]
    }
    return v
  }, [entry.extracted_value])

  const [formValues,         setFormValues]         = useState<Record<string, unknown>>({})
  const [selectedExistingId, setSelectedExistingId] = useState<number | null>(null)
  const [submitError,        setSubmitError]        = useState<string | null>(null)

  // ── Derive clean "schema.table" from target_lookup_table ─────────────────
  // The pipeline stores target_lookup_table as the full FK map value:
  // "mobile_specs.lookup_audio_certifications.certification_name" (3 parts)
  // but /admin/lookup/schema and /admin/lookup/values only accept "schema.table" (2 parts).
  const lookupTable = useMemo(() => {
    const parts = entry.target_lookup_table.split('.')
    return parts.length === 3 ? `${parts[0]}.${parts[1]}` : entry.target_lookup_table
  }, [entry.target_lookup_table])

  // ── Schema query ────────────────────────────────────────────────────────
  const { data: schema, isLoading: schemaLoading, error: schemaError } = useQuery({
    queryKey: ['lookup-schema', lookupTable],
    queryFn:  () => adminApi<LookupSchema>('/admin/lookup/schema', {
      query: { table: lookupTable },
    }),
  })

  // ── Existing values query ────────────────────────────────────────────────
  // Determine the primary display column: first non-PK, non-FK text column
  const displayColumn = useMemo(() => {
    if (!schema) return null
    const col = schema.columns.find(
      (c) => !c.is_pk && !c.is_fk && (c.type === 'text' || c.type === 'integer')
    )
    return col?.name ?? null
  }, [schema])

  const { data: valuesResp, isLoading: valuesLoading } = useQuery({
    queryKey: ['lookup-values', lookupTable, displayColumn],
    queryFn:  () => adminApi<LookupValuesResponse>('/admin/lookup/values', {
      query: { table: lookupTable, column: displayColumn! },
    }),
    enabled: !!displayColumn,
  })

  const existingValues = valuesResp?.values ?? []

  // ── Editable columns: hide serial PKs and timestamps ───────────────────
  const editableColumns = useMemo<LookupColumnDef[]>(() => {
    if (!schema) return []
    return schema.columns.filter(
      (c) => !c.is_pk && c.type !== 'serial' && c.type !== 'timestamp'
    )
  }, [schema])

  // Seed the form on mount / when the row's saved resolution changes.
  //
  // Priority:
  //   1. If this staging row was already resolved earlier (savedResolution with
  //      new_row_data), rehydrate EVERY field from new_row_data so reopening the
  //      card shows the admin's prior answers (e.g. description) instead of
  //      losing them. Also restore the "map to existing" selection.
  //   2. Otherwise pre-fill just the first text column with the extracted value.
  //
  // Guarded by `Object.keys(prev).length > 0` so we seed only once and never
  // clobber values the admin is actively typing.
  useEffect(() => {
    if (!editableColumns.length) return

    // Restore a prior "map to existing" selection.
    if (
      savedResolution?.resolution === 'mapped_to_existing' &&
      typeof savedResolution.resolved_lookup_id === 'number'
    ) {
      setSelectedExistingId(savedResolution.resolved_lookup_id)
    }

    setFormValues((prev) => {
      // Seed once only.
      if (Object.keys(prev).length > 0) return prev

      // (1) Rehydrate from a prior resolution if one exists.
      const savedRow = savedResolution?.new_row_data
      if (savedRow && typeof savedRow === 'object') {
        return { ...savedRow }
      }

      // (2) Fresh card — pre-fill the first text column with extracted_value.
      const firstText = editableColumns.find((c) => c.type === 'text' && !c.is_fk)
      return firstText ? { [firstText.name]: parsedExtractedValue } : prev
    })
  }, [editableColumns.length, entry.staging_id, savedResolution]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Field renderer ─────────────────────────────────────────────────────
  function renderField(col: LookupColumnDef) {
    const value = formValues[col.name]

    // CHECK-enum column → styled dropdown of allowed values (e.g. ontology_category,
    // ui_display_group, feature_type). Takes precedence over the generic types.
    if (col.allowed_values && col.allowed_values.length > 0) {
      return (
        <EnumSelect
          value={(value as string) ?? null}
          options={col.allowed_values}
          onChange={(v) => setFormValues((prev) => ({ ...prev, [col.name]: v }))}
        />
      )
    }

    // boolean → toggle
    if (col.type === 'boolean') {
      return (
        <button
          type="button"
          onClick={() =>
            setFormValues((prev) => ({ ...prev, [col.name]: !prev[col.name] }))
          }
          className={`px-3 py-1.5 rounded-md text-sm transition-colors ${
            value
              ? 'bg-[var(--color-done)]/20 text-[var(--color-done)] border border-[var(--color-done)]/30'
              : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border border-[var(--color-border)]'
          }`}
        >
          {value ? 'Yes' : 'No'}
        </button>
      )
    }

    // FK integer → simple select from lookup values
    if (col.is_fk && col.fk_table) {
      return (
        <select
          value={(value as number) ?? ''}
          onChange={(e) =>
            setFormValues((prev) => ({
              ...prev,
              [col.name]: e.target.value ? Number(e.target.value) : null,
            }))
          }
          className="w-full px-2.5 py-1.5 rounded-md bg-[var(--color-bg-base)] border border-[var(--color-border)] text-sm text-[var(--color-text-body)] focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors"
        >
          <option value="">Select…</option>
          {existingValues.map((row) => (
            <option key={row.id ?? row.value} value={row.id ?? ''}>
              {row.value}
            </option>
          ))}
        </select>
      )
    }

    // integer
    if (col.type === 'integer') {
      return (
        <input
          type="number"
          value={(value as number) ?? ''}
          onChange={(e) =>
            setFormValues((prev) => ({
              ...prev,
              [col.name]: e.target.value ? parseInt(e.target.value, 10) : null,
            }))
          }
          className="w-full px-2.5 py-1.5 rounded-md bg-[var(--color-bg-base)] border border-[var(--color-border)] text-sm text-[var(--color-text-body)] focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors"
        />
      )
    }

    // default: text
    return (
      <input
        type="text"
        value={(value as string) ?? ''}
        onChange={(e) =>
          setFormValues((prev) => ({ ...prev, [col.name]: e.target.value || null }))
        }
        placeholder={col.name.replace(/_/g, ' ')}
        className="w-full px-2.5 py-1.5 rounded-md bg-[var(--color-bg-base)] border border-[var(--color-border)] text-sm text-[var(--color-text-body)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors"
      />
    )
  }

  // ── Resolution handler (store-only, no API call) ───────────────────────
  function handleResolve(resolution: StagingResolveRequest['resolution']) {
    const setStagingPreview = useJarvisStore.getState().setStagingPreview

    if (resolution === 'mapped_to_existing' && !selectedExistingId) {
      setSubmitError('Select an existing value to map to')
      return
    }

    let displayValue             = entry.extracted_value
    let resolved_lookup_id: number | null | undefined
    let new_row_data: Record<string, unknown> | undefined
    let resolution_target_table: string | undefined

    if (resolution === 'inserted_new') {
      const firstText = editableColumns.find((c) => c.type === 'text' && !c.is_fk)
      displayValue = firstText
        ? String(formValues[firstText.name] ?? entry.extracted_value)
        : entry.extracted_value
      new_row_data            = { ...formValues }
      resolution_target_table = lookupTable
    }

    if (resolution === 'mapped_to_existing') {
      const matched = existingValues.find((r) => r.id === selectedExistingId)
      displayValue            = matched?.value ?? String(selectedExistingId)
      resolved_lookup_id      = selectedExistingId
      resolution_target_table = lookupTable
    }

    if (resolution === 'commit_as_null') {
      displayValue = 'null'
    }

    setStagingPreview(entry.staging_id, {
      staging_id: entry.staging_id,
      field_path: entry.field_path,
      displayValue,
      resolution,
      resolved_lookup_id,
      new_row_data,
      resolution_target_table,
    })

    setSubmitError(null)
    onResolved()
  }

  // ── Loading / Error ────────────────────────────────────────────────────
  if (schemaLoading || valuesLoading) {
    return (
      <div className="flex items-center gap-2 py-4 text-[var(--color-text-muted)]">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span className="text-xs">Loading schema…</span>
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

      {/* Extracted value display */}
      <div className="flex items-baseline gap-2">
        <span className="text-[10px] text-[var(--color-text-disabled)] uppercase tracking-wider">Value</span>
        <span className="text-sm font-mono text-[var(--color-partial)]">{parsedExtractedValue}</span>
      </div>

      {/* ── Insert New ─────────────────────────────────────────────────── */}
      <div className="flex flex-col gap-2 p-3 rounded-lg bg-[var(--color-bg-elevated)] border border-[var(--color-border)]">
        <span className="text-[10px] text-[var(--color-text-disabled)] uppercase tracking-wider mb-1">Insert new row</span>
        {editableColumns.map((col) => (
          <div key={col.name} className="flex flex-col gap-1">
            <label className="text-[11px] text-[var(--color-text-muted)] flex items-center gap-1">
              {col.name.replace(/_/g, ' ')}
              {!col.nullable && <span className="text-[var(--color-error)] text-[9px]">*</span>}
              {col.is_fk && col.fk_table && (
                <span className="text-[9px] text-[var(--color-text-disabled)]">→ {col.fk_table}</span>
              )}
            </label>
            {renderField(col)}
          </div>
        ))}
      </div>

      {/* ── Map to Existing ────────────────────────────────────────────── */}
      <div className="flex flex-col gap-2 p-3 rounded-lg bg-[var(--color-bg-elevated)] border border-[var(--color-border)]">
        <span className="text-[10px] text-[var(--color-text-disabled)] uppercase tracking-wider mb-1">Map to existing</span>
        {existingValues.length > 0 ? (
          <div className="flex flex-col gap-1 max-h-36 overflow-y-auto panel-scroll-light">
            {existingValues.map((row) => (
              <button
                key={row.id ?? row.value}
                onClick={() => setSelectedExistingId(row.id)}
                className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-sm transition-colors ${
                  selectedExistingId === row.id
                    ? 'bg-[var(--color-blue-primary)]/15 text-[var(--color-text-primary)]'
                    : 'text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]'
                }`}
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
          <p className="text-xs text-[var(--color-text-disabled)] py-2">No existing values found</p>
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
        <button
          onClick={() => handleResolve('inserted_new')}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[var(--color-blue-primary)]/10 text-[var(--color-blue-primary)] border border-[var(--color-blue-primary)]/20 hover:bg-[var(--color-blue-primary)]/20 transition-colors"
        >
          <Plus className="w-3 h-3" />
          Insert new
        </button>
        <button
          onClick={() => handleResolve('mapped_to_existing')}
          disabled={!selectedExistingId}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[var(--color-done)]/10 text-[var(--color-done)] border border-[var(--color-done)]/20 hover:bg-[var(--color-done)]/20 transition-colors disabled:opacity-40"
        >
          <Link2 className="w-3 h-3" />
          Map to existing
        </button>
        <button
          onClick={() => handleResolve('commit_as_null')}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[var(--color-error)]/10 text-[var(--color-error)] border border-[var(--color-error)]/20 hover:bg-[var(--color-error)]/20 transition-colors ml-auto"
        >
          <XCircle className="w-3 h-3" />
          Commit as null
        </button>
      </div>

    </div>
  )
}
