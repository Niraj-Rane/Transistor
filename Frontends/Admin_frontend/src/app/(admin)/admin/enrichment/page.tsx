'use client'

import { useState, useEffect } from 'react'
import { PhoneSelector } from '@/components/admin/shared/PhoneSelector'
import { SkipPanel } from '@/components/admin/enrichment/SkipPanel'
import { GapAnalysisPanel } from '@/components/admin/enrichment/GapAnalysisPanel'
import { EnrichmentPanel } from '@/components/admin/enrichment/EnrichmentPanel'
import { ConflictResolutionPanel } from '@/components/admin/enrichment/ConflictResolutionPanel'
import { ValidatePreUIPanel } from '@/components/admin/enrichment/ValidatePreUIPanel'
import { ErrorPanel } from '@/components/admin/shared/ErrorPanel'
import { useAdminStore } from '@/store/adminStore'
import { adminApi } from '@/lib/adminApi'

interface RunAOutputRow {
  output_id:      number
  is_normalized?: boolean
  normalized_id?: number | null
}
interface RunAOutputsResponse { outputs: RunAOutputRow[] }

export default function EnrichmentPage() {
  const {
    selectedBrand,
    selectedModel,
    normalizedId,
    enrichmentRunId,
    finalId,
    setEnrichmentRunId,
    setNormalizedId,
  } = useAdminStore()

  const [gapDone,       setGapDone]       = useState(false)
  const [enrichDone,    setEnrichDone]     = useState(false)
  const [conflictDone,  setConflictDone]   = useState(false)
  const [localFinalId,  setLocalFinalId]   = useState<number | null>(finalId)
  const [localEnrichId, setLocalEnrichId]  = useState<number | null>(enrichmentRunId)
  const [hydrating,     setHydrating]      = useState(false)

  // Hydrate normalizedId from the backend for the selected phone.
  // Selecting a phone via PhoneSelector resets normalizedId to null, but the
  // phone may already have been normalized in a previous session. Resolve the
  // most recent normalized Run A output so the Skip-Enrichment path is enabled
  // without forcing the admin to re-run the Normalizer.
  useEffect(() => {
    if (!selectedBrand || !selectedModel || normalizedId) return

    let cancelled = false
    setHydrating(true)
    adminApi<RunAOutputsResponse>('/extraction/run-a-outputs', {
      query: { brand: selectedBrand, model_name: selectedModel },
    })
      .then((res) => {
        if (cancelled) return
        // Outputs are newest-first; pick the most recent normalized one.
        const normalized = res.outputs.find(
          (o) => o.is_normalized && o.normalized_id != null,
        )
        if (normalized?.normalized_id != null) {
          setNormalizedId(normalized.normalized_id)
        }
      })
      .catch(() => {
        // Non-fatal: leave normalizedId null → the "Run the Normalizer first"
        // empty state shows, which is the correct fallback.
      })
      .finally(() => {
        if (!cancelled) setHydrating(false)
      })

    return () => { cancelled = true }
  }, [selectedBrand, selectedModel, normalizedId, setNormalizedId])

  function handleGapDone() { setGapDone(true) }
  function handleEnrichDone(id: number) {
    setEnrichmentRunId(id)
    setLocalEnrichId(id)
    setEnrichDone(true)
  }
  function handleConflictDone(id: number) {
    setLocalFinalId(id)
    setConflictDone(true)
  }

  const hasNormalizedId = !!normalizedId

  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 pt-[8vh] pb-10 min-h-[calc(100vh-3rem)] flex flex-col gap-6">

      {/* Title block */}
      <header className="text-center">
        <span className="lp-warm-chip">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
          Stage&nbsp;2 · Gap-fill &amp; conflict resolution
        </span>
        <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
          Enrichment
        </h1>
        <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-lg mx-auto" style={{ textWrap: 'pretty' }}>
          Fill remaining gaps with Gemini, resolve cross-source conflicts, and validate before the phone reaches review.
        </p>
      </header>

      {/* Phone selector */}
      <div className="lp-control-group w-full max-w-3xl mx-auto p-2">
        <PhoneSelector light />
      </div>

      {/* Persistent, classified errors across all enrichment steps. */}
      <div className="w-full max-w-3xl mx-auto">
        <ErrorPanel filterContext="Enrichment" />
      </div>

      {normalizedId && (
        <p className="text-xs text-[var(--color-text-muted)] font-mono text-center">
          normalized_id: {normalizedId}
        </p>
      )}

      {/* Two-column layout */}
      <div className="grid grid-cols-2 gap-4 flex-1 min-h-0">

        {/* Left: Skip path */}
        <div className="lp-surface px-5 py-5 flex flex-col">
          {!hasNormalizedId ? (
            <div className="flex flex-col flex-1 items-center justify-center">
              <p className="text-sm text-[var(--color-text-muted)] text-center">
                {hydrating ? 'Checking normalization status…' : 'Run the Normalizer first'}
              </p>
            </div>
          ) : (
            <SkipPanel />
          )}
        </div>

        {/* Right: Full path */}
        <div className="lp-surface px-5 py-5 overflow-y-auto panel-scroll-light">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">
              Full Enrichment
            </h2>
          </div>

          {!hasNormalizedId ? (
            <p className="text-sm text-[var(--color-text-muted)]">
              {hydrating
                ? 'Checking normalization status…'
                : 'Run the Normalizer first to enable this path'}
            </p>
          ) : (
            <div className="space-y-6">

              <GapAnalysisPanel
                normalizedId={normalizedId}
                onDone={handleGapDone}
              />

              <div className="border-t border-[var(--color-border)]" />

              <EnrichmentPanel
                normalizedId={normalizedId}
                brand={selectedBrand}
                modelName={selectedModel}
                enabled={gapDone}
                onDone={handleEnrichDone}
              />

              <div className="border-t border-[var(--color-border)]" />

              <ConflictResolutionPanel
                normalizedId={normalizedId}
                enrichmentRunId={localEnrichId}
                enabled={enrichDone}
                onDone={handleConflictDone}
              />

              <div className="border-t border-[var(--color-border)]" />

              <ValidatePreUIPanel
                finalId={localFinalId}
                stepNumber={4}
              />

            </div>
          )}
        </div>

      </div>
    </div>
  )
}
