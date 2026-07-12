'use client'

/**
 * errorStore.ts — persistent, classified error state for the admin app.
 *
 * WHY THIS EXISTS
 * The old flow pushed raw JSON into a 4-second toast. Real pipeline errors —
 * commit failures, staging resolution, Gemini/YouTube/Firecrawl faults — carry
 * structured, actionable detail that a disappearing toast destroys. This store
 * holds a parsed error until the user dismisses it, and keeps a capped history
 * so the LogDrawer (or any history view) can list recent errors.
 *
 * NOTE ON logStore: the existing logStore is a REQUEST-TIMING log (method/path/
 * status/duration) — not a message log. We deliberately do NOT overload it with
 * error-message semantics. This store owns error history itself.
 *
 * USAGE (from any surface)
 *   import { reportError } from '@/store/errorStore'
 *   try { await adminApi(...) }
 *   catch (err) { reportError(err, '/approval/commit', { context: 'Commit' }) }
 *
 * Then render <ErrorPanel /> once in the surface (or globally in the shell).
 */

import { create } from 'zustand'
import { parseApiError, type ParsedError } from '@/lib/apiError'

export interface ReportedError extends ParsedError {
  id: string
  at: number
  context?: string
  path?: string
  expanded?: boolean
}

interface ErrorStore {
  /** Live errors shown in panels (dismissable). */
  errors: ReportedError[]
  /** Capped history of every reported error, for the drawer/history view. */
  history: ReportedError[]
  push: (e: ReportedError) => void
  dismiss: (id: string) => void
  dismissAll: () => void
  dismissContext: (context: string) => void
  toggleExpanded: (id: string) => void
  clearHistory: () => void
}

export const useErrorStore = create<ErrorStore>((set, get) => ({
  errors: [],
  history: [],
  push: (e) => {
    // Collapse rapid duplicates so a retry loop doesn't stack identical panels.
    const now = e.at
    const dup = get().errors.find(
      (x) =>
        x.code === e.code &&
        x.title === e.title &&
        x.context === e.context &&
        now - x.at < 5000,
    )
    if (dup) return
    set((s) => ({
      errors: [e, ...s.errors],
      history: [e, ...s.history].slice(0, 100), // keep last 100 for history
    }))
  },
  dismiss: (id) => set((s) => ({ errors: s.errors.filter((x) => x.id !== id) })),
  dismissAll: () => set({ errors: [] }),
  dismissContext: (context) =>
    set((s) => ({ errors: s.errors.filter((x) => x.context !== context) })),
  toggleExpanded: (id) =>
    set((s) => ({
      errors: s.errors.map((x) =>
        x.id === id ? { ...x, expanded: !x.expanded } : x,
      ),
    })),
  clearHistory: () => set({ history: [] }),
}))

// ── The one function every surface calls ────────────────────────────────────

interface ReportOptions {
  /** Short label for where the error happened, shown as an eyebrow. */
  context?: string
}

/**
 * Parse `err`, push it to the persistent panel + history, and return the
 * ReportedError so callers can branch on severity/retryable (e.g. auto-retry
 * transients, or special-case an informational 409).
 */
export function reportError(
  err: unknown,
  path = '',
  opts: ReportOptions = {},
): ReportedError {
  const parsed: ParsedError = parseApiError(err, path)
  const reported: ReportedError = {
    ...parsed,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    at: Date.now(),
    context: opts.context,
    path,
    expanded: false,
  }
  useErrorStore.getState().push(reported)
  return reported
}
