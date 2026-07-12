'use client'

import { useState, useEffect, useRef, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Lock, Eye, EyeOff, ArrowRight, ShieldCheck } from 'lucide-react'
import { login, changePasswordWithTicket, isResetRequired } from '@/lib/auth'
import { apiErrorMessage } from '@/lib/adminApi'
import { useAuthStore } from '@/store/authStore'

/**
 * Admin sign-in — the threshold to Sutradhar.
 *
 * Password only (no Google OAuth): the admin surface can commit data and spend
 * paid API budget, so it must not inherit a hijacked Google session. Two steps
 * live here: (1) sign in, and (2) the forced first-login password reset, shown
 * inline when the backend says password_change_required.
 *
 * The token is persisted to sessionStorage (survives refresh, cleared on
 * browser close), so this page reappears only on a fresh browser session.
 */

type Phase = 'signin' | 'reset'

function LoginInner() {
  const router = useRouter()
  const params = useSearchParams()
  const setSession = useAuthStore((s) => s.setSession)
  const existingToken = useAuthStore((s) => s.token)
  const hydrate = useAuthStore((s) => s.hydrate)

  const [phase, setPhase] = useState<Phase>('signin')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Reset-phase fields
  const [resetTicket, setResetTicket] = useState<string | null>(null)
  const [displayName, setDisplayName] = useState('')
  const [chosenUsername, setChosenUsername] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')

  const usernameRef = useRef<HTMLInputElement>(null)
  const displayNameRef = useRef<HTMLInputElement>(null)

  const nextPath = params.get('next') || '/admin'

  // Restore any persisted session, then bounce away from /login if signed in.
  useEffect(() => {
    hydrate()
  }, [hydrate])

  useEffect(() => {
    if (existingToken) router.replace(nextPath)
  }, [existingToken, nextPath, router])

  useEffect(() => {
    if (phase === 'signin') usernameRef.current?.focus()
    else displayNameRef.current?.focus()
  }, [phase])

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setError(null)
    setBusy(true)
    try {
      const res = await login(username, password)
      if (isResetRequired(res)) {
        setResetTicket(res.reset_ticket)
        // Prefill the username field with what they signed in as, so they can
        // keep it or change it.
        setChosenUsername(username.trim())
        setPhase('reset')
        setBusy(false)
        return
      }
      setSession(res.access_token, res.admin)
      router.replace(nextPath)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not sign in. Check your username and password.'))
      setBusy(false)
    }
  }

  async function handleReset(e: React.FormEvent) {
    e.preventDefault()
    if (busy || !resetTicket) return
    setError(null)
    if (!displayName.trim()) {
      setError('Enter the name you want shown on the site.')
      return
    }
    if (chosenUsername.trim().length < 3) {
      setError('Username must be at least 3 characters.')
      return
    }
    if (/\s/.test(chosenUsername.trim())) {
      setError('Username cannot contain spaces.')
      return
    }
    if (newPassword.length < 10) {
      setError('Choose a password of at least 10 characters.')
      return
    }
    if (newPassword !== confirmPassword) {
      setError('The two passwords do not match.')
      return
    }
    setBusy(true)
    try {
      const res = await changePasswordWithTicket(resetTicket, newPassword, {
        displayName: displayName.trim(),
        newUsername: chosenUsername.trim(),
      })
      setSession(res.access_token, res.admin)
      router.replace(nextPath)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save your details. The reset window may have expired — sign in again.'))
      setBusy(false)
    }
  }

  return (
    <div className="lp-scene lp-login-scene">
      {/* Left rail — brand thesis. Hidden on small screens. */}
      <aside className="lp-login-rail">
        <div className="lp-login-rail-inner">
          <span className="lp-serif-bold lp-login-wordmark">
            Sutradhar
            <span className="lp-login-wordmark-dot" />
          </span>
          <p className="lp-login-tagline">
            The thread that runs the pipeline. Sign in to pick it up.
          </p>
          <div className="lp-login-note">
            <ShieldCheck className="lp-login-note-icon" />
            <span>
              This area commits data and spends API budget. Access is
              password-guarded and re-checked every session.
            </span>
          </div>
        </div>
        {/* Gold thread — the signature element. */}
        <div className="lp-login-thread" aria-hidden />
      </aside>

      {/* Right — the form. */}
      <main className="lp-login-panel">
        <div className="lp-login-card">
          {phase === 'signin' ? (
            <>
              <header className="lp-login-head">
                <h1 className="lp-serif lp-login-title">Sign in</h1>
                <p className="lp-login-sub">Enter your admin credentials to continue.</p>
              </header>

              <form onSubmit={handleSignIn} className="lp-login-form" noValidate>
                <label className="lp-login-label" htmlFor="username">Username</label>
                <input
                  id="username"
                  ref={usernameRef}
                  type="text"
                  autoComplete="username"
                  className="lp-login-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={busy}
                  spellCheck={false}
                />

                <label className="lp-login-label" htmlFor="password">Password</label>
                <div className="lp-login-input-wrap">
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    className="lp-login-input lp-login-input-pw"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="lp-login-eye"
                    onClick={() => setShowPassword((p) => !p)}
                    tabIndex={-1}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {error && <p className="lp-login-error" role="alert">{error}</p>}

                <button
                  type="submit"
                  className="lp-btn-blue lp-login-submit"
                  disabled={busy || !username || !password}
                >
                  {busy ? 'Signing in…' : (<>Sign in <ArrowRight className="w-4 h-4" /></>)}
                </button>
              </form>
            </>
          ) : (
            <>
              <header className="lp-login-head">
                <div className="lp-warm-chip lp-login-chip">
                  <Lock className="w-3.5 h-3.5" /> First sign-in
                </div>
                <h1 className="lp-serif lp-login-title">Set up your account</h1>
                <p className="lp-login-sub">
                  Choose the name shown on the site, your username, and a password
                  to finish signing in.
                </p>
              </header>

              <form onSubmit={handleReset} className="lp-login-form" noValidate>
                <label className="lp-login-label" htmlFor="display-name">Your name (shown on the site)</label>
                <input
                  id="display-name"
                  ref={displayNameRef}
                  type="text"
                  autoComplete="name"
                  className="lp-login-input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g. Niraj Rane"
                  disabled={busy}
                />

                <label className="lp-login-label" htmlFor="chosen-username">Username (for signing in)</label>
                <input
                  id="chosen-username"
                  type="text"
                  autoComplete="username"
                  className="lp-login-input"
                  value={chosenUsername}
                  onChange={(e) => setChosenUsername(e.target.value)}
                  placeholder="e.g. niraj"
                  spellCheck={false}
                  disabled={busy}
                />

                <label className="lp-login-label" htmlFor="new-password">New password</label>
                <div className="lp-login-input-wrap">
                  <input
                    id="new-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    className="lp-login-input lp-login-input-pw"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="lp-login-eye"
                    onClick={() => setShowPassword((p) => !p)}
                    tabIndex={-1}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <label className="lp-login-label" htmlFor="confirm-password">Confirm password</label>
                <div className="lp-login-input-wrap">
                  <input
                    id="confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    className="lp-login-input lp-login-input-pw"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="lp-login-eye"
                    onClick={() => setShowPassword((p) => !p)}
                    tabIndex={-1}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <p className="lp-login-hint">Password: at least 10 characters. Don’t reuse the temporary one.</p>

                {error && <p className="lp-login-error" role="alert">{error}</p>}

                <button
                  type="submit"
                  className="lp-btn-blue lp-login-submit"
                  disabled={busy || !displayName.trim() || !chosenUsername.trim() || !newPassword || !confirmPassword}
                >
                  {busy ? 'Saving…' : (<>Create account and continue <ArrowRight className="w-4 h-4" /></>)}
                </button>
              </form>
            </>
          )}
        </div>
      </main>
    </div>
  )
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginInner />
    </Suspense>
  )
}
