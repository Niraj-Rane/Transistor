'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  fetchPhoneStatus,
  fetchPhoneCounts,
  fetchPhoneBrands,
  type PhoneStatusRow,
} from '@/lib/monitoringApi'
import { StatusPill, prettyStatus } from '@/components/admin/monitoring/StatusPill'
import { PhoneTimelineDrawer } from '@/components/admin/monitoring/PhoneTimelineDrawer'
import { PresenceDot } from '@/components/admin/monitoring/PresenceDot'
import { cn } from '@/lib/utils'

// Short column headers for the dense grid — keyed by track name from the API.
const TRACK_LABELS: Record<string, string> = {
  scrape_status:        'Scrape',
  youtube_status:       'YouTube',
  run_a_status:         'Run A',
  run_b_status:         'Run B',
  normalization_status: 'Norm',
  enrichment_status:    'Enrich',
  review_status:        'Review',
  commit_status:        'Commit',
  embedding_status:     'Embed',
  images_status:        'Images',
  price_status:         'Price',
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
  const days = Math.floor(hrs / 24)
  return `${days}d ago`
}

function LiveStageBadge({ row }: { row: PhoneStatusRow }) {
  const ls = row.live_stage
  if (!ls) return <span className="text-slate-300">—</span>
  const frac =
    ls.processed_items != null && ls.total_items != null
      ? ` ${ls.processed_items}/${ls.total_items}`
      : ''
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="relative flex h-2 w-2">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
        <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
      </span>
      <span className="text-[11px] text-blue-700 truncate max-w-[180px]" title={ls.current_step ?? ls.current_stage ?? ''}>
        {ls.current_stage ?? ls.run_type ?? 'active'}{frac}
      </span>
    </span>
  )
}

export default function PhoneStatusDashboard() {
  const [brand, setBrand] = useState<string>('')
  const [search, setSearch] = useState<string>('')
  // B6 — which phone's timeline drawer is open (null = closed).
  const [timelinePhone, setTimelinePhone] = useState<{ id: number; label: string } | null>(null)

  const brandsQ = useQuery({
    queryKey: ['monitoring', 'brands'],
    queryFn: () => fetchPhoneBrands(),
    staleTime: 5 * 60_000,
  })

  const countsQ = useQuery({
    queryKey: ['monitoring', 'phone-counts'],
    queryFn: () => fetchPhoneCounts(),
    refetchInterval: 30_000,
  })

  const phonesQ = useQuery({
    queryKey: ['monitoring', 'phones', brand, search],
    queryFn: () => fetchPhoneStatus({ brand: brand || undefined, search: search || undefined, limit: 500 }),
    refetchInterval: 15_000,
  })

  const tracks = phonesQ.data?.tracks ?? Object.keys(TRACK_LABELS)
  const rows = phonesQ.data?.phones ?? []
  const totalPhones = countsQ.data?.counts?._total?.phones ?? null

  return (
    <div className="lp-scene max-w-[1600px] mx-auto">
      {/* Header */}
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Phone Status</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
            Live pipeline state for every phone{totalPhones != null ? ` · ${totalPhones} total` : ''}. Click a row for its full stage timeline.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search model…"
            className="h-8 px-3 rounded-lg border border-[var(--color-border)] bg-white text-sm w-48 focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30"
          />
          <select
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            className="h-8 px-2 rounded-lg border border-[var(--color-border)] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30"
          >
            <option value="">All brands</option>
            {(brandsQ.data?.brands ?? []).map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Summary strip — review + commit + embedding at a glance */}
      {countsQ.data && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
          {(['review_status', 'commit_status', 'embedding_status', 'images_status'] as const).map((track) => {
            const dist = countsQ.data!.counts[track] ?? {}
            return (
              <div key={track} className="rounded-xl border border-[var(--color-border)] bg-white p-3">
                <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">
                  {TRACK_LABELS[track]}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(dist)
                    .sort((a, b) => b[1] - a[1])
                    .map(([value, n]) => (
                      <span key={value} className="inline-flex items-center gap-1">
                        <StatusPill value={value} />
                        <span className="text-[11px] text-[var(--color-text-body)] font-medium">{n}</span>
                      </span>
                    ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Grid */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="border-b border-[var(--color-border)] bg-[#FAFBFE]">
              <th className="text-left font-medium text-[var(--color-text-muted)] text-[11px] uppercase tracking-wide px-3 py-2 sticky left-0 bg-[#FAFBFE] z-10">
                Phone
              </th>
              {tracks.map((t) => (
                <th key={t} className="text-left font-medium text-[var(--color-text-muted)] text-[11px] uppercase tracking-wide px-2 py-2 whitespace-nowrap">
                  {TRACK_LABELS[t] ?? t}
                </th>
              ))}
              <th className="text-left font-medium text-[var(--color-text-muted)] text-[11px] uppercase tracking-wide px-2 py-2">Live</th>
              <th className="text-left font-medium text-[var(--color-text-muted)] text-[11px] uppercase tracking-wide px-2 py-2 whitespace-nowrap">Last touched</th>
            </tr>
          </thead>
          <tbody>
            {phonesQ.isLoading && (
              <tr><td colSpan={tracks.length + 3} className="px-3 py-8 text-center text-[var(--color-text-muted)]">Loading…</td></tr>
            )}
            {!phonesQ.isLoading && rows.length === 0 && (
              <tr><td colSpan={tracks.length + 3} className="px-3 py-8 text-center text-[var(--color-text-muted)]">No phones match.</td></tr>
            )}
            {rows.map((row, i) => (
              <tr
                key={row.phone_id}
                onClick={() => setTimelinePhone({ id: row.phone_id, label: `${row.brand} ${row.model_name}`.trim() })}
                className={cn(
                  'border-b border-[var(--color-border)]/60 hover:bg-[#F0F5FF] transition-colors cursor-pointer',
                  i % 2 === 1 && 'bg-[#FCFDFF]',
                )}
                title="View stage timeline"
              >
                <td className="px-3 py-2 sticky left-0 bg-inherit z-10 min-w-[190px]">
                  <div className="font-medium text-[var(--color-text-primary)] leading-tight">{row.model_name}</div>
                  <div className="text-[11px] text-[var(--color-text-muted)]">{row.brand}{row.model_id ? ` · #${row.model_id}` : ''}</div>
                </td>
                {tracks.map((t) => (
                  <td key={t} className="px-2 py-2">
                    <StatusPill value={String((row as unknown as Record<string, string>)[t] ?? 'unknown')} />
                  </td>
                ))}
                <td className="px-2 py-2"><LiveStageBadge row={row} /></td>
                <td className="px-2 py-2 whitespace-nowrap">
                  {row.last_action ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--color-text-body)]" title={`${row.last_action.action_type} · ${row.last_action.created_at}`}>
                      {row.last_action.admin_username && row.last_action.admin_username !== 'system' && (
                        <PresenceDot username={row.last_action.admin_username} />
                      )}
                      <span className="font-medium">{row.last_action.admin_username ?? 'system'}</span>
                      {' · '}
                      <span className="text-[var(--color-text-muted)]">{prettyStatus(row.last_action.action_type ?? '')}</span>
                      {' · '}
                      <span className="text-[var(--color-text-muted)]">{timeAgo(row.last_action.created_at)}</span>
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-300">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Auto-refreshes every 15s. Status values are derived live from the pipeline; a phone with no runs yet shows its default states.
      </p>

      {/* B6 — per-phone stage timeline drawer */}
      <PhoneTimelineDrawer
        phoneId={timelinePhone?.id ?? null}
        phoneLabel={timelinePhone?.label}
        onClose={() => setTimelinePhone(null)}
      />
    </div>
  )
}
