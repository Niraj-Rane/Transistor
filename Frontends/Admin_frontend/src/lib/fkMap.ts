/**
 * Frontend FK Map — mirrors app/config/field_mapping.py exactly.
 *
 * Used by FieldRow to detect which field paths are FK fields and which
 * lookup table + column to call for resolution.
 *
 * Format: "field.path[*].key" → "schema.lookup_table.display_column"
 *
 * Keep in sync with field_mapping.py whenever it changes.
 */

// ─── Scalar FK fields ─────────────────────────────────────────────────────
// One lookup ID per field value.

export const SCALAR_FK_MAP: Record<string, string> = {
  // Variants
  'variants[*].ram_type':                'mobile_specs.lookup_ram_types.ram_type',
  'variants[*].storage_type':            'mobile_specs.lookup_storage_types.storage_type',

  // Displays
  'displays[*].panel_type':              'mobile_specs.lookup_panel_types.panel_type',
  'displays[*].glass_protection':        'mobile_specs.lookup_glass_protection.protection_name',
  'displays[*].screen_shape':            'mobile_specs.lookup_screen_shapes.shape_name',

  // Charging
  'charging.battery_type':               'mobile_specs.lookup_battery_types.battery_type',
  'charging.cable_type':                 'mobile_specs.lookup_cable_types.cable_type',
  'charging.proprietary_charging':       'mobile_specs.lookup_proprietary_charging.technology_name',
  'charging.wireless_charging_standard': 'mobile_specs.lookup_wireless_charging_standards.standard_name',

  // Network
  'network.sim_configuration':           'mobile_specs.lookup_sim_configurations.configuration_name',

  // Camera overview
  'camera_overview.rear_camera_setup':   'mobile_specs.lookup_rear_camera_setup.setup_name',
  'camera_overview.front_camera_setup':  'mobile_specs.lookup_front_camera_setup.setup_name',
  'camera_overview.front_camera_shape':  'mobile_specs.lookup_front_camera_shape.shape_name',
  'camera_overview.flash':               'mobile_specs.lookup_flash_types.flash_type',

  // Camera lenses
  'camera_lenses[*].lens_type':          'mobile_specs.lookup_lens_types.lens_type',
  'camera_lenses[*].autofocus_type':     'mobile_specs.lookup_autofocus_types.autofocus_type',

  // OS & Security
  'os_and_security.os_name':             'mobile_specs.lookup_os_versions.os_name',
  'os_and_security.ui_skin':             'mobile_specs.lookup_ui_skins.ui_skin_name',

  // Certifications
  'certifications.widevine_level':       'mobile_specs.lookup_widevine_levels.level_name',

  // Connectivity
  'connectivity.wifi_standard':          'mobile_specs.lookup_wifi_standards.wifi_standard',
  'connectivity.bluetooth_version':      'mobile_specs.lookup_bluetooth_versions.bluetooth_version',
  'connectivity.usb_standard':           'mobile_specs.lookup_usb_standards.usb_standard',

  // AI capabilities
  'ai_capabilities.ai_system':           'mobile_specs.lookup_ai_systems.system_name',
  'ai_capabilities.processing_type':     'mobile_specs.lookup_ai_processing_types.processing_type',
}

// ─── Array FK fields ──────────────────────────────────────────────────────
// Each element in the array is an FK ID into the lookup table.
// Entries are either a plain "schema.table.column" string, or an extended
// object with path + optional filter params for filtered lookup tables.

type ArrayFkEntry = string | { path: string; filterColumn?: string; filterValue?: string }

export const ARRAY_FK_MAP: Record<string, ArrayFkEntry> = {
  // Displays
  'displays[*].display_features':        'mobile_specs.lookup_display_features.feature_name',

  // Audio
  'audio.audio_codecs':                  'mobile_specs.lookup_audio_codecs.codec_name',

  // Camera lenses
  'camera_lenses[*].stabilization':      'mobile_specs.lookup_stabilization_types.stabilization_type',

  // Phone-level camera features
  'camera_features':                     'mobile_specs.lookup_camera_features.canonical',

  // Connectivity
  'connectivity.wifi_technologies':      'mobile_specs.lookup_wifi_technologies.technology_name',
  'connectivity.location_services':      'mobile_specs.lookup_location_services.location_system',
  'connectivity.usb_features':           'mobile_specs.lookup_usb_features.feature_name',

  // Charging
  'charging.charger_technologies':       'mobile_specs.lookup_charger_technologies.technology_name',

  // Network
  'network.bands_5g':                    { path: 'mobile_specs.lookup_network_bands.band_name', filterColumn: 'network_type', filterValue: '5G' },
  'network.bands_4g':                    { path: 'mobile_specs.lookup_network_bands.band_name', filterColumn: 'network_type', filterValue: '4G' },
  'network.bands_satellite':             'mobile_specs.lookup_network_bands.band_name',
  'network.cellular_features':           'mobile_specs.lookup_cellular_features.feature_name',

  // OS & Security
  'os_and_security.biometrics':          'mobile_specs.lookup_biometric_types.biometric_name',
  'os_and_security.security_features':   'mobile_specs.lookup_security_features.feature_name',
  'os_and_security.unlock_methods':      'mobile_specs.lookup_unlock_methods.method_name',

  // Sensors
  'sensors.other_sensors':               'mobile_specs.lookup_sensors.sensor_name',

  // AI capabilities
  'ai_capabilities.ai_features':         'mobile_specs.lookup_ai_features.feature_name',

  // Top-level arrays
  'extra_features':                      'mobile_specs.lookup_extra_features.feature_name',
  'in_the_box':                          'mobile_specs.lookup_box_items.item_name',
  'certifications.ip_ratings':           'mobile_specs.lookup_ip_ratings.rating_name',
  'certifications.video_certifications': 'mobile_specs.lookup_video_certifications.certification_name',
  'certifications.audio_certifications': 'mobile_specs.lookup_audio_certifications.certification_name',
}

// ─── Helpers ──────────────────────────────────────────────────────────────

/**
 * Normalise a concrete path like "camera_lenses[0].autofocus_type"
 * → "camera_lenses[*].autofocus_type" so it matches the wildcard map keys.
 */
export function normalizeFkPath(path: string): string {
  return path.replace(/\[\d+\]/g, '[*]')
}

export interface FkTableInfo {
  /** Fully-qualified table: "mobile_specs.lookup_audio_codecs" */
  table:        string
  /** Display column: "codec_name" */
  column:       string
  /** Whether the field stores an array of IDs (true) or a single ID (false) */
  isArray:      boolean
  /** Optional column to filter lookup rows by (e.g. "network_type") */
  filterColumn?: string
  /** Value to match against filterColumn (e.g. "4G") */
  filterValue?:  string
}

/**
 * Returns lookup table info for a given field path, or null if not a FK field.
 * Normalises concrete indices → [*] before lookup.
 */
export function getFkInfo(fieldPath: string): FkTableInfo | null {
  const normalized = normalizeFkPath(fieldPath)

  const scalarEntry = SCALAR_FK_MAP[normalized]
  if (scalarEntry) {
    const parts = (scalarEntry as string).split('.')
    return { table: `${parts[0]}.${parts[1]}`, column: parts[2], isArray: false }
  }

  const arrayEntry = ARRAY_FK_MAP[normalized]
  if (arrayEntry) {
    if (typeof arrayEntry === 'object') {
      // Extended entry with filter
      const parts = arrayEntry.path.split('.')
      return {
        table:        `${parts[0]}.${parts[1]}`,
        column:       parts[2],
        isArray:      true,
        filterColumn: arrayEntry.filterColumn,
        filterValue:  arrayEntry.filterValue,
      }
    }
    const parts = (arrayEntry as string).split('.')
    return { table: `${parts[0]}.${parts[1]}`, column: parts[2], isArray: true }
  }

  return null
}
