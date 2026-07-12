// D1 — first-party page-view beacon (self-hosted analytics).
//
// Fires a lightweight POST /analytics/pageview to the user backend on every
// page load / client-side route change. No cookies, no third-party tracker; the
// only identifiers sent are:
//   * visitor_id  — an anonymous, stable id we generate in localStorage. Not PII.
//   * session_uuid— the funnel's anon-session id, ONLY when it is a valid UUID.
//
// The call is deliberately best-effort and non-blocking: we use navigator
// .sendBeacon when available (survives page unloads, never delays navigation)
// and fall back to a keepalive fetch. All errors are swallowed — analytics must
// never affect the page it measures.

import { getAnonSession } from '@/store/authStore'

const BASE_URL =
  process.env.NEXT_PUBLIC_USER_API_URL ?? 'http://127.0.0.1:8001'

const VISITOR_KEY = 'transistor.visitor_id'
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Get or lazily create a stable anonymous visitor id. This is distinct from the
// funnel anon-session: it exists for EVERY visitor (even one who only browses),
// which is what lets us count unique visitors and traffic that never enters the
// recommendation funnel.
function getVisitorId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    let id = window.localStorage.getItem(VISITOR_KEY)
    if (!id) {
      id =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `v_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
      window.localStorage.setItem(VISITOR_KEY, id)
    }
    return id
  } catch {
    return null // storage disabled — we just won't have a stable id
  }
}

/**
 * Send one page-view beacon for the given path. Safe to call anywhere; never
 * throws, never blocks navigation.
 */
export function sendPageView(path: string): void {
  if (typeof window === 'undefined') return

  try {
    const anon = getAnonSession()
    const body: Record<string, unknown> = {
      path,
      referrer: document.referrer || undefined,
      visitor_id: getVisitorId() || undefined,
      // Only attach as session_uuid if it is actually a UUID (the backend column
      // is uuid-typed; a non-uuid would be dropped/rejected anyway).
      session_uuid: anon && UUID_RE.test(anon) ? anon : undefined,
    }

    const url = `${BASE_URL}/analytics/pageview`
    const json = JSON.stringify(body)

    // Prefer sendBeacon: fire-and-forget, survives unload, never delays the page.
    if (navigator.sendBeacon) {
      const blob = new Blob([json], { type: 'application/json' })
      const ok = navigator.sendBeacon(url, blob)
      if (ok) return
      // fall through to fetch if the browser refused the beacon
    }

    // Fallback: keepalive fetch so it still completes if the page is navigating.
    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: json,
      keepalive: true,
      cache: 'no-store',
    }).catch(() => {
      /* swallow — analytics must never surface an error */
    })
  } catch {
    /* swallow everything */
  }
}
