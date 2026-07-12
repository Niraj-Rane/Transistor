'use client'

// Auth helpers — thin wrappers over supabase-js for the login UI, plus the
// backend confirm/merge call. Credentials go straight to Supabase; the backend
// only ever receives the resulting JWT.

import { supabase } from './supabaseClient'
import { userApi } from './userApi'
import type { Account } from '@/store/authStore'

export async function signInEmail(email: string, password: string) {
  return supabase.auth.signInWithPassword({ email, password })
}

export async function signUpEmail(email: string, password: string) {
  return supabase.auth.signUp({ email, password })
}

export async function signInGoogle() {
  return supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${window.location.origin}/find` },
  })
}

export async function signOut() {
  return supabase.auth.signOut()
}

// Confirm the session with the backend and (on first login) trigger the merge of
// anonymous history into the account. Safe to call repeatedly — it's idempotent.
export async function confirmAccount(): Promise<Account> {
  return userApi<Account>('/auth/me')
}

export async function updateProfile(patch: {
  display_name?: string
  locale?: string
  country?: string
}): Promise<Account> {
  return userApi<Account>('/auth/profile', { method: 'POST', body: patch })
}
