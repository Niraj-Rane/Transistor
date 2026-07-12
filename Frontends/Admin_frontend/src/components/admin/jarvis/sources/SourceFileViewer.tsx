'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { cn } from '@/lib/utils'
import { AlertTriangle, Loader2, ExternalLink, FileX2, FileText, Image } from 'lucide-react'

interface SourceFileResponse {
  source_type:             string
  source_id:               number
  signed_url:              string
  expires_in:              number
  path:                    string
  content_type:            string
  screenshot_before_url?:  string | null
  screenshot_after_url?:   string | null
}

interface SourceFileViewerProps {
  /** 'raw_scraped' | 'transcript' */
  sourceType: string
  sourceId:   number
  /** field_path currently highlighted — used for char_range highlight */
  highlightFieldPath?: string | null
  charStart?: number | null
  charEnd?:   number | null
}

type ViewMode = 'text' | 'screenshot_before' | 'screenshot_after'

// ── SourceFileViewer ───────────────────────────────────────────────────────

export function SourceFileViewer({
  sourceType,
  sourceId,
  highlightFieldPath,
  charStart,
  charEnd,
}: SourceFileViewerProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('text')

  // Step 1 — Ask backend for a signed Storage URL (+ screenshot URLs for raw_scraped)
  const { data, isLoading, error } = useQuery({
    queryKey: ['source-file', sourceType, sourceId],
    queryFn:  () =>
      adminApi<SourceFileResponse>(`/approval/source-file/${sourceType}/${sourceId}`),
    staleTime: 50 * 60 * 1000,
  })

  // Step 2 — Fetch the actual text content (only when in text mode)
  const { data: content, isLoading: contentLoading, error: contentError } = useQuery({
    queryKey: ['source-file-content', sourceType, sourceId, data?.signed_url],
    queryFn:  async () => {
      if (!data?.signed_url) return null
      const res = await fetch(data.signed_url)
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching file`)
      return res.text()
    },
    enabled:   !!data?.signed_url,
    staleTime: 50 * 60 * 1000,
  })

  if (isLoading || (viewMode === 'text' && contentLoading)) {
    return (
      <div className="flex items-center justify-center h-full gap-2">
        <Loader2 className="w-4 h-4 text-[var(--color-text-muted)] animate-spin" />
        <span className="text-xs text-[var(--color-text-muted)]">Loading…</span>
      </div>
    )
  }

  // 404 = file not stored yet — quiet state
  if (error instanceof AdminApiError && error.status === 404) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 px-8 text-center">
        <FileX2 className="w-8 h-8 text-[var(--color-text-disabled)]" />
        <p className="text-xs text-[var(--color-text-disabled)] leading-relaxed">No stored file for this source.</p>
        <p className="text-[10px] text-[var(--color-text-disabled)] font-mono">raw_id={sourceId}</p>
      </div>
    )
  }

  if (error || contentError) {
    const errMsg = (error || contentError)?.toString() ?? 'Unknown error'
    return (
      <ErrorPanel
        title={`Could not load ${sourceType === 'transcript' ? 'transcript' : 'source file'}`}
        detail={errMsg}
      />
    )
  }

  if (viewMode === 'text' && !content) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-[var(--color-text-muted)]">File is empty</p>
      </div>
    )
  }

  const hasScreenshotBefore = !!data?.screenshot_before_url
  const hasScreenshotAfter  = !!data?.screenshot_after_url
  const hasAnyScreenshot    = hasScreenshotBefore || hasScreenshotAfter
  // Only show toggle for scraped sources that actually have screenshots
  const showToggle = sourceType === 'raw_scraped' && hasAnyScreenshot

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <div className="h-full flex flex-col">

      {/* Header: path + toggle + open link */}
      {data && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[var(--color-border)] flex-shrink-0">
          {/* Path — truncated */}
          <span className="text-[10px] text-[var(--color-text-disabled)] font-mono truncate flex-1 min-w-0">
            {viewMode === 'text'
              ? data.path
              : viewMode === 'screenshot_before'
              ? data.path.replace(/\.md$/, ' · screenshot before')
              : data.path.replace(/\.md$/, ' · screenshot after')}
          </span>

          {/* View mode toggle — only for scraped sources with screenshots */}
          {showToggle && (
            <div className="flex items-center gap-0.5 flex-shrink-0 rounded-md border border-[var(--color-border)] overflow-hidden">
              {/* Text */}
              <button
                onClick={() => setViewMode('text')}
                title="View markdown text"
                className={cn(
                  'flex items-center gap-1 px-2 py-1 text-[10px] transition-colors',
                  viewMode === 'text'
                    ? 'bg-[var(--color-blue-primary)]/20 text-[var(--color-blue-primary)]'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]',
                )}
              >
                <FileText className="w-3 h-3" />
                <span>Text</span>
              </button>

              {/* Screenshot Before */}
              {hasScreenshotBefore && (
                <button
                  onClick={() => setViewMode('screenshot_before')}
                  title="View screenshot (before scrape)"
                  className={cn(
                    'flex items-center gap-1 px-2 py-1 text-[10px] border-l border-[var(--color-border)] transition-colors',
                    viewMode === 'screenshot_before'
                      ? 'bg-[var(--color-blue-primary)]/20 text-[var(--color-blue-primary)]'
                      : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]',
                  )}
                >
                  <Image className="w-3 h-3" />
                  <span>Before</span>
                </button>
              )}

              {/* Screenshot After */}
              {hasScreenshotAfter && (
                <button
                  onClick={() => setViewMode('screenshot_after')}
                  title="View screenshot (after scrape)"
                  className={cn(
                    'flex items-center gap-1 px-2 py-1 text-[10px] border-l border-[var(--color-border)] transition-colors',
                    viewMode === 'screenshot_after'
                      ? 'bg-[var(--color-blue-primary)]/20 text-[var(--color-blue-primary)]'
                      : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]',
                  )}
                >
                  <Image className="w-3 h-3" />
                  <span>After</span>
                </button>
              )}
            </div>
          )}

          {/* Open in tab */}
          <a
            href={
              viewMode === 'screenshot_before' && data.screenshot_before_url
                ? data.screenshot_before_url
                : viewMode === 'screenshot_after' && data.screenshot_after_url
                ? data.screenshot_after_url
                : data.signed_url
            }
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] transition-colors flex-shrink-0"
            title="Open in new tab"
          >
            <ExternalLink className="w-3 h-3" /> open
          </a>
        </div>
      )}

      {/* Content area — overflow-hidden in screenshot modes so PanZoomImage clips correctly */}
      <div className={
        viewMode === 'text'
          ? 'flex-1 min-h-0 overflow-y-auto panel-scroll-light'
          : 'flex-1 min-h-0 overflow-hidden'
      }>

        {/* ── Text mode ── */}
        {viewMode === 'text' && content && (() => {
          const hasHighlight =
            highlightFieldPath != null &&
            charStart != null &&
            charEnd != null &&
            charStart >= 0 &&
            charEnd <= content.length &&
            charStart < charEnd
          return (
            <pre className="p-4 text-[11px] leading-5 font-mono text-[var(--color-text-body)] whitespace-pre-wrap break-words">
              {hasHighlight ? (
                <HighlightedContent
                  content={content}
                  charStart={charStart!}
                  charEnd={charEnd!}
                />
              ) : (
                content
              )}
            </pre>
          )
        })()}

        {/* ── Screenshot modes ── */}
        {(viewMode === 'screenshot_before' || viewMode === 'screenshot_after') && (() => {
          const imgUrl =
            viewMode === 'screenshot_before'
              ? data?.screenshot_before_url
              : data?.screenshot_after_url
          if (!imgUrl) return (
            <div className="flex items-center justify-center h-full">
              <p className="text-xs text-[var(--color-text-muted)]">No screenshot available</p>
            </div>
          )
          return (
            <div className="w-full h-full" style={{ minHeight: '200px' }}>
              <PanZoomImage
                src={imgUrl}
                alt={`Screenshot ${viewMode === 'screenshot_before' ? 'before' : 'after'} scrape`}
              />
            </div>
          )
        })()}

      </div>
    </div>
  )
}

// ── Highlight component — scrolls into view on render ─────────────────────

function HighlightedContent({
  content, charStart, charEnd,
}: { content: string; charStart: number; charEnd: number }) {
  const before = content.slice(0, charStart)
  const marked = content.slice(charStart, charEnd)
  const after  = content.slice(charEnd)
  return (
    <>
      {before}
      <mark
        ref={(el) => {
          if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0)
        }}
        className="rounded-sm px-0.5"
        style={{
          background:    'rgba(27, 77, 209, 0.18)',
          color:         'var(--color-text-primary)',
          outline:       '1px solid rgba(27, 77, 209, 0.45)',
          outlineOffset: '1px',
        }}
      >
        {marked}
      </mark>
      {after}
    </>
  )
}

// ── Error panel ───────────────────────────────────────────────────────────

function ErrorPanel({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="flex flex-col items-center justify-center h-full px-6 py-10">
      <div className={cn(
        'w-full max-w-md rounded-lg border border-[var(--color-error)]/30',
        'bg-[var(--color-error)]/5 px-6 py-5',
      )}>
        <div className="flex items-start gap-3 mb-3">
          <AlertTriangle className="w-4 h-4 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
          <p className="text-sm font-semibold text-[var(--color-error)]">{title}</p>
        </div>
        <p className="text-xs text-[var(--color-text-muted)] font-mono break-words">{detail}</p>
      </div>
    </div>
  )
}
// ── PanZoomImage — Figma-style pan + zoom for screenshots ─────────────────

const MIN_SCALE = 0.2
const MAX_SCALE = 8
const ZOOM_IN_FACTOR  = 1.1   // scroll up
const ZOOM_OUT_FACTOR = 0.9   // scroll down

interface PanZoomImageProps {
  src: string
  alt: string
}

function PanZoomImage({ src, alt }: PanZoomImageProps) {
  const containerRef = useRef<HTMLDivElement>(null)

  const [scale,  setScale]  = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)

  // Stores pointer + offset snapshot at mousedown — useRef avoids re-renders during drag
  const dragStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

  // Mirror refs — let handlers with empty deps read current values without stale closures
  const scaleRef  = useRef(1)
  const offsetRef = useRef({ x: 0, y: 0 })

  // Non-passive wheel listener — prevents page scroll while zooming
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

    // Read current values via refs — avoids stale closure entirely
    const prevScale  = scaleRef.current
    const prevOffset = offsetRef.current

    const newScale    = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prevScale * factor))
    const scaleChange = newScale / prevScale
    const newOffset   = {
      x: mouseX - scaleChange * (mouseX - prevOffset.x),
      y: mouseY - scaleChange * (mouseY - prevOffset.y),
    }

    // Sync refs first, then call setters — React 18 batches into one render
    scaleRef.current  = newScale
    offsetRef.current = newOffset
    setScale(newScale)
    setOffset(newOffset)
  }, [])

  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(true)
    dragStart.current = {
      x:  e.clientX,
      y:  e.clientY,
      ox: offset.x,
      oy: offset.y,
    }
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
    scaleRef.current  = 1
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
        overflow:  'hidden',
        width:     '100%',
        height:    '100%',
        position:  'relative',
        cursor:    dragging ? 'grabbing' : 'grab',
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
        <img
          src={src}
          alt={alt}
          draggable={false}
          style={{ maxWidth: 'none', display: 'block' }}
        />
      </div>
    </div>
  )
}
