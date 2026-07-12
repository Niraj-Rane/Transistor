'use client'

import { useState } from 'react'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { useToast } from '@/components/admin/shared/Toast'
import type { Experience, ExperienceEditPayload } from '@/types/experiences'
import { cn } from '@/lib/utils'
import { Save, X, Loader2 } from 'lucide-react'

interface ExperienceEditFormProps {
  experience: Experience
  onSaved:    () => void
  onCancel:   () => void
}

const SENTIMENTS = ['Positive', 'Negative', 'Neutral', 'Mixed'] as const

/**
 * ExperienceEditForm — inline edit form for phone experiences.
 *
 * The backend only allows editing two fields:
 *   - experience_text  (the body copy)
 *   - sentiment        ('Positive' | 'Negative' | 'Neutral' | 'Mixed')
 *
 * evidence_quote is IMMUTABLE. title/canonical/category/description don't
 * exist as editable fields on this endpoint.
 *
 * API shape: POST /approval/experience/edit
 *   { session_id, experience_id, field: 'experience_text'|'sentiment', new_value }
 * Two separate requests fire if both fields are dirty.
 */
export function ExperienceEditForm({
  experience, onSaved, onCancel,
}: ExperienceEditFormProps) {
  const toast     = useToast()
  const sessionId = useJarvisStore((s) => s.sessionId)

  const [text,      setText]      = useState(experience.experience_text ?? '')
  const [sentiment, setSentiment] = useState(experience.sentiment       ?? '')
  const [isSaving,  setIsSaving]  = useState(false)
  const [error,     setError]     = useState<string | null>(null)

  const textDirty      = text      !== (experience.experience_text ?? '')
  const sentimentDirty = sentiment !== (experience.sentiment       ?? '')
  const isDirty        = textDirty || sentimentDirty

  async function handleSave() {
    if (!sessionId) { setError('No active session'); return }
    if (!isDirty) { onCancel(); return }

    setIsSaving(true)
    setError(null)

    // Fire one request per dirty field — backend handles one field at a time
    const edits: ExperienceEditPayload[] = []
    if (textDirty) {
      edits.push({ session_id: sessionId, experience_id: experience.experience_id,
        field: 'experience_text', new_value: text })
    }
    if (sentimentDirty) {
      edits.push({ session_id: sessionId, experience_id: experience.experience_id,
        field: 'sentiment', new_value: sentiment })
    }

    try {
      for (const payload of edits) {
        await adminApi('/approval/experience/edit', { method: 'POST', body: payload })
      }
      toast.success('Experience updated')
      onSaved()
    } catch (err) {
      const msg =
        err instanceof AdminApiError
          ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}`
          : 'Unexpected error'
      setError(msg)
      toast.error(`Save failed: ${msg}`)
    } finally {
      setIsSaving(false)
    }
  }

  const inputCls = cn(
    'w-full px-2.5 py-1.5 rounded-md text-sm',
    'bg-[var(--color-bg-base)] border border-[var(--color-border)]',
    'text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)]',
    'focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors',
  )

  return (
    <div className="flex flex-col gap-2.5">

      {/* Evidence quote — display only, immutable */}
      {experience.evidence_quote && (
        <div className="px-2.5 py-2 rounded-md bg-[var(--color-bg-elevated)] border border-[var(--color-border)]">
          <p className="text-[10px] text-[var(--color-text-disabled)] uppercase tracking-wider mb-1">Evidence quote (immutable)</p>
          <p className="text-xs text-[var(--color-text-muted)] italic leading-relaxed">"{experience.evidence_quote}"</p>
        </div>
      )}

      {/* Experience text */}
      <div className="flex flex-col gap-1">
        <label className="text-[11px] text-[var(--color-text-muted)]">Experience text</label>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          className={cn(inputCls, 'resize-none')}
        />
      </div>

      {/* Sentiment */}
      <div className="flex flex-col gap-1">
        <label className="text-[11px] text-[var(--color-text-muted)]">Sentiment</label>
        <select value={sentiment} onChange={(e) => setSentiment(e.target.value)} className={inputCls}>
          <option value="">Select sentiment…</option>
          {SENTIMENTS.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>

      {/* Error */}
      {error && (
        <div className="px-2.5 py-2 rounded-md bg-[var(--color-error)]/5 border border-[var(--color-error)]/20">
          <p className="text-xs text-[var(--color-error)]">{error}</p>
        </div>
      )}

      {/* Buttons */}
      <div className="flex items-center gap-2 pt-1">
        <button
          onClick={handleSave}
          disabled={isSaving || !isDirty}
          className={cn(
            'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors',
            isDirty && !isSaving
              ? 'bg-[var(--color-blue-primary)]/10 text-[var(--color-blue-primary)] border border-[var(--color-blue-primary)]/20 hover:bg-[var(--color-blue-primary)]/20'
              : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] border border-[var(--color-border)] cursor-not-allowed',
          )}
        >
          {isSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
          Save
        </button>
        <button
          onClick={onCancel}
          disabled={isSaving}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)] transition-colors disabled:opacity-40"
        >
          <X className="w-3 h-3" /> Cancel
        </button>
      </div>

    </div>
  )
}
