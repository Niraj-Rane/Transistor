'use client'

import { useState, useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { PhoneSelector } from '@/components/admin/shared/PhoneSelector'
import { CacheBar } from '@/components/admin/normalizer/CacheBar'
import { OutputSelector } from '@/components/admin/normalizer/OutputSelector'
import { StagedValuesList, type NormaliseResult } from '@/components/admin/normalizer/StagedValuesList'
import { ErrorPanel } from '@/components/admin/shared/ErrorPanel'
import { useAdminStore } from '@/store/adminStore'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { cn } from '@/lib/utils'
import { Zap, XCircle, Loader2 } from 'lucide-react'

type RunState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'success'; result: NormaliseResult }
  | { kind: 'error';   message: string }

export default function NormalizerPage() {
  const {
    selectedBrand,
    selectedModel,
    extractionOutputId,
    setNormalizedId,
  } = useAdminStore()

  const queryClient = useQueryClient()
  const [runState, setRunState] = useState<RunState>({ kind: 'idle' })

  // Clear the Result panel whenever the selected phone changes, so a result
  // from one phone never lingers on another phone's page.
  useEffect(() => {
    setRunState({ kind: 'idle' })
  }, [selectedBrand, selectedModel])

  const canRun = !!extractionOutputId && runState.kind !== 'loading'

  async function handleNormalise() {
    if (!extractionOutputId) return
    setRunState({ kind: 'loading' })

    try {
      const result = await adminApi<NormaliseResult>('/extraction/normalise', {
        method: 'POST',
        body:   { output_id: extractionOutputId },
      })
      if (result.normalized_id) {
        setNormalizedId(result.normalized_id)
      }
      setRunState({ kind: 'success', result })
      // Refresh the output viewer immediately so the diff/badge update without
      // the ~7s stale-cache delay (otherwise it only refreshes on refetch).
      queryClient.invalidateQueries({ queryKey: ['run-a-outputs'] })
      queryClient.invalidateQueries({ queryKey: ['normalized-output', extractionOutputId] })
    } catch (err) {
      // Classify the failure so the inline box shows a one-glance title + fix.
      // Notably surfaces the LOOKUP_CACHE-empty config error with its remedy
      // (POST /extraction/cache/refresh), and logs to the error history.
      const parsed = reportError(err, '/extraction/normalise', { context: 'Normalizer' })
      setRunState({
        kind: 'error',
        message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title,
      })
    }
  }

  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 pt-[8vh] pb-16">
    <div className="w-full sm:w-[90%] lg:w-[75%] xl:w-[60%] mx-auto flex flex-col gap-6">

      {/* Title block */}
      <header className="text-center">
        <span className="lp-warm-chip">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
          Stage&nbsp;2 · Normalize &amp; resolve
        </span>
        <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
          Normalizer
        </h1>
        <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-lg mx-auto" style={{ textWrap: 'pretty' }}>
          Resolve a Run A output’s raw values against the lookup tables, staging anything that doesn’t match for review.
        </p>
      </header>

      {/* Phone selector */}
      <div className="lp-control-group w-full max-w-3xl mx-auto p-2">
        <PhoneSelector light />
      </div>

      {/* Action row — actions right-aligned */}
      <div className="w-full max-w-3xl mx-auto flex items-center justify-end gap-3">

        {/* Refresh Cache */}
        <CacheBar iconOnly />

        {/* Run Normaliser */}
        <button
          onClick={handleNormalise}
          disabled={!canRun}
          title="Resolve this output’s values against the lookup tables"
          className={cn(
            'lp-btn-blue flex items-center justify-center w-12 h-12 !rounded-full',
            runState.kind === 'loading' && 'cursor-wait',
          )}
        >
          {runState.kind === 'loading'
            ? <Loader2 className="w-5 h-5 animate-spin" />
            : <Zap className="w-5 h-5" />}
        </button>

      </div>

      {/* Results — shown at the top, above the output viewer */}
      {runState.kind === 'success' && (
        <div className="lp-surface px-5 py-4 space-y-2">
          <p className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-3">
            Result
          </p>
          <StagedValuesList result={runState.result} />
        </div>
      )}

      {runState.kind === 'error' && (
        <div className="flex items-start gap-2 px-4 py-3 rounded-xl bg-[var(--color-error)]/10 border border-[var(--color-error)]/25">
          <XCircle className="w-4 h-4 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
          <p className="text-sm text-[var(--color-error)]">{runState.message}</p>
        </div>
      )}

      {/* Persistent, classified error history (normalise + cache refresh). */}
      <ErrorPanel filterContext="Normalizer" />

      {/* Output selector */}
      <div className="lp-surface px-5 py-4">
        <p className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-3">
          Run A Output
        </p>
        <OutputSelector />
      </div>

    </div>
    </div>
  )
}
