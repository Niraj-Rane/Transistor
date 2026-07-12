'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  searchUsers,
  fetchUserDetail,
  fetchTopTokenUsers,
  type UserSearchRow,
} from '@/lib/monitoringApi'
import { PresenceDot } from '@/components/admin/monitoring/PresenceDot'
import { cn } from '@/lib/utils'

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return n.toLocaleString('en-IN')
}
function timeAgo(iso: string | null | undefined): string {
  if (!iso) return 'never'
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
function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id
}

// action_type → short human label + dot colour, for the D5 timeline.
const ACTION_META: Record<string, { label: string; dot: string }> = {
  funnel_start:          { label: 'Started funnel',    dot: 'bg-teal-500' },
  query_run:             { label: 'Ran a query',       dot: 'bg-blue-500' },
  open_query:            { label: 'Open query',        dot: 'bg-blue-500' },
  recommendation_served: { label: 'Got recommendation', dot: 'bg-emerald-500' },
  qa_asked:              { label: 'Asked follow-up',   dot: 'bg-purple-500' },
  new_search:            { label: 'New search',        dot: 'bg-amber-500' },
  profile_updated:      { label: 'Profile updated',   dot: 'bg-slate-400' },
  mode_used:             { label: 'Mode used',          dot: 'bg-slate-400' },
  embedding_generated:   { label: 'Embedded query',    dot: 'bg-indigo-500' },
  llm_call:              { label: 'LLM call',           dot: 'bg-purple-500' },
  other:                 { label: 'Activity',           dot: 'bg-slate-400' },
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

function DistRow({ dist }: { dist: Record<string, number> }) {
  const entries = Object.entries(dist).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
  if (entries.length === 0) return <span className="text-[12px] text-[var(--color-text-muted)]">none</span>
  return (
    <div className="flex flex-wrap gap-1.5">
      {entries.map(([k, n]) => (
        <span key={k} className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] bg-[#FCFDFF] px-1.5 py-0.5 text-[11px]">
          <span className="text-[var(--color-text-body)]">{k}</span>
          <span className="font-medium text-[var(--color-text-muted)]">{n}</span>
        </span>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// D5 — recent activity timeline
// ---------------------------------------------------------------------------

function ActivityTimeline({ rows }: { rows?: NonNullable<Awaited<ReturnType<typeof fetchUserDetail>>['recent_activity']> }) {
  if (!rows || rows.length === 0) {
    return (
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-4 mb-4">
        <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">Recent activity</div>
        <p className="text-[12px] text-[var(--color-text-muted)]">No activity recorded yet. Rows appear here as the user runs queries and gets recommendations.</p>
      </div>
    )
  }
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white p-4 mb-4">
      <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-3">Recent activity</div>
      <ol>
        {rows.map((a, i) => {
          const meta = ACTION_META[a.action_type] ?? ACTION_META.other
          const tokens = (a.tokens_in ?? 0) + (a.tokens_out ?? 0)
          return (
            <li key={i} className="relative flex gap-3 pb-3 last:pb-0">
              <div className="flex flex-col items-center flex-shrink-0">
                <span className={cn('mt-0.5 inline-flex rounded-full h-2.5 w-2.5', meta.dot)} />
                {i < rows.length - 1 && <span className="w-px flex-1 bg-[var(--color-border)] mt-1" />}
              </div>
              <div className="flex-1 min-w-0 -mt-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm text-[var(--color-text-primary)]">{meta.label}</span>
                  {a.target_label && <span className="text-[11px] text-[var(--color-text-muted)] truncate">· {a.target_label}</span>}
                  {tokens > 0 && (
                    <span className="text-[10px] px-1 rounded bg-purple-50 text-purple-700 border border-purple-200">
                      {fmtInt(tokens)} tok{a.model ? ` · ${a.model}` : ''}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[var(--color-text-muted)]">{timeAgo(a.created_at)}</div>
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

// ---------------------------------------------------------------------------
// detail panel
// ---------------------------------------------------------------------------

function UserDetailPanel({ userId }: { userId: string }) {
  const q = useQuery({
    queryKey: ['monitoring', 'user-detail', userId],
    queryFn: () => fetchUserDetail(userId),
    refetchInterval: 30_000,
  })

  if (q.isLoading) {
    return <div className="rounded-xl border border-[var(--color-border)] bg-white p-10 text-center text-[var(--color-text-muted)]">Loading user…</div>
  }
  if (q.isError || !q.data?.found) {
    return <div className="rounded-xl border border-[var(--color-border)] bg-white p-8 text-center text-[var(--color-text-muted)]">User not found.</div>
  }

  const { user, activity, tokens, recent_activity, recent_conversations } = q.data

  return (
    <div>
      {/* identity */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white p-4 mb-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <PresenceDot username={user.display_name ?? undefined} />
              <span className="lp-serif-bold text-lg text-[var(--color-text-primary)]">{user.display_name || 'Anonymous user'}</span>
              <span className={cn('text-[10px] px-1.5 py-0.5 rounded border uppercase',
                user.is_registered ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : 'text-slate-600 bg-slate-50 border-slate-200')}>
                {user.is_registered ? 'registered' : 'anonymous'}
              </span>
            </div>
            <div className="text-[11px] text-[var(--color-text-muted)] mt-1 font-mono">{user.user_id}</div>
          </div>
          <div className="text-right text-[11px] text-[var(--color-text-muted)]">
            <div>joined {timeAgo(user.created_at)}</div>
            <div>last active {timeAgo(user.last_seen_at)}</div>
            {user.country && <div>{user.country}{user.locale ? ` · ${user.locale}` : ''}</div>}
          </div>
        </div>
      </div>

      {/* activity cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <Card label="Conversations" value={fmtInt(activity.conversations)} />
        <Card label="Queries" value={fmtInt(activity.queries)} sub="user messages" />
        <Card label="Recommendations" value={fmtInt(activity.recommendations_served)} sub="served" />
        <Card label="Page views" value={fmtInt(activity.page_views)} sub="authed hits" />
      </div>

      {/* tokens (D6 per-user) + breakdowns */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="flex items-center justify-between mb-2">
            <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">Token usage</div>
            {tokens.source && <span className="text-[9px] text-[var(--color-text-muted)]">src: {tokens.source}</span>}
          </div>
          <div className="grid grid-cols-3 gap-2 mb-2">
            <div><div className="text-[10px] text-[var(--color-text-muted)]">Prompt</div><div className="text-sm font-semibold text-[var(--color-text-primary)]">{fmtInt(tokens.prompt_tokens)}</div></div>
            <div><div className="text-[10px] text-[var(--color-text-muted)]">Output</div><div className="text-sm font-semibold text-[var(--color-text-primary)]">{fmtInt(tokens.output_tokens)}</div></div>
            <div><div className="text-[10px] text-[var(--color-text-muted)]">Total</div><div className="text-sm font-semibold text-[var(--color-text-primary)]">{fmtInt(tokens.total_tokens)}</div></div>
          </div>
          {Object.keys(tokens.by_model).length > 0 && (
            <>
              <div className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)] mt-2 mb-1">By model</div>
              <DistRow dist={tokens.by_model} />
            </>
          )}
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-white p-3">
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mb-2">By mode</div>
          <DistRow dist={activity.by_mode} />
          <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mt-3 mb-2">By status</div>
          <DistRow dist={activity.by_status} />
          {activity.by_action && Object.keys(activity.by_action).length > 0 && (
            <>
              <div className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)] mt-3 mb-2">By action</div>
              <DistRow dist={activity.by_action} />
            </>
          )}
        </div>
      </div>

      {/* D5 — recent activity timeline */}
      <ActivityTimeline rows={recent_activity} />

      {/* recent conversations */}
      <div className="rounded-xl border border-[var(--color-border)] bg-white">
        <div className="px-4 py-3 border-b border-[var(--color-border)]">
          <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">Recent conversations</span>
        </div>
        {recent_conversations.length === 0 ? (
          <div className="px-4 py-6 text-center text-[12px] text-[var(--color-text-muted)]">No conversations yet.</div>
        ) : (
          <table className="w-full text-[12px]">
            <thead>
              <tr className="text-left text-[var(--color-text-muted)] border-b border-[var(--color-border)]/60">
                <th className="px-4 py-2 font-medium">Conversation</th>
                <th className="px-3 py-2 font-medium">Mode</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium text-right">Turns</th>
                <th className="px-4 py-2 font-medium text-right">Last active</th>
              </tr>
            </thead>
            <tbody>
              {recent_conversations.map((c, i) => (
                <tr key={c.conversation_id} className={cn('border-b border-[var(--color-border)]/50', i % 2 === 1 && 'bg-[#FCFDFF]')}>
                  <td className="px-4 py-2 font-mono text-[var(--color-text-muted)]">{shortId(c.conversation_id)}</td>
                  <td className="px-3 py-2 text-[var(--color-text-body)]">{c.mode ?? '—'}</td>
                  <td className="px-3 py-2 text-[var(--color-text-body)]">{c.status ?? '—'}</td>
                  <td className="px-3 py-2 text-right text-[var(--color-text-muted)]">{c.turn_count ?? '—'}</td>
                  <td className="px-4 py-2 text-right text-[var(--color-text-muted)]">{timeAgo(c.last_active_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// D6 — heavy-user token leaderboard (shown when no user is selected)
// ---------------------------------------------------------------------------

function TokenLeaderboard({ onPick }: { onPick: (userId: string) => void }) {
  const q = useQuery({
    queryKey: ['monitoring', 'token-users', 30],
    queryFn: () => fetchTopTokenUsers(30, 20),
    refetchInterval: 120_000,
  })

  const data = q.data
  const rows = data?.top_users ?? []
  const maxTok = Math.max(1, ...rows.map((r) => r.total_tokens))

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-white">
      <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between">
        <span className="text-[11px] uppercase tracking-wide text-[var(--color-text-muted)]">
          Top token users · 30d {data ? `· ${fmtInt(data.totals.total_tokens)} total` : ''}
        </span>
        <span className="text-[11px] text-[var(--color-text-muted)]">{data ? `${data.totals.users_with_usage} active` : ''}</span>
      </div>
      {q.isLoading ? (
        <div className="px-4 py-8 text-center text-[12px] text-[var(--color-text-muted)]">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-[var(--color-text-muted)]">
          No token usage recorded yet. Heavy users will surface here once queries and recommendations run.
        </div>
      ) : (
        <ul>
          {rows.map((u, i) => (
            <li key={u.user_id}>
              <button
                onClick={() => onPick(u.user_id)}
                className="w-full text-left px-4 py-2.5 border-b border-[var(--color-border)]/50 hover:bg-[#F0F5FF] transition-colors"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[11px] text-[var(--color-text-muted)] w-5 text-right">{i + 1}</span>
                    <span className="text-sm text-[var(--color-text-primary)] truncate">{u.display_name || 'Anonymous'}</span>
                    {u.is_registered && <span className="text-[9px] px-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">reg</span>}
                  </div>
                  <div className="text-right flex-shrink-0">
                    <span className="text-sm font-semibold text-[var(--color-text-primary)]">{fmtInt(u.total_tokens)}</span>
                    <span className="text-[10px] text-[var(--color-text-muted)]"> tok · {u.actions} act</span>
                  </div>
                </div>
                <div className="mt-1 ml-7 h-1.5 rounded-full bg-[var(--color-bg-elevated)] overflow-hidden">
                  <div className="h-full rounded-full bg-[var(--lp-blue-deep)]" style={{ width: `${(u.total_tokens / maxTok) * 100}%` }} />
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="px-4 py-2">
        <p className="text-[10px] text-[var(--color-text-muted)]">
          Ranked by Gemini tokens over 30 days (embeddings + chat/recommendation calls). Click a user to drill in. A sudden spike here is an abuse signal.
        </p>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

export default function PerUserDashboard() {
  const [term, setTerm] = useState('')
  const [selected, setSelected] = useState<string | null>(null)

  const listQ = useQuery({
    queryKey: ['monitoring', 'user-search', term],
    queryFn: () => searchUsers(term || undefined, 25),
    refetchInterval: 60_000,
  })

  const users: UserSearchRow[] = listQ.data?.users ?? []

  return (
    <div className="lp-scene max-w-[1100px] mx-auto">
      <div className="mb-4">
        <h1 className="lp-serif-bold text-xl text-[var(--color-text-primary)]">Per-User Monitoring</h1>
        <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
          Drill into a single user — their queries, sessions, tokens, and recommendations. Field Marshal view (privacy-sensitive).
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[300px_1fr] gap-4">
        {/* left — search + list */}
        <div>
          <input
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Search name or user id…"
            className="w-full h-9 px-3 mb-3 rounded-lg border border-[var(--color-border)] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[var(--lp-blue-deep)]/30"
          />
          {selected && (
            <button
              onClick={() => setSelected(null)}
              className="w-full mb-2 h-8 rounded-lg border border-[var(--color-border)] bg-white text-[12px] text-[var(--lp-blue-deep)] hover:bg-[#F7F9FD] transition-colors"
            >
              ← Back to token leaderboard
            </button>
          )}
          <div className="rounded-xl border border-[var(--color-border)] bg-white overflow-hidden">
            {listQ.isLoading && <div className="px-3 py-6 text-center text-[12px] text-[var(--color-text-muted)]">Loading…</div>}
            {!listQ.isLoading && users.length === 0 && <div className="px-3 py-6 text-center text-[12px] text-[var(--color-text-muted)]">No users match.</div>}
            <ul className="max-h-[70vh] overflow-y-auto">
              {users.map((u) => (
                <li key={u.user_id}>
                  <button
                    onClick={() => setSelected(u.user_id)}
                    className={cn('w-full text-left px-3 py-2 border-b border-[var(--color-border)]/50 hover:bg-[#F0F5FF] transition-colors',
                      selected === u.user_id && 'bg-[#EAF1FF]')}
                  >
                    <div className="flex items-center gap-1.5">
                      <PresenceDot username={u.display_name ?? undefined} />
                      <span className="text-sm text-[var(--color-text-primary)] truncate">{u.display_name || 'Anonymous'}</span>
                      {u.is_registered && <span className="text-[9px] px-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">reg</span>}
                    </div>
                    <div className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{u.user_id}</div>
                    <div className="text-[10px] text-[var(--color-text-muted)]">active {timeAgo(u.last_seen_at)}</div>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* right — detail, or the D6 token leaderboard when nothing is selected */}
        <div>
          {selected ? (
            <UserDetailPanel userId={selected} />
          ) : (
            <TokenLeaderboard onPick={setSelected} />
          )}
        </div>
      </div>

      <p className="text-[11px] text-[var(--color-text-muted)] mt-3">
        Token totals come from the per-user activity log (embeddings + chat/recommendation calls); the leaderboard makes a heavy
        user identifiable. Page views are counted only for authenticated requests. Leader-only — for support and abuse investigation.
      </p>
    </div>
  )
}
