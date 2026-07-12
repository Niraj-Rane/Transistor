'use client'

/**
 * CopilotLauncher — a SINGLE morphing element that is the launcher when collapsed
 * and the full chat panel when expanded, with a TRUE shared-element mascot.
 *
 * Resizable: a drag handle at the TOP-LEFT corner resizes the expanded panel.
 * Because the panel is anchored bottom-right, dragging the top-left grows/shrinks
 * width + height while keeping the bottom-right pinned. The chosen size persists
 * to localStorage (a UI preference; conversations live in Supabase separately).
 *
 * Mounted ONCE globally, via createPortal to document.body.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCopilotStore } from '@/store/copilotStore'
import { CopilotPanel } from './CopilotPanel'
import { QbitMascot } from './QbitMascot'

const LAUNCHER_SIZE = 62
const EDGE_BOTTOM = 40
const EDGE_RIGHT  = 40

const MASCOT_COLLAPSED = 44
const MASCOT_EXPANDED  = 46

// Resize clamps.
const MIN_W = 360, MIN_H = 420
const SIZE_KEY = 'jarvis:copilot:size'

// Default expanded geometry, clamped to viewport.
function defaultSize() {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  return { w: Math.min(480, vw - 44), h: Math.min(660, vh - 150) }
}

function loadSavedSize(): { w: number; h: number } | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(SIZE_KEY)
    if (!raw) return null
    const p = JSON.parse(raw)
    if (typeof p.w === 'number' && typeof p.h === 'number') return p
  } catch { /* ignore */ }
  return null
}

function saveSize(s: { w: number; h: number }) {
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(SIZE_KEY, JSON.stringify(s)) } catch { /* ignore */ }
}

const SPRING_OPEN = 'cubic-bezier(0.34, 1.32, 0.42, 1)'
const EASE_CLOSE  = 'cubic-bezier(0.4, 0.0, 0.2, 1)'

export function CopilotLauncher() {
  const open    = useCopilotStore((s) => s.open)
  const toggle  = useCopilotStore((s) => s.toggle)
  const setOpen = useCopilotStore((s) => s.setOpen)

  const [mounted, setMounted] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [contentVisible, setContentVisible] = useState(false)
  const [, forceTick] = useState(0)

  // User-chosen size override (null = use default). Loaded from localStorage.
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [resizing, setResizing] = useState(false)
  const dragRef = useRef<{ startX: number; startY: number; startW: number; startH: number } | null>(null)

  useEffect(() => {
    setMounted(true)
    setSize(loadSavedSize())
  }, [])

  useEffect(() => {
    function onResize() { forceTick((n) => n + 1) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (open) {
      const r1 = requestAnimationFrame(() => setExpanded(true))
      const t = setTimeout(() => setContentVisible(true), 150)
      return () => { cancelAnimationFrame(r1); clearTimeout(t) }
    } else {
      setContentVisible(false)
      const r = requestAnimationFrame(() => setExpanded(false))
      return () => cancelAnimationFrame(r)
    }
  }, [open])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        useCopilotStore.getState().toggle()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ── Resize drag (top-left handle) ──────────────────────────────────────────
  const onResizeMove = useCallback((e: MouseEvent) => {
    const d = dragRef.current
    if (!d) return
    // Dragging up/left increases size (anchored bottom-right).
    const dx = d.startX - e.clientX
    const dy = d.startY - e.clientY
    const maxW = window.innerWidth - EDGE_RIGHT - 12
    const maxH = window.innerHeight - EDGE_BOTTOM - 12
    const w = Math.max(MIN_W, Math.min(maxW, d.startW + dx))
    const h = Math.max(MIN_H, Math.min(maxH, d.startH + dy))
    setSize({ w, h })
  }, [])

  const onResizeEnd = useCallback(() => {
    setResizing(false)
    dragRef.current = null
    window.removeEventListener('mousemove', onResizeMove)
    window.removeEventListener('mouseup', onResizeEnd)
    document.body.style.userSelect = ''
    setSize((s) => { if (s) saveSize(s); return s })
  }, [onResizeMove])

  const onResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation()
    const cur = size ?? defaultSize()
    dragRef.current = { startX: e.clientX, startY: e.clientY, startW: cur.w, startH: cur.h }
    setResizing(true)
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onResizeMove)
    window.addEventListener('mouseup', onResizeEnd)
  }, [size, onResizeMove, onResizeEnd])

  if (!mounted) return null

  const EASE = open ? SPRING_OPEN : EASE_CLOSE
  const DUR  = open ? '0.42s' : '0.28s'

  // Effective expanded geometry: user override (clamped to viewport) or default.
  const def = defaultSize()
  const eff = size
    ? {
        w: Math.min(size.w, window.innerWidth - EDGE_RIGHT - 12),
        h: Math.min(size.h, window.innerHeight - EDGE_BOTTOM - 12),
      }
    : def
  const panelW = eff.w
  const panelH = eff.h

  const collapsedLeft = (LAUNCHER_SIZE - MASCOT_COLLAPSED) / 2
  const collapsedTop  = (LAUNCHER_SIZE - MASCOT_COLLAPSED) / 2
  const expandedLeft  = 14
  const expandedTop   = 12

  const mascotSize = expanded ? MASCOT_EXPANDED : MASCOT_COLLAPSED
  const mascotLeft = expanded ? expandedLeft : collapsedLeft
  const mascotTop  = expanded ? expandedTop  : collapsedTop

  // During an active resize drag, kill the morph transition so the box tracks
  // the cursor 1:1 (no laggy easing).
  const boxTransition = resizing
    ? 'none'
    : `width ${DUR} ${EASE}, height ${DUR} ${EASE}, border-radius ${DUR} ease, box-shadow ${DUR} ease`

  return createPortal(
    <div
      aria-label="Jarvis Copilot"
      style={{
        position: 'fixed',
        bottom: `${EDGE_BOTTOM}px`,
        right:  `${EDGE_RIGHT}px`,
        width:  expanded ? `${panelW}px` : `${LAUNCHER_SIZE}px`,
        height: expanded ? `${panelH}px` : `${LAUNCHER_SIZE}px`,
        borderRadius: expanded ? '18px' : '19px',
        zIndex: 9999,
        overflow: 'hidden',
        transformOrigin: 'bottom right',
        transition: boxTransition,
        boxShadow: expanded
          ? '0 24px 60px -12px rgba(8,20,46,0.55), 0 0 0 1px rgba(59,179,255,0.12)'
          : '0 8px 22px -4px rgba(27,77,209,0.5), 0 0 0 1px rgba(59,179,255,0.16)',
        background: expanded
          ? 'linear-gradient(160deg, #0E2552 0%, #13316E 55%, #102A5E 100%)'
          : 'linear-gradient(135deg, #13316E 0%, #1B4DD1 100%)',
        border: 'none',
      }}
    >
      {/* Collapsed click target. */}
      {!expanded && (
        <button
          onClick={toggle}
          title="Open Jarvis Copilot (⌘J)"
          aria-label="Open Jarvis Copilot"
          className="absolute inset-0"
          style={{ background: 'transparent' }}
        />
      )}

      {/* Chat panel. */}
      <div
        className="absolute inset-0"
        style={{
          opacity: contentVisible ? 1 : 0,
          transform: contentVisible ? 'translateY(0)' : 'translateY(6px)',
          transition: `opacity 0.2s ease, transform 0.26s ${EASE}`,
          pointerEvents: expanded ? 'auto' : 'none',
        }}
      >
        <CopilotPanel onClose={() => setOpen(false)} />
      </div>

      {/* Top-left resize handle (only when expanded). */}
      {expanded && (
        <div
          onMouseDown={onResizeStart}
          title="Drag to resize"
          style={{
            position: 'absolute',
            top: 0, left: 0,
            width: 22, height: 22,
            cursor: 'nwse-resize',
            zIndex: 7,
            opacity: contentVisible ? 1 : 0,
            transition: 'opacity 0.2s ease',
          }}
        >
          {/* two stacked lines (short over long) angled toward the top-left,
              matching the resize direction */}
          <svg width="22" height="22" viewBox="0 0 22 22" fill="none" style={{ position: 'absolute', top: 4, left: 4 }}>
            <path d="M2 8 L8 2" stroke="rgba(159,210,255,0.55)" strokeWidth="1.6" strokeLinecap="round" />
            <path d="M2 13 L13 2" stroke="rgba(159,210,255,0.55)" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </div>
      )}

      {/* Flying shared-element mascot. */}
      <div
        className="absolute pointer-events-none"
        style={{
          left:   `${mascotLeft}px`,
          top:    `${mascotTop}px`,
          width:  `${mascotSize}px`,
          height: `${mascotSize}px`,
          transition: resizing ? 'none' : `left ${DUR} ${EASE}, top ${DUR} ${EASE}, width ${DUR} ${EASE}, height ${DUR} ${EASE}`,
          zIndex: 2,
        }}
      >
        <QbitMascot variant="model" size={mascotSize} />
      </div>

      {/* When expanded, the mascot doubles as the close control: clicking it
          collapses the panel (mirrors the open gesture). The mascot itself is
          pointer-events-none, so this transparent target sits over its footprint.
          Offset down/right of the top-left resize handle (22×22) so the two
          don't overlap. */}
      {expanded && (
        <button
          onClick={toggle}
          title="Close Jarvis Copilot (⌘J)"
          aria-label="Close Jarvis Copilot"
          style={{
            position: 'absolute',
            left:   `${expandedLeft}px`,
            top:    `${expandedTop}px`,
            width:  `${MASCOT_EXPANDED}px`,
            height: `${MASCOT_EXPANDED}px`,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            zIndex: 6,
            opacity: contentVisible ? 1 : 0,
            transition: 'opacity 0.2s ease',
          }}
        />
      )}
    </div>,
    document.body,
  )
}
