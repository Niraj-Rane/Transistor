'use client'

import { JarvisShell } from '@/components/admin/jarvis/JarvisShell'

export default function JarvisEditorPage({ params }: { params: { final_id: string } }) {
  const finalIdNum   = Number(params.final_id)
  const finalIdValid = Number.isInteger(finalIdNum) && finalIdNum > 0

  return (
    /* Full-width admin scene — no max-width cap (the editor needs the room). */
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 py-6 min-h-[calc(100vh-3rem)] flex flex-col">
      {!finalIdValid ? (
        <div
          className="lp-surface max-w-2xl mx-auto px-6 py-5 mt-12"
          style={{ borderRadius: '16px' }}
        >
          <p className="text-sm text-[var(--color-error)]">
            Invalid final_id: <span className="font-mono">{params.final_id}</span>
          </p>
          <p className="text-xs text-[var(--color-text-muted)] mt-2">
            The Jarvis editor expects a positive integer in the URL.
          </p>
        </div>
      ) : (
        <JarvisShell finalId={finalIdNum} />
      )}
    </div>
  )
}
