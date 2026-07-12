'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import { cn } from '@/lib/utils'
import { ChevronDown } from 'lucide-react'
import type { SiteTemplate } from '@/lib/registryApi'
import { FloatingMenu } from './FloatingMenu'

/**
 * TemplateSelect — the site-template picker for one URL row.
 *
 * Lists the brand's official template(s) and the three universal aggregators,
 * grouped. For Samsung, `official` carries all five era templates and the admin
 * must pick the right one (samsungMulti). Site names already chosen on OTHER
 * rows are disabled here, because the backend rejects a phone that lists the
 * same site twice.
 */
export function TemplateSelect({
  value,
  onChange,
  official,
  aggregators,
  samsungMulti,
  takenSiteNames,
  disabled,
  disabledReason,
  loading,
}: {
  value: string | null
  onChange: (siteName: string) => void
  official: SiteTemplate[]
  aggregators: SiteTemplate[]
  samsungMulti: boolean
  /** site_names selected on other rows — shown disabled to prevent duplicates. */
  takenSiteNames: Set<string>
  disabled?: boolean
  /** Placeholder-ish hint shown when disabled (e.g. "Enter a brand first"). */
  disabledReason?: string
  /** Templates are still being fetched for the chosen brand. */
  loading?: boolean
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  const byName = useMemo(() => {
    const m = new Map<string, SiteTemplate>()
    for (const t of [...official, ...aggregators]) m.set(t.site_name, t)
    return m
  }, [official, aggregators])

  const selected = value ? byName.get(value) ?? null : null

  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      const t = e.target as Node
      if (wrapRef.current?.contains(t)) return
      const menus = document.querySelectorAll('[data-registry-site-menu]')
      for (const el of menus) if (el.contains(t)) return
      setOpen(false)
    }
    const id = setTimeout(() => document.addEventListener('mousedown', onDown), 0)
    return () => { clearTimeout(id); document.removeEventListener('mousedown', onDown) }
  }, [open])

  function pick(t: SiteTemplate) {
    if (takenSiteNames.has(t.site_name) && t.site_name !== value) return
    onChange(t.site_name)
    setOpen(false)
  }

  function renderRow(t: SiteTemplate) {
    const taken = takenSiteNames.has(t.site_name) && t.site_name !== value
    return (
      <button
        key={t.site_name}
        type="button"
        disabled={taken}
        onClick={() => pick(t)}
        className={cn(
          'lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0 flex items-center gap-2 text-[var(--color-text-body)]',
          value === t.site_name && 'lp-menu-item-active text-[var(--color-text-primary)] font-medium',
          taken && 'opacity-40 cursor-not-allowed',
        )}
      >
        <span className="flex-1 truncate">{t.display_name}</span>
        {t.requires_identifier && (
          <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--lp-gold-text)] flex-shrink-0">
            needs&nbsp;ID
          </span>
        )}
        {taken && (
          <span className="text-[10px] text-[var(--color-text-disabled)] flex-shrink-0">added</span>
        )}
      </button>
    )
  }

  return (
    <>
      <div
        ref={wrapRef}
        onClick={() => { if (!disabled) setOpen((o) => !o) }}
        className={cn(
          'lp-field relative flex items-center justify-between gap-2 w-full overflow-hidden px-4 h-12 text-sm',
          disabled && 'lp-field-disabled',
          !disabled && 'cursor-pointer',
          (open || value) && !disabled && 'lp-field-active',
        )}
      >
        <span
          className={cn(
            'truncate',
            selected ? 'text-[var(--color-text-primary)] font-medium' : 'text-[var(--color-text-muted)]',
          )}
        >
          {selected ? selected.display_name : (disabled ? (disabledReason ?? 'Select a site') : 'Select a site')}
        </span>
        <ChevronDown
          className={cn(
            'w-4 h-4 transition-transform flex-shrink-0',
            open ? 'rotate-180 text-[var(--color-blue-primary)]' : 'text-[var(--color-text-muted)]',
          )}
        />
      </div>

      {open && !disabled && (
        <FloatingMenu anchorRef={wrapRef} menuAttr="data-registry-site-menu">
          {official.length > 0 && (
            <div className="px-2 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-disabled)]">
              {samsungMulti ? 'Official · pick the era' : 'Official'}
            </div>
          )}
          {official.map(renderRow)}
          {aggregators.length > 0 && (
            <div className="px-2 pt-2 pb-1.5 mt-1 border-t border-[var(--color-border)] text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-disabled)]">
              Aggregators
            </div>
          )}
          {aggregators.map(renderRow)}
          {official.length === 0 && aggregators.length === 0 && (
            <div className="px-3.5 py-3 text-sm text-[var(--color-text-muted)] text-center">
              {loading ? 'Loading templates…' : 'No templates for this brand.'}
            </div>
          )}
        </FloatingMenu>
      )}
    </>
  )
}
