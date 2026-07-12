'use client'

/**
 * CopilotFillCard — preview + apply for a field-fill proposal (propose-then-
 * confirm). Shows each proposed field set (label → value), lets the admin apply
 * one or all. Applying calls useCopilotActionRegistry.applyField, which runs the
 * page's real React handler (e.g. handleBrandPick) — never DOM poking, never a
 * triggering action.
 *
 * Dependent fields (model after brand) apply in `order`; we apply sequentially
 * with a tick between so the parent's options resolve before the child sets.
 */

import { useState } from 'react'
import { Check, AlertTriangle, Loader2, Wand2 } from 'lucide-react'
import { useCopilotActionRegistry } from '@/store/copilotActionRegistry'
import type { FieldFillProposal, FieldFillRow } from './copilotApi'

const NAVY = {
  paper:     '#FAFBFE',
  textBody:  '#1B2A4A',
  textMuted: '#5B6B89',
  good:      '#1E8E4A',
  warn:      '#9A6B00',
  border:    'rgba(27,42,74,0.12)',
}

type RowState = 'idle' | 'applying' | 'done' | 'failed'

// Case-insensitive AND-substring match: every term in `query` must appear in
// `haystack`. Mirrors the Scraper page's own fuzzyMatch so 'X200 Pro' matches
// an option literally named 'Vivo X200 Pro' or 'X200 Pro 5G'.
function fuzzyMatch(haystack: string, query: string): boolean {
  const h = haystack.toLowerCase()
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return terms.length > 0 && terms.every((t) => h.includes(t))
}

// Find the best option for `value` in a field's options: exact (ci) first, then
// fuzzy on value or label. Returns the option.value to apply, or null.
function matchOption(
  options: { value: string; label?: string }[],
  value: string,
): string | null {
  const exact = options.find(
    (o) =>
      o.value.toLowerCase() === value.toLowerCase() ||
      (o.label ?? '').toLowerCase() === value.toLowerCase(),
  )
  if (exact) return exact.value
  const fuzzy = options.find(
    (o) => fuzzyMatch(o.value, value) || fuzzyMatch(o.label ?? '', value),
  )
  return fuzzy?.value ?? null
}

// Wait until `fieldId` can resolve `value` to a real option, then return that
// option value. Polls the live registry so a dependent field whose options load
// asynchronously (after its parent is set) is handled correctly. Crucially it
// keeps waiting while options are EMPTY or not-yet-matching, only giving up at
// timeout — so a slow refetch or a brief intermediate state never fails the row.
async function waitAndResolve(
  fieldId: string,
  value: string,
  timeoutMs = 8000,
): Promise<string | null> {
  const start = Date.now()
  const getField = () =>
    useCopilotActionRegistry.getState().snapshot().find((f) => f.id === fieldId)

  while (Date.now() - start < timeoutMs) {
    const f = getField()
    if (f) {
      if (f.type !== 'select') return value // text/toggle/number: use as-is
      const opts = f.options ?? []
      if (opts.length > 0) {
        const resolved = matchOption(opts, value)
        if (resolved) return resolved
        // Options are present but no match yet. They may still be changing
        // (e.g. a stale list from the previous brand is being replaced), so
        // keep polling until timeout rather than failing immediately.
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 150))
  }
  // Last attempt: resolve against whatever options exist now.
  const f = getField()
  if (f && f.type === 'select') return matchOption(f.options ?? [], value)
  return value
}

export function CopilotFillCard({ proposal }: { proposal: FieldFillProposal }) {
  const applyField = useCopilotActionRegistry((s) => s.applyField)
  const [states, setStates] = useState<Record<string, RowState>>({})
  const [bulk, setBulk] = useState(false)

  const fillable = proposal.fills.filter((f) => !f.flag_reason)
  const flagged  = proposal.fills.filter((f) => f.flag_reason)

  async function applyRow(row: FieldFillRow): Promise<boolean> {
    setStates((s) => ({ ...s, [row.field_id]: 'applying' }))
    // Wait for this field to be resolvable (options loaded for dependent
    // selects), getting back the real option value to apply.
    const resolved = await waitAndResolve(row.field_id, row.value)
    if (resolved == null) {
      setStates((s) => ({ ...s, [row.field_id]: 'failed' }))
      return false
    }
    const ok = await applyField(row.field_id, resolved)
    setStates((s) => ({ ...s, [row.field_id]: ok ? 'done' : 'failed' }))
    return ok
  }

  // Apply all fillable rows in `order`. Sequential: each row waits for its own
  // options to populate (set by the previous row's parent selection) before it
  // applies, so brand -> model -> site resolves correctly in one go.
  async function applyAll() {
    setBulk(true)
    for (const row of fillable) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await applyRow(row)
      // If a parent fails, the children can't resolve — stop the chain.
      if (!ok) break
      // Brief settle so the parent's state commit triggers the child's refetch
      // before waitForOption starts polling for it.
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 80))
    }
    setBulk(false)
  }

  if (proposal.fills.length === 0) {
    return (
      <div className="mt-2 rounded-xl px-3 py-2.5" style={{ background: NAVY.paper, color: NAVY.textMuted }}>
        <p className="text-[12px]">Nothing to fill from that request.</p>
      </div>
    )
  }

  return (
    <div className="mt-2 rounded-xl overflow-hidden"
      style={{ background: NAVY.paper, border: '1px solid rgba(255,255,255,0.14)', boxShadow: '0 4px 14px -4px rgba(0,0,0,0.35)' }}>
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2" style={{ borderBottom: `1px solid ${NAVY.border}` }}>
        <div className="flex items-center gap-1.5">
          <Wand2 className="w-3.5 h-3.5" style={{ color: '#1B4DD1' }} />
          <span className="text-[12px] font-semibold" style={{ color: NAVY.textBody }}>
            Proposed fills
          </span>
        </div>
        {fillable.length > 1 && (
          <button
            onClick={applyAll}
            disabled={bulk}
            className="text-[11px] font-medium px-2 py-1 rounded-md transition-colors"
            style={{ background: 'rgba(27,77,209,0.1)', color: '#1B4DD1' }}
          >
            {bulk ? <Loader2 className="w-3 h-3 animate-spin inline" /> : `Apply all ${fillable.length}`}
          </button>
        )}
      </div>

      {/* Fillable rows */}
      <div className="divide-y" style={{ borderColor: NAVY.border }}>
        {fillable.map((row) => {
          const st = states[row.field_id] ?? 'idle'
          return (
            <div key={row.field_id} className="flex items-center gap-2 px-3 py-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[12px] font-medium" style={{ color: NAVY.textBody }}>
                    {row.label || row.field_id}
                  </span>
                  <span className="text-[10px]" style={{ color: NAVY.textMuted }}>→</span>
                  <span className="text-[12px] font-semibold truncate" style={{ color: '#1B4DD1' }}>
                    {row.value_label || row.value}
                  </span>
                </div>
                {row.reason && (
                  <p className="text-[10px] mt-0.5 truncate" style={{ color: NAVY.textMuted }}>{row.reason}</p>
                )}
              </div>
              <button
                onClick={() => applyRow(row)}
                disabled={st === 'applying' || st === 'done'}
                className="flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md transition-colors flex-shrink-0"
                style={
                  st === 'done'
                    ? { background: 'rgba(30,142,74,0.12)', color: NAVY.good }
                    : st === 'failed'
                      ? { background: 'rgba(194,53,31,0.1)', color: '#C2351F' }
                      : { background: 'rgba(27,77,209,0.1)', color: '#1B4DD1' }
                }
              >
                {st === 'applying' ? <Loader2 className="w-3 h-3 animate-spin" />
                  : st === 'done' ? <><Check className="w-3 h-3" /> Filled</>
                  : st === 'failed' ? 'Retry'
                  : 'Fill'}
              </button>
            </div>
          )
        })}
      </div>

      {/* Flagged (unresolved) rows */}
      {flagged.length > 0 && (
        <div className="px-3 py-2" style={{ borderTop: `1px solid ${NAVY.border}`, background: 'rgba(154,107,0,0.05)' }}>
          {flagged.map((row) => (
            <div key={row.field_id} className="flex items-start gap-1.5 py-0.5">
              <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" style={{ color: NAVY.warn }} />
              <span className="text-[11px]" style={{ color: NAVY.warn }}>
                <span className="font-medium">{row.label || row.field_id}</span>: {row.flag_reason}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
