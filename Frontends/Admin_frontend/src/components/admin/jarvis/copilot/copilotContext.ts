'use client'

/**
 * copilotContext — derives a compact, serializable snapshot of the current
 * Jarvis page state for the Copilot.
 *
 * Design goals:
 *   - SMALL: never dump the entire final_json every turn. We send identifiers,
 *     gate summary, pending-staging summary, and (optionally) one focused field
 *     group. The Copilot can ask the backend for more via a dedicated endpoint.
 *   - PURE: this module only reads from the Zustand store snapshot passed in.
 *     The React hook layer (useCopilotContext) adds route + focus info.
 *   - STABLE SHAPE: the backend /approval/copilot/* endpoints rely on this
 *     exact contract. Bump `context_version` if the shape changes.
 *
 * This file deliberately has NO React imports so it can be unit-tested and
 * reused server-bound without pulling in hooks.
 */

import type {
  ApprovalPackage,
  StagingEntry,
  GateConditions,
} from '@/store/jarvisStore'
import type { SerializedField } from '@/store/copilotActionRegistry'

export const COPILOT_CONTEXT_VERSION = 2

// ── Public shape sent to the backend ────────────────────────────────────────

export interface CopilotPhoneIdentity {
  final_id:        number | null
  url_registry_id: number | null
  normalized_id:   number | null
  /** Resolved brand + model name when the queue lookup is available. */
  brand:           string | null
  model_name:      string | null
}

export interface CopilotGateSummary {
  spec_human_approved:      boolean
  has_unresolved_conflicts: boolean
  pending_staging_values:   number
  fields_remaining_null:    number
  ready_for_commit:         boolean
}

export interface CopilotStagingSummary {
  pending_count: number
  /** Grouped count by target_lookup_table so the Copilot can see at a glance
   *  e.g. { "lookup_camera_features": 12, "lookup_audio_codecs": 3 }. */
  by_target_table: Record<string, number>
  /** First N raw entries (capped) so the Copilot has concrete examples without
   *  the full list. Use the dedicated endpoint to fetch all of them. */
  sample_entries: Array<{
    staging_id:          number
    extracted_value:     string
    target_lookup_table: string
    field_path:          string
    status:              string
  }>
}

/**
 * The focused field group the admin is currently looking at (e.g. camera
 * features). The panel sets this; we extract just that slice of final_json so
 * the Copilot reasons over the right data without seeing everything.
 */
export interface CopilotFocusedField {
  field_path: string
  /** The value of that field from final_json (may be array/object/scalar). */
  value: unknown
}

export interface CopilotPageContext {
  context_version: number
  /** Route path from usePathname() — note (admin) parens are NOT in the URL. */
  route: string
  /** Friendly page name derived from the route (e.g. 'Scraper'). */
  page_name: string
  /** True when a phone editor session is active (phonePackage loaded). */
  has_active_phone: boolean
  identity:        CopilotPhoneIdentity
  gate:            CopilotGateSummary | null
  staging:         CopilotStagingSummary | null
  focused_field:   CopilotFocusedField | null
  /** Top-level keys present in final_json — lets the Copilot know what exists
   *  without us shipping all values. It can request any key explicitly. */
  final_json_keys: string[]
  /** Generic page vision: visible text of the main content area (trimmed).
   *  Lets the Copilot answer 'what does this page do' on ANY page. */
  page_text: string
  /** Fillable fields the current page registered with the action registry.
   *  The ONLY things the Copilot may write to — no triggering actions exist
   *  here by construction. */
  fields: SerializedField[]
}

// ── Derivation helpers ───────────────────────────────────────────────────────

const MAX_SAMPLE_STAGING = 15

function summarizeGate(gate: GateConditions | undefined | null): CopilotGateSummary | null {
  if (!gate) return null
  return {
    spec_human_approved:      gate.spec_human_approved,
    has_unresolved_conflicts: gate.has_unresolved_conflicts,
    pending_staging_values:   gate.pending_staging_values,
    fields_remaining_null:    gate.fields_remaining_null,
    ready_for_commit:         gate.ready_for_commit,
  }
}

function summarizeStaging(entries: StagingEntry[] | undefined | null): CopilotStagingSummary | null {
  if (!entries) return null
  const byTable: Record<string, number> = {}
  for (const e of entries) {
    byTable[e.target_lookup_table] = (byTable[e.target_lookup_table] ?? 0) + 1
  }
  return {
    pending_count:   entries.length,
    by_target_table: byTable,
    sample_entries:  entries.slice(0, MAX_SAMPLE_STAGING).map((e) => ({
      staging_id:          e.staging_id,
      extracted_value:     e.extracted_value,
      target_lookup_table: e.target_lookup_table,
      field_path:          e.field_path,
      status:              e.status,
    })),
  }
}

/**
 * Read a (possibly dotted / bracketed) field_path out of final_json.
 * Supports simple "a.b.c" and "a.b[0].c" style paths used across Jarvis.
 * Returns undefined if any segment is missing.
 */
export function readFieldPath(
  json: Record<string, unknown> | null,
  fieldPath: string,
): unknown {
  if (!json || !fieldPath) return undefined
  // Normalize bracket indices into dot segments: a.b[0].c -> a.b.0.c
  const segments = fieldPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)

  let cur: unknown = json
  for (const seg of segments) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

// ── Page vision ──────────────────────────────────────────────────────────────

const MAX_PAGE_TEXT = 4000

/** Map a route to a friendly page name for the system prompt. */
export function pageNameFromRoute(route: string): string {
  const seg = route.split('/').filter(Boolean).pop() ?? ''
  const map: Record<string, string> = {
    scraper: 'Scraper', youtube: 'YouTube', extraction: 'Extraction',
    normalizer: 'Normalizer', enrichment: 'Enrichment', jarvis: 'Jarvis',
    embedding: 'Embedding', products: 'Products', admin: 'Admin Dashboard',
  }
  if (map[seg]) return map[seg]
  // jarvis/[final_id] etc. — fall back to the parent segment.
  const parts = route.split('/').filter(Boolean)
  for (let i = parts.length - 1; i >= 0; i--) {
    if (map[parts[i]]) return map[parts[i]]
  }
  return 'Admin'
}

/**
 * Capture the visible text of the main content area. Browser-only (uses the
 * DOM); returns '' on the server. Strips the Copilot's own panel so it never
 * reads its own chat back. Trimmed to a bound so the prompt stays reasonable.
 */
export function capturePageText(): string {
  if (typeof document === 'undefined') return ''
  const main = document.querySelector('main') ?? document.body
  if (!main) return ''
  // Clone so we can strip the copilot UI without mutating the live DOM.
  const clone = main.cloneNode(true) as HTMLElement
  clone.querySelectorAll('[aria-label="Jarvis Copilot"], [data-copilot-ignore]').forEach((n) => n.remove())
  const text = (clone.innerText || clone.textContent || '')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.length > MAX_PAGE_TEXT ? text.slice(0, MAX_PAGE_TEXT) + '…' : text
}

// ── Main builder ─────────────────────────────────────────────────────────────

export interface BuildContextArgs {
  route: string
  phonePackage: ApprovalPackage | null
  finalId: number | null
  /** Resolved from the phone queue lookup, if available. */
  brand: string | null
  modelName: string | null
  /** The field_path the panel says is currently in focus, or null. */
  focusedFieldPath: string | null
  /** Visible page text (captured at send time). */
  pageText?: string
  /** Fields the current page registered. */
  fields?: SerializedField[]
}

export function buildCopilotPageContext(args: BuildContextArgs): CopilotPageContext {
  const { route, phonePackage, finalId, brand, modelName, focusedFieldPath } = args

  const finalJson = phonePackage?.final_json ?? null
  const finalJsonKeys = finalJson ? Object.keys(finalJson) : []

  let focused: CopilotFocusedField | null = null
  if (focusedFieldPath) {
    focused = {
      field_path: focusedFieldPath,
      value:      readFieldPath(finalJson, focusedFieldPath),
    }
  }

  return {
    context_version: COPILOT_CONTEXT_VERSION,
    route,
    page_name: pageNameFromRoute(route),
    has_active_phone: !!phonePackage,
    identity: {
      final_id:        phonePackage?.final_id ?? finalId ?? null,
      url_registry_id: phonePackage?.url_registry_id ?? null,
      normalized_id:   phonePackage?.normalized_id ?? null,
      brand:           brand ?? null,
      model_name:      modelName ?? null,
    },
    gate:          summarizeGate(phonePackage?.gate_conditions),
    staging:       summarizeStaging(phonePackage?.pending_staging),
    focused_field: focused,
    final_json_keys: finalJsonKeys,
    page_text: args.pageText ?? '',
    fields:    args.fields ?? [],
  }
}
