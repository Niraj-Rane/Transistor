'use client'

import { useQuery } from '@tanstack/react-query'
import { fetchPresence } from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'

/**
 * B7 — reusable admin presence indicator.
 *
 * Drop <PresenceDot username="niraj" /> (or adminId=...) anywhere an admin name
 * appears. It reads the shared presence map (cached + refetched every 20s via
 * react-query, so many dots on one page share ONE request) and shows a green
 * dot when the admin is online, a hollow grey dot otherwise. The dot's title
 * carries the last-active time.
 *
 * withLabel renders "· online" / "· 3m ago" text next to the dot.
 */

function lastActive(iso: string | null | undefined): string {
  if (!iso) return 'offline'
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return 'offline'
  const secs = Math.floor((Date.now() - then) / 1000)
  if (secs < 60) return 'online'
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export function usePresence() {
  return useQuery({
    queryKey: ['monitoring', 'presence'],
    queryFn: () => fetchPresence(10),
    refetchInterval: 20_000,
    staleTime: 15_000,
  })
}

export function PresenceDot({
  username,
  adminId,
  withLabel = false,
  className,
}: {
  username?: string | null
  adminId?: string | null
  withLabel?: boolean
  className?: string
}) {
  const { data } = usePresence()

  let entry = undefined
  if (data) {
    if (adminId && data.by_id[adminId]) entry = data.by_id[adminId]
    else if (username && data.by_username[username]) entry = data.by_username[username]
  }
  const online = Boolean(entry?.online)
  const label = online ? 'online' : lastActive(entry?.last_seen_at)

  return (
    <span className={cn('inline-flex items-center gap-1', className)} title={`Admin activity: ${label}`}>
      <span
        className={cn(
          'w-2 h-2 rounded-full flex-shrink-0',
          online ? 'bg-emerald-500' : 'bg-transparent border border-[var(--color-text-muted)]/40',
        )}
      />
      {withLabel && <span className="text-[10px] text-[var(--color-text-muted)]">{label}</span>}
    </span>
  )
}
