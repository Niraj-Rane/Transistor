// Types for the Embedding tab (EM7 console).

export interface EmbeddingPhoneListItem {
  model_id:    number
  brand:       string
  model_name:  string
  embedded:    boolean
  embedded_at: string | null
}

export interface EmbeddingPhonesResponse {
  total_returned: number
  phones:         EmbeddingPhoneListItem[]
}

export interface EmbeddingPreview {
  model_id:              number
  phone:                 string | null
  document:              string
  document_hash:         string
  current_document_hash: string | null
  is_unchanged:          boolean
  char_length:           number
  token_estimate:        number
  run_b_count:           number
  run_c_count:           number
  trimmed_count:         number
  sections:              Record<string, number[]>
  already_embedded:      boolean
}

export interface EmbeddingStatusResponse {
  model_id: number
  embedding: {
    document_hash?:           string
    document_char_length?:    number
    document_token_estimate?: number
    run_b_count?:             number
    run_c_count?:             number
    trimmed_entry_count?:     number
    embedding_model?:         string
    embedding_dim?:           number
    embedded_at?:             string
  } | null
  last_run: {
    status?:       string
    triggered_by?: string
    finished_at?:  string
    error_message?: string | null
  } | null
  active_queue_job: {
    queue_id?: number
    status?:   string
    reason?:   string
  } | null
}

export interface EnqueueResponse {
  model_id: number
  reason:   string
  status:   string
  message:  string
}
