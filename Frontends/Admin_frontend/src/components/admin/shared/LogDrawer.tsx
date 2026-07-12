'use client'

import { useLogStore, type LogEntry } from '@/store/logStore'
import { cn } from '@/lib/utils'
import { X, Trash2 } from 'lucide-react'

function statusColor(status: number | null): string {
  if (status === null) return 'text-[var(--color-running)] status-pulse'
  if (status >= 200 && status < 300) return 'text-[var(--color-done)]'
  if (status >= 400 && status < 500) return 'text-[var(--color-partial)]'
  if (status >= 500) return 'text-[var(--color-error)]'
  if (status === 0) return 'text-[var(--color-error)]' // network error
  return 'text-[var(--color-text-muted)]'
}

function methodColor(method: string): string {
  switch (method) {
    case 'GET':    return 'text-[var(--color-running)]'
    case 'POST':   return 'text-[var(--color-done)]'
    case 'PUT':    return 'text-[var(--color-partial)]'
    case 'DELETE': return 'text-[var(--color-error)]'
    default:       return 'text-[var(--color-text-muted)]'
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  return d.toTimeString().slice(0, 8)
}

function LogRow({ entry }: { entry: LogEntry }) {
  return (
    <div className="flex items-center gap-3 px-4 py-2 border-b border-[var(--color-border-subtle)] hover:bg-[var(--color-bg-elevated)] transition-colors text-xs font-mono">
      <span className="text-[var(--color-text-disabled)] w-16 flex-shrink-0">
        {formatTime(entry.startedAt)}
      </span>
      <span className={cn('w-12 flex-shrink-0 font-semibold', methodColor(entry.method))}>
        {entry.method}
      </span>
      <span className="flex-1 text-[var(--color-text-body)] truncate">
        {entry.path}
      </span>
      <span className={cn('w-10 flex-shrink-0 text-right', statusColor(entry.status))}>
        {entry.status === null ? '···' : entry.status === 0 ? 'ERR' : entry.status}
      </span>
      <span className="w-14 flex-shrink-0 text-right text-[var(--color-text-muted)]">
        {entry.durationMs !== null ? `${entry.durationMs}ms` : ''}
      </span>
    </div>
  )
}

export function LogDrawer() {
  const { entries, open, toggleOpen, clear } = useLogStore()

  return (
    <div
      className={cn(
        'fixed left-0 right-0 top-12 z-40',
        'transition-all duration-300 ease-in-out overflow-hidden',
        open
          ? 'glass-heavy max-h-64 border-b border-[var(--color-border)]'
          : 'max-h-0 border-0',
      )}
    >
      {/* Drawer header */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--color-border)]">
        <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
          API Logs
        </span>
        <div className="flex items-center gap-2">
          <button
            onClick={clear}
            className="text-[var(--color-text-disabled)] hover:text-[var(--color-text-muted)] transition-colors"
            title="Clear logs"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={toggleOpen}
            className="text-[var(--color-text-disabled)] hover:text-[var(--color-text-muted)] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Entries */}
      <div className="panel-scroll max-h-48">
        {entries.length === 0 ? (
          <div className="px-4 py-6 text-xs text-[var(--color-text-disabled)] text-center">
            No requests yet
          </div>
        ) : (
          entries.map((e) => <LogRow key={e.id} entry={e} />)
        )}
      </div>
    </div>
  )
}
