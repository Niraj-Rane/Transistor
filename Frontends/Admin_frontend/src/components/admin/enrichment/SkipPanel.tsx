'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { useAdminStore } from '@/store/adminStore'
import { StatusDot } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { ArrowRight, CheckCircle, XCircle, AlertTriangle } from 'lucide-react'

interface PromoteResponse {
  success:              boolean
  final_id:             number
  flagged_count:        number
  auto_resolved_count:  number
  fill_count:           number
  concordant_count:     number
  message:              string
}

interface PreUIResponse {
  passed:         boolean
  pre_ui_val_id:  number
  error_count:    number
  warning_count:  number
  errors:         { code: string; field: string; message: string }[]
  warnings:       { code: string; field: string; message: string }[]
  message:        string
}

type StepStatus = 'idle' | 'loading' | 'done' | 'error'

interface StepState {
  promote:  StepStatus
  validate: StepStatus
}

export function SkipPanel() {
  const router = useRouter()
  const {
    normalizedId,
    urlRegistryId,
    setFinalId,
  } = useAdminStore()

  const [step,       setStep]       = useState<StepState>({ promote: 'idle', validate: 'idle' })
  const [errors,     setErrors]     = useState<string[]>([])
  const [warnings,   setWarnings]   = useState<string[]>([])
  const [finalIdVal, setFinalIdVal] = useState<number | null>(null)
  const [running,    setRunning]    = useState(false)

  const canRun = !!normalizedId && !running

  async function handleOpenInJarvis() {
    if (!normalizedId || !urlRegistryId) return
    setRunning(true)
    setErrors([])
    setWarnings([])

    // ── Step 1: Promote ────────────────────────────────────────────────────
    setStep({ promote: 'loading', validate: 'idle' })
    let finalId: number
    try {
      const res = await adminApi<PromoteResponse>('/extraction/promote-normalized', {
        method: 'POST',
        body:   { normalized_id: normalizedId },
      })
      finalId = res.final_id
      setFinalIdVal(finalId)
      setFinalId(finalId)
      setStep({ promote: 'done', validate: 'loading' })
    } catch (err) {
      const parsed = reportError(err, '/extraction/promote-normalized', { context: 'Enrichment' })
      setErrors([parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title])
      setStep({ promote: 'error', validate: 'idle' })
      setRunning(false)
      return
    }

    // ── Step 2: Validate pre-UI ────────────────────────────────────────────
    try {
      const res = await adminApi<PreUIResponse>('/extraction/validate-pre-ui', {
        method: 'POST',
        body:   {
          final_id:        finalId,
          url_registry_id: urlRegistryId,
          normalized_id:   normalizedId,
        },
      })
      setStep({ promote: 'done', validate: res.passed ? 'done' : 'error' })
      setWarnings(res.warnings?.map((w) => w.message) ?? [])

      if (!res.passed) {
        setErrors(res.errors?.map((e) => e.message) ?? ['Validation failed'])
        setRunning(false)
        return
      }

      // ── Navigate ────────────────────────────────────────────────────────
      router.push(`/admin/jarvis/${finalId}`)
    } catch (err) {
      const parsed = reportError(err, '/extraction/validate-pre-ui', { context: 'Enrichment' })
      setErrors([parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title])
      setStep({ promote: 'done', validate: 'error' })
      setRunning(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 h-full">

      {/* Header */}
      <div>
        <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">
          Skip Enrichment
        </h2>
        <p className="text-xs text-[var(--color-text-muted)] mt-1">
          Promote the normalized spec directly to final and open in Jarvis. Null fields can be filled manually.
        </p>
      </div>

      {/* Steps */}
      <div className="space-y-2">
        <StepRow
          number={1}
          label="Promote normalized → final"
          status={step.promote}
        />
        <StepRow
          number={2}
          label="Pre-UI validation"
          status={step.validate}
        />
      </div>

      {/* Errors */}
      {errors.length > 0 && (
        <div className="space-y-1.5">
          {errors.map((e, i) => (
            <div key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-error)]/10 border border-[var(--color-error)]/20">
              <XCircle className="w-3.5 h-3.5 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
              <p className="text-xs text-[var(--color-error)]">{e}</p>
            </div>
          ))}
        </div>
      )}

      {/* Warnings */}
      {warnings.length > 0 && (
        <div className="space-y-1.5">
          {warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-partial)]/10 border border-[var(--color-partial)]/20">
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-partial)] mt-0.5 flex-shrink-0" />
              <p className="text-xs text-[var(--color-partial)]">{w}</p>
            </div>
          ))}
        </div>
      )}

      {/* CTA */}
      <div className="mt-auto">
        {!normalizedId && (
          <p className="text-xs text-[var(--color-text-disabled)] mb-3">
            Run the Normalizer first to enable this path
          </p>
        )}
        <button
          onClick={handleOpenInJarvis}
          disabled={!canRun}
          className={cn(
            'w-full flex items-center justify-center gap-2',
            'h-9 rounded-lg text-sm font-medium transition-all',
            canRun
              ? 'bg-[var(--color-blue-primary)] text-white hover:bg-[var(--color-blue-hover)] shadow-[var(--glow-sm)]'
              : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] cursor-not-allowed',
            running && 'opacity-70 cursor-wait',
          )}
        >
          {running ? (
            <>
              <StatusDot color="running" size="sm" />
              Running…
            </>
          ) : (
            <>
              <ArrowRight className="w-3.5 h-3.5" />
              Open in Jarvis
            </>
          )}
        </button>
      </div>
    </div>
  )
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function StepRow({ number, label, status }: { number: number; label: string; status: StepStatus }) {
  const dotColor = {
    idle:    'pending' as const,
    loading: 'running' as const,
    done:    'done'    as const,
    error:   'error'   as const,
  }[status]

  return (
    <div className="flex items-center gap-2.5 text-sm">
      <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-semibold bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] flex-shrink-0">
        {number}
      </span>
      <StatusDot color={dotColor} size="sm" />
      <span className={cn(
        'text-xs',
        status === 'done'    && 'text-[var(--color-done)]',
        status === 'error'   && 'text-[var(--color-error)]',
        status === 'loading' && 'text-[var(--color-text-body)]',
        status === 'idle'    && 'text-[var(--color-text-muted)]',
      )}>
        {label}
      </span>
    </div>
  )
}
