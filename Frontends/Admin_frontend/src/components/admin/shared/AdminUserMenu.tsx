'use client'

import { useState, useRef, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { User, LogOut, KeyRound, Users, Terminal, Crown, LineChart, UserPlus, Activity, UserSearch } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { logout as apiLogout } from '@/lib/auth'
import { cn } from '@/lib/utils'

/**
 * AdminUserMenu — identity + session controls in the navbar.
 * Shows who's signed in, their level, links to API Keys (everyone) and Admins
 * (leader only), a Logs toggle, and a Sign out action that revokes the session.
 */
interface AdminUserMenuProps {
  logsOpen: boolean
  onToggleLogs: () => void
  pendingCount: number
  totalCount: number
}

export function AdminUserMenu({
  logsOpen,
  onToggleLogs,
  pendingCount,
  totalCount,
}: AdminUserMenuProps) {
  const router = useRouter()
  const admin = useAuthStore((s) => s.admin)
  const clearSession = useAuthStore((s) => s.clearSession)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [])

  if (!admin) return null

  const isLeader = admin.permission_level === 0
  const label = admin.display_name || admin.username

  async function handleLogout() {
    setOpen(false)
    // Best-effort server revoke; clear locally regardless so the UI locks even
    // if the network call fails.
    try { await apiLogout() } catch { /* ignore */ }
    clearSession()
    router.replace('/login')
  }

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((p) => !p)}
        title={label}
        aria-label={label}
        className={cn(
          'flex items-center justify-center rounded-full transition-transform',
          'hover:scale-105',
        )}
      >
        <span className={cn(
          'flex items-center justify-center w-8 h-8 rounded-full',
          isLeader
            ? 'bg-[var(--lp-gold-soft)] text-[var(--lp-gold-deep)]'
            : 'bg-[var(--lp-blue-soft)] text-[var(--lp-blue-deep)]',
          open && 'ring-2 ring-offset-1 ring-[var(--lp-gold)]',
        )}>
          {isLeader ? <Crown className="w-4 h-4" /> : <User className="w-4 h-4" />}
        </span>
      </button>

      {open && (
        <div className="lp-menu absolute right-0 mt-2 w-56 p-1.5 z-50">
          <div className="px-2.5 py-2 mb-1 border-b border-[var(--color-border)]">
            <p className="text-sm font-semibold text-[var(--color-text-primary)] truncate">{label}</p>
            <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
              @{admin.username} · {isLeader ? 'Field Marshal' : 'Admin'}
            </p>
          </div>

          <Link
            href="/admin/api-keys"
            onClick={() => setOpen(false)}
            className="lp-menu-item flex items-center gap-2 px-2.5 py-2 text-sm text-[var(--color-text-body)]"
          >
            <KeyRound className="w-4 h-4 text-[var(--color-text-muted)]" />
            API keys
          </Link>

          {/* System health — operational, visible to any admin. */}
          <Link
            href="/admin/monitoring/health"
            onClick={() => setOpen(false)}
            className="lp-menu-item flex items-center gap-2 px-2.5 py-2 text-sm text-[var(--color-text-body)]"
          >
            <Activity className="w-4 h-4 text-[var(--color-text-muted)]" />
            System health
          </Link>

          {isLeader && (
            <Link
              href="/admin/admins"
              onClick={() => setOpen(false)}
              className="lp-menu-item flex items-center gap-2 px-2.5 py-2 text-sm text-[var(--color-text-body)]"
            >
              <Users className="w-4 h-4 text-[var(--color-text-muted)]" />
              Manage admins
            </Link>
          )}

          {/* User-side monitoring (D1/D2) — leader-only, lives here under the
              user icon rather than in the pipeline workflow navbar. */}
          {isLeader && (
            <>
              <div className="my-1 border-t border-[var(--color-border)]" />
              <Link
                href="/admin/monitoring/traffic"
                onClick={() => setOpen(false)}
                className="lp-menu-item flex items-center gap-2 px-2.5 py-2 text-sm text-[var(--color-text-body)]"
              >
                <LineChart className="w-4 h-4 text-[var(--color-text-muted)]" />
                Website traffic
              </Link>
              <Link
                href="/admin/monitoring/signups"
                onClick={() => setOpen(false)}
                className="lp-menu-item flex items-center gap-2 px-2.5 py-2 text-sm text-[var(--color-text-body)]"
              >
                <UserPlus className="w-4 h-4 text-[var(--color-text-muted)]" />
                Signups
              </Link>
              <Link
                href="/admin/monitoring/users"
                onClick={() => setOpen(false)}
                className="lp-menu-item flex items-center gap-2 px-2.5 py-2 text-sm text-[var(--color-text-body)]"
              >
                <UserSearch className="w-4 h-4 text-[var(--color-text-muted)]" />
                Per-user activity
              </Link>
            </>
          )}

          {/* Logs toggle — moved here from the navbar */}
          <button
            onClick={() => { onToggleLogs(); setOpen(false) }}
            className="lp-menu-item w-full flex items-center gap-2 px-2.5 py-2 text-sm text-[var(--color-text-body)]"
          >
            <Terminal className="w-4 h-4 text-[var(--color-text-muted)]" />
            <span className="flex-1 text-left">{logsOpen ? 'Hide logs' : 'Logs'}</span>
            {totalCount > 0 && (
              <span className={cn(
                'inline-flex items-center justify-center min-w-4 h-4 px-1 rounded-full text-[10px] font-semibold',
                pendingCount > 0
                  ? 'bg-[var(--color-running)] text-white'
                  : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)]',
              )}>
                {pendingCount > 0 ? pendingCount : totalCount > 9 ? '9+' : totalCount}
              </span>
            )}
          </button>

          <div className="my-1 border-t border-[var(--color-border)]" />

          <button
            onClick={handleLogout}
            className="lp-menu-item w-full flex items-center gap-2 px-2.5 py-2 text-sm text-[var(--color-error)]"
          >
            <LogOut className="w-4 h-4" />
            Sign out
          </button>
        </div>
      )}
    </div>
  )
}
