'use client'

// AuthProvider — hydrates the auth session once on mount and keeps the store in
// sync with Supabase auth-state changes. Mounted high in the tree (layout) so
// every page can read useAuthStore. Renders its children unchanged; it's a
// side-effect provider.
//
// On sign-in it confirms the account with the backend, which also performs the
// one-time merge of anonymous chat history into the account (via the
// X-Anon-Session header userApi attaches).

import { useEffect, useRef } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { confirmAccount } from '@/lib/auth'
import { useAuthStore } from '@/store/authStore'

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const setSession = useAuthStore((s) => s.setSession)
  const setAccount = useAuthStore((s) => s.setAccount)
  // Guard so we confirm the account once per sign-in, not on every token refresh.
  const confirmedFor = useRef<string | null>(null)

  useEffect(() => {
    let active = true

    // 1. Initial hydrate — resolve any persisted session (store starts 'loading').
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return
      setSession(data.session)
      if (data.session) {
        confirmedFor.current = data.session.user.id
        confirmAccount()
          .then((acc) => { if (active) setAccount(acc) })
          .catch(() => {/* backend confirm failed; session still valid */})
      }
    })

    // 2. React to future changes (login, logout, token refresh, tab sync).
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return
      setSession(session)
      if (session && event === 'SIGNED_IN' && confirmedFor.current !== session.user.id) {
        confirmedFor.current = session.user.id
        confirmAccount()
          .then((acc) => { if (active) setAccount(acc) })
          .catch(() => {/* non-fatal */})
      }
      if (event === 'SIGNED_OUT') {
        confirmedFor.current = null
        setAccount(null)
      }
    })

    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [setSession, setAccount])

  return <>{children}</>
}
