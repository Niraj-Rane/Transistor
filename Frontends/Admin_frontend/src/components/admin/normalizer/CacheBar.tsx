'use client'

import { useState } from 'react'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { cn } from '@/lib/utils'
import { RefreshCw, CheckCircle, XCircle } from 'lucide-react'

interface CacheBarProps {
  onRefreshed?: () => void
  iconOnly?:    boolean
}

type RefreshState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'done';  message: string }
  | { kind: 'error'; message: string }

export function CacheBar({ onRefreshed, iconOnly }: CacheBarProps) {
  const [state, setState] = useState<RefreshState>({ kind: 'idle' })

  async function handleRefresh() {
    setState({ kind: 'loading' })
    try {
      const res = await adminApi<{ message: string }>('/extraction/cache/refresh', {
        method: 'POST',
      })
      setState({ kind: 'done', message: res.message })
      onRefreshed?.()
    } catch (err) {
      // In icon-only mode the message isn't visible on the button, so classify
      // and report it to the persistent error panel/history with the real cause.
      const parsed = reportError(err, '/extraction/cache/refresh', { context: 'Normalizer' })
      setState({ kind: 'error', message: parsed.title })
    }
  }

  // ── Icon-only mode (used in normalizer action row) ──────────────────────
  if (iconOnly) {
    return (
      <button
        onClick={handleRefresh}
        disabled={state.kind === 'loading'}
        title="Refresh the lookup cache before normalising (if new lookup values were seeded)"
        className={cn(
          'lp-btn-ghost flex items-center justify-center w-12 h-12 !rounded-full',
          state.kind === 'loading' && 'cursor-wait',
          state.kind === 'error'   && 'border-[var(--color-error)]/50 text-[var(--color-error)]',
          state.kind === 'done'    && 'border-[var(--color-done)]/50 text-[var(--color-done)]',
        )}
      >
        {state.kind === 'done' ? (
          <CheckCircle className="w-5 h-5" />
        ) : state.kind === 'error' ? (
          <XCircle className="w-5 h-5" />
        ) : (
          <RefreshCw className={cn('w-5 h-5', state.kind === 'loading' && 'animate-spin')} />
        )}
      </button>
    )
  }

  // ── Full bar mode (legacy, kept for other consumers) ──────────────────────
  return (
    <div className={cn(
      'flex items-center justify-between px-4 py-2.5 rounded-lg border',
      state.kind === 'error'
        ? 'bg-[var(--color-error)]/10 border-[var(--color-error)]/20'
        : 'bg-[var(--color-bg-elevated)] border-[var(--color-border)]',
    )}>
      <div className="flex items-center gap-3">
        <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
          Lookup Cache
        </span>
        {state.kind === 'done' && (
          <span className="flex items-center gap-1.5 text-xs text-[var(--color-done)]">
            <CheckCircle className="w-3 h-3" />
            {state.message}
          </span>
        )}
        {state.kind === 'error' && (
          <span className="text-xs text-[var(--color-error)]">{state.message}</span>
        )}
        {state.kind === 'idle' && (
          <span className="text-xs text-[var(--color-text-disabled)]">
            Refresh before normalising if new lookup values were seeded
          </span>
        )}
      </div>
      <button
        onClick={handleRefresh}
        disabled={state.kind === 'loading'}
        className={cn(
          'flex items-center gap-1.5 h-7 px-3 rounded-md text-xs font-medium transition-all duration-150 border',
          state.kind === 'loading'
            ? 'opacity-50 cursor-wait border-[var(--color-border)] text-[var(--color-text-disabled)]'
            : 'border-[var(--color-border)] text-[var(--color-text-body)] hover:bg-[var(--color-bg-base)] hover:border-[var(--color-blue-primary)] hover:text-[var(--color-blue-primary)]',
        )}
      >
        <RefreshCw className={cn('w-3 h-3', state.kind === 'loading' && 'animate-spin')} />
        {state.kind === 'loading' ? 'Refreshing…' : 'Refresh Cache'}
      </button>
    </div>
  )
}
