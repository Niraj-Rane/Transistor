'use client'

import { useRef, useState, useMemo, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { useJarvisStore, type EvidenceEntry, type StagingPreviewEntry } from '@/store/jarvisStore'
import { useRefreshPhonePackage } from '../useRefreshPhonePackage'
import { useToast } from '@/components/admin/shared/Toast'
import { cn } from '@/lib/utils'
import type { FkTableInfo } from '@/lib/fkMap'
import type { LookupValuesResponse } from '@/types/staging'
import { Plus, X, Loader2 } from 'lucide-react'

interface FkArrayEditorProps {
  fieldPath:  string
  currentIds: number[]
  fkInfo:     FkTableInfo
  lookupMap:  Map<number, string> | null
  /** Pending staging resolutions targeting this field, if any. Each renders as
   *  an extra non-removable "pending" pill alongside the committed pills so the
   *  existing array values stay visible while staged values are being resolved.
   *  Array FK fields can have several (one per staged value sharing this path). */
  stagingPreviews?: StagingPreviewEntry[]
  /** The COMPLETE id array for this field, used when this editor renders only a
   *  SUBSET of the field's ids (grouped layouts: camera / AI features, where one
   *  editor is mounted per UI display group with currentIds = that group's ids).
   *  Add/remove must mutate the full array, not the group subset — otherwise
   *  saving collapses the field to just this group's ids and wipes every other
   *  group. When omitted, the editor owns the whole field and baseIds === currentIds. */
  baseIds?: number[]
}

// ── Per-pill evidence pill ───────────────────────────────────────────────
// Renders one junction-array value as a pill with a source dot, hover tooltip,
// and single-click → highlight-in-source. Mirrors FieldRow's evidence UX but
// scoped to a single array element. Evidence is matched BY VALUE (not index)
// using the synthetic "{parentPath}::value::{name}" key built in useJarvisSession.

function PillWithEvidence({
  id, name, fieldPath, onRemove, saving, manuallyAdded,
}: {
  id:            number
  name:          string | undefined
  fieldPath:     string
  onRemove:      (id: number, e: React.MouseEvent) => void
  saving:        boolean
  manuallyAdded: boolean
}) {
  const evidenceMap  = useJarvisStore((s) => s.evidenceMap)
  const setHighlight = useJarvisStore((s) => s.setHighlightRequest)

  // Match evidence by value (immune to normalizer dedup/sort reordering).
  const evidence: EvidenceEntry | undefined = useMemo(() => {
    if (name == null || !evidenceMap) return undefined
    return evidenceMap.get(`${fieldPath}::value::${name}`)
  }, [evidenceMap, fieldPath, name])

  const [tipVisible, setTipVisible] = useState(false)
  const [tipPos,     setTipPos]     = useState<{ bottom: number; left: number } | null>(null)
  const [mounted,    setMounted]    = useState(false)
  const pillRef = useRef<HTMLSpanElement>(null)
  useEffect(() => { setMounted(true) }, [])

  function handleClick() {
    // Single-click → ask the right panel to scroll/highlight this evidence.
    // Use the evidence's own field_path (the bracket-indexed key the right
    // panel resolves against).
    if (evidence) setHighlight(evidence.field_path)
  }

  return (
    <span
      ref={pillRef}
      onClick={handleClick}
      onMouseEnter={() => {
        if (!evidence) return
        if (pillRef.current) {
          const r = pillRef.current.getBoundingClientRect()
          const left = Math.min(r.left, window.innerWidth - 296)
          setTipPos({ bottom: window.innerHeight - r.top + 6, left })
        }
        setTipVisible(true)
      }}
      onMouseLeave={() => { setTipVisible(false); setTipPos(null) }}
      className={cn(
        'inline-flex items-center gap-1.5 pl-1.5 pr-1 py-0.5 rounded text-[11px] leading-none',
        manuallyAdded
          ? 'bg-[var(--color-partial)]/10 text-[var(--color-partial)] border border-[var(--color-partial)]/30'
          : 'bg-[var(--color-blue-primary)]/10 text-[var(--color-text-body)] border border-[var(--color-blue-primary)]/20',
        evidence && 'cursor-pointer hover:border-[var(--color-blue-primary)]/40',
      )}
      title={manuallyAdded ? 'Added manually by admin (extraction/normalizer missed this value)' : (evidence ? 'Click to view source' : undefined)}
    >
      {/* Source dot — amber = manually added, green = grounded, ai = enriched, faint = none */}
      <span
        className={cn(
          'w-1.5 h-1.5 rounded-full flex-shrink-0',
          manuallyAdded ? 'bg-[var(--color-partial)]'
          : evidence?.enriched ? 'bg-[var(--color-ai)]'
          : evidence?.grounded ? 'bg-[var(--color-done)]'
          : 'bg-[var(--color-border)]',
        )}
      />
      <span className="font-medium">{name ?? `#${id}`}</span>
      {name && <span className="text-[var(--color-text-disabled)] font-mono text-[9px]">{id}</span>}
      <button
        onClick={(e) => onRemove(id, e)}
        disabled={saving}
        title="Remove"
        className={cn(
          'rounded-sm p-0.5 transition-colors flex-shrink-0',
          'text-[var(--color-text-disabled)] hover:text-[var(--color-error)] hover:bg-[var(--color-error)]/10 disabled:opacity-30',
        )}
      >
        <X className="w-2.5 h-2.5" />
      </button>

      {/* Evidence tooltip — portalled to body to escape stacking contexts */}
      {mounted && tipVisible && evidence && tipPos && createPortal(
        <div
          className="lp-scene lp-surface text-[10px] pointer-events-none"
          style={{
            position:  'fixed',
            bottom:    tipPos.bottom,
            left:      tipPos.left,
            width:     '18rem',
            zIndex:    9999,
            padding:   '10px 12px 10px',
            animation: 'fadeSlideIn 0.12s ease-out both',
          }}
        >
          <p className="text-[var(--color-blue-hover)] font-semibold mb-1.5 text-[10px] leading-tight">
            {evidence.source_label}
          </p>
          {evidence.evidence_text && (
            <p className="text-[var(--color-text-body)] leading-relaxed line-clamp-5 text-[10px]">
              &ldquo;{evidence.evidence_text}&rdquo;
            </p>
          )}
          {evidence.char_start != null && (
            <p className="text-[var(--color-text-disabled)] mt-2 font-mono text-[9px]">
              chars {evidence.char_start}&ndash;{evidence.char_end}
            </p>
          )}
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
    </span>
  )
}

export function FkArrayEditor({
  fieldPath, currentIds, fkInfo, lookupMap, stagingPreviews, baseIds,
}: FkArrayEditorProps) {
  const toast     = useToast()
  const sessionId = useJarvisStore((s) => s.sessionId)
  const finalId   = useJarvisStore((s) => s.finalId)
  const refresh   = useRefreshPhonePackage()

  // The full field array this editor writes back. In a grouped layout each
  // editor renders only its group's ids (currentIds) but must preserve the
  // whole field on save; baseIds carries that whole array. When the editor owns
  // the entire field (ungrouped), baseIds is omitted and equals currentIds.
  const effectiveBaseIds = baseIds ?? currentIds

  // Durable "added manually by admin" set for THIS field_path, sourced from
  // admin_field_overrides via the approval package (see jarvisStore.ApprovalPackage
  // .manually_added_array_ids). Backend-reconstructed on every fetch, so this
  // survives refresh / new sessions / different admins — unlike a local
  // useState flag, which would reset to empty on every page load.
  const manuallyAddedIds = useJarvisStore(
    (s) => s.phonePackage?.manually_added_array_ids?.[fieldPath],
  )
  const manuallyAddedSet = useMemo(
    () => new Set(manuallyAddedIds ?? []),
    [manuallyAddedIds],
  )

  const [layerEl,  setLayerEl]  = useState<HTMLElement | null>(null)
  const [open,     setOpen]     = useState(false)
  const [search,   setSearch]   = useState('')
  const [newValue, setNewValue] = useState('')
  const [saving,   setSaving]   = useState(false)
  const [pos,      setPos]      = useState<{ top: number; left: number } | null>(null)

  const btnRef    = useRef<HTMLButtonElement>(null)
  const popRef    = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => { setLayerEl(document.getElementById('jarvis-dropdown-layer')) }, [])

  // Always return the natural position directly below the button.
  // No clamping — the Splitter left-pane's overflow:hidden handles clipping
  // at both edges, giving the partial-visibility effect the user wants.
  function computePos(): { top: number; left: number } | null {
    const layer = document.getElementById('jarvis-dropdown-layer')
    if (!layer || !btnRef.current) return null
    const btn = btnRef.current.getBoundingClientRect()
    const lyr = layer.getBoundingClientRect()
    return {
      top:  btn.bottom - lyr.top + 4,
      left: Math.min(Math.max(0, btn.left - lyr.left), lyr.width - 272 - 4),
    }
  }

  // rAF loop — always tracks the button, dropdown slides in/out of the
  // panel naturally as the user scrolls.
  useEffect(() => {
    if (!open) return
    let rafId: number
    function sync() {
      const next = computePos()
      if (next) {
        setPos(prev =>
          prev?.top === next.top && prev?.left === next.left ? prev : next
        )
      }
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

  const { data: valuesResp } = useQuery({
    queryKey: ['lookup-values', fkInfo.table, fkInfo.column, fkInfo.filterColumn ?? null, fkInfo.filterValue ?? null],
    queryFn:  () => adminApi<LookupValuesResponse>('/admin/lookup/values', {
      query: {
        table:  fkInfo.table,
        column: fkInfo.column,
        ...(fkInfo.filterColumn && fkInfo.filterValue
          ? { filter_column: fkInfo.filterColumn, filter_value: fkInfo.filterValue }
          : {}),
      },
    }),
    staleTime: 10 * 60 * 1000,
  })
  const allValues = valuesResp?.values ?? []

  const filtered = useMemo(() => {
    const q = search.toLowerCase()
    return allValues.filter(row => {
      // Hide anything already on the field anywhere (across all groups), not just
      // this group's subset — prevents adding a duplicate that lives in another group.
      if (row.id != null && effectiveBaseIds.includes(row.id)) return false
      return !q || row.value.toLowerCase().includes(q)
    })
  }, [allValues, effectiveBaseIds, search])

  async function saveArray(newIds: number[], successMsg: string) {
    if (!sessionId || !finalId) { toast.error('No active session'); return }
    setSaving(true)
    try {
      await adminApi('/approval/spec/override', {
        method: 'POST',
        body: { session_id: sessionId, final_id: finalId, field_path: fieldPath, new_value: newIds, override_reason: 'admin FK array edit' },
      })
      await refresh()
      toast.success(successMsg)
    } catch (err) {
      toast.error(err instanceof AdminApiError ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}` : 'Save failed')
    } finally { setSaving(false) }
  }

  async function handleAddExisting(id: number, label: string) {
    setOpen(false)
    // Merge into the FULL field array (dedup-guarded), never just this group's subset.
    if (effectiveBaseIds.includes(id)) { toast.error(`"${label}" is already added`); return }
    await saveArray([...effectiveBaseIds, id], `"${label}" added`)
  }

  async function handleRemove(id: number, e: React.MouseEvent) {
    e.stopPropagation()
    // Remove from the FULL field array so the other groups' ids are preserved.
    await saveArray(effectiveBaseIds.filter(x => x !== id), `"${lookupMap?.get(id) ?? `#${id}`}" removed`)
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
      const row = res.inserted
      const pkKey = Object.keys(row).find(k => typeof row[k] === 'number')
      const newId = pkKey ? (row[pkKey] as number) : null
      if (newId == null) throw new Error('Could not read PK from inserted row')
      setOpen(false)
      setNewValue('')
      // Append to the FULL field array, preserving other groups' ids.
      await saveArray([...effectiveBaseIds, newId], `"${trimmed}" inserted and mapped`)
    } catch (err) {
      toast.error(err instanceof AdminApiError ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}` : err instanceof Error ? err.message : 'Insert failed')
      setSaving(false)
    }
  }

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
      }}
    >
      {/* Caret — absolute child of lp-surface but NOT inside overflow:hidden,
          so it protrudes above the box. borderTop + borderRight = the two
          sides meeting at the TOP corner of the rotated square = ▲ */}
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

      {/* Inner clip wrapper — overflow:hidden + border-radius clips the
          scrollable list and rounded corners without hiding the caret */}
      <div style={{ overflow: 'hidden', borderRadius: '10px' }}>

      <div className="px-2 pt-3 pb-1.5 border-b border-[var(--color-border)]">
        <input ref={searchRef} type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search existing values..."
          className={cn('w-full text-[11px] rounded px-2.5 py-1.5', 'bg-[var(--color-bg-base)] border border-[var(--color-border)]', 'text-[var(--color-text-body)] placeholder:text-[var(--color-text-muted)]', 'outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors')} />
      </div>

      <div className="max-h-44 overflow-y-auto panel-scroll-light">
        {filtered.length > 0 ? filtered.map(row => (
          <button key={row.id ?? row.value}
            onClick={() => {
              if (row.id != null) {
                handleAddExisting(row.id, row.value)
              } else {
                toast.error(`Cannot add "${row.value}": lookup ID missing. Try refreshing the page.`)
              }
            }}
            disabled={saving}
            className={cn('flex items-center gap-2 w-full px-3 py-1.5 text-left text-[11px]', 'text-[var(--color-text-body)] transition-colors', 'hover:bg-[var(--color-blue-primary)]/8 disabled:opacity-40')}>
            <Plus className="w-3 h-3 text-[var(--color-text-disabled)] flex-shrink-0" />
            <span className="truncate flex-1">{row.value}</span>
            {row.source === 'pending_staging' && <span className="text-[9px] px-1 py-0.5 rounded bg-[var(--color-partial)]/15 text-[var(--color-partial)] flex-shrink-0">pending</span>}
          </button>
        )) : <p className="px-3 py-3 text-[10px] text-[var(--color-text-disabled)] italic">{search ? 'No matches' : 'All values already added'}</p>}
      </div>

      <div className="border-t border-[var(--color-border)] px-2 py-2">
        <p className="text-[9px] text-[var(--color-text-disabled)] uppercase tracking-wider mb-1.5 px-1">New lookup value</p>
        <div className="flex items-center gap-1.5">
          <input type="text" value={newValue} onChange={e => setNewValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleInsertNew() }} placeholder={fkInfo.column.replace(/_/g, ' ') + '...'}
            className={cn('flex-1 text-[11px] rounded px-2.5 py-1.5', 'bg-[var(--color-bg-base)] border border-[var(--color-border)]', 'text-[var(--color-text-body)] placeholder:text-[var(--color-text-muted)]', 'outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors')} />
          <button onClick={handleInsertNew} disabled={!newValue.trim() || saving} title="Insert into lookup table and add"
            className={cn('flex-shrink-0 px-2.5 py-1.5 rounded text-[11px] transition-colors', 'bg-[var(--color-blue-primary)]/15 text-[var(--color-blue-primary)]', 'border border-[var(--color-blue-primary)]/25', 'hover:bg-[var(--color-blue-primary)]/25 disabled:opacity-30')}>
            <Plus className="w-3 h-3" />
          </button>
        </div>
      </div>
        </div>
      </div>,
    layerEl,
  ) : null

  function renderCommittedPill(id: number) {
    return (
      <PillWithEvidence
        key={id}
        id={id}
        name={lookupMap?.get(id)}
        fieldPath={fieldPath}
        onRemove={handleRemove}
        saving={saving}
        manuallyAdded={manuallyAddedSet.has(id)}
      />
    )
  }

  function renderPendingPill(p: StagingPreviewEntry) {
    // Always show the BRAND ALIAS (the extracted brand marketing name) for a
    // staged camera feature — whether mapped to an existing canonical or
    // inserted as a new one. aliasValue is the authoritative extracted_value
    // (enriched in FieldRow from the DB); fall back to displayValue only when
    // it's absent (e.g. non-camera staged values that never set an alias).
    const pillText = p.aliasValue ?? p.displayValue
    return (
      <span
        key={p.staging_id}
        className={cn(
          'inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[11px] leading-none',
          'bg-[var(--color-partial)]/10 text-[var(--color-partial)] border border-[var(--color-partial)]/30 border-dashed',
        )}
        title="Pending staging resolution — lock in from the Staged tab to commit"
      >
        <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--color-partial)]" />
        <span className="font-medium">{pillText}</span>
        <span className="text-[var(--color-partial)]/70 text-[9px]">
          {p.resolution === 'inserted_new' ? '(staged new)' : '(mapped)'}
        </span>
      </span>
    )
  }

  return (
    <div className="flex flex-col items-start gap-1">
      {currentIds.map(renderCommittedPill)}
      {(stagingPreviews ?? [])
        .filter((p) => p.resolution !== 'commit_as_null')
        .map(renderPendingPill)}

      <button ref={btnRef} onClick={openDropdown} disabled={saving} title="Add value"
        className={cn('inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] leading-none border transition-colors', 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] border-[var(--color-border)]', 'hover:bg-[var(--color-blue-primary)]/10 hover:text-[var(--color-blue-primary)] hover:border-[var(--color-blue-primary)]/30 disabled:opacity-30')}>
        {saving ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Plus className="w-2.5 h-2.5" />}
        <span>Add</span>
      </button>
      {dropdown}
    </div>
  )
}
