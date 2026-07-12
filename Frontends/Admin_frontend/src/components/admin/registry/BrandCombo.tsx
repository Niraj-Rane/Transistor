'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import { cn } from '@/lib/utils'
import { FloatingMenu } from './FloatingMenu'

/**
 * BrandCombo — free-text brand input with existing-brand suggestions.
 *
 * The Register page can create brand-NEW brands, so this is a combobox, not a
 * constrained dropdown: the admin can type anything, and the suggestion list is
 * a convenience drawn from brands already in the DB. Picking a suggestion fills
 * the field; typing freely is always allowed.
 */
export function BrandCombo({
  value,
  onChange,
  suggestions,
  loading,
  placeholder = 'Brand (e.g. Samsung)',
}: {
  value: string
  onChange: (v: string) => void
  suggestions: string[]
  loading?: boolean
  placeholder?: string
}) {
  const [open, setOpen] = useState(false)
  const [hl, setHl] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase()
    const all = suggestions
    if (!q) return all
    const hits = all.filter((b) => b.toLowerCase().includes(q))
    // If the only hit is an exact match of what's typed, the menu adds nothing.
    if (hits.length === 1 && hits[0].toLowerCase() === q) return []
    return hits
  }, [suggestions, value])

  useEffect(() => { setHl(0) }, [value])

  // Close on outside click (accounting for the portaled menu).
  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      const t = e.target as Node
      if (wrapRef.current?.contains(t)) return
      const menus = document.querySelectorAll('[data-registry-brand-menu]')
      for (const el of menus) if (el.contains(t)) return
      setOpen(false)
    }
    const id = setTimeout(() => document.addEventListener('mousedown', onDown), 0)
    return () => { clearTimeout(id); document.removeEventListener('mousedown', onDown) }
  }, [open])

  function pick(brand: string) {
    onChange(brand)
    setOpen(false)
    inputRef.current?.blur()
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || filtered.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault(); setHl((h) => (h + 1) % filtered.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault(); setHl((h) => (h - 1 + filtered.length) % filtered.length)
    } else if (e.key === 'Enter') {
      // Only hijack Enter when a suggestion is actively highlighted.
      if (filtered[hl] != null) { e.preventDefault(); pick(filtered[hl]) }
    } else if (e.key === 'Escape') {
      e.preventDefault(); setOpen(false)
    }
  }

  return (
    <>
      <div
        ref={wrapRef}
        className={cn(
          'lp-field relative flex items-center w-full overflow-hidden px-5 h-14 text-base',
          (value || open) && 'lp-field-active',
        )}
      >
        {loading && <span className="absolute inset-0 lp-shimmer" />}
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => { onChange(e.target.value); setOpen(true) }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 w-full flex-1 bg-transparent text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none relative z-[1]"
        />
      </div>

      {open && filtered.length > 0 && (
        <FloatingMenu anchorRef={wrapRef} menuAttr="data-registry-brand-menu" highlightKey={hl}>
          {filtered.map((b, i) => (
            <button
              key={b}
              type="button"
              data-hl={i === hl ? 'true' : undefined}
              onClick={() => pick(b)}
              onMouseEnter={() => setHl(i)}
              className={cn(
                'lp-menu-item w-full text-left px-3.5 py-2.5 text-sm mb-0.5 last:mb-0 text-[var(--color-text-body)]',
                i === hl && 'lp-menu-item-active',
              )}
            >
              {b}
            </button>
          ))}
        </FloatingMenu>
      )}
    </>
  )
}
