'use client'

import { useState, useRef, useLayoutEffect } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useLogStore } from '@/store/logStore'
import { AdminUserMenu } from './AdminUserMenu'
import { AlertBell } from '@/components/admin/monitoring/AlertBell'
import { cn } from '@/lib/utils'
import { Terminal, Menu, X } from 'lucide-react'

const NAV_LINKS = [
  { href: '/admin/registry',   label: 'Register' },
  { href: '/admin/scraper',    label: 'Scraper' },
  { href: '/admin/youtube',    label: 'YouTube' },
  { href: '/admin/extraction', label: 'Extraction' },
  { href: '/admin/normalizer', label: 'Normalizer' },
  { href: '/admin/enrichment', label: 'Enrichment' },
  { href: '/admin/jarvis',     label: 'Jarvis' },
  { href: '/admin/embedding',  label: 'Embedding' },
  { href: '/admin/images',     label: 'Images' },
  { href: '/admin/products',   label: 'Products' },
  { href: '/admin/monitoring/phones',   label: 'Status' },
  { href: '/admin/monitoring/activity', label: 'Activity' },
  { href: '/admin/monitoring/gemini',   label: 'Gemini' },
  { href: '/admin/monitoring/runs',        label: 'Runs' },
  { href: '/admin/monitoring/youtube-keys', label: 'YT Keys' },
  { href: '/admin/monitoring/proxy',        label: 'Proxy' },
  { href: '/admin/monitoring/trends',       label: 'Trends' },
  { href: '/admin/monitoring/alerts',       label: 'Alerts' },
] as const

export function AdminNavbar() {
  const pathname  = usePathname()
  const { open, toggleOpen, entries } = useLogStore()
  const [mobileOpen, setMobileOpen] = useState(false)

  const pendingCount = entries.filter((e) => e.status === null).length
  const totalCount   = entries.length

  // ── Sliding active-pill ────────────────────────────────────────────────
  // A single absolutely-positioned pill slides to sit behind the active link.
  // We measure the active link's offset within the scroll container and drive
  // the pill's transform/width via a CSS transition for a smooth slide. Text
  // color is handled per-link (active link turns white, sitting above the pill).
  const navRef = useRef<HTMLDivElement>(null)
  const linkRefs = useRef<Record<string, HTMLAnchorElement | null>>({})
  const [pill, setPill] = useState<{ left: number; width: number; visible: boolean }>(
    { left: 0, width: 0, visible: false },
  )

  const activeHref = NAV_LINKS.find(({ href }) => pathname.startsWith(href))?.href ?? null

  useLayoutEffect(() => {
    const container = navRef.current
    const el = activeHref ? linkRefs.current[activeHref] : null
    if (!container || !el) {
      setPill((p) => ({ ...p, visible: false }))
      return
    }
    // offsetLeft is relative to the scroll container (includes scroll offset),
    // which is exactly what we want since the pill lives inside it.
    setPill({ left: el.offsetLeft, width: el.offsetWidth, visible: true })
  }, [activeHref, pathname])

  return (
    <>
    <nav className="lp-scene sticky top-0 z-50 h-12 bg-[#FAFBFE]/85 backdrop-blur-md border-b border-[var(--color-border)] flex items-center px-4 gap-4">

      {/* Hamburger — mobile only, FAR LEFT */}
      <button
        onClick={() => setMobileOpen(p => !p)}
        className="md:hidden flex items-center justify-center w-8 h-8 -ml-1 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--color-bg-elevated)] transition-colors flex-shrink-0"
        aria-label="Toggle navigation"
        aria-expanded={mobileOpen}
      >
        <span className="relative w-4 h-4 block">
          <Menu className={cn('w-4 h-4 absolute inset-0 transition-all duration-200',
            mobileOpen ? 'opacity-0 rotate-90 scale-75' : 'opacity-100 rotate-0 scale-100')} />
          <X className={cn('w-4 h-4 absolute inset-0 transition-all duration-200',
            mobileOpen ? 'opacity-100 rotate-0 scale-100' : 'opacity-0 -rotate-90 scale-75')} />
        </span>
      </button>

      {/* Logo — centered on mobile (absolute), inline on desktop */}
      <span className="lp-serif-bold text-[15px] text-[var(--color-text-primary)] tracking-[-0.01em] select-none flex-shrink-0 flex items-center gap-1.5 md:static absolute left-1/2 -translate-x-1/2 md:left-auto md:translate-x-0">
        Sutradhar
        <span className="w-1 h-1 rounded-full bg-[var(--lp-gold)] mb-1.5" />
      </span>

      {/* Nav links — desktop only. The relative container hosts the sliding
          pill; links sit above it (z-10). */}
      <div
        ref={navRef}
        className="relative hidden md:flex items-center gap-1 flex-1 min-w-0 overflow-x-auto navbar-scroll py-1"
      >
        {/* The sliding active indicator — rounded rectangle in sapphire (primary) */}
        <span
          aria-hidden
          className="absolute top-1 bottom-1 rounded-lg bg-[var(--lp-blue-deep)] pointer-events-none"
          style={{
            left: pill.left,
            width: pill.width,
            opacity: pill.visible ? 1 : 0,
            transition: 'left 280ms cubic-bezier(0.4, 0, 0.2, 1), width 280ms cubic-bezier(0.4, 0, 0.2, 1), opacity 180ms ease',
          }}
        />
        {NAV_LINKS.map(({ href, label }) => {
          const isActive = pathname.startsWith(href)
          return (
            <Link
              key={href}
              href={href}
              ref={(el) => { linkRefs.current[href] = el }}
              className={cn(
                'relative z-10 px-3 py-1 rounded-lg text-sm flex-shrink-0 whitespace-nowrap',
                'transition-colors duration-300',
                isActive
                  ? 'text-white font-medium'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)]',
              )}
            >
              {label}
            </Link>
          )
        })}
      </div>

      {/* Spacer on mobile */}
      <div className="flex-1 md:hidden" />

      {/* Right side — alert bell + signed-in admin identity + session controls */}
      <div className="flex items-center gap-2 flex-shrink-0">
        <AlertBell />
        <AdminUserMenu
          logsOpen={open}
          onToggleLogs={toggleOpen}
          pendingCount={pendingCount}
          totalCount={totalCount}
        />
      </div>

    </nav>

    {/* Mobile nav — overlay drawer (does NOT push page content). Backdrop dims
        the page; the panel slides/fades in below the navbar. */}
    <div className={cn('md:hidden fixed inset-0 z-40', mobileOpen ? '' : 'pointer-events-none')}>
      {/* Backdrop */}
      <div
        onClick={() => setMobileOpen(false)}
        className={cn(
          'absolute inset-0 bg-black/25 transition-opacity duration-200',
          mobileOpen ? 'opacity-100' : 'opacity-0',
        )}
      />
      {/* Sliding panel, anchored under the 48px navbar */}
      <div
        className={cn(
          'lp-scene absolute left-0 right-0 top-12 origin-top',
          'bg-[#FAFBFE] border-b border-[var(--color-border)] shadow-lg',
          'px-4 py-3 flex flex-col gap-1',
          'transition-all duration-200 ease-out',
          mobileOpen
            ? 'opacity-100 translate-y-0'
            : 'opacity-0 -translate-y-2 pointer-events-none',
        )}
      >
        {NAV_LINKS.map(({ href, label }) => {
          const isActive = pathname.startsWith(href)
          return (
            <Link
              key={href}
              href={href}
              onClick={() => setMobileOpen(false)}
              className={cn(
                'px-3 py-2.5 rounded-lg text-sm transition-colors duration-200',
                isActive
                  ? 'bg-[var(--lp-blue-deep)] text-white font-medium'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--color-bg-elevated)]',
              )}
            >
              {label}
            </Link>
          )
        })}
        <div className="flex items-center gap-1.5 px-3 py-2 mt-1 border-t border-[var(--color-border)]">
          <button
            onClick={() => { toggleOpen(); setMobileOpen(false) }}
            className="flex items-center gap-1.5 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-body)]"
          >
            <Terminal className="w-3.5 h-3.5" />
            Logs{totalCount > 0 ? ` (${pendingCount > 0 ? pendingCount : totalCount})` : ''}
          </button>
        </div>
      </div>
    </div>
    </>
  )
}
