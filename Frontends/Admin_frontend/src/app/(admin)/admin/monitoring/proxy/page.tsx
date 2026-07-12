'use client'

import { useState } from 'react'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import {
  fetchProxySummary,
  fetchProxyCalls,
  type ProxyCallRow,
} from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return n.toLocaleString('en-IN')
}

function fmtMs(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n >= 1000) return `${(n / 1000).toFixed(2)}s`
  return `${n}ms`
}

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

const OUTCOME_STYLE: Record<string, string> = {
  success:         'text-emerald-700 bg-emerald-50 border-emerald-200',
  transient_error: 'text-orange-700 bg-orange-50 border-orange-200',
  content_failure: 'text-slate-600 bg-slate-50 border-slate-200',
  disabled:        'text-slate-500 bg-slate-50 border-slate-200',
}

const OUTCOME_DOT: Record<string, string> = {
  success:         'bg-emerald-500',
  transient_error: 'bg-orange-500',
  content_failure: 'bg-slate-400',
  disabled:        'bg-slate-300',
}

function SummaryCards({ hours }: { hours: number }) {
  const q = useQuery({
    queryKey: ['proxy', 'summary', hours],
    queryFn: () => fetchProxySummary(hours),
    refetchInterval: 30_000,
  })
  const s = q.data
  const rate = s ? `${(s.success_rate * 100).toFixed(1)}%` : '—'
  const byOutcome = Object.entries(s?.by_outcome ?? {}).sort((a, b) => b[1] - a[1])
  const byError = Object.entries(s?.by_error ?? {}).sort((a, b) => b[1] - a[1])

  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Attempts · {hours}h</div>
          <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{fmtInt(s?.total_attempts)}</div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Success rate</div>
          <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{rate}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">excl. content failures</div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Sticky sessions</div>
          <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{fmtInt(s?.distinct_sessions)}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">{s ? `${s.session_reuse_ratio} reqs/session` : ''}</div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Latency p95</div>
          <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{fmtMs(s?.latency_p95)}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">{s ? `p50 ${fmtMs(s.latency_p50)}` : ''}</div>
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By outcome</div>
          <div className="space-y-1.5">
            {byOutcome.length === 0 && <span className="text-[12px] text-[var(--color-text-muted)]">No attempts yet.</span>}
            {byOutcome.map(([o, n]) => (
              <div key={o} className="flex items-center justify-between text-[12px]">
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn('w-2 h-2 rounded-full', OUTCOME_DOT[o] ?? 'bg-slate-400')} />
                  <span className="text-[var(--color-text-body)]">{o.replace(/_/g, ' ')}</span>
                </span>
                <span className="font-medium text-[var(--color-text-muted)]">{fmtInt(n)}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By error class</div>
          <div className="space-y-1.5">
            {byError.length === 0 && <span className="text-[12px] text-[var(--color-text-muted)]">No errors — clean run.</span>}
            {byError.map(([e, n]) => (
              <div key={e} className="flex items-center justify-between text-[12px]">
                <span className="text-[var(--color-text-body)]">{e}</span>
                <span className="font-medium text-[var(--color-text-muted)]">{fmtInt(n)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

export default function ProxyUsageDashboard() {
  const [hours, setHours] = useState(24)
  const [outcome, setOutcome] = useState('')

  const q = useInfiniteQuery({
    queryKey: ['proxy', 'calls', outcome],
    queryFn: ({ pageParam }) =>
      fetchProxyCalls({ outcome: outcome || undefined, before: pageParam, limit: 100 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: 30_000,
  })
  const rows: ProxyCallRow[] = q.data?.pages.flatMap((p) => p.calls) ?? []

  const selectCls =
    'h-8 px-2 rounded-lg border border-[var(--color-border)] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30'

  const WINDOWS = [6, 24, 72, 168]

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Proxy Usage</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
            Residential-proxy transcript fetches — success rate, sticky-session reuse, and failures. Field Marshal view.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-white p-0.5">
          {WINDOWS.map((h) => (
            <button
              key={h}
              onClick={() => setHours(h)}
              className={cn(
                'px-2.5 py-1 rounded-md text-[12px] transition-colors',
                h === hours ? 'bg-[var(--lp-blue-deep)] text-white font-medium' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)]',
              )}
            >
              {h < 24 ? `${h}h` : `${h / 24}d`}
            </button>
          ))}
        </div>
      </div>

      <SummaryCards hours={hours} />

      <div className="rounded-xl border border-[var(--color-border)] bg-white">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--color-border)]">
          <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">Attempt log</span>
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)} className={selectCls}>
            <option value="">All outcomes</option>
            <option value="success">Success</option>
            <option value="transient_error">Transient error</option>
            <option value="content_failure">Content failure</option>
            <option value="disabled">Disabled</option>
          </select>
        </div>

        {q.isLoading && <div className="px-4 py-8 text-center text-[var(--color-text-muted)]">Loading…</div>}
        {!q.isLoading && rows.length === 0 && (
          <div className="px-4 py-10 text-center text-[var(--color-text-muted)]">
            No proxy attempts logged yet. Rows appear here as soon as a transcript fetch runs.
          </div>
        )}

        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-left text-[var(--color-text-muted)] border-b border-[var(--color-border)]/60">
                  <th className="px-4 py-2 font-medium">When</th>
                  <th className="px-3 py-2 font-medium">Video</th>
                  <th className="px-3 py-2 font-medium">Session</th>
                  <th className="px-3 py-2 font-medium">Outcome</th>
                  <th className="px-3 py-2 font-medium text-right">Attempt</th>
                  <th className="px-3 py-2 font-medium text-right">Latency</th>
                  <th className="px-4 py-2 font-medium">Lang</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.usage_id} className={cn('border-b border-[var(--color-border)]/50', i % 2 === 1 && 'bg-[#FCFDFF]')}>
                    <td className="px-4 py-2 whitespace-nowrap text-[var(--color-text-muted)]" title={r.requested_at}>{timeAgo(r.requested_at)}</td>
                    <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px] text-[var(--color-text-body)]">{r.yt_video_id ?? '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px] text-[var(--color-text-muted)]" title={r.session_id ?? ''}>
                      {r.session_id ? r.session_id.slice(0, 10) : (r.proxy_enabled ? '—' : 'no proxy')}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className={cn('inline-block px-1.5 py-0.5 rounded border text-[11px]', OUTCOME_STYLE[r.outcome] ?? OUTCOME_STYLE.disabled)}>
                        {r.outcome.replace(/_/g, ' ')}
                      </span>
                      {r.error_class ? <span className="ml-1 text-[10px] text-[var(--color-text-muted)]">{r.error_class}</span> : null}
                    </td>
                    <td className="px-3 py-2 text-right text-[var(--color-text-muted)]">{r.attempt_number}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap text-[var(--color-text-body)]">{fmtMs(r.latency_ms)}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-[var(--color-text-muted)]">
                      {r.language_code ? `${r.language_code}${r.is_auto ? ' (auto)' : ''}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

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
        Auto-refreshes every 30s. Content failures (no captions / disabled) are shown separately and excluded from the success rate, since they aren&apos;t proxy faults.
      </p>
    </div>
  )
}
