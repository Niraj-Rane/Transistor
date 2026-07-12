'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useJarvisSession } from './useJarvisSession'
import { useJarvisStore } from '@/store/jarvisStore'
import { Splitter } from './Splitter'
import { GateBar } from './commit/GateBar'
import { CommitBar } from './commit/CommitBar'
import { ArrowLeft, AlertTriangle, Loader2 } from 'lucide-react'
import { JarvisLeftPanel } from './JarvisLeftPanel'
import { JarvisRightPanel } from './JarvisRightPanel'

interface PhoneQueueItem {
  final_id:   number
  brand:      string
  model_name: string
}
interface PhonesResponse {
  phones: PhoneQueueItem[]
  total:  number
}

interface JarvisShellProps {
  finalId: number
}

/**
 * JarvisShell — the editor shell rendered at /admin/jarvis/[final_id].
 *
 * Layout (top to bottom):
 *   - Back link + phone header
 *   - GateBar (5 gate pills + pre-commit result line)
 *   - Split editor (left: JSON view, right: 4-tab panel)
 *   - CommitBar (pre-commit validation button + ⚡ Commit button + result)
 */
export function JarvisShell({ finalId }: JarvisShellProps) {
  const { status } = useJarvisSession(finalId)
  const phonePackage = useJarvisStore((s) => s.phonePackage)

  // Side query — resolves brand/model name by looking up final_id in the queue.
  const { data: phoneList } = useQuery({
    queryKey: ['jarvis-phones-lookup'],
    queryFn:  () => adminApi<PhonesResponse>('/approval/phones', { query: { limit: 500 } }),
    staleTime: 5 * 60 * 1000,
  })
  const phoneInfo = phoneList?.phones.find((p) => p.final_id === finalId)

  // ── Loading state ─────────────────────────────────────────────────────
  if (status.kind === 'loading' || status.kind === 'idle') {
    return (
      <div className="flex flex-col items-center justify-center py-32 gap-4">
        <Loader2 className="w-6 h-6 text-[var(--color-blue-primary)] animate-spin" />
        <p className="text-sm text-[var(--color-text-muted)] font-mono">
          Opening review session…
        </p>
      </div>
    )
  }

  // ── Error state ───────────────────────────────────────────────────────
  if (status.kind === 'error') {
    return (
      <div className="max-w-2xl mx-auto lp-surface px-6 py-5" style={{ borderRadius: '16px' }}>
        <div className="flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-semibold text-[var(--color-error)] mb-1">
              {status.auth ? 'Authentication failed' : 'Could not open session'}
            </p>
            <p className="text-xs text-[var(--color-error)]/80 mb-3">
              {status.message}
            </p>
            <Link
              href="/admin/jarvis"
              className="inline-flex items-center gap-1.5 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors"
            >
              <ArrowLeft className="w-3 h-3" /> Back to queue
            </Link>
          </div>
        </div>
      </div>
    )
  }

  // ── Ready state ───────────────────────────────────────────────────────
  return (
    <div className="flex flex-col gap-4">

      {/* Back link + phone header */}
      <div className="flex items-center justify-between">
        <Link
          href="/admin/jarvis"
          className="inline-flex items-center gap-1.5 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to queue
        </Link>
        <span className="text-[10px] font-mono text-[var(--color-text-disabled)]">
          final_id: {finalId}
          {phonePackage && ` · url_id: ${phonePackage.url_registry_id} · normalized_id: ${phonePackage.normalized_id}`}
        </span>
      </div>

      <div className="flex items-baseline gap-3">
        <h1 className="text-3xl font-bold text-[var(--color-text-primary)] tracking-tight">
          {phoneInfo ? `${phoneInfo.brand} ${phoneInfo.model_name}` : 'Phone'}
        </h1>
        <span className="text-xs text-[var(--color-text-muted)] font-mono uppercase tracking-wider">
          Jarvis editor
        </span>
      </div>

      {/* Gate bar */}
      <GateBar />

      {/* Split editor + Commit bar — wrapped together so CommitBar sits flush at the bottom */}
      <div
        className="lp-surface overflow-hidden flex flex-col"
        style={{ borderRadius: '16px', height: 'calc(100vh - 5rem)', minHeight: '520px' }}
      >
        {/* Split view takes all remaining height */}
        <div className="flex-1 min-h-0">
          <Splitter storageKey="jarvis-split" initialLeftPx={620}>
            <JarvisLeftPanel />
            <JarvisRightPanel />
          </Splitter>
        </div>

        {/* Commit bar — fixed at bottom of the lp-surface */}
        <CommitBar />
      </div>

    </div>
  )
}
