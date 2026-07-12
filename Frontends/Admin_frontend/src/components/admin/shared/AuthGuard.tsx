'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useAuthStore } from '@/store/authStore'

/**
 * AuthGuard — gate for the (admin) route group.
 *
 * On mount we hydrate the session from sessionStorage (survives refresh, cleared
 * on browser close). We must WAIT for hydration (`ready`) before deciding to
 * redirect — otherwise a refresh would bounce to /login in the brief moment
 * before the persisted token is restored.
 *
 * Flow:
 *   - not ready yet        → render nothing (hydrating)
 *   - ready && no token    → redirect to /login?next=… (preserve destination)
 *   - ready && has token   → render the protected app
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const token = useAuthStore((s) => s.token)
  const ready = useAuthStore((s) => s.ready)
  const hydrate = useAuthStore((s) => s.hydrate)

  // Restore any persisted session once on mount.
  useEffect(() => {
    hydrate()
  }, [hydrate])

  // Once hydration has settled, redirect if there's still no token.
  useEffect(() => {
    if (ready && !token) {
      const next = encodeURIComponent(pathname)
      router.replace(`/login?next=${next}`)
    }
  }, [ready, token, pathname, router])

  // Hydrating, or unauthenticated & about to redirect → render nothing to avoid
  // a flash of protected UI.
  if (!ready || !token) return null

  return <>{children}</>
}
