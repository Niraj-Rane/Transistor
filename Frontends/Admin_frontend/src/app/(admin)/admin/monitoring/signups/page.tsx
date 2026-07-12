'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchSignups, type SignupDay } from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return n.toLocaleString('en-IN')
}
function fmtPct(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return `${(n * 100).toFixed(0)}%`
}
function shortDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z')
  if (Number.isNaN(d.getTime())) return iso.slice(5)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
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
// signups-per-day bar chart
// ---------------------------------------------------------------------------

function SignupsChart({ series }: { series: SignupDay[] }) {
  const max = Math.max(1, ...series.map((d) => d.signups))
  const hasData = series.some((d) => d.signups > 0)
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4 mb-4">
      <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-3">Signups per day</div>
      {!hasData ? (
        <div className="h-[160px] flex items-center justify-center text-sm text-[var(--color-text-muted)]">
          No signups in this window yet. Registrations appear here as users create accounts.
        </div>
      ) : (
        <>
          <div className="flex items-end gap-[3px] h-[160px]">
            {series.map((d) => (
              <div key={d.date} className="flex-1 flex flex-col justify-end group relative min-w-0" title={`${d.date}\n${d.signups} signup(s)`}>
                <div className="w-full bg-emerald-500 rounded-t-sm" style={{ height: `${(d.signups / max) * 100}%`, minHeight: d.signups > 0 ? 2 : 0 }} />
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
// activation funnel (three descending bars)
// ---------------------------------------------------------------------------

function Funnel({
  signedUp,
  firstQuery,
  returning,
  activationRate,
  returnRate,
}: {
  signedUp: number
  firstQuery: number
  returning: number
  activationRate: number
  returnRate: number
}) {
  const max = Math.max(1, signedUp)
  const stages = [
    { label: 'Signed up', n: signedUp, pct: 1, color: 'bg-[var(--lp-blue-deep)]', note: 'registered accounts' },
    { label: 'Activated', n: firstQuery, pct: firstQuery / max, color: 'bg-[#0ea5e9]', note: `${fmtPct(activationRate)} of signups used the product` },
    { label: 'Returning', n: returning, pct: returning / max, color: 'bg-emerald-500', note: `${fmtPct(returnRate)} came back on a later day` },
  ]
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4">
      <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-3">Activation funnel (all-time)</div>
      <div className="space-y-3">
        {stages.map((s) => (
          <div key={s.label}>
            <div className="flex items-center justify-between text-[12px] mb-1">
              <span className="font-medium text-[var(--color-text-primary)]">{s.label}</span>
              <span className="text-[var(--color-text-muted)]">{fmtInt(s.n)}</span>
            </div>
            <div className="h-6 rounded-md bg-[var(--color-bg-elevated)] overflow-hidden">
              <div className={cn('h-full rounded-md flex items-center', s.color)} style={{ width: `${Math.max(s.pct * 100, s.n > 0 ? 4 : 0)}%` }} />
            </div>
            <div className="text-[10px] text-[var(--color-text-muted)] mt-1">{s.note}</div>
          </div>
        ))}
      </div>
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

export default function SignupsDashboard() {
  const [winIdx, setWinIdx] = useState(1)
  const win = WINDOWS[winIdx]

  const q = useQuery({
    queryKey: ['monitoring', 'signups', win.days],
    queryFn: () => fetchSignups(win.days),
    refetchInterval: 60_000,
  })

  const s = q.data
  const totals = s?.totals
  const funnel = s?.funnel

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Signups</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
            New registrations over time and the activation funnel. Field Marshal view.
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
        <Card label={`Signups · ${win.days}d`} value={fmtInt(totals?.signups_in_window)} sub="new accounts" />
        <Card label="Registered (total)" value={fmtInt(totals?.registered)} sub="all-time" />
        <Card label="Anonymous visitors" value={fmtInt(totals?.anonymous)} sub="not signed up" />
        <Card label="Activation rate" value={fmtPct(funnel?.activation_rate)} sub="signup → used product" />
      </div>

      {q.isLoading ? (
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-10 text-center text-[var(--color-text-muted)]">Loading signups…</div>
      ) : (
        <>
          <SignupsChart series={s?.per_day ?? []} />
          <Funnel
            signedUp={funnel?.signed_up ?? 0}
            firstQuery={funnel?.first_query ?? 0}
            returning={funnel?.returning ?? 0}
            activationRate={funnel?.activation_rate ?? 0}
            returnRate={funnel?.return_rate ?? 0}
          />
        </>
      )}

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Refreshes every 60s{s?._cache ? ` · served ${s._cache === 'hit' ? 'from cache' : s._cache === 'no_redis' ? 'live (no cache)' : 'freshly computed'}` : ''}.
        A registered account has bound a login identity; anonymous visitors are counted separately. Activation and return are
        approximated from last-seen vs signup date until per-user event attribution (D5) lands.
      </p>
    </div>
  )
}
