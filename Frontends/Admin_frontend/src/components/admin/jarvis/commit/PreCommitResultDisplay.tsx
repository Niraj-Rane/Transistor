'use client'

import { useJarvisStore, type PreCommitResult } from '@/store/jarvisStore'
import { cn } from '@/lib/utils'
import { CheckCircle2, X, AlertCircle, ChevronDown, ChevronUp } from 'lucide-react'
import { useState } from 'react'

interface PreCommitResultDisplayProps {
  result: PreCommitResult
}

// ── PreCommitResultDisplay ─────────────────────────────────────────────────

/**
 * Renders the pre-commit validation result inline in the CommitBar.
 * Shows passed/failed status, then an expandable list of errors + warnings.
 */
export function PreCommitResultDisplay({ result }: PreCommitResultDisplayProps) {
  const [expanded, setExpanded] = useState(false)

  const passed       = result.passed ?? result.status === 'passed'
  const errorCount   = result.errors?.length   ?? 0
  const warningCount = result.warnings?.length ?? 0
  const hasDetail    = errorCount > 0 || warningCount > 0

  return (
    <div className="flex flex-col gap-1.5 min-w-0">

      {/* Status line */}
      <div className="flex items-center gap-2 flex-wrap">
        {passed ? (
          <span className="flex items-center gap-1 text-[11px] font-medium text-[var(--color-done)]">
            <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> Passed
          </span>
        ) : (
          <span className="flex items-center gap-1 text-[11px] font-medium text-[var(--color-error)]">
            <X className="w-3.5 h-3.5 flex-shrink-0" /> Failed
          </span>
        )}

        {errorCount > 0 && (
          <span className="text-[11px] text-[var(--color-error)]">
            · {errorCount} error{errorCount === 1 ? '' : 's'}
          </span>
        )}
        {warningCount > 0 && (
          <span className="text-[11px] text-[var(--color-partial)]">
            · {warningCount} warning{warningCount === 1 ? '' : 's'}
          </span>
        )}

        {result.validated_at && (
          <span className="text-[10px] text-[var(--color-text-disabled)] font-mono">
            {new Date(result.validated_at).toLocaleTimeString('en-IN', {
              hour: '2-digit', minute: '2-digit', second: '2-digit',
            })}
          </span>
        )}

        {hasDetail && (
          <button
            onClick={() => setExpanded((v) => !v)}
            className="flex items-center gap-0.5 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] transition-colors ml-1"
          >
            {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            {expanded ? 'hide' : 'details'}
          </button>
        )}
      </div>

      {/* Expanded error + warning list */}
      {expanded && hasDetail && (
        <div className="flex flex-col gap-1 pl-1 max-h-40 overflow-y-auto panel-scroll-light">
          {result.errors?.map((e, i) => (
            <div key={i} className="flex items-start gap-1.5 text-[11px]">
              <X className="w-3 h-3 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
              <span className="text-[var(--color-error)]/80">
                <span className="font-mono text-[var(--color-error)]">[{e.code}]</span>{' '}
                {e.message}
              </span>
            </div>
          ))}
          {result.warnings?.map((w, i) => (
            <div key={i} className="flex items-start gap-1.5 text-[11px]">
              <AlertCircle className="w-3 h-3 text-[var(--color-partial)] flex-shrink-0 mt-0.5" />
              <span className="text-[var(--color-partial)]/80">
                <span className="font-mono text-[var(--color-partial)]">[{w.code}]</span>{' '}
                {w.message}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
