'use client'

import { useEffect, useCallback, useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { useAdminStore } from '@/store/adminStore'
import { cn } from '@/lib/utils'
import {
  CheckCircle2, Clock, Hash, AlertCircle,
  ChevronDown, Copy, Check, Trash2, Loader2, Sparkles,
} from 'lucide-react'

// ── Types ──────────────────────────────────────────────────────────────────

interface RunAOutput {
  output_id:          number
  extraction_run_id:  number
  null_field_count:   number
  filled_field_count: number
  run_status:         string | null
  finished_at:        string | null
  schema_version:     string | null
  is_normalized:      boolean        // attached by GET /extraction/run-a-outputs
  normalized_id:      number | null
}
interface RunAOutputsResponse  { outputs: RunAOutput[] }

interface StagedMarker {
  field_path:         string
  extracted_value:    string
  status:             string         // 'pending_review' | 'inserted_new' | 'mapped_to_existing' | 'committed_as_null'
  resolved_lookup_id: number | null
}
interface NormalizedDiffBundle {
  output_id:            number
  url_registry_id:      number
  is_normalized:        boolean
  stage:                'extracted' | 'normalized' | 'in_review' | 'committed'
  raw_partial_json:     Record<string, unknown>
  normalized_json:      Record<string, unknown> | null
  normalized_id:        number | null
  remaining_null_count: number | null
  ready_for_commit:     boolean | null
  staged:               StagedMarker[]
  pending_staged_count: number
}

// ── Helpers ────────────────────────────────────────────────────────────────

function formatRelative(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (diff < 60)    return `${diff}s ago`
  if (diff < 3600)  return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })
}

function highlight(json: string): string {
  return json
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      (match) => {
        if (/^"/.test(match)) {
          if (/:$/.test(match)) return `<span class="json-key">${match}</span>`
          return `<span class="json-str">${match}</span>`
        }
        if (/true|false/.test(match)) return `<span class="json-bool">${match}</span>`
        if (/null/.test(match))       return `<span class="json-null">${match}</span>`
        return `<span class="json-num">${match}</span>`
      },
    )
}

// Tuned for light surfaces (GitHub-light-style, all AA on #FAFBFE).
const JSON_HIGHLIGHT_CSS = `
  .json-key  { color: #0550AE; }
  .json-str  { color: #0A7B34; }
  .json-num  { color: #953800; }
  .json-bool { color: #CF222E; }
  .json-null { color: #6E7781; }
`

// A staged value still awaiting human review (yellow indicator). All other
// statuses are resolved (inserted_new / mapped_to_existing / committed_as_null).
function isPendingStaged(status: string): boolean {
  return status === 'pending_review'
}

// ── Output row ─────────────────────────────────────────────────────────────

function OutputRow({
  o, i, isSelected, isJsonOpen, onClick,
}: {
  o: RunAOutput; i: number; isSelected: boolean; isJsonOpen: boolean
  onClick: () => void
}) {
  const total   = o.filled_field_count + o.null_field_count
  const fillPct = total > 0 ? Math.round((o.filled_field_count / total) * 100) : 0

  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full text-left px-4 py-2.5 flex items-center gap-3',
        'border-b border-[var(--color-border-subtle)] last:border-b-0',
        'transition-colors duration-100',
        isSelected ? 'bg-[var(--lp-blue-soft)]' : 'bg-transparent hover:bg-[var(--lp-accent-soft)]',
      )}
    >
      {/* Radio dot */}
      <div className={cn(
        'w-3.5 h-3.5 rounded-full border-2 flex-shrink-0 transition-colors',
        isSelected
          ? 'border-[var(--color-blue-primary)] bg-[var(--color-blue-primary)]'
          : 'border-[var(--color-text-disabled)]',
      )} />

      {/* ID + latest */}
      <div className="flex items-center gap-1.5 flex-shrink-0 w-24">
        <Hash className="w-3 h-3 text-[var(--color-text-disabled)]" />
        <span className={cn('text-sm font-mono font-medium', isSelected ? 'text-[var(--color-blue-primary)]' : 'text-[var(--color-text-body)]')}>
          {o.output_id}
        </span>
        {i === 0 && (
          <span className="text-[9px] px-1 py-0.5 rounded bg-[var(--color-blue-primary)]/20 text-[var(--color-blue-primary)] font-semibold leading-none">
            latest
          </span>
        )}
      </div>

      {/* Normalized / Extracted status badge */}
      <div className="flex-shrink-0 w-28">
        {o.is_normalized ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--color-done)]/15 text-[var(--color-done)] text-[10px] font-semibold leading-none">
            <Sparkles className="w-2.5 h-2.5" />
            Normalized
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] text-[10px] font-semibold leading-none">
            Extracted
          </span>
        )}
      </div>

      {/* Date */}
      <div className="flex items-center gap-1 flex-shrink-0 w-20">
        <Clock className="w-3 h-3 text-[var(--color-text-disabled)]" />
        <span className="text-xs text-[var(--color-text-muted)]">
          {o.finished_at ? formatRelative(o.finished_at) : '—'}
        </span>
      </div>

      {/* Filled */}
      <div className="flex items-center gap-1 flex-shrink-0 w-20">
        <CheckCircle2 className="w-3 h-3 text-[var(--color-done)]" />
        <span className="text-xs">
          <span className="text-[var(--color-done)] font-medium">{o.filled_field_count}</span>
          <span className="text-[var(--color-text-muted)]"> filled</span>
        </span>
      </div>

      {/* Null */}
      <div className="flex items-center gap-1 flex-shrink-0 w-16">
        <AlertCircle className={cn('w-3 h-3', o.null_field_count > 0 ? 'text-[var(--color-raw)]' : 'text-[var(--color-text-disabled)]')} />
        <span className="text-xs">
          <span className={cn('font-medium', o.null_field_count > 0 ? 'text-[var(--color-raw)]' : 'text-[var(--color-text-muted)]')}>
            {o.null_field_count}
          </span>
          <span className="text-[var(--color-text-muted)]"> null</span>
        </span>
      </div>

      {/* Fill bar */}
      <div className="flex-1 flex items-center gap-2 min-w-0">
        <div className="flex-1 h-1.5 rounded-full bg-[var(--color-bg-elevated)] overflow-hidden">
          <div className="h-full rounded-full bg-[var(--color-done)]" style={{ width: `${fillPct}%` }} />
        </div>
        <span className="text-[11px] text-[var(--color-text-muted)] w-7 text-right flex-shrink-0">
          {fillPct}%
        </span>
      </div>

      {/* Chevron */}
      <ChevronDown className={cn(
        'w-3.5 h-3.5 flex-shrink-0 transition-transform duration-200',
        isJsonOpen ? 'rotate-180 text-[var(--color-blue-primary)]' : 'text-[var(--color-text-disabled)]',
      )} />
    </button>
  )
}

// ── Raw-only JSON panel (not-normalized outputs) ───────────────────────────

function RawJsonPanel({ outputId, json }: { outputId: number; json: Record<string, unknown> | null }) {
  const [copied, setCopied] = useState(false)
  const jsonText = json ? JSON.stringify(json, null, 2) : null

  const handleCopy = useCallback(() => {
    if (!jsonText) return
    navigator.clipboard.writeText(jsonText)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [jsonText])

  return (
    <div className="lp-surface mx-3 my-2" style={{ borderRadius: '12px' }}>
      <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--color-border)]">
        <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
          partial_json — output #{outputId}
        </span>
        <button
          onClick={handleCopy}
          disabled={!jsonText}
          className={cn(
            'flex items-center gap-1.5 px-2.5 py-1 rounded text-xs transition-colors',
            copied ? 'text-[var(--color-done)]' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-elevated)]',
          )}
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {jsonText ? (
        <>
          <style>{JSON_HIGHLIGHT_CSS}</style>
          <pre
            className="p-4 text-[11px] leading-5 font-mono text-[var(--color-text-body)] whitespace-pre-wrap break-words overflow-x-auto"
            dangerouslySetInnerHTML={{ __html: highlight(jsonText) }}
          />
        </>
      ) : (
        <p className="px-4 py-6 text-sm text-[var(--color-text-muted)]">Failed to load JSON</p>
      )}
    </div>
  )
}

// ── Normalized diff view (raw left, normalized right) ──────────────────────

// Postgres stores JSONB keys ordered by key length then bytewise, so the
// normalized_json comes back in a different key order than the raw extraction
// JSON (which preserves insertion order). This reorders `target`'s keys to
// follow `template`'s order recursively, so the normalized column lines up
// field-for-field with the raw column. Purely cosmetic — DB is untouched.
//   - keys present in template are emitted first, in template order
//   - keys only in target are appended afterwards (stable)
//   - arrays: each element is reordered against the matching template element
//     (falling back to the first template element, since array items share a
//     shape, e.g. every entry in `variants`)
function reorderToMatch(target: unknown, template: unknown): unknown {
  if (Array.isArray(target)) {
    const tmplArr = Array.isArray(template) ? template : []
    return target.map((item, i) =>
      reorderToMatch(item, tmplArr[i] ?? tmplArr[0]),
    )
  }
  if (target && typeof target === 'object') {
    const tObj = target as Record<string, unknown>
    const tmplObj =
      template && typeof template === 'object' && !Array.isArray(template)
        ? (template as Record<string, unknown>)
        : {}
    const out: Record<string, unknown> = {}
    // 1) template-ordered keys that exist in target
    for (const key of Object.keys(tmplObj)) {
      if (Object.prototype.hasOwnProperty.call(tObj, key)) {
        out[key] = reorderToMatch(tObj[key], tmplObj[key])
      }
    }
    // 2) any target-only keys, in their existing order
    for (const key of Object.keys(tObj)) {
      if (!Object.prototype.hasOwnProperty.call(out, key)) {
        out[key] = reorderToMatch(tObj[key], tmplObj[key])
      }
    }
    return out
  }
  return target
}

// Sentinel wrapping an injected staged value so the line renderer can detect it,
// strip it, and mark that exact line yellow. Uses an ordinary printable token
// (NOT a control char) so that JSON.stringify leaves it byte-for-byte intact —
// control chars like \u0001 get re-escaped by stringify into literal "\u0001"
// text, which would break detection. This token is vanishingly unlikely to
// appear in real extracted data.
const STAGED_PREFIX = '@@STAGED@@'

// Parse a concrete field_path like "displays[0].display_features" or
// "sensors.other_sensors" into navigable tokens (string keys + numeric indices).
function tokenizePath(path: string): (string | number)[] {
  const tokens: (string | number)[] = []
  for (const part of path.split('.')) {
    const m = part.matchAll(/([^[\]]+)|\[(\d+)\]/g)
    for (const seg of m) {
      if (seg[1] !== undefined) tokens.push(seg[1])
      else if (seg[2] !== undefined) tokens.push(parseInt(seg[2], 10))
    }
  }
  return tokens
}

// Inject pending-staged values back into a deep copy of the normalized JSON so
// the admin can see what didn't resolve, in the right position:
//   - ARRAY target  → append each staged string (wrapped in STAGED_PREFIX) to
//     the end of the array (after the resolved FK numbers).
//   - SCALAR target → if the value is null (couldn't resolve), replace it with
//     the staged string (wrapped). Leave non-null values alone.
// Returns a new object; the original is untouched.
function injectStagedValues(
  normalized: Record<string, unknown>,
  staged: StagedMarker[],
): Record<string, unknown> {
  const clone = structuredClone(normalized)

  for (const s of staged) {
    if (!isPendingStaged(s.status)) continue
    const tokens = tokenizePath(s.field_path)
    if (tokens.length === 0) continue

    // Navigate to the parent of the final token.
    let node: any = clone
    let ok = true
    for (let i = 0; i < tokens.length - 1; i++) {
      const t = tokens[i]
      if (node == null || typeof node !== 'object') { ok = false; break }
      node = node[t as any]
    }
    if (!ok || node == null || typeof node !== 'object') continue

    const last = tokens[tokens.length - 1]
    const target = (node as any)[last as any]
    const wrapped = STAGED_PREFIX + s.extracted_value

    if (Array.isArray(target)) {
      // Array FK field → append the staged string after the resolved numbers.
      target.push(wrapped)
    } else if (target === null || target === undefined) {
      // Scalar FK field that didn't resolve → show the original staged string.
      ;(node as any)[last as any] = wrapped
    }
    // If target is a non-null scalar, the value resolved fine — leave it.
  }

  return clone
}

function DiffColumn({
  title, json, copyLabel,
}: {
  title: string; json: Record<string, unknown> | null; copyLabel: string
}) {
  const [copied, setCopied] = useState(false)
  const jsonText = json ? JSON.stringify(json, null, 2) : null
  const handleCopy = useCallback(() => {
    if (!jsonText) return
    navigator.clipboard.writeText(jsonText)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [jsonText])

  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--color-border)]">
        <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">{title}</span>
        <button
          onClick={handleCopy}
          disabled={!jsonText}
          className={cn(
            'flex items-center gap-1.5 px-2.5 py-1 rounded text-xs transition-colors',
            copied ? 'text-[var(--color-done)]' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-elevated)]',
          )}
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : copyLabel}
        </button>
      </div>
      {jsonText ? (
        <pre
          className="p-4 text-[11px] leading-5 font-mono text-[var(--color-text-body)] whitespace-pre-wrap break-words overflow-x-auto"
          dangerouslySetInnerHTML={{ __html: highlight(jsonText) }}
        />
      ) : (
        <p className="px-4 py-6 text-sm text-[var(--color-text-muted)]">No data</p>
      )}
    </div>
  )
}

function NormalizedDiffPanel({
  outputId, onDeleted,
}: {
  outputId: number; onDeleted: () => void
}) {
  const queryClient = useQueryClient()
  const [confirmDelete, setConfirmDelete] = useState(false)

  const { data, isLoading, isError } = useQuery({
    queryKey: ['normalized-output', outputId],
    queryFn:  () => adminApi<NormalizedDiffBundle>(`/extraction/normalized-output/${outputId}`),
  })

  const deleteMut = useMutation({
    mutationFn: () => adminApi(`/extraction/normalized/${outputId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setConfirmDelete(false)
      queryClient.invalidateQueries({ queryKey: ['normalized-output', outputId] })
      queryClient.invalidateQueries({ queryKey: ['run-a-outputs'] })
      onDeleted()
    },
  })

  // Reorder the normalized JSON's keys to follow the raw extraction JSON's order
  // (Postgres JSONB returns keys length-sorted), THEN inject the pending-staged
  // values back into their array/scalar positions so the normalized column has
  // the same line count as the raw column and shows what didn't resolve.
  // Reorder first, then inject, so injected array items land after the
  // reordered resolved items. Frontend-only — the DB/partial_json is untouched.
  const orderedNormalized = useMemo(() => {
    if (!data?.normalized_json) return null
    const reordered = reorderToMatch(
      data.normalized_json,
      data.raw_partial_json,
    ) as Record<string, unknown>
    return injectStagedValues(reordered, data.staged ?? [])
  }, [data?.normalized_json, data?.raw_partial_json, data?.staged])

  if (isLoading) {
    return (
      <div className="lp-surface mx-3 my-2 flex items-center justify-center py-10" style={{ borderRadius: '12px' }}>
        <div className="w-5 h-5 rounded-full border-2 border-[var(--color-blue-primary)] border-t-transparent animate-spin" />
      </div>
    )
  }
  if (isError || !data) {
    return (
      <div className="lp-surface mx-3 my-2 px-4 py-6" style={{ borderRadius: '12px' }}>
        <p className="text-sm text-[var(--color-text-muted)]">Failed to load normalized output.</p>
      </div>
    )
  }

  // Not normalized after all (race / just deleted) → fall back to raw-only.
  if (!data.is_normalized || !data.normalized_json) {
    return <RawJsonPanel outputId={outputId} json={data.raw_partial_json} />
  }

  const deleteErr = deleteMut.error instanceof AdminApiError
    ? (typeof deleteMut.error.detail === 'string'
        ? deleteMut.error.detail
        : (deleteMut.error.detail as any)?.message ?? 'Delete failed')
    : deleteMut.error ? 'Delete failed' : null

  const blocked = deleteMut.error instanceof AdminApiError && deleteMut.error.status === 409

  return (
    <div className="lp-surface mx-3 my-2 overflow-hidden" style={{ borderRadius: '12px' }}>
      <style>{JSON_HIGHLIGHT_CSS}</style>

      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-[var(--color-border)]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
            Diff — output #{outputId}
          </span>
          <span className={cn(
            'inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold leading-none capitalize',
            data.stage === 'committed'  && 'bg-[var(--color-done)]/15 text-[var(--color-done)]',
            data.stage === 'in_review'  && 'bg-[var(--color-partial)]/15 text-[var(--color-partial)]',
            data.stage === 'normalized' && 'bg-[var(--color-blue-primary)]/15 text-[var(--color-blue-primary)]',
            data.stage === 'extracted'  && 'bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)]',
          )}>
            {data.stage.replace('_', ' ')}
          </span>
          {data.pending_staged_count > 0 && (
            <span className="inline-flex items-center gap-1 text-[10px] text-[var(--color-raw)]">
              <span className="w-2 h-2 rounded-full bg-[var(--color-raw)]" />
              {data.pending_staged_count} staged
            </span>
          )}
        </div>

        {/* Delete normalized (inline confirm) */}
        {confirmDelete ? (
          <div className="flex items-center gap-2 flex-shrink-0">
            <span className="text-xs text-[var(--color-text-body)]">Delete normalized result?</span>
            <button
              onClick={() => deleteMut.mutate()}
              disabled={deleteMut.isPending}
              className="px-2.5 py-1 rounded-lg bg-[var(--color-error)] hover:brightness-110 text-white text-xs font-medium transition-all disabled:opacity-50"
            >
              {deleteMut.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Confirm'}
            </button>
            <button
              onClick={() => { setConfirmDelete(false); deleteMut.reset() }}
              className="px-2.5 py-1 rounded-lg bg-[var(--color-bg-elevated)] hover:bg-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] text-xs transition-colors"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setConfirmDelete(true)}
            title="Delete normalized output and allow re-normalising"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs text-[var(--color-text-muted)] hover:text-[var(--color-error)] hover:bg-[var(--color-error)]/10 transition-colors flex-shrink-0"
          >
            <Trash2 className="w-3 h-3" />
            Delete normalized
          </button>
        )}
      </div>

      {/* Delete error / blocked message */}
      {deleteErr && (
        <div className="px-4 py-2 border-b border-[var(--color-border)] bg-[var(--color-error)]/[0.06]">
          <p className="text-xs text-[var(--color-error)]">
            {blocked ? 'Blocked: ' : ''}{deleteErr}
          </p>
        </div>
      )}

      {/* Legend */}
      <div className="px-4 py-1.5 border-b border-[var(--color-border)] flex items-center gap-4">
        <span className="inline-flex items-center gap-1.5 text-[10px] text-[var(--color-text-muted)]">
          <span className="w-2 h-2 rounded-full bg-[var(--color-raw)]" />
          staged value (awaiting review) — shown as original string
        </span>
        <span className="text-[10px] text-[var(--color-text-muted)]">resolved values shown as lookup IDs</span>
      </div>

      {/* Two columns */}
      <div className="flex flex-col lg:flex-row divide-y lg:divide-y-0 lg:divide-x divide-[var(--color-border)]">
        <DiffColumn title="raw extraction" json={data.raw_partial_json} copyLabel="Copy raw" />
        <NormalizedColumn json={orderedNormalized} />
      </div>
    </div>
  )
}

// The normalized column renders the injected normalized JSON. Any value wrapped
// in STAGED_PREFIX (an unresolved value injected by injectStagedValues) is shown
// as a clean quoted string with a yellow marker on that line, so the admin sees
// exactly which values were staged and where — in the same position as the raw
// JSON, giving both columns the same line count.
function NormalizedColumn({
  json,
}: {
  json: Record<string, unknown> | null
}) {
  const [copied, setCopied] = useState(false)

  // For display: full JSON text with the sentinel still embedded (so we can
  // detect staged lines). For copy: the same but with the sentinel stripped,
  // so the admin copies clean JSON.
  const rawText = json ? JSON.stringify(json, null, 2) : null
  const cleanText = rawText ? rawText.split(STAGED_PREFIX).join('') : null

  const handleCopy = useCallback(() => {
    if (!cleanText) return
    navigator.clipboard.writeText(cleanText)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [cleanText])

  // Split into lines; a line is "staged" if it contains the sentinel. Strip the
  // sentinel from the displayed text so the value reads as a normal quoted
  // string, and flag the line for the yellow marker.
  const lines = useMemo(() => {
    if (!rawText) return []
    return rawText.split('\n').map((line) => {
      const staged = line.includes(STAGED_PREFIX)
      const clean = staged ? line.split(STAGED_PREFIX).join('') : line
      return { line: clean, staged }
    })
  }, [rawText])

  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--color-border)]">
        <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">normalized</span>
        <button
          onClick={handleCopy}
          disabled={!cleanText}
          className={cn(
            'flex items-center gap-1.5 px-2.5 py-1 rounded text-xs transition-colors',
            copied ? 'text-[var(--color-done)]' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-elevated)]',
          )}
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy normalized'}
        </button>
      </div>
      {rawText ? (
        <div className="p-4 text-[11px] leading-5 font-mono overflow-x-auto">
          {lines.map(({ line, staged }, idx) => (
            <div key={idx} className="flex items-start gap-2">
              {staged ? (
                <span
                  className="mt-[5px] w-2 h-2 rounded-full bg-[var(--color-raw)] flex-shrink-0"
                  title="Staged (awaiting review) — not resolved"
                />
              ) : (
                <span className="mt-[5px] w-2 h-2 flex-shrink-0" />
              )}
              <span
                className={cn(
                  'whitespace-pre-wrap break-words',
                  staged ? 'text-[var(--color-raw)]' : 'text-[var(--color-text-body)]',
                )}
                dangerouslySetInnerHTML={{
                  __html: staged ? (escapeHtml(line) || '&nbsp;') : (highlight(line) || '&nbsp;'),
                }}
              />
            </div>
          ))}
        </div>
      ) : (
        <p className="px-4 py-6 text-sm text-[var(--color-text-muted)]">No data</p>
      )}
    </div>
  )
}

// Minimal HTML escape for staged lines (rendered in the raw highlight colour
// rather than syntax-highlighted, so the staged string stands out).
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// ── Panel switcher (raw-only vs diff) ──────────────────────────────────────

function OutputDetailPanel({
  o, onDeleted,
}: {
  o: RunAOutput; onDeleted: () => void
}) {
  // Not normalized → just the raw extraction output (current behaviour).
  if (!o.is_normalized) {
    return <RawOnlyFetcher outputId={o.output_id} />
  }
  // Normalized → diff view with staged markers + delete.
  return <NormalizedDiffPanel outputId={o.output_id} onDeleted={onDeleted} />
}

// For not-normalized outputs we still need the raw JSON; reuse the existing
// /extraction/output/{id} endpoint so behaviour is unchanged for them.
function RawOnlyFetcher({ outputId }: { outputId: number }) {
  const { data, isLoading } = useQuery({
    queryKey: ['output-detail', outputId],
    queryFn:  () => adminApi<{ output_id: number; partial_json: Record<string, unknown> }>(
      `/extraction/output/${outputId}`,
    ),
  })
  if (isLoading) {
    return (
      <div className="lp-surface mx-3 my-2 flex items-center justify-center py-10" style={{ borderRadius: '12px' }}>
        <div className="w-5 h-5 rounded-full border-2 border-[var(--color-blue-primary)] border-t-transparent animate-spin" />
      </div>
    )
  }
  return <RawJsonPanel outputId={outputId} json={data?.partial_json ?? null} />
}

// ── Main component ─────────────────────────────────────────────────────────

export function OutputSelector() {
  const { selectedBrand, selectedModel, extractionOutputId, setExtractionOutputId } = useAdminStore()
  const [jsonOpenId, setJsonOpenId] = useState<number | null>(null)

  const enabled = !!selectedBrand && !!selectedModel

  const { data: listData, isLoading: listLoading } = useQuery({
    queryKey: ['run-a-outputs', selectedBrand, selectedModel],
    queryFn:  () => adminApi<RunAOutputsResponse>('/extraction/run-a-outputs', {
      query: { brand: selectedBrand!, model_name: selectedModel! },
    }),
    enabled,
  })
  const outputs = listData?.outputs ?? []

  useEffect(() => {
    if (outputs.length === 0) return
    if (!extractionOutputId) setExtractionOutputId(outputs[0].output_id)
    setJsonOpenId(null)
  }, [outputs.length, selectedBrand, selectedModel]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleRowClick = (outputId: number) => {
    setExtractionOutputId(outputId)
    setJsonOpenId((prev) => (prev === outputId ? null : outputId))
  }

  if (!enabled) return (
    <p className="text-sm text-[var(--color-text-muted)]">Select a phone to see available outputs</p>
  )
  if (listLoading) return (
    <div className="space-y-2">
      {[1, 2].map((i) => <div key={i} className="h-10 rounded-lg bg-[var(--color-bg-elevated)] animate-pulse" />)}
    </div>
  )
  if (outputs.length === 0) return (
    <p className="text-sm text-[var(--color-text-muted)]">No Run A output yet — run extraction first</p>
  )

  return (
    <div className="lp-surface overflow-hidden" style={{ borderRadius: '12px' }}>
      {outputs.map((o, i) => (
        <div key={o.output_id}>
          <OutputRow
            o={o}
            i={i}
            isSelected={extractionOutputId === o.output_id}
            isJsonOpen={jsonOpenId === o.output_id}
            onClick={() => handleRowClick(o.output_id)}
          />
          {jsonOpenId === o.output_id && (
            <OutputDetailPanel
              o={o}
              onDeleted={() => setJsonOpenId(null)}
            />
          )}
        </div>
      ))}
    </div>
  )
}
