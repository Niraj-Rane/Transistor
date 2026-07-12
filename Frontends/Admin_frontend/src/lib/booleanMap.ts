/**
 * Frontend Boolean Map — the boolean columns of the mobile_specs schema.
 *
 * Mirrors information_schema for mobile_specs boolean columns. Used by FieldRow
 * to render a three-state segmented control (True / False / Null) instead of a
 * free-text input, which prevents the datatype-mismatch bug where an arbitrary
 * string could be typed into a boolean DB column.
 *
 * Keyed by the LEAF column name (the last segment of the rendered field_path),
 * which is stable regardless of how the spec assembler nests sections. All 27
 * boolean leaf names across mobile_specs are unique, so leaf-keying is safe.
 *
 * `nullable`:
 *   true  → column is nullable → three states offered: True / False / Null.
 *   false → column is NOT NULL → only True / False (the DB would reject null).
 *
 * Keep in sync with the DB whenever a boolean column is added/altered:
 *   SELECT table_name, column_name, is_nullable, column_default
 *   FROM information_schema.columns
 *   WHERE table_schema='mobile_specs' AND data_type='boolean';
 */

export interface BoolColumnInfo {
  /** Source table (for reference / debugging only). */
  table:    string
  /** Whether the column accepts NULL (→ offer the Null state). */
  nullable: boolean
}

/** leaf column name → info. */
export const BOOLEAN_COLUMN_MAP: Record<string, BoolColumnInfo> = {
  // audio
  has_3_5mm_jack:            { table: 'audio',                  nullable: false }, // NOT NULL, default false
  // body_features
  has_stylus:                { table: 'body_features',          nullable: true },
  // camera_lens_specs
  is_macro_capable:          { table: 'camera_lens_specs',      nullable: true },
  // certifications
  bis_certification:         { table: 'certifications',         nullable: true },
  widevine_support:          { table: 'certifications',         nullable: true },
  // charging_specs
  charger_in_box:            { table: 'charging_specs',         nullable: false }, // NOT NULL, default true
  reverse_wired_charging:    { table: 'charging_specs',         nullable: true },
  reverse_wireless_charging: { table: 'charging_specs',         nullable: true },
  wireless_charging:         { table: 'charging_specs',         nullable: true },
  // connectivity
  ir_blaster:                { table: 'connectivity',           nullable: true },
  nfc:                       { table: 'connectivity',           nullable: true },
  uwb:                       { table: 'connectivity',           nullable: true },
  wifi_hotspot:              { table: 'connectivity',           nullable: true },
  // network
  esim_support:              { table: 'network',                nullable: true },
  vo5g:                      { table: 'network',                nullable: true },
  volte:                     { table: 'network',                nullable: true },
  vowifi:                    { table: 'network',                nullable: true },
  // variant
  expandable_storage:        { table: 'variant',                nullable: true },
  is_base_variant:           { table: 'variant',                nullable: true },
  virtual_ram_availability:  { table: 'variant',                nullable: true },

  // The following boolean columns live on lookup / image / youtube tables that
  // aren't part of the phone spec editor, but are included for completeness so
  // the map is a faithful mirror of the schema.
  is_primary:                { table: 'images',                 nullable: true },
  requires_internet:         { table: 'lookup_ai_features',     nullable: true },
  is_ai_powered:             { table: 'lookup_camera_features', nullable: false },
  has_k_rating:              { table: 'lookup_ip_ratings',      nullable: false },
  verified:                  { table: 'lookup_youtube_channels', nullable: true },
  is_approved:               { table: 'youtube_videos',         nullable: true },
  is_featured:               { table: 'youtube_videos',         nullable: true },
}

/** Extract the leaf column name from a rendered field_path.
 *  "charging.charger_in_box" → "charger_in_box"
 *  "variants[0].expandable_storage" → "expandable_storage" */
export function leafName(fieldPath: string): string {
  const last = fieldPath.split('.').pop() ?? fieldPath
  // strip any trailing array index like "[0]" (shouldn't appear on a leaf, but be safe)
  return last.replace(/\[\d+\]$/, '')
}

/** Returns boolean-column info for a field path, or null if it's not a known
 *  boolean column. */
export function getBoolInfo(fieldPath: string): BoolColumnInfo | null {
  return BOOLEAN_COLUMN_MAP[leafName(fieldPath)] ?? null
}
