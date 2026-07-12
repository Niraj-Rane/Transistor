'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Image from 'next/image'
import { Search, X, Package, Plus, Loader2, Check } from 'lucide-react'
import { userApi } from '@/lib/userApi'
import type { FilterIndexResponse, PhoneCard } from '@/lib/types'
import { cn } from '@/lib/utils'

/**
 * Search-to-add picker for the compare page. Loads the lightweight blob-derived
 * card index (GET /products/filter-index), lets the user search by brand /
 * model / chipset, excludes phones already in the comparison, and calls
 * onAdd(model_id) for the chosen phone. The parent owns the URL + cap.
 */
export function ComparePicker({
  open,
  onClose,
  onAdd,
  excludeIds,
  remainingSlots,
}: {
  open: boolean
  onClose: () => void
  onAdd: (modelId: number) => void
  excludeIds: number[]
  remainingSlots: number
}) {
  const [cards, setCards] = useState<PhoneCard[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // Lazy-load the index the first time the picker opens.
  useEffect(() => {
    if (!open || cards || loading) return
    setLoading(true)
    setError(null)
    userApi<FilterIndexResponse>('/products/filter-index', { cache: 'default' })
      .then((res) => setCards(res.phones))
      .catch((e) => setError(e?.message ?? 'Failed to load phones'))
      .finally(() => setLoading(false))
  }, [open, cards, loading])

  // Focus the search box when opened; reset query when closed.
  useEffect(() => {
    if (open) {
      const t = window.setTimeout(() => inputRef.current?.focus(), 50)
      return () => window.clearTimeout(t)
    }
    setQuery('')
  }, [open])

  // Close on Escape.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const excludeSet = useMemo(() => new Set(excludeIds), [excludeIds])

  const results = useMemo(() => {
    if (!cards) return []
    const q = query.trim().toLowerCase()
    const out: PhoneCard[] = []
    for (const c of cards) {
      if (excludeSet.has(c.model_id)) continue
      if (q) {
        const hay = `${c.brand_name ?? ''} ${c.model_name ?? ''} ${c.chipset ?? ''}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      out.push(c)
      if (out.length >= 40) break // cap the rendered list for perf
    }
    return out
  }, [cards, query, excludeSet])

  if (!open) return null

  const full = remainingSlots <= 0

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center p-4 sm:p-8"
      onClick={onClose}
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-[rgba(22,34,60,0.35)] backdrop-blur-sm fade-in" />

      {/* Panel */}
      <div
        className="relative w-full max-w-lg mt-12 sm:mt-20 bg-[var(--color-bg-surface)] rounded-2xl border border-[var(--lp-line)] shadow-[var(--shadow-float)] flex flex-col max-h-[75vh] fade-slide-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header / search */}
        <div className="p-4 border-b border-[var(--lp-line)]">
          <div className="flex items-center justify-between mb-3">
            <h2 className="lp-serif-bold text-[16px] text-[var(--lp-ink)]">
              Add a phone to compare
            </h2>
            <button
              onClick={onClose}
              className="text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--color-text-muted)] pointer-events-none" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by brand, model, or chipset…"
              className="w-full pl-8 pr-7 py-2 rounded-lg text-[13px] bg-[var(--color-bg-surface)] border border-[var(--lp-line)] text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none focus:border-[var(--lp-accent)] focus:ring-2 focus:ring-[var(--lp-accent-soft)] transition-colors"
            />
            {query && (
              <button onClick={() => setQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-disabled)] hover:text-[var(--color-text-muted)]">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {full && (
            <p className="text-[11px] text-[var(--color-amber-hover,var(--color-text-muted))] mt-2">
              You've reached the maximum for this screen size. Remove one to add another.
            </p>
          )}
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto panel-scroll p-2">
          {loading && (
            <div className="flex items-center justify-center gap-2 text-[var(--color-text-muted)] py-12">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span className="text-sm">Loading phones…</span>
            </div>
          )}

          {!loading && error && (
            <p className="text-[12px] text-[var(--color-error)] px-3 py-6 text-center">{error}</p>
          )}

          {!loading && !error && results.length === 0 && (
            <p className="text-[12px] text-[var(--color-text-muted)] px-3 py-10 text-center">
              {query ? 'No phones match your search.' : 'No more phones to add.'}
            </p>
          )}

          {!loading && !error && results.map((c) => {
            const label = `${c.brand_name ?? ''} ${c.model_name ?? ''}`.trim()
            return (
              <button
                key={c.model_id}
                disabled={full}
                onClick={() => { onAdd(c.model_id); if (remainingSlots <= 1) onClose() }}
                className={cn(
                  'w-full flex items-center gap-3 px-2.5 py-2 rounded-lg text-left transition-colors',
                  full
                    ? 'opacity-40 cursor-not-allowed'
                    : 'hover:bg-[var(--lp-accent-soft)]',
                )}
              >
                <div className="relative w-11 h-11 rounded-lg bg-[var(--color-bg-surface)] border border-[var(--lp-line)] flex items-center justify-center overflow-hidden flex-shrink-0">
                  {c.photo
                    ? <Image src={c.photo} alt={label} fill sizes="44px" className="object-contain" />
                    : <Package className="w-5 h-5 text-[var(--color-text-disabled)]" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] text-[var(--color-text-muted)] leading-tight">{c.brand_name}</p>
                  <p className="text-[13px] font-semibold text-[var(--lp-ink)] leading-tight truncate">
                    {c.model_name}
                  </p>
                  {c.chipset && (
                    <p className="text-[10px] text-[var(--color-text-muted)] leading-tight truncate">{c.chipset}</p>
                  )}
                </div>
                <Plus className="w-4 h-4 text-[var(--lp-accent)] flex-shrink-0" />
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
