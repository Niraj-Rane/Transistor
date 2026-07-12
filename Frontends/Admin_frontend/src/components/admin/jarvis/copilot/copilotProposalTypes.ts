'use client'

/**
 * Shared TypeScript types for the Copilot's camera-feature proposal, mirroring
 * the backend CameraProposal Pydantic model (services/copilot_service.py).
 * Kept in its own module so both copilotApi and useCopilotApply import the same
 * shape without a circular dependency.
 */

export interface CameraProposalRow {
  input_name:        string
  action:            string   // one of the CAMERA_ACTIONS strings
  canonical:         string
  canonical_id:      number | null
  ontology_category: string
  ui_display_group:  string
  feature_type:      string   // Photography | Videography | Both
  is_ai:             boolean
  subcategory:       string
  description:       string
  brand_alias:       string
  confidence:        number
  flag_reason:       string | null
}

export interface CameraProposalSummary {
  new_canonicals: number
  new_aliases:    number
  alias_only:     number
  flagged:        number
  discarded:      number
}

export interface CameraProposal {
  phone_brand: string
  rows:        CameraProposalRow[]
  summary:     CameraProposalSummary
  notes:       string
  /** Attached server-side; the resolved brand_id (or null). */
  _brand_id?:  number | null
}

/** Type guard — is this unknown object a CameraProposal? */
export function isCameraProposal(x: unknown): x is CameraProposal {
  if (!x || typeof x !== 'object') return false
  const o = x as Record<string, unknown>
  return Array.isArray(o.rows) && typeof o.summary === 'object'
}
