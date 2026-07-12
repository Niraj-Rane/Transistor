'use client'

import { useQuery } from '@tanstack/react-query'
import { fetchSystemHealth, type HealthSubsystem, type RequestMetrics } from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const STATUS_STYLE: Record<string, { dot: string; text: string; label: string }> = {
  ok:      { dot: 'bg-emerald-500', text: 'text-emerald-700', label: 'Operational' },
  warn:    { dot: 'bg-amber-500',   text: 'text-amber-700',   label: 'Degraded' },
  down:    { dot: 'bg-red-500',     text: 'text-red-700',     label: 'Down' },
  unknown: { dot: 'bg-slate-400',   text: 'text-slate-600',   label: 'Unknown' },
}

const SUBSYSTEM_LABEL: Record<string, string> = {
  admin_backend:    'Admin backend',
  admin_db:         'Admin DB (Postgres)',
  redis:            'Redis (Upstash)',
  embedding_worker: 'Embedding worker',
  alert_evaluator:  'Alert evaluator',
  user_backend:     'User backend',
  user_db:          'User DB probe',
}

function fmtMs(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  if (n >= 1000) return `${(n / 1000).toFixed(2)}s`
  return `${n}ms`
}
function fmtPct(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return `${(n * 100).toFixed(1)}%`
}
function fmtUptime(secs: number | undefined): string {
  if (!secs) return '—'
  const d = Math.floor(secs / 86400)
  const h = Math.floor((secs % 86400) / 3600)
  const m = Math.floor((secs % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

// ---------------------------------------------------------------------------
// subsystem card
// ---------------------------------------------------------------------------

function SubsystemCard({ s }: { s: HealthSubsystem }) {
  const style = STATUS_STYLE[s.status] ?? STATUS_STYLE.unknown
  const label = SUBSYSTEM_LABEL[s.name] ?? s.name
  const note = s.detail || s.error || (s.worker_id ? `worker ${s.worker_id}` : undefined)

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={cn('relative flex h-2.5 w-2.5 flex-shrink-0')}>
              {s.status === 'ok' && <span className={cn('animate-ping absolute inline-flex h-full w-full rounded-full opacity-50', style.dot)} />}
              <span className={cn('relative inline-flex rounded-full h-2.5 w-2.5', style.dot)} />
            </span>
            <span className="text-sm font-medium text-[var(--color-text-primary)] truncate">{label}</span>
          </div>
          {note && <div className="text-[11px] text-[var(--color-text-muted)] mt-1 break-words">{note}</div>}
        </div>
        <div className="text-right flex-shrink-0">
          <div className={cn('text-[11px] font-semibold uppercase tracking-wide', style.text)}>{style.label}</div>
          {s.latency_ms != null && <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">{fmtMs(s.latency_ms)}</div>}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// request-metrics panel
// ---------------------------------------------------------------------------

function MetricsPanel({ title, m }: { title: string; m: RequestMetrics | undefined }) {
  if (!m) return null
  const classes = m.status_classes ?? {}
  const total = Object.values(classes).reduce((s, n) => s + n, 0)
  const bars = [
    { label: '2xx', n: classes['2xx'] ?? 0, c: '#10b981' },
    { label: '3xx', n: classes['3xx'] ?? 0, c: '#0ea5e9' },
    { label: '4xx', n: classes['4xx'] ?? 0, c: '#f59e0b' },
    { label: '5xx', n: classes['5xx'] ?? 0, c: '#ef4444' },
  ].filter((b) => b.n > 0)

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">{title}</span>
        <span className="text-[11px] text-[var(--color-text-muted)]">{m.sample_count} reqs · {m.requests_per_min}/min</span>
      </div>

      {total === 0 ? (
        <p className="text-[12px] text-[var(--color-text-muted)] py-2">No requests recorded in this window yet.</p>
      ) : (
        <>
          <div className="flex h-2.5 rounded-full overflow-hidden mb-2">
            {bars.map((b) => <div key={b.label} style={{ width: `${(b.n / total) * 100}%`, backgroundColor: b.c }} title={`${b.label}: ${b.n}`} />)}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 mb-3">
            {bars.map((b) => (
              <span key={b.label} className="inline-flex items-center gap-1 text-[11px] text-[var(--color-text-body)]">
                <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: b.c }} />{b.label} <span className="text-[var(--color-text-muted)]">{b.n}</span>
              </span>
            ))}
          </div>
        </>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <Metric label="Error rate" value={fmtPct(m.error_rate_total)} tone={m.error_rate_total > 0.05 ? 'bad' : 'ok'} />
        <Metric label="5xx rate" value={fmtPct(m.error_rate_5xx)} tone={m.error_rate_5xx > 0 ? 'bad' : 'ok'} />
        <Metric label="Latency p95" value={fmtMs(m.latency_ms?.p95)} />
        <Metric label="Latency p99" value={fmtMs(m.latency_ms?.p99)} />
      </div>
    </div>
  )
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'bad' }) {
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[#FCFDFF] px-2.5 py-2">
      <div className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">{label}</div>
      <div className={cn('text-sm font-semibold mt-0.5', tone === 'bad' ? 'text-red-700' : 'text-[var(--color-text-primary)]')}>{value}</div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

export default function SystemHealthDashboard() {
  const q = useQuery({
    queryKey: ['monitoring', 'health'],
    queryFn: () => fetchSystemHealth(),
    refetchInterval: 15_000,
  })

  const h = q.data
  const overall = h?.overall ?? 'unknown'
  const overallStyle = STATUS_STYLE[overall] ?? STATUS_STYLE.unknown
  const adminUptime = h?.request_metrics?.window?.uptime_seconds

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">System Health</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
            Live status across both backends, the database, Redis, and background workers.
          </p>
        </div>
        <div className="text-right">
          <div className="flex items-center gap-2 justify-end">
            <span className={cn('relative flex h-3 w-3')}>
              {overall === 'ok' && <span className={cn('animate-ping absolute inline-flex h-full w-full rounded-full opacity-50', overallStyle.dot)} />}
              <span className={cn('relative inline-flex rounded-full h-3 w-3', overallStyle.dot)} />
            </span>
            <span className={cn('text-sm font-semibold', overallStyle.text)}>{overallStyle.label}</span>
          </div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
            admin uptime {fmtUptime(adminUptime)}
          </div>
        </div>
      </div>

      {q.isLoading ? (
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-10 text-center text-[var(--color-text-muted)]">Checking systems…</div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
            {(h?.subsystems ?? []).map((s) => <SubsystemCard key={s.name} s={s} />)}
          </div>

          <div className="grid grid-cols-1 gap-3">
            <MetricsPanel title="Admin API · last 5 min" m={h?.request_metrics?.last_5min} />
            <MetricsPanel title="Admin API · full window" m={h?.request_metrics?.window} />
          </div>
        </>
      )}

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Refreshes every 15s. Error-rate and latency reflect the admin backend's in-process request window (per worker);
        the user backend is probed over HTTP. A subsystem that can't be reached shows as Down rather than breaking this page.
      </p>
    </div>
  )
}
