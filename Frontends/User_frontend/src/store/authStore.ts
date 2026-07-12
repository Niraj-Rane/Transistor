'use client'

// Auth store — session + resolved-account state, shared across the app.
// Zustand (already the project's store lib). This does NOT handle credentials
// (that's supabaseClient); it mirrors the current session and the account row
// the backend resolves, and exposes helpers the UI reads.

import { create } from 'zustand'
import type { Session } from '@supabase/supabase-js'

// The account row shape returned by the backend GET /auth/me.
export interface Account {
  user_id: string
  auth_user_id: string | null
  is_anonymous: boolean
  display_name: string | null
  locale: string | null
  country: string | null
}

interface AuthState {
  // 'loading' until the first session check resolves, so the UI can avoid a
  // flash of the signed-out state on refresh for an already-logged-in user.
  status: 'loading' | 'signed_in' | 'signed_out'
  session: Session | null
  account: Account | null
  setSession: (s: Session | null) => void
  setAccount: (a: Account | null) => void
  reset: () => void
}

export const useAuthStore = create<AuthState>((set) => ({
  status: 'loading',
  session: null,
  account: null,
  setSession: (session) =>
    set({
      session,
      status: session ? 'signed_in' : 'signed_out',
      // Clear the resolved account when the session goes away.
      ...(session ? {} : { account: null }),
    }),
  setAccount: (account) => set({ account }),
  reset: () => set({ status: 'signed_out', session: null, account: null }),
}))

// ── Anonymous session id ──────────────────────────────────────────────────────
// The chat funnel is anonymous until a user logs in. The backend stamps every
// conversation with an owner resolved from this id, and on first login it MERGES
// those anonymous conversations into the account. We persist the id in
// localStorage so it survives reloads and is available to send as X-Anon-Session
// on the first authenticated call. (Previously the frontend never kept this, so
// there was nothing to merge — this closes that gap.)
const ANON_KEY = 'transistor.anon_session'

export function getAnonSession(): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(ANON_KEY)
  } catch {
    return null
  }
}

export function setAnonSession(id: string): void {
  if (typeof window === 'undefined' || !id) return
  try {
    window.localStorage.setItem(ANON_KEY, id)
  } catch {
    /* storage disabled — merge just won't carry; non-fatal */
  }
}
