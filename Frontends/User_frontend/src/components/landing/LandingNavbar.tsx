'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState, useEffect } from 'react'
import { NavAuth } from '@/components/auth/NavAuth'

export function LandingNavbar({ app = false }: { app?: boolean }) {
  const [scrolled, setScrolled] = useState(false)
  const pathname = usePathname()

  useEffect(() => {
    const handler = () => setScrolled(window.scrollY > 12)
    window.addEventListener('scroll', handler, { passive: true })
    handler()
    return () => window.removeEventListener('scroll', handler)
  }, [])

  const linkCls =
    'hidden sm:inline-flex text-[14px] font-medium px-3.5 py-2 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] hover:bg-[rgba(22,34,60,0.05)] transition-colors'
  // App pages (e.g. /find) keep the links visible on mobile too, since there's
  // no gold CTA to fall back on when the others are hidden.
  const appLinkCls =
    'inline-flex text-[13px] sm:text-[14px] font-medium px-2.5 sm:px-3.5 py-2 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] hover:bg-[rgba(22,34,60,0.05)] transition-colors'

  return (
    <header
      className={`sticky top-0 z-40 h-[58px] transition-all duration-300 ${
        scrolled
          ? 'bg-[rgba(242,245,250,0.82)] backdrop-blur-xl border-b border-[var(--lp-line)]'
          : 'bg-transparent border-b border-transparent'
      }`}
    >
      <div className={app ? 'h-full w-full' : 'lp-doc h-full'}>
        <div className="h-full grid grid-cols-[1fr_auto_1fr] items-center px-5 sm:px-8 lg:px-12">
          {/* logo — left */}
          <Link href="/" className="justify-self-start flex items-center gap-2.5 group">
            <div className="lp-logo-mark"><span /><span /><span /><span /></div>
            <span className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--lp-ink)]">
              Transistor
            </span>
          </Link>

          {/* destinations — centered */}
          <nav className="justify-self-center flex items-center gap-1 sm:gap-2">
            {app ? (
              <>
                {[
                  { href: '/', label: 'Home' },
                  { href: '/browse', label: 'Search' },
                  { href: '/compare', label: 'Compare' },
                ]
                  .filter((l) => l.href !== pathname)
                  .map((l) => (
                    <Link key={l.href} href={l.href} className={appLinkCls}>{l.label}</Link>
                  ))}
                {/* Offer the gold Find CTA on every app page except /find itself. */}
                {pathname !== '/find' && (
                  <Link href="/find" className="lp-cta-gold">
                    Find my Phone
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" className="lp-cta-arrow">
                      <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </Link>
                )}
              </>
            ) : (
              <>
                <Link href="/browse" className={linkCls}>Search</Link>
                <Link href="/compare" className={linkCls}>Compare</Link>
                <Link href="/find" className="lp-cta-gold">
                  Find my Phone
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" className="lp-cta-arrow">
                    <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </Link>
              </>
            )}
          </nav>

          {/* auth control — right */}
          <div className="justify-self-end">
            <NavAuth />
          </div>
        </div>
      </div>
    </header>
  )
}
