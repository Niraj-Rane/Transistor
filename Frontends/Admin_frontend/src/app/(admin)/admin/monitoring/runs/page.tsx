'use client'

import { useState } from 'react'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import {
  fetchPipelineRuns,
  fetchPipelineRunsSummary,
  formatRunError,
  type PipelineRunRow,
} from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—'
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return '—'
  const secs = Math.floor((Date.now() - then) / 1000)
  if (secs < 60) return `${secs}s ago`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

function fmtElapsed(secs: number | null): string {
  if (secs === null || secs === undefined) return '—'
  if (secs < 60) return `${secs}s`
  const m = Math.floor(secs / 60)
  const s = secs % 60
  if (m < 60) return `${m}m ${s}s`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

// error_summary comes back from the API as a jsonb array of {stage, message,
// item_id?} objects (see pipeline_run_repository.update_pipeline_run), never a
// plain string. formatRunError (shared with the phone timeline drawer) flattens
// it to one display string — rendering the raw array/objects directly crashes
// React ("Objects are not valid as a React child").

const STATUS_STYLE: Record<string, string> = {
  completed: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  running:   'text-blue-700 bg-blue-50 border-blue-200',
  pending:   'text-slate-600 bg-slate-50 border-slate-200',
  partial:   'text-amber-700 bg-amber-50 border-amber-200',
  failed:    'text-red-700 bg-red-50 border-red-200',
}

const STATUS_DOT: Record<string, string> = {
  completed: 'bg-emerald-500',
  running:   'bg-blue-500',
  pending:   'bg-slate-400',
  partial:   'bg-amber-500',
  failed:    'bg-red-500',
}

const RUN_TYPE_LABEL: Record<string, string> = {
  scrape:        'Scrape',
  run_a:         'Run A',
  run_b:         'Run B',
  run_c:         'Run C',
  youtube_fetch: 'YT Fetch',
  youtube_search:'YT Search',
  normalize:     'Normalize',
  enrich:        'Enrich',
  embed:         'Embed',
}

function SummaryStrip() {
  const q = useQuery({
    queryKey: ['runs', 'summary'],
    queryFn: () => fetchPipelineRunsSummary(24),
    refetchInterval: 15_000,
  })
  const s = q.data
  const byStatus = Object.entries(s?.by_status ?? {}).sort((a, b) => b[1] - a[1])
  const byType = Object.entries(s?.by_run_type ?? {}).sort((a, b) => b[1] - a[1])

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Active now</div>
        <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)] flex items-center gap-2">
          {s?.active ?? '—'}
          {(s?.active ?? 0) > 0 && <span className="w-2.5 h-2.5 rounded-full bg-blue-500 animate-pulse" />}
        </div>
        <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">{s?.total ?? 0} runs in last 24h</div>
      </div>
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By status · 24h</div>
        <div className="space-y-1">
          {byStatus.length === 0 && <span className="text-[12px] text-[var(--color-text-muted)]">No runs.</span>}
          {byStatus.map(([st, n]) => (
            <div key={st} className="flex items-center justify-between text-[12px]">
              <span className="inline-flex items-center gap-1.5">
                <span className={cn('w-2 h-2 rounded-full', STATUS_DOT[st] ?? 'bg-slate-400')} />
                <span className="text-[var(--color-text-body)]">{st}</span>
              </span>
              <span className="font-medium text-[var(--color-text-muted)]">{n}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By type · 24h</div>
        <div className="space-y-1">
          {byType.length === 0 && <span className="text-[12px] text-[var(--color-text-muted)]">No runs.</span>}
          {byType.map(([t, n]) => (
            <div key={t} className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--color-text-body)]">{RUN_TYPE_LABEL[t] ?? t}</span>
              <span className="font-medium text-[var(--color-text-muted)]">{n}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function ProgressBar({ processed, total, failed, status }: {
  processed: number | null; total: number | null; failed: number | null; status: string
}) {
  const t = total ?? 0
  const p = processed ?? 0
  const f = failed ?? 0
  if (t <= 0) {
    // No item count — show an indeterminate-ish state based on status.
    return (
      <div className="h-1.5 rounded-full bg-[var(--color-border)] overflow-hidden">
        <div className={cn('h-full rounded-full', status === 'completed' ? 'bg-emerald-500 w-full' : status === 'failed' ? 'bg-red-500 w-full' : 'bg-blue-400 w-1/3')} />
      </div>
    )
  }
  const pctOk = Math.min(100, ((p - f) / t) * 100)
  const pctFail = Math.min(100, (f / t) * 100)
  return (
    <div className="h-1.5 rounded-full bg-[var(--color-border)] overflow-hidden flex">
      <div className="h-full bg-emerald-500" style={{ width: `${pctOk}%` }} />
      <div className="h-full bg-red-500" style={{ width: `${pctFail}%` }} />
    </div>
  )
}

export default function PipelineRunsDashboard() {
  const [statusFilter, setStatusFilter] = useState('')
  const [activeOnly, setActiveOnly] = useState(false)

  const q = useInfiniteQuery({
    queryKey: ['runs', 'list', statusFilter, activeOnly],
    queryFn: ({ pageParam }) =>
      fetchPipelineRuns({
        status: statusFilter || undefined,
        active_only: activeOnly || undefined,
        before: pageParam,
        limit: 100,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: 15_000,
  })

  const runs: PipelineRunRow[] = q.data?.pages.flatMap((p) => p.runs) ?? []

  const selectCls =
    'h-8 px-2 rounded-lg border border-[var(--color-border)] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30'

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Pipeline Runs</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
            Every phone moving through the pipeline — what ran, when, and how it ended.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setActiveOnly((v) => !v)}
            className={cn(
              'h-8 px-3 rounded-lg text-[12px] border transition-colors',
              activeOnly
                ? 'bg-[var(--lp-blue-deep)] text-white border-transparent'
                : 'bg-white text-[var(--color-text-muted)] border-[var(--color-border)] hover:text-[var(--color-text-body)]',
            )}
          >
            Active only
          </button>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={selectCls} disabled={activeOnly}>
            <option value="">All statuses</option>
            <option value="completed">Completed</option>
            <option value="running">Running</option>
            <option value="partial">Partial</option>
            <option value="failed">Failed</option>
          </select>
        </div>
      </div>

      <SummaryStrip />

      <div className="rounded-xl border border-[var(--color-border)] bg-white">
        {q.isLoading && <div className="px-4 py-8 text-center text-[var(--color-text-muted)]">Loading…</div>}
        {!q.isLoading && runs.length === 0 && (
          <div className="px-4 py-10 text-center text-[var(--color-text-muted)]">No pipeline runs match this filter.</div>
        )}
        <ol>
          {runs.map((r, i) => (
            <li key={r.run_id} className={cn('px-4 py-3 border-b border-[var(--color-border)]/60', i % 2 === 1 && 'bg-[#FCFDFF]')}>
              <div className="flex items-center gap-3">
                <span className={cn('w-2 h-2 rounded-full flex-shrink-0', STATUS_DOT[r.status] ?? 'bg-slate-400', r.status === 'running' && 'animate-pulse')} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 text-sm">
                    <span className="font-medium text-[var(--color-text-primary)] truncate">
                      {r.brand ? `${r.brand} ${r.model_name ?? ''}`.trim() : `phone #${r.phone_id ?? '?'}`}
                    </span>
                    <span className="text-[11px] px-1.5 py-0.5 rounded border border-[var(--color-border)] text-[var(--color-text-muted)] flex-shrink-0">
                      {RUN_TYPE_LABEL[r.run_type] ?? r.run_type}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--color-text-muted)] truncate mt-0.5">
                    {r.current_stage ? r.current_stage.replace(/_/g, ' ') : '—'}
                    {r.current_step ? ` · ${r.current_step}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-3 flex-shrink-0">
                  <span className={cn('inline-block px-1.5 py-0.5 rounded border text-[11px]', STATUS_STYLE[r.status] ?? STATUS_STYLE.pending)}>
                    {r.status}
                  </span>
                  <span className="text-[11px] text-[var(--color-text-muted)] w-16 text-right">{fmtElapsed(r.elapsed_seconds)}</span>
                  <span className="text-[11px] text-[var(--color-text-muted)] w-16 text-right" title={r.started_at ?? ''}>{timeAgo(r.started_at)}</span>
                </div>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <div className="flex-1">
                  <ProgressBar processed={r.processed_items} total={r.total_items} failed={r.failed_items} status={r.status} />
                </div>
                {(r.total_items ?? 0) > 0 && (
                  <span className="text-[10px] text-[var(--color-text-muted)] whitespace-nowrap">
                    {r.processed_items ?? 0}/{r.total_items}
                    {(r.failed_items ?? 0) > 0 && <span className="text-red-500"> · {r.failed_items} failed</span>}
                  </span>
                )}
              </div>
              {(() => {
                if (r.status !== 'failed' || !r.error_summary) return null
                const errText = formatRunError(r.error_summary)
                if (!errText) return null
                return (
                  <div
                    className="mt-1.5 text-[11px] text-red-600 bg-red-50 border border-red-100 rounded px-2 py-1 truncate"
                    title={errText}
                  >
                    {errText}
                  </div>
                )
              })()}
            </li>
          ))}
        </ol>
        {q.hasNextPage && (
          <button
            onClick={() => q.fetchNextPage()}
            disabled={q.isFetchingNextPage}
            className="w-full py-2.5 text-sm text-[var(--lp-blue-deep)] hover:bg-[#F7F9FD] transition-colors disabled:opacity-50"
          >
            {q.isFetchingNextPage ? 'Loading…' : 'Load older'}
          </button>
        )}
      </div>

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Auto-refreshes every 15s. A run is one phone through one stage-group (scrape, Run A/B/C, YouTube fetch, normalize, enrich, embed).
      </p>
    </div>
  )
}
