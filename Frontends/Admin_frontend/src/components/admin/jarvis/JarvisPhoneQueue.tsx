'use client'

import { useQuery } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { cn } from '@/lib/utils'
import { useState, useMemo } from 'react'
import { Search, ChevronDown, AlertTriangle } from 'lucide-react'

// ── Types ─────────────────────────────────────────────────────────────────────

interface PhoneQueueItem {
  final_id:                    number
  url_registry_id:             number
  brand:                       string
  model_name:                  string
  spec_human_approved:         boolean
  experience_human_approved:   boolean
  experience_entries_reviewed: boolean
  has_unresolved_conflicts:    boolean
  pending_staging_values:      number
  ready_for_commit:            boolean
}

interface PhonesResponse {
  phones: PhoneQueueItem[]
  count:  number
  total:  number
  offset: number
}

type FilterMode = 'all' | 'ready' | 'conflicts'

// ── Gate pill ─────────────────────────────────────────────────────────────────

interface GatePillProps {
  label:   string
  cleared: boolean
  count?:  number  // for staged values — shows the number when > 0
}

function GatePill({ label, cleared, count }: GatePillProps) {
  const hasCount = count !== undefined && count > 0

  return (
    <span className={cn(
      'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium',
      cleared && !hasCount
        ? 'bg-[var(--color-done)]/15 text-[var(--color-done)] border border-[var(--color-done)]/25'
        : hasCount
          ? 'bg-[var(--color-partial)]/15 text-[var(--color-partial)] border border-[var(--color-partial)]/25'
          : 'bg-[var(--color-error)]/15 text-[var(--color-error)] border border-[var(--color-error)]/25',
    )}>
      {cleared && !hasCount ? '✓' : hasCount ? `${count}` : '✗'}
      {' '}{label}
    </span>
  )
}

// ── Ready badge ───────────────────────────────────────────────────────────────

function ReadyBadge({ ready }: { ready: boolean }) {
  return (
    <span className={cn(
      'inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold',
      ready
        ? 'bg-[var(--color-done)]/15 text-[var(--color-done)] border border-[var(--color-done)]/25'
        : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] border border-[var(--color-border)]',
    )}>
      {ready ? 'Ready' : 'In Review'}
    </span>
  )
}

// ── Phone row ─────────────────────────────────────────────────────────────────

function PhoneRow({ phone }: { phone: PhoneQueueItem }) {
  const router = useRouter()

  return (
    <button
      onClick={() => router.push(`/admin/jarvis/${phone.final_id}`)}
      className={cn(
        'lp-menu-item w-full text-left px-5 py-3.5',
        'grid grid-cols-[1fr_110px_285px] gap-x-4 items-center',
        'focus:outline-none',
      )}
    >
      {/* Phone name */}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-[var(--color-text-body)] truncate">
          {phone.brand} {phone.model_name}
        </p>
        <p className="text-[10px] text-[var(--color-text-disabled)] mt-0.5 font-mono">
          final_id: {phone.final_id}
        </p>
      </div>

      {/* Ready badge */}
      <ReadyBadge ready={phone.ready_for_commit} />

      {/* Gate pills */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <GatePill
          label="Spec"
          cleared={phone.spec_human_approved}
        />
        <GatePill
          label="Exp"
          cleared={phone.experience_human_approved && phone.experience_entries_reviewed}
        />
        <GatePill
          label="Conflicts"
          cleared={!phone.has_unresolved_conflicts}
        />
        <GatePill
          label="Staged"
          cleared={phone.pending_staging_values === 0}
          count={phone.pending_staging_values}
        />
      </div>
    </button>
  )
}

// ── Skeleton ──────────────────────────────────────────────────────────────────

function SkeletonRows() {
  return (
    <div className="space-y-1 p-1">
      {Array.from({ length: 5 }).map((_, i) => (
        <div
          key={i}
          className="h-14 rounded-lg bg-[var(--color-bg-elevated)] animate-pulse"
          style={{ opacity: 1 - i * 0.15 }}
        />
      ))}
    </div>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export function JarvisPhoneQueue() {
  const [filter,  setFilter]  = useState<FilterMode>('all')
  const [search,  setSearch]  = useState('')

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['jarvis-phones'],
    queryFn:  () => adminApi<PhonesResponse>('/approval/phones', {
      query: { limit: 500 },
    }),
    retry: (failureCount, err) => {
      // Don't retry on 401 — wrong API key won't fix itself
      if (err instanceof AdminApiError && err.status === 401) return false
      return failureCount < 2
    },
  })

  // ── Client-side filtering — must stay above all early returns (Rules of Hooks) ──
  const phones = useMemo(() => {
    let list = data?.phones ?? []

    if (filter === 'ready') {
      list = list.filter((p) => p.ready_for_commit)
    } else if (filter === 'conflicts') {
      list = list.filter((p) => p.has_unresolved_conflicts)
    }

    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter(
        (p) =>
          p.model_name.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q),
      )
    }

    return list
  }, [data, filter, search])

  // ── Error states — after all hooks ───────────────────────────────────────
  if (isError && error instanceof AdminApiError && error.status === 401) {
    return (
      <div className="flex items-start gap-3 px-5 py-4 rounded-xl bg-[var(--color-error)]/10 border border-[var(--color-error)]/25">
        <AlertTriangle className="w-4 h-4 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
        <div>
          <p className="text-sm font-medium text-[var(--color-error)]">
            Authentication failed
          </p>
          <p className="text-xs text-[var(--color-error)]/80 mt-1">
            Check <span className="font-mono">NEXT_PUBLIC_ADMIN_API_KEY</span> in{' '}
            <span className="font-mono">.env.local</span> and restart the dev server.
          </p>
        </div>
      </div>
    )
  }

  if (isError) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-error)]">
        Failed to load phone queue
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-4">

      {/* Filter bar — lp-surface pill wrapper matching YouTube dropdowns */}
      <div className="lp-surface p-2">
        <div className="flex items-center gap-2">
          {/* Mode filter */}
          <div className="relative">
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value as FilterMode)}
              className={cn(
                'lp-field appearance-none h-10 pl-3 pr-7 text-xs font-medium cursor-pointer',
                'text-[var(--color-text-body)] focus:outline-none focus:text-[var(--color-text-primary)]',
              )}
            >
              <option value="all">All phones</option>
              <option value="ready">Ready to commit</option>
              <option value="conflicts">Has conflicts</option>
            </select>
            <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 text-[var(--color-text-muted)] pointer-events-none" />
          </div>

          {/* Search */}
          <div className="relative flex-1 max-w-xs">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-[var(--color-text-muted)]" />
            <input
              type="text"
              placeholder="Search brand or model…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={cn(
                'lp-field w-full h-10 pl-7 pr-3 text-xs',
                'text-[var(--color-text-body)] placeholder:text-[var(--color-text-muted)]',
                'focus:outline-none',
              )}
            />
          </div>

          {/* Count */}
          {!isLoading && (
            <span className="text-xs text-[var(--color-text-muted)] ml-auto pr-1">
              {phones.length} phone{phones.length !== 1 ? 's' : ''}
              {filter !== 'all' || search ? ` (filtered from ${data?.total ?? 0})` : ''}
            </span>
          )}
        </div>
      </div>

      {/* Phone list — lp-surface container */}
      <div className="lp-surface overflow-hidden">

        {/* Table header */}
        {!isLoading && phones.length > 0 && (
          <div className="grid grid-cols-[1fr_110px_285px] gap-x-4 px-5 py-3 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-disabled)] border-b border-[var(--color-border)]">
            <span>Phone</span>
            <span>Status</span>
            <span>Gate conditions</span>
          </div>
        )}

        {/* Rows */}
        {isLoading ? (
          <SkeletonRows />
        ) : phones.length === 0 ? (
          <p className="px-5 py-10 text-sm text-[var(--color-text-disabled)] text-center">
            {search || filter !== 'all' ? 'No phones match the current filter' : 'No phones in the queue yet'}
          </p>
        ) : (
          <div>
            {phones.map((p) => (
              <PhoneRow key={p.final_id} phone={p} />
            ))}
          </div>
        )}

      </div>

    </div>
  )
}
