'use client'

// NavAuth — the right-hand auth control in the navbar. Signed-out: a "Sign in"
// link. Signed-in: a compact account button opening a small menu (Account,
// Sign out). Loading: a neutral placeholder so there's no signed-out flash for
// an already-logged-in user on refresh.

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { User, LogOut, ChevronDown, MessageSquareText } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { signOut } from '@/lib/auth'

export function NavAuth() {
  const status = useAuthStore((s) => s.status)
  const account = useAuthStore((s) => s.account)
  const session = useAuthStore((s) => s.session)
  const pathname = usePathname()
  const router = useRouter()

  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  if (status === 'loading') {
    return <span aria-hidden className="w-16 h-8 rounded-lg bg-[rgba(22,34,60,0.04)]" />
  }

  if (status === 'signed_out') {
    const next = pathname && pathname !== '/login' ? `?next=${encodeURIComponent(pathname)}` : ''
    return (
      <Link
        href={`/login${next}`}
        className="inline-flex items-center gap-1.5 text-[13px] sm:text-[14px] font-medium px-3 sm:px-3.5 py-2 rounded-lg text-[var(--lp-ink)] border border-[var(--lp-line)] hover:border-[var(--lp-accent)] hover:bg-white transition-colors"
      >
        Sign in
      </Link>
    )
  }

  const label =
    account?.display_name?.trim() ||
    session?.user?.email?.split('@')[0] ||
    'Account'
  const email = session?.user?.email ?? ''

  async function handleSignOut() {
    setOpen(false)
    await signOut()
    router.push('/')
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="inline-flex items-center gap-1.5 text-[13px] sm:text-[14px] font-medium pl-2 pr-2.5 py-1.5 rounded-lg text-[var(--lp-ink)] hover:bg-[rgba(22,34,60,0.05)] transition-colors"
      >
        <span className="w-6 h-6 rounded-full bg-[var(--lp-blue-deep)] text-[#FBFCFE] flex items-center justify-center text-[11px] font-semibold uppercase">
          {label.charAt(0)}
        </span>
        <span className="hidden sm:inline max-w-[9rem] truncate">{label}</span>
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-60 rounded-xl border border-[var(--lp-line)] bg-[var(--lp-paper-2,#FAFBFE)] shadow-[0_8px_28px_rgba(19,49,110,0.14)] overflow-hidden z-50"
        >
          <div className="px-3.5 py-3 border-b border-[var(--lp-line-soft,var(--lp-line))]">
            <p className="text-[13px] font-semibold text-[var(--lp-ink)] truncate">{label}</p>
            {email && <p className="text-[12px] text-[var(--color-text-muted)] truncate">{email}</p>}
          </div>
          <MenuLink href="/find" icon={<MessageSquareText className="w-4 h-4" />} onClick={() => setOpen(false)}>
            My chats
          </MenuLink>
          <MenuLink href="/account" icon={<User className="w-4 h-4" />} onClick={() => setOpen(false)}>
            Account
          </MenuLink>
          <button
            role="menuitem"
            onClick={handleSignOut}
            className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-[13px] text-[var(--color-text-body)] hover:bg-[rgba(22,34,60,0.05)] transition-colors border-t border-[var(--lp-line-soft,var(--lp-line))]"
          >
            <LogOut className="w-4 h-4 text-[var(--color-text-muted)]" /> Sign out
          </button>
        </div>
      )}
    </div>
  )
}

function MenuLink({
  href, icon, children, onClick,
}: {
  href: string
  icon: React.ReactNode
  children: React.ReactNode
  onClick?: () => void
}) {
  return (
    <Link
      href={href}
      role="menuitem"
      onClick={onClick}
      className="flex items-center gap-2.5 px-3.5 py-2.5 text-[13px] text-[var(--color-text-body)] hover:bg-[rgba(22,34,60,0.05)] transition-colors"
    >
      <span className="text-[var(--color-text-muted)]">{icon}</span>
      {children}
    </Link>
  )
}
