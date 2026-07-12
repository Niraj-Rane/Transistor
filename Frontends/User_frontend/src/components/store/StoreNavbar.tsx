'use client'

import Link from 'next/link'
import { Smartphone, Sparkles } from 'lucide-react'

export function StoreNavbar() {
  return (
    <header className="h-14 flex items-center justify-between px-5 sm:px-8 border-b border-[var(--color-border)] bg-[rgba(8,10,15,0.6)] backdrop-blur-xl sticky top-0 z-40">
      <Link href="/" className="flex items-center gap-2.5 group">
        <div className="w-7 h-7 rounded-lg glass-blue flex items-center justify-center">
          <Smartphone className="w-4 h-4 text-[var(--color-blue-hover)]" />
        </div>
        <span className="text-[15px] font-semibold tracking-tight text-[var(--color-text-primary)]">
          Transistor
        </span>
      </Link>

      <nav className="flex items-center gap-1 text-sm">
        <Link
          href="/browse"
          className="px-3 py-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-white/[0.04] transition-colors"
        >
          Browse
        </Link>
        <Link
          href="/compare"
          className="px-3 py-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-white/[0.04] transition-colors"
        >
          Compare
        </Link>
        <Link
          href="/find"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg glass-blue text-[var(--color-blue-hover)] font-medium hover:opacity-90 transition-opacity"
        >
          <Sparkles className="w-3.5 h-3.5" />
          Find my phone
        </Link>
      </nav>
    </header>
  )
}
