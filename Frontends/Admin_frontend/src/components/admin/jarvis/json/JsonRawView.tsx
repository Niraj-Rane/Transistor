'use client'

import { useMemo } from 'react'
import { useJarvisStore } from '@/store/jarvisStore'

// ── Syntax highlighter (~35 lines) ────────────────────────────────────────
// Tuned for light surfaces (GitHub-light-style, all AA on the off-white):
// keys blue (#0550AE), strings green (#0A7B34), booleans red (#CF222E),
// nulls gray (#6E7781), numbers brown (#953800).

function highlight(json: string): string {
  return json
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      (match) => {
        if (/^"/.test(match)) {
          if (/:$/.test(match)) return `<span style="color:#0550AE">${match}</span>`
          return `<span style="color:#0A7B34">${match}</span>`
        }
        if (/true|false/.test(match)) return `<span style="color:#CF222E">${match}</span>`
        if (/null/.test(match))       return `<span style="color:#6E7781">${match}</span>`
        return `<span style="color:#953800">${match}</span>`
      },
    )
}

// ── JsonRawView ────────────────────────────────────────────────────────────

export function JsonRawView() {
  const phonePackage = useJarvisStore((s) => s.phonePackage)
  const finalJson    = phonePackage?.final_json

  const highlighted = useMemo(() => {
    if (!finalJson) return null
    return highlight(JSON.stringify(finalJson, null, 2))
  }, [finalJson])

  if (!highlighted) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-[var(--color-text-disabled)]">No spec data available</p>
      </div>
    )
  }

  return (
    <div className="h-full panel-scroll-light">
      <pre
        className="p-4 text-[11px] leading-5 font-mono text-[var(--color-text-body)] whitespace-pre select-text"
        dangerouslySetInnerHTML={{ __html: highlighted }}
      />
    </div>
  )
}
