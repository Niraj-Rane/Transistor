'use client'

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { Trash2, Check, X, Loader2 } from 'lucide-react'

export interface RunHistoryItem {
  run_id:          string
  run_type:        'run_a' | 'run_b' | 'run_all'
  status:          'running' | 'completed' | 'partial' | 'failed'
  processed_items: number
  total_items:     number
  failed_items:    number
  started_at:      string
  completed_at:    string | null
}

interface RecentRunsResponse {
  url_registry_id: number
  runs:            RunHistoryItem[]
}

const RUN_STATUS_COLOR: Record<RunHistoryItem['status'], StatusColor> = {
  running:   'running',
  completed: 'done',
  partial:   'partial',
  failed:    'error',
}

const RUN_TYPE_LABEL: Record<RunHistoryItem['run_type'], string> = {
  run_a:   'Run A',
  run_b:   'Run B',
  run_all: 'Run All',
}

function formatDuration(started: string, completed: string | null): string {
  if (!completed) return '—'
  const ms = new Date(completed).getTime() - new Date(started).getTime()
  const s  = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m ${s % 60}s`
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', {
    hour:   '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

interface RunHistoryTableProps {
  urlRegistryId: number | null
  /** Bumped by the page after each run completes to force a refetch */
  refetchTick:   number
  /** Currently-selected run_id (row highlight) */
  selectedRunId?: string | null
  /** Fired when a row is clicked to view its output */
  onSelectRun?:  (run: RunHistoryItem) => void
  /** Fired after a successful delete so the page can clear the viewer if needed */
  onDeleted?:    (run: RunHistoryItem) => void
}

// Each row's delete button resets ONLY its own run type. Run A and Run B are
// independent even when both were produced by a single Run All trigger:
//   - A Run A row  → resets ONLY spec extraction (reset_run_a_for_phone).
//     Run B experience data is left untouched.
//   - A Run B row  → resets ONLY experience extraction (reset_run_b_for_phone).
//     Run A spec data is left untouched.
// The backend creates two SEPARATE pipeline_runs rows (one run_a, one run_b)
// even for a Run All trigger, so in practice every row here is already a single
// run type. A 'run_all' row should never appear; if one ever does, we treat it
// as a Run B reset (the experience side) rather than silently wiping Run A too,
// because cross-deleting Run A from an ambiguous row is the dangerous outcome.
type DeleteScope = 'run_a' | 'run_b'

function scopeForRunType(t: RunHistoryItem['run_type']): DeleteScope {
  if (t === 'run_a') return 'run_a'
  return 'run_b' // run_b, and the should-not-happen run_all, map to Run B only
}

export function RunHistoryTable({
  urlRegistryId,
  refetchTick,
  selectedRunId,
  onSelectRun,
  onDeleted,
}: RunHistoryTableProps) {
  const queryClient = useQueryClient()

  // Which row is currently armed for delete-confirm (run_id), or null.
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  const { data, isLoading, isError } = useQuery({
    queryKey: ['recent-runs', urlRegistryId, refetchTick],
    queryFn:  () =>
      adminApi<RecentRunsResponse>('/extraction/recent-runs', {
        query: { url_registry_id: urlRegistryId!, limit: 20 },
      }),
    enabled: !!urlRegistryId,
  })

  const deleteMutation = useMutation({
    mutationFn: async (run: RunHistoryItem) => {
      // Reset ONLY this row's own run type. Never cross-delete the other run.
      const scope = scopeForRunType(run.run_type)
      await adminApi('/extraction/reset-run', {
        method: 'DELETE',
        query:  { url_registry_id: urlRegistryId!, run_type: scope },
      })
      return run
    },
    onSuccess: (run) => {
      setConfirmingId(null)
      queryClient.invalidateQueries({ queryKey: ['recent-runs', urlRegistryId] })
      // Invalidate only the output viewer for the run type that was reset, so a
      // re-open shows empty state for that run while the other run is untouched.
      const scope = scopeForRunType(run.run_type)
      if (scope === 'run_a') {
        queryClient.invalidateQueries({ queryKey: ['run-a-output', urlRegistryId] })
      } else {
        queryClient.invalidateQueries({ queryKey: ['run-b-output', urlRegistryId] })
      }
      onDeleted?.(run)
    },
  })

  if (!urlRegistryId) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-text-disabled)]">
        Select a phone above to see run history
      </p>
    )
  }

  if (isLoading) {
    return (
      <div className="space-y-1 p-1">
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            key={i}
            className="h-9 rounded-lg bg-[var(--color-bg-elevated)] animate-pulse"
            style={{ opacity: 1 - i * 0.2 }}
          />
        ))}
      </div>
    )
  }

  if (isError) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-error)]">
        Failed to load run history
      </p>
    )
  }

  const runs = data?.runs ?? []

  if (runs.length === 0) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-text-disabled)]">
        No runs yet for this phone
      </p>
    )
  }

  const GRID = 'grid grid-cols-[80px_100px_1fr_80px_60px_48px] gap-3'

  return (
    <div className="panel-scroll-light">
      {/* Header */}
      <div className={cn(
        GRID,
        'px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-disabled)] border-b border-[var(--color-border-subtle)]',
      )}>
        <span>Type</span>
        <span>Status</span>
        <span>Started</span>
        <span className="text-right">Items</span>
        <span className="text-right">Duration</span>
        <span className="text-right" />
      </div>

      <div className="space-y-0.5 p-1">
        {runs.map((r) => {
          const isSelected   = selectedRunId === r.run_id
          const isConfirming = confirmingId === r.run_id
          const isDeleting   = deleteMutation.isPending && deleteMutation.variables?.run_id === r.run_id

          return (
            <div
              key={r.run_id}
              role="button"
              tabIndex={0}
              onClick={() => onSelectRun?.(r)}
              onKeyDown={(e) => { if (e.key === 'Enter') onSelectRun?.(r) }}
              className={cn(
                GRID,
                'px-3 py-2 items-center rounded-lg cursor-pointer transition-colors',
                isSelected
                  ? 'bg-[var(--color-blue-primary)]/15 ring-1 ring-[var(--color-blue-primary)]/40'
                  : 'hover:bg-[var(--color-bg-elevated)]',
              )}
            >
              {/* Type */}
              <span className="text-xs font-medium text-[var(--color-text-body)]">
                {RUN_TYPE_LABEL[r.run_type]}
              </span>

              {/* Status */}
              <span className="flex items-center gap-1.5">
                <StatusDot color={RUN_STATUS_COLOR[r.status]} size="sm" />
                <span className="text-xs text-[var(--color-text-muted)] capitalize">
                  {r.status}
                </span>
              </span>

              {/* Started at */}
              <span className="text-xs text-[var(--color-text-disabled)] font-mono">
                {formatTime(r.started_at)}
              </span>

              {/* Items */}
              <span className={cn(
                'text-xs text-right',
                r.failed_items > 0
                  ? 'text-[var(--color-error)]'
                  : 'text-[var(--color-text-muted)]',
              )}>
                {r.total_items != null
                  ? `${r.processed_items}/${r.total_items}`
                  : '—'}
                {r.failed_items > 0 && ` (${r.failed_items} failed)`}
              </span>

              {/* Duration */}
              <span className="text-xs text-right text-[var(--color-text-disabled)] font-mono">
                {formatDuration(r.started_at, r.completed_at)}
              </span>

              {/* Delete (inline confirm) — stopPropagation so it doesn't select the row */}
              <span
                className="flex items-center justify-end gap-1"
                onClick={(e) => e.stopPropagation()}
              >
                {isDeleting ? (
                  <Loader2 className="w-3.5 h-3.5 text-[var(--color-text-disabled)] animate-spin" />
                ) : isConfirming ? (
                  <>
                    <button
                      onClick={() => deleteMutation.mutate(r)}
                      className="p-1 rounded text-[var(--color-error)] hover:bg-[var(--color-error)]/15 transition-colors"
                      aria-label="Confirm delete"
                      title="Confirm delete"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setConfirmingId(null)}
                      className="p-1 rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-elevated)] transition-colors"
                      aria-label="Cancel delete"
                      title="Cancel"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => setConfirmingId(r.run_id)}
                    className="p-1 rounded text-[var(--color-text-disabled)] hover:text-[var(--color-error)] hover:bg-[var(--color-error)]/10 transition-colors"
                    aria-label={`Reset ${RUN_TYPE_LABEL[r.run_type]}`}
                    title={
                      r.run_type === 'run_a'
                        ? 'Reset Run A — deletes spec extraction only (Run B untouched)'
                        : 'Reset Run B — deletes all experience extraction only (Run A untouched)'
                    }
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </span>
            </div>
          )
        })}
      </div>

      {/* Delete error surface */}
      {deleteMutation.isError && (
        <p className="px-3 py-2 text-xs text-[var(--color-error)]">
          {deleteMutation.error instanceof AdminApiError
            ? (() => {
                const d = deleteMutation.error.detail as { detail?: { message?: string }; message?: string } | string | null
                if (typeof d === 'string') return d
                return d?.detail?.message ?? d?.message ?? 'Delete failed'
              })()
            : 'Delete failed'}
        </p>
      )}
    </div>
  )
}
