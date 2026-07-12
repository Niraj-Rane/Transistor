'use client'

/**
 * ErrorPanel.tsx — persistent, one-glance error surface.
 *
 * Renders every error in the errorStore as a card with:
 *   - a severity dot + eyebrow (context + catalog code)
 *   - the TITLE (what happened) as the headline
 *   - the CAUSE (one line, plain language)
 *   - the FIX (active-voice next step) in an accented row
 *   - extracted structured fields as chips (staging_id, value, table, column…)
 *   - the raw backend detail, collapsed behind "Show raw detail", copyable
 *   - a Retry affordance for retryable errors (optional onRetry per context)
 *
 * It stays until dismissed. This is the deliberate replacement for the
 * auto-dismissing toast that was destroying actionable detail.
 *
 * Theming uses the same CSS variables already in the admin app
 * (var(--color-error), var(--color-partial), var(--color-bg-elevated), …).
 */

import type { ReactNode } from 'react'
import { useState } from 'react'
import { useErrorStore, type ReportedError } from '@/store/errorStore'
import { cn } from '@/lib/utils'
import type { ErrorSeverity } from '@/lib/apiError'
import {
  XCircle,
  AlertTriangle,
  Info,
  Settings2,
  X,
  Copy,
  Check,
  ChevronDown,
  RotateCw,
} from 'lucide-react'

// ── Severity → visual language ──────────────────────────────────────────────

const SEVERITY_META: Record<
  ErrorSeverity,
  { color: string; soft: string; icon: ReactNode; label: string }
> = {
  blocking: {
    color: 'var(--color-error)',
    soft: 'var(--color-error)',
    icon: <XCircle className="w-4 h-4" style={{ color: 'var(--color-error)' }} />,
    label: 'Blocked',
  },
  transient: {
    color: 'var(--color-partial)',
    soft: 'var(--color-partial)',
    icon: <AlertTriangle className="w-4 h-4" style={{ color: 'var(--color-partial)' }} />,
    label: 'Temporary',
  },
  partial: {
    color: 'var(--color-partial)',
    soft: 'var(--color-partial)',
    icon: <Info className="w-4 h-4" style={{ color: 'var(--color-partial)' }} />,
    label: 'Partial',
  },
  config: {
    color: 'var(--color-blue-primary)',
    soft: 'var(--color-blue-primary)',
    icon: <Settings2 className="w-4 h-4" style={{ color: 'var(--color-blue-primary)' }} />,
    label: 'Setup',
  },
}

// ── Optional per-context retry wiring ───────────────────────────────────────
// A surface can pass onRetry keyed by context so the panel's Retry button
// re-runs the exact action. Purely optional — omit for read-only panels.
export interface ErrorPanelProps {
  /** Restrict this panel to errors from one context (e.g. "Commit"). */
  filterContext?: string
  /** Map of context → retry handler. */
  onRetry?: Record<string, () => void>
  className?: string
}

export function ErrorPanel({ filterContext, onRetry, className }: ErrorPanelProps) {
  const errors = useErrorStore((s) => s.errors)
  const dismissAll = useErrorStore((s) => s.dismissAll)

  const shown = filterContext
    ? errors.filter((e) => e.context === filterContext)
    : errors

  if (shown.length === 0) return null

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {shown.length > 1 && (
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-disabled)]">
            {shown.length} issues
          </span>
          <button
            onClick={dismissAll}
            className="text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] transition-colors"
          >
            Dismiss all
          </button>
        </div>
      )}
      {shown.map((e) => (
        <ErrorCard
          key={e.id}
          error={e}
          onRetry={e.context && onRetry ? onRetry[e.context] : undefined}
        />
      ))}
    </div>
  )
}

// ── Single card ─────────────────────────────────────────────────────────────

function ErrorCard({ error, onRetry }: { error: ReportedError; onRetry?: () => void }) {
  const dismiss = useErrorStore((s) => s.dismiss)
  const toggleExpanded = useErrorStore((s) => s.toggleExpanded)
  const [copied, setCopied] = useState(false)

  const meta = SEVERITY_META[error.severity]
  const chips = fieldChips(error)

  async function copyRaw() {
    const payload =
      `[${error.code}] ${error.title}\n` +
      `${error.cause}\n\n` +
      `Raw: ${error.raw}`
    try {
      await navigator.clipboard.writeText(payload)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard blocked — no-op */
    }
  }

  return (
    <div
      className={cn(
        'rounded-lg border bg-[var(--color-bg-surface)] overflow-hidden',
        'shadow-sm',
      )}
      style={{ borderColor: `color-mix(in srgb, ${meta.color} 35%, transparent)` }}
    >
      {/* Header row */}
      <div className="flex items-start gap-2.5 px-3.5 pt-3">
        <div className="mt-0.5 flex-shrink-0">{meta.icon}</div>
        <div className="min-w-0 flex-1">
          {/* Eyebrow: context · severity · code */}
          <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--color-text-disabled)]">
            {error.context && <span>{error.context}</span>}
            {error.context && <span aria-hidden>·</span>}
            <span style={{ color: meta.color }}>{meta.label}</span>
            {error.status > 0 && (
              <>
                <span aria-hidden>·</span>
                <span>HTTP {error.status}</span>
              </>
            )}
          </div>
          {/* Title — the one-glance headline */}
          <h4 className="mt-0.5 text-sm font-semibold text-[var(--color-text-primary)] leading-snug">
            {error.title}
          </h4>
        </div>
        <button
          onClick={() => dismiss(error.id)}
          className="flex-shrink-0 -mr-1 p-1 rounded-md text-[var(--color-text-disabled)] hover:text-[var(--color-text-body)] hover:bg-[var(--color-bg-elevated)] transition-colors"
          aria-label="Dismiss"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Cause */}
      <p className="px-3.5 pt-1.5 pl-[38px] text-xs text-[var(--color-text-body)] leading-relaxed">
        {error.cause}
      </p>

      {/* Structured chips */}
      {chips.length > 0 && (
        <div className="px-3.5 pl-[38px] pt-2 flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <span
              key={c.label}
              className="inline-flex items-center gap-1 rounded-md bg-[var(--color-bg-elevated)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--color-text-muted)]"
            >
              <span className="text-[var(--color-text-disabled)]">{c.label}</span>
              <span className="text-[var(--color-text-body)]">{c.value}</span>
            </span>
          ))}
        </div>
      )}

      {/* Multi-unresolved list (staging failures) */}
      {error.fields.unresolved && error.fields.unresolved.length > 0 && (
        <ul className="px-3.5 pl-[38px] pt-2 space-y-1">
          {error.fields.unresolved.map((u, i) => (
            <li
              key={i}
              className="text-[11px] text-[var(--color-text-muted)] flex items-baseline gap-1.5"
            >
              <span
                className="w-1 h-1 rounded-full flex-shrink-0 translate-y-1"
                style={{ background: meta.color }}
              />
              <span>
                {u.value && (
                  <span className="text-[var(--color-text-body)] font-medium">
                    "{u.value}"
                  </span>
                )}
                {u.stagingId != null && (
                  <span className="text-[var(--color-text-disabled)] font-mono ml-1">
                    #{u.stagingId}
                  </span>
                )}
                <span className="ml-1">— {u.reason}</span>
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* Fix row — accented */}
      <div
        className="mt-2.5 mx-3.5 mb-3 ml-[38px] rounded-md px-2.5 py-2 text-xs leading-relaxed"
        style={{
          background: `color-mix(in srgb, ${meta.color} 8%, transparent)`,
          color: 'var(--color-text-body)',
        }}
      >
        <span className="font-semibold" style={{ color: meta.color }}>
          Fix:{' '}
        </span>
        {error.fix}
      </div>

      {/* Footer: raw toggle + copy + retry */}
      <div className="flex items-center gap-2 border-t border-[var(--color-border)] px-3.5 py-2">
        <button
          onClick={() => toggleExpanded(error.id)}
          className="flex items-center gap-1 text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] transition-colors"
        >
          <ChevronDown
            className={cn(
              'w-3 h-3 transition-transform',
              error.expanded && 'rotate-180',
            )}
          />
          {error.expanded ? 'Hide raw detail' : 'Show raw detail'}
        </button>
        <button
          onClick={copyRaw}
          className="flex items-center gap-1 text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] transition-colors"
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
        {error.retryable && onRetry && (
          <button
            onClick={onRetry}
            className="ml-auto flex items-center gap-1 text-[11px] font-medium text-[var(--color-blue-primary)] hover:text-[var(--color-blue-hover)] transition-colors"
          >
            <RotateCw className="w-3 h-3" />
            Retry
          </button>
        )}
      </div>

      {/* Raw detail — collapsed by default, monospace, scrollable, selectable */}
      {error.expanded && (
        <pre className="mx-3.5 mb-3 max-h-40 overflow-auto rounded-md bg-[var(--color-bg-elevated)] p-2.5 text-[10px] font-mono leading-relaxed text-[var(--color-text-muted)] whitespace-pre-wrap break-words select-text">
          {error.raw}
        </pre>
      )}
    </div>
  )
}

// ── Derive display chips from extracted fields ──────────────────────────────

function fieldChips(e: ReportedError): Array<{ label: string; value: string }> {
  const f = e.fields
  const chips: Array<{ label: string; value: string }> = []
  // For single-error cards, show the salient identifiers. Skip when the
  // multi-unresolved list is present (it shows richer per-item detail).
  if (!f.unresolved || f.unresolved.length === 0) {
    if (f.value) chips.push({ label: 'value', value: truncate(f.value, 32) })
    if (f.stagingId != null) chips.push({ label: 'staging', value: `#${f.stagingId}` })
    if (f.table) chips.push({ label: 'table', value: f.table })
    if (f.fieldPath) chips.push({ label: 'field', value: f.fieldPath })
    if (f.pgCode) chips.push({ label: 'pg', value: f.pgCode })
  }
  return chips
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}
