'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { useAdminStore } from '@/store/adminStore'
import { StatusDot } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { ArrowRight, AlertTriangle, XCircle } from 'lucide-react'

export interface PreUIResponse {
  passed:        boolean
  pre_ui_val_id: number
  error_count:   number
  warning_count: number
  errors:        { code: string; field: string; message: string }[]
  warnings:      { code: string; field: string; message: string }[]
  message:       string
}

type RunState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'done'; result: PreUIResponse }
  | { kind: 'error'; message: string }

interface ValidatePreUIPanelProps {
  /** final_id must be set (from resolve-conflicts or promote-normalized) */
  finalId:  number | null
  stepNumber: number
}

export function ValidatePreUIPanel({ finalId, stepNumber }: ValidatePreUIPanelProps) {
  const router  = useRouter()
  const { urlRegistryId, normalizedId } = useAdminStore()
  const [state, setState] = useState<RunState>({ kind: 'idle' })

  const canRun = !!finalId && !!urlRegistryId && !!normalizedId && state.kind !== 'loading'

  async function handleValidate() {
    if (!finalId || !urlRegistryId || !normalizedId) return
    setState({ kind: 'loading' })
    try {
      const res = await adminApi<PreUIResponse>('/extraction/validate-pre-ui', {
        method: 'POST',
        body:   { final_id: finalId, url_registry_id: urlRegistryId, normalized_id: normalizedId },
      })
      setState({ kind: 'done', result: res })
      if (res.passed) {
        router.push(`/admin/jarvis/${finalId}`)
      }
    } catch (err) {
      const parsed = reportError(err, '/extraction/validate-pre-ui', { context: 'Enrichment' })
      setState({ kind: 'error', message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title })
    }
  }

  const result = state.kind === 'done' ? state.result : null

  return (
    <div className="space-y-3">
      {/* Step label */}
      <div className="flex items-center gap-2.5">
        <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-semibold bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] flex-shrink-0">
          {stepNumber}
        </span>
        <StatusDot
          color={
            state.kind === 'loading' ? 'running' :
            state.kind === 'done' && state.result.passed ? 'done' :
            state.kind === 'done' && !state.result.passed ? 'error' :
            state.kind === 'error' ? 'error' : 'pending'
          }
          size="sm"
        />
        <span className="text-xs text-[var(--color-text-muted)]">Pre-UI validation</span>
      </div>

      {/* Errors */}
      {result && result.errors.length > 0 && (
        <div className="space-y-1.5 pl-8">
          {result.errors.map((e, i) => (
            <div key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-error)]/10 border border-[var(--color-error)]/20">
              <XCircle className="w-3.5 h-3.5 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
              <p className="text-xs text-[var(--color-error)]">
                <span className="font-mono">{e.field}</span> — {e.message}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Warnings */}
      {result && result.warnings.length > 0 && (
        <div className="space-y-1.5 pl-8">
          {result.warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-partial)]/10 border border-[var(--color-partial)]/20">
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-partial)] mt-0.5 flex-shrink-0" />
              <p className="text-xs text-[var(--color-partial)]">
                <span className="font-mono">{w.field}</span> — {w.message}
              </p>
            </div>
          ))}
        </div>
      )}

      {state.kind === 'error' && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-error)]/10 border border-[var(--color-error)]/20 ml-8">
          <XCircle className="w-3.5 h-3.5 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
          <p className="text-xs text-[var(--color-error)]">{state.message}</p>
        </div>
      )}

      {/* Button — validates and navigates if passed, or shows errors if not */}
      <button
        onClick={handleValidate}
        disabled={!canRun}
        className={cn(
          'flex items-center justify-center gap-2 w-full',
          'h-9 rounded-lg text-sm font-medium transition-all',
          canRun
            ? result && !result.passed
              ? 'bg-[var(--color-error)]/10 text-[var(--color-error)] border border-[var(--color-error)]/30 hover:bg-[var(--color-error)]/20'
              : 'bg-[var(--color-blue-primary)] text-white hover:bg-[var(--color-blue-hover)] shadow-[var(--glow-sm)]'
            : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] cursor-not-allowed',
          state.kind === 'loading' && 'opacity-70 cursor-wait',
        )}
      >
        {state.kind === 'loading' ? (
          <>
            <StatusDot color="running" size="sm" />
            Validating…
          </>
        ) : result && !result.passed ? (
          <>
            <XCircle className="w-3.5 h-3.5" />
            Validation failed — retry after fixing upstream
          </>
        ) : (
          <>
            <ArrowRight className="w-3.5 h-3.5" />
            Validate &amp; Open in Jarvis
          </>
        )}
      </button>
    </div>
  )
}
