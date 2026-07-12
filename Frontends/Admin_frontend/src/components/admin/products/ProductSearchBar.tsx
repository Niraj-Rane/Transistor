'use client'

import { useState, useRef, useEffect } from 'react'
import { cn } from '@/lib/utils'
import { Search, X, ChevronDown } from 'lucide-react'

interface ProductSearchBarProps {
  search:         string
  brand:          string | null
  brands:         string[]           // real brand list from API
  onSearchChange: (v: string) => void
  onBrandChange:  (v: string | null) => void
}

// ── ProductSearchBar ───────────────────────────────────────────────────────

export function ProductSearchBar({
  search,
  brand,
  brands,
  onSearchChange,
  onBrandChange,
}: ProductSearchBarProps) {
  const [brandOpen, setBrandOpen] = useState(false)
  const brandRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!brandOpen) return
    function handler(e: MouseEvent) {
      if (brandRef.current && !brandRef.current.contains(e.target as Node)) {
        setBrandOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [brandOpen])

  return (
    <div className="flex items-center gap-3">

      {/* Search input */}
      <div className="relative flex-1">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-text-disabled)] pointer-events-none" />
        <input
          type="text"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search by model name…"
          className={cn(
            'w-full pl-9 pr-4 py-2.5 rounded-xl text-sm',
            'bg-[var(--color-bg-surface)] border border-[var(--color-border)]',
            'text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)]',
            'focus:outline-none focus:border-[var(--color-blue-primary)]/40 transition-colors',
          )}
        />
        {search && (
          <button
            onClick={() => onSearchChange('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--color-text-disabled)] hover:text-[var(--color-text-muted)] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Brand filter — only shown if more than one brand exists */}
      {brands.length > 1 && (
        <div ref={brandRef} className="relative flex-shrink-0">
          <button
            onClick={() => setBrandOpen((v) => !v)}
            className={cn(
              'flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-sm transition-colors border',
              brand
                ? 'bg-[var(--color-blue-primary)]/10 text-[var(--color-blue-primary)] border-[var(--color-blue-primary)]/30'
                : 'bg-[var(--color-bg-surface)] text-[var(--color-text-muted)] border-[var(--color-border)] hover:border-[var(--color-blue-primary)]/30 hover:text-[var(--color-text-body)]',
            )}
          >
            <span>{brand ?? 'All brands'}</span>
            <ChevronDown className={cn('w-3.5 h-3.5 transition-transform', brandOpen && 'rotate-180')} />
          </button>

          {brandOpen && (
            <div className={cn(
              'absolute right-0 top-full mt-1.5 z-30 w-44 rounded-xl overflow-hidden',
              'bg-[var(--color-bg-surface)] border border-[var(--color-border)] shadow-xl',
            )}>
              <button
                onClick={() => { onBrandChange(null); setBrandOpen(false) }}
                className={cn(
                  'w-full text-left px-3.5 py-2 text-sm transition-colors',
                  !brand
                    ? 'text-[var(--color-blue-primary)] bg-[var(--color-blue-primary)]/8'
                    : 'text-[var(--color-text-muted)] hover:bg-[var(--lp-accent-soft)] hover:text-[var(--color-text-body)]',
                )}
              >
                All brands
              </button>
              <div className="h-px bg-[var(--color-border-subtle)]" />
              <div className="max-h-56 overflow-y-auto panel-scroll-light">
                {brands.map((b) => (
                  <button
                    key={b}
                    onClick={() => { onBrandChange(b); setBrandOpen(false) }}
                    className={cn(
                      'w-full text-left px-3.5 py-2 text-sm transition-colors',
                      brand === b
                        ? 'text-[var(--color-blue-primary)] bg-[var(--color-blue-primary)]/8'
                        : 'text-[var(--color-text-muted)] hover:bg-[var(--lp-accent-soft)] hover:text-[var(--color-text-body)]',
                    )}
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
