'use client'

import { useState } from 'react'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { StatusDot } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { XCircle } from 'lucide-react'

interface GapAnalysisResponse {
  success:           boolean
  normalized_id:     number
  gaps_found:        number
  missing_field_ids: number[]
  message:           string
}

type RunState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'done'; result: GapAnalysisResponse }
  | { kind: 'error'; message: string }

interface GapAnalysisPanelProps {
  normalizedId:  number | null
  onDone:        () => void
}

export function GapAnalysisPanel({ normalizedId, onDone }: GapAnalysisPanelProps) {
  const [state, setState] = useState<RunState>({ kind: 'idle' })

  const canRun = !!normalizedId && state.kind !== 'loading' && state.kind !== 'done'

  async function handleRun() {
    if (!normalizedId) return
    setState({ kind: 'loading' })
    try {
      const res = await adminApi<GapAnalysisResponse>('/extraction/gaps', {
        method: 'POST',
        body:   { normalized_id: normalizedId },
      })
      setState({ kind: 'done', result: res })
      onDone()
    } catch (err) {
      const parsed = reportError(err, '/extraction/gaps', { context: 'Enrichment' })
      setState({ kind: 'error', message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title })
    }
  }

  const result = state.kind === 'done' ? state.result : null

  return (
    <div className="space-y-3">
      {/* Step label */}
      <div className="flex items-center gap-2.5">
        <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-semibold bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] flex-shrink-0">
          1
        </span>
        <StatusDot
          color={
            state.kind === 'loading' ? 'running' :
            state.kind === 'done'    ? 'done'    :
            state.kind === 'error'   ? 'error'   : 'pending'
          }
          size="sm"
        />
        <span className="text-xs text-[var(--color-text-muted)]">Gap analysis</span>
        {result && (
          <span className={cn(
            'ml-auto text-xs font-mono',
            result.gaps_found > 0 ? 'text-[var(--color-partial)]' : 'text-[var(--color-done)]',
          )}>
            {result.gaps_found} gap{result.gaps_found !== 1 ? 's' : ''}
          </span>
        )}
      </div>

      {result && (
        <p className="text-xs text-[var(--color-text-muted)] pl-8">
          {result.message}
        </p>
      )}

      {state.kind === 'error' && (
        <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-error)]/10 border border-[var(--color-error)]/20 ml-8">
          <XCircle className="w-3.5 h-3.5 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
          <p className="text-xs text-[var(--color-error)]">{state.message}</p>
        </div>
      )}

      <button
        onClick={handleRun}
        disabled={!canRun}
        className={cn(
          'flex items-center justify-center gap-2 w-full',
          'h-8 rounded-lg text-sm font-medium transition-all',
          canRun
            ? 'bg-[var(--color-blue-primary)] text-white hover:bg-[var(--color-blue-hover)]'
            : state.kind === 'done'
              ? 'bg-[var(--color-done)]/10 text-[var(--color-done)] border border-[var(--color-done)]/20 cursor-default'
              : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] cursor-not-allowed',
          state.kind === 'loading' && 'opacity-70 cursor-wait',
        )}
      >
        {state.kind === 'loading' ? 'Analysing…' :
         state.kind === 'done'    ? '✓ Done' :
         'Run Gap Analysis'}
      </button>
    </div>
  )
}
