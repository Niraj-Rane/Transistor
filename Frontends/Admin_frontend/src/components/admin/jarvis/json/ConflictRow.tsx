'use client'

import { useState } from 'react'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore, type FlaggedConflict } from '@/store/jarvisStore'
import { useRefreshPhonePackage } from '../useRefreshPhonePackage'
import { cn } from '@/lib/utils'
import { AlertTriangle, Loader2, Check } from 'lucide-react'
import { toLabel } from './FieldRow'

interface ConflictRowProps {
  conflict: FlaggedConflict
  depth?:   number
}

interface ResolveResponse {
  conflict_id:              number
  resolution:               string
  has_unresolved_conflicts: boolean
  fields_remaining_null:    number | null
}

function valueStr(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

export function ConflictRow({ conflict, depth = 0 }: ConflictRowProps) {
  const sessionId = useJarvisStore((s) => s.sessionId)
  const finalId   = useJarvisStore((s) => s.finalId)
  const refresh   = useRefreshPhonePackage()

  const [customMode,  setCustomMode]  = useState(false)
  const [customVal,   setCustomVal]   = useState('')
  const [saving,      setSaving]      = useState(false)
  const [saveError,   setSaveError]   = useState<string | null>(null)
  const [resolved,    setResolved]    = useState(false)

  async function resolve(
    resolution: 'kept_run_a' | 'kept_enrichment' | 'human_override',
    resolvedValue: unknown,
  ) {
    if (!sessionId || !finalId) return
    setSaving(true)
    setSaveError(null)
    try {
      await adminApi<ResolveResponse>('/approval/resolve-conflict', {
        method: 'POST',
        body: {
          session_id:     sessionId,
          conflict_id:    conflict.conflict_id,
          final_id:       finalId,
          resolution,
          resolved_value: resolvedValue,
          field_path:     conflict.field_path,
        },
      })
      setResolved(true)
      await refresh()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Resolve failed')
    } finally {
      setSaving(false)
    }
  }

  if (resolved) {
    return (
      <div
        className={cn(
          'flex items-center gap-2 px-3 py-1.5 rounded-md',
          depth > 0 && 'ml-4',
        )}
        style={{ paddingLeft: depth > 0 ? `${depth * 12 + 12}px` : undefined }}
      >
        <Check className="w-3 h-3 text-[var(--color-done)]" />
        <span className="text-[11px] text-[var(--color-text-muted)]">
          {toLabel(conflict.field_path.split('.').pop() ?? conflict.field_path)} — conflict resolved
        </span>
      </div>
    )
  }

  const label = toLabel(conflict.field_path.split('.').pop() ?? conflict.field_path)

  return (
    <div
      className={cn(
        'rounded-md border border-[var(--color-conflict)]/25',
        'bg-[var(--color-conflict)]/5 px-3 py-2 mb-1',
        depth > 0 ? 'ml-4' : '',
      )}
      style={{ marginLeft: depth > 0 ? `${depth * 12}px` : undefined }}
    >
      {/* Header */}
      <div className="flex items-center gap-1.5 mb-2">
        <AlertTriangle className="w-3 h-3 text-[var(--color-conflict)] flex-shrink-0" />
        <span className="text-[10px] font-semibold text-[var(--color-conflict)] uppercase tracking-wider">
          Conflict — {label}
        </span>
        {saving && <Loader2 className="w-3 h-3 text-[var(--color-text-muted)] animate-spin ml-auto" />}
      </div>

      {/* Two values side by side */}
      <div className="grid grid-cols-2 gap-2 mb-2">
        <button
          onClick={() => !saving && resolve('kept_run_a', conflict.run_a_value)}
          disabled={saving}
          className={cn(
            'text-left px-2.5 py-2 rounded-md border transition-colors',
            'border-[var(--color-border)] hover:border-[var(--color-blue-primary)]/40',
            'hover:bg-[var(--color-blue-primary)]/5 disabled:opacity-50',
          )}
        >
          <p className="text-[9px] text-[var(--color-text-muted)] uppercase tracking-wider mb-1">Run A</p>
          <p className="text-[11px] font-mono text-[var(--color-text-body)] break-all line-clamp-3">
            {valueStr(conflict.run_a_value)}
          </p>
        </button>
        <button
          onClick={() => !saving && resolve('kept_enrichment', conflict.enrichment_value)}
          disabled={saving}
          className={cn(
            'text-left px-2.5 py-2 rounded-md border transition-colors',
            'border-[var(--color-border)] hover:border-[var(--color-ai)]/40',
            'hover:bg-[var(--color-ai)]/5 disabled:opacity-50',
          )}
        >
          <p className="text-[9px] text-[var(--color-text-muted)] uppercase tracking-wider mb-1">Enrichment</p>
          <p className="text-[11px] font-mono text-[var(--color-text-body)] break-all line-clamp-3">
            {valueStr(conflict.enrichment_value)}
          </p>
        </button>
      </div>

      {/* Custom value input */}
      {customMode ? (
        <div className="flex items-center gap-2 mt-1">
          <input
            value={customVal}
            onChange={(e) => setCustomVal(e.target.value)}
            placeholder="Custom value…"
            className={cn(
              'flex-1 text-[11px] font-mono rounded px-2 py-1 outline-none',
              'bg-[var(--color-bg-elevated)] border border-[var(--color-blue-primary)]/40 text-[var(--color-text-primary)]',
            )}
            autoFocus
          />
          <button
            onClick={() => !saving && resolve('human_override', customVal)}
            disabled={saving || !customVal.trim()}
            className="text-[10px] px-2.5 py-1 rounded bg-[var(--color-blue-primary)]/20 text-[var(--color-blue-primary)] disabled:opacity-40 hover:bg-[var(--color-blue-primary)]/30 transition-colors"
          >
            Apply
          </button>
          <button
            onClick={() => setCustomMode(false)}
            className="text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] transition-colors"
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          onClick={() => setCustomMode(true)}
          className="text-[10px] text-[var(--color-text-disabled)] hover:text-[var(--color-text-muted)] transition-colors underline underline-offset-2"
        >
          Enter custom value
        </button>
      )}

      {/* Error */}
      {saveError && (
        <p className="text-[10px] text-[var(--color-error)] mt-1.5">{saveError}</p>
      )}

      <p className="text-[9px] text-[var(--color-text-disabled)] mt-2 font-mono">
        Click a value to resolve, or enter a custom override
      </p>
    </div>
  )
}
