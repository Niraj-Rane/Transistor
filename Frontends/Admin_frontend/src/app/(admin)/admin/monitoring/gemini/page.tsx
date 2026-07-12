'use client'

import { useState } from 'react'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import {
  fetchGeminiSummary,
  fetchGeminiMetrics,
  fetchGeminiCalls,
  fetchGeminiModels,
  type GeminiCallRow,
  type GeminiBucket,
} from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return n.toLocaleString('en-IN')
}

function fmtInr(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return `\u20B9${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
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

const OUTCOME_COLOR: Record<string, string> = {
  success:       'bg-emerald-500',
  rate_limit:    'bg-amber-500',
  transient:     'bg-orange-500',
  non_retryable: 'bg-red-500',
  unknown:       'bg-slate-400',
}

const OUTCOME_TEXT: Record<string, string> = {
  success:       'text-emerald-700 bg-emerald-50 border-emerald-200',
  rate_limit:    'text-amber-700 bg-amber-50 border-amber-200',
  transient:     'text-orange-700 bg-orange-50 border-orange-200',
  non_retryable: 'text-red-700 bg-red-50 border-red-200',
  unknown:       'text-slate-600 bg-slate-50 border-slate-200',
}

// ---------------------------------------------------------------------------
// headline cards
// ---------------------------------------------------------------------------

function Card({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
      <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">{label}</div>
      <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)] leading-tight">{value}</div>
      {sub && <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">{sub}</div>}
    </div>
  )
}

function SummaryCards() {
  const q = useQuery({
    queryKey: ['gemini', 'summary'],
    queryFn: () => fetchGeminiSummary(),
    refetchInterval: 30_000,
  })
  const s = q.data

  const retryPct = s ? `${(s.retry_rate * 100).toFixed(1)}%` : '—'

  return (
    <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
      <Card label="Calls · today" value={fmtInt(s?.total_calls)} sub={s ? `${fmtInt(s.distinct_calls)} logical` : undefined} />
      <Card label="Tokens · today" value={fmtInt(s?.total_tokens)} sub={s ? `${fmtInt(s.prompt_tokens)} in / ${fmtInt(s.output_tokens)} out` : undefined} />
      <Card label="Est. cost · today" value={fmtInr(s?.est_cost_inr)} sub="indicative" />
      <Card label="Retry rate" value={retryPct} sub={s ? `${fmtInt(s.retry_count)} retries` : undefined} />
      <Card label="Latency p95" value={fmtMs(s?.latency_p95)} sub={s ? `p50 ${fmtMs(s.latency_p50)} · p99 ${fmtMs(s.latency_p99)}` : undefined} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// time-series bar chart (lightweight inline, stacked by outcome)
// ---------------------------------------------------------------------------

function CallsChart({ hours, bucketMinutes }: { hours: number; bucketMinutes: number }) {
  const q = useQuery({
    queryKey: ['gemini', 'metrics', hours, bucketMinutes],
    queryFn: () => fetchGeminiMetrics({ hours, bucket_minutes: bucketMinutes }),
    refetchInterval: 30_000,
  })
  const series: GeminiBucket[] = q.data?.series ?? []
  const maxCalls = Math.max(1, ...series.map((b) => b.calls))
  const totalCalls = q.data?.total_calls ?? 0

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">
          Calls over time · last {hours}h
        </span>
        <div className="flex items-center gap-3 text-[11px] text-[var(--color-text-muted)]">
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-emerald-500" />success</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-amber-500" />rate limit</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-orange-500" />transient</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-red-500" />error</span>
        </div>
      </div>

      {totalCalls === 0 ? (
        <div className="h-[140px] flex items-center justify-center text-sm text-[var(--color-text-muted)]">
          No Gemini calls in this window yet.
        </div>
      ) : (
        <div className="flex items-end gap-[2px] h-[140px]">
          {series.map((b) => {
            const h = (b.calls / maxCalls) * 100
            const segs = [
              { n: b.success, c: 'bg-emerald-500' },
              { n: b.rate_limit, c: 'bg-amber-500' },
              { n: b.transient, c: 'bg-orange-500' },
              { n: b.non_retryable, c: 'bg-red-500' },
            ].filter((s) => s.n > 0)
            return (
              <div
                key={b.bucket_start}
                className="flex-1 flex flex-col justify-end group relative"
                title={`${new Date(b.bucket_start).toLocaleString()}\n${b.calls} calls · ${fmtInr(b.cost_inr)}\np95 ${fmtMs(b.latency_p95)}`}
              >
                <div className="w-full rounded-t-sm overflow-hidden flex flex-col-reverse" style={{ height: `${h}%`, minHeight: b.calls > 0 ? 2 : 0 }}>
                  {segs.map((s, i) => (
                    <div key={i} className={s.c} style={{ flexGrow: s.n }} />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// per-model + outcome rollups + rate table
// ---------------------------------------------------------------------------

function Rollups({ hours }: { hours: number }) {
  const metrics = useQuery({
    queryKey: ['gemini', 'metrics', hours, 'rollup'],
    queryFn: () => fetchGeminiMetrics({ hours, bucket_minutes: 60 }),
    refetchInterval: 60_000,
  })
  const summary = useQuery({
    queryKey: ['gemini', 'summary', 'ratetable'],
    queryFn: () => fetchGeminiSummary(),
    refetchInterval: 300_000,
  })

  const byModel = metrics.data?.by_model ?? []
  const byOutcome = Object.entries(metrics.data?.by_outcome ?? {}).sort((a, b) => b[1] - a[1])
  const rateTable = summary.data?.rate_table ?? []

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
      {/* By model */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By model · last {hours}h</div>
        <div className="space-y-1.5">
          {byModel.length === 0 && <span className="text-[12px] text-[var(--color-text-muted)]">No calls yet.</span>}
          {byModel.map((m) => (
            <div key={m.model} className="text-[12px]">
              <div className="flex items-center justify-between">
                <span className="text-[var(--color-text-body)] truncate mr-2">{m.model}</span>
                <span className="font-medium text-[var(--color-text-muted)] whitespace-nowrap">{fmtInt(m.calls)} · {fmtInr(m.cost_inr)}</span>
              </div>
              <div className="text-[10px] text-[var(--color-text-muted)]">
                {fmtInt(m.prompt_tokens)} in / {fmtInt(m.output_tokens)} out
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* By outcome */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By outcome · last {hours}h</div>
        <div className="space-y-1.5">
          {byOutcome.length === 0 && <span className="text-[12px] text-[var(--color-text-muted)]">No calls yet.</span>}
          {byOutcome.map(([outcome, n]) => (
            <div key={outcome} className="flex items-center justify-between text-[12px]">
              <span className="inline-flex items-center gap-1.5">
                <span className={cn('w-2 h-2 rounded-full', OUTCOME_COLOR[outcome] ?? OUTCOME_COLOR.unknown)} />
                <span className="text-[var(--color-text-body)]">{outcome.replace(/_/g, ' ')}</span>
              </span>
              <span className="font-medium text-[var(--color-text-muted)]">{fmtInt(n)}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Rate table */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">Rate table (₹/1M tokens)</div>
        <div className="space-y-1.5">
          {rateTable.map((r) => (
            <div key={r.model} className="text-[12px]">
              <div className="text-[var(--color-text-body)] truncate">{r.model}</div>
              <div className="text-[10px] text-[var(--color-text-muted)]">
                {r.flat_inr_per_query !== undefined
                  ? `${fmtInr(r.flat_inr_per_query)} flat / query`
                  : `${fmtInr(r.input_inr_per_1m)} in · ${fmtInr(r.output_inr_per_1m)} out`}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// raw call log
// ---------------------------------------------------------------------------

function CallLog() {
  const [outcome, setOutcome] = useState('')
  const [model, setModel] = useState('')

  const modelsQ = useQuery({ queryKey: ['gemini', 'models'], queryFn: fetchGeminiModels })
  const models = modelsQ.data?.models ?? []

  const q = useInfiniteQuery({
    queryKey: ['gemini', 'calls', outcome, model],
    queryFn: ({ pageParam }) =>
      fetchGeminiCalls({
        outcome: outcome || undefined,
        model: model || undefined,
        before: pageParam,
        limit: 100,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: 30_000,
  })

  const rows: GeminiCallRow[] = q.data?.pages.flatMap((p) => p.calls) ?? []

  const selectCls =
    'h-8 px-2 rounded-lg border border-[var(--color-border)] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30'

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--color-border)]">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">Call log</span>
        <div className="flex items-center gap-2">
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)} className={selectCls}>
            <option value="">All outcomes</option>
            <option value="success">Success</option>
            <option value="rate_limit">Rate limit</option>
            <option value="transient">Transient</option>
            <option value="non_retryable">Non-retryable</option>
          </select>
          <select value={model} onChange={(e) => setModel(e.target.value)} className={selectCls}>
            <option value="">All models</option>
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
      </div>

      {q.isLoading && <div className="px-4 py-8 text-center text-[var(--color-text-muted)]">Loading…</div>}
      {!q.isLoading && rows.length === 0 && (
        <div className="px-4 py-10 text-center text-[var(--color-text-muted)]">
          No Gemini calls logged yet. Calls appear here as soon as an extraction, enrichment, or embedding run fires.
        </div>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-left text-[var(--color-text-muted)] border-b border-[var(--color-border)]/60">
                <th className="px-4 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Label</th>
                <th className="px-3 py-2 font-medium">Model</th>
                <th className="px-3 py-2 font-medium">Outcome</th>
                <th className="px-3 py-2 font-medium text-right">Attempt</th>
                <th className="px-3 py-2 font-medium text-right">Latency</th>
                <th className="px-3 py-2 font-medium text-right">Tokens</th>
                <th className="px-4 py-2 font-medium text-right">Est. ₹</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.call_log_id} className={cn('border-b border-[var(--color-border)]/50', i % 2 === 1 && 'bg-[#FCFDFF]')}>
                  <td className="px-4 py-2 whitespace-nowrap text-[var(--color-text-muted)]" title={r.called_at}>{timeAgo(r.called_at)}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-[var(--color-text-body)]">{r.label ?? '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-[var(--color-text-body)]">{r.model ?? '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className={cn('inline-block px-1.5 py-0.5 rounded border text-[11px]', OUTCOME_TEXT[r.outcome] ?? OUTCOME_TEXT.unknown)}>
                      {r.outcome.replace(/_/g, ' ')}
                    </span>
                    {r.error_code ? <span className="ml-1 text-[10px] text-[var(--color-text-muted)]">{r.error_code}</span> : null}
                  </td>
                  <td className="px-3 py-2 text-right text-[var(--color-text-muted)]">{r.attempt_number}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap text-[var(--color-text-body)]">{fmtMs(r.latency_ms)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap text-[var(--color-text-muted)]">
                    {r.prompt_tokens || r.output_tokens
                      ? `${fmtInt(r.prompt_tokens ?? 0)}/${fmtInt(r.output_tokens ?? 0)}`
                      : '—'}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap text-[var(--color-text-body)]">{fmtInr(r.est_cost_inr)}</td>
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
  )
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

const WINDOWS = [
  { hours: 6, bucket: 30, label: '6h' },
  { hours: 24, bucket: 60, label: '24h' },
  { hours: 72, bucket: 180, label: '3d' },
  { hours: 168, bucket: 360, label: '7d' },
] as const

export default function GeminiUsageDashboard() {
  const [winIdx, setWinIdx] = useState(1) // default 24h
  const win = WINDOWS[winIdx]

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Gemini Usage</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
            Token spend, cost, latency and rate-limit health across every Gemini call. Field Marshal view.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-white p-0.5">
          {WINDOWS.map((w, i) => (
            <button
              key={w.label}
              onClick={() => setWinIdx(i)}
              className={cn(
                'px-2.5 py-1 rounded-md text-[12px] transition-colors',
                i === winIdx
                  ? 'bg-[var(--lp-blue-deep)] text-white font-medium'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)]',
              )}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      <SummaryCards />
      <CallsChart hours={win.hours} bucketMinutes={win.bucket} />
      <Rollups hours={win.hours} />
      <CallLog />

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Auto-refreshes every 30s. ₹ figures are indicative estimates from the editable rate table, not billing-grade.
        Headline cards cover today (UTC); charts and rollups cover the selected window.
      </p>
    </div>
  )
}
