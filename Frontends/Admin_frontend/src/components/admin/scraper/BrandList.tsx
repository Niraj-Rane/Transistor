'use client'

import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { cn } from '@/lib/utils'

interface BrandsResponse {
  brands: string[]
}

interface BrandListProps {
  selectedBrand: string | null
  onSelect:      (brand: string) => void
}

function ListSkeleton() {
  return (
    <div className="space-y-1.5 p-2">
      {Array.from({ length: 6 }).map((_, i) => (
        <div
          key={i}
          className="h-10 rounded-lg bg-white/[0.02] animate-pulse"
          style={{ opacity: 1 - i * 0.12 }}
        />
      ))}
    </div>
  )
}

export function BrandList({ selectedBrand, onSelect }: BrandListProps) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['scraper-brands'],
    queryFn:  () => adminApi<BrandsResponse>('/admin/brands'),
  })

  if (isLoading) return <ListSkeleton />
  if (isError) {
    return <p className="px-3 py-4 text-sm text-[var(--color-error)]">Failed to load brands</p>
  }

  const brands = data?.brands ?? []

  return (
    <div className="panel-scroll flex-1 space-y-1.5 p-2">
      {brands.map((brand) => {
        const isSelected = selectedBrand === brand
        return (
          <button
            key={brand}
            onClick={() => onSelect(brand)}
            className={cn(
              'frosty-item w-full text-left px-3.5 py-2.5 text-sm',
              'text-white/85 hover:text-white',
              isSelected && 'frosty-item-selected text-white font-medium',
            )}
          >
            {brand}
          </button>
        )
      })}
      {brands.length === 0 && (
        <p className="px-3 py-4 text-sm text-white/40">No brands found</p>
      )}
    </div>
  )
}
