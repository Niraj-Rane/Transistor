'use client'

import { useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import { Package, GitCompareArrows, Check, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { PhoneCard, CardVariant } from '@/lib/types'
import { useCompareStore } from '@/store/compareStore'

const VISIBLE_VARIANTS = 2

export function PhoneGridCard({
  card,
  matchingVariants,
  filterActive,
}: {
  card: PhoneCard
  matchingVariants?: CardVariant[]
  filterActive?: boolean
}) {
  const router = useRouter()
  const inCompare = useCompareStore((s) => s.has(card.model_id))
  const isFull = useCompareStore((s) => s.isFull())
  const add = useCompareStore((s) => s.add)
  const remove = useCompareStore((s) => s.remove)
  const [expanded, setExpanded] = useState(false)

  const label = `${card.brand_name ?? ''} ${card.model_name ?? ''}`.trim()

  // All variants for this card (guarded against old/un-rebaked cards).
  const allVariants = card.variants ?? []

  // Which variants to show: when a filter is active, show the matching ones
  // (so the card reflects what passed). Otherwise show all variants.
  const shown = (filterActive && matchingVariants ? matchingVariants : allVariants) ?? []
  const visible = expanded ? shown : shown.slice(0, VISIBLE_VARIANTS)
  const hiddenCount = shown.length - visible.length

  function toggleCompare(e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    if (inCompare) remove(card.model_id)
    else add({ model_id: card.model_id, label })
  }

  const compareDisabled = !inCompare && isFull

  // Navigate to a specific variant's detail page.
  function openVariant(e: React.MouseEvent, v: CardVariant) {
    e.preventDefault()
    e.stopPropagation()
    router.push(`/phone/${card.model_id}?v=${v.index}`)
  }

  // The whole card links to the cheapest shown variant (or base).
  const primaryVariant = shown[0] ?? allVariants[0]
  const cardHref = primaryVariant
    ? `/phone/${card.model_id}?v=${primaryVariant.index}`
    : `/phone/${card.model_id}`

  return (
    <Link
      href={cardHref}
      className="lp-card group relative flex flex-col p-4 fade-slide-in hover:shadow-[var(--shadow-card-hover)] hover:-translate-y-0.5"
    >
      <button
        onClick={toggleCompare}
        disabled={compareDisabled}
        title={compareDisabled ? 'Compare tray is full (max 4)' : inCompare ? 'Remove from compare' : 'Add to compare'}
        className={cn(
          'absolute top-3 right-3 z-10 w-7 h-7 rounded-lg flex items-center justify-center border transition-colors',
          inCompare
            ? 'bg-[var(--lp-blue-soft)] border-[var(--lp-accent)] text-[var(--lp-accent)]'
            : 'bg-[var(--color-bg-surface)] border-[var(--lp-line)] text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] hover:border-[var(--lp-accent)]/50',
          compareDisabled && 'opacity-30 cursor-not-allowed',
        )}
      >
        {inCompare ? <Check className="w-3.5 h-3.5" /> : <GitCompareArrows className="w-3.5 h-3.5" />}
      </button>

      {/* Image */}
      <div className="relative h-32 flex items-center justify-center mb-3">
        {card.photo ? (
          // next/image: lazy-loaded + responsive + format-optimized. `fill` with
          // object-contain preserves the previous max-h-32/contain behaviour
          // inside the fixed-height box; `sizes` reflects the 2/3/4-col grid.
          <Image
            src={card.photo}
            alt={label}
            fill
            sizes="(max-width: 768px) 45vw, (max-width: 1280px) 30vw, 22vw"
            className="object-contain"
          />
        ) : (
          <div className="w-16 h-16 rounded-2xl bg-[var(--color-bg-elevated)] border border-[var(--lp-line)] flex items-center justify-center">
            <Package className="w-7 h-7 text-[var(--color-text-disabled)]" />
          </div>
        )}
      </div>

      {/* Title — brand bumped up for readability */}
      <p className="text-[13px] font-medium text-[var(--color-text-muted)]">{card.brand_name}</p>
      <p className="text-[15px] font-semibold text-[var(--lp-ink)] leading-snug">
        {card.model_name}
      </p>

      {/* Chipset + battery chips */}
      <div className="flex flex-wrap gap-1 mt-2">
        {card.chipset && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border border-[var(--lp-line)]">
            {card.chipset}
          </span>
        )}
        {card.battery?.display && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border border-[var(--lp-line)] tabular-nums">
            {card.battery.display}
          </span>
        )}
      </div>

      {/* Variants — each clickable, links to that variant */}
      <div className="mt-3 flex flex-col gap-1">
        {visible.map((v) => (
          <button
            key={v.index}
            onClick={(e) => openVariant(e, v)}
            className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[var(--lp-paper-2)] border border-[var(--lp-line)] hover:border-[var(--lp-accent)] hover:bg-[var(--lp-accent-soft)] transition-colors text-left"
          >
            <span className="text-[12px] text-[var(--color-text-body)]">{v.label ?? '—'}</span>
            <span className="text-[12px] font-semibold text-[var(--lp-ink)] tabular-nums">
              {v.price_display ?? '—'}
            </span>
          </button>
        ))}

        {hiddenCount > 0 && (
          <button
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setExpanded(true) }}
            className="flex items-center justify-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--color-text-muted)] hover:text-[var(--lp-accent)] transition-colors"
          >
            <ChevronDown className="w-3 h-3" />
            {hiddenCount} more variant{hiddenCount > 1 ? 's' : ''}
          </button>
        )}
      </div>
    </Link>
  )
}
