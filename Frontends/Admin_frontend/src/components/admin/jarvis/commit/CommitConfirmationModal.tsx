'use client'

import { cn } from '@/lib/utils'
import { AlertTriangle, Loader2, Zap, X } from 'lucide-react'

// ── Types ──────────────────────────────────────────────────────────────────

export interface DeferredInsert {
  // Shape returned by POST /approval/commit (requires_confirmation path).
  staging_id:               number
  extracted_value:          string
  target_lookup_table:      string
  resolution_target_table?: string | null
  field_path:               string
  new_row_data?:            Record<string, unknown> | null
}

interface CommitConfirmationModalProps {
  inserts:    DeferredInsert[]
  isOpen:     boolean
  isCommitting: boolean
  onConfirm:  () => void
  onCancel:   () => void
}

// ── Helpers ────────────────────────────────────────────────────────────────

function tableShortName(table: string | undefined | null): string {
  if (!table) return 'lookup'
  const stripped = table.includes('.') ? table.split('.').slice(-2, -1)[0] ?? table.split('.').pop()! : table
  return stripped.replace(/^lookup_/, '').replace(/_/g, ' ')
}

// ── CommitConfirmationModal ────────────────────────────────────────────────

/**
 * Modal shown when POST /approval/commit returns requires_confirmation: true.
 * Lists every lookup row that will be permanently inserted during commit.
 * Admin must explicitly click [Confirm Commit] for the second POST to fire.
 *
 * Uses a plain fixed overlay rather than a shadcn Dialog so it can be
 * rendered unconditionally (no portal issues in strict mode).
 */
export function CommitConfirmationModal({
  inserts,
  isOpen,
  isCommitting,
  onConfirm,
  onCancel,
}: CommitConfirmationModalProps) {
  if (!isOpen) return null

  return (
    /* Overlay */
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => {
        // Close on backdrop click unless committing
        if (!isCommitting && e.target === e.currentTarget) onCancel()
      }}
    >
      {/* Panel */}
      <div
        className="lp-scene bg-[var(--color-bg-surface)] w-full max-w-lg rounded-2xl border border-[var(--color-border)] shadow-2xl flex flex-col"
        style={{ maxHeight: '80vh' }}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-5 py-4 border-b border-[var(--color-border)] flex-shrink-0">
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 rounded-lg bg-[var(--color-partial)]/15 border border-[var(--color-partial)]/25 flex items-center justify-center flex-shrink-0 mt-0.5">
              <AlertTriangle className="w-4 h-4 text-[var(--color-partial)]" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">
                Confirm new lookup rows
              </h2>
              <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                These rows will be permanently inserted into the database during commit.
              </p>
            </div>
          </div>
          {!isCommitting && (
            <button
              onClick={onCancel}
              className="text-[var(--color-text-disabled)] hover:text-[var(--color-text-body)] transition-colors ml-4 flex-shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Inserts table */}
        <div className="flex-1 overflow-y-auto panel-scroll-light px-5 py-3">
          {inserts.length === 0 ? (
            <p className="text-xs text-[var(--color-text-muted)] py-4 text-center">No deferred inserts</p>
          ) : (
            <div className="flex flex-col gap-2">
              {inserts.map((ins, i) => {
                // canonical display: camera features carry it in new_row_data;
                // simple lookups (display features etc.) only have extracted_value.
                const canonicalName =
                  (ins.new_row_data?.canonical as string | undefined)
                  ?? (ins.new_row_data?.feature_name as string | undefined)
                  ?? ins.extracted_value
                const rowData = ins.new_row_data ?? {}
                return (
                <div
                  key={ins.staging_id ?? i}
                  className="bg-[var(--color-bg-base)] border border-[var(--color-border)] rounded-lg px-3 py-2.5 flex flex-col gap-1.5"
                >
                  {/* Table + canonical */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] uppercase tracking-wider text-[var(--color-text-disabled)] font-medium">
                      {tableShortName(ins.target_lookup_table)}
                    </span>
                    <span className="text-sm font-medium text-[var(--color-text-primary)] truncate">
                      {canonicalName}
                    </span>
                  </div>

                  {/* Key fields from new_row_data (skip id, timestamps, canonical) */}
                  {Object.entries(rowData)
                    .filter(([k]) => !['id', 'created_at', 'updated_at'].includes(k) && k !== 'canonical' && k !== 'feature_name')
                    .map(([k, v]) => (
                      <div key={k} className="flex items-baseline gap-2">
                        <span className="text-[10px] text-[var(--color-text-disabled)] font-mono w-24 flex-shrink-0">{k}</span>
                        <span className="text-[11px] text-[var(--color-text-muted)] truncate">
                          {v === null || v === undefined ? (
                            <span className="text-[var(--color-text-disabled)] italic">null</span>
                          ) : String(v)}
                        </span>
                      </div>
                    ))}
                </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-5 py-4 border-t border-[var(--color-border)] flex-shrink-0">
          <button
            onClick={onCancel}
            disabled={isCommitting}
            className="px-4 py-2 rounded-lg text-xs font-medium text-[var(--color-text-muted)]
              hover:text-[var(--color-text-primary)] hover:bg-[var(--lp-accent-soft)] transition-colors disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={isCommitting}
            className={cn(
              'flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-all',
              isCommitting
                ? 'bg-[var(--color-blue-primary)]/20 text-[var(--color-blue-primary)]/60 cursor-not-allowed'
                : 'bg-[var(--color-blue-primary)] text-white hover:bg-[var(--color-blue-hover)] shadow-[0_0_20px_rgba(0,102,255,0.35)]',
            )}
          >
            {isCommitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Zap className="w-3.5 h-3.5" />
            )}
            {isCommitting ? 'Committing…' : `Confirm Commit (${inserts.length} new row${inserts.length === 1 ? '' : 's'})`}
          </button>
        </div>
      </div>
    </div>
  )
}
