'use client'

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  fetchAlertRules,
  fetchAlertEvents,
  evaluateAlerts,
  acknowledgeAlert,
  createAlertRule,
  patchAlertRule,
  deleteAlertRule,
  type AlertRule,
  type AlertEvent,
} from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

// ---------------------------------------------------------------------------
// metric metadata — label + unit hint, kept in sync with the backend
// _ALERT_METRICS set.
// ---------------------------------------------------------------------------

const METRIC_META: Record<string, { label: string; unit: string; hint: string }> = {
  gemini_cost_inr_today:  { label: 'Gemini cost today', unit: '₹',   hint: 'Estimated INR spend since midnight UTC' },
  gemini_retry_rate:      { label: 'Gemini retry rate', unit: 'ratio', hint: 'Fraction of calls that were retries (0–1)' },
  youtube_units_today:    { label: 'YouTube units today', unit: 'units', hint: 'Estimated Data API units spent today' },
  youtube_keys_exhausted: { label: 'YouTube keys exhausted', unit: 'keys', hint: 'Count of keys currently unusable' },
  proxy_failure_rate:     { label: 'Proxy failure rate', unit: 'ratio', hint: 'Transient proxy errors / attempts (0–1)' },
  runs_failed:            { label: 'Failed pipeline runs', unit: 'runs', hint: 'Runs with status=failed in the window' },
  run_stuck_minutes:      { label: 'Run stuck', unit: 'min', hint: 'Longest-running active run, in minutes' },
}

const COMPARATORS = [
  { value: 'gt', label: '>' },
  { value: 'gte', label: '≥' },
  { value: 'lt', label: '<' },
  { value: 'lte', label: '≤' },
]

const SEVERITIES = ['info', 'warning', 'critical'] as const

const SEVERITY_STYLE: Record<string, string> = {
  info:     'text-blue-700 bg-blue-50 border-blue-200',
  warning:  'text-amber-700 bg-amber-50 border-amber-200',
  critical: 'text-red-700 bg-red-50 border-red-200',
}

function comparatorLabel(c: string): string {
  return COMPARATORS.find((x) => x.value === c)?.label ?? c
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

// ---------------------------------------------------------------------------
// open events panel
// ---------------------------------------------------------------------------

function EventsPanel() {
  const qc = useQueryClient()
  const eventsQ = useQuery({
    queryKey: ['alerts', 'events', 'open'],
    queryFn: () => fetchAlertEvents('open', 50),
    refetchInterval: 20_000,
  })

  const evaluate = useMutation({
    mutationFn: () => evaluateAlerts(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['alerts', 'events'] })
      qc.invalidateQueries({ queryKey: ['alerts', 'bell'] })
    },
  })

  const ack = useMutation({
    mutationFn: (eventId: number) => acknowledgeAlert(eventId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['alerts', 'events'] })
      qc.invalidateQueries({ queryKey: ['alerts', 'bell'] })
    },
  })

  const events: AlertEvent[] = eventsQ.data?.events ?? []

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white mb-4">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-border)]">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">
          Open alerts{events.length ? ` · ${events.length}` : ''}
        </span>
        <button
          onClick={() => evaluate.mutate()}
          disabled={evaluate.isPending}
          className="text-[12px] px-2.5 py-1 rounded-lg border border-[var(--color-border)] text-[var(--lp-blue-deep)] hover:bg-[#F7F9FD] transition-colors disabled:opacity-50"
        >
          {evaluate.isPending ? 'Checking…' : 'Re-check now'}
        </button>
      </div>

      {events.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-[var(--color-text-muted)]">
          Nothing firing. All monitored metrics are within their thresholds.
        </div>
      ) : (
        <ul>
          {events.map((ev) => (
            <li key={ev.event_id} className="flex items-start gap-3 px-4 py-3 border-b border-[var(--color-border)]/60">
              <span className={cn('mt-0.5 inline-block px-1.5 py-0.5 rounded border text-[10px] uppercase flex-shrink-0', SEVERITY_STYLE[ev.severity] ?? SEVERITY_STYLE.warning)}>
                {ev.severity}
              </span>
              <div className="flex-1 min-w-0">
                <div className="text-sm text-[var(--color-text-body)]">{ev.message}</div>
                <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                  {METRIC_META[ev.metric]?.label ?? ev.metric} · fired {timeAgo(ev.fired_at)}
                </div>
              </div>
              <button
                onClick={() => ack.mutate(ev.event_id)}
                disabled={ack.isPending}
                className="text-[12px] px-2 py-1 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--color-bg-elevated)] transition-colors flex-shrink-0 disabled:opacity-50"
              >
                Acknowledge
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// rule row (inline edit of threshold + enable toggle + delete)
// ---------------------------------------------------------------------------

function RuleRow({ rule }: { rule: AlertRule }) {
  const qc = useQueryClient()
  const [threshold, setThreshold] = useState(String(rule.threshold))
  const meta = METRIC_META[rule.metric]

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['alerts', 'rules'] })
    qc.invalidateQueries({ queryKey: ['alerts', 'events'] })
  }

  const patch = useMutation({
    mutationFn: (body: Partial<AlertRule>) => patchAlertRule(rule.rule_id, body),
    onSuccess: invalidate,
  })
  const remove = useMutation({
    mutationFn: () => deleteAlertRule(rule.rule_id),
    onSuccess: invalidate,
  })

  const thresholdChanged = threshold !== String(rule.threshold)

  return (
    <tr className="border-b border-[var(--color-border)]/60">
      <td className="px-4 py-2.5">
        <div className="text-sm font-medium text-[var(--color-text-primary)]">{meta?.label ?? rule.metric}</div>
        <div className="text-[10px] text-[var(--color-text-muted)]">{meta?.hint}</div>
      </td>
      <td className="px-3 py-2.5 text-center text-[var(--color-text-body)]">{comparatorLabel(rule.comparator)}</td>
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <input
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            className="h-7 w-20 px-2 rounded-md border border-[var(--color-border)] bg-white text-[12px] text-right focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30"
          />
          <span className="text-[10px] text-[var(--color-text-muted)]">{meta?.unit}</span>
          {thresholdChanged && (
            <button
              onClick={() => patch.mutate({ threshold: Number(threshold) })}
              disabled={patch.isPending || Number.isNaN(Number(threshold))}
              className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--lp-blue-deep)] text-white disabled:opacity-50"
            >
              Save
            </button>
          )}
        </div>
      </td>
      <td className="px-3 py-2.5 text-[12px] text-[var(--color-text-muted)]">{rule.window_hours}h</td>
      <td className="px-3 py-2.5">
        <span className={cn('inline-block px-1.5 py-0.5 rounded border text-[10px] uppercase', SEVERITY_STYLE[rule.severity] ?? SEVERITY_STYLE.warning)}>
          {rule.severity}
        </span>
      </td>
      <td className="px-3 py-2.5">
        <button
          onClick={() => patch.mutate({ enabled: !rule.enabled })}
          disabled={patch.isPending}
          className={cn(
            'relative w-9 h-5 rounded-full transition-colors',
            rule.enabled ? 'bg-emerald-500' : 'bg-slate-300',
          )}
          title={rule.enabled ? 'Enabled' : 'Disabled'}
        >
          <span className="absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all" style={{ left: rule.enabled ? '18px' : '2px' }} />
        </button>
      </td>
      <td className="px-4 py-2.5 text-right">
        <button
          onClick={() => remove.mutate()}
          disabled={remove.isPending}
          className="text-[12px] text-red-600 hover:text-red-700 disabled:opacity-50"
        >
          Delete
        </button>
      </td>
    </tr>
  )
}

// ---------------------------------------------------------------------------
// new rule form
// ---------------------------------------------------------------------------

function NewRuleForm({ metrics }: { metrics: string[] }) {
  const qc = useQueryClient()
  const [metric, setMetric] = useState(metrics[0] ?? 'gemini_cost_inr_today')
  const [comparator, setComparator] = useState('gt')
  const [threshold, setThreshold] = useState('')
  const [windowHours, setWindowHours] = useState('24')
  const [severity, setSeverity] = useState<string>('warning')

  const create = useMutation({
    mutationFn: () =>
      createAlertRule({
        metric, comparator, threshold: Number(threshold),
        window_hours: Number(windowHours), severity,
      }),
    onSuccess: () => {
      setThreshold('')
      qc.invalidateQueries({ queryKey: ['alerts', 'rules'] })
    },
  })

  const selectCls = 'h-8 px-2 rounded-lg border border-[var(--color-border)] bg-white text-[12px] focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30'
  const meta = METRIC_META[metric]

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4">
      <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-3">New threshold</div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-[var(--color-text-muted)]">Metric</span>
          <select value={metric} onChange={(e) => setMetric(e.target.value)} className={selectCls}>
            {metrics.map((m) => <option key={m} value={m}>{METRIC_META[m]?.label ?? m}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-[var(--color-text-muted)]">Is</span>
          <select value={comparator} onChange={(e) => setComparator(e.target.value)} className={selectCls}>
            {COMPARATORS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-[var(--color-text-muted)]">Threshold ({meta?.unit})</span>
          <input
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
            placeholder="0"
            className="h-8 w-24 px-2 rounded-lg border border-[var(--color-border)] bg-white text-[12px] focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-[var(--color-text-muted)]">Window</span>
          <select value={windowHours} onChange={(e) => setWindowHours(e.target.value)} className={selectCls}>
            {['1', '6', '24', '72', '168'].map((h) => <option key={h} value={h}>{h}h</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-[var(--color-text-muted)]">Severity</span>
          <select value={severity} onChange={(e) => setSeverity(e.target.value)} className={selectCls}>
            {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <button
          onClick={() => create.mutate()}
          disabled={create.isPending || threshold === '' || Number.isNaN(Number(threshold))}
          className="h-8 px-4 rounded-lg bg-[var(--lp-blue-deep)] text-white text-[12px] font-medium disabled:opacity-50 hover:opacity-90 transition-opacity"
        >
          {create.isPending ? 'Adding…' : 'Add rule'}
        </button>
      </div>
      {meta && <p className="text-[10px] text-[var(--color-text-muted)] mt-2">{meta.hint}</p>}
      {create.isError && <p className="text-[11px] text-red-600 mt-2">Could not create rule — check the values and try again.</p>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

export default function AlertsDashboard() {
  const rulesQ = useQuery({
    queryKey: ['alerts', 'rules'],
    queryFn: () => fetchAlertRules(),
  })

  const rules = rulesQ.data?.rules ?? []
  const metrics = rulesQ.data?.metrics ?? Object.keys(METRIC_META)

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="mb-4">
        <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Alerts</h1>
        <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
          Threshold rules over live cost, quota, and pipeline-health metrics. Breaches surface here and in the navbar bell. Field Marshal view.
        </p>
      </div>

      <EventsPanel />

      {/* Rules table */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white mb-4">
        <div className="px-4 py-3 border-b border-[var(--color-border)]">
          <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">
            Rules{rules.length ? ` · ${rules.length}` : ''}
          </span>
        </div>
        {rulesQ.isLoading && <div className="px-4 py-8 text-center text-[var(--color-text-muted)]">Loading…</div>}
        {!rulesQ.isLoading && rules.length === 0 && (
          <div className="px-4 py-8 text-center text-sm text-[var(--color-text-muted)]">
            No rules yet. Add one below to start monitoring a metric.
          </div>
        )}
        {rules.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[var(--color-text-muted)] border-b border-[var(--color-border)]/60 text-[11px] uppercase tracking-wide">
                  <th className="px-4 py-2 font-medium">Metric</th>
                  <th className="px-3 py-2 font-medium text-center">Cmp</th>
                  <th className="px-3 py-2 font-medium">Threshold</th>
                  <th className="px-3 py-2 font-medium">Window</th>
                  <th className="px-3 py-2 font-medium">Severity</th>
                  <th className="px-3 py-2 font-medium">On</th>
                  <th className="px-4 py-2 font-medium text-right"></th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => <RuleRow key={r.rule_id} rule={r} />)}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <NewRuleForm metrics={metrics} />

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Alerts are evaluated on-read: the navbar bell and the “Re-check now” button measure every enabled rule against live
        metrics, open an event on breach, and auto-clear it when the metric recovers.
      </p>
    </div>
  )
}
