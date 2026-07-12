'use client'

import { cn } from '@/lib/utils'
import { Package } from 'lucide-react'

// ── ProductItem — shape returned by GET /admin/products ───────────────────

export interface ProductItem {
  model_id:     number
  brand:        string
  model_name:   string
  launch_date?: string | null
  committed_at?: string | null
  chipset?:     string | null
  display?:     string | null
  ram?:         string | null
  storage?:     string | null
}

interface ProductCardProps {
  product:   ProductItem
  isActive?: boolean
  onClick:   () => void
}

// ── ProductCard ────────────────────────────────────────────────────────────

export function ProductCard({ product, isActive, onClick }: ProductCardProps) {
  const dateStr = product.committed_at
    ? new Date(product.committed_at).toLocaleDateString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric',
      })
    : product.launch_date
      ? new Date(product.launch_date).toLocaleDateString('en-IN', {
          day: '2-digit', month: 'short', year: 'numeric',
        })
      : null

  return (
    <button
      onClick={onClick}
      className={cn(
        'lp-card w-full text-left rounded-xl px-4 py-3.5 transition-all duration-200',
        isActive && 'ring-1 ring-[var(--color-blue-primary)]/45 bg-[var(--lp-blue-soft)]',
      )}
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className={cn(
            'w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0',
            'bg-[var(--color-bg-elevated)] border border-[var(--color-border)]',
          )}>
            <Package className="w-3.5 h-3.5 text-[var(--color-text-disabled)]" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-medium text-[var(--color-text-primary)] truncate">
              {product.model_name}
            </p>
            <p className="text-[11px] text-[var(--color-text-disabled)]">
              {product.brand}
            </p>
          </div>
        </div>
        <span className="text-[10px] font-mono text-[var(--color-text-disabled)] flex-shrink-0 mt-0.5">
          #{product.model_id}
        </span>
      </div>

      {/* Spec pills */}
      {(product.display || product.chipset || product.ram || product.storage) && (
        <div className="flex flex-wrap gap-1 mt-2.5">
          {product.display  && <SpecPill label={product.display} />}
          {product.chipset  && <SpecPill label={product.chipset} />}
          {product.ram      && <SpecPill label={`${product.ram} RAM`} />}
          {product.storage  && <SpecPill label={product.storage} />}
        </div>
      )}

      {/* Date */}
      {dateStr && (
        <p className="text-[10px] text-[var(--color-text-disabled)] mt-2">
          Committed {dateStr}
        </p>
      )}
    </button>
  )
}

function SpecPill({ label }: { label: string }) {
  return (
    <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border border-[var(--color-border-subtle)]">
      {label}
    </span>
  )
}
