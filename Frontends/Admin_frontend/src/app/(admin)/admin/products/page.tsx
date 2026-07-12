'use client'

import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { ProductSearchBar } from '@/components/admin/products/ProductSearchBar'
import { ProductCard, type ProductItem } from '@/components/admin/products/ProductCard'
import { ProductSpecView } from '@/components/admin/products/ProductSpecView'
import { cn } from '@/lib/utils'
import { Loader2, Package, AlertTriangle } from 'lucide-react'

// ── ProductsPage ───────────────────────────────────────────────────────────

export default function ProductsPage() {
  const searchParams  = useSearchParams()
  const modelIdParam  = searchParams.get('model_id')
  const activeModelId = modelIdParam ? parseInt(modelIdParam, 10) : null

  const [products, setProducts] = useState<ProductItem[]>([])
  const [loading,  setLoading]  = useState(true)
  const [error,    setError]    = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [brand,  setBrand]  = useState<string | null>(null)

  // ── Fetch product list ─────────────────────────────────────────────────
  useEffect(() => {
    setLoading(true)
    setError(null)
    adminApi<ProductItem[]>('/admin/products')
      .then(setProducts)
      .catch((e) => {
        // Classify (backend unreachable / 500 / not found) and log to history.
        const parsed = reportError(e, '/admin/products', { context: 'Products' })
        setError(parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title)
      })
      .finally(() => setLoading(false))
  }, [])

  // ── Derive brand list from real data ───────────────────────────────────
  const brands = useMemo(
    () => [...new Set(products.map((p) => p.brand))].sort(),
    [products],
  )

  // ── Filter ─────────────────────────────────────────────────────────────
  const filtered = useMemo(() => {
    let list = products
    if (brand)  list = list.filter((p) => p.brand === brand)
    if (search) list = list.filter((p) =>
      p.model_name.toLowerCase().includes(search.toLowerCase()) ||
      p.brand.toLowerCase().includes(search.toLowerCase()),
    )
    return list
  }, [products, brand, search])

  const activeProduct = activeModelId
    ? (products.find((p) => p.model_id === activeModelId) ?? null)
    : null

  // ── URL helpers ────────────────────────────────────────────────────────
  function setActiveModel(id: number | null) {
    const url = new URL(window.location.href)
    if (id === null) {
      url.searchParams.delete('model_id')
    } else {
      url.searchParams.set('model_id', String(id))
    }
    window.history.pushState({}, '', url.toString())
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 pt-[7vh] pb-10 min-h-[calc(100vh-3rem)]">

      {/* Title block */}
      <header className="text-center mb-8">
        <span className="lp-warm-chip">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
          Production catalog
        </span>
        <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
          Products
        </h1>
        <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-md mx-auto" style={{ textWrap: 'pretty' }}>
          Every phone that has cleared review and been committed to the main database.
        </p>
      </header>

      {/* Error banner */}
      {error && (
        <div className={cn(
          'flex items-start gap-3 px-4 py-3.5 rounded-xl mb-6',
          'bg-[var(--color-error)]/6 border border-[var(--color-error)]/20',
        )}>
          <AlertTriangle className="w-4 h-4 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
          <p className="text-xs text-[var(--color-error)]">{error}</p>
        </div>
      )}

      {/* Search bar — only when data is loaded */}
      {!loading && !error && (
        <div className="mb-5">
          <ProductSearchBar
            search={search}
            brand={brand}
            brands={brands}
            onSearchChange={setSearch}
            onBrandChange={setBrand}
          />
        </div>
      )}

      {/* Loading state */}
      {loading && (
        <div className="flex items-center justify-center py-24 gap-2 text-[var(--color-text-muted)]">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span className="text-sm">Loading products…</span>
        </div>
      )}

      {/* Main layout: list + optional detail panel */}
      {!loading && !error && (
        <div className={cn(
          'flex gap-5',
          activeModelId ? 'items-start' : '',
        )}>

          {/* ── Product grid / list ──────────────────────────────── */}
          <div className={cn(
            activeModelId
              ? 'flex flex-col gap-2 w-80 flex-shrink-0'
              : 'flex-1 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3',
          )}>
            {filtered.length === 0 ? (
              <div className="col-span-full flex flex-col items-center justify-center py-20 gap-3 text-[var(--color-text-muted)]">
                <Package className="w-10 h-10 opacity-25" />
                <p className="text-sm">
                  {search || brand
                    ? 'No products match your filters'
                    : 'No committed products yet'}
                </p>
              </div>
            ) : (
              filtered.map((product) => (
                <ProductCard
                  key={product.model_id}
                  product={product}
                  isActive={activeModelId === product.model_id}
                  onClick={() => {
                    setActiveModel(
                      activeModelId === product.model_id ? null : product.model_id,
                    )
                  }}
                />
              ))
            )}
          </div>

          {/* ── Detail / spec panel ─────────────────────────────── */}
          {activeModelId && (
            <div className={cn(
              'flex-1 lp-surface px-5 py-5 min-h-[600px]',
              'sticky top-20',
            )}>
              <ProductSpecView
                modelId={activeModelId}
                product={activeProduct}
              />
            </div>
          )}

        </div>
      )}
    </div>
  )
}
