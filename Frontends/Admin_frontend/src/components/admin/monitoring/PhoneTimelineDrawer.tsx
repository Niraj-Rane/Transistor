'use client'

import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchPhoneTimeline, formatRunError, type TimelineEvent } from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

/**
 * B6 — per-phone stage-by-stage timeline drill-in.
 *
 * A right-hand slide-over drawer opened by clicking a row in the Phone Status
 * grid. Reads GET /admin/monitoring/phones/{id}/timeline and renders every
 * pipeline stage the phone has been through — Run A/B, normalize, enrich,
 * commit, plus coarse pipeline_runs rows — in chronological order with start /
 * finish / duration / status and any error summary.
 *
 * Refetches every 10s while open so an in-flight pipeline advances live.
 */

// stage → short label + accent colour, matching the pipeline's visual language.
const STAGE_META: Record<string, { label: string; dot: string }> = {
  scrape:        { label: 'Scrape',        dot: 'bg-teal-500' },
  youtube_fetch: { label: 'YouTube',       dot: 'bg-teal-500' },
  youtube_search:{ label: 'YT Search',     dot: 'bg-teal-500' },
  run_a:         { label: 'Run A · Specs', dot: 'bg-purple-500' },
  run_b:         { label: 'Run B · Exp',   dot: 'bg-purple-500' },
  normalize:     { label: 'Normalize',     dot: 'bg-blue-500' },
  enrich:        { label: 'Enrich',        dot: 'bg-blue-500' },
  commit:        { label: 'Commit',        dot: 'bg-emerald-500' },
  embed:         { label: 'Embed',         dot: 'bg-indigo-500' },
}

const STATUS_STYLE: Record<string, string> = {
  completed:  'text-emerald-700 bg-emerald-50 border-emerald-200',
  success:    'text-emerald-700 bg-emerald-50 border-emerald-200',
  failed:     'text-red-700 bg-red-50 border-red-200',
  error:      'text-red-700 bg-red-50 border-red-200',
  running:    'text-blue-700 bg-blue-50 border-blue-200',
  pending:    'text-amber-700 bg-amber-50 border-amber-200',
  partial:    'text-amber-700 bg-amber-50 border-amber-200',
}

function stageMeta(stage: string | null): { label: string; dot: string } {
  if (!stage) return { label: '—', dot: 'bg-slate-400' }
  return STAGE_META[stage] ?? { label: stage.replace(/_/g, ' '), dot: 'bg-slate-400' }
}

function fmtDuration(secs: number | null): string {
  if (secs === null || secs === undefined) return '—'
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  const rem = secs % 60
  if (mins < 60) return rem ? `${mins}m ${rem}s` : `${mins}m`
  const hrs = Math.floor(mins / 60)
  return `${hrs}h ${mins % 60}m`
}

function fmtClock(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
}

function TimelineRow({ ev, isLast }: { ev: TimelineEvent; isLast: boolean }) {
  const meta = stageMeta(ev.stage)
  const statusCls = STATUS_STYLE[ev.status ?? ''] ?? 'text-slate-600 bg-slate-50 border-slate-200'
  const isActive = ev.status === 'running' || ev.status === 'pending'

  return (
    <li className="relative flex gap-3 pb-4">
      {/* rail + dot */}
      <div className="flex flex-col items-center flex-shrink-0">
        <span className="relative flex h-3 w-3 mt-0.5">
          {isActive && (
            <span className={cn('animate-ping absolute inline-flex h-full w-full rounded-full opacity-60', meta.dot)} />
          )}
          <span className={cn('relative inline-flex rounded-full h-3 w-3', meta.dot)} />
        </span>
        {!isLast && <span className="w-px flex-1 bg-[var(--color-border)] mt-1" />}
      </div>

      {/* body */}
      <div className="flex-1 min-w-0 -mt-0.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-[var(--color-text-primary)]">{meta.label}</span>
          <span className={cn('inline-block px-1.5 py-0.5 rounded border text-[10px]', statusCls)}>
            {ev.status ?? 'unknown'}
          </span>
          {ev.progress && (
            <span className="text-[10px] text-[var(--color-text-muted)]">{ev.progress}</span>
          )}
          {ev.tokens != null && (
            <span className="text-[10px] text-[var(--color-text-muted)]">{ev.tokens.toLocaleString('en-IN')} tok</span>
          )}
        </div>
        <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
          {fmtClock(ev.started_at)}
          {ev.finished_at ? ` → ${fmtClock(ev.finished_at)}` : ''}
          {' · '}
          <span className="text-[var(--color-text-body)]">{fmtDuration(ev.duration_seconds)}</span>
          <span className="text-[var(--color-text-muted)]/70"> · {ev.source}</span>
        </div>
        {ev.error && (() => {
          // ev.error is a plain string for audit-table events but a jsonb array
          // of {stage, message} objects for pipeline_runs-sourced events —
          // rendering it directly crashes React on the array/object shape.
          const errText = formatRunError(ev.error)
          if (!errText) return null
          return (
            <div className="mt-1 text-[11px] text-red-700 bg-red-50 border border-red-100 rounded px-2 py-1 break-words">
              {errText}
            </div>
          )
        })()}
      </div>
    </li>
  )
}

export function PhoneTimelineDrawer({
  phoneId,
  phoneLabel,
  onClose,
}: {
  phoneId: number | null
  phoneLabel?: string
  onClose: () => void
}) {
  const open = phoneId !== null

  // Close on Escape.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const q = useQuery({
    queryKey: ['monitoring', 'phone-timeline', phoneId],
    queryFn: () => fetchPhoneTimeline(phoneId as number),
    enabled: open,
    refetchInterval: 10_000,
  })

  const events = q.data?.events ?? []
  const header = q.data?.phone
  const title =
    phoneLabel ||
    (header ? `${header.brand ?? ''} ${header.model_name ?? ''}`.trim() : `Phone #${phoneId}`)

  return (
    <div className={cn('fixed inset-0 z-50', open ? '' : 'pointer-events-none')}>
      {/* backdrop */}
      <div
        onClick={onClose}
        className={cn(
          'absolute inset-0 bg-black/25 transition-opacity duration-200',
          open ? 'opacity-100' : 'opacity-0',
        )}
      />
      {/* panel */}
      <aside
        className={cn(
          'lp-scene absolute top-0 right-0 h-full w-full max-w-[440px] bg-[#FAFBFE]',
          'border-l border-[var(--color-border)] shadow-xl flex flex-col',
          'transition-transform duration-250 ease-out',
          open ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        {/* header */}
        <div className="flex items-start justify-between px-4 py-3 border-b border-[var(--color-border)] bg-white">
          <div className="min-w-0">
            <h2 className="lp-serif-bold text-base text-[var(--color-text-primary)] truncate">{title}</h2>
            <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
              Stage timeline{header?.model_name ? '' : ''}
              {q.data ? ` · ${q.data.count} events` : ''}
            </p>
          </div>
          <button
            onClick={onClose}
            className="ml-2 flex-shrink-0 w-7 h-7 rounded-md flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--color-bg-elevated)] transition-colors"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* body */}
        <div className="flex-1 overflow-y-auto px-4 py-4">
          {q.isLoading && (
            <div className="py-10 text-center text-sm text-[var(--color-text-muted)]">Loading timeline…</div>
          )}
          {!q.isLoading && events.length === 0 && (
            <div className="py-10 text-center text-sm text-[var(--color-text-muted)]">
              No pipeline runs recorded for this phone yet.
            </div>
          )}
          {events.length > 0 && (
            <ol>
              {events.map((ev, i) => (
                <TimelineRow key={`${ev.source}-${ev.run_id}-${i}`} ev={ev} isLast={i === events.length - 1} />
              ))}
            </ol>
          )}
        </div>

        <div className="px-4 py-2 border-t border-[var(--color-border)] bg-white">
          <p className="text-[10px] text-[var(--color-text-muted)]">
            Live · refreshes every 10s while open. Durations are wall-clock between stage start and finish.
          </p>
        </div>
      </aside>
    </div>
  )
}
