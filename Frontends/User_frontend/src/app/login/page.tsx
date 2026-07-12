'use client'

import { useEffect, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Loader2, ArrowRight, Mail, Lock, AlertCircle, CheckCircle2 } from 'lucide-react'
import { LandingNavbar } from '@/components/landing/LandingNavbar'
import { signInEmail, signUpEmail, signInGoogle } from '@/lib/auth'
import { useAuthStore } from '@/store/authStore'

type Mode = 'signin' | 'signup'

function LoginInner() {
  const router = useRouter()
  const params = useSearchParams()
  const status = useAuthStore((s) => s.status)

  // Where to send the user after a successful login. Defaults to the chat.
  const next = params.get('next') || '/find'

  const [mode, setMode] = useState<Mode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<null | 'email' | 'google'>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Already signed in (e.g. returned to /login manually or via OAuth redirect)?
  // Bounce straight to the destination.
  useEffect(() => {
    if (status === 'signed_in') router.replace(next)
  }, [status, next, router])

  async function handleEmail() {
    const e = email.trim()
    if (!e || !password || busy) return
    setBusy('email'); setError(null); setNotice(null)
    try {
      const fn = mode === 'signin' ? signInEmail : signUpEmail
      const { data, error: err } = await fn(e, password)
      if (err) { setError(err.message); return }
      // Sign-up with email confirmation on: no session yet.
      if (mode === 'signup' && !data.session) {
        setNotice('Check your inbox to confirm your email, then sign in.')
        setMode('signin')
        return
      }
      // AuthProvider picks up the SIGNED_IN event, confirms the account, and the
      // status effect above redirects. Nudge the redirect for immediacy.
      router.replace(next)
    } catch (err: any) {
      setError(err?.message ?? 'Something went wrong. Please try again.')
    } finally {
      setBusy(null)
    }
  }

  async function handleGoogle() {
    if (busy) return
    setBusy('google'); setError(null)
    try {
      // Redirects away to Google; on return, detectSessionInUrl + AuthProvider
      // finish the login and route to /find.
      const { error: err } = await signInGoogle()
      if (err) { setError(err.message); setBusy(null) }
    } catch (err: any) {
      setError(err?.message ?? 'Could not start Google sign-in.')
      setBusy(null)
    }
  }

  const disabled = busy !== null

  return (
    <div className="lp-scene min-h-screen flex flex-col">
      <LandingNavbar app />

      <main className="flex-1 flex items-center justify-center px-5 py-10 sm:py-16">
        <div className="w-full max-w-[27rem]">
          {/* Heading */}
          <div className="text-center mb-7">
            <h1 className="lp-serif-bold text-[32px] sm:text-[38px] leading-[1.05] tracking-[-0.02em] text-[var(--lp-ink)] text-balance">
              {mode === 'signin' ? 'Welcome back' : 'Create your account'}
            </h1>
            <p className="text-[14px] text-[var(--color-text-muted)] mt-2 leading-relaxed">
              {mode === 'signin'
                ? 'Sign in to pick up your saved searches and chats.'
                : 'Save your searches and revisit past recommendations anytime.'}
            </p>
          </div>

          <div className="lp-panel-blue p-6 sm:p-7">
            {/* Google — primary path */}
            <button
              onClick={handleGoogle}
              disabled={disabled}
              className="w-full flex items-center justify-center gap-2.5 h-12 rounded-xl bg-[var(--lp-paper-2,#FAFBFE)] border border-[var(--lp-line)] text-[14px] font-medium text-[var(--lp-ink)] hover:border-[var(--lp-accent)] hover:bg-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lp-accent-soft)]"
            >
              {busy === 'google'
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <GoogleGlyph />}
              Continue with Google
            </button>

            {/* Divider */}
            <div className="flex items-center gap-3 my-5">
              <span className="h-px flex-1 bg-[var(--lp-line)]" />
              <span className="text-[11px] uppercase tracking-widest text-[var(--color-text-disabled)]">or</span>
              <span className="h-px flex-1 bg-[var(--lp-line)]" />
            </div>

            {/* Email + password */}
            <div className="flex flex-col gap-3">
              <Field
                icon={<Mail className="w-4 h-4" />}
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={setEmail}
                autoComplete="email"
                disabled={disabled}
              />
              <Field
                icon={<Lock className="w-4 h-4" />}
                type="password"
                placeholder={mode === 'signup' ? 'Create a password' : 'Your password'}
                value={password}
                onChange={setPassword}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                disabled={disabled}
                onEnter={handleEmail}
              />

              {error && (
                <p className="flex items-start gap-1.5 text-[12px] text-[var(--color-error)] leading-snug">
                  <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" /> {error}
                </p>
              )}
              {notice && (
                <p className="flex items-start gap-1.5 text-[12px] text-[var(--color-text-body)] leading-snug">
                  <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-[var(--lp-blue-deep)]" /> {notice}
                </p>
              )}

              <button
                onClick={handleEmail}
                disabled={disabled || !email.trim() || !password}
                className="w-full lp-btn-blue h-12 text-[14px] mt-1"
              >
                {busy === 'email'
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : <>{mode === 'signin' ? 'Sign in' : 'Create account'} <ArrowRight className="w-4 h-4" /></>}
              </button>
            </div>
          </div>

          {/* Mode toggle */}
          <p className="text-center text-[13px] text-[var(--color-text-muted)] mt-5">
            {mode === 'signin' ? "Don't have an account? " : 'Already have an account? '}
            <button
              onClick={() => { setMode(mode === 'signin' ? 'signup' : 'signin'); setError(null); setNotice(null) }}
              className="font-medium text-[var(--lp-accent)] hover:underline"
            >
              {mode === 'signin' ? 'Sign up' : 'Sign in'}
            </button>
          </p>

          <p className="text-center text-[12px] text-[var(--color-text-disabled)] mt-6">
            You can keep browsing and comparing without an account.{' '}
            <Link href="/browse" className="text-[var(--lp-accent)] hover:underline">Explore phones</Link>
          </p>
        </div>
      </main>
    </div>
  )
}

function Field({
  icon, type, placeholder, value, onChange, autoComplete, disabled, onEnter,
}: {
  icon: React.ReactNode
  type: string
  placeholder: string
  value: string
  onChange: (v: string) => void
  autoComplete?: string
  disabled?: boolean
  onEnter?: () => void
}) {
  return (
    <div className="relative">
      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-text-disabled)] pointer-events-none">
        {icon}
      </span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) onEnter() }}
        placeholder={placeholder}
        autoComplete={autoComplete}
        disabled={disabled}
        className="w-full h-12 pl-10 pr-3.5 rounded-xl text-[14px] bg-[var(--color-bg-surface)] border border-[var(--lp-line)] text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none focus:border-[var(--lp-accent)] focus:ring-2 focus:ring-[var(--lp-accent-soft)] disabled:opacity-50 disabled:cursor-not-allowed"
      />
    </div>
  )
}

// Google "G" mark (official 4-color), inline so no asset dependency.
function GoogleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.47.9 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  )
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="lp-scene min-h-screen" />}>
      <LoginInner />
    </Suspense>
  )
}
