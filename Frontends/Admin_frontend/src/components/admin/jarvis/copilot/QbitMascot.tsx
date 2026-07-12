'use client'

/**
 * QbitMascot — the Copilot's avatar, themed after the user-site mascot "Qbit"
 * (black cube, azure glowing edges, two glowing eyes).
 *
 * Two render modes:
 *   - "icon"  : a lightweight inline SVG cube. Instant, no WebGL.
 *   - "model" : the real 3D GLB via <model-viewer>, lazy-loaded from CDN. Before
 *               using it we HEAD-check that the GLB actually exists at `src`;
 *               if it 404s (not copied into /public/models yet) we fall back to
 *               the SVG so the avatar is ALWAYS visible — never an empty box.
 *
 * GLB location (admin): /public/models/Mascot.glb
 * Copy it once from the user frontend:
 *   copy "D:\\Transistor\\Frontends\\User_frontend\\public\\models\\Mascot.glb" ^
 *        "D:\\Transistor\\Frontends\\Admin_frontend\\public\\models\\Mascot.glb"
 */

import { useEffect, useState } from 'react'

const MODEL_VIEWER_SRC =
  'https://cdnjs.cloudflare.com/ajax/libs/model-viewer/3.5.0/model-viewer.min.js'

let _mvLoading: Promise<void> | null = null
function loadModelViewer(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  if ((window as any).customElements?.get('model-viewer')) return Promise.resolve()
  if (_mvLoading) return _mvLoading
  _mvLoading = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${MODEL_VIEWER_SRC}"]`)
    if (existing) {
      existing.addEventListener('load', () => resolve())
      existing.addEventListener('error', () => reject())
      return
    }
    const s = document.createElement('script')
    s.type = 'module'
    s.src = MODEL_VIEWER_SRC
    s.onload = () => resolve()
    s.onerror = () => reject()
    document.head.appendChild(s)
  })
  return _mvLoading
}

// Module-level cache of whether the GLB exists, so we HEAD-check only once.
let _glbExists: boolean | null = null
let _glbChecking: Promise<boolean> | null = null
function checkGlbExists(src: string): Promise<boolean> {
  if (_glbExists !== null) return Promise.resolve(_glbExists)
  if (_glbChecking) return _glbChecking
  _glbChecking = fetch(src, { method: 'HEAD' })
    .then((r) => { _glbExists = r.ok; return r.ok })
    .catch(() => { _glbExists = false; return false })
  return _glbChecking
}

// ── SVG Qbit cube ────────────────────────────────────────────────────────────

export function QbitIcon({ size = 22, className }: { size?: number; className?: string }) {
  const azure = '#3BB3FF'
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={className}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="qbit-glow" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="1.1" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <linearGradient id="qbit-top" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2A2E37" />
          <stop offset="1" stopColor="#15171C" />
        </linearGradient>
        <linearGradient id="qbit-left" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1A1C22" />
          <stop offset="1" stopColor="#0E0F13" />
        </linearGradient>
        <linearGradient id="qbit-right" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#202329" />
          <stop offset="1" stopColor="#101216" />
        </linearGradient>
      </defs>

      {/* Cube faces (isometric) */}
      <g filter="url(#qbit-glow)">
        <path d="M24 6 L40 14 L24 22 L8 14 Z" fill="url(#qbit-top)" stroke={azure} strokeWidth="1.2" strokeLinejoin="round" />
        <path d="M8 14 L24 22 L24 40 L8 32 Z" fill="url(#qbit-left)" stroke={azure} strokeWidth="1.2" strokeLinejoin="round" />
        <path d="M40 14 L24 22 L24 40 L40 32 Z" fill="url(#qbit-right)" stroke={azure} strokeWidth="1.2" strokeLinejoin="round" />
      </g>

      {/* Two glowing eyes on the left (front) face */}
      <g filter="url(#qbit-glow)" fill={azure}>
        <ellipse cx="13.5" cy="25.5" rx="1.8" ry="2.4" />
        <ellipse cx="19.5" cy="28.2" rx="1.8" ry="2.4" />
      </g>
    </svg>
  )
}

// ── GLB model mascot (lazy, with guaranteed SVG fallback) ────────────────────

interface QbitMascotProps {
  variant?: 'icon' | 'model'
  size?: number
  className?: string
  src?: string
}

export function QbitMascot({
  variant = 'icon',
  size = 22,
  className,
  src = '/models/Mascot.glb',
}: QbitMascotProps) {
  // 'pending' until we know whether to use the model; then 'svg' or 'model'.
  const [mode, setMode] = useState<'pending' | 'svg' | 'model'>(
    variant === 'icon' ? 'svg' : 'pending',
  )

  useEffect(() => {
    if (variant !== 'model') { setMode('svg'); return }
    let cancelled = false
    // Only show the model if BOTH the GLB exists and model-viewer loads.
    checkGlbExists(src).then((exists) => {
      if (cancelled) return
      if (!exists) { setMode('svg'); return }
      loadModelViewer()
        .then(() => { if (!cancelled) setMode('model') })
        .catch(() => { if (!cancelled) setMode('svg') })
    })
    return () => { cancelled = true }
  }, [variant, src])

  // SVG for icon mode, while pending (no empty flash), or on any failure.
  if (mode !== 'model') {
    return <QbitIcon size={size} className={className} />
  }

  const MV = 'model-viewer' as any
  return (
    <MV
      src={src}
      camera-orbit="205deg 75deg auto"
      camera-target="auto auto auto"
      field-of-view="30deg"
      disable-zoom
      disable-pan
      disable-tap
      interaction-prompt="none"
      autoplay
      animation-name="Blink"
      shadow-intensity="0"
      exposure="1.1"
      class="qbit-float"
      style={{
        width: size,
        height: size,
        '--poster-color': 'transparent',
        background: 'transparent',
      } as any}
      onError={() => setMode('svg')}
      className={className ? `${className} qbit-float` : 'qbit-float'}
    />
  )
}

// Floating/hover keyframes — injected once. A gentle vertical bob + tiny tilt so
// the cube reads as weightlessly hovering. Respects reduced-motion.
if (typeof document !== 'undefined' && !document.getElementById('qbit-float-style')) {
  const el = document.createElement('style')
  el.id = 'qbit-float-style'
  el.textContent = `
    @keyframes qbitFloat {
      0%   { transform: translateY(0) rotate(-0.6deg); }
      50%  { transform: translateY(-9%) rotate(0.6deg); }
      100% { transform: translateY(0) rotate(-0.6deg); }
    }
    .qbit-float { animation: qbitFloat 3.6s ease-in-out infinite; will-change: transform; }
    @media (prefers-reduced-motion: reduce) {
      .qbit-float { animation: none; }
    }
  `
  document.head.appendChild(el)
}
