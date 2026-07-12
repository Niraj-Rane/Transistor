'use client'

/**
 * CopilotProposalCard - renders a Stage-1 camera-feature proposal inside an
 * assistant message, with per-row apply controls.
 *
 * Per-row "Fill values" button stages THAT row directly (mint + preview), so it
 * lands in the Staged values panel and shows the amber preview pill in the
 * rendered JSON. Only matches and new canonicals are fillable; skip / flag /
 * discard rows get no button. The header "Apply N" still batch-stages everything.
 */

import { useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import {
  Check, Plus, AlertTriangle, Trash2, Link2, Loader2, Sparkles, ChevronDown, Wand2,
} from 'lucide-react'
import { useCopilotApply } from './useCopilotApply'
import type { CameraProposal, CameraProposalRow } from './copilotProposalTypes'

function actionMeta(action: string): {
  kind: 'match' | 'new' | 'flag' | 'discard' | 'skip'
  color: string
  bg: string
  border: string
  label: string
} {
  if (action.startsWith('Alias to existing')) {
    return { kind: 'match', color: 'var(--color-done)', bg: 'var(--color-done)', border: 'var(--color-done)', label: 'match' }
  }
  if (action.startsWith('NEW')) {
    return { kind: 'new', color: 'var(--color-partial)', bg: 'var(--color-partial)', border: 'var(--color-partial)', label: 'new canonical' }
  }
  if (action.startsWith('Flag')) {
    return { kind: 'flag', color: 'var(--color-error)', bg: 'var(--color-error)', border: 'var(--color-error)', label: 'flagged' }
  }
  if (action.startsWith('Skip')) {
    const label = action.includes('already on this phone') ? 'already on phone' : 'already aliased'
    return { kind: 'skip', color: 'var(--color-text-muted)', bg: 'var(--color-text-muted)', border: 'var(--color-border)', label }
  }
  return { kind: 'discard', color: 'var(--color-text-disabled)', bg: 'var(--color-text-disabled)', border: 'var(--color-border)', label: 'discard' }
}

function ConfidenceDot({ value }: { value: number }) {
  const color = value >= 0.8 ? 'var(--color-done)' : value >= 0.6 ? 'var(--color-partial)' : 'var(--color-error)'
  return (
    <span className="inline-flex items-center gap-1" title={`confidence ${(value * 100).toFixed(0)}%`}>
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: color }} />
      <span className="text-[10px] text-[var(--color-text-muted)]">{(value * 100).toFixed(0)}%</span>
    </span>
  )
}

function ProposalRow({
  row,
  onApply,
  appliedStagingId,
}: {
  row: CameraProposalRow
  onApply: (row: CameraProposalRow) => Promise<{ ok: boolean; skipped?: boolean; skipReason?: string; error?: string }>
  appliedStagingId: number | undefined
}) {
  const [expanded, setExpanded] = useState(false)
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'skipped' | 'error'>('idle')
  const [stateMsg, setStateMsg] = useState<string | null>(null)
  const meta = actionMeta(row.action)
  // Only matches and new canonicals are fillable.
  const isApplicable = meta.kind === 'match' || meta.kind === 'new'
  const isApplied = appliedStagingId != null || state === 'done' || state === 'skipped'

  async function handleFill() {
    if (state === 'busy') return
    setState('busy')
    setStateMsg(null)
    const res = await onApply(row)
    if (res.ok && res.skipped) {
      setState('skipped'); setStateMsg(res.skipReason ?? 'already present')
    } else if (res.ok) {
      setState('done')
    } else {
      setState('error'); setStateMsg(res.error ?? 'failed')
    }
  }

  return (
    <div
      className="rounded-lg border bg-[var(--color-bg-base)] overflow-hidden"
      style={{ borderColor: `color-mix(in srgb, ${meta.border} 30%, transparent)` }}
    >
      <div className="flex items-start gap-2 px-2.5 py-2">
        {/* status glyph */}
        <div
          className="flex items-center justify-center w-5 h-5 rounded mt-0.5 flex-shrink-0"
          style={{ background: `color-mix(in srgb, ${meta.bg} 15%, transparent)`, color: meta.color }}
        >
          {meta.kind === 'match' && <Link2 className="w-3 h-3" />}
          {meta.kind === 'new' && <Plus className="w-3 h-3" />}
          {meta.kind === 'flag' && <AlertTriangle className="w-3 h-3" />}
          {meta.kind === 'discard' && <Trash2 className="w-3 h-3" />}
          {meta.kind === 'skip' && <Check className="w-3 h-3" />}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[13px] font-medium text-[var(--color-text-primary)] truncate">
              {row.input_name}
            </span>
            <span
              className="text-[9px] px-1.5 py-0.5 rounded uppercase tracking-wide flex-shrink-0"
              style={{ background: `color-mix(in srgb, ${meta.bg} 12%, transparent)`, color: meta.color }}
            >
              {meta.label}
            </span>
          </div>

          {/* canonical mapping line */}
          {row.canonical && meta.kind !== 'discard' && (
            <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-[var(--color-text-muted)]">
              <span>&rarr;</span>
              <span className="font-mono text-[var(--color-text-body)]">{row.canonical}</span>
              {row.is_ai && <Sparkles className="w-2.5 h-2.5 text-[var(--color-blue-primary)]" />}
            </div>
          )}

          {/* flag reason */}
          {meta.kind === 'flag' && row.flag_reason && (
            <p className="mt-1 text-[11px] text-[var(--color-error)]">{row.flag_reason}</p>
          )}

          {/* expandable details */}
          {expanded && meta.kind !== 'discard' && (
            <div className="mt-2 flex flex-col gap-1 text-[10px] text-[var(--color-text-muted)]">
              <span>canonical: <span className="text-[var(--color-text-body)]">{row.canonical}</span></span>
              <span>subcategory: <span className="text-[var(--color-text-body)]">{row.subcategory}</span></span>
              <span>ontology category: <span className="text-[var(--color-text-body)]">{row.ontology_category}</span></span>
              <span>ui display group: <span className="text-[var(--color-text-body)]">{row.ui_display_group}</span></span>
              <span>feature type: <span className="text-[var(--color-text-body)]">{row.feature_type}</span></span>
              {row.description && (
                <span>description: <span className="text-[var(--color-text-body)]">{row.description}</span></span>
              )}
              <span>is AI powered: <span className="text-[var(--color-text-body)]">{row.is_ai ? 'Yes' : 'No'}</span></span>
            </div>
          )}
        </div>

        {/* right column: confidence + expand toggle */}
        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
          <ConfidenceDot value={row.confidence} />
          {(row.ui_display_group || row.description) && meta.kind !== 'discard' && (
            <button
              onClick={() => setExpanded((v) => !v)}
              className="text-[var(--color-text-disabled)] hover:text-[var(--color-text-muted)] transition-colors"
              title={expanded ? 'Hide details' : 'Show details'}
            >
              <ChevronDown className={cn('w-3 h-3 transition-transform', expanded && 'rotate-180')} />
            </button>
          )}
        </div>
      </div>

      {/* per-row 'Fill values' - stages THIS row (mint + preview). Matches and
          new canonicals only. */}
      {isApplicable && (
        <div className="flex items-center justify-end gap-2 px-2.5 pb-2 -mt-1">
          {stateMsg && (
            <span
              className="text-[10px]"
              style={{ color: state === 'error' ? 'var(--color-error)' : 'var(--color-text-muted)' }}
            >
              {stateMsg}
            </span>
          )}
          <button
            onClick={handleFill}
            disabled={state === 'busy' || isApplied}
            className="flex items-center gap-1 px-2.5 py-1 rounded text-[10px] font-medium transition-colors disabled:opacity-60"
            style={
              state === 'done' || state === 'skipped'
                ? {
                    background: 'color-mix(in srgb, var(--color-done) 12%, transparent)',
                    color: 'var(--color-done)',
                    border: '1px solid color-mix(in srgb, var(--color-done) 25%, transparent)',
                  }
                : state === 'error'
                ? {
                    background: 'color-mix(in srgb, var(--color-error) 12%, transparent)',
                    color: 'var(--color-error)',
                    border: '1px solid color-mix(in srgb, var(--color-error) 25%, transparent)',
                  }
                : {
                    background: 'color-mix(in srgb, var(--color-blue-primary) 12%, transparent)',
                    color: 'var(--color-blue-primary)',
                    border: '1px solid color-mix(in srgb, var(--color-blue-primary) 25%, transparent)',
                  }
            }
            title={
              isApplied ? 'Already staged'
              : 'Stage this value (adds to Staged panel and shows preview in rendered JSON)'
            }
          >
            {state === 'busy' ? <Loader2 className="w-3 h-3 animate-spin" />
              : state === 'done' || state === 'skipped' ? <Check className="w-3 h-3" />
              : <Wand2 className="w-3 h-3" />}
            {state === 'busy' ? 'Staging...'
              : state === 'done' ? 'Staged'
              : state === 'skipped' ? 'Skipped'
              : state === 'error' ? 'Retry'
              : 'Fill values'}
          </button>
        </div>
      )}
    </div>
  )
}

export function CopilotProposalCard({ proposal }: { proposal: CameraProposal }) {
  const { applyRow, applyAll, applied, canApply } = useCopilotApply()
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchMsg, setBatchMsg] = useState<string | null>(null)
  // null = not yet applied (neutral), true = applied OK (green), false = had errors (red)
  const [batchOk, setBatchOk] = useState<boolean | null>(null)

  // Group rows by ui_display_group (Layer 1), preserving the locked order.
  const grouped = useMemo(() => {
    const groups: Record<string, CameraProposalRow[]> = {}
    for (const row of proposal.rows) {
      const g = row.ui_display_group || 'Ungrouped'
      ;(groups[g] ||= []).push(row)
    }
    return groups
  }, [proposal.rows])

  const actionableCount = proposal.rows.filter(
    (r) =>
      r.action.startsWith('Alias to existing') ||
      r.action.startsWith('NEW') ||
      r.action.startsWith('Skip'),
  ).length

  async function handleApplyAll() {
    setBatchBusy(true)
    setBatchMsg(null)
    const res = await applyAll(proposal.rows)
    setBatchBusy(false)
    setBatchOk(res.errors.length === 0)
    const parts: string[] = []
    parts.push(`Staged ${res.applied} value${res.applied === 1 ? '' : 's'}`)
    if (res.skipped) parts.push(`${res.skipped} skipped (already present)`)
    if (res.errors.length) parts.push(`${res.errors.length} error(s)`)
    setBatchMsg(parts.join(' · ') + '.')
  }

  const s = proposal.summary

  return (
    <div
      className="mt-2 rounded-xl overflow-hidden"
      style={{ background: '#FAFBFE', border: '1px solid rgba(255,255,255,0.14)', boxShadow: '0 4px 14px -4px rgba(0,0,0,0.35)' }}
    >
      {/* header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--color-border)]">
        <div className="flex flex-col">
          <span className="text-[12px] font-semibold text-[var(--color-text-primary)]">
            Camera feature proposal{proposal.phone_brand ? ` · ${proposal.phone_brand}` : ''}
          </span>
          <span className="text-[10px] text-[var(--color-text-muted)]">
            {s.alias_only} match · {s.new_canonicals} new · {s.flagged} flagged · {s.discarded} discarded
          </span>
        </div>
        {actionableCount > 0 && (
          <button
            onClick={handleApplyAll}
            disabled={batchBusy || !canApply}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11px] font-medium border transition-colors disabled:opacity-40',
              batchOk === null &&
                'bg-[var(--color-bg-elevated)] text-[var(--color-text-body)] border-[var(--color-border)] hover:bg-[var(--color-blue-primary)]/10 hover:text-[var(--color-blue-primary)] hover:border-[var(--color-blue-primary)]/30',
              batchOk === true &&
                'bg-[var(--color-done)]/10 text-[var(--color-done)] border-[var(--color-done)]/20 hover:bg-[var(--color-done)]/20',
              batchOk === false &&
                'bg-[var(--color-error)]/10 text-[var(--color-error)] border-[var(--color-error)]/20 hover:bg-[var(--color-error)]/20',
            )}
            title={canApply ? 'Stage all matches and new canonicals' : 'Open a phone first'}
          >
            {batchBusy
              ? <Loader2 className="w-3 h-3 animate-spin" />
              : batchOk === true
                ? <Check className="w-3 h-3" />
                : <Plus className="w-3 h-3" />}
            {batchBusy ? 'Applying...' : batchOk === true ? 'Applied' : `Apply ${actionableCount}`}
          </button>
        )}
      </div>

      {!canApply && (
        <div className="px-3 py-2 text-[11px] text-[var(--color-partial)] bg-[var(--color-partial)]/5 border-b border-[var(--color-border)]">
          Open a phone in the Jarvis editor to enable staging.
        </div>
      )}

      {/* grouped rows */}
      <div className="p-2 flex flex-col gap-3 max-h-[420px] overflow-y-auto panel-scroll-light">
        {Object.entries(grouped).map(([group, rows]) => (
          <div key={group} className="flex flex-col gap-1.5">
            <span className="text-[9px] uppercase tracking-wider text-[var(--color-text-disabled)] px-1">
              {group}
            </span>
            {rows.map((row, i) => (
              <ProposalRow
                key={`${row.input_name}-${i}`}
                row={row}
                onApply={applyRow}
                appliedStagingId={applied[row.input_name]}
              />
            ))}
          </div>
        ))}
      </div>

      {/* notes + batch message */}
      {proposal.notes && (
        <div className="px-3 py-2 border-t border-[var(--color-border)] text-[10px] text-[var(--color-text-muted)]">
          {proposal.notes}
        </div>
      )}
      {batchMsg && (
        <div className="px-3 py-2 border-t border-[var(--color-border)] text-[10px] text-[var(--color-done)]">
          {batchMsg}
        </div>
      )}
    </div>
  )
}
