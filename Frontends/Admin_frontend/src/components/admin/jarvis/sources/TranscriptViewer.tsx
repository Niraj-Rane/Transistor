'use client'

import { useState } from 'react'
import { SourceFileViewer } from './SourceFileViewer'
import { cn } from '@/lib/utils'
import { FileText, Video, ExternalLink } from 'lucide-react'

interface TranscriptViewerProps {
  rawTranscriptId:    number
  videoUrl?:          string | null
  ytVideoId?:         string | null
  highlightFieldPath?: string | null
  charStart?:          number | null
  charEnd?:            number | null
}

export function TranscriptViewer({
  rawTranscriptId,
  videoUrl,
  ytVideoId,
  highlightFieldPath,
  charStart,
  charEnd,
}: TranscriptViewerProps) {
  const [view, setView] = useState<'transcript' | 'video'>('transcript')

  return (
    <div className="h-full flex flex-col">
      {/* Toggle */}
      <div className="flex items-center gap-1 px-3 py-2 border-b border-[var(--color-border)] flex-shrink-0">
        <button
          onClick={() => setView('transcript')}
          className={cn(
            'flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] transition-colors',
            view === 'transcript'
              ? 'bg-[var(--color-bg-elevated)] text-[var(--color-text-primary)]'
              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)]',
          )}
        >
          <FileText className="w-3 h-3" /> Transcript view
        </button>
        <button
          onClick={() => setView('video')}
          className={cn(
            'flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] transition-colors',
            view === 'video'
              ? 'bg-[var(--color-bg-elevated)] text-[var(--color-text-primary)]'
              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)]',
          )}
        >
          <Video className="w-3 h-3" /> Watch video
        </button>
        {videoUrl && (
          <a
            href={videoUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open on YouTube"
            className="ml-1 p-1 rounded text-[var(--color-text-disabled)] hover:text-[var(--color-text-body)] transition-colors"
          >
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
        <span className="ml-auto text-[10px] text-[var(--color-text-disabled)] font-mono">
          raw_transcript_id: {rawTranscriptId}
        </span>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {view === 'transcript' ? (
          <SourceFileViewer
            sourceType="transcript"
            sourceId={rawTranscriptId}
            highlightFieldPath={highlightFieldPath}
            charStart={charStart}
            charEnd={charEnd}
          />
        ) : (
          <VideoEmbed ytVideoId={ytVideoId} videoUrl={videoUrl} />
        )}
      </div>
    </div>
  )
}

// ── Video embed ─────────────────────────────────────────────────────────────

function VideoEmbed({
  ytVideoId,
  videoUrl,
}: {
  ytVideoId?: string | null
  videoUrl?:  string | null
}) {
  if (ytVideoId) {
    return (
      <div className="flex items-center justify-center h-full w-full bg-black">
        <iframe
          src={`https://www.youtube.com/embed/${ytVideoId}`}
          className="w-full border-0"
          style={{ aspectRatio: '16/9', height: 'auto' }}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          title="YouTube video"
        />
      </div>
    )
  }

  if (videoUrl) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <p className="text-xs text-[var(--color-text-muted)]">Can&apos;t embed this video directly.</p>
        <a
          href={videoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--color-bg-elevated)] text-[var(--color-text-body)] border border-[var(--color-border)] hover:bg-[var(--lp-accent-soft)] hover:text-[var(--color-text-primary)] transition-colors"
        >
          <ExternalLink className="w-3 h-3" /> Open on YouTube
        </a>
      </div>
    )
  }

  return (
    <div className="flex items-center justify-center h-full">
      <p className="text-xs text-[var(--color-text-disabled)]">No video URL available for this transcript</p>
    </div>
  )
}
