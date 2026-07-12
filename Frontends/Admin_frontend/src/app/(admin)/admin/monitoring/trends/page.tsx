'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchTrends, type TrendDay } from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return n.toLocaleString('en-IN')
}
function fmtInr(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return `\u20B9${n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`
}
function shortDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z')
  if (Number.isNaN(d.getTime())) return iso.slice(5)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
}

// ---------------------------------------------------------------------------
// headline totals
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

// ---------------------------------------------------------------------------
// stacked bar chart — commits + runs (completed/failed) per day
// ---------------------------------------------------------------------------

function BarChart({
  title,
  series,
  bars,
  legend,
}: {
  title: string
  series: TrendDay[]
  bars: (d: TrendDay) => { n: number; c: string }[]
  legend: { c: string; label: string }[]
}) {
  const totals = series.map((d) => bars(d).reduce((s, b) => s + b.n, 0))
  const max = Math.max(1, ...totals)
  const hasData = totals.some((t) => t > 0)

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">{title}</span>
        <div className="flex items-center gap-3 text-[11px] text-[var(--color-text-muted)]">
          {legend.map((l) => (
            <span key={l.label} className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: l.c }} />
              {l.label}
            </span>
          ))}
        </div>
      </div>

      {!hasData ? (
        <div className="h-[160px] flex items-center justify-center text-sm text-[var(--color-text-muted)]">
          No data in this window yet.
        </div>
      ) : (
        <div className="flex items-end gap-[3px] h-[160px]">
          {series.map((d) => {
            const segs = bars(d).filter((b) => b.n > 0)
            const total = segs.reduce((s, b) => s + b.n, 0)
            const h = (total / max) * 100
            return (
              <div
                key={d.date}
                className="flex-1 flex flex-col justify-end group relative min-w-0"
                title={`${d.date}\n${legend.map((l, i) => `${l.label}: ${bars(d)[i]?.n ?? 0}`).join('\n')}`}
              >
                <div className="w-full rounded-t-sm overflow-hidden flex flex-col-reverse" style={{ height: `${h}%`, minHeight: total > 0 ? 2 : 0 }}>
                  {segs.map((s, i) => (
                    <div key={i} style={{ flexGrow: s.n, backgroundColor: s.c }} />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {hasData && (
        <div className="flex justify-between text-[9px] text-[var(--color-text-muted)] mt-1.5">
          <span>{shortDate(series[0]?.date ?? '')}</span>
          <span>{shortDate(series[Math.floor(series.length / 2)]?.date ?? '')}</span>
          <span>{shortDate(series[series.length - 1]?.date ?? '')}</span>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// line chart — single-series (cost, or success rate) as an inline SVG polyline
// ---------------------------------------------------------------------------

function LineChart({
  title,
  series,
  value,
  fmt,
  color,
  yMax,
}: {
  title: string
  series: TrendDay[]
  value: (d: TrendDay) => number | null
  fmt: (n: number) => string
  color: string
  yMax?: number
}) {
  const pts = series.map((d) => value(d))
  const nums = pts.filter((v): v is number => v !== null && !Number.isNaN(v))
  const hasData = nums.length > 0
  const max = yMax ?? Math.max(1, ...nums)
  const W = 600
  const H = 140
  const pad = 4

  const coords = series.map((d, i) => {
    const v = value(d)
    const x = series.length > 1 ? (i / (series.length - 1)) * (W - pad * 2) + pad : W / 2
    const y = v === null ? null : H - pad - (Math.min(v, max) / max) * (H - pad * 2)
    return { x, y }
  })
  const path = coords
    .filter((c) => c.y !== null)
    .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${(c.y as number).toFixed(1)}`)
    .join(' ')

  const peak = hasData ? Math.max(...nums) : 0

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">{title}</span>
        {hasData && <span className="text-[11px] text-[var(--color-text-muted)]">peak {fmt(peak)}</span>}
      </div>
      {!hasData ? (
        <div className="h-[140px] flex items-center justify-center text-sm text-[var(--color-text-muted)]">
          No data in this window yet.
        </div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[140px]" preserveAspectRatio="none">
          <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} stroke="var(--color-border)" strokeWidth="1" />
          <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {coords.map((c, i) =>
            c.y === null ? null : <circle key={i} cx={c.x} cy={c.y} r="2" fill={color} />,
          )}
        </svg>
      )}
      {hasData && (
        <div className="flex justify-between text-[9px] text-[var(--color-text-muted)] mt-1.5">
          <span>{shortDate(series[0]?.date ?? '')}</span>
          <span>{shortDate(series[series.length - 1]?.date ?? '')}</span>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

const WINDOWS = [
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
  { days: 90, label: '90d' },
] as const

export default function TrendsDashboard() {
  const [winIdx, setWinIdx] = useState(1) // default 30d
  const win = WINDOWS[winIdx]

  const q = useQuery({
    queryKey: ['monitoring', 'trends', win.days],
    queryFn: () => fetchTrends(win.days),
    refetchInterval: 5 * 60_000,
  })

  const series = q.data?.series ?? []
  const totals = q.data?.totals

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Trends</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
            Throughput and cost over time — commits, pipeline runs, Gemini spend, and extraction success.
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

      {/* Totals */}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
        <Card label={`Commits · ${win.days}d`} value={fmtInt(totals?.commits)} sub="phones committed" />
        <Card label={`Pipeline runs · ${win.days}d`} value={fmtInt(totals?.runs)} sub="all run types" />
        <Card label={`Gemini cost · ${win.days}d`} value={fmtInr(totals?.gemini_cost_inr)} sub="indicative estimate" />
      </div>

      {q.isLoading ? (
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-10 text-center text-[var(--color-text-muted)]">
          Loading trends…
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <BarChart
            title={`Commits per day · ${win.days}d`}
            series={series}
            bars={(d) => [{ n: d.commits, c: '#10b981' }]}
            legend={[{ c: '#10b981', label: 'commits' }]}
          />
          <BarChart
            title={`Pipeline runs per day · ${win.days}d`}
            series={series}
            bars={(d) => [
              { n: d.runs_completed, c: '#10b981' },
              { n: d.runs_failed, c: '#ef4444' },
              { n: d.runs_other, c: '#94a3b8' },
            ]}
            legend={[
              { c: '#10b981', label: 'completed' },
              { c: '#ef4444', label: 'failed' },
              { c: '#94a3b8', label: 'other' },
            ]}
          />
          <LineChart
            title={`Gemini cost per day (₹) · ${win.days}d`}
            series={series}
            value={(d) => d.gemini_cost_inr}
            fmt={fmtInr}
            color="#0ea5e9"
          />
          <LineChart
            title={`Extraction success rate · ${win.days}d`}
            series={series}
            value={(d) => (d.extraction_success_rate === null ? null : d.extraction_success_rate * 100)}
            fmt={(n) => `${n.toFixed(0)}%`}
            color="#7c3aed"
            yMax={100}
          />
        </div>
      )}

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Refreshes every 5 min. Daily buckets are UTC. Cost is an indicative estimate from the Gemini rate table; extraction
        success combines Run A + Run B completions vs failures.
      </p>
    </div>
  )
}
