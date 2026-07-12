'use client'

import { useState } from 'react'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { useAdminStore } from '@/store/adminStore'
import { StatusDot } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { XCircle } from 'lucide-react'

interface ConflictResolutionResponse {
  success:              boolean
  final_id:             number
  flagged_count:        number
  auto_resolved_count:  number
  fill_count:           number
  concordant_count:     number
  message:              string
}

type RunState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'done'; result: ConflictResolutionResponse }
  | { kind: 'error'; message: string }

interface ConflictResolutionPanelProps {
  normalizedId:     number | null
  enrichmentRunId:  number | null
  enabled:          boolean
  onDone:           (finalId: number) => void
}

export function ConflictResolutionPanel({
  normalizedId,
  enrichmentRunId,
  enabled,
  onDone,
}: ConflictResolutionPanelProps) {
  const { setFinalId } = useAdminStore()
  const [state, setState] = useState<RunState>({ kind: 'idle' })

  const canRun = enabled && !!normalizedId && !!enrichmentRunId &&
                 state.kind !== 'loading' && state.kind !== 'done'

  async function handleRun() {
    if (!normalizedId || !enrichmentRunId) return
    setState({ kind: 'loading' })
    try {
      const res = await adminApi<ConflictResolutionResponse>('/extraction/resolve-conflicts', {
        method: 'POST',
        body:   { normalized_id: normalizedId, enrichment_run_id: enrichmentRunId },
      })
      setFinalId(res.final_id)
      setState({ kind: 'done', result: res })
      onDone(res.final_id)
    } catch (err) {
      const parsed = reportError(err, '/extraction/resolve-conflicts', { context: 'Enrichment' })
      setState({ kind: 'error', message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title })
    }
  }

  const result = state.kind === 'done' ? state.result : null

  return (
    <div className="space-y-3">
      {/* Step label */}
      <div className="flex items-center gap-2.5">
        <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-semibold bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] flex-shrink-0">
          3
        </span>
        <StatusDot
          color={
            !enabled                 ? 'pending' :
            state.kind === 'loading' ? 'running' :
            state.kind === 'done'    ? 'done'    :
            state.kind === 'error'   ? 'error'   : 'pending'
          }
          size="sm"
        />
        <span className={cn(
          'text-xs',
          !enabled ? 'text-[var(--color-text-disabled)]' : 'text-[var(--color-text-muted)]',
        )}>
          Conflict resolution
        </span>
        {result && (
          <span className="ml-auto text-xs font-mono text-[var(--color-text-muted)]">
            {result.flagged_count > 0
              ? `${result.flagged_count} flagged`
              : `${result.auto_resolved_count} auto-resolved`}
          </span>
        )}
      </div>

      {result && (
        <div className="pl-8 space-y-1">
          <p className="text-xs text-[var(--color-text-muted)] font-mono">
            final_id: {result.final_id}
          </p>
          <p className="text-xs text-[var(--color-text-disabled)]">
            auto_resolved: {result.auto_resolved_count} · fills: {result.fill_count} · flagged: {result.flagged_count} · concordant: {result.concordant_count}
          </p>
        </div>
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
        {state.kind === 'loading' ? 'Resolving…' :
         state.kind === 'done'    ? '✓ Done' :
         'Resolve Conflicts'}
      </button>
    </div>
  )
}
