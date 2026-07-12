'use client'

import { useMemo, useState, useRef, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import type { LookupValuesResponse } from '@/types/staging'
import { ChevronDown, Plus, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

interface LookupDropdownProps {
  table:    string
  column:   string
  value:    number | null
  onChange: (id: number | null) => void
}

export function LookupDropdown({ table, column, value, onChange }: LookupDropdownProps) {
  const [isOpen,      setIsOpen]      = useState(false)
  const [search,      setSearch]      = useState('')
  const [isAddingNew, setIsAddingNew] = useState(false)
  const [newValue,    setNewValue]    = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef     = useRef<HTMLInputElement>(null)

  const { data: resp, isLoading } = useQuery({
    queryKey: ['lookup-values', table, column],
    queryFn:  () => adminApi<LookupValuesResponse>('/admin/lookup/values', {
      query: { table, column },
    }),
  })
  const rows = resp?.values ?? []

  // Close on outside click
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) {
        setIsOpen(false); setIsAddingNew(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  useEffect(() => {
    if (isAddingNew) inputRef.current?.focus()
  }, [isAddingNew])

  // Filter by search
  const filtered = useMemo(() => {
    if (!search) return rows
    const q = search.toLowerCase()
    return rows.filter((r) => r.value.toLowerCase().includes(q))
  }, [rows, search])

  // Prefix-match suggestions for new value
  const suggestions = useMemo(() => {
    if (!newValue) return []
    const q = newValue.toLowerCase()
    return rows.filter((r) => r.value.toLowerCase().startsWith(q)).slice(0, 5)
  }, [rows, newValue])

  // Selected label
  const selectedLabel = useMemo(() => {
    if (value == null) return null
    return rows.find((r) => r.id === value)?.value ?? `#${value}`
  }, [value, rows])

  const inputCls = cn(
    'w-full px-2 py-1 rounded text-xs',
    'bg-[var(--color-bg-base)] border border-[var(--color-border)]',
    'text-[var(--color-text-body)] placeholder:text-[var(--color-text-muted)]',
    'focus:outline-none focus:border-[var(--color-blue-primary)]/40',
  )

  return (
    <div ref={containerRef} className="relative">
      {/* Trigger */}
      <button
        type="button"
        onClick={() => { setIsOpen((v) => !v); setIsAddingNew(false) }}
        className={cn(
          'flex items-center justify-between gap-2 w-full px-2.5 py-1.5 rounded-md text-sm',
          'bg-[var(--color-bg-base)] border border-[var(--color-border)]',
          'text-[var(--color-text-body)] hover:border-[var(--color-blue-primary)]/30',
          'focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors',
        )}
      >
        <span className={cn('truncate', !selectedLabel && 'text-[var(--color-text-disabled)]')}>
          {isLoading ? 'Loading…' : selectedLabel ?? 'Select…'}
        </span>
        {isLoading
          ? <Loader2 className="w-3 h-3 animate-spin text-[var(--color-text-muted)] flex-shrink-0" />
          : <ChevronDown className="w-3 h-3 text-[var(--color-text-muted)] flex-shrink-0" />
        }
      </button>

      {/* Panel */}
      {isOpen && (
        <div className={cn(
          'absolute z-50 mt-1 w-full max-h-52 rounded-lg overflow-hidden flex flex-col',
          'lp-surface border border-[var(--color-border)] shadow-lg',
        )}>
          {/* Search */}
          <div className="p-1.5 border-b border-[var(--color-border)]">
            <input type="text" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search…" className={inputCls} />
          </div>

          {/* Options */}
          <div className="flex-1 overflow-y-auto panel-scroll-light">
            {filtered.map((row) => (
              <button
                key={row.id ?? row.value}
                onClick={() => { onChange(row.id); setIsOpen(false); setSearch('') }}
                className={cn(
                  'flex items-center gap-2 w-full px-2.5 py-1.5 text-left text-xs transition-colors',
                  value === row.id
                    ? 'bg-[var(--color-blue-primary)]/10 text-[var(--color-blue-primary)]'
                    : 'text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]',
                )}
              >
                <span className="truncate flex-1">{row.value}</span>
                {row.source === 'pending_staging' && (
                  <span className="text-[9px] px-1 py-0.5 rounded bg-[var(--color-partial)]/15 text-[var(--color-partial)] flex-shrink-0">
                    pending
                  </span>
                )}
              </button>
            ))}
            {filtered.length === 0 && !isLoading && (
              <p className="px-2.5 py-2 text-[10px] text-[var(--color-text-disabled)]">No matches</p>
            )}
          </div>

          {/* Add new */}
          <div className="border-t border-[var(--color-border)]">
            {isAddingNew ? (
              <div className="p-1.5 flex flex-col gap-1">
                <input ref={inputRef} type="text" value={newValue}
                  onChange={(e) => setNewValue(e.target.value)}
                  placeholder="Type new value…"
                  className={cn(inputCls, 'border-[var(--color-blue-primary)]/30')}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') { setIsAddingNew(false); setNewValue('') }
                  }}
                />
                {suggestions.length > 0 && (
                  <div className="flex flex-col">
                    {suggestions.map((s) => (
                      <button key={s.id ?? s.value}
                        onClick={() => {
                          onChange(s.id)
                          setIsOpen(false); setIsAddingNew(false); setNewValue(''); setSearch('')
                        }}
                        className="px-2 py-1 text-[10px] text-[var(--color-text-muted)] text-left hover:bg-[var(--lp-accent-soft)] rounded transition-colors"
                      >
                        {s.value}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <button onClick={() => setIsAddingNew(true)}
                className="flex items-center gap-1.5 w-full px-2.5 py-2 text-xs text-[var(--color-blue-primary)] hover:bg-[var(--color-blue-primary)]/5 transition-colors"
              >
                <Plus className="w-3 h-3" /> Add new
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
