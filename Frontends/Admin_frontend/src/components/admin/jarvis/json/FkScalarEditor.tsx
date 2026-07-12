'use client'

import { useRef, useState, useMemo, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { useRefreshPhonePackage } from '../useRefreshPhonePackage'
import { useToast } from '@/components/admin/shared/Toast'
import { cn } from '@/lib/utils'
import type { FkTableInfo } from '@/lib/fkMap'
import type { LookupValuesResponse } from '@/types/staging'
import { Plus, Check, Loader2 } from 'lucide-react'

// ── Types ──────────────────────────────────────────────────────────────────

interface OverrideResponse {
  override_id:           number
  field_path:            string
  previous_value:        unknown
  new_value:             unknown
  fields_remaining_null: number
}

interface FkScalarEditorProps {
  fieldPath:    string
  /** Current integer FK id stored in final_json (may be null) */
  currentId:    number | null
  fkInfo:       FkTableInfo
  /** Pre-built id→name map shared from FieldRow's existing query */
  lookupMap:    Map<number, string> | null
  onSaved:      (newId: number | null, previousValue: unknown) => void
  onCancel:     () => void
}

// ── FkScalarEditor ─────────────────────────────────────────────────────────
// Renders as an inline pill showing the resolved name + a click-away dropdown
// to pick a different value or insert a new one.
// Mirrors the UX of FkArrayEditor but for single-value (scalar) FK fields.

export function FkScalarEditor({
  fieldPath, currentId, fkInfo, lookupMap, onSaved, onCancel,
}: FkScalarEditorProps) {
  const toast     = useToast()
  const sessionId = useJarvisStore((s) => s.sessionId)
  const finalId   = useJarvisStore((s) => s.finalId)
  const refresh   = useRefreshPhonePackage()

  const [layerEl,  setLayerEl]  = useState<HTMLElement | null>(null)
  const [open,     setOpen]     = useState(false)
  const [search,   setSearch]   = useState('')
  const [newValue, setNewValue] = useState('')
  const [saving,   setSaving]   = useState(false)
  const [pos,      setPos]      = useState<{ top: number; left: number } | null>(null)

  const pillRef   = useRef<HTMLButtonElement>(null)
  const popRef    = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  // Open the dropdown as soon as this component mounts (double-click triggered it)
  useEffect(() => {
    setLayerEl(document.getElementById('jarvis-dropdown-layer'))
    // Slight delay so the layer element is in the DOM and pillRef has layout
    const t = setTimeout(() => openDropdown(), 30)
    return () => clearTimeout(t)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  function computePos(): { top: number; left: number } | null {
    const layer = document.getElementById('jarvis-dropdown-layer')
    if (!layer || !pillRef.current) return null
    const pill = pillRef.current.getBoundingClientRect()
    const lyr  = layer.getBoundingClientRect()
    return {
      top:  pill.bottom - lyr.top + 4,
      left: Math.min(Math.max(0, pill.left - lyr.left), lyr.width - 272 - 4),
    }
  }

  // rAF loop — keeps dropdown aligned while panel scrolls
  useEffect(() => {
    if (!open) return
    let rafId: number
    function sync() {
      const next = computePos()
      if (next) setPos(prev =>
        prev?.top === next.top && prev?.left === next.left ? prev : next
      )
      rafId = requestAnimationFrame(sync)
    }
    rafId = requestAnimationFrame(sync)
    return () => cancelAnimationFrame(rafId)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  function openDropdown() {
    const p = computePos()
    if (!p) return
    setPos(p)
    setSearch('')
    setNewValue('')
    setOpen(true)
    setTimeout(() => searchRef.current?.focus(), 50)
  }

  // Click-outside closes and cancels
  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      if (
        popRef.current  && !popRef.current.contains(e.target as Node) &&
        pillRef.current && !pillRef.current.contains(e.target as Node)
      ) {
        setOpen(false)
        onCancel()
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open, onCancel])

  // Also cancel on Escape
  useEffect(() => {
    function handler(e: KeyboardEvent) {
      if (e.key === 'Escape') { setOpen(false); onCancel() }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onCancel])

  // Fetch all values for this lookup table (may already be cached from display)
  const { data: valuesResp } = useQuery({
    queryKey: ['lookup-values', fkInfo.table, fkInfo.column],
    queryFn:  () => adminApi<LookupValuesResponse>('/admin/lookup/values', {
      query: { table: fkInfo.table, column: fkInfo.column },
    }),
    staleTime: 10 * 60 * 1000,
  })
  const allValues = valuesResp?.values ?? []

  const filtered = useMemo(() => {
    const q = search.toLowerCase()
    return allValues.filter(row =>
      !q || row.value.toLowerCase().includes(q)
    )
  }, [allValues, search])

  // ── Save helpers ──────────────────────────────────────────────────────

  async function saveId(newId: number | null, successMsg: string) {
    if (!sessionId || !finalId) { toast.error('No active session'); return }
    setSaving(true)
    try {
      const res = await adminApi<OverrideResponse>('/approval/spec/override', {
        method: 'POST',
        body: {
          session_id:      sessionId,
          final_id:        finalId,
          field_path:      fieldPath,
          new_value:       newId,
          override_reason: 'admin FK scalar edit',
        },
      })
      await refresh()
      toast.success(successMsg)
      setOpen(false)
      onSaved(newId, res.previous_value)
    } catch (err) {
      toast.error(
        err instanceof AdminApiError
          ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}`
          : 'Save failed'
      )
    } finally {
      setSaving(false)
    }
  }

  async function handlePickExisting(id: number, label: string) {
    if (id === currentId) { setOpen(false); onCancel(); return }
    await saveId(id, `Set to "${label}"`)
  }

  async function handleSetNull() {
    if (currentId === null) { setOpen(false); onCancel(); return }
    await saveId(null, 'Field cleared (null)')
  }

  async function handleInsertNew() {
    const trimmed = newValue.trim()
    if (!trimmed || !sessionId || !finalId) return
    setSaving(true)
    try {
      const res = await adminApi<{ inserted: Record<string, unknown> }>(
        '/admin/lookup/insert',
        { method: 'POST', body: { table: fkInfo.table, row_data: { [fkInfo.column]: trimmed } } },
      )
      const row   = res.inserted
      const pkKey = Object.keys(row).find(k => typeof row[k] === 'number')
      const newId = pkKey ? (row[pkKey] as number) : null
      if (newId == null) throw new Error('Could not read PK from inserted row')
      setNewValue('')
      await saveId(newId, `"${trimmed}" inserted and selected`)
    } catch (err) {
      toast.error(
        err instanceof AdminApiError
          ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}`
          : err instanceof Error ? err.message : 'Insert failed'
      )
      setSaving(false)
    }
  }

  // ── Current display name ──────────────────────────────────────────────

  const currentName = currentId != null ? (lookupMap?.get(currentId) ?? `#${currentId}`) : 'null'
  const isNull      = currentId === null

  // ── Dropdown portal ───────────────────────────────────────────────────

  const dropdown = layerEl && open && pos ? createPortal(
    <div
      ref={popRef}
      className="lp-surface"
      style={{
        position:      'absolute',
        top:           pos.top,
        left:          pos.left,
        width:         '17rem',
        pointerEvents: 'auto',
        overflow:      'visible',
        borderRadius:  '10px',
        animation:     'fadeSlideIn 0.12s ease-out both',
        zIndex:        50,
      }}
    >
      {/* Caret */}
      <div style={{
        position:    'absolute',
        top:         -6,
        left:        14,
        width:       12,
        height:      12,
        transform:   'rotate(45deg)',
        background:  'rgba(6, 8, 14, 0.82)',
        borderTop:   '1px solid rgba(120, 160, 255, 0.15)',
        borderRight: '1px solid rgba(120, 160, 255, 0.15)',
      }} />

      <div style={{ overflow: 'hidden', borderRadius: '10px' }}>

        {/* Search box */}
        <div className="px-2 pt-3 pb-1.5 border-b border-[var(--color-border)]">
          <input
            ref={searchRef}
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') { setOpen(false); onCancel() } }}
            placeholder="Search values..."
            className={cn(
              'w-full text-[11px] rounded px-2.5 py-1.5',
              'bg-[var(--color-bg-base)] border border-[var(--color-border)]',
              'text-[var(--color-text-body)] placeholder:text-[var(--color-text-muted)]',
              'outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors',
            )}
          />
        </div>

        {/* Value list */}
        <div className="max-h-44 overflow-y-auto panel-scroll-light">
          {/* Null option */}
          <button
            onClick={handleSetNull}
            disabled={saving}
            className={cn(
              'flex items-center gap-2 w-full px-3 py-1.5 text-left text-[11px]',
              'text-[var(--color-error)]/60 italic transition-colors',
              'hover:bg-[var(--color-error)]/8 disabled:opacity-40',
            )}
          >
            {currentId === null
              ? <Check className="w-3 h-3 flex-shrink-0 text-[var(--color-done)]" />
              : <span className="w-3 h-3 flex-shrink-0" />
            }
            <span>null (clear field)</span>
          </button>

          {filtered.length > 0 ? filtered.map(row => {
            const isSelected = row.id != null && row.id === currentId
            // Never disable purely on row.id == null: the API may return null IDs
            // when the schema-cache was poisoned on a cold-start RPC failure, yet
            // the value string is still valid.  Guard the actual save in the
            // onClick handler and show a toast if id is missing.
            return (
              <button
                key={row.id ?? row.value}
                onClick={() => {
                  if (saving) return
                  if (row.id != null) {
                    handlePickExisting(row.id, row.value)
                  } else {
                    toast.error(`Cannot select "${row.value}": lookup ID missing. Try refreshing the page.`)
                  }
                }}
                disabled={saving}
                className={cn(
                  'flex items-center gap-2 w-full px-3 py-1.5 text-left text-[11px]',
                  'text-[var(--color-text-body)] transition-colors',
                  'hover:bg-[var(--color-blue-primary)]/8 disabled:opacity-40',
                  isSelected && 'bg-[var(--color-blue-primary)]/10',
                )}
              >
                {isSelected
                  ? <Check className="w-3 h-3 flex-shrink-0 text-[var(--color-done)]" />
                  : <span className="w-3 h-3 flex-shrink-0" />
                }
                <span className="truncate flex-1">{row.value}</span>
                {row.id != null && (
                  <span className="text-[9px] font-mono text-[var(--color-text-disabled)] flex-shrink-0">{row.id}</span>
                )}
                {row.source === 'pending_staging' && (
                  <span className="text-[9px] px-1 py-0.5 rounded bg-[var(--color-partial)]/15 text-[var(--color-partial)] flex-shrink-0">
                    pending
                  </span>
                )}
              </button>
            )
          }) : (
            <p className="px-3 py-3 text-[10px] text-[var(--color-text-disabled)] italic">
              {search ? 'No matches' : 'No values in table yet'}
            </p>
          )}
        </div>

        {/* Insert new value */}
        <div className="border-t border-[var(--color-border)] px-2 py-2">
          <p className="text-[9px] text-[var(--color-text-disabled)] uppercase tracking-wider mb-1.5 px-1">
            New lookup value
          </p>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={newValue}
              onChange={e => setNewValue(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleInsertNew() }}
              placeholder={fkInfo.column.replace(/_/g, ' ') + '...'}
              className={cn(
                'flex-1 text-[11px] rounded px-2.5 py-1.5',
                'bg-[var(--color-bg-base)] border border-[var(--color-border)]',
                'text-[var(--color-text-body)] placeholder:text-[var(--color-text-muted)]',
                'outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors',
              )}
            />
            <button
              onClick={handleInsertNew}
              disabled={!newValue.trim() || saving}
              title="Insert into lookup table and select"
              className={cn(
                'flex-shrink-0 px-2.5 py-1.5 rounded text-[11px] transition-colors',
                'bg-[var(--color-blue-primary)]/15 text-[var(--color-blue-primary)]',
                'border border-[var(--color-blue-primary)]/25',
                'hover:bg-[var(--color-blue-primary)]/25 disabled:opacity-30',
              )}
            >
              {saving
                ? <Loader2 className="w-3 h-3 animate-spin" />
                : <Plus className="w-3 h-3" />
              }
            </button>
          </div>
        </div>

      </div>
    </div>,
    layerEl,
  ) : null

  // ── Render — pill button that anchors the dropdown ────────────────────

  return (
    <>
      <button
        ref={pillRef}
        onClick={() => { if (!open) openDropdown() }}
        disabled={saving}
        title="Click to change value"
        className={cn(
          'inline-flex items-baseline gap-1.5 px-1.5 py-0.5 rounded transition-colors',
          'border text-[11px] leading-none',
          'hover:border-[var(--color-blue-primary)]/40 hover:bg-[var(--color-blue-primary)]/8',
          isNull
            ? 'text-[var(--color-error)]/60 italic border-[var(--color-error)]/20 bg-[var(--color-error)]/5'
            : 'text-[var(--color-text-body)] border-[var(--color-blue-primary)]/20 bg-[var(--color-blue-primary)]/10',
          saving && 'opacity-50 pointer-events-none',
        )}
      >
        {saving
          ? <Loader2 className="w-3 h-3 animate-spin text-[var(--color-blue-primary)]" />
          : <span className="font-medium">{currentName}</span>
        }
        {!isNull && currentId != null && !saving && (
          <span className="text-[9px] font-mono text-[var(--color-text-disabled)]">{currentId}</span>
        )}
      </button>
      {dropdown}
    </>
  )
}
