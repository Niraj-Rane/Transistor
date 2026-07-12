'use client'

import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { useRefreshPhonePackage } from '../useRefreshPhonePackage'
import { useToast } from '@/components/admin/shared/Toast'
import { ExperienceCard } from './ExperienceCard'
import type { Experience, ExperiencesResponse, ExperiencesApprovePayload } from '@/types/experiences'
import { AdminApiError } from '@/lib/adminApi'
import { cn } from '@/lib/utils'
import { CheckCircle2, Loader2, ThumbsUp, AlertCircle, MessageSquare } from 'lucide-react'

// ── ExperiencesTab ─────────────────────────────────────────────────────────

export function ExperiencesTab() {
  const toast               = useToast()
  const refreshPhonePackage = useRefreshPhonePackage()

  // Source url_registry_id from jarvisStore — adminStore.urlRegistryId is null
  // when user navigates directly to /admin/jarvis/{final_id}
  const urlRegistryId = useJarvisStore((s) => s.phonePackage?.url_registry_id)
  const sessionId     = useJarvisStore((s) => s.sessionId)
  const phonePackage  = useJarvisStore((s) => s.phonePackage)

  const [isApproving, setIsApproving] = useState(false)

  // ── Fetch experience list ───────────────────────────────────────────────

  const {
    data: resp,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['experiences', urlRegistryId],
    queryFn: () =>
      adminApi<ExperiencesResponse>(`/approval/experiences/${urlRegistryId}`),
    enabled: !!urlRegistryId,
  })

  // Flatten by_category dict → Experience[] for client-side processing
  const experiences: Experience[] = useMemo(() => {
    if (!resp?.by_category) return []
    return Object.values(resp.by_category).flat()
  }, [resp])

  // ── Derived state ───────────────────────────────────────────────────────

  // Group by category_id (number), sorted numerically
  const groups = useMemo(() => {
    if (!experiences) return new Map<number, Experience[]>()
    const map = new Map<number, Experience[]>()
    for (const exp of experiences) {
      const cat = exp.category_id
      if (!map.has(cat)) map.set(cat, [])
      map.get(cat)!.push(exp)
    }
    for (const [, list] of map) {
      list.sort((a, b) => {
        if (a.is_suppressed !== b.is_suppressed) return a.is_suppressed ? 1 : -1
        return b.confidence - a.confidence
      })
    }
    return new Map([...map.entries()].sort(([a], [b]) => a - b))
  }, [experiences])

  // Whether all non-suppressed entries meet the quality threshold
  const canApproveAll = useMemo(() => {
    if (!experiences || experiences.length === 0) return false
    const active = experiences.filter((e) => !e.is_suppressed && !e.is_superseded)
    if (active.length === 0) return false
    return active.every((e) => e.confidence >= 0.5)
  }, [experiences])

  const alreadyApproved = phonePackage?.gate_conditions.experience_human_approved ?? false

  // ── Approve All handler ─────────────────────────────────────────────────

  async function handleApproveAll() {
    if (!sessionId || !urlRegistryId) return
    setIsApproving(true)
    try {
      const payload: ExperiencesApprovePayload = {
        final_id:        useJarvisStore.getState().finalId!,
        url_registry_id: urlRegistryId,
      }
      await adminApi('/approval/experiences/approve', {
        method: 'POST',
        body:   payload,
      })
      toast.success('All experiences approved — experience gate cleared')
      await refreshPhonePackage()
      refetch()
    } catch (err) {
      const msg =
        err instanceof AdminApiError
          ? `${err.status}: ${typeof err.detail === 'object' ? JSON.stringify(err.detail) : err.detail}`
          : 'Unexpected error'
      toast.error(`Approve failed: ${msg}`)
    } finally {
      setIsApproving(false)
    }
  }

  // ── Loading ─────────────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-48 text-[var(--color-text-muted)]">
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 rounded-full bg-[var(--color-running)] status-pulse" />
          <span className="text-sm">Loading experiences…</span>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-4 rounded-lg border border-[var(--color-error)]/30 bg-[var(--color-error)]/5 m-3">
        <div className="flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-[var(--color-error)] font-medium">Failed to load experiences</p>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
              {error instanceof Error ? error.message : 'Unknown error'}
            </p>
          </div>
        </div>
      </div>
    )
  }

  if (!experiences || experiences.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-48 gap-2 text-[var(--color-text-muted)]">
        <MessageSquare className="w-8 h-8 opacity-30" />
        <p className="text-sm">No experiences found for this phone</p>
      </div>
    )
  }

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-full">

      {/* ── Approve All bar ─────────────────────────────────────────────── */}
      <div className={cn(
        'flex items-center justify-between gap-3 px-3 py-2.5 border-b border-[var(--color-border)] flex-shrink-0',
        alreadyApproved ? 'bg-[var(--color-done)]/5' : 'bg-[var(--color-bg-elevated)]',
      )}>
        <div className="flex items-center gap-2 min-w-0">
          {alreadyApproved ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-[var(--color-done)] flex-shrink-0" />
              <span className="text-xs text-[var(--color-done)] font-medium">Experiences approved</span>
            </>
          ) : canApproveAll ? (
            <span className="text-xs text-[var(--color-text-muted)]">
              All active entries meet quality threshold — ready to approve
            </span>
          ) : (
            <span className="text-xs text-[var(--color-text-muted)]">
              Suppress low-confidence entries or wait for confidence ≥ 0.50
            </span>
          )}
        </div>

        {!alreadyApproved && (
          <button
            onClick={handleApproveAll}
            disabled={!canApproveAll || isApproving}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium flex-shrink-0 transition-colors',
              canApproveAll && !isApproving
                ? 'bg-[var(--color-done)]/15 text-[var(--color-done)] border border-[var(--color-done)]/30 hover:bg-[var(--color-done)]/25'
                : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] border border-[var(--color-border)] cursor-not-allowed',
            )}
          >
            {isApproving
              ? <Loader2 className="w-3 h-3 animate-spin" />
              : <ThumbsUp className="w-3 h-3" />
            }
            Approve All
          </button>
        )}
      </div>

      {/* ── Grouped experience cards ─────────────────────────────────────── */}
      <div className="flex-1 min-h-0 overflow-y-auto panel-scroll-light px-3 py-3 flex flex-col gap-4">
        {[...groups.entries()].map(([categoryId, entries]) => (
          <div key={categoryId} className="flex flex-col gap-2">
            <p className="text-[10px] uppercase tracking-widest text-[var(--color-text-disabled)] font-medium px-0.5">
              {entries[0]?.category_name ?? `Category ${categoryId}`}
            </p>

            {/* Cards */}
            {entries.map((exp) => (
              <ExperienceCard
                key={exp.experience_id}
                experience={exp}
                onMutated={() => refetch()}
              />
            ))}
          </div>
        ))}
      </div>

    </div>
  )
}
