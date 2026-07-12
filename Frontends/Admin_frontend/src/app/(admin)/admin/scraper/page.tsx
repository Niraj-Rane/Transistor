'use client'

import { useState, useCallback, useRef, useEffect, useMemo, Fragment } from 'react'
import { createPortal } from 'react-dom'
import { useQueryClient, useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useAdminStore } from '@/store/adminStore'
import { reportError } from '@/store/errorStore'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { ScrapedSourcesSection } from '@/components/admin/scraper/ScrapedSourcesSection'
import { useRegisterCopilotField } from '@/components/admin/jarvis/copilot/useRegisterCopilotField'
import { cn } from '@/lib/utils'
import { AlertTriangle, CheckCircle, XCircle, ChevronDown, Pickaxe, Loader2 } from 'lucide-react'

// Flexible, case-insensitive substring match. "s25" matches "Galaxy S25 Ultra 5G".
// Spaces in the query are each required (AND), so "ultra 5g" also matches.
function fuzzyMatch(haystack: string, query: string): boolean {
  const h = haystack.toLowerCase()
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return terms.every((t) => h.includes(t))
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface BrandsResponse { brands: string[] }
interface ModelItem {
  model_name:      string
  url_registry_id: number
  color:           'red' | 'orange' | 'yellow' | 'green'
}
interface ModelsResponse { models: ModelItem[] }
type SiteStatus = 'not_scraped' | 'currently_scraping' | 'scraped_raw' | 'stored_mainDB'
interface SiteItem {
  site_name:    string
  display_name: string
  status:       SiteStatus
  badge_color:  string
}
interface SitesResponse { sites: SiteItem[] }

interface ScrapeRequest  { brand: string; model_name: string; site_name: string }
interface ScrapeSuccess  { success: true; execution_id: number; message: string }

type ScrapeState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'success'; data: ScrapeSuccess; model_name: string; site_name: string }
  | { kind: 'error';   message: string }

const MODEL_COLOR_MAP: Record<ModelItem['color'], StatusColor> = {
  red: 'error', orange: 'partial', yellow: 'raw', green: 'done',
}
const SITE_COLOR_MAP: Record<SiteStatus, StatusColor> = {
  not_scraped: 'error', currently_scraping: 'running', scraped_raw: 'raw', stored_mainDB: 'done',
}

// ── Real-time scrape progress (polls /admin/scrape/progress) ───────────────────────

const STEP_LABELS: Record<string, string> = {
  calling_firecrawl:   'Calling Firecrawl API',
  processing_response: 'Processing page content',
  uploading_files:     'Uploading to storage',
  writing_to_database: 'Writing to database',
}

interface ProgressResponse { current_step: string | null }

function ScrapingLiveFeed({ anchorRef, brand, model, site }: {
  anchorRef: React.RefObject<HTMLDivElement>
  brand: string; model: string; site: string
}) {
  const [steps,      setSteps]      = useState<string[]>([])
  const [isExpanded, setIsExpanded] = useState(false)
  const seenRef = useRef<Set<string>>(new Set())
  // Measured position of the anchor, so the portaled box sits exactly where the
  // inline status box would have. Re-measured on resize/scroll.
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null)

  useEffect(() => {
    function measure() {
      const el = anchorRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      setPos({ left: rect.left, top: rect.top, width: rect.width })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [anchorRef])

  useEffect(() => {
    let active = true
    seenRef.current.clear()
    setSteps([])

    async function poll() {
      while (active) {
        try {
          const res = await adminApi<ProgressResponse>('/admin/scrape/progress', {
            query: { brand, model_name: model, site_name: site },
          })
          if (res.current_step && !seenRef.current.has(res.current_step)) {
            seenRef.current.add(res.current_step)
            setSteps(prev => [...prev, res.current_step!])
          }
        } catch {
          // network hiccup — keep polling
        }
        if (active) await new Promise<void>(r => setTimeout(r, 3000))
      }
    }

    poll()
    return () => { active = false }
  }, [brand, model, site])

  const activeStep     = steps.at(-1)
  const activeLabel    = activeStep ? (STEP_LABELS[activeStep] ?? activeStep) : 'Initializing scrape job'
  const completedSteps = steps.slice(0, -1)

  if (!pos) return null

  // Portaled to body with a high z-index so it paints above the scraped-sources
  // section below (which establishes its own stacking context via backdrop-filter
  // and would otherwise cover an inline overlay regardless of its z-index).
  return createPortal(
    <div
      className="lp-scene lp-surface overflow-hidden w-fit min-w-[240px] max-w-sm"
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        borderRadius: '12px',
        boxShadow: 'var(--shadow-float)',
        zIndex: 9999,
      }}
    >
      <button
        onClick={() => setIsExpanded(p => !p)}
        className="w-full flex items-center gap-2.5 px-4 py-3 hover:bg-[var(--lp-accent-soft)] transition-colors"
      >
        <span
          className="status-pulse w-2 h-2 rounded-full bg-[var(--color-blue-primary)] flex-shrink-0"
          style={{ boxShadow: '0 0 0 3px var(--lp-accent-soft)' }}
        />
        <span className="text-sm font-medium text-[var(--color-text-primary)] flex-1 text-left truncate">
          {activeLabel}&hellip;
        </span>
        <ChevronDown className={cn(
          'w-3.5 h-3.5 text-[var(--color-text-muted)] flex-shrink-0 transition-transform duration-200',
          isExpanded && 'rotate-180',
        )} />
      </button>
      {isExpanded && (
        <div className="border-t border-[var(--color-border)] px-4 py-3 space-y-2.5">
          {completedSteps.map(step => (
            <div key={step} className="flex items-center gap-2.5">
              <CheckCircle className="w-3.5 h-3.5 text-[var(--color-done)] flex-shrink-0" />
              <span className="text-xs text-[var(--color-text-muted)] whitespace-nowrap">
                {STEP_LABELS[step] ?? step}
              </span>
            </div>
          ))}
          {activeStep && (
            <div className="flex items-center gap-2.5 animate-[fadeSlideIn_0.2s_ease_both]">
              <span
                className="status-pulse w-1.5 h-1.5 rounded-full bg-[var(--color-blue-primary)] flex-shrink-0"
              />
              <span className="text-xs font-medium text-[var(--color-text-primary)] whitespace-nowrap">
                {STEP_LABELS[activeStep] ?? activeStep}&hellip;
              </span>
            </div>
          )}
        </div>
      )}
    </div>,
    document.body,
  )
}

// ── Floating menu positioned via measured anchor refs ─────────────────────────

function FloatingMenu({
  anchorRef,
  children,
  highlightKey,
}: {
  anchorRef: React.RefObject<HTMLDivElement>
  children:  React.ReactNode
  // Changing value triggers a scroll-into-view of the [data-hl="true"] child.
  // Pass the current highlight index for searchable menus; omit otherwise.
  highlightKey?: number
}) {
  const [pos, setPos] = useState<{ left: number; width: number; top: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function measure() {
      const el = anchorRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      setPos({
        left:  rect.left,
        width: rect.width,
        top:   rect.bottom + 8,
      })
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

  // Rendered via a portal to document.body so the fixed menu escapes any
  // ancestor that establishes a stacking/containing context. High z-index keeps
  // it on top of everything on the page.
  return createPortal(
    <div
      ref={menuRef}
      data-scraper-menu
      className="lp-scene lp-menu p-2 max-h-72 overflow-y-auto panel-scroll-light"
      style={{
        position: 'fixed',
        left: pos.left,
        width: pos.width,
        top: pos.top,
        zIndex: 9999,
      }}
    >
      {children}
    </div>,
    document.body,
  )
}

// ── Searchable trigger: shows value when closed, becomes an input when open ────

interface SearchableDropdownTriggerProps<T> {
  label:       string
  value:       string | null
  isOpen:      boolean
  onToggle:    () => void
  search:      string
  onSearch:    (v: string) => void
  // Filtered options + how to pick the highlighted one via keyboard.
  options:        T[]
  highlightIndex: number
  onHighlight:    (i: number) => void
  onSelect:       (item: T) => void
  onClose:        () => void
  disabled?:   boolean
  loading?:    boolean
}

function SearchableDropdownTrigger<T>({
  label, value, isOpen, onToggle, search, onSearch,
  options, highlightIndex, onHighlight, onSelect, onClose,
  disabled, loading,
}: SearchableDropdownTriggerProps<T>) {
  const inputRef = useRef<HTMLInputElement>(null)

  // When the menu opens, focus the input so the user can type immediately.
  useEffect(() => {
    if (isOpen) {
      const t = setTimeout(() => inputRef.current?.focus(), 0)
      return () => clearTimeout(t)
    }
  }, [isOpen])

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    // Stop bubbling so the list/page never sees these keys.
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
        // Open: editable search input. Placeholder shows the current value (or label).
        <input
          ref={inputRef}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={value ?? label}
          // Keep the menu open when interacting with the input.
          onClick={(e) => e.stopPropagation()}
          onKeyDown={handleKeyDown}
          className="min-w-0 w-0 flex-1 bg-transparent text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none relative z-[1]"
        />
      ) : (
        <span className={cn(
          'truncate relative z-[1]',
          value ? 'text-[var(--color-text-primary)] font-medium' : 'text-[var(--color-text-muted)]',
        )}>
          {loading ? 'Loading…' : (value ?? label)}
        </span>
      )}

      {!loading && (
        <ChevronDown className={cn(
          'w-4 h-4 transition-transform flex-shrink-0 relative z-[1]',
          isOpen ? 'rotate-180 text-[var(--color-blue-primary)]' : 'text-[var(--color-text-muted)]',
        )} />
      )}
    </div>
  )
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function ScraperPage() {
  const queryClient = useQueryClient()
  const { setPhone } = useAdminStore()

  const [selectedBrand, setSelectedBrand] = useState<string | null>(null)
  const [selectedModel, setSelectedModel] = useState<ModelItem | null>(null)
  const [selectedSite,  setSelectedSite]  = useState<SiteItem  | null>(null)
  const [scrapeState,   setScrapeState]   = useState<ScrapeState>({ kind: 'idle' })
  // Bumped after each successful scrape so the scraped-sources list refetches.
  const [sourcesRefreshKey, setSourcesRefreshKey] = useState(0)

  const [openMenu, setOpenMenu] = useState<'brand' | 'model' | 'site' | null>(null)
  // Client-side search queries for the brand and model dropdowns.
  const [brandSearch, setBrandSearch] = useState('')
  const [modelSearch, setModelSearch] = useState('')
  const [siteSearch,  setSiteSearch]  = useState('')
  // Keyboard-highlighted row index within the filtered list (-1 = none).
  const [brandHL, setBrandHL] = useState(0)
  const [modelHL, setModelHL] = useState(0)
  const [siteHL,  setSiteHL]  = useState(0)

  // Clear the relevant search box each time a menu opens or closes, so reopening
  // a dropdown always starts from the full list, with the first row highlighted.
  useEffect(() => {
    if (openMenu !== 'brand') setBrandSearch('')
    if (openMenu !== 'model') setModelSearch('')
    if (openMenu !== 'site')  setSiteSearch('')
    if (openMenu === 'brand') setBrandHL(0)
    if (openMenu === 'model') setModelHL(0)
    if (openMenu === 'site')  setSiteHL(0)
  }, [openMenu])

  // Reset the highlight to the top whenever the filtered set changes (i.e. typing).
  useEffect(() => { setBrandHL(0) }, [brandSearch])
  useEffect(() => { setModelHL(0) }, [modelSearch])
  useEffect(() => { setSiteHL(0) },  [siteSearch])

  const brandRef = useRef<HTMLDivElement>(null)
  const modelRef = useRef<HTMLDivElement>(null)
  const siteRef  = useRef<HTMLDivElement>(null)
  const statusAnchorRef = useRef<HTMLDivElement>(null)

  // Close on outside click
  useEffect(() => {
    if (!openMenu) return
    function handleClick(e: MouseEvent) {
      const target = e.target as Node
      const refs = [brandRef, modelRef, siteRef]
      if (refs.every((r) => !r.current?.contains(target))) {
        const floating = document.querySelectorAll('[data-scraper-menu]')
        for (const el of floating) {
          if (el.contains(target)) return
        }
        setOpenMenu(null)
      }
    }
    const t = setTimeout(() => document.addEventListener('mousedown', handleClick), 0)
    return () => {
      clearTimeout(t)
      document.removeEventListener('mousedown', handleClick)
    }
  }, [openMenu])

  // ── Queries ───────────────────────────────────────────────────────────────
  const brandsQ = useQuery({
    queryKey: ['scraper-brands'],
    queryFn:  () => adminApi<BrandsResponse>('/admin/brands'),
  })
  const modelsQ = useQuery({
    queryKey: ['scraper-models', selectedBrand],
    queryFn:  () => adminApi<ModelsResponse>('/admin/models', { query: { brand: selectedBrand! } }),
    enabled:  !!selectedBrand,
  })
  const sitesQ = useQuery({
    queryKey: ['scraper-sites', selectedBrand, selectedModel?.model_name],
    queryFn:  () => adminApi<SitesResponse>('/admin/sites', {
      query: { brand: selectedBrand!, model: selectedModel!.model_name },
    }),
    enabled: !!selectedBrand && !!selectedModel,
  })

  // ── Client-side filtered lists for the searchable dropdowns ────────────────
  const filteredBrands = useMemo(() => {
    const all = brandsQ.data?.brands ?? []
    if (!brandSearch.trim()) return all
    return all.filter((b) => fuzzyMatch(b, brandSearch))
  }, [brandsQ.data, brandSearch])

  const filteredModels = useMemo(() => {
    const all = modelsQ.data?.models ?? []
    if (!modelSearch.trim()) return all
    return all.filter((m) => fuzzyMatch(m.model_name, modelSearch))
  }, [modelsQ.data, modelSearch])

  const filteredSites = useMemo(() => {
    const all = sitesQ.data?.sites ?? []
    if (!siteSearch.trim()) return all
    return all.filter((s) => fuzzyMatch(s.display_name, siteSearch))
  }, [sitesQ.data, siteSearch])

  // ── Handlers ──────────────────────────────────────────────────────────────
  function handleBrandPick(brand: string) {
    setSelectedBrand(brand)
    setSelectedModel(null)
    setSelectedSite(null)
    setScrapeState({ kind: 'idle' })
    // Auto-advance to the model dropdown so the user can keep going by keyboard.
    setOpenMenu('model')
  }
  function handleModelPick(model: ModelItem) {
    setSelectedModel(model)
    setSelectedSite(null)
    setScrapeState({ kind: 'idle' })
    setPhone(selectedBrand!, model.model_name, model.url_registry_id)
    // Auto-advance to the site dropdown.
    setOpenMenu('site')
  }
  function handleSitePick(site: SiteItem) {
    setSelectedSite(site)
    setScrapeState({ kind: 'idle' })
    setOpenMenu(null)
  }

  const handleScrape = useCallback(async () => {
    if (!selectedBrand || !selectedModel || !selectedSite) return
    setScrapeState({ kind: 'loading' })
    const body: ScrapeRequest = {
      brand:      selectedBrand,
      model_name: selectedModel.model_name,
      site_name:  selectedSite.site_name,
    }
    try {
      const result = await adminApi<ScrapeSuccess>('/admin/scrape', { method: 'POST', body })
      setScrapeState({
        kind:       'success',
        data:       result,
        model_name: selectedModel.model_name,
        site_name:  selectedSite.site_name,
      })
      queryClient.invalidateQueries({ queryKey: ['scraper-sites', selectedBrand, selectedModel.model_name] })
      queryClient.invalidateQueries({ queryKey: ['scraper-models', selectedBrand] })
      setSourcesRefreshKey((k) => k + 1)
    } catch (err) {
      // Classify the error so the inline box shows a one-glance title + fix
      // (Firecrawl 402/403/429, storage failures, etc.) instead of a raw string,
      // and log it to the error history store.
      const parsed = reportError(err, '/admin/scrape', { context: 'Scraper' })
      setScrapeState({
        kind: 'error',
        message: parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title,
      })
    }
  }, [selectedBrand, selectedModel, selectedSite, queryClient])

  const allSelected = !!selectedBrand && !!selectedModel && !!selectedSite
  const canScrape = allSelected && scrapeState.kind !== 'loading'
  const isRescraping = selectedSite?.status === 'stored_mainDB'

  // ── Copilot field registration ─────────────────────────────────────────────
  // Expose brand/model/site to Qbit as FILLABLE fields. Each apply() calls the
  // page's real handler so custom dropdowns update through React state. The
  // trigger (handleScrape) is deliberately NOT registered, so Qbit can fill the
  // form but can never pull a source.
  useRegisterCopilotField({
    id: 'brand',
    label: 'Brand',
    type: 'select',
    order: 0,
    enabled: true,
    currentValue: selectedBrand,
    options: (brandsQ.data?.brands ?? []).map((b) => ({ value: b })),
    apply: (v) => {
      const opts = brandsQ.data?.brands ?? []
      const match = opts.find((b) => b.toLowerCase() === v.toLowerCase())
        ?? opts.find((b) => b.toLowerCase().includes(v.toLowerCase()))
      if (!match) return false
      handleBrandPick(match)
      return true
    },
  })
  useRegisterCopilotField({
    id: 'model',
    label: 'Model',
    type: 'select',
    order: 1,
    enabled: !!selectedBrand,
    currentValue: selectedModel?.model_name ?? null,
    options: (modelsQ.data?.models ?? []).map((m) => ({ value: m.model_name })),
    apply: (v) => {
      const opts = modelsQ.data?.models ?? []
      const terms = v.toLowerCase().split(/\s+/).filter(Boolean)
      const match = opts.find((m) => m.model_name.toLowerCase() === v.toLowerCase())
        ?? opts.find((m) => terms.every((t) => m.model_name.toLowerCase().includes(t)))
      if (!match) return false
      handleModelPick(match)
      return true
    },
  })
  useRegisterCopilotField({
    id: 'site',
    label: 'Site',
    type: 'select',
    order: 2,
    enabled: !!selectedModel,
    currentValue: selectedSite?.display_name ?? null,
    options: (sitesQ.data?.sites ?? []).map((s) => ({ value: s.site_name, label: s.display_name })),
    apply: (v) => {
      const opts = sitesQ.data?.sites ?? []
      const match = opts.find(
        (s) => s.site_name.toLowerCase() === v.toLowerCase() || s.display_name.toLowerCase() === v.toLowerCase(),
      )
        ?? opts.find(
          (s) => s.site_name.toLowerCase().includes(v.toLowerCase()) || s.display_name.toLowerCase().includes(v.toLowerCase()),
        )
      if (!match) return false
      handleSitePick(match)
      return true
    },
  })

  // Press Enter (when no dropdown is open and a scrape is ready) to trigger it.
  // The Enter that selects a site is consumed inside the dropdown input
  // (stopPropagation) and closes the menu, so it never reaches here; the NEXT
  // Enter — with the menu closed — fires the scrape. Ignore Enter while typing in
  // any input/textarea so this can't hijack other fields.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Enter') return
      if (openMenu !== null) return            // a dropdown is open — let it handle Enter
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (!canScrape) return
      e.preventDefault()
      handleScrape()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [openMenu, canScrape, handleScrape])

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 overflow-y-auto panel-scroll-light" style={{ minHeight: 'calc(100vh - 3rem)', position: 'relative' }}>

      {/* Centered top stack: title + dropdowns. */}
      <div className="w-full max-w-3xl mx-auto pt-[10vh] pb-16">

        {/* Title block */}
        <header className="text-center mb-8">
          <span className="lp-warm-chip mb-5">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
            Stage&nbsp;1 · Source capture
          </span>
          <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
            Scraper
          </h1>
          <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-md mx-auto" style={{ textWrap: 'pretty' }}>
            Pull a source page for a phone, then review its markdown and screenshots before it enters extraction.
          </p>
        </header>

        {/* Wrapper container (relative for floating menus) */}
        <div className="relative w-full">

          {/* Grouped control — three fields */}
          <div className="lp-control-group w-full p-2">
            <div className="flex flex-col md:flex-row md:items-stretch gap-2">

              <div ref={brandRef} className="flex-1 min-w-0">
                <SearchableDropdownTrigger
                  label="Select Brand"
                  value={selectedBrand}
                  isOpen={openMenu === 'brand'}
                  onToggle={() => setOpenMenu(openMenu === 'brand' ? null : 'brand')}
                  search={brandSearch}
                  onSearch={setBrandSearch}
                  options={filteredBrands}
                  highlightIndex={brandHL}
                  onHighlight={setBrandHL}
                  onSelect={(b) => handleBrandPick(b)}
                  onClose={() => setOpenMenu(null)}
                  loading={brandsQ.isLoading}
                />
              </div>

              <div ref={modelRef} className="flex-1 min-w-0">
                <SearchableDropdownTrigger
                  label="Select Model"
                  value={selectedModel?.model_name ?? null}
                  isOpen={openMenu === 'model'}
                  onToggle={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
                  search={modelSearch}
                  onSearch={setModelSearch}
                  options={filteredModels}
                  highlightIndex={modelHL}
                  onHighlight={setModelHL}
                  onSelect={(m) => handleModelPick(m)}
                  onClose={() => setOpenMenu(null)}
                  disabled={!selectedBrand}
                  loading={!!selectedBrand && modelsQ.isLoading}
                />
              </div>

              <div ref={siteRef} className="flex-1 min-w-0">
                <SearchableDropdownTrigger
                  label="Select Site"
                  value={selectedSite?.display_name ?? null}
                  isOpen={openMenu === 'site'}
                  onToggle={() => setOpenMenu(openMenu === 'site' ? null : 'site')}
                  search={siteSearch}
                  onSearch={setSiteSearch}
                  options={filteredSites}
                  highlightIndex={siteHL}
                  onHighlight={setSiteHL}
                  onSelect={(s) => handleSitePick(s)}
                  onClose={() => setOpenMenu(null)}
                  disabled={!selectedModel}
                  loading={!!selectedModel && sitesQ.isLoading}
                />
              </div>

            </div>
          </div>

          {/* Floating menus — anchored outside the wrapper */}
          {openMenu === 'brand' && !brandsQ.isLoading && (brandsQ.data?.brands.length ?? 0) > 0 && (
            <FloatingMenu anchorRef={brandRef} highlightKey={brandHL}>
              {filteredBrands.length === 0 ? (
                <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">
                  No brands match “{brandSearch}”
                </div>
              ) : filteredBrands.map((brand, i) => (
                <button
                  key={brand}
                  data-hl={i === brandHL ? 'true' : undefined}
                  onClick={() => handleBrandPick(brand)}
                  onMouseEnter={() => setBrandHL(i)}
                  className={cn(
                    'lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0',
                    'text-[var(--color-text-body)]',
                    i === brandHL && 'lp-menu-item-active',
                    selectedBrand === brand && 'text-[var(--color-text-primary)] font-medium',
                  )}
                >
                  {brand}
                </button>
              ))}
            </FloatingMenu>
          )}

          {openMenu === 'model' && !modelsQ.isLoading && (modelsQ.data?.models.length ?? 0) > 0 && (
            <FloatingMenu anchorRef={modelRef} highlightKey={modelHL}>
              {filteredModels.length === 0 ? (
                <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">
                  No models match “{modelSearch}”
                </div>
              ) : filteredModels.map((m, i) => (
                <button
                  key={m.url_registry_id}
                  data-hl={i === modelHL ? 'true' : undefined}
                  onClick={() => handleModelPick(m)}
                  onMouseEnter={() => setModelHL(i)}
                  className={cn(
                    'lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0',
                    'flex items-center gap-2.5',
                    'text-[var(--color-text-body)]',
                    i === modelHL && 'lp-menu-item-active',
                    selectedModel?.model_name === m.model_name && 'text-[var(--color-text-primary)] font-medium',
                  )}
                >
                  <StatusDot color={MODEL_COLOR_MAP[m.color]} size="sm" />
                  <span className="flex-1 truncate">{m.model_name}</span>
                </button>
              ))}
            </FloatingMenu>
          )}

          {openMenu === 'site' && !sitesQ.isLoading && (sitesQ.data?.sites.length ?? 0) > 0 && (
            <FloatingMenu anchorRef={siteRef} highlightKey={siteHL}>
              {filteredSites.length === 0 ? (
                <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">
                  No sites match “{siteSearch}”
                </div>
              ) : filteredSites.map((s, i) => (
                <button
                  key={s.site_name}
                  data-hl={i === siteHL ? 'true' : undefined}
                  onClick={() => handleSitePick(s)}
                  onMouseEnter={() => setSiteHL(i)}
                  className={cn(
                    'lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0',
                    'flex items-center gap-2.5',
                    'text-[var(--color-text-body)]',
                    i === siteHL && 'lp-menu-item-active',
                    selectedSite?.site_name === s.site_name && 'text-[var(--color-text-primary)] font-medium',
                  )}
                >
                  <StatusDot color={SITE_COLOR_MAP[s.status]} size="sm" />
                  <span className="flex-1">{s.display_name}</span>
                </button>
              ))}
            </FloatingMenu>
          )}
        </div>

        {/* Action bar — readiness/status on the left, the primary action on the
            right. The left cell is also the anchor the live feed portals onto, so
            progress paints exactly where the readiness line was. */}
        <div className="mt-5 flex items-stretch gap-3">

          <div ref={statusAnchorRef} className="flex-1 min-w-0 flex items-center">

            {scrapeState.kind === 'idle' && allSelected && isRescraping && (
              <div className="lp-surface w-full flex items-start gap-2.5 px-4 py-3" style={{ borderRadius: '12px', background: 'rgba(154,107,0,0.06)', borderColor: 'rgba(154,107,0,0.28)' }}>
                <AlertTriangle className="w-4 h-4 text-[var(--color-partial)] mt-0.5 flex-shrink-0" />
                <p className="text-sm text-[var(--color-partial)]">
                  Already in the main DB — pulling again overwrites the existing raw data.
                </p>
              </div>
            )}

            {scrapeState.kind === 'loading' && selectedBrand && selectedModel && selectedSite && (
              <ScrapingLiveFeed
                anchorRef={statusAnchorRef}
                brand={selectedBrand}
                model={selectedModel.model_name}
                site={selectedSite.site_name}
              />
            )}

            {scrapeState.kind === 'success' && (
              <div className="lp-surface w-full flex items-center gap-2.5 px-4 h-14" style={{ borderRadius: '12px', background: 'rgba(30,142,74,0.07)', borderColor: 'rgba(30,142,74,0.30)' }}>
                <CheckCircle className="w-4 h-4 text-[var(--color-done)] flex-shrink-0" />
                <p className="text-sm text-[var(--color-done)] font-medium truncate">
                  Pulled {scrapeState.site_name} · {scrapeState.model_name} · exec {scrapeState.data.execution_id}
                </p>
              </div>
            )}

            {scrapeState.kind === 'error' && (
              <div className="lp-surface w-full flex items-start gap-2.5 px-4 py-3" style={{ borderRadius: '12px', background: 'rgba(194,53,31,0.06)', borderColor: 'rgba(194,53,31,0.30)' }}>
                <XCircle className="w-4 h-4 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
                <p className="text-sm text-[var(--color-error)]">
                  Couldn’t pull — {scrapeState.message}
                </p>
              </div>
            )}
          </div>

          <button
            onClick={handleScrape}
            disabled={!canScrape}
            title="Pull this source page"
            className={cn(
              'lp-btn-blue flex items-center justify-center w-14 h-14 flex-shrink-0 !rounded-full',
              scrapeState.kind === 'loading' && 'cursor-wait',
            )}
          >
            {scrapeState.kind === 'loading'
              ? <Loader2 className="w-6 h-6 animate-spin" />
              : <Pickaxe className="w-6 h-6" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, transform: 'scaleX(-1)' }} />
            }
          </button>
        </div>

        {/* Teaching state — fills the void before a phone is chosen, and explains
            where this stage sits in the pipeline. Replaced by the sources panel
            once a brand + model are selected. A real ordered flow, so it's numbered. */}
        {!(selectedBrand && selectedModel) && (
          <ol className="mt-16 flex flex-col sm:flex-row sm:items-start sm:justify-center gap-5 sm:gap-2 animate-[fadeSlideIn_0.4s_ease_both]">
            {[
              { n: 1, title: 'Choose a phone', desc: 'Brand, then the exact model from the registry.' },
              { n: 2, title: 'Pull a source',  desc: 'Fetch one registered site’s page for that phone.' },
              { n: 3, title: 'Review & stage', desc: 'Check the markdown and screenshots before extraction.' },
            ].map((s, i, arr) => (
              <Fragment key={s.n}>
                <li className="flex items-start gap-3 sm:max-w-[190px]">
                  <span className="lp-step-num">{s.n}</span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-[var(--color-text-primary)]">{s.title}</span>
                    <span className="block text-[13px] leading-snug text-[var(--color-text-muted)] mt-0.5" style={{ textWrap: 'pretty' }}>{s.desc}</span>
                  </span>
                </li>
                {i < arr.length - 1 && (
                  <span aria-hidden className="hidden sm:block w-8 h-px bg-[var(--lp-line-strong)] mt-3 flex-shrink-0" />
                )}
              </Fragment>
            ))}
          </ol>
        )}

      </div>{/* end max-w-3xl title + dropdown stack */}

      {/* Scraped sources list + viewer — wider than the dropdown stack, matching
          the YouTube page's content width so the md + screenshots render roomy. */}
      {selectedBrand && selectedModel && (
        <div className="w-full sm:w-[90%] xl:w-[75%] mx-auto px-4 sm:px-0 pb-16">
          <ScrapedSourcesSection
            brand={selectedBrand}
            model={selectedModel.model_name}
            refreshKey={sourcesRefreshKey}
          />
        </div>
      )}

    </div>
  )
}
