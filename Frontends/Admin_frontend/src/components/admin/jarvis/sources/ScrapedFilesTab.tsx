'use client'

import { useMemo, useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { SourceFileViewer } from './SourceFileViewer'
import { cn } from '@/lib/utils'
import { FileCode2 } from 'lucide-react'

interface ScrapedSource   { raw_id: number; site_name: string }
interface SourcesResponse {
  url_registry_id:   number
  scraped_sources:   ScrapedSource[]
  transcript_sources: { raw_transcript_id: number }[]
}

interface ScrapedFilesTabProps { forcedRawId?: number | null }

export function ScrapedFilesTab({ forcedRawId }: ScrapedFilesTabProps) {
  const urlRegistryId    = useJarvisStore((s) => s.phonePackage?.url_registry_id)
  const evidenceMap      = useJarvisStore((s) => s.evidenceMap)
  const highlightRequest = useJarvisStore((s) => s.highlightRequest)

  const [activeRawId, setActiveRawId] = useState<number | null>(null)

  // Fetch all available scraped sources for this phone — independent of evidenceMap
  const { data } = useQuery({
    queryKey: ['phone-sources', urlRegistryId],
    queryFn:  () => adminApi<SourcesResponse>(`/approval/sources/${urlRegistryId}`),
    enabled:  !!urlRegistryId,
    staleTime: 10 * 60 * 1000,
  })

  const sources = data?.scraped_sources ?? []

  // Auto-select first chip on load
  useEffect(() => {
    if (activeRawId == null && sources.length > 0) {
      setActiveRawId(sources[0].raw_id)
    }
  }, [sources.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sync to forced raw_id from parent (driven by highlightRequest)
  useEffect(() => {
    if (forcedRawId != null) setActiveRawId(forcedRawId)
  }, [forcedRawId])

  // Resolve highlight context for the active source
  const activeEvidence = useMemo(() => {
    if (!highlightRequest || !evidenceMap || activeRawId == null) return null
    const ev = evidenceMap.get(highlightRequest)
    if (ev?.raw_id !== activeRawId) return null
    return ev
  }, [highlightRequest, evidenceMap, activeRawId])

  if (sources.length === 0) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-[var(--color-text-disabled)]">No scraped sources found for this phone</p>
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col">
      {/* Source chips */}
      <div className="flex items-center gap-1.5 px-3 py-2 border-b border-[var(--color-border)] overflow-x-auto flex-shrink-0 panel-scroll-light">
        {sources.map((src) => {
          const isActive = activeRawId === src.raw_id
          const isHighlighted = (() => {
            if (!highlightRequest || !evidenceMap) return false
            return evidenceMap.get(highlightRequest)?.raw_id === src.raw_id
          })()

          return (
            <button
              key={src.raw_id}
              onClick={() => setActiveRawId(src.raw_id)}
              className={cn(
                'flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] transition-all border',
                isActive
                  ? 'bg-[var(--color-blue-primary)]/15 text-[var(--color-text-primary)] border-[var(--color-blue-primary)]/40'
                  : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border-[var(--color-border)] hover:border-[var(--color-border)] hover:text-[var(--color-text-body)]',
                isHighlighted && !isActive && 'border-[var(--color-raw)]/50 text-[var(--color-raw)]',
              )}
            >
              <FileCode2 className="w-3 h-3 flex-shrink-0" />
              {src.site_name}
            </button>
          )
        })}
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {activeRawId != null ? (
          <SourceFileViewer
            sourceType="raw_scraped"
            sourceId={activeRawId}
            highlightFieldPath={activeEvidence ? highlightRequest : null}
            charStart={activeEvidence?.char_start}
            charEnd={activeEvidence?.char_end}
          />
        ) : (
          <div className="flex items-center justify-center h-full">
            <p className="text-xs text-[var(--color-text-disabled)]">Select a source above</p>
          </div>
        )}
      </div>
    </div>
  )
}
