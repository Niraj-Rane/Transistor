'use client'

import { useEffect, useRef, useState } from 'react'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import {
  useJarvisStore,
  type ApprovalPackage,
  type EvidenceEntry,
  type PreCommitResult,
} from '@/store/jarvisStore'

interface SessionStartResponse {
  session_id:  number
  final_id:    number
  admin_user:  string
}

interface EvidenceTableResponse {
  final_id:          number
  url_registry_id:   number
  entries:           EvidenceEntry[]
  ungrounded_fields: string[]
  total_fields:      number
  grounded_count:    number
  ungrounded_count:  number
}

export type SessionStatus =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'error'; message: string; auth: boolean }

/**
 * useJarvisSession — manages the full lifecycle of one Jarvis review session.
 *
 * On mount, runs four calls in this order:
 *   1. POST /approval/session/start          → store session_id
 *   2. GET  /approval/phone/{final_id}       → store phone package
 *   3. GET  /approval/evidence-table/{id}    → build evidence map
 *   4. GET  /approval/validate-pre-commit/X  → store pre-commit result (404 OK on first visit)
 *
 * On unmount: POST /approval/session/close (best-effort, also wired to beforeunload).
 *
 * StrictMode-safe: a ref flag prevents double session/start in React's dev mount cycle.
 */
export function useJarvisSession(finalId: number) {
  const [status, setStatus] = useState<SessionStatus>({ kind: 'idle' })

  const {
    setFinalId,
    setSessionId,
    setPhonePackage,
    setEvidenceMap,
    setPreCommitResult,
    reset,
  } = useJarvisStore()

  // Ref-tracked session id so the cleanup function can read the latest value
  // without re-running the effect.
  const sessionIdRef = useRef<number | null>(null)

  // StrictMode guard — prevents the bootstrap effect from running twice in dev.
  const bootedRef = useRef(false)

  useEffect(() => {
    if (bootedRef.current) return
    bootedRef.current = true

    let cancelled = false

    async function bootstrap() {
      setStatus({ kind: 'loading' })
      setFinalId(finalId)

      try {
        // 1. Open the session
        const session = await adminApi<SessionStartResponse>('/approval/session/start', {
          method: 'POST',
          body:   { final_id: finalId, initial_view: 'ui_view' },
        })
        if (cancelled) return
        sessionIdRef.current = session.session_id
        setSessionId(session.session_id)

        // 2 & 3 — phone package and evidence table in parallel
        const [phonePkg, evidenceTable] = await Promise.all([
          adminApi<ApprovalPackage>(`/approval/phone/${finalId}`),
          adminApi<EvidenceTableResponse>(`/approval/evidence-table/${finalId}`),
        ])
        if (cancelled) return

        setPhonePackage(phonePkg)

        const evidenceMap = new Map<string, EvidenceEntry>()
        for (const entry of evidenceTable.entries) {
          // Primary key: exact field_path (scalars + junction elements alike).
          // The right panel resolves highlightRequest against this key.
          evidenceMap.set(entry.field_path, entry)

          // Junction-array elements additionally get a value-based key so the
          // array editor can match evidence to the correct pill by value,
          // independent of the normalizer's dedup/sort reordering.
          // Synthetic key shape: "{parentPath}::value::{element_value}"
          // where parentPath strips the trailing [index] from field_path.
          if (entry.element_value != null) {
            const parentPath = entry.field_path.replace(/\[\d+\]$/, '')
            evidenceMap.set(
              `${parentPath}::value::${entry.element_value}`,
              entry,
            )
          }
        }
        setEvidenceMap(evidenceMap)

        // 4 — pre-commit validation status (may 404 on first visit; that's fine)
        try {
          const preCommit = await adminApi<PreCommitResult>(
            `/approval/validate-pre-commit/${finalId}`,
          )
          if (!cancelled) setPreCommitResult(preCommit)
        } catch (err) {
          if (err instanceof AdminApiError && err.status === 404) {
            // Validation has never been run — leave preCommitResult as null
            if (!cancelled) setPreCommitResult(null)
          } else if (!cancelled) {
            // Non-404 error on validation — surface but don't block the shell
            console.warn('useJarvisSession: pre-commit fetch failed', err)
          }
        }

        if (!cancelled) setStatus({ kind: 'ready' })
      } catch (err) {
        if (cancelled) return
        if (err instanceof AdminApiError) {
          setStatus({
            kind:    'error',
            auth:    err.status === 401,
            message:
              err.status === 401
                ? 'Authentication failed — check NEXT_PUBLIC_ADMIN_API_KEY in .env.local'
                : err.status === 404
                  ? `Phone (final_id=${finalId}) not found`
                  : `Failed to load session: HTTP ${err.status}`,
          })
        } else {
          setStatus({
            kind:    'error',
            auth:    false,
            message: err instanceof Error ? err.message : 'Unknown error loading session',
          })
        }
      }
    }

    bootstrap()

    // Cleanup — fire session/close on unmount
    return () => {
      cancelled = true
      const sid = sessionIdRef.current
      if (sid != null) {
        // Best-effort fire-and-forget; we don't await this in cleanup
        adminApi('/approval/session/close', {
          method: 'POST',
          body:   { session_id: sid, outcome: 'deferred' },
        }).catch(() => { /* swallow — session close is best effort */ })
      }
      bootedRef.current = false  // restored: allows Effect 2 to re-run bootstrap after StrictMode cancels Effect 1
      reset()
    }
  }, [finalId]) // eslint-disable-line react-hooks/exhaustive-deps

  // beforeunload fallback — fires session/close if the user closes the tab
  useEffect(() => {
    const handler = () => {
      const sid = sessionIdRef.current
      if (sid == null) return
      // Use sendBeacon when available — it's the only fetch that reliably
      // completes during page unload. Falls back to a sync XHR otherwise.
      try {
        const payload = JSON.stringify({ session_id: sid, outcome: 'deferred' })
        const baseUrl = process.env.NEXT_PUBLIC_ADMIN_API_URL!
        const blob = new Blob([payload], { type: 'application/json' })
        // sendBeacon does not allow custom headers (no X-API-Key), so the
        // backend session/close still requires auth — accept that this will
        // log a 401. The session row stays open until the next start clears it.
        navigator.sendBeacon?.(`${baseUrl}/approval/session/close`, blob)
      } catch { /* nothing useful to do here */ }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])

  /**
   * refreshPhonePackage — re-fetches the approval package and updates the store.
   * Call this after any mutation that may have changed gate conditions, conflicts,
   * staging counts, or final_json values. Does NOT refresh the pre-commit result —
   * that's only re-fetched when the admin explicitly clicks "Pre-commit validation".
   */
  async function refreshPhonePackage() {
    try {
      const pkg = await adminApi<ApprovalPackage>(`/approval/phone/${finalId}`)
      setPhonePackage(pkg)
    } catch (err) {
      console.warn('refreshPhonePackage failed', err)
    }
  }

  /**
   * refreshPreCommit — manually re-runs Phase 9 validation and updates the store.
   * Wired to the [Pre-commit validation] button in Phase 13.
   */
  async function refreshPreCommit() {
    try {
      const result = await adminApi<PreCommitResult>('/approval/validate-pre-commit', {
        method: 'POST',
        body:   { final_id: finalId },
      })
      setPreCommitResult(result)
      return result
    } catch (err) {
      console.warn('refreshPreCommit failed', err)
      return null
    }
  }

  return { status, refreshPhonePackage, refreshPreCommit }
}
