'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchTraffic, type TrafficDay } from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return n.toLocaleString('en-IN')
}
function shortDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z')
  if (Number.isNaN(d.getTime())) return iso.slice(5)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
}

const DEVICE_COLOR: Record<string, string> = {
  mobile:  '#0ea5e9',
  desktop: '#7c3aed',
  tablet:  '#10b981',
  bot:     '#94a3b8',
  unknown: '#cbd5e1',
}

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
// per-day dual bar (page views + unique visitors overlaid)
// ---------------------------------------------------------------------------

function TrafficChart({ series }: { series: TrafficDay[] }) {
  const maxViews = Math.max(1, ...series.map((d) => d.page_views))
  const hasData = series.some((d) => d.page_views > 0)

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">Traffic over time</span>
        <div className="flex items-center gap-3 text-[11px] text-[var(--color-text-muted)]">
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-[#0ea5e9]" />page views</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-[#7c3aed]" />unique visitors</span>
        </div>
      </div>
      {!hasData ? (
        <div className="h-[160px] flex items-center justify-center text-sm text-[var(--color-text-muted)]">
          No traffic recorded yet. Views appear here once the frontend beacon is live and visitors arrive.
        </div>
      ) : (
        <>
          <div className="flex items-end gap-[3px] h-[160px]">
            {series.map((d) => (
              <div key={d.date} className="flex-1 flex items-end justify-center gap-[1px] group relative min-w-0"
                   title={`${d.date}\n${d.page_views} views · ${d.unique_visitors} visitors`}>
                <div className="w-full bg-[#0ea5e9] rounded-t-sm" style={{ height: `${(d.page_views / maxViews) * 100}%`, minHeight: d.page_views > 0 ? 2 : 0 }} />
                <div className="w-full bg-[#7c3aed] rounded-t-sm" style={{ height: `${(d.unique_visitors / maxViews) * 100}%`, minHeight: d.unique_visitors > 0 ? 2 : 0 }} />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[9px] text-[var(--color-text-muted)] mt-1.5">
            <span>{shortDate(series[0]?.date ?? '')}</span>
            <span>{shortDate(series[Math.floor(series.length / 2)]?.date ?? '')}</span>
            <span>{shortDate(series[series.length - 1]?.date ?? '')}</span>
          </div>
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// top-N list (pages / referrers)
// ---------------------------------------------------------------------------

function TopList({
  title,
  rows,
  labelKey,
  emptyHint,
}: {
  title: string
  rows: { views: number; [k: string]: string | number }[]
  labelKey: string
  emptyHint: string
}) {
  const max = Math.max(1, ...rows.map((r) => r.views))
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
      <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">{title}</div>
      {rows.length === 0 ? (
        <p className="text-[12px] text-[var(--color-text-muted)]">{emptyHint}</p>
      ) : (
        <div className="space-y-1.5">
          {rows.map((r, i) => (
            <div key={i} className="relative">
              <div className="flex items-center justify-between text-[12px] relative z-10 px-1.5 py-0.5">
                <span className="text-[var(--color-text-body)] truncate mr-2">{String(r[labelKey] || '—')}</span>
                <span className="font-medium text-[var(--color-text-muted)] whitespace-nowrap">{fmtInt(r.views)}</span>
              </div>
              <div className="absolute inset-y-0 left-0 rounded bg-[var(--lp-blue-soft)]/50" style={{ width: `${(r.views / max) * 100}%` }} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// device split (horizontal stacked bar)
// ---------------------------------------------------------------------------

function DeviceSplit({ by }: { by: Record<string, number> }) {
  const entries = Object.entries(by).filter(([, n]) => n > 0)
  const total = entries.reduce((s, [, n]) => s + n, 0)
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
      <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By device (incl. bots)</div>
      {total === 0 ? (
        <p className="text-[12px] text-[var(--color-text-muted)]">No data yet.</p>
      ) : (
        <>
          <div className="flex h-3 rounded-full overflow-hidden mb-2">
            {entries.map(([dev, n]) => (
              <div key={dev} style={{ width: `${(n / total) * 100}%`, backgroundColor: DEVICE_COLOR[dev] ?? '#cbd5e1' }} title={`${dev}: ${n}`} />
            ))}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {entries.map(([dev, n]) => (
              <span key={dev} className="inline-flex items-center gap-1 text-[11px] text-[var(--color-text-body)]">
                <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: DEVICE_COLOR[dev] ?? '#cbd5e1' }} />
                {dev} <span className="text-[var(--color-text-muted)]">{fmtInt(n)}</span>
              </span>
            ))}
          </div>
        </>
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

export default function TrafficDashboard() {
  const [winIdx, setWinIdx] = useState(1)
  const win = WINDOWS[winIdx]

  const q = useQuery({
    queryKey: ['monitoring', 'traffic', win.days],
    queryFn: () => fetchTraffic(win.days),
    refetchInterval: 60_000,
  })

  const t = q.data
  const totals = t?.totals

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Website Traffic</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
            Self-hosted page-view analytics — all data stays in your database. Bots are excluded from human metrics. Field Marshal view.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-white p-0.5">
          {WINDOWS.map((w, i) => (
            <button key={w.label} onClick={() => setWinIdx(i)}
              className={cn('px-2.5 py-1 rounded-md text-[12px] transition-colors',
                i === winIdx ? 'bg-[var(--lp-blue-deep)] text-white font-medium' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)]')}>
              {w.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <Card label={`Page views · ${win.days}d`} value={fmtInt(totals?.page_views)} sub={totals ? `${fmtInt(totals.bot_views)} bot hits excluded` : undefined} />
        <Card label="Unique visitors" value={fmtInt(totals?.unique_visitors)} sub={totals ? `${fmtInt(totals.sessions)} sessions` : undefined} />
        <Card label="Views / visitor" value={totals ? totals.avg_views_per_visitor.toFixed(1) : '—'} sub="engagement depth" />
        <Card label="Total incl. bots" value={fmtInt(totals?.all_views_incl_bots)} sub="raw hits" />
      </div>

      {q.isLoading ? (
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-10 text-center text-[var(--color-text-muted)]">Loading traffic…</div>
      ) : (
        <>
          <TrafficChart series={t?.per_day ?? []} />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
            <TopList title="Top pages" rows={t?.top_pages ?? []} labelKey="path" emptyHint="No page views yet." />
            <TopList title="Top referrers" rows={t?.top_referrers ?? []} labelKey="referrer_host" emptyHint="No referrers yet (direct traffic shows no referrer)." />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <DeviceSplit by={t?.by_device ?? {}} />
            <TopList title="Top countries" rows={(t?.by_country ?? []).map((c) => ({ country: c.country, views: c.views }))} labelKey="country" emptyHint="No country data (set a CDN geo header to populate)." />
          </div>
        </>
      )}

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Refreshes every 60s{t?._cache ? ` · served ${t._cache === 'hit' ? 'from cache' : t._cache === 'no_redis' ? 'live (no cache)' : 'freshly computed'}` : ''}.
        Traffic is captured first-party via a lightweight beacon — no third-party tracker, no cookies, no PII stored.
      </p>
    </div>
  )
}
