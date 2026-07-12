'use client'

import { cn } from '@/lib/utils'

/**
 * Maps a phone_lifecycle track value to a semantic color family.
 * Terminal-good = green, in-flight = blue, blocked/attention = amber,
 * failed = red, not-started/neutral = grey.
 *
 * The mapping is intentionally value-based (not track-based) so the same word
 * ("done", "failed", "running") renders consistently across every column.
 */
const GREEN = new Set([
  'complete', 'done', 'approved', 'committed', 'published',
  'searched', 'transcripts_ready', 'not_applicable',
])
const BLUE = new Set([
  'running', 'searching', 'processing', 'in_review', 'pending', 'binding', 'tracking',
])
const AMBER = new Set([
  'partial', 'staging_blocked', 'ready', 'recommit_pending', 'stale',
])
const RED = new Set(['failed'])
const GREY = new Set([
  'not_started', 'not_ready', 'uncommitted', 'none', 'not_tracked', 'unknown',
])

function familyFor(value: string): 'green' | 'blue' | 'amber' | 'red' | 'grey' {
  if (GREEN.has(value)) return 'green'
  if (BLUE.has(value)) return 'blue'
  if (AMBER.has(value)) return 'amber'
  if (RED.has(value)) return 'red'
  if (GREY.has(value)) return 'grey'
  return 'grey'
}

const FAMILY_CLASSES: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  blue:  'bg-blue-50 text-blue-700 border-blue-200',
  amber: 'bg-amber-50 text-amber-700 border-amber-200',
  red:   'bg-red-50 text-red-700 border-red-200',
  grey:  'bg-slate-50 text-slate-500 border-slate-200',
}

/** Prettify a snake_case status for display: "staging_blocked" -> "Staging blocked". */
export function prettyStatus(value: string): string {
  if (!value) return '—'
  const s = value.replace(/_/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function StatusPill({
  value,
  className,
  dim = false,
}: {
  value: string
  className?: string
  dim?: boolean
}) {
  const family = familyFor(value)
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap',
        FAMILY_CLASSES[family],
        dim && 'opacity-60',
        className,
      )}
      title={prettyStatus(value)}
    >
      {prettyStatus(value)}
    </span>
  )
}

/** A tiny dot version for dense grids where the label would overflow. */
export function StatusDot({ value }: { value: string }) {
  const family = familyFor(value)
  const dot: Record<string, string> = {
    green: 'bg-emerald-500',
    blue:  'bg-blue-500',
    amber: 'bg-amber-500',
    red:   'bg-red-500',
    grey:  'bg-slate-300',
  }
  return (
    <span className="inline-flex items-center gap-1" title={prettyStatus(value)}>
      <span className={cn('w-2 h-2 rounded-full', dot[family])} />
    </span>
  )
}
