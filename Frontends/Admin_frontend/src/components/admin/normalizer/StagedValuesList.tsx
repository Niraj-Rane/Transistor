'use client'

import { cn } from '@/lib/utils'

export interface NormaliseResult {
  success:              boolean
  normalized_id:        number | null
  issue_count:          number
  staging_count:        number
  resolved_count:       number
  remaining_nulls:      number
  ready_for_enrichment: boolean
  message:              string
}

interface StagedValuesListProps {
  result: NormaliseResult
}

function StatCard({
  label,
  value,
  color,
}: {
  label: string
  value: number
  color: 'done' | 'partial' | 'muted'
}) {
  const colorMap = {
    done:    'text-[var(--color-done)]',
    partial: 'text-[var(--color-partial)]',
    muted:   'text-[var(--color-text-muted)]',
  }

  return (
    <div className="flex flex-col items-center justify-center px-6 py-4 bg-[var(--color-bg-base)] border border-[var(--color-border)] rounded-xl">
      <span className={cn('text-2xl font-bold tabular-nums', colorMap[color])}>
        {value}
      </span>
      <span className="text-xs text-[var(--color-text-muted)] mt-1 text-center">
        {label}
      </span>
    </div>
  )
}

export function StagedValuesList({ result }: StagedValuesListProps) {
  return (
    <div className="space-y-4">

      {/* Three-stat block */}
      <div className="grid grid-cols-3 gap-3">
        <StatCard
          label="Fields resolved"
          value={result.resolved_count}
          color="done"
        />
        <StatCard
          label="Staged for review"
          value={result.staging_count}
          color={result.staging_count > 0 ? 'partial' : 'muted'}
        />
        <StatCard
          label="Remaining nulls"
          value={result.remaining_nulls}
          color={result.remaining_nulls > 0 ? 'partial' : 'done'}
        />
      </div>

      {/* Status message */}
      <div className={cn(
        'px-4 py-3 rounded-lg text-sm border',
        result.ready_for_enrichment
          ? 'bg-[var(--color-done)]/10 border-[var(--color-done)]/20 text-[var(--color-done)]'
          : 'bg-[var(--color-partial)]/10 border-[var(--color-partial)]/20 text-[var(--color-partial)]',
      )}>
        {result.message}
      </div>

      {/* Staged values note */}
      {result.staging_count > 0 && (
        <p className="text-xs text-[var(--color-text-muted)] px-1">
          {result.staging_count} value{result.staging_count > 1 ? 's' : ''} could not be resolved to
          known lookup entries and have been staged for review. You can resolve them in the
          Jarvis panel after the pipeline completes.
        </p>
      )}
    </div>
  )
}
