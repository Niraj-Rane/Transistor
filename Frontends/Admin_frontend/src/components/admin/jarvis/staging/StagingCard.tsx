'use client'

import { ChevronDown, ChevronRight, Check, AlertCircle, MapPin, RotateCcw, RotateCw, Trash2 } from 'lucide-react'
import { DynamicWizard } from './DynamicWizard'
import { CameraFeatureWizard } from './CameraFeatureWizard'
import type { StagingEntry } from '@/types/staging'
import { useJarvisStore } from '@/store/jarvisStore'
import { useState } from 'react'

interface StagingCardProps {
  entry:      StagingEntry
  isExpanded: boolean
  onToggle:   () => void
  onResolved: () => void
  /** Present only for admin-added manual rows; deletes the staging row entirely.
   *  Undefined for pipeline-staged rows, which are never deletable. */
  onDeleted?: () => void
}

function isCameraFeatureTable(table: string): boolean {
  // target_lookup_table is the 3-part FK-map value
  // "mobile_specs.lookup_camera_features.canonical", so the table name is the
  // MIDDLE segment, not the last. Match the table name anywhere in the path.
  return table.split('.').includes('lookup_camera_features')
}

/** Turn a field_path into a readable breadcrumb, e.g.
 *  'os_and_security.biometrics'      → 'Os And Security › Biometrics'
 *  'camera_lenses[1].autofocus_type' → 'Camera Lenses [1] › Autofocus Type' */
function breadcrumbParts(fieldPath: string): string[] {
  return fieldPath
    .split('.')
    .map((seg) =>
      seg
        .replace(/\[(\d+)\]/g, ' [$1]')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .trim(),
    )
}

export function StagingCard({
  entry, isExpanded, onToggle, onResolved, onDeleted,
}: StagingCardProps) {
  const isCamera = isCameraFeatureTable(entry.target_lookup_table)
  const [confirmDelete, setConfirmDelete] = useState(false)

  // Derive resolved/locked state from store (not from parent prop).
  // Keyed by staging_id (unique per staged value) — NOT field_path, since array
  // FK fields produce several staged values sharing one field_path.
  const preview    = useJarvisStore((s) => s.resolvedStagingPreview[String(entry.staging_id)])
  const redoEntry  = useJarvisStore((s) => s.stagingRedoStack[String(entry.staging_id)])
  const lockedIn   = useJarvisStore((s) => s.stagingLockedIn)
  const evidence   = useJarvisStore((s) => s.evidenceMap?.get(entry.field_path))
  const setFocus   = useJarvisStore((s) => s.setFieldFocusRequest)
  const undoStaging = useJarvisStore((s) => s.undoStagingResolution)
  const redoStaging = useJarvisStore((s) => s.redoStagingResolution)
  const isResolved = preview !== undefined
  const isLocked   = lockedIn   // hard lock — no interaction at all
  const canUndo    = isResolved && !isLocked
  const canRedo    = !isResolved && redoEntry !== undefined && !isLocked
  // Only admin-added manual rows are deletable, and only while unlocked. The
  // backend enforces the same guard; this just gates the affordance.
  const canDelete  = !!onDeleted && entry.source_stage === 'admin_manual' && !isLocked

  const crumbs = breadcrumbParts(entry.field_path)

  // Parsed extracted value (handles the in_the_box dict-repr legacy case)
  const displayExtracted = (() => {
    const v = entry.extracted_value
    if (v.startsWith('{')) {
      const m = v.match(/['"]item_name['"\s]*:\s*['"]([^'"]+)['"]/)
      if (m) return m[1]
    }
    return v
  })()

  function handleBreadcrumbClick(e: React.MouseEvent) {
    e.stopPropagation()   // don't toggle the card open/closed
    setFocus(entry.field_path)
  }

  function handleUndo(e: React.MouseEvent) {
    e.stopPropagation()   // don't toggle the card
    undoStaging(entry.staging_id)
  }

  function handleRedo(e: React.MouseEvent) {
    e.stopPropagation()   // don't toggle the card
    redoStaging(entry.staging_id)
  }

  function handleDeleteClick(e: React.MouseEvent) {
    e.stopPropagation()   // don't toggle the card
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    onDeleted?.()
  }

  return (
    <div className={`lp-surface overflow-hidden rounded-lg transition-all duration-200 ${isLocked ? 'opacity-50 pointer-events-none' : ''}`}>

      {/* Header — a flex container holding the toggle area and the breadcrumb
          as siblings (not nested buttons, which is invalid HTML). */}
      <div className="flex flex-col gap-1.5 w-full px-3 py-2.5 hover:bg-[var(--lp-accent-soft)] transition-colors">

        {/* Top row: [toggle area: chevron + status + value + chip] + [breadcrumb] */}
        <div className="flex items-center gap-3 w-full">
          {/* Toggle area — expands/collapses the card */}
          <div
            role="button"
            tabIndex={0}
            onClick={onToggle}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } }}
            className="flex items-center gap-3 flex-1 min-w-0 text-left cursor-pointer"
          >
            {isExpanded
              ? <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)] flex-shrink-0" />
              : <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] flex-shrink-0" />
            }

            {isResolved
              ? <Check className="w-3.5 h-3.5 text-[var(--color-done)] flex-shrink-0" />
              : <AlertCircle className="w-3.5 h-3.5 text-[var(--color-partial)] flex-shrink-0" />
            }

            {/* extracted_value */}
            <span className="text-sm text-[var(--color-text-body)] truncate font-mono">
              {displayExtracted}
            </span>

            {/* Resolved preview chip */}
            {isResolved && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--color-done)]/15 text-[var(--color-done)] flex-shrink-0 truncate max-w-[140px]">
                {preview.resolution === 'mapped_to_existing' && preview.aliasValue
                  ? preview.aliasValue
                  : preview.displayValue}
              </span>
            )}
          </div>

          {/* Undo / redo — sibling of the toggle area (not nested buttons).
              Undo reverts a resolved card to unresolved (stashing the
              resolution); redo re-applies it. Both no-op when locked. */}
          {(canUndo || canRedo) && (
            <div className="flex items-center gap-0.5 flex-shrink-0">
              {canUndo && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={handleUndo}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleUndo(e as unknown as React.MouseEvent) } }}
                  title="Undo resolution"
                  className="flex items-center gap-1 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] transition-colors px-1.5 py-0.5 rounded hover:bg-[var(--lp-accent-soft)] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> undo
                </span>
              )}
              {canRedo && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={handleRedo}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleRedo(e as unknown as React.MouseEvent) } }}
                  title="Redo resolution"
                  className="flex items-center gap-1 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] transition-colors px-1.5 py-0.5 rounded hover:bg-[var(--lp-accent-soft)] cursor-pointer"
                >
                  <RotateCw className="w-3 h-3" /> redo
                </span>
              )}
            </div>
          )}

          {/* Delete — manual rows only. Two-step: first click arms, second
              confirms. Removes the staging row entirely via the parent handler. */}
          {canDelete && (
            <span
              role="button"
              tabIndex={0}
              onClick={handleDeleteClick}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleDeleteClick(e as unknown as React.MouseEvent) } }}
              onMouseLeave={() => setConfirmDelete(false)}
              title={confirmDelete ? 'Click again to remove' : 'Remove this added feature'}
              className={
                confirmDelete
                  ? 'flex items-center gap-1 text-[10px] text-[var(--color-error)] transition-colors px-1.5 py-0.5 rounded bg-[var(--color-error)]/10 cursor-pointer flex-shrink-0'
                  : 'flex items-center gap-1 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-error)] transition-colors px-1.5 py-0.5 rounded hover:bg-[var(--color-error)]/10 cursor-pointer flex-shrink-0'
              }
            >
              <Trash2 className="w-3 h-3" /> {confirmDelete ? 'remove?' : ''}
            </span>
          )}

          {/* Breadcrumb — top-right, clickable (jumps + flashes the field) */}
          <span
            role="button"
            tabIndex={0}
            onClick={handleBreadcrumbClick}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleBreadcrumbClick(e as unknown as React.MouseEvent) } }}
            title="Jump to this field in the spec"
            className="flex items-center gap-1 flex-shrink-0 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] transition-colors px-1.5 py-0.5 rounded hover:bg-[var(--color-blue-primary)]/10 cursor-pointer"
          >
            <MapPin className="w-3 h-3 flex-shrink-0" />
            <span className="truncate max-w-[200px]">{crumbs.join(' › ')}</span>
          </span>
        </div>

        {/* Evidence snippet beside the value (source text the LLM extracted from) */}
        {evidence?.evidence_text && (
          <div className="flex items-start gap-2 pl-[26px] pr-1">
            <span className="text-[9px] uppercase tracking-wider text-[var(--color-text-disabled)] flex-shrink-0 pt-[1px]">
              {evidence.source_label || 'source'}
            </span>
            <span className="text-[10px] text-[var(--color-text-muted)] italic leading-snug line-clamp-2">
              &ldquo;{evidence.evidence_text}&rdquo;
            </span>
          </div>
        )}
      </div>

      {/* Expanded wizard — renders even when resolved (so admin can re-resolve) */}
      {/* Only hidden when staging is hard-locked (isLocked already prevents interaction above) */}
      {isExpanded && (
        <div className="px-3 pb-3 pt-1 border-t border-[var(--color-border)]">
          {isCamera
            ? <CameraFeatureWizard entry={entry} onResolved={onResolved} />
            : <DynamicWizard       entry={entry} onResolved={onResolved} />
          }
        </div>
      )}
    </div>
  )
}
