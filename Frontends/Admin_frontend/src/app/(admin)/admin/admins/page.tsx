'use client'

import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import {
  Users, Plus, KeyRound, LogOut, Power, Loader2, Crown, ShieldCheck,
} from 'lucide-react'
import {
  listAdmins, createAdmin, updateAdmin, resetAdminPassword, revokeAdminSessions,
  type AdminRow,
} from '@/lib/adminsApi'
import { apiErrorMessage } from '@/lib/adminApi'
import { useAuthStore } from '@/store/authStore'

/**
 * Manage admins — leader only.
 * Create level-1 admins (they must set their own password on first login and
 * add their own paid Gemini key), toggle active state, force a password reset,
 * or force-logout an admin by revoking their sessions.
 */
export default function AdminsPage() {
  const router = useRouter()
  const me = useAuthStore((s) => s.admin)
  const isLeader = me?.permission_level === 0

  const [admins, setAdmins] = useState<AdminRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Create form
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState({ username: '', display_name: '', password: '' })
  const [submitting, setSubmitting] = useState(false)

  // Non-leaders shouldn't be here.
  useEffect(() => {
    if (me && !isLeader) router.replace('/admin')
  }, [me, isLeader, router])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setAdmins(await listAdmins())
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load admins.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { if (isLeader) load() }, [isLeader, load])

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError(null); setNotice(null)
    try {
      await createAdmin({
        username: form.username.trim(),
        password: form.password,
        display_name: form.display_name.trim() || undefined,
        permission_level: 1,
      })
      setNotice(`Created @${form.username.trim()}. They’ll set their own password on first sign-in.`)
      setForm({ username: '', display_name: '', password: '' })
      setCreating(false)
      await load()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not create the admin.'))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleToggleActive(a: AdminRow) {
    setError(null)
    try {
      await updateAdmin(a.admin_id, { is_active: !a.is_active })
      await load()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not update the admin.'))
    }
  }

  async function handleReset(a: AdminRow) {
    if (!confirm(`Force @${a.username} to set a new password on next sign-in? Their current sessions will end.`)) return
    setError(null)
    try {
      await resetAdminPassword(a.admin_id)
      setNotice(`@${a.username} will be asked to set a new password next sign-in.`)
      await load()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not reset the password.'))
    }
  }

  async function handleRevoke(a: AdminRow) {
    if (!confirm(`Sign @${a.username} out of all sessions now?`)) return
    setError(null)
    try {
      await revokeAdminSessions(a.admin_id)
      setNotice(`@${a.username} has been signed out everywhere.`)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not revoke sessions.'))
    }
  }

  if (!isLeader) return null

  return (
    <div className="lp-scene max-w-3xl mx-auto">
      <header className="mb-6">
        <div className="flex items-center gap-2.5">
          <span className="flex items-center justify-center w-9 h-9 rounded-xl bg-[var(--lp-blue-soft)] text-[var(--lp-blue-deep)]">
            <Users className="w-4 h-4" />
          </span>
          <div>
            <h1 className="lp-serif text-2xl text-[var(--color-text-primary)] leading-tight">Manage admins</h1>
            <p className="text-sm text-[var(--color-text-muted)]">
              Create and manage the people who can access Sutradhar.
            </p>
          </div>
        </div>
      </header>

      {error && <p className="lp-login-error mb-4" role="alert">{error}</p>}
      {notice && (
        <p className="mb-4 px-3.5 py-2.5 text-sm rounded-lg bg-[var(--lp-accent-soft)] border border-[rgba(27,77,209,0.16)] text-[var(--color-text-body)]">
          {notice}
        </p>
      )}

      {!creating ? (
        <button onClick={() => setCreating(true)} className="lp-btn-ghost inline-flex items-center gap-2 px-3.5 py-2 text-sm mb-5">
          <Plus className="w-4 h-4" /> Add an admin
        </button>
      ) : (
        <form onSubmit={handleCreate} className="lp-surface p-4 mb-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="lp-login-label">Username</label>
              <input
                value={form.username}
                onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
                className="lp-login-input"
                placeholder="e.g. niraj"
                autoComplete="off"
                spellCheck={false}
                disabled={submitting}
              />
            </div>
            <div>
              <label className="lp-login-label">Display name (optional)</label>
              <input
                value={form.display_name}
                onChange={(e) => setForm((f) => ({ ...f, display_name: e.target.value }))}
                className="lp-login-input"
                placeholder="e.g. Niraj Rane"
                disabled={submitting}
              />
            </div>
          </div>
          <div className="mt-3">
            <label className="lp-login-label">Temporary password</label>
            <input
              type="text"
              value={form.password}
              onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
              className="lp-login-input font-mono"
              placeholder="Hand this to them once — they’ll replace it on first sign-in"
              autoComplete="off"
              spellCheck={false}
              disabled={submitting}
            />
            <p className="lp-login-hint">At least 10 characters. They’ll be forced to change it immediately.</p>
          </div>
          <div className="flex items-center gap-2 mt-4">
            <button type="submit" className="lp-btn-blue px-3.5 py-2 text-sm inline-flex items-center gap-2" disabled={submitting || !form.username.trim() || form.password.length < 10}>
              {submitting ? <><Loader2 className="w-4 h-4 animate-spin" /> Creating…</> : 'Create admin'}
            </button>
            <button type="button" onClick={() => { setCreating(false); setForm({ username: '', display_name: '', password: '' }) }} className="lp-btn-ghost px-3.5 py-2 text-sm" disabled={submitting}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-[var(--color-text-muted)] py-8 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading admins…
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {admins.map((a) => {
            const isMe = a.admin_id === me?.admin_id
            const leader = a.permission_level === 0
            return (
              <li key={a.admin_id} className="lp-surface px-4 py-3 flex items-center gap-3">
                <span className={`flex items-center justify-center w-8 h-8 rounded-lg flex-shrink-0 ${
                  leader ? 'bg-[var(--lp-gold-soft)] text-[var(--lp-gold-deep)]' : 'bg-[var(--lp-blue-soft)] text-[var(--lp-blue-deep)]'
                }`}>
                  {leader ? <Crown className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[var(--color-text-primary)] truncate">
                    {a.display_name || a.username}
                    {isMe && <span className="text-[var(--color-text-muted)] font-normal"> (you)</span>}
                  </p>
                  <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                    @{a.username} · {leader ? 'Field Marshal' : 'Admin'} ·{' '}
                    {a.is_active ? 'Active' : 'Disabled'}
                    {a.must_change_password && ' · password reset pending'}
                    {a.last_login_at && ` · last in ${new Date(a.last_login_at).toLocaleDateString()}`}
                  </p>
                </div>

                {/* Actions — never on your own leader row (guarded server-side too) */}
                {!isMe && (
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button onClick={() => handleReset(a)} title="Force password reset"
                      className="flex items-center justify-center w-8 h-8 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--lp-accent)] hover:bg-[var(--lp-blue-soft)] transition-colors">
                      <KeyRound className="w-4 h-4" />
                    </button>
                    <button onClick={() => handleRevoke(a)} title="Sign out everywhere"
                      className="flex items-center justify-center w-8 h-8 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-partial)] hover:bg-[var(--color-bg-elevated)] transition-colors">
                      <LogOut className="w-4 h-4" />
                    </button>
                    <button onClick={() => handleToggleActive(a)} title={a.is_active ? 'Disable account' : 'Enable account'}
                      className={`flex items-center justify-center w-8 h-8 rounded-lg transition-colors ${
                        a.is_active ? 'text-[var(--color-done)] hover:bg-[var(--lp-blue-soft)]' : 'text-[var(--color-text-disabled)] hover:bg-[var(--color-bg-elevated)]'
                      }`}>
                      <Power className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
