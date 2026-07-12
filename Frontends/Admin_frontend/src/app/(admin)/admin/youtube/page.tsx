'use client'

import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { useToast } from '@/components/admin/shared/Toast'
import { reportError } from '@/store/errorStore'
import { ErrorPanel } from '@/components/admin/shared/ErrorPanel'
import { cn } from '@/lib/utils'
import {
  Search, Download, ChevronDown, FileText, ExternalLink,
  Trash2, Ban, Loader2, CheckCircle2, XCircle, X,
} from 'lucide-react'

// Flexible, case-insensitive substring match. "s25" matches "Galaxy S25 Ultra 5G".
// Spaces in the query are each required (AND), so "ultra 5g" also matches.
function fuzzyMatch(haystack: string, query: string): boolean {
  const h = haystack.toLowerCase()
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return terms.every((t) => h.includes(t))
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface BrandsResponse { brands: string[] }
interface ModelItem { model_name: string; url_registry_id: number; color: string }
interface ModelsResponse { models: ModelItem[] }

interface SearchResponse {
  success: boolean; search_log_id: number; videos_found: number
  new_videos_registered: number; channels_searched: number; message: string
}
interface BulkFetchResponse {
  overall_status: string; processed: number; succeeded: number; failed: number
  skipped_already_fetched: number
}

interface VideoItem {
  video_registry_id: number; yt_video_id: string; video_url: string
  video_title: string; published_at: string | null
  status: 'not_fetched' | 'currently_fetching' | 'fetched_raw' | 'failed'
  badge_color: string; channel_name: string; language: string
  candidate_id: number | null   // A1: underlying candidate-pool row, for exclude
}
interface VideosResponse { videos: VideoItem[] }
interface SrtResponse { signed_url: string }
interface FetchTranscriptResponse { success: boolean; exec_id: number; message: string }

const STATUS_COLOR: Record<VideoItem['status'], StatusColor> = {
  not_fetched: 'pending', currently_fetching: 'running', fetched_raw: 'done', failed: 'error',
}
const STATUS_LABEL: Record<VideoItem['status'], string> = {
  not_fetched: 'Not fetched', currently_fetching: 'Fetching…', fetched_raw: 'Fetched', failed: 'Failed',
}

const MODEL_COLOR_MAP: Record<string, StatusColor> = {
  red: 'error', orange: 'partial', yellow: 'raw', green: 'done',
}

// ── Real-time YouTube progress ─────────────────────────────────────────────────

const SEARCH_STEP_LABELS: Record<string, string> = {
  querying_youtube_api: 'Querying YouTube API',
}

interface YtProgressResponse { current_step: string | null }

function YoutubeLiveFeed({
  brand, model, operation,
}: {
  brand: string; model: string; operation: 'search' | 'fetch'
}) {
  const [steps,      setSteps]      = useState<string[]>([])
  const [isExpanded, setIsExpanded] = useState(false)
  const seenRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    let active = true
    seenRef.current.clear()
    setSteps([])
    async function poll() {
      while (active) {
        try {
          const res = await adminApi<YtProgressResponse>('/admin/youtube/progress', {
            query: { brand, model_name: model, operation },
          })
          if (res.current_step && !seenRef.current.has(res.current_step)) {
            seenRef.current.add(res.current_step)
            setSteps(prev => [...prev, res.current_step!])
          }
        } catch {}
        if (active) await new Promise<void>(r => setTimeout(r, 3000))
      }
    }
    poll()
    return () => { active = false }
  }, [brand, model, operation])

  const activeStep     = steps.at(-1)
  const activeLabel    = activeStep
    ? (operation === 'search' ? (SEARCH_STEP_LABELS[activeStep] ?? activeStep) : activeStep)
    : operation === 'search' ? 'Querying YouTube API' : 'Initializing fetch job'
  const completedSteps = steps.slice(0, -1)

  return (
    <div className="lp-surface overflow-hidden w-fit min-w-[220px]" style={{ borderRadius: '12px', boxShadow: 'var(--shadow-float)' }}>
      <button
        onClick={() => setIsExpanded(p => !p)}
        className="w-full flex items-center gap-2.5 px-4 py-2.5 hover:bg-[var(--lp-accent-soft)] transition-colors"
      >
        <span className="status-pulse w-2 h-2 rounded-full bg-[var(--color-blue-primary)] flex-shrink-0"
              style={{ boxShadow: '0 0 0 3px var(--lp-accent-soft)' }} />
        <span className="text-sm font-medium text-[var(--color-text-primary)] flex-1 text-left truncate">
          {activeLabel}&hellip;
        </span>
        <ChevronDown className={cn('w-3.5 h-3.5 text-[var(--color-text-muted)] flex-shrink-0 transition-transform duration-200', isExpanded && 'rotate-180')} />
      </button>
      {isExpanded && (
        <div className="border-t border-[var(--color-border)] px-4 py-3 space-y-2">
          {completedSteps.map(step => (
            <div key={step} className="flex items-center gap-2.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-done)] flex-shrink-0" />
              <span className="text-xs text-[var(--color-text-muted)] whitespace-nowrap">
                {operation === 'search' ? (SEARCH_STEP_LABELS[step] ?? step) : step}
              </span>
            </div>
          ))}
          {activeStep && (
            <div className="flex items-center gap-2.5 animate-[fadeSlideIn_0.2s_ease_both]">
              <span className="status-pulse w-1.5 h-1.5 rounded-full bg-[var(--color-blue-primary)] flex-shrink-0" />
              <span className="text-xs font-medium text-[var(--color-text-primary)] whitespace-nowrap">{activeLabel}&hellip;</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Dropdown trigger ──────────────────────────────────────────────────────────

interface DropdownTriggerProps {
  label: string; value: string | null; onClick: () => void
  isOpen: boolean; disabled?: boolean; loading?: boolean
}

function DropdownTrigger({ label, value, onClick, isOpen, disabled, loading }: DropdownTriggerProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled || loading}
      className={cn(
        'lp-field relative flex items-center justify-between gap-3 w-full overflow-hidden',
        'px-5 h-14 text-base',
        disabled && 'lp-field-disabled',
        !disabled && !loading && 'cursor-pointer',
        loading && 'cursor-wait',
        (isOpen || value) && !disabled && !loading && 'lp-field-active',
      )}
    >
      {loading && <span className="absolute inset-0 lp-shimmer" />}
      <span className={cn('truncate relative z-[1]', value ? 'text-[var(--color-text-primary)] font-medium' : 'text-[var(--color-text-muted)]')}>
        {loading ? 'Loading…' : (value ?? label)}
      </span>
      {!loading && (
        <ChevronDown className={cn('w-4 h-4 transition-transform flex-shrink-0 relative z-[1]',
          isOpen ? 'rotate-180 text-[var(--color-blue-primary)]' : 'text-[var(--color-text-muted)]')} />
      )}
    </button>
  )
}

// ── Floating menu ─────────────────────────────────────────────────────────────

function FloatingMenu({ anchorRef, children, highlightKey }: {
  anchorRef: React.RefObject<HTMLDivElement>
  children: React.ReactNode
  highlightKey?: number
}) {
  const [pos, setPos] = useState<{ left: number; width: number; top: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function measure() {
      const el = anchorRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      setPos({ left: rect.left, width: rect.width, top: rect.bottom + 8 })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [anchorRef])
  // Keep the keyboard-highlighted row visible as the user arrows through the list.
  useEffect(() => {
    if (highlightKey == null) return
    const hl = menuRef.current?.querySelector<HTMLElement>('[data-hl="true"]')
    hl?.scrollIntoView({ block: 'nearest' })
  }, [highlightKey])
  if (!pos) return null
  // Portaled to body so the fixed menu escapes any backdrop-filter ancestor
  // stacking context and paints above the content below.
  return createPortal(
    <div ref={menuRef} data-yt-menu className="lp-scene lp-menu p-2 max-h-72 overflow-y-auto panel-scroll-light"
      style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, zIndex: 9999 }}>
      {children}
    </div>,
    document.body,
  )
}

// ── Searchable trigger: shows value when closed, becomes an input when open ────

interface SearchableDropdownTriggerProps<T> {
  label: string; value: string | null
  isOpen: boolean; onToggle: () => void
  search: string; onSearch: (v: string) => void
  options: T[]; highlightIndex: number
  onHighlight: (i: number) => void
  onSelect: (item: T) => void
  onClose: () => void
  disabled?: boolean; loading?: boolean
}

function SearchableDropdownTrigger<T>({
  label, value, isOpen, onToggle, search, onSearch,
  options, highlightIndex, onHighlight, onSelect, onClose, disabled, loading,
}: SearchableDropdownTriggerProps<T>) {
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (isOpen) {
      const t = setTimeout(() => inputRef.current?.focus(), 0)
      return () => clearTimeout(t)
    }
  }, [isOpen])

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation()
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (options.length) onHighlight((highlightIndex + 1) % options.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (options.length) onHighlight((highlightIndex - 1 + options.length) % options.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const idx = highlightIndex >= 0 ? highlightIndex : 0
      if (options[idx] != null) onSelect(options[idx])
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  return (
    <div
      onClick={() => { if (!disabled && !loading) onToggle() }}
      className={cn(
        'lp-field relative flex items-center justify-between gap-3 w-full overflow-hidden',
        'px-5 h-14 text-base',
        disabled && 'lp-field-disabled',
        !disabled && !loading && 'cursor-pointer',
        loading && 'cursor-wait',
        (isOpen || value) && !disabled && !loading && 'lp-field-active',
      )}
    >
      {loading && <span className="absolute inset-0 lp-shimmer" />}
      {isOpen ? (
        <input
          ref={inputRef}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={value ?? label}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={handleKeyDown}
          className="min-w-0 w-0 flex-1 bg-transparent text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none relative z-[1]"
        />
      ) : (
        <span className={cn('truncate relative z-[1]', value ? 'text-[var(--color-text-primary)] font-medium' : 'text-[var(--color-text-muted)]')}>
          {loading ? 'Loading…' : (value ?? label)}
        </span>
      )}
      {!loading && (
        <ChevronDown className={cn('w-4 h-4 transition-transform flex-shrink-0 relative z-[1]',
          isOpen ? 'rotate-180 text-[var(--color-blue-primary)]' : 'text-[var(--color-text-muted)]')} />
      )}
    </div>
  )
}

// ── Expanded video panel ───────────────────────────────────────────────────────

function ExpandedVideoPanel({
  video, onClose, onViewTranscript, transcriptLoading, panelRef,
}: {
  video: VideoItem
  onClose: () => void
  onViewTranscript: () => void
  transcriptLoading: boolean
  panelRef?: React.Ref<HTMLDivElement>
}) {
  return (
    <div ref={panelRef} className="lp-surface overflow-hidden flex flex-col" style={{ borderRadius: '16px' }}>
      {/* Header */}
      <div className="flex items-start justify-between px-5 py-4 border-b border-[var(--color-border)]">
        <div className="min-w-0 flex-1 pr-4">
          <p className="text-sm font-medium text-[var(--color-text-primary)] leading-tight" title={video.video_title}>
            {video.video_title}
          </p>
          <div className="flex items-center gap-2 mt-1.5">
            <StatusDot color={STATUS_COLOR[video.status]} size="sm" />
            <span className="text-xs text-[var(--color-text-muted)]">{video.channel_name} · {video.language}</span>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {video.status === 'fetched_raw' && (
            <button
              onClick={onViewTranscript}
              disabled={transcriptLoading}
              title="View Transcript"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg lp-btn-ghost text-xs transition-colors disabled:opacity-50"
            >
              {transcriptLoading
                ? <Loader2 className="w-3 h-3 animate-spin" />
                : <FileText className="w-3 h-3" />
              }
              <span className="hidden sm:inline">Transcript</span>
            </button>
          )}
          <a
            href={video.video_url} target="_blank" rel="noopener noreferrer"
            title="Open on YouTube"
            className="w-8 h-8 rounded-lg lp-btn-ghost flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            onClick={onClose}
            title="Close"
            className="w-8 h-8 rounded-lg lp-btn-ghost flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      {/* iframe — capped at 50vh regardless of screen width */}
      <div className="relative w-full mx-auto bg-black"
           style={{ aspectRatio: '16/9', maxHeight: '50vh', maxWidth: 'calc(50vh * 16 / 9)' }}>
        <iframe
          src={`https://www.youtube.com/embed/${video.yt_video_id}?autoplay=1`}
          className="absolute inset-0 w-full h-full"
          allow="autoplay; encrypted-media; fullscreen"
          allowFullScreen
          title={video.video_title}
        />
      </div>
    </div>
  )
}

// ── Transcript panel ───────────────────────────────────────────────────────────

function TranscriptPanel({
  text, loading, onClose, heightPx,
}: {
  text: string | null; loading: boolean; onClose: () => void; heightPx?: number
}) {
  // heightPx (desktop, beside the video): exact measured height of the video
  // panel, so the two match precisely and the transcript body scrolls inside.
  // Undefined (mobile, stacked): fall back to a fixed 65vh.
  return (
    <div
      className="lp-surface overflow-hidden flex flex-col"
      style={{ borderRadius: '16px', height: heightPx != null ? `${heightPx}px` : '65vh' }}
    >
      <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--color-border)] flex-shrink-0">
        <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">Transcript</span>
        <button
          onClick={onClose}
          className="w-7 h-7 rounded-lg lp-btn-ghost flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-5 panel-scroll-light bg-[var(--color-bg-base)]">
        {loading ? (
          <div className="flex items-center justify-center h-40">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--color-text-muted)]" />
          </div>
        ) : text ? (
          <pre className="text-xs font-mono text-[var(--color-text-body)] whitespace-pre-wrap leading-relaxed break-words">
            {text}
          </pre>
        ) : (
          <p className="text-sm text-[var(--color-text-muted)] text-center py-8">No transcript content</p>
        )}
      </div>
    </div>
  )
}

// ── Video grid section ─────────────────────────────────────────────────────────

function VideoGridSection({
  videos, isLoading, isError, hasPhone, selectedModel, onPlay, brand, modelName, compact,
}: {
  videos: VideoItem[]; isLoading: boolean; isError: boolean; hasPhone: boolean
  selectedModel: ModelItem | null; onPlay: (v: VideoItem) => void
  brand: string; modelName: string; compact?: boolean
}) {
  return (
    <div className="w-full lp-surface overflow-hidden" style={{ borderRadius: '16px' }}>
      <div className="px-5 py-3 border-b border-[var(--color-border)] flex items-baseline gap-3">
        <span className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">Videos</span>
        {selectedModel && (
          <span className="text-xs text-[var(--color-text-muted)]">
            {selectedModel.model_name} · {videos.length} video{videos.length !== 1 ? 's' : ''}
          </span>
        )}
      </div>
      {!hasPhone ? (
        <div className="px-5 py-14 text-center">
          <p className="text-sm text-[var(--color-text-body)]">Pick a brand and model to load its review videos.</p>
          <p className="text-xs text-[var(--color-text-muted)] mt-1.5">Then search YouTube and pull transcripts for extraction.</p>
        </div>
      ) : isLoading ? (
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="aspect-video rounded-xl bg-[var(--color-bg-elevated)] animate-pulse" />
          ))}
        </div>
      ) : isError ? (
        <div className="px-5 py-14 text-center">
          <p className="text-sm text-[var(--color-error)]">Couldn’t load videos — this phone may have no GSMArena anchor.</p>
        </div>
      ) : videos.length === 0 ? (
        <div className="px-5 py-14 text-center">
          <p className="text-sm text-[var(--color-text-body)]">No videos yet.</p>
          <p className="text-xs text-[var(--color-text-muted)] mt-1.5">Run a YouTube search to register review videos for this phone.</p>
        </div>
      ) : (
        <div className={cn(
          'p-4 grid gap-3',
          compact
            ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
            : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
        )}>
          {videos.map((v) => (
            <VideoCard
              key={v.video_registry_id}
              video={v} brand={brand} modelName={modelName}
              onPlay={onPlay} compact={compact}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function YouTubePage() {
  const queryClient = useQueryClient()

  const [selectedBrand,      setSelectedBrand]      = useState<string | null>(null)
  const [selectedModel,      setSelectedModel]      = useState<ModelItem | null>(null)
  const [searching,          setSearching]          = useState(false)
  const [bulkFetching,       setBulkFetching]       = useState(false)
  const [skipAlreadyFetched, setSkipAlreadyFetched] = useState(true)
  const [opResult,           setOpResult]           = useState<{ kind: 'success' | 'error'; message: string } | null>(null)
  const opResultTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Video player state
  const [activeVideo,       setActiveVideo]       = useState<VideoItem | null>(null)
  const [transcriptText,    setTranscriptText]    = useState<string | null>(null)
  const [transcriptLoading, setTranscriptLoading] = useState(false)
  const videoSectionRef = useRef<HTMLDivElement>(null)

  // Measured height of the video panel, mirrored onto the desktop transcript so
  // the two are always exactly equal height (a ResizeObserver keeps it in sync
  // as the iframe/title wraps or the window resizes).
  const videoPanelRef = useRef<HTMLDivElement>(null)
  const [videoPanelH, setVideoPanelH] = useState<number | undefined>(undefined)

  const [openMenu, setOpenMenu] = useState<'brand' | 'model' | null>(null)
  const [brandSearch, setBrandSearch] = useState('')
  const [modelSearch, setModelSearch] = useState('')
  const [brandHL, setBrandHL] = useState(0)
  const [modelHL, setModelHL] = useState(0)
  const brandRef = useRef<HTMLDivElement>(null)
  const modelRef = useRef<HTMLDivElement>(null)

  // Clear search on open/close; reset highlight to top on open and on typing.
  useEffect(() => {
    if (openMenu !== 'brand') setBrandSearch('')
    if (openMenu !== 'model') setModelSearch('')
    if (openMenu === 'brand') setBrandHL(0)
    if (openMenu === 'model') setModelHL(0)
  }, [openMenu])
  useEffect(() => { setBrandHL(0) }, [brandSearch])
  useEffect(() => { setModelHL(0) }, [modelSearch])

  useEffect(() => {
    if (!openMenu) return
    function handleClick(e: MouseEvent) {
      const target = e.target as Node
      if ([brandRef, modelRef].every((r) => !r.current?.contains(target))) {
        const floating = document.querySelectorAll('[data-yt-menu]')
        for (const el of floating) { if (el.contains(target)) return }
        setOpenMenu(null)
      }
    }
    const t = setTimeout(() => document.addEventListener('mousedown', handleClick), 0)
    return () => { clearTimeout(t); document.removeEventListener('mousedown', handleClick) }
  }, [openMenu])

  // Keep the desktop transcript exactly as tall as the video panel. Observe the
  // video panel and mirror its height; re-runs whenever the panel mounts (video
  // opened) or the transcript toggles (which changes whether the ref exists).
  useEffect(() => {
    const el = videoPanelRef.current
    if (!el) { setVideoPanelH(undefined); return }
    const update = () => setVideoPanelH(el.getBoundingClientRect().height)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    window.addEventListener('resize', update)
    return () => { ro.disconnect(); window.removeEventListener('resize', update) }
  }, [activeVideo, transcriptText, transcriptLoading])

  // ── Queries ──────────────────────────────────────────────────────────────
  const brandsQ = useQuery({
    queryKey: ['brands'],
    queryFn:  () => adminApi<BrandsResponse>('/admin/brands'),
    staleTime: 5 * 60 * 1000,
  })
  const modelsQ = useQuery({
    queryKey: ['scraper-models', selectedBrand],
    queryFn:  () => adminApi<ModelsResponse>('/admin/models', { query: { brand: selectedBrand! } }),
    enabled:  !!selectedBrand,
  })
  const videosQ = useQuery({
    queryKey: ['yt-videos', selectedBrand, selectedModel?.model_name],
    queryFn:  () => adminApi<VideosResponse>('/admin/youtube/videos', {
      query: { brand: selectedBrand!, model: selectedModel!.model_name },
    }),
    enabled: !!selectedBrand && !!selectedModel,
    refetchInterval: bulkFetching ? 3000 : false,
  })

  const brands = brandsQ.data?.brands ?? []
  const models = modelsQ.data?.models ?? []
  const videos = videosQ.data?.videos ?? []

  // Client-side filtered lists for the searchable dropdowns.
  const filteredBrands = useMemo(() => {
    if (!brandSearch.trim()) return brands
    return brands.filter((b) => fuzzyMatch(b, brandSearch))
  }, [brands, brandSearch])
  const filteredModels = useMemo(() => {
    if (!modelSearch.trim()) return models
    return models.filter((m) => fuzzyMatch(m.model_name, modelSearch))
  }, [models, modelSearch])

  // ── Handlers ─────────────────────────────────────────────────────────────
  function handleBrandPick(brand: string) {
    setSelectedBrand(brand); setSelectedModel(null)
    setActiveVideo(null); setTranscriptText(null)
    setOpenMenu('model')  // auto-advance to the model dropdown
  }
  function handleModelPick(model: ModelItem) {
    setSelectedModel(model)
    setActiveVideo(null); setTranscriptText(null); setOpenMenu(null)
  }

  const showResult = (kind: 'success' | 'error', message: string) => {
    if (opResultTimer.current) clearTimeout(opResultTimer.current)
    setOpResult({ kind, message })
    opResultTimer.current = setTimeout(() => setOpResult(null), 5000)
  }

  function handlePlayVideo(video: VideoItem) {
    setActiveVideo(video)
    setTranscriptText(null)
    setTranscriptLoading(false)
    setTimeout(() => videoSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  function handleCloseVideo() {
    setActiveVideo(null); setTranscriptText(null); setTranscriptLoading(false)
  }

  async function handleViewTranscript() {
    if (!activeVideo) return
    setTranscriptLoading(true)
    setTranscriptText(null)
    try {
      const res = await adminApi<SrtResponse>(`/admin/youtube/transcript/${activeVideo.video_registry_id}/srt`)
      const response = await fetch(res.signed_url)
      const text = await response.text()
      setTranscriptText(text)
    } catch {
      setTranscriptText('Failed to load transcript.')
    } finally { setTranscriptLoading(false) }
  }

  const handleSearch = useCallback(async () => {
    if (!selectedBrand || !selectedModel) return
    setSearching(true); setOpResult(null)
    try {
      const res = await adminApi<SearchResponse>('/admin/youtube/search', {
        method: 'POST',
        body: { brand: selectedBrand, model_name: selectedModel.model_name, triggered_by: 'admin_manual' },
      })
      showResult('success', `Search done · ${res.videos_found} found · ${res.new_videos_registered} new`)
      queryClient.invalidateQueries({ queryKey: ['yt-videos', selectedBrand, selectedModel.model_name] })
    } catch (err) {
      const msg = err instanceof AdminApiError
        ? (typeof err.detail === 'string' ? err.detail : (err.detail as any)?.detail ?? 'Search failed')
        : 'Search failed'
      showResult('error', msg)
    } finally { setSearching(false) }
  }, [selectedBrand, selectedModel, queryClient])

  const handleBulkFetch = useCallback(async () => {
    if (!selectedBrand || !selectedModel) return
    setBulkFetching(true); setOpResult(null)
    try {
      const res = await adminApi<BulkFetchResponse>('/admin/youtube/fetch-transcripts-for-model', {
        method: 'POST',
        body: { brand: selectedBrand, model_name: selectedModel.model_name, skip_already_fetched: skipAlreadyFetched, delay_seconds: 10 },
      })
      const msg = { success: 'All fetched', partial_failure: 'Partial', failed: 'All failed', no_op: 'Nothing to fetch' }
      showResult('success', `${msg[res.overall_status as keyof typeof msg] ?? res.overall_status} · ${res.succeeded}/${res.processed}`)
      queryClient.invalidateQueries({ queryKey: ['yt-videos', selectedBrand, selectedModel.model_name] })
    } catch (err) {
      showResult('error', err instanceof AdminApiError && err.status === 404
        ? 'No GSMArena anchor for this phone' : 'Bulk fetch failed')
    } finally { setBulkFetching(false) }
  }, [selectedBrand, selectedModel, skipAlreadyFetched, queryClient])

  const hasPhone       = !!selectedBrand && !!selectedModel
  const showTranscript = transcriptLoading || transcriptText !== null

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 pt-[8vh] pb-16 flex flex-col gap-7">

      {/* Title block */}
      <header className="text-center">
        <span className="lp-warm-chip">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
          Stage&nbsp;1 · Transcript sourcing
        </span>
        <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
          YouTube
        </h1>
        <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-md mx-auto" style={{ textWrap: 'pretty' }}>
          Find review videos for a phone, then pull their transcripts to feed extraction.
        </p>
      </header>

      {/* Selector section — max-w-3xl, same width as before */}
      <div className="w-full max-w-3xl mx-auto flex flex-col gap-4">

        {/* Controls */}
        <div className="lp-control-group w-full p-2">
          <div className="flex flex-col sm:flex-row items-stretch gap-2">
            <div ref={brandRef} className="flex-1 min-w-0">
              <SearchableDropdownTrigger
                label="Select Brand" value={selectedBrand}
                isOpen={openMenu === 'brand'}
                onToggle={() => setOpenMenu(openMenu === 'brand' ? null : 'brand')}
                search={brandSearch} onSearch={setBrandSearch}
                options={filteredBrands} highlightIndex={brandHL}
                onHighlight={setBrandHL} onSelect={(b) => handleBrandPick(b)}
                onClose={() => setOpenMenu(null)}
                loading={brandsQ.isLoading} />
            </div>
            <div ref={modelRef} className="flex-1 min-w-0">
              <SearchableDropdownTrigger
                label="Select Model" value={selectedModel?.model_name ?? null}
                isOpen={openMenu === 'model'}
                onToggle={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
                search={modelSearch} onSearch={setModelSearch}
                options={filteredModels} highlightIndex={modelHL}
                onHighlight={setModelHL} onSelect={(m) => handleModelPick(m)}
                onClose={() => setOpenMenu(null)}
                disabled={!selectedBrand}
                loading={!!selectedBrand && modelsQ.isLoading} />
            </div>
          </div>
        </div>

        {/* Action row — readiness/status on the left, the two actions on the
            right (Search registers videos; Fetch then pulls their transcripts). */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">

          {/* Status / readiness */}
          <div className="flex-1 min-w-0 flex items-center min-h-[3rem]">
            {searching && selectedBrand && selectedModel ? (
              <YoutubeLiveFeed brand={selectedBrand} model={selectedModel.model_name} operation="search" />
            ) : bulkFetching && selectedBrand && selectedModel ? (
              <YoutubeLiveFeed brand={selectedBrand} model={selectedModel.model_name} operation="fetch" />
            ) : opResult ? (
              <div className="lp-surface inline-flex items-center gap-2 px-4 h-9" style={{ borderRadius: '10px', background: opResult.kind === 'success' ? 'rgba(30,142,74,0.07)' : 'rgba(194,53,31,0.06)', borderColor: opResult.kind === 'success' ? 'rgba(30,142,74,0.30)' : 'rgba(194,53,31,0.30)' }}>
                {opResult.kind === 'success'
                  ? <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-done)] flex-shrink-0" />
                  : <XCircle className="w-3.5 h-3.5 text-[var(--color-error)] flex-shrink-0" />}
                <span className={cn('text-xs font-medium truncate',
                  opResult.kind === 'success' ? 'text-[var(--color-done)]' : 'text-[var(--color-error)]')}>
                  {opResult.message}
                </span>
              </div>
            ) : null}
          </div>

          {/* Controls cluster */}
          <div className="flex items-center gap-3 flex-shrink-0">
            {/* Skip-fetched toggle (relates to Fetch) */}
            <button type="button" role="switch" aria-checked={skipAlreadyFetched}
              aria-label="Skip already-fetched videos when fetching transcripts"
              onClick={() => setSkipAlreadyFetched(!skipAlreadyFetched)}
              className="flex items-center gap-2 select-none cursor-pointer group">
              <span className={cn('relative w-10 h-6 rounded-full transition-colors duration-200 flex-shrink-0 border',
                skipAlreadyFetched
                  ? 'bg-[var(--color-blue-primary)] border-[var(--color-blue-hover)]'
                  : 'bg-[var(--color-bg-elevated)] border-[var(--color-border)]')}>
                <span className={cn('absolute top-0.5 left-0.5 w-[18px] h-[18px] rounded-full bg-white shadow-sm transition-transform duration-200',
                  skipAlreadyFetched && 'translate-x-4')} />
              </span>
              <span className="text-xs font-medium text-[var(--color-text-muted)] group-hover:text-[var(--color-text-body)] hidden sm:inline whitespace-nowrap">
                Skip fetched
              </span>
            </button>

            {/* Fetch transcripts (secondary) */}
            <button onClick={handleBulkFetch} disabled={!hasPhone || bulkFetching || searching} title="Fetch transcripts for every registered video"
              className={cn('lp-btn-ghost flex items-center justify-center w-12 h-12 !rounded-full',
                bulkFetching && 'cursor-wait')}>
              {bulkFetching ? <Loader2 className="w-5 h-5 animate-spin" /> : <Download className="w-5 h-5" />}
            </button>

            {/* Search videos (primary) */}
            <button onClick={handleSearch} disabled={!hasPhone || searching || bulkFetching} title="Search YouTube for review videos"
              className={cn('lp-btn-blue flex items-center justify-center w-12 h-12 !rounded-full',
                searching && 'cursor-wait')}>
              {searching ? <Loader2 className="w-5 h-5 animate-spin" /> : <Search className="w-5 h-5" />}
            </button>
          </div>
        </div>

      </div>{/* end selector section */}

      {/* Floating menus */}
      {openMenu === 'brand' && !brandsQ.isLoading && brands.length > 0 && (
        <FloatingMenu anchorRef={brandRef} highlightKey={brandHL}>
          {filteredBrands.length === 0 ? (
            <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">No brands match “{brandSearch}”</div>
          ) : filteredBrands.map((brand, i) => (
            <button key={brand} data-hl={i === brandHL ? 'true' : undefined}
              onClick={() => handleBrandPick(brand)} onMouseEnter={() => setBrandHL(i)}
              className={cn('lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0 text-[var(--color-text-body)]',
                i === brandHL && 'lp-menu-item-active',
                selectedBrand === brand && 'text-[var(--color-text-primary)] font-medium')}>
              {brand}
            </button>
          ))}
        </FloatingMenu>
      )}
      {openMenu === 'model' && !modelsQ.isLoading && models.length > 0 && (
        <FloatingMenu anchorRef={modelRef} highlightKey={modelHL}>
          {filteredModels.length === 0 ? (
            <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">No models match “{modelSearch}”</div>
          ) : filteredModels.map((m, i) => (
            <button key={m.url_registry_id} data-hl={i === modelHL ? 'true' : undefined}
              onClick={() => handleModelPick(m)} onMouseEnter={() => setModelHL(i)}
              className={cn('lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0 flex items-center gap-2.5 text-[var(--color-text-body)]',
                i === modelHL && 'lp-menu-item-active',
                selectedModel?.model_name === m.model_name && 'text-[var(--color-text-primary)] font-medium')}>
              <StatusDot color={MODEL_COLOR_MAP[m.color] ?? 'pending'} size="sm" />
              <span className="flex-1 truncate">{m.model_name}</span>
            </button>
          ))}
        </FloatingMenu>
      )}

      {/* Persistent, classified errors for delete / ban / fetch actions. */}
      <div className="w-full sm:w-[90%] xl:w-[75%] mx-auto">
        <ErrorPanel filterContext="YouTube" />
      </div>

      {/* ── Video content area ─────────────────────────────────────────── */}
      <div ref={videoSectionRef}>

        {activeVideo ? (
          // Expanded view. The whole area is constrained to the SAME centered
          // width as the normal grid so it never goes full-bleed. Two rows:
          //   row 1 — transcript (left, narrower) + video (right, wider), equal height
          //   row 2 — the Videos grid, full width of this container, centered
          // The ExpandedVideoPanel stays mounted across both states (transcript
          // open/closed) so the iframe never remounts and restarts playback.
          <div className="w-full sm:w-[90%] xl:w-[75%] mx-auto flex flex-col gap-4">

            {/* Row 1 — transcript + video */}
            <div className={cn(
              showTranscript
                ? 'flex flex-col lg:flex-row gap-4'
                : 'flex flex-col gap-4',
            )}>

              {/* Transcript — LEFT, narrower, desktop only; height mirrors the
                  video panel exactly (measured), so it scrolls internally. */}
              {showTranscript && (
                <div className="hidden lg:block lg:w-[38%] lg:flex-shrink-0">
                  <TranscriptPanel
                    text={transcriptText} loading={transcriptLoading}
                    heightPx={videoPanelH}
                    onClose={() => { setTranscriptText(null); setTranscriptLoading(false) }}
                  />
                </div>
              )}

              {/* Video — RIGHT, wider */}
              <div className="flex-1 min-w-0">
                <ExpandedVideoPanel
                  panelRef={videoPanelRef}
                  video={activeVideo} onClose={handleCloseVideo}
                  onViewTranscript={handleViewTranscript} transcriptLoading={transcriptLoading}
                />
              </div>

              {/* Transcript on mobile only — stacked below the video */}
              {showTranscript && (
                <div className="lg:hidden">
                  <TranscriptPanel
                    text={transcriptText} loading={transcriptLoading}
                    onClose={() => { setTranscriptText(null); setTranscriptLoading(false) }}
                  />
                </div>
              )}

            </div>

            {/* Row 2 — Videos grid, full width of this container */}
            <VideoGridSection
              videos={videos} isLoading={videosQ.isLoading} isError={!!videosQ.isError}
              hasPhone={hasPhone} selectedModel={selectedModel}
              onPlay={handlePlayVideo} brand={selectedBrand!} modelName={selectedModel?.model_name ?? ''}
              compact
            />

          </div>

        ) : (
          // NORMAL GRID
          <div className="w-full sm:w-[90%] xl:w-[75%] mx-auto">
            <VideoGridSection
              videos={videos} isLoading={videosQ.isLoading} isError={!!videosQ.isError}
              hasPhone={hasPhone} selectedModel={selectedModel}
              onPlay={handlePlayVideo} brand={selectedBrand!} modelName={selectedModel?.model_name ?? ''}
            />
          </div>
        )}

      </div>

    </div>
  )
}

// ── Video Card ────────────────────────────────────────────────────────────────

function VideoCard({
  video, brand, modelName, onPlay, compact,
}: {
  video: VideoItem; brand: string; modelName: string
  onPlay: (v: VideoItem) => void
  compact?: boolean
}) {
  const toast       = useToast()
  const queryClient = useQueryClient()
  const [fetching,      setFetching]      = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting,      setDeleting]      = useState(false)
  const [confirmExclude, setConfirmExclude] = useState(false)   // exclude confirm open
  const [excluding,      setExcluding]      = useState(false)

  async function handleDelete() {
    setConfirmDelete(false); setDeleting(true)
    try {
      await adminApi(`/admin/youtube/video/${video.video_registry_id}`, { method: 'DELETE' })
      toast.success('Video removed')
      queryClient.invalidateQueries({ queryKey: ['yt-videos', brand, modelName] })
    } catch (err) {
      // Persistent classified error card instead of the generic "Delete failed".
      reportError(err, `/admin/youtube/video/${video.video_registry_id}`, { context: 'YouTube' })
      setDeleting(false)
    }
  }

  async function handleExclude() {
    // Exclude the video's underlying candidate: removes it from selection and
    // promotes the next-best candidate on the next search — with ZERO YouTube
    // search units (the ban-button replacement). Sticky: a re-filter can never
    // silently re-promote an excluded video.
    if (video.candidate_id == null) {
      toast.warning('No candidate link for this video — use Remove instead')
      setConfirmExclude(false)
      return
    }
    setConfirmExclude(false); setExcluding(true)
    try {
      await adminApi(`/admin/youtube/candidate/${video.candidate_id}/exclude`, {
        method: 'POST', body: { exclude: true },
      })
      toast.success('Excluded — next-best promoted on re-search')
      queryClient.invalidateQueries({ queryKey: ['yt-videos', brand, modelName] })
    } catch (err) {
      reportError(err, `/admin/youtube/candidate/${video.candidate_id}/exclude`, { context: 'YouTube' })
      setExcluding(false)
    }
  }

  async function handleFetchTranscript() {
    setFetching(true)
    try {
      await adminApi<FetchTranscriptResponse>('/admin/youtube/fetch-transcript', {
        method: 'POST', body: { video_registry_id: video.video_registry_id },
      })
      toast.success('Transcript fetched')
      queryClient.invalidateQueries({ queryKey: ['yt-videos', brand, modelName] })
    } catch (err) {
      // 409 "already in progress" is benign-informational — keep it as a toast
      // and don't raise a persistent card. Everything else gets the full card.
      if (err instanceof AdminApiError && err.status === 409) {
        toast.warning('Already in progress')
      } else {
        reportError(err, '/admin/youtube/fetch-transcript', { context: 'YouTube' })
      }
    } finally { setFetching(false) }
  }

  return (
    <div
      className={cn('lp-card flex flex-col overflow-hidden group transition-opacity duration-300',
        (deleting || excluding) && 'opacity-30 pointer-events-none')}
    >
      <div className="relative aspect-video bg-[var(--color-bg-elevated)]">
        <img
          src={`https://img.youtube.com/vi/${video.yt_video_id}/hqdefault.jpg`}
          alt={video.video_title}
          className="absolute inset-0 w-full h-full object-cover"
        />
        {/* Play overlay */}
        <button
          onClick={() => onPlay(video)}
          className="absolute inset-0 flex items-center justify-center text-white/50 hover:text-white transition-colors bg-black/20 hover:bg-black/10"
          aria-label="Play video"
        >
          <svg className={cn('drop-shadow-lg', compact ? 'w-8 h-8' : 'w-12 h-12')} viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </button>
        {/* Status badge */}
        <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-1 rounded-full bg-black/60 backdrop-blur-sm">
          <StatusDot color={STATUS_COLOR[video.status]} size="sm" />
          <span className="text-[10px] text-white/80">{STATUS_LABEL[video.status]}</span>
        </div>
        {/* Hover actions */}
        <div className="absolute bottom-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {(video.status === 'not_fetched' || video.status === 'failed') && (
            <button onClick={handleFetchTranscript} disabled={fetching} title="Fetch transcript"
              className="w-7 h-7 rounded-full bg-black/60 backdrop-blur-sm flex items-center justify-center text-white/70 hover:text-white transition-colors">
              <Download className="w-3.5 h-3.5" />
            </button>
          )}
          <a href={video.video_url} target="_blank" rel="noopener noreferrer" title="Open on YouTube"
            className="w-7 h-7 rounded-full bg-black/60 backdrop-blur-sm flex items-center justify-center text-white/70 hover:text-white transition-colors">
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button onClick={() => { setConfirmExclude(true); setConfirmDelete(false) }} title="Exclude this video (promote next-best on re-search, no re-search cost)"
            className="w-7 h-7 rounded-full bg-black/60 backdrop-blur-sm flex items-center justify-center text-white/70 hover:text-red-400 transition-colors">
            <Ban className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => { setConfirmDelete(true); setConfirmExclude(false) }} title="Remove this video"
            className="w-7 h-7 rounded-full bg-black/60 backdrop-blur-sm flex items-center justify-center text-white/70 hover:text-red-400 transition-colors">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {confirmDelete ? (
        <div className="px-3 py-2.5 flex items-center gap-2">
          <span className="flex-1 text-xs text-[var(--color-text-body)] truncate">Remove this video?</span>
          <button onClick={handleDelete}
            className="px-3 py-1 rounded-lg bg-[var(--color-error)] hover:brightness-110 text-white text-xs font-medium transition-all">
            Confirm
          </button>
          <button onClick={() => setConfirmDelete(false)}
            className="px-3 py-1 rounded-lg bg-[var(--color-bg-elevated)] hover:bg-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] text-xs transition-colors">
            Cancel
          </button>
        </div>
      ) : confirmExclude ? (
        <div className="px-3 py-2.5 flex flex-col gap-2">
          <span className="text-xs text-[var(--color-text-body)]">Exclude this video?</span>
          <span className="text-[11px] text-[var(--color-text-muted)] -mt-1">
            Drops it from selection and promotes the next-best candidate on re-search — no re-search cost.
          </span>
          <div className="flex items-center gap-2">
            <button onClick={handleExclude} title="Exclude this candidate for this phone"
              className="flex-1 px-2 py-1 rounded-lg bg-[var(--color-error)] hover:brightness-110 text-white text-xs font-medium transition-all">
              Exclude
            </button>
            <button onClick={() => setConfirmExclude(false)}
              className="px-2 py-1 rounded-lg bg-[var(--color-bg-elevated)] hover:bg-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] text-xs transition-colors">
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="px-3 py-2.5">
          <p className={cn('text-[var(--color-text-primary)] truncate leading-tight', compact ? 'text-xs' : 'text-sm')}
             title={video.video_title}>
            {video.video_title}
          </p>
          <p className="text-[11px] text-[var(--color-text-muted)] mt-1 truncate">
            {video.channel_name} · {video.language}
          </p>
        </div>
      )}
    </div>
  )
}
