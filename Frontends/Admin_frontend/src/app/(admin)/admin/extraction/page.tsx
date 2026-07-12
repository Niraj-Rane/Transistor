'use client'

import { useState, useCallback } from 'react'
import { PhoneSelector } from '@/components/admin/shared/PhoneSelector'
import { RunTriggerPanel } from '@/components/admin/extraction/RunTriggerPanel'
import { RunHistoryTable, type RunHistoryItem } from '@/components/admin/extraction/RunHistoryTable'
import { ExtractionOutputViewer, type SelectedRun } from '@/components/admin/extraction/ExtractionOutputViewer'
import { useAdminStore } from '@/store/adminStore'

export default function ExtractionPage() {
  const {
    selectedBrand,
    selectedModel,
    urlRegistryId,
    setExtractionOutputId,
  } = useAdminStore()

  // Bumped after each run completes to force RunHistoryTable refetch
  const [refetchTick, setRefetchTick] = useState(0)

  // Currently-selected run for the output viewer (null = viewer hidden)
  const [selectedRun, setSelectedRun] = useState<SelectedRun | null>(null)

  const handleRunComplete = useCallback(() => {
    setRefetchTick((t) => t + 1)
  }, [])

  const handleOutputId = useCallback((id: number) => {
    setExtractionOutputId(id)
  }, [setExtractionOutputId])

  const handleSelectRun = useCallback((run: RunHistoryItem) => {
    setSelectedRun((prev) =>
      prev?.runId === run.run_id
        ? null // clicking the selected row again closes the viewer
        : { runId: run.run_id, runType: run.run_type },
    )
  }, [])

  const handleDeleted = useCallback((run: RunHistoryItem) => {
    // If the deleted run was being viewed, close the viewer.
    setSelectedRun((prev) => (prev?.runId === run.run_id ? null : prev))
    setRefetchTick((t) => t + 1)
  }, [])

  const handleCloseViewer = useCallback(() => setSelectedRun(null), [])

  // Output viewer width. Centered (mx-auto) and capped in viewport units so the
  // box shrinks to fit on smaller screens instead of overflowing the page.
  //  - Below 2xl (e.g. half-screen): both Run A and Run B share the same width so
  //    they match.
  //  - At 2xl and above (full screen): Run A is narrower than the Run B split view.
  const viewerIsNarrow = selectedRun?.runType === 'run_a'
  const OUTPUT_NARROW = 'w-full max-w-[80vw] 2xl:max-w-[60vw] mx-auto'  // Run A
  const OUTPUT_WIDE   = 'w-full max-w-[80vw] mx-auto'                   // Run B / Run All
  // Trigger panel + Recent Runs stay at the phone-selector width.
  const PANEL = 'w-full max-w-3xl mx-auto'

  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 pt-[8vh] pb-16 flex flex-col gap-6">

      {/* Title block */}
      <header className="text-center">
        <span className="lp-warm-chip">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
          Stage&nbsp;2 · Spec &amp; experience extraction
        </span>
        <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
          Extraction
        </h1>
        <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-lg mx-auto" style={{ textWrap: 'pretty' }}>
          Run LangExtract over a phone’s sources and transcripts, then review the structured output before normalization.
        </p>
      </header>

      {/* Phone selector */}
      <div className="lp-control-group w-full max-w-3xl mx-auto p-2">
        <PhoneSelector light />
      </div>

      {/* Trigger panel — phone-selector width */}
      <div className={PANEL}>
        {selectedBrand && selectedModel ? (
          <RunTriggerPanel
            brand={selectedBrand}
            modelName={selectedModel}
            urlRegistryId={urlRegistryId}
            onRunComplete={handleRunComplete}
            onOutputId={handleOutputId}
          />
        ) : (
          <div className="lp-surface px-5 py-10 text-center">
            <p className="text-sm text-[var(--color-text-body)]">Pick a brand and model to enable extraction.</p>
            <p className="text-xs text-[var(--color-text-muted)] mt-1.5">Run A pulls specs from sources; Run B pulls experiences from transcripts.</p>
          </div>
        )}
      </div>

      {/* Recent runs table — phone-selector width */}
      <div className={PANEL}>
        <div className="lp-surface overflow-hidden">
          <div className="px-5 py-3 border-b border-[var(--color-border)] flex items-baseline gap-2">
            <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
              Recent Runs
            </span>
            <span className="text-[11px] text-[var(--color-text-disabled)]">
              click a row to view its output
            </span>
          </div>
          <RunHistoryTable
            urlRegistryId={urlRegistryId}
            refetchTick={refetchTick}
            selectedRunId={selectedRun?.runId ?? null}
            onSelectRun={handleSelectRun}
            onDeleted={handleDeleted}
          />
        </div>
      </div>

      {/* Output viewer — same width on half-screen; Run A narrower than Run B at
          2xl+ (full screen). Centered and shrink-to-fit via w-full. */}
      {selectedRun && urlRegistryId && (
        <div className={viewerIsNarrow ? OUTPUT_NARROW : OUTPUT_WIDE}>
          <ExtractionOutputViewer
            urlRegistryId={urlRegistryId}
            selected={selectedRun}
            onClose={handleCloseViewer}
          />
        </div>
      )}

    </div>
  )
}
