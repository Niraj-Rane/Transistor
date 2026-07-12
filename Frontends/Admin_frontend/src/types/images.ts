// C8 — Image ingestion types (admin frontend).
// Mirrors the backend contracts in app/api/images.py (pipeline.image_staging queue
// + the approve-then-upload flow).

export type IngestAngle = 'front' | 'back' | 'front_back' | 'other'

// One render returned by POST /images/ingest.
export interface IngestStagedRender {
  staging_id:    number
  angle_label:   string        // 'front' | 'back' | 'front_back_N' | 'other'
  image_type_id: number | null // 1=Front View, 2=Back View, null=admin classifies
  preview_url:   string        // /images/preview/{staging_id}
  width:         number
  height:        number
  size_bytes:    number
}

export interface IngestResponse {
  staged: IngestStagedRender[]
}

// A row from pipeline.image_staging (the review queue).
export interface StagingRow {
  staging_id:          number
  source_kind:         'url' | 'file'
  source_url:          string | null
  source_filename:     string | null
  requested_angle:     IngestAngle
  processed_bytes:     number | null
  width:               number | null
  height:              number | null
  short_hash:          string | null
  model_id:            number | null
  color:               string | null
  image_type_id:       number | null
  alt_text:            string | null
  status:              'processing' | 'ready' | 'approved' | 'denied' | 'failed'
  created_at:          string
}

export interface QueueResponse {
  count:  number
  images: StagingRow[]
}

export interface ColorsResponse {
  model_id: number
  colors:   string[]
}

// image_type_id -> label, mirroring mobile_specs.lookup_image_types.
export const IMAGE_TYPE_LABELS: Record<number, string> = {
  1: 'Front View',
  2: 'Back View',
  3: 'Top View',
  4: 'Bottom View',
  5: 'Left Side View',
  6: 'Right Side View',
  7: 'Angled View',
}
