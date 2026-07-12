'use client'

import { useEffect, useState } from 'react'

/* ------------------------------------------------------------------
   MascotViewer — "Qbit", the Transistor mascot, rendered from the GLB.
   The cube is fixed in place: no auto-rotate, no drag (static, facing a
   friendly 3/4), zoomed out so it sits fully inside its window. Its one
   animation is the synced eye-blink (the GLB's two per-eye clips were
   merged into a single "Blink" clip), played via autoplay — paused under
   prefers-reduced-motion so the eyes simply rest open.
------------------------------------------------------------------ */
export function MascotViewer({ className = '' }: { className?: string }) {
  const [reduce, setReduce] = useState(false)

  useEffect(() => {
    setReduce(window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    // Side-effect import registers the <model-viewer> custom element.
    import('@google/model-viewer').catch(() => {})
  }, [])

  return (
    <model-viewer
      class={className}
      src="/models/Mascot.glb"
      alt="Qbit, the Transistor mascot — a glowing cube with two friendly eyes"
      interaction-prompt="none"
      disable-zoom
      disable-pan
      disable-tap
      shadow-intensity="0"
      exposure="1.3"
      tone-mapping="neutral"
      environment-image="neutral"
      camera-orbit="210deg 80deg 8.6m"
      field-of-view="30deg"
      loading="lazy"
      {...(reduce ? {} : { autoplay: true })}
    />
  )
}
