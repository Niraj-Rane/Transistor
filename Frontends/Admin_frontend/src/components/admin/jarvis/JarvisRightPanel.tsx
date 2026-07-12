'use client'

import { useState, useEffect, useRef } from 'react'
import { useJarvisStore } from '@/store/jarvisStore'
import { ScrapedFilesTab } from './sources/ScrapedFilesTab'
import { TranscriptsTab } from './sources/TranscriptsTab'
import { StagingQueueTab } from './staging'
import { cn } from '@/lib/utils'
import { FileCode2, FileVideo, Package } from 'lucide-react'

type RightTab = 'scraped' | 'transcripts' | 'staged'

// ── Tab button ─────────────────────────────────────────────────────────────

function TabBtn({
  id, active, icon, label, badge, onClick,
}: {
  id: RightTab; active: boolean; icon: React.ReactNode
  label: string; badge?: number; onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex items-center gap-1.5 px-3 py-2 text-[11px] font-medium transition-colors border-b-2',
        active
          ? 'text-[var(--color-text-primary)] border-[var(--color-blue-primary)]'
          : 'text-[var(--color-text-muted)] border-transparent hover:text-[var(--color-text-body)] hover:border-[var(--color-border)]',
      )}
    >
      {icon}
      {label}
      {badge != null && badge > 0 && (
        <span className={cn(
          'ml-0.5 inline-flex items-center justify-center',
          'w-4 h-4 rounded-full text-[9px] font-semibold',
          'bg-[var(--color-partial)]/20 text-[var(--color-partial)]',
        )}>
          {badge > 9 ? '9+' : badge}
        </span>
      )}
    </button>
  )
}

// ── JarvisRightPanel ───────────────────────────────────────────────────────

/**
 * JarvisRightPanel — 3-tab container for the right side of the Jarvis split view.
 *
 * Tabs: Scraped Files | Transcripts | Staged (N)
 *
 * Owns the `highlightRequest` event bus subscription:
 *   - Reads `useJarvisStore.highlightRequest` (set by FieldRow on click)
 *   - On change: looks up the evidence entry for the field_path
 *   - Routes to the correct tab + chip based on evidence.raw_id / raw_transcript_id
 *   - Logs char_start / char_end for when stub is lifted (Phase 19)
 *
 * Staged badge comes from phonePackage.gate_conditions.pending_staging_values.
 */
export function JarvisRightPanel() {
  const [activeTab,          setActiveTab]          = useState<RightTab>('scraped')
  const [forcedRawId,        setForcedRawId]        = useState<number | null>(null)
  const [forcedTranscriptId, setForcedTranscriptId] = useState<number | null>(null)
  // Experience "view in transcript" forces explicit char offsets that don't come
  // from evidenceMap (experiences compute them on demand). null = no forced range.
  const [forcedCharStart,    setForcedCharStart]    = useState<number | null>(null)
  const [forcedCharEnd,      setForcedCharEnd]      = useState<number | null>(null)

  const highlightRequest = useJarvisStore((s) => s.highlightRequest)
  const experienceHighlightRequest = useJarvisStore((s) => s.experienceHighlightRequest)
  const evidenceMap      = useJarvisStore((s) => s.evidenceMap)
  const phonePackage     = useJarvisStore((s) => s.phonePackage)

  const stagingCount = phonePackage?.gate_conditions.pending_staging_values ?? 0

  // Track the previous highlightRequest so we only react on genuine changes
  const prevHighlightRef = useRef<string | null>(null)

  useEffect(() => {
    if (!highlightRequest || highlightRequest === prevHighlightRef.current) return
    prevHighlightRef.current = highlightRequest

    const evidence = evidenceMap?.get(highlightRequest)
    if (!evidence) return

    // A spec-field highlight clears any forced experience offsets — that path
    // derives its offsets from evidenceMap inside TranscriptsTab.
    setForcedCharStart(null)
    setForcedCharEnd(null)

    if (evidence.raw_id != null) {
      setActiveTab('scraped')
      setForcedRawId(evidence.raw_id)
    } else if (evidence.raw_transcript_id != null) {
      setActiveTab('transcripts')
      setForcedTranscriptId(evidence.raw_transcript_id)
    }
  }, [highlightRequest, evidenceMap])

  // Experience "view in transcript" — switch to Transcripts, force the transcript
  // id and the explicit char offsets the backend located for the quote.
  const prevExpNonceRef = useRef<number | null>(null)
  useEffect(() => {
    if (!experienceHighlightRequest) return
    if (experienceHighlightRequest.nonce === prevExpNonceRef.current) return
    prevExpNonceRef.current = experienceHighlightRequest.nonce

    setActiveTab('transcripts')
    setForcedTranscriptId(experienceHighlightRequest.raw_transcript_id)
    setForcedCharStart(experienceHighlightRequest.char_start)
    setForcedCharEnd(experienceHighlightRequest.char_end)
  }, [experienceHighlightRequest])

  return (
    <div className="h-full flex flex-col">

      {/* Tab bar */}
      <div className="flex items-center border-b border-[var(--color-border)] bg-[var(--color-bg-elevated)] flex-shrink-0 overflow-x-auto panel-scroll-light">
        <TabBtn
          id="scraped"
          active={activeTab === 'scraped'}
          icon={<FileCode2 className="w-3 h-3" />}
          label="Scraped Files"
          onClick={() => setActiveTab('scraped')}
        />
        <TabBtn
          id="transcripts"
          active={activeTab === 'transcripts'}
          icon={<FileVideo className="w-3 h-3" />}
          label="Transcripts"
          onClick={() => setActiveTab('transcripts')}
        />
        <TabBtn
          id="staged"
          active={activeTab === 'staged'}
          icon={<Package className="w-3 h-3" />}
          label="Staged"
          badge={stagingCount}
          onClick={() => setActiveTab('staged')}
        />
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {activeTab === 'scraped' && (
          <ScrapedFilesTab forcedRawId={forcedRawId} />
        )}
        {activeTab === 'transcripts' && (
          <TranscriptsTab
            forcedTranscriptId={forcedTranscriptId}
            forcedCharStart={forcedCharStart}
            forcedCharEnd={forcedCharEnd}
          />
        )}
        {activeTab === 'staged' && <StagingQueueTab />}
      </div>

    </div>
  )
}
