'use client'

import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'

export interface ModelItem {
  model_name:      string
  url_registry_id: number
  color:           'red' | 'orange' | 'yellow' | 'green'
}

interface ModelsResponse {
  models: ModelItem[]
}

const MODEL_COLOR_MAP: Record<ModelItem['color'], StatusColor> = {
  red:    'error',
  orange: 'partial',
  yellow: 'raw',
  green:  'done',
}

const MODEL_COLOR_LABEL: Record<ModelItem['color'], string> = {
  red:    'Not scraped',
  orange: 'Partial',
  yellow: 'Scraped',
  green:  'In DB',
}

interface ModelListProps {
  brand:         string | null
  selectedModel: string | null
  onSelect:      (model: ModelItem) => void
}

function ListSkeleton() {
  return (
    <div className="space-y-1.5 p-2">
      {Array.from({ length: 5 }).map((_, i) => (
        <div
          key={i}
          className="h-10 rounded-lg bg-white/[0.02] animate-pulse"
          style={{ opacity: 1 - i * 0.14 }}
        />
      ))}
    </div>
  )
}

export function ModelList({ brand, selectedModel, onSelect }: ModelListProps) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['scraper-models', brand],
    queryFn:  () =>
      adminApi<ModelsResponse>('/admin/models', { query: { brand: brand! } }),
    enabled: !!brand,
  })

  if (!brand) {
    return <p className="px-3 py-4 text-sm text-white/40">← Select a brand</p>
  }
  if (isLoading) return <ListSkeleton />
  if (isError) {
    return <p className="px-3 py-4 text-sm text-[var(--color-error)]">Failed to load models</p>
  }

  const models = data?.models ?? []

  return (
    <div className="panel-scroll flex-1 space-y-1.5 p-2">
      {models.map((m) => {
        const isSelected = selectedModel === m.model_name
        return (
          <button
            key={m.url_registry_id}
            onClick={() => onSelect(m)}
            className={cn(
              'frosty-item w-full text-left px-3.5 py-2.5 text-sm group',
              'flex items-center gap-2.5',
              'text-white/85 hover:text-white',
              isSelected && 'frosty-item-selected text-white font-medium',
            )}
          >
            <StatusDot color={MODEL_COLOR_MAP[m.color]} size="sm" />
            <span className="flex-1 truncate">{m.model_name}</span>
            <span
              className={cn(
                'text-[10px] opacity-0 group-hover:opacity-100 transition-opacity',
                'text-white/40',
                isSelected && 'opacity-70',
              )}
            >
              {MODEL_COLOR_LABEL[m.color]}
            </span>
          </button>
        )
      })}
      {models.length === 0 && (
        <p className="px-3 py-4 text-sm text-white/40">No models found</p>
      )}
    </div>
  )
}
