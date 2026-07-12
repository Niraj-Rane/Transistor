'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { StatusDot } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { Zap, AlertTriangle, XCircle, CheckCircle } from 'lucide-react'

// ── Types ─────────────────────────────────────────────────────────────────────

interface RunAResponse {
  success:           boolean
  output_id:         number
  run_id:            number
  pipeline_run_id:   string
  message:           string
  failed_source_ids: number[]
}
interface RunBResponse {
  success:               boolean
  aggregation_run_id:    number
  pipeline_run_id:       string
  experiences_extracted: number
  transcripts_processed: number
  transcripts_failed:    number
  message:               string
}
interface RunAllResponse {
  run_a:          RunAResponse
  run_b:          RunBResponse
  both_succeeded: boolean
}
interface RunStatusResponse {
  run_id:          string
  run_type:        string
  status:          string
  current_stage:   string | null
  current_step:    string | null
  processed:       number
  total:           number
  failed:          number
  elapsed_seconds: number
  error_summary:   string[]
}
interface ValidationError {
  error:            string
  message:          string
  blocking_reasons: { code: string; message: string }[]
  warnings:         { code: string; message: string }[]
}
interface SiteItem {
  url_id:       number
  site_name:    string
  display_name: string
  status:       string
  badge_color:  string
}
interface VideoItem {
  video_registry_id: number
  yt_video_id:       string
  video_title:       string
  channel_name:      string
  status:            string
}

type RunMode   = 'auto' | 'manual'
type ActiveRun = 'a' | 'b' | 'all' | null

type RunState =
  | { kind: 'idle' }
  | { kind: 'launching' }
  | { kind: 'polling';  pipelineRunId: string; runType: ActiveRun; startedAt: number; pipelineRunIdB?: string }
  | { kind: 'success';  runType: ActiveRun; summary: string; outputId?: number }
  | { kind: 'blocked';  reasons: string[]; warnings: string[] }
  | { kind: 'error';    message: string }

const TERMINAL = new Set(['completed', 'partial', 'failed'])

// ── Poller hook ───────────────────────────────────────────────────────────────

function usePoller(
  pipelineRunId: string | null,
  onTerminal: (status: RunStatusResponse) => void,
) {
  const calledRef = useRef(false)
  const query = useQuery({
    queryKey:        ['run-status', pipelineRunId],
    queryFn:         () => adminApi<RunStatusResponse>(`/extraction/run-status/${pipelineRunId}`),
    enabled:         !!pipelineRunId,
    refetchInterval: (query) => {
      const data = query.state.data
      if (!data) return 1500
      return TERMINAL.has(data.status) ? false : 1500
    },
  })
  useEffect(() => {
    if (!query.data) return
    if (TERMINAL.has(query.data.status) && !calledRef.current) {
      calledRef.current = true
      onTerminal(query.data)
    }
  }, [query.data, onTerminal])
  useEffect(() => { calledRef.current = false }, [pipelineRunId])
  return query.data ?? null
}

// ── Validation block ──────────────────────────────────────────────────────────

function ValidationBlock({ reasons, warnings }: { reasons: string[]; warnings: string[] }) {
  return (
    <div className="space-y-2">
      {reasons.map((r, i) => (
        <div key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-error)]/10 border border-[var(--color-error)]/20">
          <XCircle className="w-3.5 h-3.5 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
          <p className="text-xs text-[var(--color-error)]">{r}</p>
        </div>
      ))}
      {warnings.map((w, i) => (
        <div key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-partial)]/10 border border-[var(--color-partial)]/20">
          <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-partial)] mt-0.5 flex-shrink-0" />
          <p className="text-xs text-[var(--color-partial)]">{w}</p>
        </div>
      ))}
    </div>
  )
}

// ── Run progress ──────────────────────────────────────────────────────────────

function RunProgress({ status, label }: { status: RunStatusResponse; label?: string }) {
  const pct = status.total > 0 ? Math.round((status.processed / status.total) * 100) : null
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <StatusDot color="running" size="sm" />
        {label && (
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
            {label}
          </span>
        )}
        <span className="text-sm text-[var(--color-text-body)]">
          {status.current_step ?? status.current_stage ?? 'Running…'}
        </span>
        <span className="ml-auto text-xs text-[var(--color-text-muted)] tabular-nums">{status.elapsed_seconds}s</span>
      </div>
      {pct !== null && (
        <div className="h-1.5 rounded-full bg-[var(--color-bg-elevated)] overflow-hidden">
          <div
            className="h-full rounded-full bg-[var(--color-blue-primary)] transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  )
}

// A terminal (completed/failed) tracker line, shown for the run that finishes
// first while the other is still in flight during Run All.
function RunProgressTerminal({ status, label }: { status: RunStatusResponse; label?: string }) {
  const ok = status.status === 'completed'
  return (
    <div className="flex items-center gap-2">
      <StatusDot color={ok ? 'done' : status.status === 'partial' ? 'partial' : 'error'} size="sm" />
      {label && (
        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          {label}
        </span>
      )}
      <span className="text-sm text-[var(--color-text-body)] capitalize">{status.status}</span>
      <span className="ml-auto text-xs text-[var(--color-text-muted)] tabular-nums">
        {status.processed}/{status.total} · {status.elapsed_seconds}s
      </span>
    </div>
  )
}

// ── Source toggle chip ────────────────────────────────────────────────────────

function SourceChip({
  label, selected, disabled, onClick,
}: { label: string; selected: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'px-3 py-1.5 rounded-lg text-xs font-medium transition-all border',
        selected
          ? 'bg-[var(--lp-blue-soft)] border-[var(--color-blue-primary)]/50 text-[var(--color-blue-primary)]'
          : 'bg-[var(--color-bg-surface)] border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:border-[#C3CEE0]',
        disabled && 'opacity-40 cursor-not-allowed',
      )}
    >
      {label}
    </button>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

interface RunTriggerPanelProps {
  brand:         string | null
  modelName:     string | null
  urlRegistryId: number | null
  onRunComplete: () => void
  onOutputId:    (id: number) => void
}

export function RunTriggerPanel({
  brand, modelName, urlRegistryId, onRunComplete, onOutputId,
}: RunTriggerPanelProps) {
  const [runState, setRunState] = useState<RunState>({ kind: 'idle' })
  const [mode,     setMode]     = useState<RunMode>('auto')

  // Manual mode selections
  const [selectedSources,     setSelectedSources]     = useState<Set<number>>(new Set())
  const [selectedTranscripts, setSelectedTranscripts] = useState<Set<number>>(new Set())

  // Reset selections when phone changes
  useEffect(() => {
    setSelectedSources(new Set())
    setSelectedTranscripts(new Set())
  }, [brand, modelName])

  // ── Sources / transcripts queries (manual mode) ───────────────────────────
  const sitesQ = useQuery({
    queryKey: ['sites', brand, modelName],
    queryFn:  () => adminApi<{ sites: SiteItem[] }>('/admin/sites', {
      query: { brand: brand!, model: modelName! },
    }),
    enabled: mode === 'manual' && !!brand && !!modelName,
  })
  const videosQ = useQuery({
    queryKey: ['yt-videos-manual', brand, modelName],
    queryFn:  () => adminApi<{ videos: VideoItem[] }>('/admin/youtube/videos', {
      query: { brand: brand!, model: modelName! },
    }),
    enabled: mode === 'manual' && !!brand && !!modelName,
  })

  const scrapedSites  = (sitesQ.data?.sites  ?? []).filter((s) => s.status === 'scraped_raw' || s.status === 'stored_mainDB')
  const fetchedVideos = (videosQ.data?.videos ?? []).filter((v) => v.status === 'fetched_raw')

  // Auto-select all when data first loads
  useEffect(() => {
    if (scrapedSites.length > 0 && selectedSources.size === 0)
      setSelectedSources(new Set(scrapedSites.map((s) => s.url_id)))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrapedSites.length])
  useEffect(() => {
    if (fetchedVideos.length > 0 && selectedTranscripts.size === 0)
      setSelectedTranscripts(new Set(fetchedVideos.map((v) => v.video_registry_id)))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchedVideos.length])

  function toggleSource(id: number) {
    setSelectedSources((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  }
  function toggleTranscript(id: number) {
    setSelectedTranscripts((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  }

  // ── Pollers ────────────────────────────────────────────────────────────────
  // Primary poller. For Run A / Run B this is the only run. For Run All this
  // tracks Run A; Run B is tracked by the secondary poller below so both show
  // progress in parallel (they run concurrently on the backend).
  const pipelineRunId = runState.kind === 'polling' ? runState.pipelineRunId : null
  const pipelineRunIdB =
    runState.kind === 'polling' && runState.runType === 'all'
      ? (runState.pipelineRunIdB ?? null)
      : null

  const liveStatus = usePoller(pipelineRunId, useCallback((terminal: RunStatusResponse) => {
    if (terminal.status === 'failed') {
      // Classify the terminal failure summary so a Gemini/Run A/Run B error reads
      // as a one-glance title (e.g. "gemini-3.1-flash-lite is temporarily overloaded")
      // and lands in the error history. The joined summary is the raw signal.
      const summary = terminal.error_summary.join(' · ') || 'Run failed'
      const parsed = reportError(new Error(summary), '/extraction/run-status', { context: 'Extraction' })
      setRunState({ kind: 'error', message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title })
    } else {
      setRunState((prev) => {
        const runType = prev.kind === 'polling' ? prev.runType : null
        const elapsed = prev.kind === 'polling' ? `${Math.round((Date.now() - prev.startedAt) / 1000)}s` : '—'
        return { kind: 'success', runType, summary: `${terminal.status} · ${terminal.processed}/${terminal.total} items · ${elapsed}` }
      })
    }
    onRunComplete()
  }, [onRunComplete]))

  // Secondary poller — Run B during Run All. It does not drive state
  // transitions (the primary poller owns success/error); it only surfaces
  // Run B's live progress next to Run A. A completed Run B refreshes history.
  const liveStatusB = usePoller(pipelineRunIdB, useCallback(() => {
    onRunComplete()
  }, [onRunComplete]))

  // ── Fire run ──────────────────────────────────────────────────────────────
  async function fireRun(type: ActiveRun) {
    if (!brand || !modelName) return
    setRunState({ kind: 'launching' })

    const body: Record<string, unknown> = {
      auto_resolve:   mode === 'auto',
      brand,
      model_name:     modelName,
      schema_version: 'v2',
    }
    if (mode === 'manual') {
      if (type === 'a' || type === 'all') body.raw_source_ids     = [...selectedSources]
      if (type === 'b' || type === 'all') body.raw_transcript_ids = [...selectedTranscripts]
    }

    try {
      if (type === 'a') {
        const res = await adminApi<RunAResponse>('/extraction/run-a', { method: 'POST', body })
        onOutputId(res.output_id)
        setRunState({ kind: 'polling', pipelineRunId: res.pipeline_run_id, runType: 'a', startedAt: Date.now() })
      } else if (type === 'b') {
        const res = await adminApi<RunBResponse>('/extraction/run-b', { method: 'POST', body })
        setRunState({ kind: 'polling', pipelineRunId: res.pipeline_run_id, runType: 'b', startedAt: Date.now() })
      } else {
        const res = await adminApi<RunAllResponse>('/extraction/run-all', { method: 'POST', body })
        onOutputId(res.run_a.output_id)
        setRunState({
          kind: 'polling',
          pipelineRunId: res.run_a.pipeline_run_id,
          pipelineRunIdB: res.run_b?.pipeline_run_id,
          runType: 'all',
          startedAt: Date.now(),
        })
      }
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 422) {
        // FastAPI wraps HTTPException(detail=...) as { detail: {...} }, so the
        // validation payload is nested one level deeper than err.detail. Older
        // code read err.detail directly and got undefined, rendering a blank
        // "blocked" panel. Unwrap the envelope, tolerating both shapes.
        const raw = err.detail as { detail?: ValidationError } & Partial<ValidationError>
        const detail: Partial<ValidationError> = raw?.detail ?? raw ?? {}
        const reasons  = (detail.blocking_reasons ?? []).map((r) => r.message)
        const warnings = (detail.warnings ?? []).map((w) => w.message)
        // Never render an empty blocked panel — fall back to the top-level
        // message (or a generic line) so the admin always sees why it stopped.
        if (reasons.length === 0 && warnings.length === 0) {
          setRunState({
            kind:    'blocked',
            reasons: [detail.message || 'Pre-extraction validation failed, but no specific reason was returned.'],
            warnings: [],
          })
        } else {
          setRunState({ kind: 'blocked', reasons, warnings })
        }
      } else if (err instanceof AdminApiError && err.status === 429) {
        const parsed = reportError(err, '/extraction/run', { context: 'Extraction' })
        setRunState({ kind: 'error', message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title })
      } else {
        // Classify everything else (Gemini overload/rate-limit with model name,
        // Run A assembly errors, storage failures) and log to history.
        const parsed = reportError(err, '/extraction/run', { context: 'Extraction' })
        setRunState({ kind: 'error', message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title })
      }
    }
  }

  const isRunning = runState.kind === 'launching' || runState.kind === 'polling'
  const canRun    = !!brand && !!modelName && !isRunning

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="w-full lp-surface overflow-hidden">

      {/* Mode toggle + run buttons row */}
      <div className="px-5 py-4 flex flex-wrap items-center gap-4 border-b border-[var(--color-border)]">

        {/* Mode toggle */}
        <div className="flex items-center gap-2.5">
          <span className="text-xs text-[var(--color-text-muted)] font-medium uppercase tracking-wider">Mode</span>
          <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--color-bg-elevated)] border border-[var(--color-border)]">
            {(['auto', 'manual'] as RunMode[]).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                disabled={isRunning}
                className={cn(
                  'px-4 py-1.5 rounded-md text-xs font-medium capitalize transition-all',
                  mode === m
                    ? 'bg-[var(--color-bg-surface)] text-[var(--color-text-primary)] shadow-sm'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]',
                  isRunning && 'cursor-not-allowed opacity-50',
                )}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* Run buttons */}
        <div className="flex items-center gap-2 ml-auto">
          {([
            { type: 'a'   as ActiveRun, label: 'Run A',   primary: false },
            { type: 'b'   as ActiveRun, label: 'Run B',   primary: false },
            { type: 'all' as ActiveRun, label: 'Run All', primary: true  },
          ]).map(({ type, label, primary }) => {
            const isThisRunning = runState.kind === 'polling' && runState.runType === type
            return (
              <button
                key={type}
                onClick={() => fireRun(type)}
                disabled={!canRun}
                className={cn(
                  'flex items-center gap-2 px-5 h-11 text-sm font-semibold transition-all',
                  primary ? 'lp-btn-blue' : 'lp-btn-ghost',
                  isThisRunning && 'cursor-wait',
                )}
              >
                <Zap className="w-3.5 h-3.5 flex-shrink-0" />
                {isThisRunning ? 'Running…' : label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Manual mode — source / transcript selector */}
      {mode === 'manual' && (
        <div className="px-5 py-4 border-b border-[var(--color-border)] space-y-4">

          {/* Sources (Run A / Run All) */}
          <div>
            <p className="text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-2">
              Sources
              <span className="ml-1.5 font-normal normal-case text-[var(--color-text-disabled)]">(used by Run A · Run All)</span>
            </p>
            {sitesQ.isLoading ? (
              <p className="text-xs text-[var(--color-text-muted)]">Loading sources…</p>
            ) : scrapedSites.length === 0 ? (
              <p className="text-xs text-[var(--color-text-muted)]">No scraped sources available</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {scrapedSites.map((s) => (
                  <SourceChip
                    key={s.url_id}
                    label={s.display_name}
                    selected={selectedSources.has(s.url_id)}
                    disabled={isRunning}
                    onClick={() => toggleSource(s.url_id)}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Transcripts (Run B / Run All) */}
          <div>
            <p className="text-[11px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-2">
              Transcripts
              <span className="ml-1.5 font-normal normal-case text-[var(--color-text-disabled)]">(used by Run B · Run All)</span>
            </p>
            {videosQ.isLoading ? (
              <p className="text-xs text-[var(--color-text-muted)]">Loading transcripts…</p>
            ) : fetchedVideos.length === 0 ? (
              <p className="text-xs text-[var(--color-text-muted)]">No fetched transcripts available</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {fetchedVideos.map((v) => (
                  <SourceChip
                    key={v.video_registry_id}
                    label={v.video_title.length > 40 ? v.video_title.slice(0, 40) + '…' : v.video_title}
                    selected={selectedTranscripts.has(v.video_registry_id)}
                    disabled={isRunning}
                    onClick={() => toggleTranscript(v.video_registry_id)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Status area */}
      {runState.kind !== 'idle' && (
        <div className="px-5 py-4">
          {runState.kind === 'launching' && (
            <div className="flex items-center gap-2 text-sm text-[var(--color-text-body)]">
              <StatusDot color="running" size="sm" />
              Launching run…
            </div>
          )}
          {runState.kind === 'polling' && runState.runType === 'all' && (
            <div className="space-y-3">
              {/* Run A tracker */}
              {liveStatus
                ? (TERMINAL.has(liveStatus.status)
                    ? <RunProgressTerminal status={liveStatus} label="Run A" />
                    : <RunProgress status={liveStatus} label="Run A" />)
                : (
                  <div className="flex items-center gap-2 text-sm text-[var(--color-text-body)]">
                    <StatusDot color="running" size="sm" />
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Run A</span>
                    waiting for status…
                  </div>
                )}
              {/* Run B tracker (parallel) */}
              {liveStatusB
                ? (TERMINAL.has(liveStatusB.status)
                    ? <RunProgressTerminal status={liveStatusB} label="Run B" />
                    : <RunProgress status={liveStatusB} label="Run B" />)
                : (
                  <div className="flex items-center gap-2 text-sm text-[var(--color-text-body)]">
                    <StatusDot color="running" size="sm" />
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Run B</span>
                    waiting for status…
                  </div>
                )}
            </div>
          )}
          {runState.kind === 'polling' && runState.runType !== 'all' && liveStatus && <RunProgress status={liveStatus} />}
          {runState.kind === 'polling' && runState.runType !== 'all' && !liveStatus && (
            <div className="flex items-center gap-2 text-sm text-[var(--color-text-body)]">
              <StatusDot color="running" size="sm" />
              Run started · waiting for status…
            </div>
          )}
          {runState.kind === 'success' && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-done)]/10 border border-[var(--color-done)]/25">
              <CheckCircle className="w-3.5 h-3.5 text-[var(--color-done)] mt-0.5 flex-shrink-0" />
              <p className="text-xs text-[var(--color-done)] font-medium">{runState.summary}</p>
            </div>
          )}
          {runState.kind === 'blocked' && (
            <ValidationBlock reasons={runState.reasons} warnings={runState.warnings} />
          )}
          {runState.kind === 'error' && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-[var(--color-error)]/10 border border-[var(--color-error)]/20">
              <XCircle className="w-3.5 h-3.5 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
              <p className="text-xs text-[var(--color-error)]">{runState.message}</p>
            </div>
          )}
        </div>
      )}

    </div>
  )
}
