'use client'

import { useState, useCallback, useEffect, useMemo, useRef, Fragment } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminApi, apiErrorMessage, AdminApiError } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { cn } from '@/lib/utils'
import {
  Plus, X, Check, AlertTriangle, CheckCircle, XCircle, Loader2,
  Globe, Building2, FilePlus2, Link2,
} from 'lucide-react'

// ─────────────────────────────────────────────────────────────────────────────
// This is the data-entry FRONT DOOR that sits before the Scraper. Unlike the
// scraper (which picks from phones that already exist), this page CREATES phones:
// the admin types a brand + model, chooses which source templates to register,
// pastes a URL per template, and submits. The backend resolve-or-creates the
// phone_lifecycle row and bulk-inserts url_registry rows.
//
// Backend contract (app/api/registry.py):
//   GET  /admin/registry/site-templates?brand=  -> { official[], aggregators[], samsung_multi }
//   GET  /admin/registry/phone?brand=&model_name= -> current registration state
//   POST /admin/registry/phones                  -> resolve-or-create + bulk insert
// ─────────────────────────────────────────────────────────────────────────────

// ── Types mirroring the backend ──────────────────────────────────────────────

interface SiteTemplate {
  site_name: string
  display_name: string
  requires_identifier: boolean   // true for google_pixel_* — needs scrape_identifier
}
interface SiteTemplatesResponse {
  official: SiteTemplate[]
  aggregators: SiteTemplate[]
  samsung_multi: boolean
}

type SourceStatus = 'not_scraped' | 'currently_scraping' | 'scraped_raw' | 'stored_mainDB' | 'run_c_complete'
interface ExistingSource {
  url_id: number
  site_name: string
  url: string
  status: SourceStatus
}
interface PhoneRegistration {
  registered: boolean
  phone_id?: number
  brand: string
  model_name: string
  scrape_status?: string
  commit_status?: string
  sources: ExistingSource[]
}

interface RegisterUrlItem {
  site_name: string
  url: string
  scrape_identifier?: string | null
}
interface RegisterResponse {
  phone_id: number
  created: boolean
  brand: string
  model_name: string
  registered: { site_name: string; url_id: number }[]
  skipped_existing: { site_name: string; url_id: number | null; error?: string }[]
  warnings: { site_name: string; url: string; warnings: string[] }[]
}

// A single row the admin is filling in: a chosen template + its URL + identifier.
interface DraftRow {
  key: string                 // stable react key
  site_name: string
  display_name: string
  requires_identifier: boolean
  url: string
  scrape_identifier: string
}

type SubmitState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'success'; data: RegisterResponse }
  | { kind: 'error'; message: string; failures?: { site_name: string; url: string; error: string }[] }

const SOURCE_COLOR_MAP: Record<SourceStatus, StatusColor> = {
  not_scraped:        'error',
  currently_scraping: 'running',
  scraped_raw:        'raw',
  stored_mainDB:      'done',
  run_c_complete:     'done',
}

// Debounce a fast-changing value (used for the live "already registered" lookup).
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

let rowSeq = 0
const newKey = () => `row_${++rowSeq}`

// ─────────────────────────────────────────────────────────────────────────────

export default function RegistryPage() {
  const [brand, setBrand] = useState('')
  const [modelName, setModelName] = useState('')
  const [rows, setRows] = useState<DraftRow[]>([])
  const [submit, setSubmit] = useState<SubmitState>({ kind: 'idle' })

  // Debounced identity for the "does this phone already exist?" lookup.
  const debBrand = useDebounced(brand.trim(), 400)
  const debModel = useDebounced(modelName.trim(), 400)
  const identityReady = debBrand.length > 0 && debModel.length > 0

  // ── Templates for the typed brand ──────────────────────────────────────────
  const templatesQ = useQuery({
    queryKey: ['registry-templates', debBrand.toLowerCase()],
    queryFn: () => adminApi<SiteTemplatesResponse>('/admin/registry/site-templates', {
      query: { brand: debBrand },
    }),
    enabled: debBrand.length > 0,
    staleTime: 5 * 60_000,
  })

  // ── Existing registration state for the typed phone ────────────────────────
  const existingQ = useQuery({
    queryKey: ['registry-existing', debBrand.toLowerCase(), debModel.toLowerCase()],
    queryFn: () => adminApi<PhoneRegistration>('/admin/registry/phone', {
      query: { brand: debBrand, model_name: debModel },
    }),
    enabled: identityReady,
    staleTime: 15_000,
  })

  const official = templatesQ.data?.official ?? []
  const aggregators = templatesQ.data?.aggregators ?? []
  const samsungMulti = templatesQ.data?.samsung_multi ?? false
  const existing = existingQ.data

  // Site names already registered for this phone (so we can disable re-adding).
  const registeredSites = useMemo(
    () => new Set((existing?.sources ?? []).map((s) => s.site_name)),
    [existing],
  )
  // Site names already present as a draft row (a phone allows one URL per site).
  const draftedSites = useMemo(() => new Set(rows.map((r) => r.site_name)), [rows])

  // When the brand changes, drop any draft rows whose template no longer applies
  // (e.g. admin typed "Samsung", added a Samsung template, then changed to "Apple").
  const prevBrandRef = useRef(debBrand)
  useEffect(() => {
    if (prevBrandRef.current !== debBrand) {
      prevBrandRef.current = debBrand
      setRows([])
      setSubmit({ kind: 'idle' })
    }
  }, [debBrand])

  // ── Adding / editing / removing draft rows ─────────────────────────────────
  const addRow = useCallback((t: SiteTemplate) => {
    setRows((prev) => {
      if (prev.some((r) => r.site_name === t.site_name)) return prev
      return [...prev, {
        key: newKey(),
        site_name: t.site_name,
        display_name: t.display_name,
        requires_identifier: t.requires_identifier,
        url: '',
        scrape_identifier: '',
      }]
    })
    setSubmit({ kind: 'idle' })
  }, [])

  const removeRow = useCallback((key: string) => {
    setRows((prev) => prev.filter((r) => r.key !== key))
  }, [])

  const patchRow = useCallback((key: string, patch: Partial<DraftRow>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }, [])

  // ── Validation for enabling submit ─────────────────────────────────────────
  const rowsValid = rows.length > 0 && rows.every((r) => {
    if (!r.url.trim()) return false
    if (r.requires_identifier && !r.scrape_identifier.trim()) return false
    return true
  })
  const canSubmit = identityReady && rowsValid && submit.kind !== 'loading'

  // ── Submit ─────────────────────────────────────────────────────────────────
  const handleSubmit = useCallback(async () => {
    if (!canSubmit) return
    setSubmit({ kind: 'loading' })

    const urls: RegisterUrlItem[] = rows.map((r) => ({
      site_name: r.site_name,
      url: r.url.trim(),
      scrape_identifier: r.requires_identifier ? r.scrape_identifier.trim() : null,
    }))

    try {
      const data = await adminApi<RegisterResponse>('/admin/registry/phones', {
        method: 'POST',
        body: { brand: debBrand, model_name: debModel, urls },
      })
      setSubmit({ kind: 'success', data })
      // Clear the successfully-registered rows; keep any that were skipped so the
      // admin can see what didn't take. Refetch existing state.
      const registeredSet = new Set(data.registered.map((r) => r.site_name))
      setRows((prev) => prev.filter((r) => !registeredSet.has(r.site_name)))
      existingQ.refetch()
    } catch (err) {
      // The backend returns a structured 400 with per-URL failures on validation.
      let failures: { site_name: string; url: string; error: string }[] | undefined
      if (err instanceof AdminApiError && err.detail && typeof err.detail === 'object') {
        const d = err.detail as { detail?: { failures?: typeof failures } }
        failures = d.detail?.failures
      }
      const parsed = reportError(err, '/admin/registry/phones', { context: 'Registry' })
      setSubmit({
        kind: 'error',
        message: failures?.length
          ? 'Some URLs failed validation — nothing was registered.'
          : (parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title),
        failures,
      })
    }
  }, [canSubmit, rows, debBrand, debModel, existingQ])

  // Failures keyed by site for inline display on the offending row.
  const failureBySite = useMemo(() => {
    if (submit.kind !== 'error' || !submit.failures) return new Map<string, string>()
    return new Map(submit.failures.map((f) => [f.site_name, f.error]))
  }, [submit])

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div
      className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 overflow-y-auto panel-scroll-light"
      style={{ minHeight: 'calc(100vh - 3rem)', position: 'relative' }}
    >
      <div className="w-full max-w-3xl mx-auto pt-[8vh] pb-24">

        {/* Title block */}
        <header className="text-center mb-8">
          <span className="lp-warm-chip mb-5">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
            Stage&nbsp;0 · Register sources
          </span>
          <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
            Register Phones
          </h1>
          <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-md mx-auto" style={{ textWrap: 'pretty' }}>
            Add source URLs for a phone — new or existing. Registering the first URL creates the phone; the Scraper then pulls each source.
          </p>
        </header>

        {/* ── Identity: brand + model (free text — this creates phones) ── */}
        <div className="lp-control-group w-full p-2 mb-4">
          <div className="flex flex-col sm:flex-row sm:items-stretch gap-2">
            <div className="flex-1 min-w-0">
              <label className="sr-only" htmlFor="reg-brand">Brand</label>
              <input
                id="reg-brand"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="Brand — e.g. Samsung"
                autoComplete="off"
                spellCheck={false}
                className={cn(
                  'lp-field w-full px-5 h-14 text-base outline-none',
                  brand && 'lp-field-active',
                )}
              />
            </div>
            <div className="flex-1 min-w-0">
              <label className="sr-only" htmlFor="reg-model">Model name</label>
              <input
                id="reg-model"
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                placeholder="Model — e.g. Galaxy S25 Ultra 5G"
                autoComplete="off"
                spellCheck={false}
                className={cn(
                  'lp-field w-full px-5 h-14 text-base outline-none',
                  modelName && 'lp-field-active',
                )}
              />
            </div>
          </div>
        </div>

        {/* ── Existing-registration banner ── */}
        {identityReady && existingQ.isFetching && (
          <div className="mb-4 flex items-center gap-2 px-4 py-2.5 text-sm text-[var(--color-text-muted)]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Checking registry…
          </div>
        )}
        {identityReady && !existingQ.isFetching && existing && (
          existing.registered ? (
            <div className="lp-surface mb-4 px-4 py-3.5" style={{ background: 'var(--lp-blue-soft)', borderColor: 'rgba(27,77,209,0.24)' }}>
              <div className="flex items-start gap-2.5">
                <CheckCircle className="w-4 h-4 text-[var(--color-blue-primary)] mt-0.5 flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-[var(--color-text-primary)] font-medium">
                    Already registered · phone #{existing.phone_id}
                  </p>
                  <p className="text-[13px] text-[var(--color-text-muted)] mt-0.5">
                    Adding more URLs appends new sources. Existing sites are locked below.
                  </p>
                  {existing.sources.length > 0 && (
                    <ul className="mt-2.5 flex flex-wrap gap-1.5">
                      {existing.sources.map((s) => (
                        <li
                          key={s.url_id}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2 py-1"
                          title={s.url}
                        >
                          <StatusDot color={SOURCE_COLOR_MAP[s.status] ?? 'pending'} size="sm" />
                          <span className="text-[12px] text-[var(--color-text-body)]">{s.site_name}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="mb-4 flex items-center gap-2 px-4 py-2.5 text-sm">
              <FilePlus2 className="w-4 h-4 text-[var(--lp-gold-text)] flex-shrink-0" />
              <span className="text-[var(--color-text-body)]">
                New phone — this will be created when you register the first URL.
              </span>
            </div>
          )
        )}

        {/* ── Template picker + draft rows (only once a brand is typed) ── */}
        {debBrand.length > 0 && (
          <>
            {/* Samsung guidance — the one brand where the admin MUST pick a template. */}
            {samsungMulti && (
              <div className="mb-3 flex items-start gap-2 px-1 text-[13px] text-[var(--color-text-muted)]">
                <AlertTriangle className="w-3.5 h-3.5 text-[var(--color-partial)] mt-0.5 flex-shrink-0" />
                <span>Samsung has five era-specific official templates — pick the one matching this model’s launch window.</span>
              </div>
            )}

            {/* Template chips, grouped: Official then Aggregators. */}
            <div className="mb-5 space-y-3">
              <TemplateGroup
                icon={<Building2 className="w-3.5 h-3.5" />}
                label={samsungMulti ? 'Official templates (choose one)' : 'Official'}
                templates={official}
                loading={templatesQ.isLoading}
                registeredSites={registeredSites}
                draftedSites={draftedSites}
                onPick={addRow}
                emptyHint="No official template for this brand — use an aggregator below."
              />
              <TemplateGroup
                icon={<Globe className="w-3.5 h-3.5" />}
                label="Aggregators (any brand)"
                templates={aggregators}
                loading={templatesQ.isLoading}
                registeredSites={registeredSites}
                draftedSites={draftedSites}
                onPick={addRow}
              />
            </div>

            {/* Draft rows — one URL input per chosen template. */}
            {rows.length > 0 && (
              <div className="lp-surface p-3 sm:p-4 mb-4">
                <div className="flex flex-col gap-3">
                  {rows.map((r) => {
                    const failure = failureBySite.get(r.site_name)
                    return (
                      <div key={r.key} className="flex flex-col gap-2">
                        <div className="flex items-start gap-2">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1.5">
                              <Link2 className="w-3.5 h-3.5 text-[var(--color-text-muted)] flex-shrink-0" />
                              <span className="text-[13px] font-medium text-[var(--color-text-primary)] truncate">
                                {r.display_name}
                              </span>
                              <span className="text-[11px] text-[var(--color-text-disabled)] font-mono">{r.site_name}</span>
                            </div>
                            <input
                              value={r.url}
                              onChange={(e) => patchRow(r.key, { url: e.target.value })}
                              placeholder="Paste the source URL…"
                              autoComplete="off"
                              spellCheck={false}
                              className={cn(
                                'lp-field w-full px-3.5 h-11 text-sm outline-none',
                                r.url && 'lp-field-active',
                                failure && '!border-[var(--color-error)]',
                              )}
                            />
                            {/* Pixel templates need a scrape identifier. */}
                            {r.requires_identifier && (
                              <input
                                value={r.scrape_identifier}
                                onChange={(e) => patchRow(r.key, { scrape_identifier: e.target.value })}
                                placeholder="Scrape identifier (required for Pixel) — e.g. pixel-9-pro"
                                autoComplete="off"
                                spellCheck={false}
                                className={cn(
                                  'lp-field w-full px-3.5 h-10 text-sm outline-none mt-2',
                                  r.scrape_identifier && 'lp-field-active',
                                )}
                              />
                            )}
                            {failure && (
                              <p className="text-[12px] text-[var(--color-error)] mt-1.5 flex items-start gap-1.5">
                                <XCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                                {failure}
                              </p>
                            )}
                          </div>
                          <button
                            onClick={() => removeRow(r.key)}
                            title="Remove this source"
                            className="lp-btn-ghost flex items-center justify-center w-11 h-11 !rounded-xl flex-shrink-0 mt-[26px]"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* ── Action bar: status left, submit right ── */}
            <div className="flex items-stretch gap-3">
              <div className="flex-1 min-w-0 flex items-center">
                {submit.kind === 'success' && (
                  <RegisterResult data={submit.data} />
                )}
                {submit.kind === 'error' && (
                  <div className="lp-surface w-full flex items-start gap-2.5 px-4 py-3" style={{ background: 'rgba(194,53,31,0.06)', borderColor: 'rgba(194,53,31,0.30)' }}>
                    <XCircle className="w-4 h-4 text-[var(--color-error)] mt-0.5 flex-shrink-0" />
                    <p className="text-sm text-[var(--color-error)]">{submit.message}</p>
                  </div>
                )}
                {submit.kind === 'idle' && rows.length === 0 && (
                  <p className="text-[13px] text-[var(--color-text-muted)] px-1">
                    Pick at least one template above to add a source URL.
                  </p>
                )}
              </div>

              <button
                onClick={handleSubmit}
                disabled={!canSubmit}
                title="Register these sources"
                className="lp-btn-blue flex items-center justify-center gap-2 px-6 h-14 flex-shrink-0"
              >
                {submit.kind === 'loading'
                  ? <><Loader2 className="w-5 h-5 animate-spin" /> Registering…</>
                  : <><Check className="w-5 h-5" /> Register {rows.length > 0 ? `${rows.length} source${rows.length > 1 ? 's' : ''}` : ''}</>
                }
              </button>
            </div>
          </>
        )}

        {/* Teaching state — before a brand is typed. */}
        {debBrand.length === 0 && (
          <ol className="mt-16 flex flex-col sm:flex-row sm:items-start sm:justify-center gap-5 sm:gap-2 animate-[fadeSlideIn_0.4s_ease_both]">
            {[
              { n: 1, title: 'Name the phone', desc: 'Type the brand and exact model name.' },
              { n: 2, title: 'Pick sources', desc: 'Choose the official template and any aggregators.' },
              { n: 3, title: 'Paste & register', desc: 'Add a URL per source; submit to create the phone.' },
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

      </div>
    </div>
  )
}

// ── Template chip group ──────────────────────────────────────────────────────

function TemplateGroup({
  icon, label, templates, loading, registeredSites, draftedSites, onPick, emptyHint,
}: {
  icon: React.ReactNode
  label: string
  templates: SiteTemplate[]
  loading: boolean
  registeredSites: Set<string>
  draftedSites: Set<string>
  onPick: (t: SiteTemplate) => void
  emptyHint?: string
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
        {icon}
        {label}
      </div>
      {loading ? (
        <div className="flex gap-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-9 w-32 rounded-xl bg-[var(--color-bg-elevated)] animate-pulse" />
          ))}
        </div>
      ) : templates.length === 0 ? (
        <p className="text-[13px] text-[var(--color-text-disabled)]">{emptyHint ?? 'None available.'}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {templates.map((t) => {
            const already = registeredSites.has(t.site_name)
            const drafted = draftedSites.has(t.site_name)
            const disabled = already || drafted
            return (
              <button
                key={t.site_name}
                onClick={() => !disabled && onPick(t)}
                disabled={disabled}
                title={already ? 'Already registered for this phone' : drafted ? 'Already added below' : `Add ${t.display_name}`}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-xl border px-3 h-9 text-[13px] font-medium transition-all',
                  disabled
                    ? 'border-[var(--color-border)] bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] cursor-not-allowed'
                    : 'border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text-body)] hover:border-[var(--color-blue-primary)] hover:text-[var(--color-text-primary)] hover:-translate-y-px',
                )}
              >
                {already ? <Check className="w-3.5 h-3.5 text-[var(--color-done)]" />
                  : drafted ? <Check className="w-3.5 h-3.5" />
                  : <Plus className="w-3.5 h-3.5" />}
                {t.display_name}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ── Success result card ──────────────────────────────────────────────────────

function RegisterResult({ data }: { data: RegisterResponse }) {
  const hasWarnings = data.warnings.length > 0
  const hasSkipped = data.skipped_existing.length > 0
  return (
    <div className="lp-surface w-full px-4 py-3" style={{ background: 'rgba(30,142,74,0.07)', borderColor: 'rgba(30,142,74,0.30)' }}>
      <div className="flex items-start gap-2.5">
        <CheckCircle className="w-4 h-4 text-[var(--color-done)] mt-0.5 flex-shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-[var(--color-done)] font-medium">
            {data.created ? 'Phone created' : 'Sources added'} · {data.brand} {data.model_name} · #{data.phone_id}
          </p>
          <p className="text-[13px] text-[var(--color-text-body)] mt-0.5">
            {data.registered.length} registered
            {hasSkipped ? ` · ${data.skipped_existing.length} skipped (already present)` : ''}
          </p>
          {hasWarnings && (
            <ul className="mt-1.5 space-y-1">
              {data.warnings.map((w, i) => (
                <li key={i} className="text-[12px] text-[var(--color-partial)] flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  <span><span className="font-medium">{w.site_name}:</span> {w.warnings.join('; ')}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
