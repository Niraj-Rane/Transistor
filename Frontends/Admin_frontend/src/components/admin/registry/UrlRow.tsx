'use client'

import { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { X, AlertTriangle, Info } from 'lucide-react'
import type { SiteTemplate } from '@/lib/registryApi'
import { TemplateSelect } from './TemplateSelect'

export interface UrlDraft {
  key: string
  site_name: string | null
  url: string
  scrape_identifier: string
  /** Server-side hard-validation error for this row (from a 400 response). */
  error?: string | null
}

export function UrlRow({
  row,
  index,
  official,
  aggregators,
  samsungMulti,
  takenSiteNames,
  existingSiteNames,
  brandChosen,
  templatesLoading,
  warnings,
  canRemove,
  onChange,
  onRemove,
}: {
  row: UrlDraft
  index: number
  official: SiteTemplate[]
  aggregators: SiteTemplate[]
  samsungMulti: boolean
  takenSiteNames: Set<string>
  existingSiteNames: Set<string>
  brandChosen: boolean
  templatesLoading?: boolean
  warnings?: string[]
  canRemove: boolean
  onChange: (patch: Partial<UrlDraft>) => void
  onRemove: () => void
}) {
  const selectedTemplate = useMemo(() => {
    if (!row.site_name) return null
    return [...official, ...aggregators].find((t) => t.site_name === row.site_name) ?? null
  }, [row.site_name, official, aggregators])

  const needsIdentifier = !!selectedTemplate?.requires_identifier
  const alreadyRegistered = !!row.site_name && existingSiteNames.has(row.site_name)

  return (
    <div
      className="lp-surface px-3 py-3 sm:px-4"
      style={row.error ? { borderColor: 'color-mix(in srgb, var(--color-error) 45%, transparent)' } : undefined}
    >
      <div className="flex items-start gap-2.5">
        <span className="lp-step-num mt-1.5" aria-hidden>{index + 1}</span>

        <div className="min-w-0 flex-1 flex flex-col gap-2">
          <div className="flex flex-col sm:flex-row gap-2">
            {/* Site template — fixed-ish width on desktop */}
            <div className="sm:w-56 flex-shrink-0">
              <TemplateSelect
                value={row.site_name}
                onChange={(site) => onChange({ site_name: site, error: null })}
                official={official}
                aggregators={aggregators}
                samsungMulti={samsungMulti}
                takenSiteNames={takenSiteNames}
                disabled={!brandChosen}
                disabledReason="Enter a brand first"
                loading={templatesLoading}
              />
            </div>

            {/* URL */}
            <div className="min-w-0 flex-1">
              <div
                className={cn(
                  'lp-field flex items-center w-full overflow-hidden px-4 h-12 text-sm',
                  row.url && 'lp-field-active',
                )}
              >
                <input
                  value={row.url}
                  onChange={(e) => onChange({ url: e.target.value, error: null })}
                  placeholder="https://…  (paste the source page URL)"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 w-full flex-1 bg-transparent text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none"
                />
              </div>
            </div>
          </div>

          {/* Pixel identifier — only for templates that require it */}
          {needsIdentifier && (
            <div
              className={cn(
                'lp-field flex items-center w-full overflow-hidden px-4 h-12 text-sm',
                row.scrape_identifier && 'lp-field-active',
              )}
            >
              <span className="text-[var(--color-text-muted)] text-xs font-medium mr-2 flex-shrink-0">
                Scrape&nbsp;ID
              </span>
              <input
                value={row.scrape_identifier}
                onChange={(e) => onChange({ scrape_identifier: e.target.value, error: null })}
                placeholder="e.g. Pixel10ProXL"
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 w-full flex-1 bg-transparent text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] outline-none"
              />
            </div>
          )}

          {/* Hard error (blocks submit) */}
          {row.error && (
            <p className="flex items-start gap-1.5 text-xs text-[var(--color-error)]">
              <AlertTriangle className="w-3.5 h-3.5 mt-px flex-shrink-0" />
              <span>{row.error}</span>
            </p>
          )}

          {/* Soft warnings from the last submit (shape / wayback) */}
          {!row.error && warnings && warnings.length > 0 && (
            <div className="flex flex-col gap-1">
              {warnings.map((w, i) => (
                <p key={i} className="flex items-start gap-1.5 text-xs text-[var(--color-partial)]">
                  <Info className="w-3.5 h-3.5 mt-px flex-shrink-0" />
                  <span>{w}</span>
                </p>
              ))}
            </div>
          )}

          {/* Already-registered notice (will be skipped, not an error) */}
          {!row.error && alreadyRegistered && (
            <p className="flex items-start gap-1.5 text-xs text-[var(--color-text-muted)]">
              <Info className="w-3.5 h-3.5 mt-px flex-shrink-0" />
              <span>This site is already registered for this phone — it&rsquo;ll be skipped.</span>
            </p>
          )}
        </div>

        {/* Remove */}
        <button
          type="button"
          onClick={onRemove}
          disabled={!canRemove}
          title="Remove this URL"
          className={cn(
            'mt-1 p-1.5 rounded-md text-[var(--color-text-disabled)] transition-colors flex-shrink-0',
            canRemove
              ? 'hover:text-[var(--color-error)] hover:bg-[var(--color-bg-elevated)]'
              : 'opacity-30 cursor-not-allowed',
          )}
          aria-label="Remove URL"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}
