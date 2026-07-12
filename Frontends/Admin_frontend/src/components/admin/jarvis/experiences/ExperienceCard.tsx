'use client'

import { useState } from 'react'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { useToast } from '@/components/admin/shared/Toast'
import { useJarvisStore } from '@/store/jarvisStore'
import { ExperienceEditForm } from './ExperienceEditForm'
import type { Experience } from '@/types/experiences'
import { cn } from '@/lib/utils'
import { EyeOff, Eye, Pencil, Loader2, FileSearch } from 'lucide-react'

interface ExperienceCardProps {
  experience: Experience
  onMutated:  () => void
}

function confidenceColor(score: number): string {
  if (score >= 0.80) return 'text-[var(--color-done)]'
  if (score >= 0.50) return 'text-[var(--color-partial)]'
  return 'text-[var(--color-error)]'
}

function sentimentColor(sentiment: string): string {
  switch (sentiment.toLowerCase()) {
    case 'positive': return 'text-[var(--color-done)]'
    case 'negative': return 'text-[var(--color-error)]'
    case 'mixed':    return 'text-[var(--color-partial)]'
    default:         return 'text-[var(--color-text-muted)]'
  }
}

export function ExperienceCard({ experience, onMutated }: ExperienceCardProps) {
  const toast = useToast()
  const setExperienceHighlight = useJarvisStore((s) => s.setExperienceHighlightRequest)

  const [isEditing,      setIsEditing]      = useState(false)
  const [isTogglingSupp, setIsTogglingSupp] = useState(false)
  const [isLocating,     setIsLocating]     = useState(false)

  const isMuted = experience.is_suppressed || experience.is_superseded

  // "View in transcript" — ask the backend to locate the evidence_quote inside
  // its source transcript, then fire the highlight bus the right panel consumes.
  // Mirrors the spec-field click flow, except the offsets are computed on demand
  // (experiences don't store char offsets the way Run A evidence does).
  async function handleViewInTranscript() {
    setIsLocating(true)
    try {
      const res = await adminApi<{
        raw_transcript_id: number | null
        char_start:        number | null
        char_end:          number | null
        matched:           boolean
      }>(`/approval/experience-evidence/${experience.experience_id}`)

      if (res.raw_transcript_id == null) {
        toast.error('No source transcript linked to this experience')
        return
      }
      setExperienceHighlight({
        raw_transcript_id: res.raw_transcript_id,
        char_start:        res.char_start,
        char_end:          res.char_end,
      })
      if (!res.matched) {
        toast.warning('Opened transcript — couldn\u2019t pinpoint the exact quote, showing the source')
      }
    } catch (err) {
      const msg =
        err instanceof AdminApiError
          ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}`
          : 'Unexpected error'
      toast.error(`Could not open transcript: ${msg}`)
    } finally {
      setIsLocating(false)
    }
  }

  async function handleToggleSuppress() {
    setIsTogglingSupp(true)
    const endpoint = experience.is_suppressed
      ? '/approval/experience/restore'
      : '/approval/experience/suppress'
    try {
      await adminApi(endpoint, { method: 'POST', body: { experience_id: experience.experience_id } })
      toast.success(experience.is_suppressed ? 'Experience restored' : 'Experience suppressed')
      onMutated()
    } catch (err) {
      const msg =
        err instanceof AdminApiError
          ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}`
          : 'Unexpected error'
      toast.error(`Action failed: ${msg}`)
    } finally {
      setIsTogglingSupp(false)
    }
  }

  return (
    <div className={cn(
      'lp-surface rounded-lg overflow-hidden transition-all duration-200',
      isMuted && 'opacity-45',
    )}>

      {/* Header */}
      <div className="flex items-start gap-2.5 px-3 py-2.5">

        {/* Experience text — full, no clamp */}
        <div className="flex-1 min-w-0">
          <p className={cn(
            'text-sm leading-snug',
            isMuted
              ? 'text-[var(--color-text-muted)] line-through'
              : 'text-[var(--color-text-body)]',
          )}>
            {experience.experience_text}
          </p>
        </div>

        {/* Meta pills */}
        <div className="flex items-center gap-1.5 flex-shrink-0 flex-wrap justify-end">
          {experience.is_suppressed && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--color-error)]/10 text-[var(--color-error)] border border-[var(--color-error)]/20">
              suppressed
            </span>
          )}
          {experience.is_superseded && !experience.is_suppressed && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] border border-[var(--color-border)]">
              superseded
            </span>
          )}
          {experience.admin_edited && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--color-partial)]/10 text-[var(--color-partial)] border border-[var(--color-partial)]/20">
              edited
            </span>
          )}
          {/* Sentiment */}
          <span className={cn('text-[10px] font-medium', sentimentColor(experience.sentiment))}>
            {experience.sentiment}
          </span>
          {/* Confidence */}
          <span className={cn('text-xs tabular-nums font-medium', confidenceColor(experience.confidence))}>
            {Math.round(experience.confidence * 100)}%
          </span>
        </div>
      </div>

      {/* Evidence quote — full, no clamp */}
      {experience.evidence_quote && !isEditing && (
        <p className="px-3 pb-2 text-[10px] text-[var(--color-text-disabled)] italic leading-relaxed border-t border-[var(--color-border)] pt-1.5">
          "{experience.evidence_quote}"
        </p>
      )}

      {/* Inline edit form */}
      {isEditing && (
        <div className="px-3 pb-3 border-t border-[var(--color-border)] pt-2.5">
          <ExperienceEditForm
            experience={experience}
            onSaved={() => { setIsEditing(false); onMutated() }}
            onCancel={() => setIsEditing(false)}
          />
        </div>
      )}

      {/* Action bar — Edit / Suppress on left, channel name on right */}
      {!isEditing && (
        <div className="flex items-center justify-between px-3 pb-2.5">
          <div className="flex items-center gap-1">
            <button
              onClick={() => setIsEditing(true)}
              className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)] transition-colors"
            >
              <Pencil className="w-3 h-3" /> Edit
            </button>
            <button
              onClick={handleToggleSuppress}
              disabled={isTogglingSupp}
              className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)] transition-colors disabled:opacity-40"
            >
              {isTogglingSupp
                ? <Loader2 className="w-3 h-3 animate-spin" />
                : experience.is_suppressed
                  ? <Eye className="w-3 h-3" />
                  : <EyeOff className="w-3 h-3" />
              }
              {experience.is_suppressed ? 'Restore' : 'Suppress'}
            </button>
            {/* View in transcript — locate the evidence quote and highlight it in
                the right-panel transcript viewer. Hidden when there's no quote. */}
            {experience.evidence_quote && (
              <button
                onClick={handleViewInTranscript}
                disabled={isLocating}
                title="Find this quote in the source transcript"
                className="flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] hover:bg-[var(--lp-accent-soft)] transition-colors disabled:opacity-40"
              >
                {isLocating
                  ? <Loader2 className="w-3 h-3 animate-spin" />
                  : <FileSearch className="w-3 h-3" />
                }
                View in transcript
              </button>
            )}
          </div>

          {/* Channel name — right-aligned, no video link */}
          {experience.channel_name && (
            <span className="text-[10px] text-[var(--color-text-disabled)] truncate max-w-[160px]" title={experience.channel_name}>
              {experience.channel_name}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
