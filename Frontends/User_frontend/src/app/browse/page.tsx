'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Loader2, AlertTriangle, SearchX, Search, X } from 'lucide-react'
import { userApi } from '@/lib/userApi'
import type {
  FilterIndexResponse, PhoneCard, BrandsResponse, BrandEntry, CardVariant,
} from '@/lib/types'
import { LandingNavbar } from '@/components/landing/LandingNavbar'
import { PhoneGridCard } from '@/components/store/PhoneGridCard'
import { RangeFilter, SteppedRangeFilter, BrandFilter } from '@/components/store/Filters'
import { CompareTray } from '@/components/store/CompareTray'

// Canonical discrete sets for the stepped sliders (per Sanket's spec).
const RAM_VALUES     = [1, 2, 3, 4, 6, 8, 12, 16, 24]
const STORAGE_VALUES = [16, 32, 64, 128, 256, 512, 1024, 2048]

const storageLabel = (gb: number) => (gb >= 1024 ? `${gb / 1024} TB` : `${gb} GB`)

function floorTo(n: number, step: number) { return Math.floor(n / step) * step }
function ceilTo(n: number, step: number)  { return Math.ceil(n / step) * step }

interface ContinuousBounds { min: number; max: number; step: number }

function priceBoundsFrom(cards: PhoneCard[]): ContinuousBounds {
  const all = cards.flatMap((c) => (c.variants ?? []).map((v) => v.price)).filter((n): n is number => typeof n === 'number')
  if (all.length === 0) return { min: 0, max: 200000, step: 1000 }
  // reduce instead of Math.min(...all)/Math.max(...all): a spread over a large
  // array is O(n) argument-passing and can blow the call-stack argument limit
  // once the catalog has thousands of variant prices.
  let mn = all[0], mx = all[0]
  for (const n of all) { if (n < mn) mn = n; if (n > mx) mx = n }
  const lo = floorTo(mn, 1000)
  const hi = ceilTo(mx, 1000)
  return { min: lo, max: hi === lo ? lo + 1000 : hi, step: 1000 }
}

function batteryBoundsFrom(cards: PhoneCard[]): ContinuousBounds {
  const all = cards.map((c) => c.battery?.raw).filter((n): n is number => typeof n === 'number')
  if (all.length === 0) return { min: 0, max: 10000, step: 100 }
  let mn = all[0], mx = all[0]
  for (const n of all) { if (n < mn) mn = n; if (n > mx) mx = n }
  const lo = floorTo(mn, 100)
  const hi = ceilTo(mx, 100)
  return { min: lo, max: hi === lo ? lo + 100 : hi, step: 100 }
}

export default function BrowsePage() {
  const [cards, setCards] = useState<PhoneCard[] | null>(null)
  const [brands, setBrands] = useState<BrandEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Filter state
  const [search, setSearch] = useState('')
  const [selectedBrands, setSelectedBrands] = useState<Set<string>>(new Set())
  const [price, setPrice]     = useState<[number, number] | null>(null)
  const [ram, setRam]         = useState<[number, number]>([RAM_VALUES[0], RAM_VALUES[RAM_VALUES.length - 1]])
  const [storage, setStorage] = useState<[number, number]>([STORAGE_VALUES[0], STORAGE_VALUES[STORAGE_VALUES.length - 1]])
  const [battery, setBattery] = useState<[number, number] | null>(null)

  // Load filter index + brands together.
  useEffect(() => {
    setLoading(true)
    Promise.all([
      userApi<FilterIndexResponse>('/products/filter-index', { cache: 'default' }),
      userApi<BrandsResponse>('/products/brands', { cache: 'default' }).catch(() => ({ count: 0, brands: [] as BrandEntry[] })),
    ])
      .then(([idx, br]) => {
        setCards(idx.phones)
        setBrands(br.brands)
      })
      .catch((e) => setError(e?.message ?? 'Failed to load phones'))
      .finally(() => setLoading(false))
  }, [])

  const priceBounds   = useMemo(() => priceBoundsFrom(cards ?? []), [cards])
  const batteryBounds = useMemo(() => batteryBoundsFrom(cards ?? []), [cards])

  // Per-brand committed-phone counts, derived client-side from the already-loaded
  // filter-index (each card carries brand_name). This replaces a second full
  // catalog read the backend used to do just to tally these counts.
  const brandCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const c of cards ?? []) {
      const b = c.brand_name
      if (b) m.set(b, (m.get(b) ?? 0) + 1)
    }
    return m
  }, [cards])

  useEffect(() => { if (cards && !price)   setPrice([priceBounds.min, priceBounds.max]) }, [cards, priceBounds, price])
  useEffect(() => { if (cards && !battery) setBattery([batteryBounds.min, batteryBounds.max]) }, [cards, batteryBounds, battery])

  // Is a given filter at its full default range? (Then it's inactive — don't filter.)
  const priceActive   = !!price && (price[0] > priceBounds.min || price[1] < priceBounds.max)
  const batteryActive = !!battery && (battery[0] > batteryBounds.min || battery[1] < batteryBounds.max)
  const ramActive     = ram[0] > RAM_VALUES[0] || ram[1] < RAM_VALUES[RAM_VALUES.length - 1]
  const storageActive = storage[0] > STORAGE_VALUES[0] || storage[1] < STORAGE_VALUES[STORAGE_VALUES.length - 1]

  // Does a single VARIANT pass the active variant-level filters?
  function variantPasses(v: CardVariant): boolean {
    if (priceActive && price) {
      if (v.price === null || v.price < price[0] || v.price > price[1]) return false
    }
    if (ramActive) {
      if (v.ram === null || v.ram < ram[0] || v.ram > ram[1]) return false
    }
    if (storageActive) {
      if (v.storage === null || v.storage < storage[0] || v.storage > storage[1]) return false
    }
    return true
  }

  // For each phone, compute which variants pass; the phone shows if any do.
  // We attach the matching variants so the card can display them.
  const filtered = useMemo(() => {
    if (!cards) return [] as Array<{ card: PhoneCard; matching: CardVariant[] }>
    const q = search.trim().toLowerCase()
    const out: Array<{ card: PhoneCard; matching: CardVariant[] }> = []

    for (const c of cards) {
      const cVariants = c.variants ?? []
      if (q) {
        const hay = `${c.brand_name ?? ''} ${c.model_name ?? ''} ${c.chipset ?? ''}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      if (selectedBrands.size > 0 && (!c.brand_name || !selectedBrands.has(c.brand_name))) continue
      if (batteryActive && battery) {
        const braw = c.battery?.raw
        if (braw !== null && braw !== undefined && (braw < battery[0] || braw > battery[1])) continue
      }
      const variantFilterActive = priceActive || ramActive || storageActive
      const matching = variantFilterActive ? cVariants.filter(variantPasses) : cVariants
      if (variantFilterActive && matching.length === 0) continue
      out.push({ card: c, matching })
    }
    return out
  }, [cards, search, selectedBrands, price, ram, storage, battery,
      priceActive, ramActive, storageActive, batteryActive])

  function toggleBrand(b: string) {
    setSelectedBrands((prev) => {
      const next = new Set(prev)
      if (next.has(b)) next.delete(b)
      else next.add(b)
      return next
    })
  }

  function resetFilters() {
    setSearch('')
    setSelectedBrands(new Set())
    setPrice([priceBounds.min, priceBounds.max])
    setBattery([batteryBounds.min, batteryBounds.max])
    setRam([RAM_VALUES[0], RAM_VALUES[RAM_VALUES.length - 1]])
    setStorage([STORAGE_VALUES[0], STORAGE_VALUES[STORAGE_VALUES.length - 1]])
  }

  const variantFilterActive = priceActive || ramActive || storageActive

  return (
    <div className="lp-scene min-h-screen">
      <LandingNavbar app />

      <main className="max-w-[1400px] mx-auto px-5 sm:px-8 py-8">
        <div className="mb-8">
          <h1 className="lp-serif-bold text-[28px] sm:text-[34px] leading-none tracking-[-0.02em] text-[var(--lp-ink)]">
            Browse <span className="text-[var(--lp-gold-text)]">phones</span>
          </h1>
          <p className="text-[14px] text-[var(--color-text-body)] mt-2 max-w-[60ch]">
            Filter by brand, price, RAM, storage and battery. Not sure what you want?{' '}
            <Link href="/find" className="text-[var(--lp-accent)] font-medium hover:underline">Try Find my phone.</Link>
          </p>
        </div>

        {loading && (
          <div className="flex items-center justify-center gap-2 text-[var(--color-text-muted)] py-24">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-sm">Loading phones…</span>
          </div>
        )}

        {!loading && error && (
          <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-[var(--color-error)]/8 border border-[var(--color-error)]/25 max-w-lg">
            <AlertTriangle className="w-4 h-4 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-[13px] text-[var(--color-error)] font-semibold">Couldn’t load the catalog</p>
              <p className="text-[13px] text-[var(--color-text-muted)] mt-1">{error}</p>
            </div>
          </div>
        )}

        {!loading && !error && cards && (
          <div className="flex flex-col lg:flex-row gap-6">
            <aside className="lg:w-64 flex-shrink-0">
              <div className="lp-surface p-5 flex flex-col gap-6 lg:sticky lg:top-20">
                <div className="flex items-center justify-between">
                  <span className="lp-serif-bold text-[16px] text-[var(--lp-ink)]">Filters</span>
                  <button
                    onClick={resetFilters}
                    className="text-[12px] text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] transition-colors"
                  >
                    Reset
                  </button>
                </div>

                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--color-text-muted)] pointer-events-none" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search…"
                    className="w-full pl-8 pr-7 py-2 rounded-lg text-[13px] bg-[var(--color-bg-surface)] border border-[var(--lp-line)] text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none focus:border-[var(--lp-accent)] focus:ring-2 focus:ring-[var(--lp-accent-soft)] transition-colors"
                  />
                  {search && (
                    <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-disabled)] hover:text-[var(--color-text-muted)]">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {brands.length > 0 && (
                  <BrandFilter
                    brands={brands.map((b) => ({ name: b.brand_name, count: brandCounts.get(b.brand_name) ?? 0 }))}
                    selected={selectedBrands}
                    onToggle={toggleBrand}
                  />
                )}

                {price && (
                  <RangeFilter
                    label="Price" min={priceBounds.min} max={priceBounds.max} step={priceBounds.step}
                    value={price} onChange={setPrice}
                    format={(n) => `₹${n.toLocaleString('en-IN')}`}
                  />
                )}

                <SteppedRangeFilter
                  label="RAM" values={RAM_VALUES} value={ram} onChange={setRam}
                  format={(n) => `${n} GB`}
                />

                <SteppedRangeFilter
                  label="Storage" values={STORAGE_VALUES} value={storage} onChange={setStorage}
                  format={storageLabel}
                />

                {battery && (
                  <RangeFilter
                    label="Battery" unit="mAh" min={batteryBounds.min} max={batteryBounds.max}
                    step={batteryBounds.step} value={battery} onChange={setBattery}
                  />
                )}
              </div>
            </aside>

            <section className="flex-1 min-w-0">
              <p className="text-[12px] text-[var(--color-text-muted)] mb-3 tabular-nums">
                {filtered.length} of {cards.length} phones
              </p>

              {filtered.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-24 text-[var(--color-text-muted)]">
                  <SearchX className="w-8 h-8 text-[var(--color-text-disabled)]" />
                  <p className="text-[14px]">No phones match these filters.</p>
                  <button onClick={resetFilters} className="text-[13px] font-medium text-[var(--lp-accent)] hover:underline">
                    Reset filters
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4">
                  {filtered.map(({ card, matching }) => (
                    <PhoneGridCard
                      key={card.model_id}
                      card={card}
                      matchingVariants={matching}
                      filterActive={variantFilterActive}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      <CompareTray />
    </div>
  )
}
