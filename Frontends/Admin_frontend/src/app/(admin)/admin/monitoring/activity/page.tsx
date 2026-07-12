'use client'

import { useState } from 'react'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import {
  fetchActivity,
  fetchActivitySummary,
  fetchOnlineAdmins,
  type ActivityRow,
} from '@/lib/monitoringApi'
import { prettyStatus } from '@/components/admin/monitoring/StatusPill'
import { PresenceDot } from '@/components/admin/monitoring/PresenceDot'
import { cn } from '@/lib/utils'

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

// Coarse action → color family for the timeline dot.
function actionFamily(action: string): string {
  if (action.startsWith('commit') || action.includes('approve')) return 'bg-emerald-500'
  if (action.includes('delete') || action.includes('deny') || action.includes('deactivate') || action.includes('ban') || action.includes('exclude')) return 'bg-red-500'
  if (action.includes('trigger') || action.includes('search') || action.includes('fetch') || action.includes('embed')) return 'bg-blue-500'
  if (action.includes('login') || action.includes('logout') || action.includes('password') || action.includes('key')) return 'bg-purple-500'
  return 'bg-slate-400'
}

function OnlineStrip() {
  const q = useQuery({
    queryKey: ['monitoring', 'online'],
    queryFn: () => fetchOnlineAdmins(10),
    refetchInterval: 20_000,
  })
  const online = q.data?.online ?? []
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-3 mb-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">Online now</span>
        <span className="text-[11px] text-[var(--color-text-muted)]">{online.length} active</span>
      </div>
      {online.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">No admins currently online.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {online.map((a) => (
            <span key={a.admin_id} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="text-[12px] font-medium text-emerald-800">{a.display_name || a.username}</span>
              <span className="text-[10px] text-emerald-600">{timeAgo(a.last_seen_at)}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function SummaryCards() {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const q = useQuery({
    queryKey: ['monitoring', 'activity-summary', since.slice(0, 13)],
    queryFn: () => fetchActivitySummary(since),
    refetchInterval: 60_000,
  })
  const s = q.data
  const topActions = Object.entries(s?.by_action ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 6)
  const topAdmins = Object.entries(s?.by_admin ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 6)

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-1">Actions · last 24h</div>
        <div className="lp-serif-bold text-2xl text-[var(--color-text-primary)]">{s?.total ?? '—'}</div>
      </div>
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By action</div>
        <div className="space-y-1">
          {topActions.map(([a, n]) => (
            <div key={a} className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--color-text-body)]">{prettyStatus(a)}</span>
              <span className="font-medium text-[var(--color-text-muted)]">{n}</span>
            </div>
          ))}
          {topActions.length === 0 && <span className="text-[12px] text-[var(--color-text-muted)]">No activity.</span>}
        </div>
      </div>
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By admin</div>
        <div className="space-y-1">
          {topAdmins.map(([a, n]) => (
            <div key={a} className="flex items-center justify-between text-[12px]">
              <span className="inline-flex items-center gap-1.5 text-[var(--color-text-body)]">
                {a !== 'system' && <PresenceDot username={a} />}
                {a}
              </span>
              <span className="font-medium text-[var(--color-text-muted)]">{n}</span>
            </div>
          ))}
          {topAdmins.length === 0 && <span className="text-[12px] text-[var(--color-text-muted)]">No activity.</span>}
        </div>
      </div>
    </div>
  )
}

export default function AdminActivityDashboard() {
  const [actionType, setActionType] = useState<string>('')

  const q = useInfiniteQuery({
    queryKey: ['monitoring', 'activity', actionType],
    queryFn: ({ pageParam }) =>
      fetchActivity({ action_type: actionType || undefined, before: pageParam, limit: 100 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: 20_000,
  })

  const rows: ActivityRow[] = q.data?.pages.flatMap((p) => p.activity) ?? []

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="flex items-baseline justify-between mb-4">
        <div>
          <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Admin Action History</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-0.5">Who did what, and who is online. Field Marshal view.</p>
        </div>
        <select
          value={actionType}
          onChange={(e) => setActionType(e.target.value)}
          className="h-8 px-2 rounded-lg border border-[var(--color-border)] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30"
        >
          <option value="">All actions</option>
          <option value="commit">Commit</option>
          <option value="spec_override">Spec override</option>
          <option value="spec_approve">Spec approve</option>
          <option value="experience_approve">Experience approve</option>
          <option value="review_session_start">Review start</option>
          <option value="staging_resolve">Staging resolve</option>
          <option value="youtube_search">YouTube search</option>
          <option value="run_a_trigger">Run A</option>
          <option value="run_b_trigger">Run B</option>
          <option value="image_approve">Image approve</option>
          <option value="login">Login</option>
        </select>
      </div>

      <OnlineStrip />
      <SummaryCards />

      {/* Timeline */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white">
        {q.isLoading && <div className="px-4 py-8 text-center text-[var(--color-text-muted)]">Loading…</div>}
        {!q.isLoading && rows.length === 0 && (
          <div className="px-4 py-8 text-center text-[var(--color-text-muted)]">No activity recorded yet.</div>
        )}
        <ol>
          {rows.map((r, i) => (
            <li
              key={r.activity_id}
              className={cn(
                'flex items-start gap-3 px-4 py-2.5 border-b border-[var(--color-border)]/60',
                i % 2 === 1 && 'bg-[#FCFDFF]',
              )}
            >
              <span className={cn('mt-1.5 w-2 h-2 rounded-full flex-shrink-0', actionFamily(r.action_type))} />
              <div className="flex-1 min-w-0">
                <div className="text-sm text-[var(--color-text-body)]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
                    {r.admin_username && r.admin_username !== 'system' && <PresenceDot username={r.admin_username} />}
                    {r.admin_username ?? 'system'}
                  </span>
                  {' '}
                  <span className="text-[var(--color-text-muted)]">{prettyStatus(r.action_type)}</span>
                  {r.target_label && (
                    <>
                      {' · '}
                      <span className="text-[var(--color-text-body)]">{r.target_label}</span>
                    </>
                  )}
                </div>
                {r.target_kind && (
                  <div className="text-[11px] text-[var(--color-text-muted)] truncate">
                    {r.target_kind}{r.target_id ? ` #${r.target_id}` : ''}
                    {r.ip_address ? ` · ${r.ip_address}` : ''}
                  </div>
                )}
              </div>
              <span className="text-[11px] text-[var(--color-text-muted)] flex-shrink-0 whitespace-nowrap" title={r.created_at}>
                {timeAgo(r.created_at)}
              </span>
            </li>
          ))}
        </ol>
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
        Auto-refreshes every 20s. Actions are recorded going forward; history begins when the activity log was first wired into each endpoint.
      </p>
    </div>
  )
}
