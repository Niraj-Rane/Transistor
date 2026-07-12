// Shapes returned by the user backend product endpoints.
// Mirrors admin_backend/app/services/spec_assembler.py output.

export type Val = string | number | boolean | null

// { display, raw } dual shape — only on the filterable card fields.
export interface Dual {
  display: string | null
  raw: number | null
}

// One variant within a card. Carries raw ints (for client-side filtering) and
// display strings (for rendering). `index` deep-links to the detail page.
export interface CardVariant {
  index: number
  is_base: boolean
  ram: number | null
  storage: number | null
  price: number | null
  ram_display: string | null
  storage_display: string | null
  price_display: string | null
  label: string | null      // e.g. "8+128 GB"
}

// ── Card (GET /products/filter-index → phones[]) ────────────────────────
export interface PhoneCard {
  model_id: number
  brand_name: string | null
  model_name: string | null
  photo: string | null
  launch_date: string | null
  chipset: string | null
  display: string | null
  battery: Dual | null
  min_price: Dual | null        // cheapest variant, for default sort + headline
  variants: CardVariant[]       // all variants; browse page filters on these
}

export interface FilterIndexResponse {
  count: number
  phones: PhoneCard[]
}

// ── Brands (GET /products/brands) ─────────────────────────────────
// The endpoint returns brand NAMES only; per-brand phone_count is derived on the
// client from the filter-index (see browse page), so phone_count is optional here.
export interface BrandEntry {
  brand_name: string
  phone_count?: number
}

export interface BrandsResponse {
  count: number
  brands: BrandEntry[]
}

// ── Full blob (GET /products/{model_id}) ───────────────────────────────────
export interface CameraBlock {
  front_camera_design?: Val
  sensor_model: Val; sensor_type: Val; megapixels: Val; sensor_size: Val
  pixel_size: Val; aperture: Val; focal_length: Val; fov: Val
  autofocus_type: Val; ois: Val
  zoom_capacity?: Val; optical_zoom?: Val
}

export interface PhoneBlob {
  model_id: number
  brand_and_model: string | null
  brand: string | null
  model_name: string
  photo: string | null
  launch_date: string | null
  variants: Array<{ ram: Val; storage: Val; price_inr: number | null; base_variant: boolean }>
  body: Record<string, Val>
  display: Record<string, Val>
  processor_details: Record<string, Val>
  performance_and_benchmarks: Record<string, Val>
  memory_variants: Array<Record<string, Val>>
  cameras: {
    rear_camera_setup: Val; rear_camera_island_shape: Val
    front_camera_setup: Val; flash: Val
    main_camera: CameraBlock; ultra_wide_camera: CameraBlock
    telephoto_camera: CameraBlock; periscope_camera: CameraBlock
    front_camera: CameraBlock
  }
  video: Record<string, Val>
  camera_features: Record<string, Val>
  battery_and_charging: Record<string, Val>
  audio: Record<string, Val>
  connectivity: Record<string, Val>
  network: Record<string, Val>
  sensors: Record<string, Val>
  os_and_security: Record<string, Val>
  certifications: Record<string, Val>
  ai_features: Record<string, Val>
  extra_features: Record<string, Val>
  in_the_box: Record<string, Val>
}

// ── Compare (POST /products/compare) ───────────────────────────────────────
export interface CompareResponse {
  requested: number[]
  found: number[]
  missing: number[]
  phones: PhoneBlob[]
}

// ===========================================================================
// Recommendation engine (conversational "Find my phone")
// Contracts mirror user_backend/app/api/{conversation,recommend,qa}.py
// ===========================================================================

// ── POST /conversation/start ────────────────────────────────────────────────
export type ChatMode = 'fast' | 'standard' | 'thinking'

export interface ConversationStart {
  session_uuid: string
  conversation_id: string
  first_question: string
  mode: ChatMode              // the EFFECTIVE mode this conversation was created with
  requested_mode: ChatMode    // what the user actually asked for
  downgraded: boolean         // true if effective_mode !== requested_mode (a cap was hit)
  mode_message: string | null // user-facing explanation when downgraded
}

// One tappable option inside a question card.
export interface QuestionOption {
  id: string          // e.g. "b3" — sent back as answer_option
  label: string
  // When true, this is the synthetic "type my own" affordance the backend
  // appends to custom-allowed cards. Tapping it should reveal/focus the
  // free-text input rather than submitting "custom" as a value.
  is_custom_entry?: boolean
}

// One sub-group inside a GROUPED question card (e.g. battery → capacity /
// charging / charger). The user picks exactly one option from each group.
export interface QuestionGroup {
  group_id: string    // e.g. "capacity" — key in the group_answers map
  label: string       // sub-group heading shown above its options
  options: QuestionOption[]
  // When the opener pre-filled a value for this group (e.g. battery capacity
  // from "good battery life"), the backend marks the matching option id here so
  // the card can render it pre-selected. The user may still change it.
  preselected_option?: string
}

// ── question_card (from /conversation/turn) ─────────────────────────────────
export interface QuestionCard {
  question_id: string
  text: string
  options: QuestionOption[]
  allow_custom: boolean
  custom_placeholder: string | null
  multi_select?: boolean
  // Grouped questions: when `grouped` is true, `options` is empty and the card
  // carries `groups` instead — one pick required per group, sent back as a
  // group_answers { group_id: option_id } map.
  grouped?: boolean
  groups?: QuestionGroup[]
}

// The buyer profile slot-fill (subset the UI cares about; backend returns more).
export interface BuyerProfile {
  session_uuid?: string
  open_query_text?: string | null
  intent_summary?: string | null
  budget_min?: number | null
  budget_max?: number | null
  budget_band?: string | null
  primary_use?: string | null
  performance_priority?: string | null
  camera_importance?: string | null
  brand_include?: string[]
  brand_exclude?: string[]
  form_factor?: string | null
  questions_asked?: string[]
  signal_score?: number
  // Phase 2b: expanded question answers (min_ram, camera_usage, isp, etc.)
  extra_preferences?: Record<string, unknown>
}

// ── POST /conversation/turn ─────────────────────────────────────────────────
export interface TurnResponse {
  acknowledgement: string
  question_card: QuestionCard | null
  profile: BuyerProfile
  ready_to_recommend: boolean
  signal_score: number
  refused?: boolean
}

// One qualifying variant shown inside a phone's card.
export interface ShortlistVariant {
  variant_id: number | null
  ram: number | null
  storage: number | null
  price: number | string | null
  is_base: boolean
  label: string | null      // e.g. "12+256 GB · ₹27,999"
}

// One matched-requirement chip shown on a result card: maps a user need to the
// concrete spec on this phone that satisfies it (e.g. durability -> "IP68 · Metal frame").
export interface RequirementHighlight {
  need: string    // 'durability' | 'network' | 'updates' | 'camera' | 'battery' | 'performance'
  label: string   // display label, e.g. "Airtel 5G"
  value: string   // the matching spec, e.g. "12 5G bands — good Airtel coverage"
}

// One phone in the recommendation shortlist.
export interface ShortlistItem {
  model_id: number
  model_name: string | null
  brand_name: string | null
  launch_price: number | string | null   // price actually ranked on (cheapest qualifying variant)
  base_price?: number | string | null     // cheapest-overall (base) variant, for reference
  image_url: string | null
  variants?: ShortlistVariant[]            // all qualifying variants (cheapest first)
  variant_note?: string | null            // "base variant" / "higher variant" / "base also fits"
  primary_variant?: ShortlistVariant | null
  charger_in_box?: boolean | null
  charger_note?: string | null             // "No charger included in the box." (only when user cares)
  similarity: number
  budget_fit: number
  recency: number
  support_runway: number
  blended_score: number
  is_cold_start: boolean
  explanation?: string | null   // added by explanation_service (streamed)
  requirement_highlights?: RequirementHighlight[] | null  // per-card matched-need chips
  relaxations?: Record<string, unknown> | null  // what the hard filter relaxed (if any)
  relaxation_note?: string | null               // one honest user-facing sentence
}

// ── POST /recommend ─────────────────────────────────────────────────────────
export interface RecommendResponse {
  recommendation_id: string | null
  mode: 'semantic' | 'cold_start'
  query_string: string | null
  candidate_count: number
  shortlist: ShortlistItem[]
  relaxations?: Record<string, unknown> | null
}

// ── POST /conversation/qa ───────────────────────────────────────────────────
export interface QaResponse {
  answer: string
  route?: 'followup' | 'new_search' | 'refused' | 'reset'
  action?: 'force_new_conversation'
  notice?: string | null
  post_reco_turns?: number
  // Present only when route === 'new_search' — an updated shortlist.
  shortlist?: ShortlistItem[]
  recommendation_id?: string | null
  mode?: 'semantic' | 'cold_start'
  // Present only when action === 'force_new_conversation'.
  new_conversation_id?: string
  new_session_uuid?: string
}

// ===========================================================================
// Chat history (Task B) — GET /history/{session_uuid} and
// GET /history/{session_uuid}/{conversation_id}
// ===========================================================================

// One entry in the history side-panel list.
export interface HistoryListItem {
  conversation_id: string
  phase: 'funnel' | 'recommendation' | 'qa'
  status: string
  last_active_at: string | null
  created_at: string | null
  has_recommendation: boolean
  title: string
  preview: string
}

export interface HistoryListResponse {
  conversations: HistoryListItem[]
}

// One persisted message in a reopened conversation.
export interface HistoryMessage {
  message_id: string
  role: 'assistant' | 'user'
  content: string
  turn_index: number
  created_at?: string | null
  question_id?: string
  answer_option?: string
  qa_intent?: string
  signal_score_after?: number | null
}

// One past recommendation, re-rendered from the stored shortlist blob.
export interface HistoryRecommendation {
  recommendation_id: string
  created_at?: string | null
  mode?: 'semantic' | 'cold_start' | null
  query_string?: string | null
  candidate_count?: number | null
  shortlist: ShortlistItem[]
}

// Full reopen payload for a single past conversation.
export interface HistoryReopenResponse {
  conversation: {
    conversation_id: string
    phase: 'funnel' | 'recommendation' | 'qa'
    status: string
    mode: ChatMode
    turn_count: number
    post_reco_turns: number
    created_at?: string | null
    last_active_at?: string | null
  }
  profile: BuyerProfile | null
  messages: HistoryMessage[]
  recommendations: HistoryRecommendation[]
  can_resume_qa: boolean
}
