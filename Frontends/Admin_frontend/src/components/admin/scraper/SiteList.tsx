'use client'

import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'

export type SiteStatus =
  | 'not_scraped'
  | 'currently_scraping'
  | 'scraped_raw'
  | 'stored_mainDB'

export interface SiteItem {
  site_name:    string
  display_name: string
  status:       SiteStatus
  badge_color:  string
}

interface SitesResponse {
  sites: SiteItem[]
}

const SITE_STATUS_COLOR: Record<SiteStatus, StatusColor> = {
  not_scraped:        'error',
  currently_scraping: 'running',
  scraped_raw:        'raw',
  stored_mainDB:      'done',
}

const SITE_STATUS_LABEL: Record<SiteStatus, string> = {
  not_scraped:        'Not scraped',
  currently_scraping: 'Scraping…',
  scraped_raw:        'Scraped',
  stored_mainDB:      'In DB',
}

interface SiteListProps {
  brand:        string | null
  model:        string | null
  selectedSite: string | null
  onSelect:     (site: SiteItem) => void
}

export function SiteList({ brand, model, selectedSite, onSelect }: SiteListProps) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['scraper-sites', brand, model],
    queryFn:  () =>
      adminApi<SitesResponse>('/admin/sites', {
        query: { brand: brand!, model: model! },
      }),
    enabled: !!brand && !!model,
  })

  if (!brand || !model) {
    return <p className="px-3 py-4 text-sm text-white/40">← Select a model</p>
  }
  if (isLoading) {
    return (
      <div className="space-y-1.5 p-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            key={i}
            className="h-10 rounded-lg bg-white/[0.02] animate-pulse"
            style={{ opacity: 1 - i * 0.2 }}
          />
        ))}
      </div>
    )
  }
  if (isError) {
    return <p className="px-3 py-4 text-sm text-[var(--color-error)]">Failed to load sites</p>
  }

  const sites = data?.sites ?? []

  return (
    <div className="panel-scroll flex-1 space-y-1.5 p-2">
      {sites.map((s) => {
        const isSelected = selectedSite === s.site_name
        return (
          <button
            key={s.site_name}
            onClick={() => onSelect(s)}
            className={cn(
              'frosty-item w-full text-left px-3.5 py-2.5 text-sm',
              'flex items-center gap-2.5',
              'text-white/85 hover:text-white',
              isSelected && 'frosty-item-selected text-white font-medium',
            )}
          >
            <StatusDot color={SITE_STATUS_COLOR[s.status]} size="sm" />
            <span className="flex-1">{s.display_name}</span>
            <span className="text-[10px] text-white/40">
              {SITE_STATUS_LABEL[s.status]}
            </span>
          </button>
        )
      })}
      {sites.length === 0 && (
        <p className="px-3 py-4 text-sm text-white/40">No sites found</p>
      )}
    </div>
  )
}
