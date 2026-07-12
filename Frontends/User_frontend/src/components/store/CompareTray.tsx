'use client'

import { useRouter } from 'next/navigation'
import { GitCompareArrows, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useCompareStore } from '@/store/compareStore'

export function CompareTray() {
  const items = useCompareStore((s) => s.items)
  const remove = useCompareStore((s) => s.remove)
  const clear = useCompareStore((s) => s.clear)
  const router = useRouter()

  if (items.length === 0) return null

  function go() {
    const ids = items.map((i) => i.model_id).join(',')
    router.push(`/compare?ids=${ids}`)
  }

  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 fade-slide-in">
      <div className="rounded-2xl px-3 py-2.5 flex items-center gap-3 bg-[var(--color-bg-surface)] border border-[var(--lp-line)] shadow-[var(--shadow-float)]">
        <span className="text-[11px] uppercase tracking-[0.12em] font-semibold text-[var(--color-text-muted)] pl-1">
          Compare
        </span>

        <div className="flex items-center gap-1.5">
          {items.map((it) => (
            <span
              key={it.model_id}
              className="flex items-center gap-1.5 text-[12px] px-2 py-1 rounded-lg bg-[var(--color-bg-elevated)] border border-[var(--lp-line)] text-[var(--color-text-body)]"
            >
              {it.label}
              <button
                onClick={() => remove(it.model_id)}
                className="text-[var(--color-text-muted)] hover:text-[var(--color-error)] transition-colors"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>

        <button
          onClick={clear}
          className="text-[11px] text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] transition-colors"
        >
          Clear
        </button>

        <button
          onClick={go}
          disabled={items.length < 2}
          className={cn(
            'flex items-center gap-1.5 text-[13px] px-3.5 py-1.5 rounded-xl',
            items.length < 2
              ? 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] cursor-not-allowed font-medium'
              : 'lp-btn-blue',
          )}
        >
          <GitCompareArrows className="w-3.5 h-3.5" />
          Compare {items.length}
        </button>
      </div>
    </div>
  )
}
