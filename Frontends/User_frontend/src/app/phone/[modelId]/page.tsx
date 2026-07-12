'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Image from 'next/image'
import {
  Loader2, AlertTriangle, ArrowLeft, Package, GitCompareArrows, Check, ChevronDown,
} from 'lucide-react'
import { userApi } from '@/lib/userApi'
import type { PhoneBlob } from '@/lib/types'
import { LandingNavbar } from '@/components/landing/LandingNavbar'
import { PhoneSpecView } from '@/components/store/PhoneSpecView'
import { CompareTray } from '@/components/store/CompareTray'
import { useCompareStore } from '@/store/compareStore'
import { cn } from '@/lib/utils'

// A blob variant: { ram: "8 GB", storage: "128 GB", price_inr: 25999, base_variant }
type BlobVariant = PhoneBlob['variants'][number]

// Parse the leading integer out of a display string like "8 GB" -> 8.
function leadingInt(s: unknown): number {
  if (typeof s !== 'string') return 0
  const m = s.match(/\d+/)
  return m ? parseInt(m[0], 10) : 0
}

// Order variants the SAME way the card does: base-first, then by price ascending.
// This makes the ?v=<index> deep-link line up with the card's variant order.
function orderVariants(variants: BlobVariant[]): BlobVariant[] {
  return [...variants].sort((a, b) => {
    if (a.base_variant !== b.base_variant) return a.base_variant ? -1 : 1
    return (a.price_inr ?? 0) - (b.price_inr ?? 0)
  })
}

function rupees(n: number | null): string {
  return typeof n === 'number' ? `₹${n.toLocaleString('en-IN')}` : '—'
}

function PhoneDetailInner() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()
  const modelId = Number(params.modelId)
  const variantParam = searchParams.get('v')

  const [spec, setSpec] = useState<PhoneBlob | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedIdx, setSelectedIdx] = useState<number>(0)
  const [dropdownOpen, setDropdownOpen] = useState(false)

  const inCompare = useCompareStore((s) => s.has(modelId))
  const isFull = useCompareStore((s) => s.isFull())
  const add = useCompareStore((s) => s.add)
  const remove = useCompareStore((s) => s.remove)

  useEffect(() => {
    if (Number.isNaN(modelId)) {
      setError('Invalid phone id')
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    userApi<PhoneBlob>(`/products/${modelId}`)
      .then(setSpec)
      .catch((e) => setError(e?.status === 404 ? 'This phone isn’t available yet.' : (e?.message ?? 'Failed to load')))
      .finally(() => setLoading(false))
  }, [modelId])

  const orderedVariants = useMemo(
    () => (spec ? orderVariants(spec.variants) : []),
    [spec],
  )

  // Apply the ?v= deep-link once the spec loads (clamp to valid range).
  useEffect(() => {
    if (!orderedVariants.length) return
    const fromUrl = variantParam !== null ? parseInt(variantParam, 10) : 0
    const clamped = Number.isFinite(fromUrl) ? Math.min(Math.max(fromUrl, 0), orderedVariants.length - 1) : 0
    setSelectedIdx(clamped)
  }, [orderedVariants, variantParam])

  const label = spec ? `${spec.brand ?? ''} ${spec.model_name}`.trim() : ''
  const compareDisabled = !inCompare && isFull
  const sel = orderedVariants[selectedIdx]

  function toggleCompare() {
    if (inCompare) remove(modelId)
    else add({ model_id: modelId, label })
  }

  function selectVariant(i: number) {
    setSelectedIdx(i)
    setDropdownOpen(false)
    // Keep the URL in sync so refresh/share opens the same variant.
    router.replace(`/phone/${modelId}?v=${i}`, { scroll: false })
  }

  return (
    <div className="lp-scene min-h-screen">
      <LandingNavbar app />

      <main className="max-w-3xl mx-auto px-5 sm:px-8 py-6">
        <button
          onClick={() => router.back()}
          className="flex items-center gap-1.5 text-[13px] text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] transition-colors mb-5"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back
        </button>

        {loading && (
          <div className="flex items-center justify-center gap-2 text-[var(--color-text-muted)] py-24">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-sm">Loading specs…</span>
          </div>
        )}

        {!loading && error && (
          <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-[var(--color-error)]/6 border border-[var(--color-error)]/20">
            <AlertTriangle className="w-4 h-4 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
            <p className="text-xs text-[var(--color-error)]">{error}</p>
          </div>
        )}

        {!loading && spec && (
          <>
            <div className="flex items-center gap-4 mb-5">
              <div className="relative w-20 h-20 rounded-2xl bg-[var(--color-bg-surface)] border border-[var(--lp-line)] flex items-center justify-center overflow-hidden flex-shrink-0">
                {spec.photo
                  ? <Image src={spec.photo} alt={label} fill sizes="80px" className="object-contain" />
                  : <Package className="w-8 h-8 text-[var(--color-text-disabled)]" />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-[var(--color-text-muted)]">{spec.brand}</p>
                <h1 className="lp-serif-bold text-[24px] sm:text-[28px] tracking-[-0.02em] text-[var(--lp-ink)] leading-tight">
                  {spec.model_name}
                </h1>
                {spec.launch_date && (
                  <p className="text-[12px] text-[var(--color-text-muted)] mt-0.5">
                    Launched {spec.launch_date}
                  </p>
                )}
              </div>
              <button
                onClick={toggleCompare}
                disabled={compareDisabled}
                className={cn(
                  'flex items-center gap-1.5 text-[13px] font-medium px-3 py-2 rounded-xl border transition-colors flex-shrink-0',
                  inCompare
                    ? 'bg-[var(--lp-blue-soft)] border-[var(--lp-accent)] text-[var(--lp-accent)]'
                    : 'bg-[var(--color-bg-surface)] border-[var(--lp-line)] text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] hover:border-[var(--lp-accent)]/50',
                  compareDisabled && 'opacity-40 cursor-not-allowed',
                )}
              >
                {inCompare ? <Check className="w-3.5 h-3.5" /> : <GitCompareArrows className="w-3.5 h-3.5" />}
                {inCompare ? 'Added' : 'Compare'}
              </button>
            </div>

            {/* Variant selector. Raised stacking context (z-30) so the open
                dropdown sits ABOVE the spec sections below it. */}
            {orderedVariants.length > 0 && (
              <div className="relative z-30 lp-panel-blue p-4 mb-5 flex items-center gap-4">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.12em] text-[var(--color-text-muted)] font-semibold mb-1">
                    Variant
                  </p>
                  <p className="text-lg font-semibold text-[var(--lp-ink)] tabular-nums">
                    {sel ? `${leadingInt(sel.ram)}+${leadingInt(sel.storage)} GB` : '—'}
                  </p>
                </div>

                {/* Price + arrow toggle pushed to the far right */}
                <div className="ml-auto flex items-center gap-3">
                  <div className="text-right">
                    <p className="text-[10px] uppercase tracking-[0.12em] text-[var(--color-text-muted)] font-semibold mb-1">
                      Price
                    </p>
                    <p className="text-lg font-semibold text-[var(--lp-gold-text)] tabular-nums">
                      {rupees(sel?.price_inr ?? null)}
                    </p>
                  </div>

                  {orderedVariants.length > 1 && (
                    <div className="relative">
                      <button
                        onClick={() => setDropdownOpen((o) => !o)}
                        title="Change variant"
                        aria-label="Change variant"
                        className="flex items-center justify-center w-9 h-9 rounded-lg bg-[var(--color-bg-surface)] border border-[var(--lp-line)] text-[var(--color-text-body)] hover:border-[var(--lp-accent)] transition-colors"
                      >
                        <ChevronDown className={cn('w-4 h-4 transition-transform', dropdownOpen && 'rotate-180')} />
                      </button>

                      {dropdownOpen && (
                        <div className="absolute right-0 top-full mt-1 z-50 min-w-[220px] rounded-xl bg-[var(--color-bg-surface)] border border-[var(--lp-line)] overflow-hidden shadow-[var(--shadow-float)]">
                          {orderedVariants.map((v, i) => (
                            <button
                              key={i}
                              onClick={() => selectVariant(i)}
                              className={cn(
                                'w-full flex items-center justify-between gap-3 px-3 py-2 text-left transition-colors',
                                i === selectedIdx
                                  ? 'bg-[var(--lp-blue-soft)] text-[var(--lp-accent)]'
                                  : 'text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]',
                              )}
                            >
                              <span className="text-[13px] tabular-nums">
                                {leadingInt(v.ram)}+{leadingInt(v.storage)} GB
                                {v.base_variant && (
                                  <span className="ml-1.5 text-[10px] text-[var(--color-text-disabled)]">base</span>
                                )}
                              </span>
                              <span className="text-[13px] font-medium tabular-nums">{rupees(v.price_inr)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            <PhoneSpecView spec={spec} selectedVariantIndex={selectedIdx} />
          </>
        )}
      </main>

      <CompareTray />
    </div>
  )
}

export default function PhoneDetailPage() {
  return (
    <Suspense fallback={
      <div className="lp-scene min-h-screen">
        <LandingNavbar app />
        <div className="flex items-center justify-center gap-2 text-[var(--color-text-muted)] py-24">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span className="text-sm">Loading…</span>
        </div>
      </div>
    }>
      <PhoneDetailInner />
    </Suspense>
  )
}
