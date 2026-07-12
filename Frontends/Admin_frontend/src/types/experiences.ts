// ============================================================
// Phase 12 — Experiences Types
// Aligned to actual backend response shapes from extraction_repository.
// ============================================================

// Matches phone_experiences columns returned by fetch_experiences_for_phone
// NOTE: category is stored as category_id (int FK) in the DB.
// The list endpoint groups by category_id; the frontend shows category_id
// as the group key and can label it numerically until a lookup is added.
export interface Experience {
  experience_id:   number
  exp_run_id:      number
  url_registry_id: number
  category_id:     number     // FK to lookup_experience_categories
  experience_text: string     // editable via experience/edit with field='experience_text'
  sentiment:       string     // 'Positive'|'Negative'|'Neutral'|'Mixed' - editable via field='sentiment'
  evidence_quote:  string     // IMMUTABLE - permanent audit artifact
  confidence:      number
  is_suppressed:   boolean
  is_superseded:   boolean
  admin_edited:    boolean
  created_at:      string
  updated_at:      string | null
  // YouTube source attribution (joined from video registry + channels)
  video_title:     string | null
  video_url:       string | null
  channel_name:    string | null
  // Category label (joined from lookup_experience_categories)
  category_name:   string
}

// Backend returns { url_registry_id, total, by_category: { [category_id]: Experience[] } }
export interface ExperiencesResponse {
  url_registry_id: number
  total:           number
  by_category:     Record<string, Experience[]>  // keys are category_id as strings
}

// POST /approval/experience/edit — only these two fields are editable
// field must be 'experience_text' | 'sentiment' exactly (backend validates this)
export interface ExperienceEditPayload {
  session_id:      number
  experience_id:   number
  field:           'experience_text' | 'sentiment'
  new_value:       string
  override_reason?: string | null
}

// POST /approval/experiences/approve
export interface ExperiencesApprovePayload {
  final_id:        number
  url_registry_id: number
}
