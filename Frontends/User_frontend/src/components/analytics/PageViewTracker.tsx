'use client'

// D1 — mounts once in the root layout and fires a page-view beacon on the
// initial load and on every client-side navigation. Renders nothing.
//
// Uses usePathname (App Router) to detect route changes. We intentionally track
// the pathname ONLY (not search params) so no query-string PII is ever sent —
// the backend also strips query strings defensively, but not sending them is the
// stronger guarantee.

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { sendPageView } from '@/lib/pageview'

export function PageViewTracker() {
  const pathname = usePathname()

  useEffect(() => {
    if (!pathname) return
    sendPageView(pathname)
  }, [pathname])

  return null
}
