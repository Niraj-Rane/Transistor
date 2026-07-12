'use client'

import { useQuery } from '@tanstack/react-query'
import { fetchYoutubeKeys, type YoutubeKeyState, type YoutubeSpendDay } from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return n.toLocaleString('en-IN')
}

function resetCountdown(iso: string | null): string {
  if (!iso) return 'usable'
  const until = new Date(iso).getTime()
  if (Number.isNaN(until)) return '—'
  const secs = Math.floor((until - Date.now()) / 1000)
  if (secs <= 0) return 'resetting…'
  const hrs = Math.floor(secs / 3600)
  const mins = Math.floor((secs % 3600) / 60)
  if (hrs > 0) return `resets in ${hrs}h ${mins}m`
  return `resets in ${mins}m`
}

function KeyCard({ k }: { k: YoutubeKeyState }) {
  return (
    <div className={cn(
      'rounded-xl border bg-white p-4',
      k.usable ? 'border-emerald-200' : 'border-amber-200',
    )}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">Key slot {k.slot}</span>
        <span className={cn(
          'inline-flex items-center gap-1.5 text-[11px] px-1.5 py-0.5 rounded border',
          k.usable ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : 'text-amber-700 bg-amber-50 border-amber-200',
        )}>
          <span className={cn('w-2 h-2 rounded-full', k.usable ? 'bg-emerald-500' : 'bg-amber-500')} />
          {k.usable ? 'usable' : 'exhausted'}
        </span>
      </div>
      <div className="lp-serif-bold text-lg text-[var(--color-text-primary)] tracking-wider">{k.key_suffix}</div>
      <div className="text-[11px] text-[var(--color-text-muted)] mt-1">
        {k.usable ? 'Available for search.list calls' : resetCountdown(k.exhausted_until)}
      </div>
    </div>
  )
}

function Sparkline({ data }: { data: YoutubeSpendDay[] }) {
  const max = Math.max(1, ...data.map((d) => d.units))
  if (data.length === 0) {
    return <div className="h-[80px] flex items-center justify-center text-sm text-[var(--color-text-muted)]">No searches in this window.</div>
  }
  return (
    <div className="flex items-end gap-1.5 h-[80px]">
      {data.map((d) => (
        <div key={d.date} className="flex-1 flex flex-col justify-end group relative" title={`${d.date}\n${fmtInt(d.units)} units · ${d.searches} searches`}>
          <div
            className="w-full rounded-t-sm bg-[var(--lp-blue-deep)]/70"
            style={{ height: `${(d.units / max) * 100}%`, minHeight: d.units > 0 ? 3 : 0 }}
          />
          <span className="text-[9px] text-[var(--color-text-muted)] text-center mt-1 truncate">{d.date.slice(5)}</span>
        </div>
      ))}
    </div>
  )
}

export default function YoutubeKeysDashboard() {
  const q = useQuery({
    queryKey: ['youtube-keys'],
    queryFn: () => fetchYoutubeKeys(7),
    refetchInterval: 30_000,
  })
  const d = q.data
  const keys = d?.keys ?? []
  const spend = d?.spend

  const poolUsedPct = spend && d && d.pool_daily_units > 0
    ? Math.min(100, (spend.today_units / d.pool_daily_units) * 100)
    : 0

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="mb-4">
        <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">YouTube Data API Keys</h1>
        <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
          Key-pool rotation state and estimated daily unit spend. Field Marshal view.
        </p>
      </div>

      {/* Pool summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Keys</div>
          <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{d?.usable_keys ?? '—'}/{d?.total_keys ?? '—'}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">usable / total</div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Pool budget · today</div>
          <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{fmtInt(d?.pool_daily_units)}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">units ({fmtInt(spend?.daily_units_per_key)}/key)</div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Est. spent · today</div>
          <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{fmtInt(spend?.today_units)}</div>
          <div className="mt-1.5 h-1.5 rounded-full bg-[var(--color-border)] overflow-hidden">
            <div className={cn('h-full rounded-full', poolUsedPct > 80 ? 'bg-red-500' : poolUsedPct > 50 ? 'bg-amber-500' : 'bg-emerald-500')} style={{ width: `${poolUsedPct}%` }} />
          </div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Searches · {spend?.days ?? 7}d</div>
          <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{fmtInt(spend?.searches_total)}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">{fmtInt(spend?.window_units)} units est.</div>
        </div>
      </div>

      {/* Per-key cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
        {q.isLoading && <div className="col-span-full px-4 py-6 text-center text-[var(--color-text-muted)]">Loading…</div>}
        {!q.isLoading && keys.length === 0 && (
          <div className="col-span-full rounded-xl border border-[var(--color-border)] bg-white px-4 py-6 text-center text-[var(--color-text-muted)]">
            No YouTube Data API keys configured. Add YOUTUBE_DATA_API_KEY (and _2, _3, …) to the backend .env.
          </div>
        )}
        {keys.map((k) => <KeyCard key={k.slot} k={k} />)}
      </div>

      {/* Spend sparkline */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-4">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-3">
          Estimated unit spend · last {spend?.days ?? 7} days
        </div>
        <Sparkline data={spend?.per_day ?? []} />
      </div>

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Auto-refreshes every 30s. {spend?.est_note}
      </p>
    </div>
  )
}
