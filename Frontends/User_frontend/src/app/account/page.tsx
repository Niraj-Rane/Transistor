'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Check, LogOut, User, Mail, ShieldCheck } from 'lucide-react'
import { LandingNavbar } from '@/components/landing/LandingNavbar'
import { useAuthStore } from '@/store/authStore'
import { updateProfile, signOut } from '@/lib/auth'

export default function AccountPage() {
  const router = useRouter()
  const status = useAuthStore((s) => s.status)
  const account = useAuthStore((s) => s.account)
  const session = useAuthStore((s) => s.session)
  const setAccount = useAuthStore((s) => s.setAccount)

  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Gate: bounce to /login (preserving intent) once we know we're signed out.
  useEffect(() => {
    if (status === 'signed_out') router.replace('/login?next=/account')
  }, [status, router])

  // Seed the name field from the resolved account.
  useEffect(() => {
    if (account) setName(account.display_name ?? '')
  }, [account])

  if (status !== 'signed_in') {
    return (
      <div className="lp-scene min-h-screen flex flex-col">
        <LandingNavbar app />
        <div className="flex-1 flex items-center justify-center text-[var(--color-text-muted)]">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
      </div>
    )
  }

  const email = session?.user?.email ?? '—'
  const provider =
    (session?.user?.app_metadata?.provider as string | undefined) ?? 'email'
  const dirty = (account?.display_name ?? '') !== name.trim()

  async function handleSave() {
    if (!dirty || saving) return
    setSaving(true); setError(null); setSaved(false)
    try {
      const updated = await updateProfile({ display_name: name.trim() })
      setAccount(updated)
      setSaved(true)
      window.setTimeout(() => setSaved(false), 2000)
    } catch (e: any) {
      setError(e?.message ?? 'Could not save. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function handleSignOut() {
    await signOut()
    router.push('/')
  }

  return (
    <div className="lp-scene min-h-screen flex flex-col">
      <LandingNavbar app />

      <main className="flex-1 w-full max-w-[42rem] mx-auto px-5 py-10 sm:py-14">
        <header className="mb-8">
          <h1 className="lp-serif-bold text-[32px] sm:text-[38px] leading-none tracking-[-0.02em] text-[var(--lp-ink)]">
            Account
          </h1>
          <p className="text-[14px] text-[var(--color-text-muted)] mt-2">
            Manage your profile and session.
          </p>
        </header>

        {/* Identity (read-only) */}
        <section className="lp-surface p-5 sm:p-6 mb-5">
          <h2 className="text-[11px] uppercase tracking-widest text-[var(--color-text-disabled)] mb-4">
            Signed in as
          </h2>
          <dl className="flex flex-col gap-3.5">
            <Row icon={<Mail className="w-4 h-4" />} label="Email" value={email} />
            <Row
              icon={<ShieldCheck className="w-4 h-4" />}
              label="Sign-in method"
              value={provider === 'google' ? 'Google' : 'Email & password'}
            />
          </dl>
        </section>

        {/* Editable profile */}
        <section className="lp-surface p-5 sm:p-6 mb-5">
          <h2 className="text-[11px] uppercase tracking-widest text-[var(--color-text-disabled)] mb-4">
            Profile
          </h2>
          <label className="block">
            <span className="text-[13px] font-medium text-[var(--color-text-body)] mb-1.5 flex items-center gap-1.5">
              <User className="w-3.5 h-3.5 text-[var(--color-text-muted)]" /> Display name
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleSave() }}
              placeholder="What should we call you?"
              maxLength={120}
              className="w-full h-11 px-3.5 rounded-xl text-[14px] bg-[var(--color-bg-surface)] border border-[var(--lp-line)] text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none focus:border-[var(--lp-accent)] focus:ring-2 focus:ring-[var(--lp-accent-soft)]"
            />
          </label>

          {error && <p className="text-[12px] text-[var(--color-error)] mt-2">{error}</p>}

          <div className="mt-4 flex items-center gap-3">
            <button
              onClick={handleSave}
              disabled={!dirty || saving}
              className="lp-btn-blue h-11 px-5 text-[13px]"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" />
                : saved ? <><Check className="w-4 h-4" /> Saved</>
                : 'Save changes'}
            </button>
            {!dirty && !saved && (
              <span className="text-[12px] text-[var(--color-text-disabled)]">Up to date</span>
            )}
          </div>
        </section>

        {/* Session */}
        <section className="lp-surface p-5 sm:p-6">
          <h2 className="text-[11px] uppercase tracking-widest text-[var(--color-text-disabled)] mb-1">
            Session
          </h2>
          <div className="flex items-center justify-between gap-4 mt-2">
            <p className="text-[13px] text-[var(--color-text-muted)]">
              Sign out on this device. Your chats and searches stay saved.
            </p>
            <button
              onClick={handleSignOut}
              className="inline-flex items-center gap-2 h-11 px-4 rounded-xl text-[13px] font-medium text-[var(--lp-ink)] border border-[var(--lp-line)] hover:border-[var(--lp-accent)] hover:bg-white transition-colors flex-shrink-0"
            >
              <LogOut className="w-4 h-4" /> Sign out
            </button>
          </div>
        </section>
      </main>
    </div>
  )
}

function Row({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-[var(--color-text-muted)]">{icon}</span>
      <dt className="text-[13px] text-[var(--color-text-muted)] w-32 flex-shrink-0">{label}</dt>
      <dd className="text-[13px] text-[var(--color-text-body)] font-medium truncate">{value}</dd>
    </div>
  )
}
