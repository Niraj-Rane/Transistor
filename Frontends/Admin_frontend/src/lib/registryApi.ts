import { adminApi, AdminApiError } from './adminApi'

/**
 * registryApi.ts — typed client for the Register Phones page (migration 084).
 *
 * Wraps the backend's /admin/registry/* endpoints — the data-entry front door
 * that sits BEFORE the scraper page. An admin registers one or more source URLs
 * against a phone (brand + model_name); creating the first URL for a phone
 * auto-creates its phone_lifecycle row, so "the phone exists" == "it has at
 * least one registered URL".
 *
 * Backend contract lives in admin_backend/app/api/registry.py.
 */

// ── Site templates (dropdown source) ────────────────────────────────────────

export interface SiteTemplate {
  site_name: string
  display_name: string
  /** true only for the Google Pixel templates, which need a scrape_identifier. */
  requires_identifier: boolean
}

export interface SiteTemplatesResponse {
  /** Official OEM template(s). Samsung returns 5 (era-dependent) → admin picks. */
  official: SiteTemplate[]
  /** The three universal aggregators, offered for every brand. */
  aggregators: SiteTemplate[]
  /** true when brand is Samsung (the admin must choose one of the 5 official). */
  samsung_multi: boolean
}

// ── Registration request/response ───────────────────────────────────────────

export interface RegisterUrlItem {
  site_name: string
  url: string
  /** Required only for google_pixel_* templates. */
  scrape_identifier?: string | null
}

export interface RegisterPhoneBody {
  brand: string
  model_name: string
  urls: RegisterUrlItem[]
}

export interface RegisteredEntry {
  site_name: string
  url_id: number | null
}

export interface SkippedEntry {
  site_name: string
  url_id: number | null
  /** Present when the skip was caused by a late insert error rather than a plain
   *  "already registered" duplicate. */
  error?: string
}

export interface UrlWarning {
  site_name: string
  url: string
  warnings: string[]
}

export interface RegisterPhoneResponse {
  phone_id: number
  /** true when this call created the phone_lifecycle row (brand-new phone). */
  created: boolean
  brand: string
  model_name: string
  registered: RegisteredEntry[]
  skipped_existing: SkippedEntry[]
  warnings: UrlWarning[]
}

// ── Current registration state (existing-phone lookup) ──────────────────────

export type SourceStatus =
  | 'not_scraped'
  | 'currently_scraping'
  | 'scraped_raw'
  | 'stored_mainDB'

export interface ExistingSource {
  url_id: number
  site_name: string
  url: string
  status: SourceStatus | string
}

export interface PhoneRegistration {
  registered: boolean
  phone_id?: number
  brand: string
  model_name: string
  scrape_status?: string
  commit_status?: string
  sources: ExistingSource[]
}

// ── Validation-failure shape (HTTP 400 URL_VALIDATION_FAILED) ───────────────

export interface ValidationFailure {
  site_name: string
  url: string
  error: string
}

// ── Calls ───────────────────────────────────────────────────────────────────

/** Existing brands, for the brand combobox's suggestions (free entry allowed). */
export function getRegistryBrands(): Promise<{ brands: string[] }> {
  return adminApi<{ brands: string[] }>('/admin/brands')
}

/** Templates the row's site dropdown should offer, narrowed to `brand`. */
export function getSiteTemplates(brand?: string): Promise<SiteTemplatesResponse> {
  return adminApi<SiteTemplatesResponse>('/admin/registry/site-templates', {
    query: { brand },
  })
}

/** Current registration state for a phone (sources + per-source status). */
export function getPhoneRegistration(
  brand: string,
  model_name: string,
): Promise<PhoneRegistration> {
  return adminApi<PhoneRegistration>('/admin/registry/phone', {
    query: { brand, model_name },
  })
}

/** Resolve-or-create the phone and register its URLs. */
export function registerPhone(body: RegisterPhoneBody): Promise<RegisterPhoneResponse> {
  return adminApi<RegisterPhoneResponse>('/admin/registry/phones', {
    method: 'POST',
    body,
  })
}

/**
 * Pull the per-URL failures out of a 400 URL_VALIDATION_FAILED error so the page
 * can flag the exact offending rows inline, instead of surfacing one opaque
 * banner. Returns null for any other error (caller falls back to reportError).
 *
 * The backend raises HTTPException(400, detail={error, message, failures}), so
 * AdminApiError.detail is { detail: { error, message, failures } }.
 */
export function extractValidationFailures(err: unknown): ValidationFailure[] | null {
  if (!(err instanceof AdminApiError) || err.status !== 400) return null
  const outer = err.detail as { detail?: unknown } | null
  const inner = (outer && typeof outer === 'object' && 'detail' in outer
    ? (outer as { detail: unknown }).detail
    : outer) as { error?: string; failures?: unknown } | null
  if (
    inner &&
    typeof inner === 'object' &&
    inner.error === 'URL_VALIDATION_FAILED' &&
    Array.isArray(inner.failures)
  ) {
    return inner.failures as ValidationFailure[]
  }
  return null
}
