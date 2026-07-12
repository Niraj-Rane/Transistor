'use client'

import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'

export interface PhoneYouTubeItem {
  brand:              string
  model_name:         string
  url_registry_id:    number
  last_searched_at:   string | null
  search_count:       number
  last_search_status: string | null
  videos_total:       number
  videos_fetched_raw: number
  videos_failed:      number
  videos_not_fetched: number
}

interface PhonesResponse {
  phones: PhoneYouTubeItem[]
}

function searchStatusColor(phone: PhoneYouTubeItem): StatusColor {
  if (!phone.last_searched_at)          return 'pending'
  if (phone.videos_failed > 0 && phone.videos_fetched_raw === 0) return 'error'
  if (phone.videos_not_fetched > 0)     return 'partial'
  if (phone.videos_fetched_raw > 0)     return 'done'
  return 'pending'
}

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
  })
}

interface PhoneTableProps {
  brand:         string | null
  selectedModel: string | null
  onSelect:      (phone: PhoneYouTubeItem) => void
}

function SkeletonRows() {
  return (
    <>
      {Array.from({ length: 5 }).map((_, i) => (
        <div
          key={i}
          className="h-12 rounded-lg bg-[var(--color-bg-elevated)] animate-pulse mx-1 mb-1"
          style={{ opacity: 1 - i * 0.14 }}
        />
      ))}
    </>
  )
}

export function PhoneTable({ brand, selectedModel, onSelect }: PhoneTableProps) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['yt-phones', brand],
    queryFn:  () =>
      adminApi<PhonesResponse>('/admin/youtube/phones', {
        query: { brand: brand! },
      }),
    enabled: !!brand,
  })

  if (!brand) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-text-disabled)]">
        Select a brand from the dropdown above
      </p>
    )
  }
  if (isLoading) return <SkeletonRows />
  if (isError) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-error)]">
        Failed to load phones
      </p>
    )
  }

  const phones = data?.phones ?? []

  if (phones.length === 0) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-text-disabled)]">
        No phones found for {brand}
      </p>
    )
  }

  return (
    <div className="panel-scroll flex-1">
      {/* Header row */}
      <div className="grid grid-cols-[1fr_80px_80px_80px_100px] gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-disabled)] border-b border-[var(--color-border-subtle)]">
        <span>Model</span>
        <span className="text-right">Total</span>
        <span className="text-right">Fetched</span>
        <span className="text-right">Failed</span>
        <span className="text-right">Last search</span>
      </div>

      <div className="space-y-0.5 p-1">
        {phones.map((p) => {
          const isSelected = selectedModel === p.model_name
          return (
            <button
              key={p.url_registry_id}
              onClick={() => onSelect(p)}
              className={cn(
                'w-full text-left rounded-lg transition-all duration-150',
                'grid grid-cols-[1fr_80px_80px_80px_100px] gap-2 px-3 py-2.5 items-center',
                isSelected
                  ? 'glass-blue text-[var(--color-text-primary)]'
                  : 'text-[var(--color-text-body)] hover:bg-[var(--color-bg-elevated)]',
              )}
            >
              {/* Model name + status dot */}
              <span className="flex items-center gap-2 min-w-0">
                <StatusDot color={searchStatusColor(p)} size="sm" />
                <span className="truncate text-sm">{p.model_name}</span>
              </span>

              {/* Videos total */}
              <span className="text-right text-xs text-[var(--color-text-muted)]">
                {p.videos_total}
              </span>

              {/* Fetched */}
              <span className={cn(
                'text-right text-xs',
                p.videos_fetched_raw === p.videos_total && p.videos_total > 0
                  ? 'text-[var(--color-done)]'
                  : 'text-[var(--color-text-muted)]',
              )}>
                {p.videos_fetched_raw}
              </span>

              {/* Failed */}
              <span className={cn(
                'text-right text-xs',
                p.videos_failed > 0
                  ? 'text-[var(--color-error)]'
                  : 'text-[var(--color-text-disabled)]',
              )}>
                {p.videos_failed > 0 ? p.videos_failed : '—'}
              </span>

              {/* Last search date */}
              <span className="text-right text-xs text-[var(--color-text-disabled)]">
                {formatDate(p.last_searched_at)}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
