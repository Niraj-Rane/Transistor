'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

interface EnumSelectProps {
  value:        string | null
  options:      string[]
  onChange:     (v: string | null) => void
  placeholder?: string
}

/**
 * EnumSelect — styled dropdown for CHECK-constraint enum columns.
 *
 * Matches the frosted design language used across the staging wizards
 * (mirrors LookupDropdown): frosted trigger, frosted floating panel, hover
 * rows, cyan-tinted selected row. Options are a fixed string[] (the DB
 * CHECK-constraint allowed_values) — no free text, no remote query.
 *
 * Used by DynamicWizard and CameraFeatureWizard for any column whose schema
 * carries allowed_values (ontology_category, ui_display_group, feature_type, …).
 */
export function EnumSelect({
  value, options, onChange, placeholder = 'Select…',
}: EnumSelectProps) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  return (
    <div ref={containerRef} className="relative">
      {/* Trigger */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'flex items-center justify-between gap-2 w-full px-2.5 py-1.5 rounded-md text-sm',
          'bg-[var(--color-bg-base)] border border-[var(--color-border)]',
          'text-[var(--color-text-body)] hover:border-[var(--color-blue-primary)]/30',
          'focus:outline-none focus:border-[var(--color-blue-primary)]/50 transition-colors',
        )}
      >
        <span className={cn('truncate', !value && 'text-[var(--color-text-disabled)]')}>
          {value ?? placeholder}
        </span>
        <ChevronDown className="w-3 h-3 text-[var(--color-text-muted)] flex-shrink-0" />
      </button>

      {/* Panel */}
      {open && (
        <div className={cn(
          'absolute z-50 mt-1 w-full max-h-52 rounded-lg overflow-hidden flex flex-col',
          'lp-surface border border-[var(--color-border)] shadow-lg',
        )}>
          <div className="flex-1 overflow-y-auto panel-scroll-light">
            {options.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => { onChange(opt); setOpen(false) }}
                className={cn(
                  'flex items-center gap-2 w-full px-2.5 py-1.5 text-left text-xs transition-colors',
                  value === opt
                    ? 'bg-[var(--color-blue-primary)]/10 text-[var(--color-blue-primary)]'
                    : 'text-[var(--color-text-body)] hover:bg-[var(--lp-accent-soft)]',
                )}
              >
                <span className="truncate flex-1">{opt}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
