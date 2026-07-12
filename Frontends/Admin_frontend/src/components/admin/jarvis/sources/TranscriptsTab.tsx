'use client'

import { useMemo, useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { TranscriptViewer } from './TranscriptViewer'
import { cn } from '@/lib/utils'
import { FileVideo } from 'lucide-react'

interface SourcesResponse {
  url_registry_id:    number
  scraped_sources:    { raw_id: number; site_name: string }[]
  transcript_sources: { raw_transcript_id: number; channel_name: string | null; video_url: string | null; yt_video_id: string | null }[]
}

interface TranscriptsTabProps {
  forcedTranscriptId?: number | null
  /** Explicit char offsets for the experience "view in transcript" path. When
   *  set (and the active transcript matches the forced id), these override the
   *  evidenceMap-derived offsets used by the spec-field highlight path. */
  forcedCharStart?: number | null
  forcedCharEnd?:   number | null
}

export function TranscriptsTab({ forcedTranscriptId, forcedCharStart, forcedCharEnd }: TranscriptsTabProps) {
  const urlRegistryId    = useJarvisStore((s) => s.phonePackage?.url_registry_id)
  const evidenceMap      = useJarvisStore((s) => s.evidenceMap)
  const highlightRequest = useJarvisStore((s) => s.highlightRequest)

  const [activeId, setActiveId] = useState<number | null>(null)

  // Fetch all available transcript sources — independent of evidenceMap
  const { data } = useQuery({
    queryKey: ['phone-sources', urlRegistryId],
    queryFn:  () => adminApi<SourcesResponse>(`/approval/sources/${urlRegistryId}`),
    enabled:  !!urlRegistryId,
    staleTime: 10 * 60 * 1000,
  })

  const sources = data?.transcript_sources ?? []

  // Auto-select first chip on load
  useEffect(() => {
    if (activeId == null && sources.length > 0) {
      setActiveId(sources[0].raw_transcript_id)
    }
  }, [sources.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sync to forced transcript id from parent
  useEffect(() => {
    if (forcedTranscriptId != null) setActiveId(forcedTranscriptId)
  }, [forcedTranscriptId])

  // Resolve highlight context for the active transcript
  const activeEvidence = useMemo(() => {
    if (!highlightRequest || !evidenceMap || activeId == null) return null
    const ev = evidenceMap.get(highlightRequest)
    if (ev?.raw_transcript_id !== activeId) return null
    return ev
  }, [highlightRequest, evidenceMap, activeId])

  if (sources.length === 0) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-[var(--color-text-disabled)]">No transcripts found for this phone</p>
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col">
      {/* Chips — use channel_name when available, fall back to Transcript N */}
      <div className="flex items-center gap-1.5 px-3 py-2 border-b border-[var(--color-border)] overflow-x-auto flex-shrink-0 panel-scroll-light">
        {sources.map((src, i) => {
          const isActive = activeId === src.raw_transcript_id
          const isHighlighted = (() => {
            if (!highlightRequest || !evidenceMap) return false
            return evidenceMap.get(highlightRequest)?.raw_transcript_id === src.raw_transcript_id
          })()
          const label = src.channel_name || `Transcript ${i + 1}`

          return (
            <button
              key={src.raw_transcript_id}
              onClick={() => setActiveId(src.raw_transcript_id)}
              title={label}
              className={cn(
                'flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] transition-all border max-w-[160px]',
                isActive
                  ? 'bg-[var(--color-blue-primary)]/15 text-[var(--color-text-primary)] border-[var(--color-blue-primary)]/40'
                  : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border-[var(--color-border)] hover:border-[var(--color-border)] hover:text-[var(--color-text-body)]',
                isHighlighted && !isActive && 'border-[var(--color-raw)]/50 text-[var(--color-raw)]',
              )}
            >
              <FileVideo className="w-3 h-3 flex-shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          )
        })}
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {activeId != null ? (() => {
          // Experience "view in transcript" forces explicit offsets for the
          // active transcript. Otherwise fall back to the spec-field evidence
          // offsets resolved from evidenceMap (activeEvidence).
          const useForced =
            forcedCharStart != null &&
            forcedTranscriptId != null &&
            activeId === forcedTranscriptId
          const highlightActive = useForced || activeEvidence != null
          const charStart = useForced ? forcedCharStart : activeEvidence?.char_start
          const charEnd   = useForced ? forcedCharEnd   : activeEvidence?.char_end
          return (
            <TranscriptViewer
              rawTranscriptId={activeId}
              videoUrl={sources.find(s => s.raw_transcript_id === activeId)?.video_url ?? null}
              ytVideoId={sources.find(s => s.raw_transcript_id === activeId)?.yt_video_id ?? null}
              highlightFieldPath={highlightActive ? (highlightRequest ?? 'experience') : null}
              charStart={charStart}
              charEnd={charEnd}
            />
          )
        })() : (
          <div className="flex items-center justify-center h-full">
            <p className="text-xs text-[var(--color-text-disabled)]">Select a transcript above</p>
          </div>
        )}
      </div>
    </div>
  )
}
