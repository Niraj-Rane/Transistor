import { cn } from '@/lib/utils'

export type StatusColor =
  | 'pending'
  | 'running'
  | 'partial'
  | 'raw'
  | 'done'
  | 'error'
  | 'conflict'
  | 'ai'

interface StatusDotProps {
  color: StatusColor
  size?: 'sm' | 'md'
  className?: string
}

const colorMap: Record<StatusColor, string> = {
  pending:  'bg-[var(--color-pending)]',
  running:  'bg-[var(--color-running)]',
  partial:  'bg-[var(--color-partial)]',
  raw:      'bg-[var(--color-raw)]',
  done:     'bg-[var(--color-done)]',
  error:    'bg-[var(--color-error)]',
  conflict: 'bg-[var(--color-conflict)]',
  ai:       'bg-[var(--color-ai)]',
}

const sizeMap = {
  sm: 'w-1.5 h-1.5',
  md: 'w-2 h-2',
}

export function StatusDot({ color, size = 'md', className }: StatusDotProps) {
  return (
    <span
      className={cn(
        'inline-block rounded-full flex-shrink-0',
        sizeMap[size],
        colorMap[color],
        color === 'running' && 'status-pulse',
        className,
      )}
    />
  )
}
