'use client'

import { useState } from 'react'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { StatusDot } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { XCircle } from 'lucide-react'

interface EnrichResponse {
  success:            boolean
  enrichment_run_id:  number
  fields_targeted:    number
  fields_resolved:    number
  total_api_cost_inr: number
  message:            string
}

type RunState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'done'; result: EnrichResponse }
  | { kind: 'error'; message: string }

interface EnrichmentPanelProps {
  normalizedId: number | null
  brand:        string | null
  modelName:    string | null
  enabled:      boolean
  onDone:       (enrichmentRunId: number) => void
}

export function EnrichmentPanel({
  normalizedId,
  brand,
  modelName,
  enabled,
  onDone,
}: EnrichmentPanelProps) {
  const [state, setState] = useState<RunState>({ kind: 'idle' })

  const canRun = enabled && !!normalizedId && !!brand && !!modelName &&
                 state.kind !== 'loading' && state.kind !== 'done'

  async function handleRun() {
    if (!normalizedId || !brand || !modelName) return
    setState({ kind: 'loading' })
    try {
      const res = await adminApi<EnrichResponse>('/extraction/enrich', {
        method: 'POST',
        body:   { normalized_id: normalizedId, brand, model_name: modelName },
      })
      setState({ kind: 'done', result: res })
      onDone(res.enrichment_run_id)
    } catch (err) {
      // Classify so an enrichment Gemini overload/rate-limit names the model
      // (ENRICHMENT_MODEL) and the failure lands in the error history.
      const parsed = reportError(err, '/extraction/enrich', { context: 'Enrichment' })
      setState({ kind: 'error', message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title })
    }
  }

  const result = state.kind === 'done' ? state.result : null

  return (
    <div className="space-y-3">
      {/* Step label */}
      <div className="flex items-center gap-2.5">
        <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-semibold bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] flex-shrink-0">
          2
        </span>
        <StatusDot
          color={
            !enabled             ? 'pending' :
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
          Enrichment
        </span>
        {result && (
          <span className="ml-auto text-xs font-mono text-[var(--color-text-muted)]">
            {result.fields_resolved}/{result.fields_targeted} · ₹{result.total_api_cost_inr.toFixed(2)}
          </span>
        )}
      </div>

      {result && (
        <p className="text-xs text-[var(--color-text-muted)] pl-8 font-mono">
          run_id: {result.enrichment_run_id}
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
        {state.kind === 'loading' ? 'Enriching…' :
         state.kind === 'done'    ? '✓ Done' :
         'Run Enrichment'}
      </button>
    </div>
  )
}
