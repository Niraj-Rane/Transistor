'use client'

import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'next/navigation'
import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { ErrorPanel } from '@/components/admin/shared/ErrorPanel'
import { useToast } from '@/components/admin/shared/Toast'
import { cn } from '@/lib/utils'
import {
  Search, Sparkles, FileText, Loader2, CheckCircle2, Clock,
  AlertTriangle, RefreshCw, Hash, Layers, Scissors, Zap, Brain,
} from 'lucide-react'
import type {
  EmbeddingPhonesResponse,
  EmbeddingPhoneListItem,
  EmbeddingPreview,
  EmbeddingStatusResponse,
  EnqueueResponse,
} from '@/types/embedding'

// ── Small metric pill ────────────────────────────────────────────────────────
function Metric({ icon, label, value }: { icon: React.ReactNode; label: string; value: string | number }) {
  return (
    <div className="flex items-center gap-2 px-3 py-2 rounded-lg lp-surface">
      <span className="text-[var(--color-text-muted)]">{icon}</span>
      <div className="flex flex-col leading-tight">
        <span className="text-[10px] uppercase tracking-wider text-[var(--color-text-disabled)]">{label}</span>
        <span className="text-sm font-mono text-[var(--color-text-body)] tabular-nums">{value}</span>
      </div>
    </div>
  )
}

export function EmbeddingConsole() {
  const toast        = useToast()
  const queryClient  = useQueryClient()
  const searchParams = useSearchParams()
  const initialModel = searchParams.get('model_id')

  const [search,        setSearch]        = useState('')
  const [activeModelId, setActiveModelId] = useState<number | null>(
    initialModel ? parseInt(initialModel, 10) : null,
  )
  const [embedding,     setEmbedding]     = useState(false)
  const [reinferring,   setReinferring]   = useState(false)
  const [confirmReembed, setConfirmReembed] = useState(false)

  // ── Phone list ─────────────────────────────────────────────────────────────
  const { data: phonesData, isLoading: phonesLoading } = useQuery({
    queryKey: ['embedding-phones'],
    queryFn:  () => adminApi<EmbeddingPhonesResponse>('/admin/embeddings/phones', {
      query: { limit: 300 },
    }),
  })

  const phones = phonesData?.phones ?? []
  const filteredPhones = useMemo(() => {
    if (!search.trim()) return phones
    const n = search.trim().toLowerCase()
    return phones.filter((p) => `${p.brand} ${p.model_name}`.toLowerCase().includes(n))
  }, [phones, search])

  // ── Preview for the active phone ─────────────────────────────────────────────
  const {
    data: preview, isLoading: previewLoading, error: previewError, refetch: refetchPreview,
  } = useQuery({
    queryKey: ['embedding-preview', activeModelId],
    queryFn:  () => adminApi<EmbeddingPreview>(`/admin/embeddings/preview/${activeModelId}`),
    enabled:  activeModelId !== null,
  })

  // ── Live progress (in-memory, zero DB cost) ─────────────────────────────────
  // While an embed runs, poll the lightweight /progress endpoint every 2s. It
  // reads an in-RAM dict on the server (no DB hit), mirroring the YouTube
  // tracker. When current_step returns to null after having shown a step, the
  // embed has finished: we do ONE /status fetch for the persisted result and
  // stop polling.
  const [liveStep,  setLiveStep]  = useState<string | null>(null)
  const [polling,   setPolling]   = useState(false)

  const { data: progress } = useQuery({
    queryKey: ['embedding-progress', activeModelId],
    queryFn:  () => adminApi<{ model_id: number; current_step: string | null }>(
      `/admin/embeddings/progress/${activeModelId}`,
    ),
    enabled:  activeModelId !== null && polling,
    refetchInterval: polling ? 2000 : false,
  })

  // ── Status for the active phone (last run, queue) ─────────────────────────────
  // Fetched once on phone select and again once when an embed finishes. NOT
  // polled continuously — the cheap /progress endpoint drives live updates.
  const { data: status, refetch: refetchStatus } = useQuery({
    queryKey: ['embedding-status', activeModelId],
    queryFn:  () => adminApi<EmbeddingStatusResponse>(`/admin/embeddings/status/${activeModelId}`),
    enabled:  activeModelId !== null,
  })

  // Drive the progress lifecycle off the polled current_step.
  const currentStep = progress?.current_step ?? null
  useEffect(() => {
    if (!polling) return
    if (currentStep) {
      // Embed in flight — remember the latest step for display.
      setLiveStep(currentStep)
    } else if (liveStep !== null) {
      // Step cleared after having been set — embed finished. Read the persisted
      // result once, refresh the badge/tick, and stop polling.
      setPolling(false)
      setLiveStep(null)
      refetchStatus()
      queryClient.invalidateQueries({ queryKey: ['embedding-phones'] })
      refetchPreview()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStep, polling])

  function selectPhone(modelId: number) {
    setActiveModelId(modelId)
    setConfirmReembed(false)
    // Reset live-progress state so a poll from a previous phone can't leak in.
    setPolling(false)
    setLiveStep(null)
    const url = new URL(window.location.href)
    url.searchParams.set('model_id', String(modelId))
    window.history.replaceState({}, '', url.toString())
  }

  // ── Trigger the embed ─────────────────────────────────────────
  async function handleReinfer() {
    if (activeModelId === null) return
    setReinferring(true)
    try {
      // POST /admin/inference/run-batch with the single model_id. Returns a
      // per-phone result array; on success the phone's row has
      // status='ok' and rules_evaluated/rules_written counts. The actual
      // Run C work re-upserts all rules via ON CONFLICT (model_id, rule_key)
      // so this is safe to invoke repeatedly.
      type RunBatchPhoneResult = {
        model_id:        number
        status:          string  // 'ok' | 'partial_failure' | 'error' | 'skipped'
        rules_evaluated?: number
        rules_written?:   number
        rules_skipped?:   number
        errors?:          string[]
        reason?:          string
        detail?:          string
      }
      type RunBatchResponse = {
        processed: number
        succeeded: number
        failed:    number
        skipped:   number
        results:   RunBatchPhoneResult[]
      }

      const resp = await adminApi<RunBatchResponse>('/admin/inference/run-batch', {
        method: 'POST',
        body:   { model_ids: [activeModelId] },
      })

      const phoneResult = resp.results?.[0]
      if (!phoneResult) {
        toast.error('Re-run returned no result')
        return
      }

      if (phoneResult.status === 'ok') {
        toast.success(
          `Inference re-run complete — ${phoneResult.rules_written ?? 0} rules written`,
        )
      } else if (phoneResult.status === 'partial_failure') {
        toast.warning(
          `Re-run finished with errors: ${phoneResult.errors?.length ?? 0} failures, ` +
          `${phoneResult.rules_written ?? 0} rules written`,
        )
      } else if (phoneResult.status === 'skipped') {
        toast.warning(`Re-run skipped: ${phoneResult.reason ?? 'unknown reason'}`)
      } else {
        toast.error(`Re-run failed: ${phoneResult.detail ?? 'unknown error'}`)
      }

      // The document depends on inference_entries (Run C). Re-fetch the
      // preview + status so the new run counts and any updated content show.
      setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ['embedding-status', activeModelId] })
        refetchPreview()
      }, 600)
    } catch (err) {
      // Run C re-inference failure (deterministic pipeline / DB). Classify and
      // surface persistently instead of a vanishing toast.
      reportError(err, '/admin/inference/run-batch', { context: 'Embedding' })
    } finally {
      setReinferring(false)
    }
  }

  // ── Trigger the embed ─────────────────────────────────────────────────────────
  async function handleEmbed() {
    if (activeModelId === null || !preview) return

    // If re-embedding an unchanged document, require an explicit confirm —
    // the backend will short-circuit as 'skipped_unchanged' anyway, but make
    // it a deliberate choice so the admin knows nothing will change.
    if (preview.is_unchanged && !confirmReembed) {
      setConfirmReembed(true)
      return
    }

    setEmbedding(true)
    try {
      const resp = await adminApi<EnqueueResponse>('/admin/embeddings/enqueue', {
        method: 'POST',
        body: { model_id: activeModelId, reason: 'manual' },
      })
      toast.success(resp.message || 'Embedding triggered')
      setConfirmReembed(false)
      // Start the lightweight progress poll. Seed liveStep so that even a very
      // fast embed (which may finish before the first /progress poll) still
      // triggers the finish path when current_step reads back null.
      setLiveStep('Starting')
      setPolling(true)
      queryClient.invalidateQueries({ queryKey: ['embedding-progress', activeModelId] })

      // Safety-net refresh, independent of the /progress poll transition.
      // A fast first_embed (assemble + embed + write in ~10s) can finish
      // BEFORE the first 2s /progress poll observes a non-null step, so the
      // poll reads null→null, the finish branch never fires, and the
      // preview/status badges stay stale ("Not yet embedded" despite a
      // committed vector). This timed refetch guarantees the UI reconciles
      // with the DB even when the progress poll misses the transition. It is
      // idempotent with the poll-driven refresh — whichever lands first wins,
      // the other is a cheap no-op. Poll every 1.5s up to ~15s until the
      // preview reports the phone as embedded, then stop.
      const startedAt = Date.now()
      const settleTimer = setInterval(async () => {
        const res = await refetchPreview()
        const embedded = res.data?.already_embedded === true
        if (embedded || Date.now() - startedAt > 15000) {
          clearInterval(settleTimer)
          setPolling(false)
          setLiveStep(null)
          refetchStatus()
          queryClient.invalidateQueries({ queryKey: ['embedding-phones'] })
        }
      }, 1500)
    } catch (err) {
      // Embedding enqueue failure. Note: the embed itself runs fire-and-forget
      // and its failures land in the embedding_runs audit row (surfaced via
      // lastRun.error_message below); this catch covers the enqueue call.
      reportError(err, '/admin/embeddings/enqueue', { context: 'Embedding' })
    } finally {
      setEmbedding(false)
    }
  }

  const lastRun = status?.last_run
  const activeQueue = status?.active_queue_job

  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 pt-[7vh] pb-10 min-h-[calc(100vh-3rem)]">

      {/* Title block */}
      <header className="text-center mb-8">
        <span className="lp-warm-chip">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
          Stage&nbsp;4 · Semantic embedding
        </span>
        <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
          Embedding
        </h1>
        <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-xl mx-auto" style={{ textWrap: 'pretty' }}>
          Review the document that will be embedded for a committed phone, then trigger the embed manually.
        </p>
      </header>

      {/* Persistent, classified errors (re-inference + embed enqueue). */}
      <div className="max-w-3xl mx-auto mb-4">
        <ErrorPanel filterContext="Embedding" />
      </div>

      <div className="flex gap-5 items-start">

        {/* ── Phone picker ────────────────────────────────────────────────── */}
        <div className="w-80 flex-shrink-0 flex flex-col gap-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-text-disabled)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search committed phones…"
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-[var(--color-bg-base)] border border-[var(--color-border)] text-sm text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors"
            />
          </div>

          <div className="flex flex-col gap-1.5 max-h-[calc(100vh-12rem)] overflow-y-auto panel-scroll-light pr-1">
            {phonesLoading ? (
              <div className="flex items-center gap-2 py-8 justify-center text-[var(--color-text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span className="text-sm">Loading phones…</span>
              </div>
            ) : filteredPhones.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-12 text-[var(--color-text-muted)]">
                <FileText className="w-8 h-8 opacity-25" />
                <p className="text-sm">{search ? 'No phones match' : 'No committed phones yet'}</p>
              </div>
            ) : (
              filteredPhones.map((p: EmbeddingPhoneListItem) => {
                const isActive = activeModelId === p.model_id
                return (
                  <button
                    key={p.model_id}
                    onClick={() => selectPhone(p.model_id)}
                    className={cn(
                      'flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left transition-colors border',
                      isActive
                        ? 'bg-[var(--color-blue-primary)]/10 border-[var(--color-blue-primary)]/30'
                        : 'lp-surface border-transparent hover:bg-[var(--lp-accent-soft)]',
                    )}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="text-sm text-[var(--color-text-body)] truncate">{p.model_name}</div>
                      <div className="text-[11px] text-[var(--color-text-muted)] truncate">{p.brand}</div>
                    </div>
                    {p.embedded ? (
                      <span title="Already embedded" className="flex-shrink-0">
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-done)]" />
                      </span>
                    ) : (
                      <span title="Not embedded yet" className="flex-shrink-0">
                        <Clock className="w-3.5 h-3.5 text-[var(--color-text-disabled)]" />
                      </span>
                    )}
                  </button>
                )
              })
            )}
          </div>
        </div>

        {/* ── Document preview + actions ───────────────────────────────────── */}
        <div className="flex-1 min-w-0">
          {activeModelId === null ? (
            <div className="lp-surface flex flex-col items-center justify-center gap-3 py-32 text-[var(--color-text-muted)]">
              <Sparkles className="w-10 h-10 opacity-25" />
              <p className="text-sm">Select a phone to preview its embedding document</p>
            </div>
          ) : previewLoading ? (
            <div className="lp-surface flex items-center justify-center gap-2 py-32 text-[var(--color-text-muted)]">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-sm">Assembling document…</span>
            </div>
          ) : previewError ? (
            <div className="lp-surface px-5 py-5">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-medium text-[var(--color-error)]">Could not assemble document</p>
                  <p className="text-xs text-[var(--color-text-muted)] mt-1">
                    {previewError instanceof Error ? previewError.message : 'Unknown error'}
                  </p>
                </div>
              </div>
            </div>
          ) : preview ? (
            <div className="flex flex-col gap-4">

              {/* Header row */}
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-semibold text-[var(--color-text-primary)]">
                    {preview.phone || `model_id ${preview.model_id}`}
                  </h2>
                  <div className="flex items-center gap-2 mt-1">
                    {preview.already_embedded ? (
                      preview.is_unchanged ? (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--color-done)]/15 text-[var(--color-done)]">
                          Embedded — up to date
                        </span>
                      ) : (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--color-partial)]/15 text-[var(--color-partial)]">
                          Embedded — document changed
                        </span>
                      )
                    ) : (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--color-blue-primary)]/15 text-[var(--color-blue-primary)]">
                        Not yet embedded
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-shrink-0">
                  <button
                    onClick={() => refetchPreview()}
                    title="Re-assemble document"
                    className="flex items-center justify-center w-9 h-9 rounded-lg lp-surface text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] transition-colors"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>

                  <button
                    onClick={handleReinfer}
                    disabled={reinferring}
                    title="Re-run Run C deterministic inference for this phone"
                    className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all disabled:opacity-50 bg-[var(--color-partial)]/15 text-[var(--color-partial)] border border-[var(--color-partial)]/30 hover:bg-[var(--color-partial)]/25"
                  >
                    {reinferring
                      ? <Loader2 className="w-4 h-4 animate-spin" />
                      : <Brain className="w-4 h-4" />}
                    Re-run Inference
                  </button>

                  <button
                    onClick={handleEmbed}
                    disabled={embedding}
                    className={cn(
                      'flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all disabled:opacity-50',
                      confirmReembed
                        ? 'bg-[var(--color-partial)]/15 text-[var(--color-partial)] border border-[var(--color-partial)]/30 hover:bg-[var(--color-partial)]/25'
                        : 'bg-[var(--color-blue-primary)]/15 text-[var(--color-blue-primary)] border border-[var(--color-blue-primary)]/30 hover:bg-[var(--color-blue-primary)]/25',
                    )}
                  >
                    {embedding
                      ? <Loader2 className="w-4 h-4 animate-spin" />
                      : <Zap className="w-4 h-4" />}
                    {confirmReembed
                      ? 'Document unchanged — embed anyway?'
                      : preview.already_embedded ? 'Re-embed' : 'Embed now'}
                  </button>
                </div>
              </div>

              {/* Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                <Metric icon={<Zap className="w-4 h-4" />}      label="Tokens (est)"  value={preview.token_estimate.toLocaleString()} />
                <Metric icon={<FileText className="w-4 h-4" />} label="Characters"    value={preview.char_length.toLocaleString()} />
                <Metric icon={<Layers className="w-4 h-4" />}   label="Run B entries" value={preview.run_b_count} />
                <Metric icon={<Layers className="w-4 h-4" />}   label="Run C entries" value={preview.run_c_count} />
                <Metric icon={<Scissors className="w-4 h-4" />} label="Trimmed"       value={preview.trimmed_count} />
              </div>

              {/* Hash line */}
              <div className="flex items-center gap-2 text-[11px] text-[var(--color-text-muted)] font-mono">
                <Hash className="w-3 h-3 flex-shrink-0" />
                <span className="truncate">{preview.document_hash}</span>
                {preview.is_unchanged && (
                  <span className="text-[var(--color-done)] flex-shrink-0">= stored (re-embed will skip)</span>
                )}
              </div>

              {/* The document */}
              <div className="lp-surface px-5 py-4">
                <div className="flex items-center gap-2 mb-3 text-[var(--color-text-muted)]">
                  <FileText className="w-3.5 h-3.5" />
                  <span className="text-[10px] uppercase tracking-wider">Document to be embedded</span>
                </div>
                <pre className="text-xs leading-relaxed text-[var(--color-text-body)] whitespace-pre-wrap font-mono max-h-[calc(100vh-26rem)] overflow-y-auto panel-scroll-light">
                  {preview.document}
                </pre>
              </div>

              {/* Last run / queue status */}
              {(liveStep || lastRun || activeQueue) && (
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--color-text-muted)]">
                  {liveStep && (
                    <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full lp-surface">
                      <Loader2 className="w-3 h-3 animate-spin text-[var(--color-blue-primary)]" />
                      {liveStep}…
                    </span>
                  )}
                  {!liveStep && activeQueue && (
                    <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full lp-surface">
                      <Clock className="w-3 h-3 text-[var(--color-partial)]" />
                      Queued ({activeQueue.status}) — {activeQueue.reason}
                    </span>
                  )}
                  {!liveStep && lastRun && (
                    (() => {
                      // A 'completed' last-run whose vector no longer exists
                      // (phone is not currently embedded) is a stale audit
                      // record — e.g. the row was deleted for a model migration
                      // or manual reset. Showing it as a plain "completed" pill
                      // contradicts the "Not yet embedded" badge above. Mark it
                      // as superseded so the two never disagree.
                      const isStaleCompleted =
                        lastRun.status === 'completed' && !preview.already_embedded
                      return (
                        <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full lp-surface">
                          {isStaleCompleted
                            ? <Clock className="w-3 h-3 text-[var(--color-text-disabled)]" />
                            : lastRun.status === 'completed'
                              ? <CheckCircle2 className="w-3 h-3 text-[var(--color-done)]" />
                              : lastRun.status === 'failed'
                                ? <AlertTriangle className="w-3 h-3 text-[var(--color-error)]" />
                                : <Clock className="w-3 h-3 text-[var(--color-text-disabled)]" />}
                          {isStaleCompleted
                            ? <>Previous embed superseded {lastRun.triggered_by ? `(${lastRun.triggered_by})` : ''} — re-embed needed</>
                            : <>Last run: {lastRun.status} {lastRun.triggered_by ? `(${lastRun.triggered_by})` : ''}</>}
                        </span>
                      )
                    })()
                  )}
                  {!liveStep && lastRun?.error_message && (
                    <span className="text-[var(--color-error)]">{lastRun.error_message}</span>
                  )}
                </div>
              )}

            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
