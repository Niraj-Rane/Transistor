'use client'

/**
 * useCopilotApply — turns a Copilot camera-feature proposal into staged values,
 * mirroring EXACTLY what CameraFeatureWizard.handleResolve does, so the result is
 * indistinguishable from a manual add:
 *
 *   1. POST /approval/staging/manual            → mint a real lookup_value_staging
 *                                                  row, obtain its staging_id.
 *   2. setStagingPreview(staging_id, {...})      → store-only preview; the amber
 *                                                  pill + gate counter flow through
 *                                                  the existing machinery. The real
 *                                                  DB insert is deferred to commit
 *                                                  Step 2.5, identical to every other
 *                                                  staged camera feature.
 *
 * NO new write path. NO direct DB mutation. The Copilot never bypasses the
 * pipeline the admin already trusts — it just drives the same two calls.
 *
 * Safety split (matches the design discussed):
 *   - "Map to existing" (Case A/B) is reversible and low-risk → can be applied in
 *     a batch ("apply all matches").
 *   - "NEW canonical + alias" (Case C) authors a new ontology row → each one is
 *     applied individually on an explicit click, never silently batched. This
 *     honours anti-pattern 11.10 (no mass canonical insert without review).
 */

import { useCallback, useState } from 'react'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import type { CameraProposalRow } from './copilotProposalTypes'

const CAMERA_TARGET = 'mobile_specs.lookup_camera_features.canonical'
const CAMERA_FIELD_PATH = 'camera_features'

export interface ApplyResult {
  ok:          boolean
  staging_id?: number
  skipped?:    boolean      // already on phone / already staged — not an error
  skipReason?: string
  error?:      string
}

interface MintResponse {
  staging_entry: { staging_id: number }
  pending_staging_values: number
}

/**
 * Resolve the brand name from the loaded phone package, mirroring the wizard.
 */
function useBrandName(): string | null {
  const phonePackage = useJarvisStore((s) => s.phonePackage)
  const fj = phonePackage?.final_json as Record<string, unknown> | null | undefined
  const brand = fj?.brand as Record<string, unknown> | undefined
  const name = brand?.brand_name
  return typeof name === 'string' && name.trim() ? name : null
}

export function useCopilotApply(onApplied?: () => void) {
  const urlRegistryId = useJarvisStore((s) => s.phonePackage?.url_registry_id ?? null)
  const brandName = useBrandName()

  // Track which input_names are currently being applied / already applied, so
  // the panel can disable buttons and show state per row.
  const [applying, setApplying] = useState<Record<string, boolean>>({})
  const [applied,  setApplied]  = useState<Record<string, number>>({}) // input_name → staging_id

  /**
   * Apply a single proposal row. Returns the result; also updates local
   * applying/applied state so the UI can reflect it.
   */
  const applyRow = useCallback(
    async (row: CameraProposalRow): Promise<ApplyResult> => {
      if (urlRegistryId == null) {
        return { ok: false, error: 'No phone loaded — open a phone in the Jarvis editor first.' }
      }
      // Discard / flag rows are never auto-applied.
      if (row.action.startsWith('Discard') || row.action.startsWith('Flag')) {
        return { ok: false, error: `Row "${row.input_name}" has action "${row.action}" — not applicable.` }
      }
      // Skip rows (already on phone / already aliased) are a no-op success.
      if (row.action.startsWith('Skip')) {
        const reason = row.action.includes('already on this phone')
          ? 'already on phone' : 'already aliased'
        return { ok: true, skipped: true, skipReason: reason }
      }

      const key = row.input_name
      setApplying((p) => ({ ...p, [key]: true }))

      try {
        const isNewCanonical = row.action.startsWith('NEW')
        const aliasValue = row.brand_alias?.trim() || row.input_name.trim()

        // The staging row's extracted_value mirrors the wizard:
        //   - inserted_new → the canonical (the new generic descriptor)
        //   - mapped_to_existing → the alias (the brand marketing name)
        const stagingExtractedValue = isNewCanonical
          ? (row.canonical?.trim() || aliasValue)
          : aliasValue

        // 1. Mint the real staging row.
        const mint = await adminApi<MintResponse>('/approval/staging/manual', {
          method: 'POST',
          body: {
            url_registry_id:     urlRegistryId,
            extracted_value:     stagingExtractedValue,
            field_path:          CAMERA_FIELD_PATH,
            target_lookup_table: CAMERA_TARGET,
          },
        })
        const stagingId = mint.staging_entry.staging_id

        // 2. Build the store preview payload, mirroring handleResolve exactly.
        const setStagingPreview = useJarvisStore.getState().setStagingPreview

        if (isNewCanonical) {
          // Case C — new canonical + alias. new_row_data carries all canonical
          // columns plus brand_alias + brand_name (commit Step 2.5 reads these).
          const new_row_data: Record<string, unknown> = {
            canonical:         row.canonical,
            subcategory:       row.subcategory,
            ontology_category: row.ontology_category,
            ui_display_group:  row.ui_display_group,
            feature_type:      row.feature_type,
            is_ai_powered:     row.is_ai,
            description:       row.description,
            brand_alias:       aliasValue,
            brand_name:        brandName,
          }
          setStagingPreview(stagingId, {
            staging_id:               stagingId,
            field_path:               CAMERA_FIELD_PATH,
            displayValue:             row.canonical,
            resolution:               'inserted_new',
            new_row_data,
            resolution_target_table:  'mobile_specs.lookup_camera_features',
            aliasValue,
          })
        } else {
          // Case A/B — map to an existing canonical (alias only).
          if (row.canonical_id == null) {
            return {
              ok: false,
              error: `Row "${row.input_name}" is a match but has no canonical_id; resolve manually.`,
            }
          }
          setStagingPreview(stagingId, {
            staging_id:               stagingId,
            field_path:               CAMERA_FIELD_PATH,
            displayValue:             aliasValue,  // brand alias, not the canonical it maps to
            resolution:               'mapped_to_existing',
            resolved_lookup_id:       row.canonical_id,
            resolution_target_table:  'mobile_specs.lookup_camera_features',
            aliasValue,
          })
        }

        setApplied((p) => ({ ...p, [key]: stagingId }))
        onApplied?.()
        return { ok: true, staging_id: stagingId }
      } catch (err) {
        // A 409 from /staging/manual means an identical staging entry already
        // exists for this phone — the value is effectively already applied, so
        // treat it as a skip rather than a hard error.
        if (err instanceof AdminApiError && err.status === 409) {
          setApplied((p) => ({ ...p, [key]: -1 }))
          return { ok: true, skipped: true, skipReason: 'already staged' }
        }
        const msg = err instanceof Error ? err.message : 'Apply failed'
        return { ok: false, error: msg }
      } finally {
        setApplying((p) => {
          const next = { ...p }
          delete next[key]
          return next
        })
      }
    },
    [urlRegistryId, brandName, onApplied],
  )

  /**
   * Apply EVERY actionable row in the proposal in one pass:
   *   - matches (Alias to existing)  → staged
   *   - new canonicals (NEW)         → staged (canonical + alias, deferred to commit)
   *   - skip rows / 409 duplicates   → counted as skipped, never errored
   *   - flag / discard               → ignored (not actionable)
   *
   * Unlike the old applyAllMatches, new canonicals are included — the admin
   * asked for a single button that stages everything. Each insert still goes
   * through the exact same mint + setStagingPreview path as a manual add, and
   * the real DB write is still deferred to commit Step 2.5 behind the two-press
   * confirmation gate, so nothing bypasses review.
   */
  const applyAll = useCallback(
    async (rows: CameraProposalRow[]): Promise<{ applied: number; skipped: number; errors: string[] }> => {
      const actionable = rows.filter(
        (r) =>
          r.action.startsWith('Alias to existing') ||
          r.action.startsWith('NEW') ||
          r.action.startsWith('Skip'),
      )
      let appliedCount = 0
      let skippedCount = 0
      const errors: string[] = []
      for (const row of actionable) {
        const res = await applyRow(row)
        if (res.ok && res.skipped) skippedCount += 1
        else if (res.ok) appliedCount += 1
        else if (res.error) errors.push(`${row.input_name}: ${res.error}`)
      }
      return { applied: appliedCount, skipped: skippedCount, errors }
    },
    [applyRow],
  )

  /**
   * Back-compat: apply only the safe reversible matches. Retained so any other
   * caller keeps working; the panel now uses applyAll.
   */
  const applyAllMatches = useCallback(
    async (rows: CameraProposalRow[]): Promise<{ applied: number; skipped: number; errors: string[] }> => {
      const matches = rows.filter(
        (r) => r.action.startsWith('Alias to existing') && r.canonical_id != null,
      )
      let appliedCount = 0
      const errors: string[] = []
      for (const row of matches) {
        const res = await applyRow(row)
        if (res.ok && !res.skipped) appliedCount += 1
        else if (!res.ok && res.error) errors.push(`${row.input_name}: ${res.error}`)
      }
      return { applied: appliedCount, skipped: rows.length - matches.length, errors }
    },
    [applyRow],
  )

  return {
    applyRow,
    applyAll,
    applyAllMatches,
    applying,
    applied,
    canApply: urlRegistryId != null,
  }
}
