'use client'

import { useMemo, useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { useJarvisStore, type FlaggedConflict } from '@/store/jarvisStore'
import { useRefreshPhonePackage } from '../useRefreshPhonePackage'
import { useToast } from '@/components/admin/shared/Toast'
import { cn } from '@/lib/utils'
import type { LookupValuesResponse } from '@/types/staging'
import { Plus, Trash2, Loader2, Camera } from 'lucide-react'
import { sortLenses, makeEmptyLens, type LensObject } from './cameraLensOps'

// NodeRenderer is exported from JsonRenderedView so each lens's individual
// fields render exactly as before (per-field edit, evidence, FK pickers).
import { NodeRenderer } from './JsonRenderedView'
import { FIELD_ORDER, orderEntries } from './fieldOrder'

const LENS_TYPES_TABLE  = 'mobile_specs.lookup_lens_types'
const LENS_TYPES_COLUMN = 'lens_type'

interface CameraLensesEditorProps {
  /** Base path — always "camera_lenses" */
  path:        string
  /** Human label — "Camera Lenses" */
  label:       string
  /** The lens array from final_json */
  lenses:      LensObject[]
  depth:       number
  conflictMap: Map<string, FlaggedConflict>
}

/**
 * CameraLensesEditor — special-cased renderer for the camera_lenses[] array.
 *
 * On top of the normal per-lens field rendering it adds two structural controls:
 *   • a "Remove" button on each lens group header (deletes that whole lens;
 *     the remaining lenses renumber automatically since indices are positional)
 *   • an "Add lens" button that opens a lens-type picker, creates an empty lens
 *     of the chosen type, and inserts it in canonical order (Front variants last)
 *
 * Every structural change rewrites the ENTIRE camera_lenses array via the
 * existing /approval/spec/override endpoint (field_path="camera_lenses") and then
 * refreshes the package so the [N] headers and downstream gate counts update.
 */
export function CameraLensesEditor({
  path, label, lenses, depth, conflictMap,
}: CameraLensesEditorProps) {
  const toast     = useToast()
  const sessionId = useJarvisStore((s) => s.sessionId)
  const finalId   = useJarvisStore((s) => s.finalId)
  const refresh   = useRefreshPhonePackage()

  const [busy, setBusy] = useState(false)

  // Lens-types lookup (id ↔ name) — needed for canonical sorting AND the picker.
  const { data: lensTypesResp } = useQuery({
    queryKey: ['lookup-values', LENS_TYPES_TABLE, LENS_TYPES_COLUMN],
    queryFn:  () => adminApi<LookupValuesResponse>('/admin/lookup/values', {
      query: { table: LENS_TYPES_TABLE, column: LENS_TYPES_COLUMN },
    }),
    staleTime: 10 * 60 * 1000,
  })

  const lensTypeNameById = useMemo(() => {
    const m = new Map<number, string>()
    for (const row of lensTypesResp?.values ?? []) {
      if (row.id != null) m.set(row.id, row.value)
    }
    return m
  }, [lensTypesResp])

  // ── Persist the whole array ─────────────────────────────────────────────
  async function persistLenses(nextLenses: LensObject[], successMsg: string) {
    if (!sessionId || !finalId) { toast.error('No active session'); return }
    setBusy(true)
    try {
      await adminApi('/approval/spec/override', {
        method: 'POST',
        body: {
          session_id:      sessionId,
          final_id:        finalId,
          field_path:      path,            // "camera_lenses"
          new_value:       nextLenses,      // full array replace
          override_reason: 'admin lens add/remove',
        },
      })
      await refresh()
      toast.success(successMsg)
    } catch (err) {
      toast.error(
        err instanceof AdminApiError
          ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}`
          : 'Lens update failed',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleRemove(idx: number) {
    const removedName =
      resolveName(lenses[idx], lensTypeNameById) ?? `lens [${idx}]`
    const next = lenses.filter((_, i) => i !== idx)
    // Removal preserves order, so no re-sort needed; indices renumber on render.
    await persistLenses(next, `Removed ${removedName}`)
  }

  async function handleAdd(lensTypeId: number, lensTypeName: string) {
    const next = sortLenses([...lenses, makeEmptyLens(lensTypeId)], lensTypeNameById)
    await persistLenses(next, `Added ${lensTypeName} lens`)
  }

  // ── Render ──────────────────────────────────────────────────────────────
  return (
    <div>
      {lenses.map((lens, idx) => (
        <div key={`${path}[${idx}]`}>
          {/* Lens group header — index label + Remove button */}
          <div
            className="group/lenshdr flex items-center justify-between mt-2 mb-0.5 pr-3"
            style={{ paddingLeft: `${depth * 12 + 12}px` }}
          >
            <p className="text-[9px] uppercase tracking-widest text-[var(--color-text-disabled)] font-semibold">
              {label} [{idx}]
              {lensTypeNameById.size > 0 && (
                <span className="ml-2 text-[var(--color-text-disabled)] normal-case tracking-normal">
                  {resolveName(lens, lensTypeNameById) ?? 'unset type'}
                </span>
              )}
            </p>
            <button
              onClick={() => handleRemove(idx)}
              disabled={busy}
              title="Remove this lens entirely"
              className={cn(
                'flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px]',
                'text-[var(--color-text-disabled)] opacity-0 group-hover/lenshdr:opacity-100',
                'hover:text-[var(--color-error)] hover:bg-[var(--color-error)]/10',
                'transition-all disabled:opacity-30',
              )}
            >
              <Trash2 className="w-2.5 h-2.5" /> remove
            </button>
          </div>

          {/* Lens fields — rendered exactly as before, in canonical sheet order */}
          {orderEntries(Object.entries(lens), FIELD_ORDER['camera_lenses']).map(([k, v]) => (
            <NodeRenderer
              key={`${path}[${idx}].${k}`}
              path={`${path}[${idx}].${k}`}
              keyName={k}
              value={v}
              depth={depth + 1}
              conflictMap={conflictMap}
            />
          ))}
        </div>
      ))}

      {/* Add lens */}
      <AddLensControl
        depth={depth}
        busy={busy}
        lensTypeNameById={lensTypeNameById}
        existingTypeIds={lenses
          .map((l) => toId(l.lens_type))
          .filter((id): id is number => id != null)}
        onAdd={handleAdd}
      />
    </div>
  )
}

// ── Add-lens control — button that reveals a lens-type picker ──────────────

function AddLensControl({
  depth, busy, lensTypeNameById, existingTypeIds, onAdd,
}: {
  depth:            number
  busy:             boolean
  lensTypeNameById: Map<number, string>
  existingTypeIds:  number[]
  onAdd:            (lensTypeId: number, lensTypeName: string) => void
}) {
  const [open,    setOpen]    = useState(false)
  const [layerEl, setLayerEl] = useState<HTMLElement | null>(null)
  const [pos,     setPos]     = useState<{ top: number; left: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setLayerEl(document.getElementById('jarvis-dropdown-layer')) }, [])

  function computePos(): { top: number; left: number } | null {
    const layer = document.getElementById('jarvis-dropdown-layer')
    if (!layer || !btnRef.current) return null
    const b   = btnRef.current.getBoundingClientRect()
    const lyr = layer.getBoundingClientRect()
    return {
      top:  b.bottom - lyr.top + 4,
      left: Math.min(Math.max(0, b.left - lyr.left), lyr.width - 240 - 4),
    }
  }

  useEffect(() => {
    if (!open) return
    let rafId: number
    function sync() {
      const next = computePos()
      if (next) setPos(prev =>
        prev?.top === next.top && prev?.left === next.left ? prev : next,
      )
      rafId = requestAnimationFrame(sync)
    }
    rafId = requestAnimationFrame(sync)
    return () => cancelAnimationFrame(rafId)
  }, [open])

  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      if (
        popRef.current && !popRef.current.contains(e.target as Node) &&
        btnRef.current && !btnRef.current.contains(e.target as Node)
      ) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  // Sorted list of all lens types for the picker, by canonical order.
  const options = useMemo(() => {
    const rows = Array.from(lensTypeNameById.entries()).map(([id, name]) => ({ id, name }))
    // Re-use canonical ordering for the menu too.
    const order = [
      'Main', 'Ultra-wide', 'Telephoto', 'Periscope', 'Macro', 'Depth',
      'Front', 'Front (Secondary)', 'Front (Cover Display)', 'Front (Inner Display)',
    ]
    return rows.sort((a, b) => {
      const ra = order.indexOf(a.name); const rb = order.indexOf(b.name)
      return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb)
    })
  }, [lensTypeNameById])

  function openMenu() {
    const p = computePos()
    if (!p) return
    setPos(p)
    setOpen(true)
  }

  const menu = layerEl && open && pos ? createPortal(
    <div
      ref={popRef}
      className="lp-surface"
      style={{
        position:      'absolute',
        top:           pos.top,
        left:          pos.left,
        width:         '15rem',
        pointerEvents: 'auto',
        overflow:      'visible',
        borderRadius:  '10px',
        animation:     'fadeSlideIn 0.12s ease-out both',
        zIndex:        50,
      }}
    >
      <div style={{
        position: 'absolute', top: -6, left: 14, width: 12, height: 12,
        transform: 'rotate(45deg)', background: 'rgba(6, 8, 14, 0.82)',
        borderTop: '1px solid rgba(120, 160, 255, 0.15)',
        borderRight: '1px solid rgba(120, 160, 255, 0.15)',
      }} />
      <div style={{ overflow: 'hidden', borderRadius: '10px' }}>
        <p className="px-3 pt-2.5 pb-1.5 text-[9px] text-[var(--color-text-disabled)] uppercase tracking-wider border-b border-[var(--color-border)]">
          New lens type
        </p>
        <div className="max-h-56 overflow-y-auto panel-scroll-light py-1">
          {options.map(({ id, name }) => {
            const already = existingTypeIds.includes(id)
            return (
              <button
                key={id}
                onClick={() => { setOpen(false); onAdd(id, name) }}
                className={cn(
                  'flex items-center gap-2 w-full px-3 py-1.5 text-left text-[11px]',
                  'text-[var(--color-text-body)] transition-colors',
                  'hover:bg-[var(--color-blue-primary)]/8',
                )}
              >
                <Plus className="w-3 h-3 text-[var(--color-text-disabled)] flex-shrink-0" />
                <span className="truncate flex-1">{name}</span>
                {already && (
                  <span className="text-[9px] px-1 py-0.5 rounded bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] flex-shrink-0">
                    exists
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    layerEl,
  ) : null

  return (
    <>
      <div style={{ paddingLeft: `${depth * 12 + 12}px` }} className="mt-2 mb-1">
        <button
          ref={btnRef}
          onClick={() => (open ? setOpen(false) : openMenu())}
          disabled={busy}
          title="Add a new lens"
          className={cn(
            'inline-flex items-center gap-1.5 px-2 py-1 rounded text-[10px] leading-none border transition-colors',
            'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border-[var(--color-border)]',
            'hover:bg-[var(--color-blue-primary)]/10 hover:text-[var(--color-blue-primary)] hover:border-[var(--color-blue-primary)]/30',
            'disabled:opacity-30',
          )}
        >
          {busy
            ? <Loader2 className="w-3 h-3 animate-spin" />
            : <Camera className="w-3 h-3" />}
          <span>Add lens</span>
        </button>
      </div>
      {menu}
    </>
  )
}

// ── helpers ────────────────────────────────────────────────────────────────

function toId(raw: unknown): number | null {
  if (typeof raw === 'number') return raw
  if (typeof raw === 'string' && raw !== '') {
    const n = parseInt(raw, 10)
    return isNaN(n) ? null : n
  }
  return null
}

function resolveName(
  lens: LensObject,
  lensTypeNameById: Map<number, string>,
): string | null {
  const id = toId(lens.lens_type)
  return id != null ? (lensTypeNameById.get(id) ?? null) : null
}
