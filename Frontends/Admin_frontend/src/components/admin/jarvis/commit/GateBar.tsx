'use client'

import { useJarvisStore } from '@/store/jarvisStore'
import { cn } from '@/lib/utils'
import { Check, X, AlertCircle, Loader2 } from 'lucide-react'

// ── Pill component ─────────────────────────────────────────────────────────

interface GatePillProps {
  label:   string
  cleared: boolean
  count?:  number      // when defined and > 0, pill goes amber and shows the number
  caution?: boolean    // forces amber even without a count
}

function GatePill({ label, cleared, count, caution }: GatePillProps) {
  const hasCount = count !== undefined && count > 0
  const isAmber  = hasCount || caution
  const isGreen  = cleared && !isAmber
  const isRed    = !cleared && !isAmber

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium',
        'border transition-colors',
        isGreen && 'bg-[var(--color-done)]/12  text-[var(--color-done)]  border-[var(--color-done)]/30',
        isAmber && 'bg-[var(--color-partial)]/12 text-[var(--color-partial)] border-[var(--color-partial)]/30',
        isRed   && 'bg-[var(--color-error)]/10  text-[var(--color-error)]  border-[var(--color-error)]/25',
      )}
    >
      {isGreen ? <Check className="w-3 h-3" />
        : isAmber ? <AlertCircle className="w-3 h-3" />
        : <X className="w-3 h-3" />}
      {hasCount && <span className="font-semibold tabular-nums">{count}</span>}
      <span>{label}</span>
    </span>
  )
}

// ── GateBar ────────────────────────────────────────────────────────────────

/**
 * GateBar — five gate-condition pills + pre-commit result line.
 *
 * Two independent data sources, both wired through jarvisStore:
 *   - phonePackage      → 5 pills (refreshes after every mutation)
 *   - preCommitResult   → result line (refreshes on mount + manual button)
 */
export function GateBar() {
  const phonePackage = useJarvisStore((s) => s.phonePackage)

  if (!phonePackage) {
    return (
      <div className="lp-surface px-5 py-3 flex items-center gap-2" style={{ borderRadius: '14px' }}>
        <Loader2 className="w-3.5 h-3.5 text-[var(--color-text-muted)] animate-spin" />
        <span className="text-xs text-[var(--color-text-muted)]">Loading gate conditions…</span>
      </div>
    )
  }

  const g = phonePackage.gate_conditions

  return (
    <div className="lp-surface px-5 py-3" style={{ borderRadius: '14px' }}>

      {/* Top row: pills + ready badge */}
      <div className="flex items-center gap-2 flex-wrap">
        <GatePill label="Spec approved"       cleared={g.spec_human_approved} />
        <GatePill label="Experience reviewed" cleared={g.experience_human_approved && g.experience_entries_reviewed} />
        <GatePill label="No conflicts"        cleared={!g.has_unresolved_conflicts} />
        <GatePill label="Staged values"       cleared={g.pending_staging_values === 0} count={g.pending_staging_values} />

        <div className="flex-1" />

        {/* Overall ready-for-commit badge */}
        <span
          className={cn(
            'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold uppercase tracking-wider border',
            g.ready_for_commit
              ? 'bg-[var(--color-done)]/15 text-[var(--color-done)] border-[var(--color-done)]/35'
              : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border-[var(--color-border)]',
          )}
        >
          {g.ready_for_commit ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}
          {g.ready_for_commit ? 'Ready to commit' : 'In review'}
        </span>
      </div>

      {/* Pre-commit line */}
      <div className="mt-2.5 flex items-center gap-2 text-[11px] font-mono">
        <span className="text-[var(--color-text-disabled)] uppercase tracking-wider">Pre-commit:</span>
        <PreCommitLine />
      </div>

      {/* Counters */}
      <div className="mt-1 flex items-center gap-4 text-[10px] text-[var(--color-text-disabled)]">
        <span><span className="text-[var(--color-text-muted)]">{g.fields_remaining_null}</span> nulls remaining</span>
        <span><span className="text-[var(--color-text-muted)]">{phonePackage.flagged_conflict_count}</span> flagged conflicts</span>
        <span><span className="text-[var(--color-text-muted)]">{phonePackage.pending_staging_count}</span> staging entries</span>
      </div>

    </div>
  )
}

// ── Isolated pre-commit selector ───────────────────────────────────────────

function PreCommitLine() {
  const preCommitResult = useJarvisStore((s) => s.preCommitResult)

  if (preCommitResult === null) {
    return <span className="text-[var(--color-text-muted)]">not run yet — will validate before commit</span>
  }

  const passed       = preCommitResult.passed ?? preCommitResult.status === 'passed'
  const errorCount   = preCommitResult.errors?.length   ?? 0
  const warningCount = preCommitResult.warnings?.length ?? 0

  return (
    <>
      {passed ? (
        <span className="inline-flex items-center gap-1 text-[var(--color-done)]">
          <Check className="w-3 h-3" /> passed
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 text-[var(--color-error)]">
          <X className="w-3 h-3" /> failed
        </span>
      )}
      {errorCount > 0 && (
        <span className="text-[var(--color-error)]">· {errorCount} error{errorCount === 1 ? '' : 's'}</span>
      )}
      {warningCount > 0 && (
        <span className="text-[var(--color-partial)]">· {warningCount} warning{warningCount === 1 ? '' : 's'}</span>
      )}
      {preCommitResult.validated_at && (
        <span className="text-[var(--color-text-disabled)] ml-auto">
          {new Date(preCommitResult.validated_at).toLocaleString('en-IN', {
            day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
          })}
        </span>
      )}
    </>
  )
}
