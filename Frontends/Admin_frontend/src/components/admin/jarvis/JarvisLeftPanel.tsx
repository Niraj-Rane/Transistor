'use client'

import { useState } from 'react'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { useRefreshPhonePackage } from './useRefreshPhonePackage'
import { JsonRawView } from './json/JsonRawView'
import { JsonRenderedView } from './json/JsonRenderedView'
import { cn } from '@/lib/utils'
import { CheckCircle2, Loader2, FileJson, LayoutList, AlertCircle, MessageSquare } from 'lucide-react'
import { ExperiencesTab } from './experiences/ExperiencesTab'

type ViewMode = 'rendered' | 'raw' | 'experiences'

interface ApproveResponse {
  final_id:             number
  spec_human_approved:  boolean
  approved_by:          string
}

// ── Tab button ─────────────────────────────────────────────────────────────

function TabBtn({
  active, icon, label, onClick,
}: {
  active: boolean; icon: React.ReactNode; label: string; onClick: () => void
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
    </button>
  )
}

// ── JarvisLeftPanel ────────────────────────────────────────────────────────

export function JarvisLeftPanel() {
  const [view, setView] = useState<ViewMode>('rendered')

  const sessionId    = useJarvisStore((s) => s.sessionId)
  const finalId      = useJarvisStore((s) => s.finalId)
  const phonePackage = useJarvisStore((s) => s.phonePackage)
  const refresh      = useRefreshPhonePackage()

  const [approving,  setApproving]  = useState(false)
  const [approveErr, setApproveErr] = useState<string | null>(null)

  const gate              = phonePackage?.gate_conditions
  const hasConflicts      = gate?.has_unresolved_conflicts ?? true
  const alreadyApproved   = gate?.spec_human_approved ?? false
  const canApprove        = !hasConflicts && !alreadyApproved && !!sessionId && !!finalId

  async function handleApprove() {
    if (!finalId) return
    setApproving(true)
    setApproveErr(null)
    try {
      await adminApi<ApproveResponse>('/approval/spec/approve', {
        method: 'POST',
        body:   { final_id: finalId },
      })
      await refresh()
    } catch (err) {
      setApproveErr(err instanceof Error ? err.message : 'Approve failed')
    } finally {
      setApproving(false)
    }
  }

  return (
    <div className="h-full flex flex-col" style={{ position: 'relative' }}>

      {/* Dropdown portal layer — FkArrayEditor portals here so dropdowns are
          contained within the left panel using position:absolute (immune to
          will-change:transform), with pointer-events:none so the layer itself
          never intercepts panel clicks. */}
      <div
        id="jarvis-dropdown-layer"
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 20 }}
      />

      {/* ── Top bar: tabs + approve button ──────────────────────────── */}
      <div className="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-bg-elevated)] flex-shrink-0">
        {/* Tabs */}
        <div className="flex items-center">
          <TabBtn
            active={view === 'rendered'}
            icon={<LayoutList className="w-3 h-3" />}
            label="Rendered"
            onClick={() => setView('rendered')}
          />
          <TabBtn
            active={view === 'raw'}
            icon={<FileJson className="w-3 h-3" />}
            label="Raw JSON"
            onClick={() => setView('raw')}
          />
          <TabBtn
            active={view === 'experiences'}
            icon={<MessageSquare className="w-3 h-3" />}
            label="Experiences"
            onClick={() => setView('experiences')}
          />
        </div>

        {/* Approve Spec button */}
        <div className="flex items-center gap-2 px-3">
          {approveErr && (
            <span className="flex items-center gap-1 text-[10px] text-[var(--color-error)]">
              <AlertCircle className="w-3 h-3" /> {approveErr}
            </span>
          )}
          {alreadyApproved ? (
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--color-done)] font-medium">
              <CheckCircle2 className="w-3.5 h-3.5" /> Spec approved
            </span>
          ) : (
            <button
              onClick={handleApprove}
              disabled={!canApprove || approving}
              title={
                hasConflicts
                  ? 'Resolve all conflicts before approving'
                  : !sessionId
                    ? 'No active session'
                    : 'Approve the spec'
              }
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold',
                'transition-all duration-150',
                canApprove && !approving
                  ? 'bg-[var(--color-done)]/15 text-[var(--color-done)] border border-[var(--color-done)]/30 hover:bg-[var(--color-done)]/25'
                  : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] border border-[var(--color-border)] cursor-not-allowed',
              )}
            >
              {approving
                ? <Loader2 className="w-3 h-3 animate-spin" />
                : <CheckCircle2 className="w-3 h-3" />}
              {approving ? 'Approving…' : 'Approve Spec'}
            </button>
          )}
        </div>
      </div>

      {/* ── Conflict banner ──────────────────────────────────────────── */}
      {hasConflicts && (phonePackage?.flagged_conflict_count ?? 0) > 0 && (
        <div className={cn(
          'flex items-center gap-2 px-3 py-1.5 flex-shrink-0',
          'bg-[var(--color-conflict)]/8 border-b border-[var(--color-conflict)]/15',
        )}>
          <AlertCircle className="w-3 h-3 text-[var(--color-conflict)] flex-shrink-0" />
          <span className="text-[10px] text-[var(--color-conflict)]">
            {phonePackage!.flagged_conflict_count} unresolved conflict
            {phonePackage!.flagged_conflict_count === 1 ? '' : 's'} — resolve
            {phonePackage!.flagged_conflict_count === 1 ? ' it' : ' all'} to enable spec approval
          </span>
        </div>
      )}

      {/* ── Content ──────────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {view === 'rendered' && <JsonRenderedView />}
        {view === 'raw'      && <JsonRawView />}
        {view === 'experiences' && <ExperiencesTab />}
      </div>

    </div>
  )
}
