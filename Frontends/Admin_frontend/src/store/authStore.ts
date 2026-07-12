import { create } from 'zustand'

/**
 * authStore — admin session state, persisted to sessionStorage.
 *
 * DESIGN: the access token is kept in sessionStorage (NOT localStorage). This
 * means it survives a page refresh and same-tab navigation, but is cleared when
 * the tab/browser is closed — which honours "sign in every time per browser
 * session" without logging the admin out on every refresh.
 *
 * localStorage is deliberately NOT used: it would persist across full browser
 * restarts, which we don't want for the sensitive admin area. The token is also
 * short-lived and every request is re-validated server-side (session can be
 * revoked), so the stored copy has a small blast radius.
 *
 * The token is read by adminApi() at request time via getAccessToken() so we
 * don't couple the fetch layer to React render cycles.
 */

export interface AdminIdentity {
  admin_id: string
  username: string
  permission_level: number // 0 = leader/God, 1 = admin
  display_name: string | null
}

interface AuthState {
  token: string | null
  admin: AdminIdentity | null
  /** True once we've attempted to hydrate from sessionStorage on load. */
  ready: boolean

  setSession: (token: string, admin: AdminIdentity) => void
  clearSession: () => void
  setReady: (ready: boolean) => void
  hydrate: () => void
}

const STORAGE_KEY = 'sutradhar_auth'

/** Read persisted session from sessionStorage (browser only). */
function readPersisted(): { token: string; admin: AdminIdentity } | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.token && parsed?.admin) return parsed
    return null
  } catch {
    return null
  }
}

function writePersisted(token: string, admin: AdminIdentity): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ token, admin }))
  } catch {
    /* storage full / unavailable — session stays in memory only */
  }
}

function clearPersisted(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
}

export const useAuthStore = create<AuthState>((set) => ({
  token: null,
  admin: null,
  ready: false,

  setSession: (token, admin) => {
    writePersisted(token, admin)
    set({ token, admin, ready: true })
  },

  clearSession: () => {
    clearPersisted()
    set({ token: null, admin: null, ready: true })
  },

  setReady: (ready) => set({ ready }),

  /** Restore token+identity from sessionStorage on app load. Call once. */
  hydrate: () => {
    const persisted = readPersisted()
    if (persisted) {
      set({ token: persisted.token, admin: persisted.admin, ready: true })
    } else {
      set({ ready: true })
    }
  },
}))

/**
 * Non-hook accessor for the fetch layer. adminApi() calls this on every request
 * so it always sends the current token without needing to be a React component.
 */
export function getAccessToken(): string | null {
  return useAuthStore.getState().token
}

/** Clears the session from outside React (e.g. adminApi on a 401). */
export function clearSessionExternal(): void {
  useAuthStore.getState().clearSession()
}

export function isLeader(): boolean {
  return useAuthStore.getState().admin?.permission_level === 0
}

/** Level 0 is "God" (the single leader); everyone else is an Admin. */
export function isGod(): boolean {
  return useAuthStore.getState().admin?.permission_level === 0
}

/** Human-readable role label for a permission level. */
export function roleLabel(level: number): string {
  return level === 0 ? 'God' : 'Admin'
}
