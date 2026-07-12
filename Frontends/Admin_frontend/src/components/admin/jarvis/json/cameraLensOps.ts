/**
 * cameraLensOps.ts — structural helpers for editing the camera_lenses[] array.
 *
 * The Jarvis review UI lets an admin add or remove whole lens objects when the
 * LLM hallucinated a non-existent lens (e.g. a phantom Macro lens) or missed a
 * real one. Two invariants must hold after any add/remove:
 *
 *   1. The array is positional — removing an element renumbers the rest
 *      automatically (this is just Array.filter / Array.slice; the [N] headers
 *      are derived from the index).
 *
 *   2. Lenses are always kept in a fixed canonical order, with all Front
 *      variants last:
 *        Main → Ultra-wide → Telephoto → Periscope → Macro → Depth →
 *        Front → Front (Secondary) → Front (Cover Display) → Front (Inner Display)
 *
 * NOTE on ordering: lens_type is stored in final_json as an integer FK id into
 * mobile_specs.lookup_lens_types. The DB id order does NOT match the desired
 * display order (id 8=Front Cover, 9=Front Inner, 10=Front Secondary, but we
 * want Secondary before Cover before Inner). So we rank by the resolved lens-type
 * NAME, not by the raw id. The caller passes a id→name map (the same lookupMap
 * FieldRow already builds for camera_lenses[*].lens_type).
 */

export type LensObject = Record<string, unknown>

/**
 * Canonical lens ordering by lens-type NAME. Lower index = earlier in the list.
 * Front and its variants are always last, in this exact sub-order.
 */
export const CANONICAL_LENS_ORDER: string[] = [
  'Main',
  'Ultra-wide',
  'Telephoto',
  'Periscope',
  'Macro',
  'Depth',
  'Front',
  'Front (Secondary)',
  'Front (Cover Display)',
  'Front (Inner Display)',
]

/** Rank for a lens-type name. Unknown / null types sort to the very end. */
function lensRank(typeName: string | null | undefined): number {
  if (!typeName) return CANONICAL_LENS_ORDER.length + 1
  const idx = CANONICAL_LENS_ORDER.indexOf(typeName)
  return idx === -1 ? CANONICAL_LENS_ORDER.length : idx
}

/**
 * Resolve a lens object's lens_type id to its canonical name using the id→name
 * map. lens_type may be a number, a numeric string, or null.
 */
function resolveLensTypeName(
  lens: LensObject,
  lensTypeNameById: Map<number, string> | null,
): string | null {
  const raw = lens.lens_type
  let id: number | null = null
  if (typeof raw === 'number') id = raw
  else if (typeof raw === 'string' && raw !== '') id = parseInt(raw, 10)
  if (id == null || isNaN(id)) return null
  return lensTypeNameById?.get(id) ?? null
}

/**
 * Returns a NEW array sorted into canonical lens order. Stable: lenses that
 * resolve to the same rank keep their original relative order (so two Front
 * (Secondary) lenses, or two unknown-type lenses, don't jump around).
 */
export function sortLenses(
  lenses: LensObject[],
  lensTypeNameById: Map<number, string> | null,
): LensObject[] {
  return lenses
    .map((lens, originalIndex) => ({ lens, originalIndex }))
    .sort((a, b) => {
      const ra = lensRank(resolveLensTypeName(a.lens, lensTypeNameById))
      const rb = lensRank(resolveLensTypeName(b.lens, lensTypeNameById))
      if (ra !== rb) return ra - rb
      return a.originalIndex - b.originalIndex // stable tie-break
    })
    .map((x) => x.lens)
}

/**
 * Build an empty lens object. Mirrors the exact key shape used in final_json so
 * the rendered view shows every field as null and the normalizer/commit layer
 * sees a well-formed object. stabilization is an empty array (junction field);
 * everything else is null. lens_type may be pre-set when the admin picked a type.
 */
export function makeEmptyLens(lensTypeId: number | null = null): LensObject {
  return {
    lens_type:               lensTypeId,
    sensor_model:            null,
    sensor_type:             null,
    megapixels:              null,
    sensor_size_denominator: null,
    pixel_size:              null,
    aperture:                null,
    focal_length:            null,
    fov:                     null,
    optical_zoom_capacity:   null,
    digital_zoom_capacity:   null,
    autofocus_type:          null,
    is_macro_capable:        null,
    lens_features:           null,
    stabilization:           [],
  }
}
