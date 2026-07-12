'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useAdminStore } from '@/store/adminStore'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import { ChevronDown } from 'lucide-react'

interface ModelItem {
  model_name:      string
  url_registry_id: number
  color:           string
}

interface BrandResponse  { brands: string[]    }
interface ModelsResponse { models: ModelItem[] }

const MODEL_COLOR_MAP: Record<string, StatusColor> = {
  red: 'error', orange: 'partial', yellow: 'raw', green: 'done',
}

// Flexible, case-insensitive substring match. "s25" matches "Galaxy S25 Ultra 5G".
// Spaces in the query are each required (AND), so "ultra 5g" also matches.
function fuzzyMatch(haystack: string, query: string): boolean {
  const h = haystack.toLowerCase()
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return terms.every((t) => h.includes(t))
}

// ── Searchable trigger: shows value when closed, becomes an input when open ────

interface SearchableTriggerProps<T> {
  label: string; value: string | null
  isOpen: boolean; onToggle: () => void
  search: string; onSearch: (v: string) => void
  options: T[]; highlightIndex: number
  onHighlight: (i: number) => void
  onSelect: (item: T) => void
  onClose: () => void
  disabled?: boolean; loading?: boolean
  light?: boolean
}

function SearchableTrigger<T>({
  label, value, isOpen, onToggle, search, onSearch,
  options, highlightIndex, onHighlight, onSelect, onClose, disabled, loading, light,
}: SearchableTriggerProps<T>) {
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
        'relative flex items-center justify-between gap-3 w-full overflow-hidden',
        'px-6 h-14 text-base',
        light ? 'lp-field' : 'frosty-item',
        disabled && (light ? 'lp-field-disabled' : 'opacity-40 cursor-not-allowed'),
        !disabled && !loading && 'cursor-pointer',
        loading && 'cursor-wait',
        (isOpen || value) && !disabled && !loading && (light ? 'lp-field-active' : 'frosty-item-selected'),
      )}
    >
      {loading && <span className={cn('absolute inset-0', light ? 'lp-shimmer' : 'frosty-shimmer')} />}
      {isOpen ? (
        <input
          ref={inputRef}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={value ?? label}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={handleKeyDown}
          className={cn(
            'min-w-0 w-0 flex-1 bg-transparent outline-none relative z-[1]',
            light ? 'text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)]' : 'text-white placeholder:text-white/50',
          )}
        />
      ) : (
        <span className={cn('truncate relative z-[1]',
          light
            ? (value ? 'text-[var(--color-text-primary)] font-medium' : 'text-[var(--color-text-muted)]')
            : (value ? 'text-white font-medium' : 'text-white/70'))}>
          {loading ? 'Loading…' : (value ?? label)}
        </span>
      )}
      {!loading && (
        <ChevronDown className={cn(
          'w-4 h-4 transition-transform flex-shrink-0 relative z-[1]',
          isOpen
            ? (light ? 'rotate-180 text-[var(--color-blue-primary)]' : 'rotate-180 text-cyan-300')
            : (light ? 'text-[var(--color-text-muted)]' : 'text-white/50'),
        )} />
      )}
    </div>
  )
}

// ── Floating menu anchored to a ref ──────────────────────────────────────────

function FloatingMenu({
  anchorRef, children, highlightKey, light,
}: {
  anchorRef: React.RefObject<HTMLDivElement>
  children: React.ReactNode
  highlightKey?: number
  light?: boolean
}) {
  const [pos, setPos] = useState<{ left: number; width: number; top: number } | null>(null)
  const [mounted, setMounted] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setMounted(true) }, [])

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

  if (!mounted || !pos) return null

  return createPortal(
    <div
      ref={menuRef}
      data-phone-selector-menu
      className={cn('p-2 max-h-72 overflow-y-auto', light ? 'lp-scene lp-menu panel-scroll-light' : 'frosty-rect panel-scroll')}
      style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, zIndex: 9999 }}
    >
      {children}
    </div>,
    document.body
  )
}

// ── PhoneSelector ─────────────────────────────────────────────────────────────

export function PhoneSelector({ className, light }: { className?: string; light?: boolean }) {
  const { selectedBrand, selectedModel, setPhone } = useAdminStore()

  const [openMenu, setOpenMenu] = useState<'brand' | 'model' | null>(null)
  const [brandSearch, setBrandSearch] = useState('')
  const [modelSearch, setModelSearch] = useState('')
  const [brandHL, setBrandHL] = useState(0)
  const [modelHL, setModelHL] = useState(0)
  const brandRef = useRef<HTMLDivElement>(null)
  const modelRef = useRef<HTMLDivElement>(null)

  const { data: brandsData, isLoading: brandsLoading } = useQuery({
    queryKey: ['brands'],
    queryFn:  () => adminApi<BrandResponse>('/admin/brands'),
  })

  const { data: modelsData, isLoading: modelsLoading } = useQuery({
    queryKey: ['models', selectedBrand],
    queryFn:  () =>
      adminApi<ModelsResponse>('/admin/models', {
        query: { brand: selectedBrand! },
      }),
    enabled: !!selectedBrand,
  })

  const brands = brandsData?.brands ?? []
  const models = modelsData?.models ?? []

  // Client-side filtered lists for the searchable dropdowns.
  const filteredBrands = useMemo(() => {
    if (!brandSearch.trim()) return brands
    return brands.filter((b) => fuzzyMatch(b, brandSearch))
  }, [brands, brandSearch])
  const filteredModels = useMemo(() => {
    if (!modelSearch.trim()) return models
    return models.filter((m) => fuzzyMatch(m.model_name, modelSearch))
  }, [models, modelSearch])

  // Clear search on open/close; reset highlight to top on open and on typing.
  useEffect(() => {
    if (openMenu !== 'brand') setBrandSearch('')
    if (openMenu !== 'model') setModelSearch('')
    if (openMenu === 'brand') setBrandHL(0)
    if (openMenu === 'model') setModelHL(0)
  }, [openMenu])
  useEffect(() => { setBrandHL(0) }, [brandSearch])
  useEffect(() => { setModelHL(0) }, [modelSearch])

  // Close on outside click
  useEffect(() => {
    if (!openMenu) return
    function handleClick(e: MouseEvent) {
      const target = e.target as Node
      if ([brandRef, modelRef].every((r) => !r.current?.contains(target))) {
        const floating = document.querySelectorAll('[data-phone-selector-menu]')
        for (const el of floating) { if (el.contains(target)) return }
        setOpenMenu(null)
      }
    }
    const t = setTimeout(() => document.addEventListener('mousedown', handleClick), 0)
    return () => { clearTimeout(t); document.removeEventListener('mousedown', handleClick) }
  }, [openMenu])

  function handleBrandPick(brand: string) {
    useAdminStore.setState({
      selectedBrand:      brand,
      selectedModel:      null,
      urlRegistryId:      null,
      extractionOutputId: null,
      normalizedId:       null,
      finalId:            null,
      enrichmentRunId:    null,
    })
    setOpenMenu('model')  // auto-advance to the model dropdown
  }

  function handleModelPick(m: ModelItem) {
    if (selectedBrand) setPhone(selectedBrand, m.model_name, m.url_registry_id)
    setOpenMenu(null)
  }

  return (
    <>
      <div className={cn('flex flex-col md:flex-row md:items-stretch gap-2', className)}>
        <div ref={brandRef} className="flex-1 min-w-0">
          <SearchableTrigger
            label="Select Brand"
            value={selectedBrand}
            isOpen={openMenu === 'brand'}
            onToggle={() => setOpenMenu(openMenu === 'brand' ? null : 'brand')}
            search={brandSearch} onSearch={setBrandSearch}
            options={filteredBrands} highlightIndex={brandHL}
            onHighlight={setBrandHL} onSelect={(b) => handleBrandPick(b)}
            onClose={() => setOpenMenu(null)}
            loading={brandsLoading}
            light={light}
          />
        </div>
        <div ref={modelRef} className="flex-1 min-w-0">
          <SearchableTrigger
            label="Select Model"
            value={selectedModel ?? null}
            isOpen={openMenu === 'model'}
            onToggle={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
            search={modelSearch} onSearch={setModelSearch}
            options={filteredModels} highlightIndex={modelHL}
            onHighlight={setModelHL} onSelect={(m) => handleModelPick(m)}
            onClose={() => setOpenMenu(null)}
            disabled={!selectedBrand}
            loading={!!selectedBrand && modelsLoading}
            light={light}
          />
        </div>
      </div>

      {openMenu === 'brand' && !brandsLoading && brands.length > 0 && (
        <FloatingMenu anchorRef={brandRef} highlightKey={brandHL} light={light}>
          {filteredBrands.length === 0 ? (
            <div className={cn('px-3.5 py-3 text-sm text-center', light ? 'text-[var(--color-text-muted)]' : 'text-white/35')}>No brands match “{brandSearch}”</div>
          ) : filteredBrands.map((brand, i) => (
            <button
              key={brand}
              data-hl={i === brandHL ? 'true' : undefined}
              onClick={() => handleBrandPick(brand)}
              onMouseEnter={() => setBrandHL(i)}
              className={cn(
                'w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0',
                light ? 'lp-menu-item text-[var(--color-text-body)]' : 'frosty-menu-item text-white/85 hover:text-white',
                i === brandHL && (light ? 'lp-menu-item-active' : 'frosty-menu-item-selected text-white'),
                selectedBrand === brand && (light ? 'text-[var(--color-text-primary)] font-medium' : 'text-white font-medium'),
              )}
            >
              {brand}
            </button>
          ))}
        </FloatingMenu>
      )}

      {openMenu === 'model' && !modelsLoading && models.length > 0 && (
        <FloatingMenu anchorRef={modelRef} highlightKey={modelHL} light={light}>
          {filteredModels.length === 0 ? (
            <div className={cn('px-3.5 py-3 text-sm text-center', light ? 'text-[var(--color-text-muted)]' : 'text-white/35')}>No models match “{modelSearch}”</div>
          ) : filteredModels.map((m, i) => (
            <button
              key={m.url_registry_id}
              data-hl={i === modelHL ? 'true' : undefined}
              onClick={() => handleModelPick(m)}
              onMouseEnter={() => setModelHL(i)}
              className={cn(
                'w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0',
                'flex items-center gap-2.5',
                light ? 'lp-menu-item text-[var(--color-text-body)]' : 'frosty-menu-item text-white/85 hover:text-white',
                i === modelHL && (light ? 'lp-menu-item-active' : 'frosty-menu-item-selected text-white'),
                selectedModel === m.model_name && (light ? 'text-[var(--color-text-primary)] font-medium' : 'text-white font-medium'),
              )}
            >
              <StatusDot color={MODEL_COLOR_MAP[m.color] ?? 'pending'} size="sm" />
              <span className="flex-1 truncate">{m.model_name}</span>
            </button>
          ))}
        </FloatingMenu>
      )}
    </>
  )
}
