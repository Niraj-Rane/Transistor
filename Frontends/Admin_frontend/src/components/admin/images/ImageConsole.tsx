'use client'

import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { getAccessToken } from '@/store/authStore'
import { reportError } from '@/store/errorStore'
import { ErrorPanel } from '@/components/admin/shared/ErrorPanel'
import { useToast } from '@/components/admin/shared/Toast'
import { cn } from '@/lib/utils'
import {
  ChevronDown, UploadCloud, Loader2, Check, X, Star,
  Link2, Columns2, Trash2, Maximize2,
} from 'lucide-react'
import {
  IMAGE_TYPE_LABELS,
  type IngestAngle,
  type IngestResponse,
  type QueueResponse,
  type StagingRow,
  type ColorsResponse,
} from '@/types/images'

const ADMIN_API = process.env.NEXT_PUBLIC_ADMIN_API_URL!

// ── committed phone (drives Brand + Model; carries the real model_id) ────────

interface CommittedPhone { model_id: number; brand: string; model_name: string }
interface PhonesResponse { phones: CommittedPhone[] }

const ANGLES: { value: IngestAngle; label: string }[] = [
  { value: 'front', label: 'Front' },
  { value: 'back', label: 'Back' },
  { value: 'front_back', label: 'Front & Back' },
  { value: 'other', label: 'Other' },
]

function fuzzyMatch(haystack: string, query: string): boolean {
  const h = haystack.toLowerCase()
  return query.toLowerCase().trim().split(/\s+/).filter(Boolean).every((t) => h.includes(t))
}

function typeLabel(id: number | null): string {
  if (id == null) return 'Unclassified'
  return IMAGE_TYPE_LABELS[id] ?? `Type ${id}`
}

// ── floating menu (portaled, escapes backdrop-filter stacking) ───────────────

function FloatingMenu({ anchorRef, children }: {
  anchorRef: React.RefObject<HTMLDivElement>
  children: React.ReactNode
}) {
  const [pos, setPos] = useState<{ left: number; width: number; top: number } | null>(null)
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
  if (!pos) return null
  return createPortal(
    <div data-img-menu className="lp-scene lp-menu p-2 max-h-72 overflow-y-auto panel-scroll-light"
      style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, zIndex: 9999 }}>
      {children}
    </div>,
    document.body,
  )
}

// ── searchable dropdown trigger (same look as the YouTube page) ──────────────

interface SearchableTriggerProps<T> {
  label: string; value: string | null
  isOpen: boolean; onToggle: () => void
  search: string; onSearch: (v: string) => void
  options: T[]; highlightIndex: number
  onHighlight: (i: number) => void; onSelect: (item: T) => void
  onClose: () => void; disabled?: boolean; loading?: boolean
}

function SearchableTrigger<T>({
  label, value, isOpen, onToggle, search, onSearch,
  options, highlightIndex, onHighlight, onSelect, onClose, disabled, loading,
}: SearchableTriggerProps<T>) {
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (isOpen) { const t = setTimeout(() => inputRef.current?.focus(), 0); return () => clearTimeout(t) }
  }, [isOpen])
  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation()
    if (e.key === 'ArrowDown') { e.preventDefault(); if (options.length) onHighlight((highlightIndex + 1) % options.length) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (options.length) onHighlight((highlightIndex - 1 + options.length) % options.length) }
    else if (e.key === 'Enter') { e.preventDefault(); const i = highlightIndex >= 0 ? highlightIndex : 0; if (options[i] != null) onSelect(options[i]) }
    else if (e.key === 'Escape') { e.preventDefault(); onClose() }
  }
  return (
    <div
      onClick={() => { if (!disabled && !loading) onToggle() }}
      className={cn(
        'lp-field relative flex items-center justify-between gap-3 w-full overflow-hidden px-5 h-14 text-base',
        disabled && 'lp-field-disabled',
        !disabled && !loading && 'cursor-pointer',
        loading && 'cursor-wait',
        (isOpen || value) && !disabled && !loading && 'lp-field-active',
      )}
    >
      {loading && <span className="absolute inset-0 lp-shimmer" />}
      {isOpen ? (
        <input
          ref={inputRef} value={search} onChange={(e) => onSearch(e.target.value)}
          placeholder={value ?? label} onClick={(e) => e.stopPropagation()} onKeyDown={handleKeyDown}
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

// A plain (non-search) dropdown trigger — used for Angle. Same field styling.
function PlainTrigger({ value, isOpen, onToggle }: {
  value: string; isOpen: boolean; onToggle: () => void
}) {
  return (
    <div
      onClick={onToggle}
      className={cn('lp-field relative flex items-center justify-between gap-3 w-full overflow-hidden px-5 h-14 text-base cursor-pointer',
        (isOpen) && 'lp-field-active')}
    >
      <span className="truncate text-[var(--color-text-primary)] font-medium">{value}</span>
      <ChevronDown className={cn('w-4 h-4 transition-transform flex-shrink-0',
        isOpen ? 'rotate-180 text-[var(--color-blue-primary)]' : 'text-[var(--color-text-muted)]')} />
    </div>
  )
}

// ── before / after viewer: side-by-side, each panel pan+zoom + fullscreen ────

function checkerStyle(): React.CSSProperties {
  return {
    backgroundImage:
      'linear-gradient(45deg,#e9edf5 25%,transparent 25%),linear-gradient(-45deg,#e9edf5 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e9edf5 75%),linear-gradient(-45deg,transparent 75%,#e9edf5 75%)',
    backgroundSize: '16px 16px',
    backgroundPosition: '0 0,0 8px,8px -8px,-8px 0',
  }
}

// Figma-style pan + zoom (scroll to zoom toward cursor, grab-drag to pan,
// double-click to reset). Ported from the Jarvis SourceFileViewer PanZoomImage
// so the feel matches the rest of the admin UI. `src` is a resolved image URL
// (blob: for auth-protected images, or a direct URL).
const _MIN_SCALE = 0.2
const _MAX_SCALE = 8
const _ZOOM_IN = 1.1
const _ZOOM_OUT = 0.9

function PanZoomImage({ src, alt, onImgLoad }: { src: string; alt: string; onImgLoad?: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const scaleRef = useRef(1)
  const offsetRef = useRef({ x: 0, y: 0 })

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
    const rect = el.getBoundingClientRect()
    const mouseX = e.clientX - rect.left
    const mouseY = e.clientY - rect.top
    const factor = e.deltaY < 0 ? _ZOOM_IN : _ZOOM_OUT
    const prevScale = scaleRef.current
    const prevOffset = offsetRef.current
    const newScale = Math.min(_MAX_SCALE, Math.max(_MIN_SCALE, prevScale * factor))
    const scaleChange = newScale / prevScale
    const newOffset = {
      x: mouseX - scaleChange * (mouseX - prevOffset.x),
      y: mouseY - scaleChange * (mouseY - prevOffset.y),
    }
    scaleRef.current = newScale
    offsetRef.current = newOffset
    setScale(newScale)
    setOffset(newOffset)
  }, [])

  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(true)
    dragStart.current = { x: e.clientX, y: e.clientY, ox: offsetRef.current.x, oy: offsetRef.current.y }
  }, [])

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragging || !dragStart.current) return
    const newOffset = {
      x: dragStart.current.ox + (e.clientX - dragStart.current.x),
      y: dragStart.current.oy + (e.clientY - dragStart.current.y),
    }
    offsetRef.current = newOffset
    setOffset(newOffset)
  }, [dragging])

  const handleMouseUp = useCallback(() => { setDragging(false); dragStart.current = null }, [])
  const reset = useCallback(() => {
    scaleRef.current = 1; offsetRef.current = { x: 0, y: 0 }
    setScale(1); setOffset({ x: 0, y: 0 })
  }, [])

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onDoubleClick={reset}
      style={{ overflow: 'hidden', width: '100%', height: '100%', position: 'absolute', inset: 0, cursor: dragging ? 'grabbing' : 'grab' }}
    >
      <div style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, transformOrigin: '0 0', position: 'absolute', inset: 0, userSelect: 'none' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} draggable={false} onLoad={onImgLoad}
          style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
      </div>
    </div>
  )
}

// Resolves an auth-protected image to a blob: URL, then renders it with pan+zoom.
function AuthPanZoomImage({ src, alt }: { src: string; alt: string }) {
  const needsAuth = src.startsWith(ADMIN_API)
  const [resolved, setResolved] = useState<string | null>(needsAuth ? null : src)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!needsAuth) { setResolved(src); return }
    let revoked: string | null = null
    let active = true
    setResolved(null); setFailed(false)
    ;(async () => {
      try {
        const token = getAccessToken()
        const res = await fetch(src, { headers: token ? { Authorization: `Bearer ${token}` } : undefined })
        if (!res.ok) throw new Error(String(res.status))
        const blob = await res.blob()
        if (!active) return
        const obj = URL.createObjectURL(blob)
        revoked = obj
        setResolved(obj)
      } catch { if (active) setFailed(true) }
    })()
    return () => { active = false; if (revoked) URL.revokeObjectURL(revoked) }
  }, [src, needsAuth])

  if (failed) return <div className="absolute inset-0 flex items-center justify-center text-[10px] text-[var(--color-text-disabled)]">image unavailable</div>
  if (!resolved) return <div className="absolute inset-0 flex items-center justify-center"><Loader2 className="w-5 h-5 animate-spin text-[var(--color-text-disabled)]" /></div>
  return <PanZoomImage src={resolved} alt={alt} />
}

// One labelled panel (Before or After): pan+zoom viewer + a fullscreen button
// that opens THIS image alone in a fullscreen pan+zoom overlay.
function ImagePanel({ src, label }: { src: string; label: string }) {
  const [fs, setFs] = useState(false)
  useEffect(() => {
    if (!fs) return
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setFs(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fs])

  return (
    <div className="relative rounded-xl overflow-hidden border border-[var(--color-border)]" style={{ ...checkerStyle(), aspectRatio: '3 / 4' }}>
      <AuthPanZoomImage src={src} alt={label} />
      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-black/60 text-white text-[10px] pointer-events-none z-[2]">{label}</span>
      <button onClick={() => setFs(true)} title={`Fullscreen ${label}`}
        className="absolute top-2 right-2 w-7 h-7 rounded-md bg-black/50 text-white flex items-center justify-center hover:bg-black/70 z-[2]">
        <Maximize2 className="w-3.5 h-3.5" />
      </button>
      <span className="absolute bottom-2 inset-x-0 text-center text-[10px] text-[var(--color-text-disabled)] pointer-events-none">scroll to zoom · drag to pan · double-click to reset</span>

      {fs && createPortal(
        <div className="fixed inset-0 z-[10000] bg-black/85 flex flex-col">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="px-2 py-0.5 rounded-full bg-white/10 text-white text-xs">{label}</span>
            <button onClick={() => setFs(false)} className="w-9 h-9 rounded-full bg-white/10 text-white flex items-center justify-center hover:bg-white/20">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="flex-1 min-h-0 relative m-4 rounded-xl overflow-hidden" style={checkerStyle()}>
            <AuthPanZoomImage src={src} alt={label} />
          </div>
          <p className="text-center text-xs text-white/60 pb-4">scroll to zoom · drag to pan · double-click to reset · Esc to close</p>
        </div>,
        document.body,
      )}
    </div>
  )
}

function BeforeAfter({ before, after }: { before: string; after: string }) {
  // The admin supplies an already-transparent image; we only show the single
  // CROPPED result (pan+zoom + fullscreen). `before` is accepted for API
  // compatibility but not shown.
  void before
  return (
    <div className="max-w-sm mx-auto">
      <ImagePanel src={after} label="Cropped result" />
    </div>
  )
}

// A pending item the admin has dropped/added but NOT yet confirmed for processing.
interface PendingItem {
  id: string
  kind: 'file' | 'url'
  file?: File
  url?: string
  objectUrl: string   // for preview (createObjectURL for files, the url itself for urls)
  name: string
}

// ── main console ─────────────────────────────────────────────────────────────

export function ImageConsole() {
  const toast = useToast()

  // Left panel mapping (drives ingest defaults). model carries the real model_id.
  const [phone, setPhone] = useState<CommittedPhone | null>(null)
  const [brand, setBrand] = useState<string | null>(null)
  const [angle, setAngle] = useState<IngestAngle>('front')
  const [color, setColor] = useState<string | null>(null)

  const [openMenu, setOpenMenu] = useState<'brand' | 'model' | 'angle' | 'color' | null>(null)
  const [brandSearch, setBrandSearch] = useState('')
  const [modelSearch, setModelSearch] = useState('')
  const [colorSearch, setColorSearch] = useState('')
  const [brandHL, setBrandHL] = useState(0)
  const [modelHL, setModelHL] = useState(0)
  const [colorHL, setColorHL] = useState(0)
  const brandRef = useRef<HTMLDivElement>(null)
  const modelRef = useRef<HTMLDivElement>(null)
  const angleRef = useRef<HTMLDivElement>(null)
  const colorRef = useRef<HTMLDivElement>(null)

  const [dragOver, setDragOver] = useState(false)
  const [urlValue, setUrlValue] = useState('')
  const [pending, setPending] = useState<PendingItem[]>([])   // awaiting confirm
  const [ingesting, setIngesting] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // ── committed phones (drives Brand + Model dropdowns, carries model_id) ────
  const phonesQ = useQuery({
    queryKey: ['img-committed-phones'],
    queryFn: () => adminApi<PhonesResponse>('/admin/embeddings/phones', { query: { limit: 500 } }),
    staleTime: 5 * 60 * 1000,
  })
  const phones = phonesQ.data?.phones ?? []

  // Distinct brands from the committed list.
  const brands = useMemo(() => {
    const s = new Set<string>()
    for (const p of phones) if (p.brand) s.add(p.brand)
    return [...s].sort()
  }, [phones])

  // Models for the chosen brand.
  const models = useMemo(
    () => (brand ? phones.filter((p) => p.brand === brand) : []),
    [phones, brand],
  )

  // model_id is now carried directly by the selected phone — no fragile lookup.
  const modelId = phone?.model_id ?? null

  const colorsQ = useQuery({
    queryKey: ['img-colors', modelId],
    queryFn: () => adminApi<ColorsResponse>(`/images/colors/${modelId}`),
    enabled: modelId != null,
  })
  const colors = colorsQ.data?.colors ?? []

  const fBrands = useMemo(() => brandSearch.trim() ? brands.filter((b) => fuzzyMatch(b, brandSearch)) : brands, [brands, brandSearch])
  const fModels = useMemo(() => modelSearch.trim() ? models.filter((m) => fuzzyMatch(m.model_name, modelSearch)) : models, [models, modelSearch])
  const fColors = useMemo(() => colorSearch.trim() ? colors.filter((c) => fuzzyMatch(c, colorSearch)) : colors, [colors, colorSearch])

  useEffect(() => {
    if (openMenu !== 'brand') setBrandSearch('')
    if (openMenu !== 'model') setModelSearch('')
    if (openMenu !== 'color') setColorSearch('')
    if (openMenu === 'brand') setBrandHL(0)
    if (openMenu === 'model') setModelHL(0)
    if (openMenu === 'color') setColorHL(0)
  }, [openMenu])
  useEffect(() => { setBrandHL(0) }, [brandSearch])
  useEffect(() => { setModelHL(0) }, [modelSearch])
  useEffect(() => { setColorHL(0) }, [colorSearch])

  useEffect(() => {
    if (!openMenu) return
    function handleClick(e: MouseEvent) {
      const target = e.target as Node
      if ([brandRef, modelRef, angleRef, colorRef].every((r) => !r.current?.contains(target))) {
        for (const el of document.querySelectorAll('[data-img-menu]')) { if (el.contains(target)) return }
        setOpenMenu(null)
      }
    }
    const t = setTimeout(() => document.addEventListener('mousedown', handleClick), 0)
    return () => { clearTimeout(t); document.removeEventListener('mousedown', handleClick) }
  }, [openMenu])

  // ── queue ────────────────────────────────────────────────────────────────
  const queueQ = useQuery({
    queryKey: ['img-queue'],
    queryFn: () => adminApi<QueueResponse>('/images/queue', {}),
    refetchInterval: ingesting ? 2500 : false,
  })
  const queue: StagingRow[] = queueQ.data?.images ?? []
  function refetchQueue() { queueQ.refetch() }

  // ── ingest (multipart — adminApi can't do FormData, so raw fetch) ──────────
  async function postIngest(form: FormData): Promise<IngestResponse> {
    const token = getAccessToken()
    const res = await fetch(`${ADMIN_API}/images/ingest`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: form,
    })
    if (!res.ok) {
      let detail = `ingest failed (${res.status})`
      try { const j = await res.json(); detail = (j?.detail as string) ?? detail } catch {}
      throw new Error(detail)
    }
    return res.json()
  }

  function baseForm(): FormData {
    const f = new FormData()
    f.append('angle', angle)
    if (modelId != null) f.append('model_id', String(modelId))
    if (color) f.append('color', color)
    return f
  }

  // ── staging pending items (drop/add → preview → confirm) ───────────────────
  function addPendingFiles(files: File[]) {
    const imgs = files.filter((f) => f.type.startsWith('image/'))
    if (!imgs.length) { toast.warning('Only image files are accepted'); return }
    setPending((prev) => [
      ...prev,
      ...imgs.map((file) => ({
        id: crypto.randomUUID(), kind: 'file' as const, file,
        objectUrl: URL.createObjectURL(file), name: file.name,
      })),
    ])
  }
  function addPendingUrl(url: string) {
    const clean = url.trim()
    if (!/^https?:\/\//i.test(clean)) { toast.warning('Enter a valid image URL'); return }
    setPending((prev) => [
      ...prev,
      { id: crypto.randomUUID(), kind: 'url', url: clean, objectUrl: clean, name: clean },
    ])
    setUrlValue('')
  }
  function removePending(id: string) {
    setPending((prev) => {
      const item = prev.find((p) => p.id === id)
      if (item?.kind === 'file') URL.revokeObjectURL(item.objectUrl)
      return prev.filter((p) => p.id !== id)
    })
  }

  // Confirm → actually process every pending item through the pipeline.
  const confirmAll = useCallback(async () => {
    if (pending.length === 0) return
    setIngesting(true)
    let ok = 0
    try {
      for (const item of pending) {
        const form = baseForm()
        if (item.kind === 'file' && item.file) form.append('file', item.file, item.name)
        else if (item.kind === 'url' && item.url) form.append('source_url', item.url)
        try { await postIngest(form); ok++ }
        catch (err) { reportError(err, '/images/ingest', { context: 'Images' }) }
      }
      if (ok) toast.success(`Processed ${ok} image${ok === 1 ? '' : 's'}`)
      // clear pending previews
      setPending((prev) => { prev.forEach((p) => { if (p.kind === 'file') URL.revokeObjectURL(p.objectUrl) }); return [] })
      refetchQueue()
    } finally { setIngesting(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, angle, color, modelId])

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files ?? []).filter((f) => f.type.startsWith('image/'))
    if (files.length) { addPendingFiles(files); return }
    const uri = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
    if (uri && /^https?:\/\//i.test(uri.trim())) addPendingUrl(uri.trim())
    else toast.warning('Drop an image file or an image URL')
  }

  // ── queue row actions ──────────────────────────────────────────────────────
  async function approve(row: StagingRow, makePrimary: boolean) {
    setBusyId(row.staging_id)
    try {
      await adminApi('/images/approve', { method: 'POST', body: { staging_id: row.staging_id, make_primary: makePrimary } })
      toast.success(makePrimary ? 'Approved as primary' : 'Approved & uploaded')
      refetchQueue()
    } catch (err) { reportError(err, '/images/approve', { context: 'Images' }) }
    finally { setBusyId(null) }
  }
  async function deny(row: StagingRow) {
    setBusyId(row.staging_id)
    try {
      await adminApi('/images/deny', { method: 'POST', body: { staging_id: row.staging_id } })
      toast.success('Discarded')
      refetchQueue()
    } catch (err) { reportError(err, '/images/deny', { context: 'Images' }) }
    finally { setBusyId(null) }
  }

  function pickBrand(b: string) { setBrand(b); setPhone(null); setColor(null); setOpenMenu('model') }
  function pickModel(p: CommittedPhone) { setPhone(p); setColor(null); setOpenMenu(null) }
  function pickColor(c: string) { setColor(c); setOpenMenu(null) }
  function pickAngle(a: IngestAngle) { setAngle(a); setOpenMenu(null) }

  const previewUrl = (id: number) => `${ADMIN_API}/images/preview/${id}`
  const originalUrl = (id: number) => `${ADMIN_API}/images/original/${id}`
  const angleLabel = ANGLES.find((a) => a.value === angle)?.label ?? 'Front'

  // Right-column content: pending confirm view, or single result, or empty prompt.
  const hasPending = pending.length > 0
  const singleQueue = queue.length === 1
  const multiQueue = queue.length > 1

  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 pt-[7vh] pb-16 min-h-[calc(100vh-3rem)]">

      {/* Title */}
      <header className="text-center mb-8">
        <span className="lp-warm-chip">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
          Stage&nbsp;5 · Media ingestion
        </span>
        <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
          Images
        </h1>
        <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-xl mx-auto" style={{ textWrap: 'pretty' }}>
          Drop already background-removed phone renders or image URLs, confirm, and the pipeline tight-crops them. Only approved images reach the catalog.
        </p>
      </header>

      <div className="max-w-5xl mx-auto mb-4">
        <ErrorPanel filterContext="Images" />
      </div>

      {/* LEFT: selectors · RIGHT: drop box / pending / result */}
      <div className="max-w-5xl mx-auto flex flex-col lg:flex-row gap-5 items-start">

        {/* ── LEFT: stacked selectors ─────────────────────────────────────── */}
        <div className="w-full lg:w-80 flex-shrink-0 lp-control-group p-3 flex flex-col gap-2.5">
          <p className="text-[10px] uppercase tracking-wider text-[var(--color-text-disabled)] px-1">
            Mapping <span className="normal-case">(optional — or map later)</span>
          </p>

          <div ref={brandRef}>
            <SearchableTrigger
              label="Select Brand" value={brand}
              isOpen={openMenu === 'brand'} onToggle={() => setOpenMenu(openMenu === 'brand' ? null : 'brand')}
              search={brandSearch} onSearch={setBrandSearch}
              options={fBrands} highlightIndex={brandHL} onHighlight={setBrandHL}
              onSelect={pickBrand} onClose={() => setOpenMenu(null)} loading={phonesQ.isLoading}
            />
          </div>
          <div ref={modelRef}>
            <SearchableTrigger
              label="Select Model" value={phone?.model_name ?? null}
              isOpen={openMenu === 'model'} onToggle={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
              search={modelSearch} onSearch={setModelSearch}
              options={fModels} highlightIndex={modelHL} onHighlight={setModelHL}
              onSelect={pickModel} onClose={() => setOpenMenu(null)}
              disabled={!brand}
            />
          </div>

          {/* Angle — now a dropdown */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-[var(--color-text-disabled)] px-1">Angle</span>
            <div ref={angleRef}>
              <PlainTrigger value={angleLabel} isOpen={openMenu === 'angle'}
                onToggle={() => setOpenMenu(openMenu === 'angle' ? null : 'angle')} />
            </div>
          </div>

          <div ref={colorRef}>
            <SearchableTrigger
              label={phone ? 'Select Colour' : 'Colour (pick a model first)'} value={color}
              isOpen={openMenu === 'color'} onToggle={() => setOpenMenu(openMenu === 'color' ? null : 'color')}
              search={colorSearch} onSearch={setColorSearch}
              options={fColors} highlightIndex={colorHL} onHighlight={setColorHL}
              onSelect={pickColor} onClose={() => setOpenMenu(null)}
              disabled={!phone} loading={!!phone && colorsQ.isLoading}
            />
          </div>

          <p className="text-[11px] text-[var(--color-text-muted)] px-1 mt-1">
            Set these to auto-map images you process now. Leave empty to map each image later in the queue.
          </p>
        </div>

        {/* ── RIGHT: drop box → pending confirm → single result ──────────────── */}
        <div className="flex-1 min-w-0 w-full">
          {hasPending ? (
            // PENDING CONFIRM VIEW — verify before processing.
            <div className="lp-surface p-4 flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-wider text-[var(--color-text-muted)]">
                  Confirm {pending.length} image{pending.length === 1 ? '' : 's'} before processing
                </span>
                <button onClick={() => { pending.forEach((p) => p.kind === 'file' && URL.revokeObjectURL(p.objectUrl)); setPending([]) }}
                  className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-error)]">Clear all</button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {pending.map((item) => (
                  <div key={item.id} className="relative group rounded-xl overflow-hidden border border-[var(--color-border)]" style={{ ...checkerStyle(), aspectRatio: '3 / 4' }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={item.objectUrl} alt={item.name} className="absolute inset-0 w-full h-full object-contain" />
                    <button onClick={() => removePending(item.id)}
                      title="Remove" className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <span className="absolute bottom-0 inset-x-0 px-2 py-1 bg-black/50 text-white text-[10px] truncate">{item.name}</span>
                  </div>
                ))}
                {/* add more */}
                <button onClick={() => fileInputRef.current?.click()}
                  className="rounded-xl border-2 border-dashed border-[var(--color-border)] hover:border-[var(--color-blue-primary)]/40 flex flex-col items-center justify-center gap-1 text-[var(--color-text-muted)]" style={{ aspectRatio: '3 / 4' }}>
                  <UploadCloud className="w-5 h-5" />
                  <span className="text-[11px]">Add more</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button onClick={confirmAll} disabled={ingesting}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium bg-[var(--color-blue-primary)] text-white hover:brightness-110 disabled:opacity-50 transition-all">
                  {ingesting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  Confirm &amp; process {pending.length} image{pending.length === 1 ? '' : 's'}
                </button>
              </div>
              <p className="text-[11px] text-[var(--color-text-muted)]">
                Check these are the right images{modelId != null ? ` for ${phone?.model_name}` : ''}. Each image is tight-cropped — nothing is uploaded until you approve.
              </p>
            </div>
          ) : singleQueue ? (
            // SINGLE RESULT — shown in place, on the right.
            <QueueCard
              row={queue[0]} busy={busyId === queue[0].staging_id}
              previewUrl={previewUrl(queue[0].staging_id)}
              originalUrl={originalUrl(queue[0].staging_id)}
              onApprove={approve} onDeny={deny}
              footer={
                // Kept functionally identical to the 0-item and 2+-item states
                // (drag-and-drop file, click to browse, or paste a URL) —
                // previously this was just a click-to-browse button, so dropping
                // a file or pasting a URL silently did nothing once exactly one
                // image was staged.
                <div className="mt-1 flex flex-col gap-2">
                  <div
                    onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={onDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={cn(
                      'w-full flex items-center justify-center gap-2 px-3 py-3 rounded-lg text-sm border-2 border-dashed cursor-pointer transition-colors',
                      dragOver
                        ? 'border-[var(--color-blue-primary)] bg-[var(--color-blue-primary)]/5 text-[var(--color-blue-primary)]'
                        : 'border-[var(--color-border)] text-[var(--color-text-muted)] hover:border-[var(--color-blue-primary)]/40 hover:text-[var(--color-text-body)]',
                    )}
                  >
                    <UploadCloud className="w-4 h-4" /> Drop another image, or click to add
                  </div>
                  <div className="relative" onClick={(e) => e.stopPropagation()}>
                    <Link2 className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--color-text-disabled)]" />
                    <input
                      type="url" value={urlValue} onChange={(e) => setUrlValue(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') addPendingUrl(urlValue) }}
                      placeholder="…or paste an image URL"
                      className="w-full pl-8 pr-2 py-1.5 rounded-md bg-[var(--color-bg-base)] border border-[var(--color-border)] text-xs text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none focus:border-[var(--color-blue-primary)]/50"
                    />
                  </div>
                </div>
              }
            />
          ) : (
            // EMPTY DROP BOX
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                'relative min-h-[22rem] rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-3 px-6 py-10 text-center cursor-pointer transition-colors',
                dragOver
                  ? 'border-[var(--color-blue-primary)] bg-[var(--color-blue-primary)]/5'
                  : 'border-[var(--color-border)] hover:border-[var(--color-blue-primary)]/40 hover:bg-[var(--lp-accent-soft)]',
              )}
            >
              <div className={cn('w-16 h-16 rounded-2xl flex items-center justify-center transition-colors',
                dragOver ? 'bg-[var(--color-blue-primary)]/15 text-[var(--color-blue-primary)]' : 'lp-surface text-[var(--color-text-muted)]')}>
                <UploadCloud className="w-8 h-8" />
              </div>
              <div>
                <p className="text-lg font-medium text-[var(--color-text-primary)]">Drop images or URLs here</p>
                <p className="text-sm text-[var(--color-text-muted)] mt-1">
                  Drag from Google, drop files, or click to browse · jpg / png / webp / avif
                </p>
              </div>

              <div className="w-full max-w-md mt-2 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                <div className="relative flex-1">
                  <Link2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--color-text-disabled)]" />
                  <input type="url" value={urlValue} onChange={(e) => setUrlValue(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') addPendingUrl(urlValue) }}
                    placeholder="…or paste an image URL"
                    className="w-full pl-9 pr-3 py-2 rounded-lg bg-[var(--color-bg-base)] border border-[var(--color-border)] text-sm text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none focus:border-[var(--color-blue-primary)]/50" />
                </div>
                <button onClick={() => addPendingUrl(urlValue)} disabled={!urlValue.trim()}
                  className="px-3 py-2 rounded-lg text-sm font-medium bg-[var(--color-blue-primary)]/15 text-[var(--color-blue-primary)] border border-[var(--color-blue-primary)]/30 hover:bg-[var(--color-blue-primary)]/25 disabled:opacity-50">
                  Add
                </button>
              </div>
            </div>
          )}

          {/* Hidden file input, shared by drop box / add-more / single-result */}
          <input ref={fileInputRef} type="file" accept="image/*" multiple hidden
            onChange={(e) => { const fs = Array.from(e.target.files ?? []); if (fs.length) addPendingFiles(fs); e.target.value = '' }} />
        </div>
      </div>

      {/* Floating menus */}
      {openMenu === 'brand' && !phonesQ.isLoading && brands.length > 0 && (
        <FloatingMenu anchorRef={brandRef}>
          {fBrands.length === 0 ? (
            <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">No brands match “{brandSearch}”</div>
          ) : fBrands.map((b, i) => (
            <button key={b} data-hl={i === brandHL ? 'true' : undefined} onClick={() => pickBrand(b)} onMouseEnter={() => setBrandHL(i)}
              className={cn('lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0 text-[var(--color-text-body)]',
                i === brandHL && 'lp-menu-item-active', brand === b && 'text-[var(--color-text-primary)] font-medium')}>
              {b}
            </button>
          ))}
        </FloatingMenu>
      )}
      {openMenu === 'model' && brand && models.length > 0 && (
        <FloatingMenu anchorRef={modelRef}>
          {fModels.length === 0 ? (
            <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">No models match “{modelSearch}”</div>
          ) : fModels.map((m, i) => (
            <button key={m.model_id} data-hl={i === modelHL ? 'true' : undefined} onClick={() => pickModel(m)} onMouseEnter={() => setModelHL(i)}
              className={cn('lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0 text-[var(--color-text-body)]',
                i === modelHL && 'lp-menu-item-active', phone?.model_id === m.model_id && 'text-[var(--color-text-primary)] font-medium')}>
              {m.model_name}
            </button>
          ))}
        </FloatingMenu>
      )}
      {openMenu === 'angle' && (
        <FloatingMenu anchorRef={angleRef}>
          {ANGLES.map((a) => (
            <button key={a.value} onClick={() => pickAngle(a.value)}
              className={cn('lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0 text-[var(--color-text-body)]',
                angle === a.value && 'lp-menu-item-active text-[var(--color-text-primary)] font-medium')}>
              {a.label}
            </button>
          ))}
        </FloatingMenu>
      )}
      {openMenu === 'color' && !colorsQ.isLoading && colors.length > 0 && (
        <FloatingMenu anchorRef={colorRef}>
          {fColors.length === 0 ? (
            <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">No colours match “{colorSearch}”</div>
          ) : fColors.map((c, i) => (
            <button key={c} data-hl={i === colorHL ? 'true' : undefined} onClick={() => pickColor(c)} onMouseEnter={() => setColorHL(i)}
              className={cn('lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0 text-[var(--color-text-body)]',
                i === colorHL && 'lp-menu-item-active', color === c && 'text-[var(--color-text-primary)] font-medium')}>
              {c}
            </button>
          ))}
        </FloatingMenu>
      )}

      {/* ── MULTI QUEUE (only when >1) ─────────────────────────────────────── */}
      {multiQueue && (
        <div className="max-w-5xl mx-auto mt-10">
          <div className="flex items-center gap-2 text-[var(--color-text-muted)] mb-4">
            <Columns2 className="w-4 h-4" />
            <span className="text-xs uppercase tracking-wider">Awaiting review · {queue.length}</span>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {queue.map((row) => (
              <QueueCard key={row.staging_id} row={row} busy={busyId === row.staging_id}
                previewUrl={previewUrl(row.staging_id)} originalUrl={originalUrl(row.staging_id)}
                onApprove={approve} onDeny={deny} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ── one queue card: before/after + metadata + actions ────────────────────────

function QueueCard({
  row, busy, previewUrl, originalUrl, onApprove, onDeny, footer,
}: {
  row: StagingRow
  busy: boolean
  previewUrl: string
  originalUrl: string
  onApprove: (r: StagingRow, primary: boolean) => void
  onDeny: (r: StagingRow) => void
  footer?: React.ReactNode
}) {
  // "Before" is the true original we stored on the backend (works for file drops
  // and URLs alike). If it's somehow gone, AuthImage shows an 'unavailable' note.
  const before = originalUrl
  const mapped = row.model_id != null && row.color != null && row.image_type_id != null

  return (
    <div className="lp-surface p-4 flex flex-col gap-3">
      <BeforeAfter before={before} after={previewUrl} />

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={cn('px-2 py-0.5 rounded-full',
          row.image_type_id != null
            ? 'bg-[var(--color-done)]/12 text-[var(--color-done)]'
            : 'bg-[var(--color-partial)]/12 text-[var(--color-partial)]')}>
          {typeLabel(row.image_type_id)}
        </span>
        <span className="px-2 py-0.5 rounded-full lp-surface text-[var(--color-text-muted)]">{row.color || 'no colour'}</span>
        <span className="px-2 py-0.5 rounded-full lp-surface text-[var(--color-text-muted)]">
          {row.model_id != null ? `model ${row.model_id}` : 'unmapped'}
        </span>
        {row.width && row.height && (<span className="text-[var(--color-text-disabled)]">{row.width}×{row.height}</span>)}
        {row.short_hash && (<span className="text-[var(--color-text-disabled)] font-mono ml-auto">{row.short_hash}</span>)}
      </div>

      {!mapped && (
        <p className="text-[11px] text-[var(--color-partial)] -mt-1">
          Set model, colour and image type in the panel before approving.
        </p>
      )}

      <div className="flex items-center gap-1.5">
        <button onClick={() => onApprove(row, false)} disabled={busy || !mapped}
          title={mapped ? 'Approve & upload' : 'Map model + colour + type first'}
          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-40 bg-[var(--color-done)]/15 text-[var(--color-done)] border border-[var(--color-done)]/30 hover:bg-[var(--color-done)]/25">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Approve
        </button>
        <button onClick={() => onApprove(row, true)} disabled={busy || !mapped}
          title="Approve as primary for this colour"
          className="flex items-center justify-center px-2.5 py-2 rounded-lg text-sm transition-colors disabled:opacity-40 lp-surface text-[var(--color-text-muted)] border border-transparent hover:text-[var(--lp-gold)]">
          <Star className="w-4 h-4" />
        </button>
        <button onClick={() => onDeny(row)} disabled={busy} title="Discard"
          className="flex items-center justify-center px-2.5 py-2 rounded-lg text-sm transition-colors disabled:opacity-40 lp-surface text-[var(--color-text-muted)] border border-transparent hover:text-[var(--color-error)]">
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      {footer}
    </div>
  )
}
