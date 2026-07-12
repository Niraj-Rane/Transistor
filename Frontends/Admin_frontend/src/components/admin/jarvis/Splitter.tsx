'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

interface SplitterProps {
  /** Initial left-pane width in pixels. */
  initialLeftPx?: number
  /** Minimum width for either pane. Default: 180px. */
  minPx?:         number
  /** Storage key to persist the split. If omitted, the split resets on remount. */
  storageKey?:    string
  /** Pane contents. Must be exactly two children. */
  children:       [React.ReactNode, React.ReactNode]
}

/**
 * Splitter — controlled drag-to-resize horizontal divider.
 *
 * Uses raw mouse events; no library. Tracks width in pixels (not percentage)
 * so the splitter feels physical regardless of viewport size. Persists the
 * left-pane width to localStorage if `storageKey` is provided.
 *
 * Minimum widths are enforced on both panes — pressing past the limit clamps
 * the divider instead of stopping the drag (smoother feel).
 *
 * A ResizeObserver on the container re-clamps leftPx whenever the container
 * shrinks, so the divider is always visible regardless of window size.
 */
export function Splitter({
  initialLeftPx = 520,
  minPx         = 180,
  storageKey,
  children,
}: SplitterProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const draggingRef  = useRef(false)

  // Read persisted width on first paint
  const [leftPx, setLeftPx] = useState<number>(() => {
    if (typeof window === 'undefined' || !storageKey) return initialLeftPx
    const stored = window.localStorage.getItem(storageKey)
    if (!stored) return initialLeftPx
    const parsed = Number(stored)
    return Number.isFinite(parsed) && parsed >= minPx ? parsed : initialLeftPx
  })

  const persist = useCallback((px: number) => {
    if (!storageKey || typeof window === 'undefined') return
    window.localStorage.setItem(storageKey, String(px))
  }, [storageKey])

  // Clamp helper — keeps leftPx inside [minPx, containerWidth - minPx]
  const clamp = useCallback(
    (px: number, containerWidth: number) =>
      Math.max(minPx, Math.min(containerWidth - minPx, px)),
    [minPx],
  )

  // ResizeObserver — re-clamp leftPx whenever the container width changes.
  // This keeps the divider on-screen when the browser window shrinks.
  // Without this, leftPx stays at its last dragged value (e.g. 900px) even
  // when the container is only 600px wide, pushing the right pane off-screen.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const observer = new ResizeObserver((entries) => {
      const containerWidth = entries[0]?.contentRect.width
      if (!containerWidth) return
      setLeftPx((current) => clamp(current, containerWidth))
    })

    observer.observe(container)
    return () => observer.disconnect()
  }, [clamp])

  // Drag handlers — attached to window on mousedown, removed on mouseup
  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    draggingRef.current = true
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      if (!draggingRef.current) return
      const container = containerRef.current
      if (!container) return
      const rect = container.getBoundingClientRect()
      const containerWidth = rect.width
      const relativeX = e.clientX - rect.left
      // Clamp so both panes keep their minimum
      const clamped = clamp(relativeX, containerWidth)
      setLeftPx(clamped)
    }
    function onMouseUp() {
      if (!draggingRef.current) return
      draggingRef.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      // Persist the final width
      setLeftPx((current) => {
        persist(current)
        return current
      })
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup',   onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup',   onMouseUp)
    }
  }, [clamp, persist])

  return (
    <div
      ref={containerRef}
      className="w-full h-full flex items-stretch"
    >
      {/* Left pane */}
      <div
        className="h-full min-w-0 overflow-hidden"
        style={{ width: `${leftPx}px`, flexShrink: 0 }}
      >
        {children[0]}
      </div>

      {/* Divider */}
      <div
        role="separator"
        aria-orientation="vertical"
        onMouseDown={onMouseDown}
        className={cn(
          'group relative flex-shrink-0 w-2 cursor-col-resize',
          'flex items-center justify-center',
        )}
      >
        {/* Visible line — subtle by default, brightens on hover/drag */}
        <div className={cn(
          'w-px h-full bg-[var(--color-bg-elevated)] transition-colors duration-150',
          'group-hover:bg-[var(--color-blue-primary)]/40',
        )} />
        {/* Grip dots — only visible on hover */}
        <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 flex flex-col items-center justify-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {[0, 1, 2].map((i) => (
            <div key={i} className="w-1 h-1 rounded-full bg-[var(--color-blue-primary)]/60" />
          ))}
        </div>
      </div>

      {/* Right pane */}
      <div className="flex-1 h-full min-w-0 overflow-hidden">
        {children[1]}
      </div>
    </div>
  )
}
