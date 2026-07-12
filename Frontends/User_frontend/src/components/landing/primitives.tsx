'use client'

import { useState, useEffect, useRef, ReactNode } from 'react'

/* ------------------------------------------------------------------
   useInView — fire once when the element scrolls into view.
   Respects prefers-reduced-motion (returns true immediately).
------------------------------------------------------------------ */
export function useInView<T extends HTMLElement>(threshold = 0.3) {
  const ref = useRef<T>(null)
  const [inView, setInView] = useState(false)

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce) { setInView(true); return }
    const el = ref.current
    if (!el) { setInView(true); return } // never leave content stuck invisible

    // If IntersectionObserver is unavailable, reveal immediately rather than
    // leaving the element permanently at opacity:0.
    if (typeof IntersectionObserver === 'undefined') { setInView(true); return }

    // Reveal at once if the element is already within (or above) the viewport
    // at mount — covers sections rendered on-screen on first paint, where a
    // scroll-triggered observer might otherwise never fire.
    const rect = el.getBoundingClientRect()
    if (rect.top < window.innerHeight && rect.bottom > 0) { setInView(true); return }

    const obs = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) { setInView(true); obs.disconnect() } },
      { threshold },
    )
    obs.observe(el)

    // Safety net: if the observer hasn't fired shortly after mount (e.g. it was
    // constructed after the element was already intersecting), reveal anyway.
    const t = window.setTimeout(() => {
      const r = el.getBoundingClientRect()
      if (r.top < window.innerHeight && r.bottom > 0) { setInView(true); obs.disconnect() }
    }, 300)

    return () => { window.clearTimeout(t); obs.disconnect() }
  }, [threshold])

  return { ref, inView }
}

/* ------------------------------------------------------------------
   MeterBar — a single labelled readout that "settles" into place.
   The signature motif: a measurement instrument finding its value.
------------------------------------------------------------------ */
export function MeterBar({
  label,
  value,
  max = 10,
  delay = 0,
  active = true,
}: {
  label: string
  value: number
  max?: number
  delay?: number
  active?: boolean
}) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100))
  // Start at zero and "settle" into the reading on mount — the instrument motif.
  // useInView returns true immediately under prefers-reduced-motion, so the bar
  // simply appears at its final width with no transition (CSS disables it too).
  const { ref, inView } = useInView<HTMLDivElement>(0.4)
  return (
    <div className="lp-meter" ref={ref}>
      <div className="lp-meter-head">
        <span className="lp-meter-label">{label}</span>
        <span className="lp-meter-value">{value.toFixed(1)}</span>
      </div>
      <div className="lp-meter-track">
        <div
          className="lp-meter-fill"
          style={{
            width: active && inView ? `${pct}%` : '0%',
            transitionDelay: `${delay}ms`,
          }}
        />
        {/* tick marks — engineering datasheet feel */}
        <div className="lp-meter-ticks">
          {Array.from({ length: 9 }).map((_, i) => (
            <span key={i} style={{ left: `${((i + 1) / 10) * 100}%` }} />
          ))}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------
   CountUp — a number that counts up to its target on view.
------------------------------------------------------------------ */
export function CountUp({
  to,
  suffix = '',
  prefix = '',
  duration = 1400,
  className = '',
}: {
  to: number
  suffix?: string
  prefix?: string
  duration?: number
  className?: string
}) {
  const { ref, inView } = useInView<HTMLSpanElement>(0.5)
  const [n, setN] = useState(0)

  useEffect(() => {
    if (!inView) return
    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3) // easeOutCubic
      setN(Math.round(to * eased))
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [inView, to, duration])

  return (
    <span ref={ref} className={className}>
      {prefix}{n.toLocaleString('en-IN')}{suffix}
    </span>
  )
}

/* ------------------------------------------------------------------
   Reveal — fade + rise wrapper, triggered on scroll-into-view.
------------------------------------------------------------------ */
export function Reveal({
  children,
  delay = 0,
  className = '',
  as: Tag = 'div',
}: {
  children: ReactNode
  delay?: number
  className?: string
  as?: any
}) {
  const { ref, inView } = useInView<HTMLDivElement>(0.15)
  return (
    <Tag
      ref={ref}
      className={`lp-reveal ${inView ? 'is-in' : ''} ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </Tag>
  )
}
