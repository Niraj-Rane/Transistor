'use client'

import Link from 'next/link'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { useToast } from '@/components/admin/shared/Toast'
import { reportError } from '@/store/errorStore'
import { ErrorPanel } from '@/components/admin/shared/ErrorPanel'
import { PreCommitResultDisplay } from './PreCommitResultDisplay'
import { CommitConfirmationModal, type DeferredInsert } from './CommitConfirmationModal'
import { cn } from '@/lib/utils'
import { useState, useEffect, useRef } from 'react'
import {
  ShieldCheck, Zap, Loader2, CheckCircle2, ExternalLink, AlertTriangle, ChevronDown,
} from 'lucide-react'

// ── Response types ─────────────────────────────────────────────────────────

interface PreValidateResponse {
  passed:        boolean
  errors:        Array<{ code: string; message: string; [k: string]: unknown }>
  warnings:      Array<{ code: string; message: string; [k: string]: unknown }>
  commit_val_id: number
  validated_at:  string
  status:        string
}

/** First-press response when deferred inserts exist */
interface CommitConfirmResponse {
  requires_confirmation:   true
  pending_deferred_inserts: DeferredInsert[]
}

/** Response when commit fires immediately (no deferred inserts) OR second press */
interface CommitSuccessResponse {
  success:       true
  model_id:      number
  rows_inserted: number
  tables_written: string[]
}

type CommitFirstResponse = CommitConfirmResponse | CommitSuccessResponse

// ── Live commit progress feed ───────────────────────────────────────────────
// Polls GET /approval/commit/progress?final_id=... every 1.5s while a commit is
// in flight. Same pattern as the scraper's ScrapingLiveFeed: the backend keeps
// the current step in an in-memory dict (zero DB cost) and we accumulate the
// distinct steps we've seen into an expandable checklist. Rendered side-by-side
// with the commit button while isCommitting is true.

interface CommitProgressResponse { current_step: string | null }

function CommitLiveFeed({ finalId }: { finalId: number }) {
  const [steps, setSteps]           = useState<string[]>([])
  const [isExpanded, setIsExpanded] = useState(false)
  const seenRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    let active = true
    seenRef.current.clear()
    setSteps([])

    async function poll() {
      while (active) {
        try {
          const res = await adminApi<CommitProgressResponse>('/approval/commit/progress', {
            query: { final_id: finalId },
          })
          if (res.current_step && !seenRef.current.has(res.current_step)) {
            seenRef.current.add(res.current_step)
            setSteps(prev => [...prev, res.current_step!])
          }
        } catch {
          // network hiccup — keep polling
        }
        if (active) await new Promise<void>(r => setTimeout(r, 1500))
      }
    }

    poll()
    return () => { active = false }
  }, [finalId])

  const activeStep     = steps.at(-1)
  const activeLabel    = activeStep ?? 'Starting commit'
  const completedSteps = steps.slice(0, -1)

  return (
    <div className="lp-surface overflow-hidden w-fit min-w-[240px] max-w-md" style={{ borderRadius: '12px' }}>
      <button
        onClick={() => setIsExpanded(p => !p)}
        className="w-full flex items-center gap-2.5 px-4 py-2.5 hover:bg-[var(--lp-accent-soft)] transition-colors"
      >
        <span
          className="status-pulse w-2 h-2 rounded-full bg-[var(--color-blue-primary)] flex-shrink-0"
          style={{ boxShadow: '0 0 8px 2px rgba(0,102,255,0.7)' }}
        />
        <span className="text-xs font-mono text-[var(--color-text-body)] flex-1 text-left truncate">
          {activeLabel}&hellip;
        </span>
        <ChevronDown className={cn(
          'w-3.5 h-3.5 text-[var(--color-text-disabled)] flex-shrink-0 transition-transform duration-200',
          isExpanded && 'rotate-180',
        )} />
      </button>
      {isExpanded && completedSteps.length > 0 && (
        <div className="border-t border-[var(--color-border)] px-4 py-3 space-y-2.5">
          {completedSteps.map(step => (
            <div key={step} className="flex items-center gap-2.5">
              <CheckCircle2 className="w-3 h-3 text-[var(--color-done)] flex-shrink-0" />
              <span className="text-xs font-mono text-[var(--color-text-disabled)] whitespace-nowrap">{step}</span>
            </div>
          ))}
          {activeStep && (
            <div className="flex items-center gap-2.5">
              <span
                className="status-pulse w-1.5 h-1.5 rounded-full bg-[var(--color-blue-primary)] flex-shrink-0"
                style={{ boxShadow: '0 0 6px rgba(0,102,255,0.7)' }}
              />
              <span className="text-xs font-mono text-[var(--color-text-body)] whitespace-nowrap">{activeStep}&hellip;</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}


// ── CommitBar ──────────────────────────────────────────────────────────────

/**
 * CommitBar — fixed bottom bar in the Jarvis shell.
 *
 * Left side:  [Pre-commit validation] [⚡ Commit] buttons
 * Right side: PreCommitResultDisplay (inline errors / warnings)
 *
 * Two-press commit flow:
 *   Press 1 → POST /approval/commit { confirmed_new_values: false }
 *     - If requires_confirmation → open modal listing deferred inserts
 *     - If no confirmation needed → commit fires immediately, show success
 *   Press 2 (modal confirm) → POST /approval/commit { confirmed_new_values: true }
 *     - Show success state: model_id, rows_inserted, tables_written
 *     - Render [View in Products →] link
 */
export function CommitBar() {
  const toast = useToast()

  const sessionId         = useJarvisStore((s) => s.sessionId)
  const finalId           = useJarvisStore((s) => s.finalId)
  const phonePackage      = useJarvisStore((s) => s.phonePackage)
  const preCommitResult   = useJarvisStore((s) => s.preCommitResult)
  const setPreCommitResult = useJarvisStore((s) => s.setPreCommitResult)
  const stagingLockedIn   = useJarvisStore((s) => s.stagingLockedIn)

  // Pre-commit validation
  const [isValidating, setIsValidating] = useState(false)

  // Commit flow
  const [isCommitting,    setIsCommitting]    = useState(false)
  const [modalOpen,       setModalOpen]       = useState(false)
  const [deferredInserts, setDeferredInserts] = useState<DeferredInsert[]>([])

  // Success state (replaces the bar content after commit)
  const [commitSuccess, setCommitSuccess] = useState<CommitSuccessResponse | null>(null)

  // ── Derived enable conditions ───────────────────────────────────────────

  const hasPendingStaging = (phonePackage?.gate_conditions.pending_staging_values ?? 0) > 0
  // Staging gate: if there are pending staging values, they must be locked in first
  const stagingGateClear  = !hasPendingStaging || stagingLockedIn

  const preCommitPassed = !!(preCommitResult?.passed || preCommitResult?.status === 'passed')
  const gateReady       = phonePackage?.gate_conditions.ready_for_commit ?? false
  const canValidate     = !!finalId && !isValidating && stagingGateClear
  const canCommit       = preCommitPassed && gateReady && stagingGateClear && !isCommitting && !commitSuccess

  // ── Pre-commit validation ───────────────────────────────────────────────

  async function handleValidate() {
    if (!canValidate) return
    setIsValidating(true)
    try {
      const result = await adminApi<PreValidateResponse>('/approval/validate-pre-commit', {
        method: 'POST',
        body:   { final_id: finalId },
      })
      setPreCommitResult(result)
      if (result.passed) {
        toast.success('Pre-commit validation passed')
      } else {
        toast.warning(`Validation failed — ${result.errors?.length ?? 0} error(s)`)
      }
    } catch (err) {
      // Persistent, classified error card (replaces the vanishing raw-JSON toast).
      reportError(err, '/approval/validate-pre-commit', { context: 'Pre-commit' })
    } finally {
      setIsValidating(false)
    }
  }

  // ── Commit — first press ────────────────────────────────────────────────

  async function handleCommitFirstPress() {
    if (!sessionId || !finalId || !canCommit) return
    setIsCommitting(true)
    try {
      const response = await adminApi<CommitFirstResponse>('/approval/commit', {
        method: 'POST',
        body:   { session_id: sessionId, final_id: finalId, confirmed_new_values: false },
      })

      if ('requires_confirmation' in response && response.requires_confirmation) {
        // Show modal listing deferred inserts
        setDeferredInserts(response.pending_deferred_inserts ?? [])
        setModalOpen(true)
        setIsCommitting(false)
      } else {
        // No confirmation needed — commit fired immediately
        handleCommitSuccess(response as CommitSuccessResponse)
      }
    } catch (err) {
      reportError(err, '/approval/commit', { context: 'Commit' })
      setIsCommitting(false)
    }
  }

  // ── Commit — second press (from modal) ──────────────────────────────────

  async function handleCommitConfirmed() {
    if (!sessionId || !finalId) return
    setIsCommitting(true)
    try {
      const response = await adminApi<CommitSuccessResponse>('/approval/commit', {
        method: 'POST',
        body:   { session_id: sessionId, final_id: finalId, confirmed_new_values: true },
      })
      setModalOpen(false)
      handleCommitSuccess(response)
    } catch (err) {
      reportError(err, '/approval/commit', { context: 'Commit' })
      setIsCommitting(false)
    }
  }

  // ── Success handler ─────────────────────────────────────────────────────

  function handleCommitSuccess(response: CommitSuccessResponse) {
    setCommitSuccess(response)
    setIsCommitting(false)
    toast.success(`Committed — model_id: ${response.model_id}, ${response.rows_inserted} rows inserted`)
  }

  // ── Disable reason tooltip text ─────────────────────────────────────────

  function commitDisabledReason(): string {
    if (commitSuccess)         return 'Already committed'
    if (!stagingGateClear)     return 'Lock in staging before running pre-commit validation'
    if (!preCommitPassed)      return 'Run pre-commit validation first (must pass)'
    if (!gateReady)            return 'All gate conditions must be cleared before committing'
    return ''
  }

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <>
      {/* ── Confirmation modal ─────────────────────────────────────────── */}
      <CommitConfirmationModal
        inserts={deferredInserts}
        isOpen={modalOpen}
        isCommitting={isCommitting}
        onConfirm={handleCommitConfirmed}
        onCancel={() => { if (!isCommitting) setModalOpen(false) }}
      />

      {/* ── Bottom bar ─────────────────────────────────────────────────── */}
      <div
        className={cn(
          'flex items-center gap-4 px-5 py-3 border-t border-[var(--color-border)]',
          'bg-[var(--color-bg-surface)]/80 backdrop-blur-xl flex-shrink-0',
          commitSuccess && 'bg-[var(--color-done)]/5',
        )}
      >
        {commitSuccess ? (
          /* ── Success state ───────────────────────────────────────────── */
          <SuccessState result={commitSuccess} />
        ) : (
          /* ── Normal state ────────────────────────────────────────────── */
          <>
            {/* Left: action buttons */}
            <div className="flex flex-col gap-1.5 flex-shrink-0">
              <div className="flex items-center gap-2">
                {/* Pre-commit validation */}
                <button
                  onClick={handleValidate}
                  disabled={!canValidate}
                  title={!stagingGateClear ? 'Lock in staging before validating' : undefined}
                  className={cn(
                    'flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-all',
                    'border',
                    !canValidate
                      ? 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] border-[var(--color-border)] cursor-not-allowed'
                      : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-body)] border-[var(--color-border)] hover:bg-[var(--lp-accent-soft)] hover:text-[var(--color-text-primary)]',
                  )}
                >
                  {isValidating
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <ShieldCheck className="w-3.5 h-3.5" />}
                  {isValidating ? 'Validating…' : 'Pre-commit validation'}
                </button>

                {/* Commit */}
                <button
                  onClick={handleCommitFirstPress}
                  disabled={!canCommit}
                  title={!canCommit ? commitDisabledReason() : undefined}
                  className={cn(
                    'flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-all',
                    'border',
                    canCommit
                      ? [
                          'bg-[var(--color-blue-primary)] text-white border-transparent',
                          'hover:bg-[var(--color-blue-hover)]',
                        ]
                      : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] border-[var(--color-border)] cursor-not-allowed',
                  )}
                >
                  {isCommitting
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    : <Zap className="w-3.5 h-3.5" />}
                  {isCommitting ? 'Committing…' : '⚡ Commit'}
                </button>
              </div>

              {/* Staging gate warning */}
              {!stagingGateClear && (
                <span className="text-[10px] text-[var(--color-partial)] flex items-center gap-1">
                  <AlertTriangle className="w-2.5 h-2.5 flex-shrink-0" />
                  Lock in staging to unlock validation &amp; commit
                </span>
              )}
            </div>

            {/* Divider */}
            <div className="w-px h-6 bg-[var(--color-bg-elevated)] flex-shrink-0" />

            {/* Right: persistent errors + live commit progress / pre-commit result */}
            <div className="flex-1 min-w-0 space-y-2">
              <ErrorPanel
                filterContext="Commit"
                onRetry={{ Commit: handleCommitFirstPress }}
              />
              <ErrorPanel filterContext="Pre-commit" />
              {isCommitting && finalId ? (
                <CommitLiveFeed finalId={finalId} />
              ) : preCommitResult ? (
                <PreCommitResultDisplay result={preCommitResult} />
              ) : (
                <span className="text-[11px] text-[var(--color-text-disabled)] font-mono">
                  not validated — run pre-commit validation before committing
                </span>
              )}
            </div>

            {/* Gate condition summary (far right) */}
            {!gateReady && phonePackage && (
              <div className="flex items-center gap-1.5 flex-shrink-0 text-[10px] text-[var(--color-partial)]">
                <AlertTriangle className="w-3 h-3" />
                <span>gate not cleared</span>
              </div>
            )}
          </>
        )}
      </div>
    </>
  )
}

// ── Success state sub-component ────────────────────────────────────────────

function SuccessState({ result }: { result: CommitSuccessResponse }) {
  return (
    <div className="flex items-center gap-4 w-full flex-wrap">
      {/* Icon + label */}
      <div className="flex items-center gap-2 flex-shrink-0">
        <div className="w-7 h-7 rounded-full bg-[var(--color-done)]/20 border border-[var(--color-done)]/35 flex items-center justify-center">
          <CheckCircle2 className="w-4 h-4 text-[var(--color-done)]" />
        </div>
        <span className="text-sm font-semibold text-[var(--color-done)]">Committed</span>
      </div>

      {/* Stats */}
      <div className="flex items-center gap-3 text-[11px] text-[var(--color-text-muted)] font-mono">
        <span>
          model_id <span className="text-[var(--color-text-body)]">{result.model_id}</span>
        </span>
        <span className="text-[var(--color-text-disabled)]">·</span>
        <span>
          <span className="text-[var(--color-text-body)]">{result.rows_inserted}</span> rows inserted
        </span>
        {result.tables_written?.length > 0 && (
          <>
            <span className="text-[var(--color-text-disabled)]">·</span>
            <span title={result.tables_written.join(', ')}>
              <span className="text-[var(--color-text-body)]">{result.tables_written.length}</span> tables written
            </span>
          </>
        )}
      </div>

      {/* View in Products link */}
      <Link
        href={`/admin/products?model_id=${result.model_id}`}
        className={cn(
          'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ml-auto',
          'bg-[var(--color-bg-elevated)] text-[var(--color-text-body)] border border-[var(--color-border)]',
          'hover:bg-[var(--lp-accent-soft)] hover:text-[var(--color-text-primary)] transition-colors',
        )}
      >
        View in Products
        <ExternalLink className="w-3 h-3" />
      </Link>
    </div>
  )
}
