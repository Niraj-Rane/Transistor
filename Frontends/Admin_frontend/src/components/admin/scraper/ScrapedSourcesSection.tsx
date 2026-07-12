'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { cn } from '@/lib/utils'
import {
  Eye, FileText, Image as ImageIcon, Loader2, FileX2,
  AlertTriangle, ExternalLink, CheckCircle, XCircle, Trash2, X,
} from 'lucide-react'

// ── Types ─────────────────────────────────────────────────────────────────────

interface ScrapedSource {
  raw_id:          number | null
  url_registry_id: number
  site_name:       string
  display_name:    string
  status:          string
  scraped:         boolean
  scraped_at:      string | null
  file_size_bytes: number | null
}
interface ScrapedSourcesResponse { sources: ScrapedSource[] }

interface SourceFileResponse {
  signed_url:             string
  path:                   string
  screenshot_before_url?: string | null
  screenshot_after_url?:  string | null
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDateTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

// ── Props ─────────────────────────────────────────────────────────────────────

interface ScrapedSourcesSectionProps {
  brand:     string
  model:     string
  /** Bumping this key refetches the list (e.g. after a successful scrape). */
  refreshKey?: number
}

// ── Section: list + shared viewer ─────────────────────────────────────────────

export function ScrapedSourcesSection({ brand, model, refreshKey = 0 }: ScrapedSourcesSectionProps) {
  const queryClient = useQueryClient()
  const [activeRawId, setActiveRawId] = useState<number | null>(null)
  // raw_id pending a delete-confirm, and the one currently deleting.
  const [confirmRawId, setConfirmRawId] = useState<number | null>(null)
  const [deletingRawId, setDeletingRawId] = useState<number | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const { data, isLoading, isError } = useQuery({
    queryKey: ['scraped-sources', brand, model],
    queryFn:  () => adminApi<ScrapedSourcesResponse>('/admin/scraped-sources', {
      query: { brand, model },
    }),
    enabled: !!brand && !!model,
    // Keep showing the previous rows while a background refetch runs, so a
    // refresh (e.g. after a scrape completes) reconciles rows in place instead
    // of unmounting the whole section into a loading spinner.
    placeholderData: (prev) => prev,
  })

  // A refreshKey bump means "refetch now" — do it via invalidate (background
  // refetch, no loading flash) rather than by changing the queryKey (which would
  // throw away cached rows and remount the section).
  useEffect(() => {
    if (refreshKey > 0) {
      queryClient.invalidateQueries({ queryKey: ['scraped-sources', brand, model] })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  const sources = data?.sources ?? []

  // Reset transient UI whenever the phone changes.
  useEffect(() => {
    setActiveRawId(null)
    setConfirmRawId(null)
    setDeletingRawId(null)
    setDeleteError(null)
  }, [brand, model])

  async function handleDelete(rawId: number) {
    setConfirmRawId(null)
    setDeletingRawId(rawId)
    setDeleteError(null)
    try {
      await adminApi(`/admin/scraped-source/${rawId}`, { method: 'DELETE' })
      // Close the viewer if it was showing the deleted source.
      setActiveRawId((cur) => (cur === rawId ? null : cur))
      // Refetch the list + the dropdown statuses (status is now not_scraped).
      queryClient.invalidateQueries({ queryKey: ['scraped-sources', brand, model] })
      queryClient.invalidateQueries({ queryKey: ['scraper-sites', brand, model] })
      queryClient.invalidateQueries({ queryKey: ['scraper-models', brand] })
    } catch (err) {
      const msg = err instanceof AdminApiError
        ? (typeof err.detail === 'string' ? err.detail : `HTTP ${err.status}`)
        : 'Delete failed'
      setDeleteError(`Failed to delete: ${msg}`)
    } finally {
      setDeletingRawId(null)
    }
  }

  if (isLoading) {
    return (
      <div className="lp-scene lp-surface p-6 flex items-center justify-center gap-2 max-w-3xl mx-auto">
        <Loader2 className="w-4 h-4 text-[var(--color-text-muted)] animate-spin" />
        <span className="text-sm text-[var(--color-text-muted)]">Loading scraped sources…</span>
      </div>
    )
  }

  if (isError) {
    return (
      <div className="lp-scene lp-surface p-6 flex items-center gap-2 max-w-3xl mx-auto">
        <AlertTriangle className="w-4 h-4 text-[var(--color-error)]" />
        <span className="text-sm text-[var(--color-error)]">Failed to load scraped sources.</span>
      </div>
    )
  }

  if (sources.length === 0) {
    return (
      <div className="lp-scene lp-surface p-6 flex items-center justify-center max-w-3xl mx-auto">
        <span className="text-sm text-[var(--color-text-muted)]">
          No registered source sites for {model}.
        </span>
      </div>
    )
  }

  return (
    <div className="lp-scene space-y-4">

      {/* ── List ── (constrained to dropdown width, centered) */}
      <div className="lp-surface overflow-hidden max-w-3xl mx-auto">
        {/* Header */}
        <div className="grid grid-cols-[1fr_200px_70px_44px] gap-3 px-5 py-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
          <span>Site Name</span>
          <span>Date and Time</span>
          <span className="text-right">Status</span>
          <span className="sr-only">Delete</span>
        </div>

        {/* Inline delete error */}
        {deleteError && (
          <div className="flex items-center gap-2 px-5 py-2 border-b border-[var(--color-border)]">
            <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-error)] flex-shrink-0" />
            <span className="text-xs text-[var(--color-error)]">{deleteError}</span>
          </div>
        )}

        {/* Rows */}
        <div className="p-1.5">
          {sources.map((src) => {
            const scraped    = src.scraped
            const isActive   = scraped && activeRawId === src.raw_id
            // Guard against null raw_id: unscraped rows have raw_id === null, and
            // confirmRawId/deletingRawId default to null, so an unguarded
            // `=== src.raw_id` would make null === null true and wrongly mark every
            // unscraped row as confirming/deleting (the stuck spinner bug).
            const isConfirm  = src.raw_id != null && confirmRawId === src.raw_id
            const isDeleting = src.raw_id != null && deletingRawId === src.raw_id
            return (
              <div
                key={src.url_registry_id}
                role={scraped ? 'button' : undefined}
                tabIndex={scraped ? 0 : undefined}
                onClick={() => {
                  if (scraped && !isDeleting && src.raw_id != null) {
                    setActiveRawId(isActive ? null : src.raw_id)
                  }
                }}
                onKeyDown={(e) => {
                  if (scraped && !isDeleting && src.raw_id != null &&
                      (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault()
                    setActiveRawId(isActive ? null : src.raw_id)
                  }
                }}
                className={cn(
                  'w-full text-left rounded-lg transition-all duration-150',
                  'grid grid-cols-[1fr_200px_70px_44px] gap-3 px-3.5 py-2.5 items-center',
                  scraped ? 'cursor-pointer' : 'cursor-default',
                  isActive
                    ? 'bg-[var(--lp-blue-soft)] text-[var(--color-text-primary)] ring-1 ring-[var(--color-blue-primary)]/30'
                    : scraped
                      ? 'text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]'
                      : 'text-[var(--color-text-disabled)]',
                  isDeleting && 'opacity-40 pointer-events-none',
                )}
              >
                {/* Site name + preview icon */}
                <span className="flex items-center gap-2 min-w-0">
                  <Eye className={cn(
                    'w-3.5 h-3.5 flex-shrink-0 transition-colors',
                    isActive ? 'text-[var(--color-blue-primary)]'
                      : scraped ? 'text-[var(--color-text-muted)]' : 'text-[var(--color-text-disabled)]',
                  )} />
                  <span className={cn('truncate text-sm', !scraped && 'text-[var(--color-text-disabled)]')}>
                    {src.display_name}
                  </span>
                </span>

                {/* Date and time — em-dash when not scraped */}
                <span className="text-xs text-[var(--color-text-muted)] tabular-nums">
                  {scraped ? formatDateTime(src.scraped_at) : '—'}
                </span>

                {/* Status — green check when scraped, red cross when not */}
                <span className="flex items-center justify-end">
                  {isDeleting
                    ? <Loader2 className="w-4 h-4 text-[var(--color-text-muted)] animate-spin" />
                    : scraped
                      ? <CheckCircle className="w-4 h-4 text-[var(--color-done)]" />
                      : <XCircle className="w-4 h-4 text-[var(--color-error)]" />}
                </span>

                {/* Delete — only for scraped rows (nothing to delete otherwise) */}
                <span
                  className="flex items-center justify-end"
                  onClick={(e) => e.stopPropagation()}
                >
                  {!scraped ? null : isConfirm ? (
                    <span className="flex items-center gap-1">
                      <button
                        onClick={() => src.raw_id != null && handleDelete(src.raw_id)}
                        title="Confirm delete"
                        className="w-6 h-6 rounded-md bg-[var(--color-error)]/80 hover:bg-[var(--color-error)] flex items-center justify-center text-white transition-colors"
                      >
                        <CheckCircle className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => setConfirmRawId(null)}
                        title="Cancel"
                        className="w-6 h-6 rounded-md bg-[var(--color-bg-elevated)] hover:bg-[var(--color-border)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  ) : (
                    <button
                      onClick={() => { setConfirmRawId(src.raw_id); setDeleteError(null) }}
                      disabled={isDeleting}
                      title="Delete files and reset status"
                      className="w-7 h-7 rounded-md flex items-center justify-center text-[var(--color-text-disabled)] hover:text-[var(--color-error)] hover:bg-[var(--color-error)]/10 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      </div>

      {/* ── Shared viewer (updates on row click) ── */}
      {activeRawId != null && (
        <div className="lp-surface overflow-hidden" style={{ height: '560px' }}>
          <ScrapedSourceViewer rawId={activeRawId} />
        </div>
      )}
    </div>
  )
}

// ── Two-pane viewer: markdown left, screenshots right (Before/After toggle) ────

type ShotMode = 'before' | 'after'

function ScrapedSourceViewer({ rawId }: { rawId: number }) {
  const [shotMode, setShotMode] = useState<ShotMode>('after')

  // Signed URLs for markdown + screenshots (same endpoint Jarvis uses).
  const { data, isLoading, error } = useQuery({
    queryKey: ['scraper-source-file', rawId],
    queryFn:  () => adminApi<SourceFileResponse>(`/approval/source-file/raw_scraped/${rawId}`),
    staleTime: 50 * 60 * 1000,
  })

  // Markdown text content (fetched from the signed URL).
  const { data: mdContent, isLoading: mdLoading } = useQuery({
    queryKey: ['scraper-source-md', rawId, data?.signed_url],
    queryFn:  async () => {
      if (!data?.signed_url) return null
      const res = await fetch(data.signed_url)
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching markdown`)
      return res.text()
    },
    enabled:   !!data?.signed_url,
    staleTime: 50 * 60 * 1000,
  })

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full gap-2">
        <Loader2 className="w-4 h-4 text-[var(--color-text-muted)] animate-spin" />
        <span className="text-xs text-[var(--color-text-muted)]">Loading file…</span>
      </div>
    )
  }

  if (error instanceof AdminApiError && error.status === 404) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-center">
        <FileX2 className="w-8 h-8 text-[var(--color-text-disabled)]" />
        <p className="text-xs text-[var(--color-text-muted)]">No stored file for this source.</p>
        <p className="text-[10px] text-[var(--color-text-disabled)] font-mono">raw_id={rawId}</p>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full px-6">
        <p className="text-xs text-[var(--color-error)] font-mono break-words">{error.toString()}</p>
      </div>
    )
  }

  const beforeUrl = data?.screenshot_before_url ?? null
  const afterUrl  = data?.screenshot_after_url ?? null
  const hasBefore = !!beforeUrl
  const hasAfter  = !!afterUrl
  const hasAnyShot = hasBefore || hasAfter

  // Pick a sensible default if 'after' is missing but 'before' exists.
  const effectiveMode: ShotMode =
    shotMode === 'after' && !hasAfter && hasBefore ? 'before'
    : shotMode === 'before' && !hasBefore && hasAfter ? 'after'
    : shotMode
  const shotUrl = effectiveMode === 'before' ? beforeUrl : afterUrl

  return (
    <div className="h-full grid grid-cols-2 divide-x divide-[var(--color-border)] min-h-0">

      {/* ── Left: markdown ── */}
      <div className="min-h-0 h-full flex flex-col min-w-0 overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--color-border)] flex-shrink-0">
          <FileText className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
          <span className="text-[11px] text-[var(--color-text-primary)] font-semibold">Markdown</span>
          <span className="text-[10px] text-[var(--color-text-muted)] font-mono truncate flex-1 min-w-0">
            {data?.path}
          </span>
          {data?.signed_url && (
            <a
              href={data.signed_url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] transition-colors flex-shrink-0"
            >
              <ExternalLink className="w-3 h-3" /> open
            </a>
          )}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto panel-scroll-light bg-[var(--color-bg-base)]">
          {mdLoading ? (
            <div className="flex items-center justify-center h-full gap-2">
              <Loader2 className="w-4 h-4 text-[var(--color-text-muted)] animate-spin" />
              <span className="text-xs text-[var(--color-text-muted)]">Loading markdown…</span>
            </div>
          ) : mdContent ? (
            <pre className="p-4 text-[11px] leading-5 font-mono text-[var(--color-text-body)] whitespace-pre-wrap break-words">
              {mdContent}
            </pre>
          ) : (
            <div className="flex items-center justify-center h-full">
              <p className="text-sm text-[var(--color-text-muted)]">Markdown file is empty</p>
            </div>
          )}
        </div>
      </div>

      {/* ── Right: screenshots ── */}
      <div className="min-h-0 h-full flex flex-col min-w-0 overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--color-border)] flex-shrink-0">
          <ImageIcon className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
          <span className="text-[11px] text-[var(--color-text-primary)] font-semibold">Screenshots</span>

          <div className="ml-auto flex items-center gap-0.5 flex-shrink-0 rounded-md border border-[var(--color-border)] overflow-hidden">
            <button
              onClick={() => setShotMode('before')}
              disabled={!hasBefore}
              className={cn(
                'px-2.5 py-1 text-[10px] font-medium transition-colors',
                effectiveMode === 'before'
                  ? 'bg-[var(--lp-blue-soft)] text-[var(--color-blue-primary)]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--lp-accent-soft)]',
                !hasBefore && 'opacity-40 cursor-not-allowed',
              )}
            >
              Before
            </button>
            <button
              onClick={() => setShotMode('after')}
              disabled={!hasAfter}
              className={cn(
                'px-2.5 py-1 text-[10px] font-medium border-l border-[var(--color-border)] transition-colors',
                effectiveMode === 'after'
                  ? 'bg-[var(--lp-blue-soft)] text-[var(--color-blue-primary)]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--lp-accent-soft)]',
                !hasAfter && 'opacity-40 cursor-not-allowed',
              )}
            >
              After
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden bg-[var(--color-bg-elevated)]">
          {hasAnyShot && shotUrl ? (
            <PanZoomImage src={shotUrl} alt={`Screenshot ${effectiveMode}`} />
          ) : (
            <div className="flex items-center justify-center h-full">
              <p className="text-xs text-[var(--color-text-muted)]">No screenshots stored for this source</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── PanZoomImage — identical pan/zoom behaviour to the Jarvis SourceFileViewer ──

const MIN_SCALE = 0.2
const MAX_SCALE = 8
const ZOOM_IN_FACTOR  = 1.1
const ZOOM_OUT_FACTOR = 0.9

function PanZoomImage({ src, alt }: { src: string; alt: string }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [scale,  setScale]  = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const scaleRef  = useRef(1)
  const offsetRef = useRef({ x: 0, y: 0 })

  // Reset transform whenever the image source changes (toggle / row change).
  useEffect(() => {
    scaleRef.current = 1
    offsetRef.current = { x: 0, y: 0 }
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [src])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const handler = (e: WheelEvent) => e.preventDefault()
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [])

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const el = containerRef.current
    if (!el) return
    const rect    = el.getBoundingClientRect()
    const mouseX  = e.clientX - rect.left
    const mouseY  = e.clientY - rect.top
    const factor  = e.deltaY < 0 ? ZOOM_IN_FACTOR : ZOOM_OUT_FACTOR
    const prevScale  = scaleRef.current
    const prevOffset = offsetRef.current
    const newScale    = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prevScale * factor))
    const scaleChange = newScale / prevScale
    const newOffset   = {
      x: mouseX - scaleChange * (mouseX - prevOffset.x),
      y: mouseY - scaleChange * (mouseY - prevOffset.y),
    }
    scaleRef.current  = newScale
    offsetRef.current = newOffset
    setScale(newScale)
    setOffset(newOffset)
  }, [])

  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(true)
    dragStart.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offset.x, offset.y])

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragging || !dragStart.current) return
    const newOffset = {
      x: dragStart.current.ox + (e.clientX - dragStart.current.x),
      y: dragStart.current.oy + (e.clientY - dragStart.current.y),
    }
    offsetRef.current = newOffset
    setOffset(newOffset)
  }, [dragging])

  const handleMouseUp = useCallback(() => {
    setDragging(false)
    dragStart.current = null
  }, [])

  const handleDoubleClick = useCallback(() => {
    scaleRef.current = 1
    offsetRef.current = { x: 0, y: 0 }
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onDoubleClick={handleDoubleClick}
      style={{
        overflow: 'hidden', width: '100%', height: '100%',
        position: 'relative', cursor: dragging ? 'grabbing' : 'grab',
      }}
    >
      <div
        style={{
          transform:       `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          transformOrigin: '0 0',
          display:         'inline-block',
          userSelect:      'none',
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} draggable={false} style={{ maxWidth: 'none', display: 'block' }} />
      </div>
    </div>
  )
}
