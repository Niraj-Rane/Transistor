import { adminApi } from './adminApi'

// ===========================================================================
// Phone Status dashboard
// ===========================================================================

export interface LiveStage {
  run_type: string | null
  current_stage: string | null
  current_step: string | null
  status: string | null
  processed_items: number | null
  total_items: number | null
}

export interface LastAction {
  admin_username: string | null
  action_type: string | null
  created_at: string | null
}

export interface PhoneStatusRow {
  phone_id: number
  brand: string
  model_name: string
  model_id: number | null
  working_admin_id: string | null
  pipeline_started_at: string | null
  committed_at: string | null
  created_at: string | null
  updated_at: string | null
  // tracks
  scrape_status: string
  youtube_status: string
  run_a_status: string
  run_b_status: string
  normalization_status: string
  enrichment_status: string
  review_status: string
  commit_status: string
  embedding_status: string
  images_status: string
  price_status: string
  // enrichments
  live_stage: LiveStage | null
  last_action: LastAction | null
}

export interface PhoneStatusResponse {
  phones: PhoneStatusRow[]
  count: number
  offset: number
  tracks: string[]
}

export interface PhoneCountsResponse {
  counts: Record<string, Record<string, number>>
  tracks: string[]
}

export function fetchPhoneStatus(params: {
  brand?: string
  search?: string
  limit?: number
  offset?: number
} = {}): Promise<PhoneStatusResponse> {
  return adminApi<PhoneStatusResponse>('/admin/monitoring/phones', { query: params })
}

export function fetchPhoneCounts(): Promise<PhoneCountsResponse> {
  return adminApi<PhoneCountsResponse>('/admin/monitoring/phones/counts')
}

export function fetchPhoneBrands(): Promise<{ brands: string[] }> {
  return adminApi<{ brands: string[] }>('/admin/monitoring/phones/brands')
}

// ===========================================================================
// Admin Action History dashboard  (Field Marshal only)
// ===========================================================================

export interface ActivityRow {
  activity_id: number
  admin_id: string | null
  admin_username: string | null
  action_type: string
  target_kind: string | null
  target_id: string | null
  target_label: string | null
  phone_id: number | null
  metadata: Record<string, unknown>
  ip_address: string | null
  created_at: string
}

export interface ActivityResponse {
  activity: ActivityRow[]
  count: number
  next_cursor: string | null
}

export interface ActivitySummary {
  total: number
  by_action: Record<string, number>
  by_admin: Record<string, number>
}

export interface OnlineAdmin {
  admin_id: string
  username: string | null
  display_name: string | null
  last_seen_at: string | null
  ip_address: string | null
}

export function fetchActivity(params: {
  admin_id?: string
  action_type?: string
  phone_id?: number
  before?: string
  limit?: number
} = {}): Promise<ActivityResponse> {
  return adminApi<ActivityResponse>('/admin/monitoring/activity', { query: params })
}

export function fetchActivitySummary(since?: string): Promise<ActivitySummary> {
  return adminApi<ActivitySummary>('/admin/monitoring/activity/summary', {
    query: { since },
  })
}

export function fetchOnlineAdmins(staleMinutes = 10): Promise<{
  online: OnlineAdmin[]
  count: number
  stale_minutes: number
}> {
  return adminApi('/admin/monitoring/online', { query: { stale_minutes: staleMinutes } })
}

// ===========================================================================
// Gemini usage dashboard  (B2)  (Field Marshal only)
// ===========================================================================

export interface GeminiRateRow {
  model: string
  input_inr_per_1m: number | null
  output_inr_per_1m: number | null
  flat_inr_per_query?: number
}

export interface GeminiSummary {
  since: string
  total_calls: number
  distinct_calls: number
  prompt_tokens: number
  output_tokens: number
  total_tokens: number
  est_cost_inr: number
  retry_count: number
  retry_rate: number
  by_outcome: Record<string, number>
  latency_p50: number | null
  latency_p95: number | null
  latency_p99: number | null
  rate_table: GeminiRateRow[]
}

export interface GeminiBucket {
  bucket_start: string
  calls: number
  prompt_tokens: number
  output_tokens: number
  cost_inr: number
  success: number
  rate_limit: number
  transient: number
  non_retryable: number
  latency_p50: number | null
  latency_p95: number | null
  latency_p99: number | null
}

export interface GeminiModelRollup {
  model: string
  calls: number
  prompt_tokens: number
  output_tokens: number
  cost_inr: number
}

export interface GeminiMetrics {
  since: string
  hours: number
  bucket_minutes: number
  series: GeminiBucket[]
  by_outcome: Record<string, number>
  by_model: GeminiModelRollup[]
  total_calls: number
}

export interface GeminiCallRow {
  call_log_id: number
  call_group_id: string
  attempt_number: number
  called_at: string
  model: string | null
  label: string | null
  outcome: string
  latency_ms: number | null
  prompt_tokens: number | null
  output_tokens: number | null
  error_code: number | null
  quota_metric: string | null
  retry_delay_s: number | null
  raw_error: string | null
  est_cost_inr: number
}

export interface GeminiCallsResponse {
  calls: GeminiCallRow[]
  count: number
  next_cursor: string | null
}

export function fetchGeminiSummary(since?: string): Promise<GeminiSummary> {
  return adminApi<GeminiSummary>('/admin/monitoring/gemini/summary', {
    query: { since },
  })
}

export function fetchGeminiMetrics(params: {
  hours?: number
  bucket_minutes?: number
} = {}): Promise<GeminiMetrics> {
  return adminApi<GeminiMetrics>('/admin/monitoring/gemini/metrics', { query: params })
}

export function fetchGeminiCalls(params: {
  outcome?: string
  model?: string
  label?: string
  before?: string
  limit?: number
} = {}): Promise<GeminiCallsResponse> {
  return adminApi<GeminiCallsResponse>('/admin/monitoring/gemini/calls', { query: params })
}

export function fetchGeminiModels(): Promise<{ models: string[] }> {
  return adminApi<{ models: string[] }>('/admin/monitoring/gemini/models')
}

// ===========================================================================
// YouTube Data API keys dashboard  (B3)  (Field Marshal only)
// ===========================================================================

export interface YoutubeKeyState {
  slot: number
  key_suffix: string
  usable: boolean
  exhausted_until: string | null
}

export interface YoutubeSpendDay {
  date: string
  units: number
  searches: number
  videos_found: number
}

export interface YoutubeSpend {
  today_units: number
  window_units: number
  searches_total: number
  per_day: YoutubeSpendDay[]
  days: number
  units_per_search_list: number
  daily_units_per_key: number
  est_note: string
}

export interface YoutubeKeysResponse {
  total_keys: number
  usable_keys: number
  keys: YoutubeKeyState[]
  pool_daily_units: number
  spend: YoutubeSpend
}

export function fetchYoutubeKeys(days = 7): Promise<YoutubeKeysResponse> {
  return adminApi<YoutubeKeysResponse>('/admin/monitoring/youtube-keys', { query: { days } })
}

// ===========================================================================
// Proxy usage dashboard  (B4)  (Field Marshal only)
// ===========================================================================

export interface ProxySummary {
  hours: number
  total_attempts: number
  success: number
  success_rate: number
  by_outcome: Record<string, number>
  by_error: Record<string, number>
  distinct_sessions: number
  session_reuse_ratio: number
  latency_p50: number | null
  latency_p95: number | null
  latency_p99: number | null
}

export interface ProxyCallRow {
  usage_id: number
  requested_at: string
  yt_video_id: string | null
  proxy_host: string | null
  session_id: string | null
  attempt_number: number
  outcome: string
  error_class: string | null
  latency_ms: number | null
  language_code: string | null
  is_auto: boolean | null
  proxy_enabled: boolean
}

export interface ProxyCallsResponse {
  calls: ProxyCallRow[]
  count: number
  next_cursor: string | null
}

export function fetchProxySummary(hours = 24): Promise<ProxySummary> {
  return adminApi<ProxySummary>('/admin/monitoring/proxy/summary', { query: { hours } })
}

export function fetchProxyCalls(params: {
  outcome?: string
  before?: string
  limit?: number
} = {}): Promise<ProxyCallsResponse> {
  return adminApi<ProxyCallsResponse>('/admin/monitoring/proxy/calls', { query: params })
}

// ===========================================================================
// Pipeline runs dashboard  (B5)  (any admin)
// ===========================================================================

export interface PipelineRunErrorEntry {
  stage: string | null
  message: string | null
  item_id?: string | number | null
}

export interface PipelineRunRow {
  run_id: string
  url_registry_id: number | null
  phone_id: number | null
  run_type: string
  status: string
  current_stage: string | null
  current_step: string | null
  total_items: number | null
  processed_items: number | null
  failed_items: number | null
  // Stored in Postgres as jsonb — a LIST of {stage, message, item_id?} dicts
  // (see admin_backend/app/repositories/pipeline_run_repository.py
  // update_pipeline_run's error_summary param), NOT a plain string.
  error_summary: PipelineRunErrorEntry[] | null
  started_at: string | null
  updated_at: string | null
  completed_at: string | null
  brand: string | null
  model_name: string | null
  elapsed_seconds: number | null
}

export interface PipelineRunsResponse {
  runs: PipelineRunRow[]
  count: number
  next_cursor: string | null
}

export interface PipelineRunsSummary {
  hours: number
  total: number
  active: number
  by_status: Record<string, number>
  by_run_type: Record<string, number>
}

// error_summary / TimelineEvent.error come back from the API in TWO different
// shapes depending on source: a plain string (audit tables' error_message
// column) OR a jsonb array of {stage, message, item_id?} objects
// (pipeline_runs.error_summary — see admin_backend's pipeline_run_repository.
// update_pipeline_run docstring). Rendering either directly as a JSX child
// crashes React when it's the array/object form ("Objects are not valid as a
// React child"). This shared formatter flattens either shape to one safe
// display string; both the runs list and the phone timeline drawer use it.
export function formatRunError(err: unknown): string {
  if (!err) return ''
  if (typeof err === 'string') return err
  const entries: unknown[] = Array.isArray(err) ? err : [err]
  return entries
    .map((e) => {
      if (e && typeof e === 'object') {
        const rec = e as Record<string, unknown>
        const stage = typeof rec.stage === 'string' ? rec.stage : null
        const message = typeof rec.message === 'string' ? rec.message : null
        return [stage, message].filter(Boolean).join(': ') || JSON.stringify(rec)
      }
      return String(e)
    })
    .filter(Boolean)
    .join(' · ')
}

export function fetchPipelineRuns(params: {
  status?: string
  run_type?: string
  active_only?: boolean
  before?: string
  limit?: number
} = {}): Promise<PipelineRunsResponse> {
  return adminApi<PipelineRunsResponse>('/admin/monitoring/runs', { query: params })
}

export function fetchPipelineRunsSummary(hours = 24): Promise<PipelineRunsSummary> {
  return adminApi<PipelineRunsSummary>('/admin/monitoring/runs/summary', { query: { hours } })
}

// ===========================================================================
// B6 - Per-phone stage timeline
// ===========================================================================

export interface TimelineEvent {
  stage: string
  source: string
  run_id: string | number | null
  status: string | null
  started_at: string | null
  finished_at: string | null
  duration_seconds: number | null
  // string for audit-table events (error_message column); an array of
  // {stage, message, item_id?} objects for pipeline_runs-sourced events
  // (error_summary jsonb column). Always run through formatRunError() before
  // rendering — never render this field directly.
  error: string | PipelineRunErrorEntry[] | null
  tokens: number | null
  progress?: string | null
}

export interface PhoneTimeline {
  phone: { phone_id: number; brand?: string | null; model_name?: string | null }
  events: TimelineEvent[]
  count: number
}

export function fetchPhoneTimeline(phoneId: number): Promise<PhoneTimeline> {
  return adminApi<PhoneTimeline>(`/admin/monitoring/phones/${phoneId}/timeline`)
}

// ===========================================================================
// B7 - Presence map
// ===========================================================================

export interface PresenceEntry {
  online: boolean
  last_seen_at: string | null
}

export interface PresenceMap {
  stale_minutes: number
  by_id: Record<string, PresenceEntry>
  by_username: Record<string, PresenceEntry>
  online_count: number
}

export function fetchPresence(staleMinutes = 10): Promise<PresenceMap> {
  return adminApi<PresenceMap>('/admin/monitoring/presence', { query: { stale_minutes: staleMinutes } })
}

// ===========================================================================
// B8 - Alerting
// ===========================================================================

export interface AlertRule {
  rule_id: number
  metric: string
  comparator: string
  threshold: number
  window_hours: number
  severity: string
  enabled: boolean
  label: string | null
  created_at: string
  updated_at: string
}

export interface AlertEvent {
  event_id: number
  rule_id: number | null
  metric: string
  severity: string
  observed_value: number | null
  threshold: number | null
  message: string | null
  status: string
  fired_at: string
  acknowledged_at: string | null
}

export function fetchAlertRules(): Promise<{ rules: AlertRule[]; metrics: string[] }> {
  return adminApi('/admin/monitoring/alerts/rules')
}

export function createAlertRule(body: {
  metric: string; comparator: string; threshold: number
  window_hours: number; severity: string; label?: string | null; enabled?: boolean
}): Promise<{ rule: AlertRule }> {
  return adminApi('/admin/monitoring/alerts/rules', { method: 'POST', body })
}

export function patchAlertRule(ruleId: number, body: Partial<{
  metric: string; comparator: string; threshold: number
  window_hours: number; severity: string; label: string | null; enabled: boolean
}>): Promise<{ rule: AlertRule }> {
  return adminApi(`/admin/monitoring/alerts/rules/${ruleId}`, { method: 'PATCH', body })
}

export function deleteAlertRule(ruleId: number): Promise<{ deleted: boolean; rule_id: number }> {
  return adminApi(`/admin/monitoring/alerts/rules/${ruleId}`, { method: 'DELETE' })
}

export function fetchAlertEvents(status?: string, limit = 50): Promise<{ events: AlertEvent[]; count: number }> {
  return adminApi('/admin/monitoring/alerts/events', { query: { status, limit } })
}

export function evaluateAlerts(): Promise<{ evaluated: number; breaching: number; open_events: AlertEvent[] }> {
  return adminApi('/admin/monitoring/alerts/evaluate', { method: 'POST' })
}

export function acknowledgeAlert(eventId: number): Promise<{ event: AlertEvent }> {
  return adminApi(`/admin/monitoring/alerts/events/${eventId}/ack`, { method: 'POST' })
}

// ===========================================================================
// B9 - Historical trends
// ===========================================================================

export interface TrendDay {
  date: string
  commits: number
  runs_completed: number
  runs_failed: number
  runs_other: number
  gemini_cost_inr: number
  extraction_ok: number
  extraction_fail: number
  extraction_success_rate: number | null
}

export interface Trends {
  days: number
  series: TrendDay[]
  totals: { commits: number; runs: number; gemini_cost_inr: number }
}

export function fetchTrends(days = 30): Promise<Trends> {
  return adminApi<Trends>('/admin/monitoring/trends', { query: { days } })
}

// ===========================================================================
// D1 - Website traffic (self-hosted)  (Field Marshal only)
// ===========================================================================

export interface TrafficDay {
  date: string
  page_views: number
  unique_visitors: number
}

export interface TrafficTotals {
  page_views: number
  unique_visitors: number
  sessions: number
  bot_views: number
  human_views: number
  all_views_incl_bots: number
  avg_views_per_visitor: number
}

export interface Traffic {
  days: number
  since: string
  totals: TrafficTotals
  per_day: TrafficDay[]
  top_pages: { path: string; views: number; unique_visitors: number }[]
  top_referrers: { referrer_host: string; views: number }[]
  by_device: Record<string, number>
  by_country: { country: string; views: number }[]
  excludes_bots: boolean
  _cache?: string
}

export function fetchTraffic(days = 30, force = false): Promise<Traffic> {
  return adminApi<Traffic>('/admin/monitoring/traffic', { query: { days, force } })
}

// ===========================================================================
// D2 - Daily signups + activation funnel  (Field Marshal only)
// ===========================================================================

export interface SignupDay {
  date: string
  signups: number
}

export interface Signups {
  days: number
  since: string
  totals: {
    registered: number
    anonymous: number
    total_users: number
    signups_in_window: number
  }
  per_day: SignupDay[]
  funnel: {
    signed_up: number
    first_query: number
    returning: number
    activation_rate: number
    return_rate: number
  }
  _cache?: string
}

export function fetchSignups(days = 30, force = false): Promise<Signups> {
  return adminApi<Signups>('/admin/monitoring/signups', { query: { days, force } })
}

// ===========================================================================
// D3 - System health  (any admin)
// ===========================================================================

export interface HealthSubsystem {
  name: string
  status: 'ok' | 'warn' | 'down' | 'unknown'
  latency_ms?: number | null
  detail?: string
  error?: string
  worker_id?: string
  rules?: number
  enabled?: number
  target?: string
}

export interface RequestMetrics {
  uptime_seconds: number
  sample_count: number
  window_seconds: number | null
  status_classes: Record<string, number>
  error_rate_4xx: number
  error_rate_5xx: number
  error_rate_total: number
  latency_ms: { p50: number | null; p95: number | null; p99: number | null; max: number | null }
  requests_per_min: number
}

export interface SystemHealth {
  overall: 'ok' | 'warn' | 'down'
  checked_at: string
  subsystems: HealthSubsystem[]
  request_metrics: { last_5min?: RequestMetrics; window?: RequestMetrics; error?: string }
}

export function fetchSystemHealth(): Promise<SystemHealth> {
  return adminApi<SystemHealth>('/admin/monitoring/health')
}

// ===========================================================================
// D4 - Per-user monitoring  (Field Marshal only)
// ===========================================================================

export interface UserSearchRow {
  user_id: string
  display_name: string | null
  is_anonymous: boolean
  auth_user_id: string | null
  is_registered: boolean
  country: string | null
  created_at: string | null
  last_seen_at: string | null
}

export interface UserDetail {
  found: boolean
  user: {
    user_id: string
    display_name: string | null
    is_registered: boolean
    locale: string | null
    country: string | null
    created_at: string | null
    last_seen_at: string | null
  }
  activity: {
    conversations: number
    queries: number
    recommendations_served: number
    page_views: number
    by_mode: Record<string, number>
    by_status: Record<string, number>
    by_action?: Record<string, number>
  }
  tokens: {
    prompt_tokens: number
    output_tokens: number
    total_tokens: number
    recommendation_tokens: number
    by_model: Record<string, number>
    source?: string
  }
  recent_activity?: {
    action_type: string
    target_label: string | null
    conversation_id: string | null
    tokens_in: number | null
    tokens_out: number | null
    model: string | null
    created_at: string | null
  }[]
  recent_conversations: {
    conversation_id: string
    created_at: string | null
    last_active_at: string | null
    status: string | null
    mode: string | null
    turn_count: number | null
  }[]
}

export function searchUsers(q?: string, limit = 25): Promise<{ users: UserSearchRow[]; count: number }> {
  return adminApi('/admin/monitoring/users/search', { query: { q, limit } })
}

export function fetchUserDetail(userId: string): Promise<UserDetail> {
  return adminApi<UserDetail>(`/admin/monitoring/users/${userId}`)
}

// ===========================================================================
// D6 - Per-user token usage (heavy-user ranking)  (Field Marshal only)
// ===========================================================================

export interface TokenUserRow {
  user_id: string
  display_name: string | null
  is_registered: boolean
  prompt_tokens: number
  output_tokens: number
  total_tokens: number
  actions: number
  last_active: string | null
}

export interface TopTokenUsers {
  days: number
  since: string
  totals: {
    total_tokens: number
    prompt_tokens: number
    output_tokens: number
    users_with_usage: number
    actions_with_tokens: number
  }
  by_model: Record<string, number>
  top_users: TokenUserRow[]
  _cache?: string
}

export function fetchTopTokenUsers(days = 30, limit = 20, force = false): Promise<TopTokenUsers> {
  return adminApi<TopTokenUsers>('/admin/monitoring/token-users', { query: { days, limit, force } })
}
