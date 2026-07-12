'use client'

import { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'

/**
 * FloatingMenu — a dropdown panel anchored to a trigger ref and portaled to
 * document.body. Same measured-position approach the scraper page uses: fixed
 * positioning + re-measure on resize/scroll, so the menu escapes any ancestor
 * that establishes a stacking/containing context (backdrop-filter, transforms).
 *
 * `menuAttr` stamps a data-attribute on the panel so the trigger's outside-click
 * handler can tell "clicked inside the menu" from "clicked away".
 */
export function FloatingMenu({
  anchorRef,
  children,
  menuAttr,
  highlightKey,
}: {
  anchorRef: React.RefObject<HTMLElement>
  children: React.ReactNode
  /** e.g. "data-registry-site-menu" — used for outside-click detection. */
  menuAttr: string
  /** Bump to scroll the [data-hl="true"] child into view (keyboard nav). */
  highlightKey?: number | string
}) {
  const [pos, setPos] = useState<{ left: number; width: number; top: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function measure() {
      const el = anchorRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      setPos({ left: rect.left, width: rect.width, top: rect.bottom + 8 })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [anchorRef])

  useEffect(() => {
    if (highlightKey == null) return
    const hl = menuRef.current?.querySelector<HTMLElement>('[data-hl="true"]')
    hl?.scrollIntoView({ block: 'nearest' })
  }, [highlightKey])

  if (!pos) return null

  return createPortal(
    <div
      ref={menuRef}
      {...{ [menuAttr]: 'true' }}
      className={cn('lp-scene lp-menu p-2 max-h-72 overflow-y-auto panel-scroll-light')}
      style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, zIndex: 9999 }}
    >
      {children}
    </div>,
    document.body,
  )
}
