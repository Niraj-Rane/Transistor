'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { evaluateAlerts } from '@/lib/monitoringApi'
import { cn } from '@/lib/utils'
import { Bell } from 'lucide-react'

/**
 * B8 — navbar alert bell.
 *
 * Polls POST /admin/monitoring/alerts/evaluate every 30s. The evaluator measures
 * every enabled rule against live metrics, opens/refreshes events on breach, and
 * auto-clears recovered ones — so the returned open_events count is authoritative
 * and self-healing. The bell badges that count and links to the alerts page.
 *
 * Highest open-event severity drives the badge colour (red = critical, amber =
 * warning/info). When nothing is firing the bell is a quiet muted icon.
 *
 * Any admin can see the bell (the evaluate endpoint is any-admin); only leaders
 * can edit rules on the alerts page itself.
 */

export function AlertBell() {
  const q = useQuery({
    queryKey: ['alerts', 'bell'],
    queryFn: () => evaluateAlerts(),
    refetchInterval: 30_000,
    staleTime: 20_000,
    // A failure here (e.g. transient) must never break the navbar — react-query
    // just keeps the last value and retries on the next interval.
    retry: 1,
  })

  const events = q.data?.open_events ?? []
  const count = events.length
  const hasCritical = events.some((e) => e.severity === 'critical')

  return (
    <Link
      href="/admin/monitoring/alerts"
      className="relative flex items-center justify-center w-8 h-8 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--color-bg-elevated)] transition-colors"
      title={count ? `${count} open alert${count === 1 ? '' : 's'}` : 'Alerts — nothing firing'}
      aria-label={count ? `${count} open alerts` : 'Alerts'}
    >
      <Bell className={cn('w-4 h-4', count > 0 && (hasCritical ? 'text-red-600' : 'text-amber-600'))} />
      {count > 0 && (
        <span
          className={cn(
            'absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full',
            'flex items-center justify-center text-[9px] font-semibold text-white leading-none',
            hasCritical ? 'bg-red-600' : 'bg-amber-500',
          )}
        >
          {count > 9 ? '9+' : count}
        </span>
      )}
    </Link>
  )
}
