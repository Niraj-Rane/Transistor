/**
 * fieldOrder.ts — Canonical display order for the Jarvis rendered (left) panel.
 *
 * WHY THIS EXISTS
 * The rendered view orders sections and fields by the key insertion order of
 * final_json, which is whatever the spec_json_builder / commit pipeline happened
 * to emit — NOT the human-facing order Sanket maintains in the master spec sheet
 * (context_files/DB_files/My data schema.xlsx, first column). This config restores
 * that sheet order at RENDER TIME only. It is purely presentational:
 *   - it never mutates final_json,
 *   - it never writes to the DB,
 *   - it has zero effect on commit, embeddings, or any downstream consumer.
 *
 * HOW IT'S USED
 * JsonRenderedView sorts the top-level sections by SECTION_ORDER; NodeRenderer
 * sorts each object's child entries by FIELD_ORDER[section]. Both use orderEntries()
 * which is stable for unknown keys: anything not listed sorts AFTER listed keys,
 * keeping its original relative position. That means a newly-added schema field
 * shows up at the bottom of its section instead of vanishing — safe to forget to
 * update this file, though it should be kept in sync when the sheet changes.
 *
 * KEEPING IN SYNC
 * Keys here are the snake_case final_json keys (the same ones in fkMap.ts), and the
 * order mirrors the sheet's first column. If the sheet's field order changes, or a
 * new spec field is added to the schema, update the relevant array below.
 */

/** Top-level section order, mirroring the master sheet's section sequence. */
export const SECTION_ORDER: string[] = [
  'phone_identity',
  'brand',
  'variants',
  'body',
  'displays',
  'chipset',
  'performance_benchmarks',
  'camera_overview',
  'camera_lenses',
  'video_capabilities',
  'camera_features',
  'charging',
  'audio',
  'connectivity',
  'network',
  'sensors',
  'os_and_security',
  'certifications',
  'ai_capabilities',
  'extra_features',
  'in_the_box',
]

/**
 * Per-section field order. Keys are final_json object keys; the array order is the
 * sheet's row order within that section. Sections whose values are arrays of
 * primitives (camera_features, extra_features, in_the_box) have no inner field
 * order and are intentionally omitted / empty.
 *
 * NOTE on objects nested inside array elements (displays[], variants[],
 * camera_lenses[]): the same per-key order below is applied to EACH element's
 * fields, because NodeRenderer looks up FIELD_ORDER by the wildcard section key
 * (the array's own key), not the indexed path.
 */
export const FIELD_ORDER: Record<string, string[]> = {
  phone_identity: ['model_name', 'launch_date'],
  brand: ['brand_name'],
  variants: [
    'is_base_variant', 'launch_price', 'ram_capacity', 'ram_type',
    'virtual_ram_size', 'virtual_ram_availability', 'ram_frequency',
    'storage_capacity', 'storage_type', 'expandable_storage',
  ],
  body: [
    'height', 'width', 'thickness', 'height_folded', 'width_folded',
    'thickness_folded', 'weight', 'build', 'buttons', 'colors',
    'has_stylus', 'stylus_features', 'other_features',
  ],
  displays: [
    'display_type', 'display_position', 'panel_type', 'colour_depth',
    'size_inch', 'aspect_ratio', 'resolution_width_px', 'resolution_height_px',
    'refresh_rate', 'brightness_hbm', 'brightness_peak', 'pwm_frequency',
    'screen_to_body_ratio', 'screen_shape', 'glass_protection', 'display_features',
  ],
  chipset: [
    'chipset_name', 'cpu_architecture', 'fabrication_node', 'number_of_cores',
    'cpu_ultra_high_performance_cores', 'cpu_high_performance_cores',
    'cpu_efficiency_cores', 'cpu_clock_speed', 'gpu_name', 'gpu_cores',
    'gpu_clock_speed', 'npu_details', 'npu_tops', 'chipset_id',
  ],
  performance_benchmarks: [
    'antutu_score', 'antutu_version', 'geekbench_single_core',
    'geekbench_multi_core', 'geekbench_version', 'three_d_mark_test',
    'three_d_mark_score', 'cooling_system',
  ],
  camera_overview: [
    'rear_camera_setup', 'rear_camera_island_shape', 'rear_camera_island_position',
    'front_camera_setup', 'front_camera_shape', 'front_camera_position', 'flash',
  ],
  camera_lenses: [
    'lens_type', 'sensor_model', 'sensor_type', 'megapixels',
    'sensor_size_denominator', 'pixel_size', 'aperture', 'focal_length',
    'fov', 'digital_zoom_capacity', 'optical_zoom_capacity', 'autofocus_type',
    'stabilization', 'is_macro_capable', 'lens_features',
  ],
  video_capabilities: [
    'rear_video_resolutions', 'slow_motion_resolutions', 'front_video_resolutions',
  ],
  charging: [
    'battery_capacity', 'battery_type', 'charging_voltage', 'charging_ampere',
    'charging_power', 'cable_type', 'wireless_charging', 'wireless_charging_power',
    'reverse_wired_charging', 'reverse_wired_charging_power',
    'reverse_wireless_charging', 'reverse_wireless_charging_power',
    'proprietary_charging', 'charger_technologies', 'charger_in_box',
    'wireless_charging_standard', 'battery_and_charging_features',
  ],
  audio: [
    'speaker_count', 'speaker_positions', 'microphone_count',
    'microphone_positions', 'has_3_5mm_jack', 'audio_codecs', 'audio_features',
  ],
  connectivity: [
    'wifi_standard', 'wifi_hotspot', 'wifi_technologies', 'bluetooth_version',
    'location_services', 'nfc', 'uwb', 'ir_blaster', 'usb_standard', 'usb_features',
  ],
  network: [
    'number_of_sims', 'sim_configuration', 'sim_tray_position', 'bands_2g',
    'bands_3g', 'bands_4g', 'bands_5g', 'bands_satellite', 'volte', 'vo5g',
    'vowifi', 'esim_support', 'cellular_features',
  ],
  sensors: ['fingerprint_sensor', 'other_sensors'],
  os_and_security: [
    'os_name', 'ui_skin', 'os_update_years', 'security_update_years',
    'biometrics', 'unlock_methods', 'security_features',
  ],
  certifications: [
    'ip_ratings', 'sar_head', 'sar_body', 'widevine_support', 'widevine_level',
    'video_certifications', 'audio_certifications', 'bis_certification',
    'other_certifications',
  ],
  ai_capabilities: ['ai_system', 'processing_type', 'ai_features'],
}

/**
 * Stable order for [key, value] entries against a rank list.
 *
 * Listed keys come first, in `order`'s sequence. Unlisted keys follow, keeping
 * their original relative order (stable). This makes the sort forgiving: an
 * unrecognised key (e.g. a new schema field not yet added to FIELD_ORDER) lands
 * at the end of its section rather than being dropped or throwing.
 */
export function orderEntries<T>(
  entries: [string, T][],
  order: string[] | undefined,
): [string, T][] {
  if (!order || order.length === 0) return entries
  const rank = new Map<string, number>()
  order.forEach((k, i) => rank.set(k, i))
  const LAST = order.length
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const ra = rank.get(a.e[0]) ?? LAST
      const rb = rank.get(b.e[0]) ?? LAST
      if (ra !== rb) return ra - rb
      return a.i - b.i // stable for equal ranks (both unlisted)
    })
    .map((x) => x.e)
}
