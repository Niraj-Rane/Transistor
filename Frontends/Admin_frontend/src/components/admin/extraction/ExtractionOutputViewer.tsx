'use client'

import { useState, useRef, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { StatusDot } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { ChevronDown, ChevronRight, X, Pencil, Check, Loader2 } from 'lucide-react'

// ── Types (mirror the backend GET payloads) ───────────────────────────────────

interface RunAOutput {
  output_id:          number
  extraction_run_id:  number
  url_registry_id:    number
  partial_json:       Record<string, unknown>
  null_field_count:   number
  filled_field_count: number
  run_status:         string | null
  finished_at:        string | null
  schema_version:     string | null
}
interface RunAOutputResponse {
  url_registry_id: number
  output:          RunAOutput | null
}

interface Stage1Candidate {
  candidate_id:    number
  raw_transcript_id: number
  experience_text: string
  sentiment:       string
  evidence_quote:  string
  category:        string
  confidence:      number
}
interface Stage1Group {
  raw_transcript_id: number
  candidate_count:   number
  candidates:        Stage1Candidate[]
}
interface Stage2Experience {
  experience_id:           number
  raw_transcript_id:       number
  category_id:             number
  experience_text:         string
  sentiment:               string
  evidence_quote:          string
  confidence:              number
  source_transcript_count: number
}
interface RunBOutputResponse {
  url_registry_id:      number
  stage1_by_transcript: Stage1Group[]
  stage1_total:         number
  stage2_experiences:   Stage2Experience[]
  stage2_total:         number
}

// ── Selected-run descriptor passed from the page ──────────────────────────────

export interface SelectedRun {
  runId:   string
  runType: 'run_a' | 'run_b' | 'run_all'
}

// ── Sentiment chip colour ─────────────────────────────────────────────────────

function sentimentColor(s: string): string {
  const k = s.toLowerCase()
  if (k === 'positive') return 'text-[var(--color-done)] bg-[var(--color-done)]/10'
  if (k === 'negative') return 'text-[var(--color-error)] bg-[var(--color-error)]/10'
  if (k === 'mixed')    return 'text-[var(--color-partial)] bg-[var(--color-partial)]/10'
  return 'text-[var(--color-text-muted)] bg-[var(--color-bg-elevated)]' // neutral / unknown
}

// A lightweight JSON editor: a textarea with the syntax-error line highlighted
// full-width in red behind the text. No line-number gutter. The overlay is
// scroll-synced to the textarea and the error line auto-scrolls into view.
function JsonEditor({
  value, onChange, errorLine, hasError,
}: {
  value: string
  onChange: (v: string) => void
  errorLine: number | null
  hasError: boolean
}) {
  const taRef      = useRef<HTMLTextAreaElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)

  // Line box height in px. Must match the textarea's computed line height:
  // 11px font * 1.6 line-height = 17.6px. lineHeight is pinned explicitly below
  // (not via a Tailwind class) so this value and the rendered text stay in lockstep.
  const LINE_H = 17.6
  const PAD_Y  = 16 // py-4 = 16px, applied identically to textarea and overlay

  function syncScroll() {
    const top = taRef.current?.scrollTop ?? 0
    if (overlayRef.current) overlayRef.current.scrollTop = top
  }

  // Auto-scroll the error line into view when it changes.
  useEffect(() => {
    if (errorLine == null || !taRef.current) return
    const ta = taRef.current
    const target = (errorLine - 1) * LINE_H
    if (target < ta.scrollTop || target > ta.scrollTop + ta.clientHeight - LINE_H) {
      ta.scrollTop = Math.max(0, target - ta.clientHeight / 2)
      syncScroll()
    }
  }, [errorLine])

  return (
    <div
      className={cn(
        'relative rounded-xl bg-[var(--color-bg-base)] border overflow-hidden',
        hasError ? 'border-[var(--color-error)]/40' : 'border-[var(--color-border)] focus-within:border-[var(--color-blue-primary)]/50',
      )}
      style={{ height: '60vh' }}
    >
      {/* Full-width error-line highlight overlay (behind the textarea text).
          Same top padding + line height + scroll position as the textarea, so
          the band sits exactly over the offending line. */}
      {errorLine != null && (
        <div
          ref={overlayRef}
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{ paddingTop: PAD_Y }}
          aria-hidden
        >
          <div style={{ height: (errorLine - 1) * LINE_H }} />
          <div
            className="bg-[var(--color-error)] border-y border-[var(--color-error)]"
            style={{ height: LINE_H, opacity: 0.55 }}
          />
        </div>
      )}

      {/* Textarea — fills the fixed-height container; line height pinned to LINE_H */}
      <textarea
        ref={taRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={syncScroll}
        spellCheck={false}
        className="panel-scroll-light absolute inset-0 w-full h-full overflow-auto bg-transparent px-4 text-[11px] text-[var(--color-text-body)] font-mono whitespace-pre outline-none resize-none"
        style={{ lineHeight: `${LINE_H}px`, paddingTop: PAD_Y, paddingBottom: PAD_Y }}
      />
    </div>
  )
}

// ── Run A: raw partial_json viewer (with upstream edit) ───────────────────────

// Extracts a 1-based line number from a JSON.parse SyntaxError. V8/Chrome
// messages carry either "at position N" or "at line L column C"; we handle both.
//
// Off-by-one correction: for a MISSING delimiter ("Expected ',' or '}'" /
// "Expected ',' or ']'"), the parser only notices when it reaches the *next*
// token, so it reports the line where the next key/value starts — one (or more,
// across blank lines) below the line that's actually missing the comma. In that
// case we walk back to the previous non-blank line, which is where the comma
// belongs. An EXTRA/unexpected token is already reported on its own line, so we
// leave those untouched.
function errorLineFromParse(message: string, source: string): number | null {
  let line: number | null = null

  const lineMatch = message.match(/at line (\d+)/i)
  if (lineMatch) {
    const n = parseInt(lineMatch[1], 10)
    line = Number.isFinite(n) ? n : null
  } else {
    const posMatch = message.match(/at position (\d+)/i)
    if (posMatch) {
      const pos = parseInt(posMatch[1], 10)
      if (Number.isFinite(pos)) {
        let l = 1
        for (let i = 0; i < pos && i < source.length; i++) {
          if (source[i] === '\n') l++
        }
        line = l
      }
    }
  }

  if (line == null) return null

  // Missing-delimiter case → blame the previous non-blank line.
  const isMissingDelimiter = /expected ['"`],['"`] or ['"`][}\]]['"`]/i.test(message)
  if (isMissingDelimiter) {
    const lines = source.split('\n')
    let target = line - 1 // step back from the reported line
    while (target >= 1 && (lines[target - 1] ?? '').trim() === '') target--
    if (target >= 1) return target
  }

  return line
}

function RunAView({ urlRegistryId }: { urlRegistryId: number }) {
  const queryClient = useQueryClient()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['run-a-output', urlRegistryId],
    queryFn:  () =>
      adminApi<RunAOutputResponse>('/extraction/run-a-output', {
        query: { url_registry_id: urlRegistryId },
      }),
  })

  // Edit-mode state
  const [editing, setEditing] = useState(false)
  const [draft, setDraft]     = useState('')
  const [parseError, setParseError] = useState<string | null>(null)
  const [errorLine, setErrorLine]   = useState<number | null>(null)  // 1-based line of the syntax error

  const output = data?.output

  const saveMut = useMutation({
    mutationFn: (partial_json: Record<string, unknown>) =>
      adminApi(`/extraction/output/${output!.output_id}`, {
        method: 'PUT',
        body:   { partial_json },
      }),
    onSuccess: () => {
      setEditing(false)
      setParseError(null)
      // Refresh this viewer + the OutputSelector list (counts may have changed).
      queryClient.invalidateQueries({ queryKey: ['run-a-output', urlRegistryId] })
      queryClient.invalidateQueries({ queryKey: ['run-a-outputs'] })
    },
  })

  function startEdit() {
    if (!output) return
    setDraft(JSON.stringify(output.partial_json, null, 2))
    setParseError(null)
    setErrorLine(null)
    saveMut.reset()
    setEditing(true)
  }

  function cancelEdit() {
    setEditing(false)
    setParseError(null)
    setErrorLine(null)
    saveMut.reset()
  }

  // Live structural validation as the admin types — blocks save on bad JSON and
  // records the offending line so the editor can highlight it.
  function onDraftChange(v: string) {
    setDraft(v)
    if (!v.trim()) { setParseError('JSON is empty'); setErrorLine(null); return }
    try {
      const parsed = JSON.parse(v)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setParseError('Top level must be a JSON object { … }')
        setErrorLine(null)
      } else {
        setParseError(null)
        setErrorLine(null)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Invalid JSON'
      setParseError(msg)
      setErrorLine(errorLineFromParse(msg, v))
    }
  }

  function handleSave() {
    if (parseError) return
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(draft)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Invalid JSON'
      setParseError(msg)
      setErrorLine(errorLineFromParse(msg, draft))
      return
    }
    saveMut.mutate(parsed)
  }

  if (isLoading) return <ViewerSkeleton />
  if (isError)   return <ViewerError label="Failed to load Run A output" />

  if (!output) {
    return <ViewerEmpty label="No Run A output for this phone yet" />
  }

  // Server-side block (already normalized) or other save error.
  const saveErr = saveMut.error instanceof AdminApiError
    ? (typeof saveMut.error.detail === 'string'
        ? saveMut.error.detail
        : (saveMut.error.detail as any)?.message ?? 'Save failed')
    : saveMut.error ? 'Save failed' : null
  const blocked = saveMut.error instanceof AdminApiError && saveMut.error.status === 409

  return (
    <div className="space-y-3">
      {/* Meta strip + edit controls */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--color-text-muted)] font-mono">
        <span>output_id <span className="text-[var(--color-text-primary)]">{output.output_id}</span></span>
        <span>run <span className="text-[var(--color-text-primary)]">{output.extraction_run_id}</span></span>
        <span className="text-[var(--color-done)]">{output.filled_field_count} filled</span>
        <span className="text-[var(--color-text-muted)]">{output.null_field_count} null</span>
        {output.schema_version && <span>schema {output.schema_version}</span>}

        {!editing ? (
          <button
            onClick={startEdit}
            title="Edit the raw extraction JSON (only allowed before normalization)"
            className="ml-auto flex items-center gap-1.5 px-2.5 py-1 rounded-lg lp-btn-ghost text-xs font-sans"
          >
            <Pencil className="w-3 h-3" />
            Edit
          </button>
        ) : (
          <div className="ml-auto flex items-center gap-2 font-sans">
            <button
              onClick={handleSave}
              disabled={!!parseError || saveMut.isPending}
              className="lp-btn-blue flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {saveMut.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
              Save
            </button>
            <button
              onClick={cancelEdit}
              className="lp-btn-ghost px-2.5 py-1 text-xs"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {/* Validation / server error banners (edit mode) */}
      {editing && parseError && (
        <div className="rounded-lg bg-[var(--color-error)]/[0.08] border border-[var(--color-error)]/20 px-3 py-2">
          <p className="text-[11px] text-[var(--color-error)] font-mono">
            Invalid JSON{errorLine != null ? ` (line ${errorLine})` : ''}: {parseError}
          </p>
        </div>
      )}
      {editing && !parseError && saveErr && (
        <div className="rounded-lg bg-[var(--color-error)]/[0.08] border border-[var(--color-error)]/20 px-3 py-2">
          <p className="text-[11px] text-[var(--color-error)]">
            {blocked ? 'Blocked: ' : ''}{saveErr}
          </p>
        </div>
      )}

      {/* Raw JSON — read-only pre, or editable gutter+textarea */}
      {editing ? (
        <JsonEditor
          value={draft}
          onChange={onDraftChange}
          errorLine={errorLine}
          hasError={!!parseError}
        />
      ) : (
        <pre className="panel-scroll-light max-h-[60vh] overflow-auto rounded-xl bg-[var(--color-bg-base)] border border-[var(--color-border)] p-4 text-[11px] leading-relaxed text-[var(--color-text-body)] font-mono whitespace-pre-wrap break-words">
          {JSON.stringify(output.partial_json, null, 2)}
        </pre>
      )}
    </div>
  )
}

// ── Run B: Stage 1 (left) / Stage 2 (right) split view ────────────────────────

function CandidateCard({ c }: { c: Stage1Candidate }) {
  return (
    <div className="rounded-lg bg-[var(--color-bg-base)] border border-[var(--color-border)] p-2.5 space-y-1.5">
      <div className="flex items-center gap-2">
        <span className={cn('px-1.5 py-0.5 rounded text-[10px] font-medium', sentimentColor(c.sentiment))}>
          {c.sentiment}
        </span>
        <span className="text-[10px] text-[var(--color-text-muted)] font-mono">{c.category}</span>
        <span className="ml-auto text-[10px] text-[var(--color-text-muted)] font-mono">
          {Math.round(c.confidence * 100)}%
        </span>
      </div>
      <p className="text-xs text-[var(--color-text-body)] leading-snug">{c.experience_text}</p>
      {c.evidence_quote && (
        <p className="text-[11px] text-[var(--color-text-muted)] italic border-l-2 border-[var(--lp-line)] pl-2">
          “{c.evidence_quote}”
        </p>
      )}
    </div>
  )
}

function ExperienceCard({ e }: { e: Stage2Experience }) {
  return (
    <div className="rounded-lg bg-[var(--color-bg-base)] border border-[var(--color-border)] p-2.5 space-y-1.5">
      <div className="flex items-center gap-2">
        <span className={cn('px-1.5 py-0.5 rounded text-[10px] font-medium', sentimentColor(e.sentiment))}>
          {e.sentiment}
        </span>
        <span className="text-[10px] text-[var(--color-text-muted)] font-mono">cat {e.category_id}</span>
        <span className="ml-auto text-[10px] text-[var(--color-text-muted)] font-mono">
          {e.source_transcript_count} src · {Math.round(e.confidence * 100)}%
        </span>
      </div>
      <p className="text-xs text-[var(--color-text-body)] leading-snug">{e.experience_text}</p>
      {e.evidence_quote && (
        <p className="text-[11px] text-[var(--color-text-muted)] italic border-l-2 border-[var(--lp-line)] pl-2">
          “{e.evidence_quote}”
        </p>
      )}
    </div>
  )
}

function TranscriptGroup({ group }: { group: Stage1Group }) {
  const [open, setOpen] = useState(true)
  return (
    <div className="rounded-xl border border-[var(--color-border)] overflow-hidden">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center gap-2 px-3 py-2 bg-[var(--color-bg-elevated)] hover:bg-[var(--lp-blue-soft)] transition-colors"
      >
        {open
          ? <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
          : <ChevronRight className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />}
        <span className="text-xs font-medium text-[var(--color-text-body)]">
          Transcript <span className="font-mono text-[var(--color-text-primary)]">{group.raw_transcript_id}</span>
        </span>
        <span className="ml-auto text-[10px] text-[var(--color-text-muted)] font-mono">
          {group.candidate_count} candidates
        </span>
      </button>
      {open && (
        <div className="p-2 space-y-1.5">
          {group.candidates.map((c) => <CandidateCard key={c.candidate_id} c={c} />)}
        </div>
      )}
    </div>
  )
}

function RunBView({ urlRegistryId }: { urlRegistryId: number }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['run-b-output', urlRegistryId],
    queryFn:  () =>
      adminApi<RunBOutputResponse>('/extraction/run-b-output', {
        query: { url_registry_id: urlRegistryId },
      }),
  })

  if (isLoading) return <ViewerSkeleton />
  if (isError)   return <ViewerError label="Failed to load Run B output" />
  if (!data || (data.stage1_total === 0 && data.stage2_total === 0)) {
    return <ViewerEmpty label="No Run B output for this phone yet" />
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* LEFT — Stage 1 raw candidates per transcript */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 px-1">
          <StatusDot color="raw" size="sm" />
          <span className="text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
            Stage 1 · Raw candidates
          </span>
          <span className="ml-auto text-[10px] text-[var(--color-text-muted)] font-mono">
            {data.stage1_total} across {data.stage1_by_transcript.length} transcripts
          </span>
        </div>
        <div className="panel-scroll-light max-h-[60vh] overflow-auto space-y-2 pr-1">
          {data.stage1_by_transcript.length === 0
            ? <ViewerEmpty label="No Stage 1 candidates" small />
            : data.stage1_by_transcript.map((g) => (
                <TranscriptGroup key={g.raw_transcript_id} group={g} />
              ))}
        </div>
      </div>

      {/* RIGHT — Stage 2 final experiences */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 px-1">
          <StatusDot color="done" size="sm" />
          <span className="text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
            Stage 2 · Final experiences
          </span>
          <span className="ml-auto text-[10px] text-[var(--color-text-muted)] font-mono">
            {data.stage2_total} experiences
          </span>
        </div>
        <div className="panel-scroll-light max-h-[60vh] overflow-auto space-y-1.5 pr-1">
          {data.stage2_experiences.length === 0
            ? <ViewerEmpty label="No Stage 2 experiences (Stage 2 may not have run)" small />
            : data.stage2_experiences.map((e) => (
                <ExperienceCard key={e.experience_id} e={e} />
              ))}
        </div>
      </div>
    </div>
  )
}

// ── Shared small states ───────────────────────────────────────────────────────

function ViewerSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="h-10 rounded-lg bg-[var(--color-bg-elevated)] animate-pulse" style={{ opacity: 1 - i * 0.15 }} />
      ))}
    </div>
  )
}
function ViewerError({ label }: { label: string }) {
  return <p className="px-3 py-4 text-sm text-[var(--color-error)]">{label}</p>
}
function ViewerEmpty({ label, small }: { label: string; small?: boolean }) {
  return (
    <p className={cn('px-3 py-4 text-[var(--color-text-muted)]', small ? 'text-xs' : 'text-sm')}>{label}</p>
  )
}

// ── Public component ──────────────────────────────────────────────────────────

interface ExtractionOutputViewerProps {
  urlRegistryId: number
  selected:      SelectedRun
  onClose:       () => void
}

export function ExtractionOutputViewer({
  urlRegistryId, selected, onClose,
}: ExtractionOutputViewerProps) {
  // run_all rows have both A and B; default to showing Run B (richer), with a
  // toggle to flip to Run A. Pure run_a / run_b rows show only their own view.
  const [allTab, setAllTab] = useState<'run_a' | 'run_b'>('run_b')
  const effectiveType =
    selected.runType === 'run_all' ? allTab : selected.runType

  const titleLabel =
    selected.runType === 'run_a' ? 'Run A Output'
      : selected.runType === 'run_b' ? 'Run B Output'
      : 'Run All Output'

  return (
    <div className="lp-surface overflow-hidden">
      {/* Header */}
      <div className="px-5 py-3 flex items-center gap-3 border-b border-[var(--color-border)]">
        <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">
          {titleLabel}
        </span>

        {/* run_all sub-tabs */}
        {selected.runType === 'run_all' && (
          <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--color-bg-elevated)] border border-[var(--color-border)]">
            {(['run_a', 'run_b'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setAllTab(t)}
                className={cn(
                  'px-3 py-1 rounded-md text-[11px] font-medium transition-all',
                  allTab === t
                    ? 'bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-sm'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]',
                )}
              >
                {t === 'run_a' ? 'Run A' : 'Run B'}
              </button>
            ))}
          </div>
        )}

        <button
          onClick={onClose}
          className="ml-auto p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-elevated)] transition-colors"
          aria-label="Close output viewer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="p-5">
        {effectiveType === 'run_a'
          ? <RunAView urlRegistryId={urlRegistryId} />
          : <RunBView urlRegistryId={urlRegistryId} />}
      </div>
    </div>
  )
}
