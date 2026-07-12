'use client'

import { cn } from '@/lib/utils'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { CheckCircle2, Sparkles } from 'lucide-react'
import type { PhoneRegistration } from '@/lib/registryApi'

// Source scrape status → visual language, mirrored from the scraper page.
const SITE_COLOR: Record<string, StatusColor> = {
  not_scraped: 'error',
  currently_scraping: 'running',
  scraped_raw: 'raw',
  stored_mainDB: 'done',
}
const SITE_LABEL: Record<string, string> = {
  not_scraped: 'Not scraped',
  currently_scraping: 'Scraping…',
  scraped_raw: 'Scraped',
  stored_mainDB: 'In main DB',
}
// Static literal classes so Tailwind's JIT generates them (never build these
// dynamically as `text-[var(--color-${x})]` — the JIT won't see the class).
const SITE_TEXT: Record<string, string> = {
  not_scraped: 'text-[var(--color-error)]',
  currently_scraping: 'text-[var(--color-running)]',
  scraped_raw: 'text-[var(--color-raw)]',
  stored_mainDB: 'text-[var(--color-done)]',
}

export function ExistingRegistration({ data }: { data: PhoneRegistration }) {
  // Brand-new phone: a calm confirmation that a lifecycle row will be created.
  if (!data.registered) {
    return (
      <div
        className="lp-surface flex items-center gap-2.5 px-4 py-3"
        style={{ background: 'var(--lp-gold-soft)', borderColor: 'rgba(194,161,74,0.34)' }}
      >
        <Sparkles className="w-4 h-4 flex-shrink-0" style={{ color: 'var(--lp-gold-deep)' }} />
        <p className="text-sm" style={{ color: 'var(--lp-gold-deep)' }}>
          New phone — registering the first URL creates it in the pipeline.
        </p>
      </div>
    )
  }

  return (
    <div className="lp-surface overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--color-border)]">
        <CheckCircle2 className="w-4 h-4 text-[var(--color-done)] flex-shrink-0" />
        <span className="text-sm font-medium text-[var(--color-text-primary)]">
          Already registered
        </span>
        <span className="text-xs text-[var(--color-text-disabled)] font-mono">
          #{data.phone_id}
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          {data.scrape_status && (
            <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)]">
              scrape: {data.scrape_status}
            </span>
          )}
          {data.commit_status && (
            <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)]">
              {data.commit_status}
            </span>
          )}
        </span>
      </div>

      <ul>
        {data.sources.map((s) => (
          <li
            key={s.url_id}
            className="flex items-center gap-2.5 px-4 py-2.5 border-b border-[var(--color-border-subtle)] last:border-b-0"
          >
            <StatusDot color={SITE_COLOR[s.status] ?? 'pending'} size="sm" />
            <span className="text-sm text-[var(--color-text-primary)] font-medium flex-shrink-0">
              {s.site_name}
            </span>
            <a
              href={s.url}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 flex-1 truncate text-xs text-[var(--color-text-muted)] hover:text-[var(--color-blue-primary)] transition-colors"
              title={s.url}
            >
              {s.url}
            </a>
            <span
              className={cn(
                'text-[11px] flex-shrink-0',
                SITE_TEXT[s.status] ?? 'text-[var(--color-pending)]',
              )}
            >
              {SITE_LABEL[s.status] ?? s.status}
            </span>
          </li>
        ))}
        {data.sources.length === 0 && (
          <li className="px-4 py-3 text-xs text-[var(--color-text-muted)]">
            Registered, but no source URLs yet.
          </li>
        )}
      </ul>
    </div>
  )
}
