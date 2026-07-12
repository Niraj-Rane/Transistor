'use client'

import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { useJarvisStore } from '@/store/jarvisStore'
import { useRefreshPhonePackage } from '../useRefreshPhonePackage'
import { StagingCard } from './StagingCard'
import { CameraFeatureWizard } from './CameraFeatureWizard'
import type {
  ResolvedStagingEntry,
  ResolvedStagingQueueResponse,
  StagingEntry,
  StagingGroup,
  StagingQueueResponse,
} from '@/types/staging'
import { ChevronDown, ChevronRight, Package, CheckCircle2, Lock, LockOpen, Loader2, Plus } from 'lucide-react'

// ── Helpers ────────────────────────────────────────────────────────────────

function tableLabel(table: string): string {
  const stripped = table.includes('.') ? table.split('.').pop()! : table
  return stripped
    .replace(/^lookup_/, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

// Convert a backend ResolvedStagingEntry into a shape StagingCard can render.
// StagingCard only needs the base StagingEntry columns; the resolution data is
// consumed through the resolvedStagingPreview store seeded below.
function toStagingEntry(r: ResolvedStagingEntry): StagingEntry {
  return {
    staging_id:          r.staging_id,
    extracted_value:     r.extracted_value,
    target_lookup_table: r.target_lookup_table,
    field_path:          r.field_path,
    source_stage:        r.source_stage,
    status:              r.status,
    created_at:          r.created_at,
  }
}

// Map a resolved-entry's DB status → the StagingResolution vocab used in the
// store preview. Backend stores 'committed_as_null' but the API resolution
// vocab uses 'commit_as_null'. /staging/resolve maps one to the other; here we
// reverse it so the store stays consistent with the request side.
function statusToResolution(
  status: string,
): 'inserted_new' | 'mapped_to_existing' | 'commit_as_null' | null {
  if (status === 'inserted_new')        return 'inserted_new'
  if (status === 'mapped_to_existing')  return 'mapped_to_existing'
  if (status === 'committed_as_null')   return 'commit_as_null'
  return null  // 'rejected' or unknown
}

// Build the human-readable badge value for an audit-view card. Mirrors the
// displayValue the resolve flow writes into resolvedStagingPreview during the
// unlocked phase, so the StagingCard chip renders identically. Accurate across
// all states so the Staged tab reads as a provenance record before AND after
// commit.
function resolvedDisplayValue(r: ResolvedStagingEntry): string {
  if (r.status === 'mapped_to_existing') {
    return r.resolved_lookup_name
      ? `Mapped → ${r.resolved_lookup_name}`
      : `Mapped → #${r.resolved_lookup_id ?? '?'}`
  }
  if (r.status === 'inserted_new') {
    // resolved_lookup_id is set only once the row has actually been inserted
    // at commit. Before that it's a deferred insert awaiting commit.
    return r.resolved_lookup_id != null ? 'Inserted as new' : 'Will insert as new'
  }
  if (r.status === 'committed_as_null') return 'Committed as null'
  if (r.status === 'pending_review')    return 'Pending review'
  if (r.status === 'rejected')          return 'Rejected'
  return r.status
}

// ── StagingQueueTab ────────────────────────────────────────────────────────

export function StagingQueueTab() {
  // Source url_registry_id and finalId from jarvisStore
  const urlRegistryId       = useJarvisStore((s) => s.phonePackage?.url_registry_id)
  const finalId             = useJarvisStore((s) => s.finalId)
  const resolvedPreview     = useJarvisStore((s) => s.resolvedStagingPreview)
  const lockedIn            = useJarvisStore((s) => s.stagingLockedIn)
  const lockError           = useJarvisStore((s) => s.stagingLockError)
  const refreshPhonePackage = useRefreshPhonePackage()

  const [expandedCards,   setExpandedCards]   = useState<Set<number>>(new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [locking,         setLocking]         = useState(false)

  // Manual "add missed camera feature": holds the lookup-table key of the group
  // whose empty draft wizard is open (one at a time); null = none open. The
  // draft is in-memory only — no DB row exists until the admin clicks Insert
  // new inside the wizard, which mints the staging row then resolves it.
  const [draftOpen, setDraftOpen] = useState<string | null>(null)

  const { data, isLoading, error, refetch } = useQuery<
    StagingQueueResponse | ResolvedStagingQueueResponse
  >({
    queryKey: ['staging-queue', urlRegistryId, lockedIn ? 'resolved' : 'pending'],
    queryFn:  () =>
      lockedIn
        ? adminApi<ResolvedStagingQueueResponse>(
            '/approval/staging-queue/resolved',
            { query: { url_registry_id: urlRegistryId! } },
          )
        : adminApi<StagingQueueResponse>(
            '/approval/staging-queue',
            { query: { url_registry_id: urlRegistryId! } },
          ),
    enabled: !!urlRegistryId,
  })

  // When the resolved view loads, seed the in-store resolution preview from
  // the backend rows. This is the safety net for the case where the
  // localStorage checkpoint is missing or stale (different machine, cleared
  // storage, etc.). Writes go through setStagingPreview which is idempotent;
  // we only seed entries that aren't already in the store so we don't clobber
  // a richer client-side preview (e.g. one that still has new_row_data).
  useEffect(() => {
    if (!lockedIn || !data) return
    const byTable = (data as ResolvedStagingQueueResponse).by_lookup_table
    if (!byTable) return
    const store = useJarvisStore.getState()
    for (const entries of Object.values(byTable)) {
      for (const e of entries as ResolvedStagingEntry[]) {
        const key = String(e.staging_id)
        if (store.resolvedStagingPreview[key]) continue  // keep richer client copy
        let resolution = statusToResolution(e.status)
        // A pending_review row that already carries a deferred-insert payload
        // (new_row_data + resolution_target_table) was authored as an
        // 'insert new' choice that hasn't been flushed/committed yet. Seed it
        // as inserted_new so the UI reconstructs the admin's resolution from
        // the DB even when localStorage is empty (cleared / different machine).
        // This is what makes unlock → re-lock robust without re-typing.
        if (!resolution && e.status === 'pending_review'
            && e.new_row_data && e.resolution_target_table) {
          resolution = 'inserted_new'
        }
        if (!resolution) continue
        store.setStagingPreview(e.staging_id, {
          staging_id:              e.staging_id,
          field_path:              e.field_path,
          displayValue:            resolvedDisplayValue(e),
          resolution,
          resolved_lookup_id:      e.resolved_lookup_id,
          new_row_data:            e.new_row_data,
          resolution_target_table: e.resolution_target_table,
        })
      }
    }
  }, [lockedIn, data])

  // Flatten by_lookup_table → StagingEntry[] and group client-side.
  // resolvedCount keys off staging_id (one preview per staged value), so array
  // FK fields with several staged values count each one independently.
  const groups: StagingGroup[] = useMemo(() => {
    if (!data?.by_lookup_table) return []
    return Object.entries(data.by_lookup_table).map(([table, entries]) => {
      // Normalise resolved entries down to the base StagingEntry shape so the
      // grouping + rendering pipeline stays identical for both views.
      const normalised: StagingEntry[] = lockedIn
        ? (entries as ResolvedStagingEntry[]).map(toStagingEntry)
        : (entries as StagingEntry[])
      return {
        table,
        label:         tableLabel(table),
        entries:       normalised,
        resolvedCount: normalised.filter(
          (e) => resolvedPreview[String(e.staging_id)] !== undefined,
        ).length,
        totalCount: normalised.length,
      }
    })
  }, [data, resolvedPreview, lockedIn])

  const totalUnresolved = useMemo(
    () => groups.reduce((acc, g) => acc + (g.totalCount - g.resolvedCount), 0),
    [groups],
  )

  const isAllResolved = totalUnresolved === 0

  const toggleCard  = (id: number) => setExpandedCards((prev) => {
    const next = new Set(prev)
    next.has(id) ? next.delete(id) : next.add(id)
    return next
  })

  const toggleGroup = (table: string) => setCollapsedGroups((prev) => {
    const next = new Set(prev)
    next.has(table) ? next.delete(table) : next.add(table)
    return next
  })

  const handleResolved = (stagingId: number) => {
    // Resolution is store-only — just collapse the card, no API call here
    setExpandedCards((prev) => {
      const next = new Set(prev)
      next.delete(stagingId)
      return next
    })
  }

  // True for the camera-features group. target_lookup_table is the 3-part FK-map
  // value "mobile_specs.lookup_camera_features.canonical"; the table name is the
  // MIDDLE segment, so match it anywhere in the path (mirrors StagingCard).
  const isCameraGroup = (table: string) =>
    table.split('.').includes('lookup_camera_features')

  // Called by the draft CameraFeatureWizard after it has minted the manual
  // staging row (POST /staging/manual) and written its resolution preview to
  // the store. We refetch the queue so the new row shows up as a normal resolved
  // card, refresh the gate counter, and close the draft. No DB write to
  // mobile_specs has occurred — only a pending staging row, resolved in-store.
  async function handleDraftInserted() {
    await refetch()
    refreshPhonePackage()
    setDraftOpen(null)
  }

  // Delete an admin-added manual feature entirely. The backend guard only
  // removes rows with source_stage='admin_manual' AND status='pending_review',
  // so this can never touch a pipeline-staged value or a locked-in one. We also
  // clear any in-store resolution preview for that staging_id, then refetch.
  async function handleDeleteManual(stagingId: number) {
    if (!urlRegistryId || !finalId) return
    try {
      await adminApi(`/approval/staging/manual/${stagingId}`, {
        method: 'DELETE',
        query: { url_registry_id: urlRegistryId, final_id: finalId },
      })
      useJarvisStore.getState().clearStagingPreviewEntry(stagingId)
      await refetch()
      refreshPhonePackage()
    } catch (err) {
      const parsed = reportError(err, `/approval/staging/manual/${stagingId}`, { context: 'Staging' })
      useJarvisStore.getState().setStagingLockError(
        parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title,
      )
    }
  }

  // ── Lock In: flush all previews to the backend in one batch ───────────────
  async function handleLockIn() {
    if (!finalId || !urlRegistryId) return
    setLocking(true)
    useJarvisStore.getState().setStagingLockError(null)
    try {
      const previews = Object.values(resolvedPreview)
      await Promise.all(previews.map((p) =>
        adminApi('/approval/staging/resolve', {
          method: 'POST',
          body: {
            staging_id:              p.staging_id,
            final_id:                finalId,
            url_registry_id:         urlRegistryId,
            resolution:              p.resolution,
            resolved_lookup_id:      p.resolved_lookup_id ?? null,
            new_row_data:            p.new_row_data ?? null,
            resolution_target_table: p.resolution_target_table ?? null,
          },
        })
      ))
      useJarvisStore.getState().setStagingLockedIn(true)
      refreshPhonePackage()   // pulls pending_staging_values = 0 into the gate
    } catch (err) {
      // Classify the staging resolution failure (type mismatch, unresolved FK,
      // C7 race, brand not seeded, etc.) so the footer shows a one-glance title
      // + fix and the full detail lands in the error history/panel.
      const parsed = reportError(err, '/approval/staging/resolve', { context: 'Staging' })
      useJarvisStore.getState().setStagingLockError(
        parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title,
      )
    } finally {
      setLocking(false)
    }
  }

  // ── Unlock: revert all staging rows back to pending_review ────────────────
  async function handleUnlock() {
    if (!finalId || !urlRegistryId) return
    setLocking(true)
    useJarvisStore.getState().setStagingLockError(null)
    try {
      await adminApi('/approval/staging/reset', {
        method: 'POST',
        body: { url_registry_id: urlRegistryId, final_id: finalId },
      })
      useJarvisStore.getState().setStagingLockedIn(false)
      // NOTE: deliberately NOT calling clearStagingPreview() — keep the admin's
      // resolution choices so they stay visible and editable after unlock and
      // rehydrate on re-open. (This previously wiped the preview + checkpoint,
      // which is why unlocking after a commit lost everything entered.)
      refreshPhonePackage()
      refetch()
    } catch (err) {
      const parsed = reportError(err, '/approval/staging/reset', { context: 'Staging' })
      useJarvisStore.getState().setStagingLockError(
        parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title,
      )
    } finally {
      setLocking(false)
    }
  }

  // ── Loading / Error / Empty ────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-48 gap-2 text-[var(--color-text-muted)]">
        <div className="w-3 h-3 rounded-full bg-[var(--color-blue-primary)] animate-pulse" />
        <span className="text-sm">Loading staging queue…</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-4 m-3 rounded-lg border border-[var(--color-error)]/30 bg-[var(--color-error)]/5">
        <p className="text-sm text-[var(--color-error)]">
          Failed to load staging queue: {error instanceof Error ? error.message : 'Unknown error'}
        </p>
      </div>
    )
  }

  if (!data || groups.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-48 gap-2 text-[var(--color-text-muted)]">
        <CheckCircle2 className="w-8 h-8 text-[var(--color-done)]" />
        <p className="text-sm">
          {lockedIn
            ? 'No staged values for this phone'
            : 'No staged values — all lookups resolved'}
        </p>
      </div>
    )
  }

  // ── Render ─────────────────────────────────────────────────────────────

  return (
    <div className="h-full flex flex-col gap-3 overflow-y-auto panel-scroll-light px-3 py-3">

      {/* Summary bar */}
      <div className="flex items-center gap-2 px-3 py-2 lp-surface rounded-lg">
        <Package className="w-4 h-4 text-[var(--color-text-muted)]" />
        <span className="text-xs text-[var(--color-text-muted)]">
          {totalUnresolved} unresolved across {groups.length} table{groups.length !== 1 ? 's' : ''}
        </span>
      </div>

      {/* Grouped staging cards */}
      {groups.map((group) => {
        const isCollapsed = collapsedGroups.has(group.table)
        const allResolved = group.resolvedCount === group.totalCount

        return (
          <div key={group.table} className="flex flex-col gap-1">
            {/* Group header */}
            <button
              onClick={() => toggleGroup(group.table)}
              className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-[var(--lp-accent-soft)] transition-colors text-left w-full"
            >
              {isCollapsed
                ? <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)] flex-shrink-0" />
                : <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)] flex-shrink-0" />
              }
              <span className="text-xs font-medium text-[var(--color-text-body)] flex-1">
                {group.label}
              </span>
              <span className={`text-xs tabular-nums ${allResolved ? 'text-[var(--color-done)]' : 'text-[var(--color-partial)]'}`}>
                {group.resolvedCount}/{group.totalCount}
              </span>
            </button>

            {/* Cards */}
            {!isCollapsed && (
              <div className="flex flex-col gap-1.5 ml-5">
                {group.entries.map((entry) => (
                  <StagingCard
                    key={entry.staging_id}
                    entry={entry}
                    isExpanded={expandedCards.has(entry.staging_id)}
                    onToggle={() => toggleCard(entry.staging_id)}
                    onResolved={() => handleResolved(entry.staging_id)}
                    onDeleted={() => handleDeleteManual(entry.staging_id)}
                  />
                ))}

                {/* Add missed camera feature — only for the camera-features
                    group, and only while staging is unlocked. Opens an empty
                    full wizard in draft mode; the DB row is created only when
                    the admin clicks Insert new inside it. */}
                {isCameraGroup(group.table) && !lockedIn && (
                  draftOpen === group.table ? (
                    <div className="flex flex-col gap-1.5 p-2.5 rounded-lg lp-surface">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] text-[var(--color-text-disabled)] uppercase tracking-wider">
                          Add missed feature
                        </span>
                        <button
                          onClick={() => setDraftOpen(null)}
                          className="text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] transition-colors px-1.5 py-0.5"
                        >
                          cancel
                        </button>
                      </div>
                      <CameraFeatureWizard
                        manualDraft
                        entry={{
                          staging_id:          -1,
                          extracted_value:     '',
                          target_lookup_table: 'mobile_specs.lookup_camera_features.canonical',
                          field_path:          'camera_features',
                          source_stage:        'admin_manual',
                          status:              'pending_review',
                          created_at:          '',
                        }}
                        onResolved={handleDraftInserted}
                      />
                    </div>
                  ) : (
                    <button
                      onClick={() => setDraftOpen(group.table)}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] hover:bg-[var(--lp-accent-soft)] transition-colors w-fit"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add missed feature
                    </button>
                  )
                )}
              </div>
            )}
          </div>
        )
      })}

      {/* ── Lock in / Unlock footer ────────────────────────────────────────── */}
      <div className="flex flex-col gap-1 pt-2 border-t border-[var(--color-border)]">
        <div className="flex items-center justify-end">
          {!lockedIn ? (
            <button
              onClick={handleLockIn}
              disabled={!isAllResolved || locking}
              className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                isAllResolved
                  ? 'bg-[var(--color-done)]/15 text-[var(--color-done)] border border-[var(--color-done)]/30 hover:bg-[var(--color-done)]/25'
                  : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] border border-[var(--color-border)] cursor-not-allowed'
              }`}
            >
              {locking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LockOpen className="w-3.5 h-3.5" />}
              Lock in staging
            </button>
          ) : (
            <button
              onClick={handleUnlock}
              disabled={locking}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-[var(--color-partial)]/15 text-[var(--color-partial)] border border-[var(--color-partial)]/30 hover:bg-[var(--color-partial)]/25 transition-all"
            >
              {locking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
              Staging locked — unlock
            </button>
          )}
        </div>
        {lockError && <p className="text-xs text-[var(--color-error)] text-right">{lockError}</p>}
      </div>

    </div>
  )
}
