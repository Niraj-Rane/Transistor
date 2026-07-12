import { cn } from '@/lib/utils'
import { StatusDot, type StatusColor } from './StatusDot'

interface StatusBadgeProps {
  color: StatusColor
  label: string
  className?: string
}

const labelColorMap: Record<StatusColor, string> = {
  pending:  'text-[var(--color-pending)]',
  running:  'text-[var(--color-running)]',
  partial:  'text-[var(--color-partial)]',
  raw:      'text-[var(--color-raw)]',
  done:     'text-[var(--color-done)]',
  error:    'text-[var(--color-error)]',
  conflict: 'text-[var(--color-conflict)]',
  ai:       'text-[var(--color-ai)]',
}

export function StatusBadge({ color, label, className }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-medium',
        labelColorMap[color],
        className,
      )}
    >
      <StatusDot color={color} size="sm" />
      {label}
    </span>
  )
}
