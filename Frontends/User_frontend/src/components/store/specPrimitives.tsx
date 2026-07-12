'use client'

import { cn } from '@/lib/utils'
import type { Val } from '@/lib/types'

export const DASH = '—'

export function fmt(val: Val): string {
  if (val === null || val === undefined || val === '') return DASH
  if (typeof val === 'boolean') return val ? 'Yes' : 'No'
  return String(val)
}

export function Section({ icon: Icon, title, children }: {
  icon: React.ElementType; title: string; children: React.ReactNode
}) {
  return (
    <div className="lp-card px-4 py-3.5">
      <div className="flex items-center gap-2 mb-3">
        <Icon className="w-4 h-4 text-[var(--lp-accent)]" />
        <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--color-text-muted)] font-semibold">
          {title}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">{children}</div>
    </div>
  )
}

export function Row({ label, value }: { label: string; value: Val }) {
  const display = fmt(value)
  const isEmpty = display === DASH
  const lines = !isEmpty && display.includes('\n') ? display.split('\n') : null
  return (
    <div className="grid grid-cols-2 gap-3 items-baseline">
      <span className="text-[12px] text-[var(--color-text-muted)] min-w-0 break-words">{label}</span>
      <span className={cn(
        'text-[13px] text-right min-w-0 break-words',
        isEmpty ? 'text-[var(--color-text-disabled)]' : 'text-[var(--color-text-body)]',
      )}>
        {lines ? lines.map((ln, i) => <div key={i}>{ln}</div>) : display}
      </span>
    </div>
  )
}

export function Divider() {
  return <div className="h-px bg-[var(--lp-line-soft)] my-1" />
}

export const CAMERA_UI_GROUPS = [
  'Core Photography Features',
  'Imaging Controls & Raw / Pro Features',
  'Zoom & Stabilization',
  'Location & Metadata',
  'Video Features',
  'Camera Assistance',
  'AI Features',
  'Special Effects & Filters',
  'Hardware Features',
]
