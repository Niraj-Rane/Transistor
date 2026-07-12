// ============================================================
// Phase 11 — Staging Queue & Dynamic Wizard Types
// Aligned to actual backend response shapes.
// ============================================================

// ─── Staging Entry ────────────────────────────────────────────
// Matches pipeline.lookup_value_staging columns returned by
// GET /approval/staging-queue and fetch_pending_staging_entries

export interface StagingEntry {
  staging_id:          number
  extracted_value:     string   // backend column name — NOT unresolved_value
  target_lookup_table: string
  field_path:          string
  source_stage:        string
  status:              string
  created_at:          string
  // These are NOT on the staging row — sourced from jarvisStore.phonePackage
  // when building resolve request bodies
}

// ─── Resolved Staging Entry ───────────────────────────────────
// Returned by GET /approval/staging-queue/resolved (status != 'pending_review').
// Same shape as StagingEntry plus the resolution metadata persisted on the row
// after /staging/resolve. Used by the Staged tab to render the frozen, read-only
// view of locked-in cards after lock-in.
//
// resolved_lookup_name is enriched server-side for status='mapped_to_existing'
// rows by looking up the canonical display name on the target lookup table.
// May be null for malformed target_lookup_table values or rows with other status.

export interface ResolvedStagingEntry extends StagingEntry {
  resolution:              StagingResolution | null
  resolved_lookup_id:      number | null
  resolved_lookup_name:    string | null
  resolution_target_table: string | null
  new_row_data:            Record<string, unknown> | null
  reviewed_at:             string | null
}

export type StagingResolution = 'inserted_new' | 'mapped_to_existing' | 'commit_as_null'

/** Grouped staging entries by lookup table (built client-side) */
export interface StagingGroup {
  table:         string
  label:         string
  entries:       StagingEntry[]
  resolvedCount: number
  totalCount:    number
}

// ─── Staging Queue Response ───────────────────────────────────
// Matches GET /approval/staging-queue response shape exactly

export interface StagingQueueResponse {
  url_registry_id: number
  pending_count:   number
  by_lookup_table: Record<string, StagingEntry[]>
}

// ─── Resolved Staging Queue Response ──────────────────────────
// Matches GET /approval/staging-queue/resolved response shape exactly

export interface ResolvedStagingQueueResponse {
  url_registry_id: number
  resolved_count:  number
  by_lookup_table: Record<string, ResolvedStagingEntry[]>
}

// ─── Lookup Schema ────────────────────────────────────────────
// Matches GET /admin/lookup/schema response — columns array shape
// Backend returns: { name, type, nullable, is_pk, is_fk, fk_table?, fk_display_column? }

export interface LookupColumnDef {
  name:              string
  type:              string  // 'text' | 'integer' | 'boolean' | 'serial' | 'timestamp'
  nullable:          boolean
  is_pk:             boolean
  is_fk:             boolean
  fk_table?:         string | null
  fk_display_column?: string | null
  /** Allowed values for CHECK-constrained enum columns (e.g. ontology_category,
   *  ui_display_group, feature_type). Present → render a dropdown. */
  allowed_values?:   string[] | null
}

export interface LookupSchema {
  table:   string
  columns: LookupColumnDef[]
}

// ─── Lookup Values ────────────────────────────────────────────
// Matches GET /admin/lookup/values response — values array shape
// Backend returns: { id, value, source: 'committed' | 'pending_staging' }

export interface LookupValueRow {
  id:     number | null
  value:  string                        // the canonical string value
  source: 'committed' | 'pending_staging'
  /** Layer-1 UI display group for grouped-feature fields. For camera features
   *  this is lookup_camera_features.ui_display_group; for AI features the backend
   *  surfaces lookup_ai_features.category under this same key. Used by the
   *  rendered panel to bucket pills under their display group. Absent otherwise. */
  ui_display_group?: string | null
}

export interface LookupValuesResponse {
  table:                    string
  column:                   string
  values:                   LookupValueRow[]
  includes_pending_staging: boolean
}

// ─── Resolution Request Bodies ───────────────────────────────

export interface StagingResolveRequest {
  staging_id:               number
  final_id:                 number
  url_registry_id:          number
  resolution:               StagingResolution
  resolved_lookup_id?:      number | null
  resolution_target_table?: string
  new_row_data?:            Record<string, unknown> | null
}

// ─── Camera Feature Wizard ───────────────────────────────────

export type CameraWizardMode = 'top_down' | 'canonical_first'
