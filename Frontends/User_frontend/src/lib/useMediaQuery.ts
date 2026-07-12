'use client'

import { useEffect, useState } from 'react'

/**
 * SSR-safe media-query hook. Returns false on the server and on first client
 * render, then updates after mount — so it never causes a hydration mismatch.
 *
 * Used by the compare flow to cap how many phones can be compared at once:
 * 4 on laptop/desktop, 2 on a phone-sized screen.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false)

  useEffect(() => {
    const mql = window.matchMedia(query)
    const onChange = () => setMatches(mql.matches)
    onChange() // sync immediately on mount
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])

  return matches
}

// Tailwind's `lg` breakpoint is 1024px. At/above it we treat the screen as a
// laptop (cap 4); below it as mobile/tablet (cap 2).
export function useCompareCap(): number {
  const isLargeScreen = useMediaQuery('(min-width: 1024px)')
  return isLargeScreen ? 4 : 2
}
