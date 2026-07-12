'use client'

/**
 * cameraFormFillBus — a tiny registry that lets the Copilot's camera classifier
 * fill an OPEN CameraFeatureWizard form.
 *
 * Why a dedicated bus (not the generic copilotActionRegistry): the wizard owns a
 * whole multi-field form with its own schema + setter, not independent fields.
 * So each mounted wizard registers ONE entry — its feature identity plus a
 * `fill(values)` that writes straight into its formValues state — and the
 * proposal card looks up the matching open wizard and calls fill().
 *
 * Safety: this only ever populates form INPUTS (canonical, subcategory, the enum
 * dropdowns, description, is_ai_powered). It does NOT submit. The admin still
 * clicks "Insert new" / "Lock in staging" themselves. No triggering by Qbit.
 */

import { create } from 'zustand'

/** Canonical field values the classifier produces, in wizard column terms. */
export interface CameraFormValues {
  canonical?:         string
  subcategory?:       string
  ontology_category?: string
  ui_display_group?:  string
  feature_type?:      string
  description?:       string
  is_ai_powered?:     boolean
}

interface RegisteredForm {
  /** staging_id of the entry whose wizard is open. */
  stagingId: number
  /** The extracted brand-alias value (e.g. "Astrophotography") used to match a
   *  proposal row to the right open card. Lowercased for matching. */
  featureKey: string
  /** Write values into this wizard's form (merges, doesn't submit). */
  fill: (values: CameraFormValues) => void
}

interface CameraFormFillBus {
  forms: Record<number, RegisteredForm>
  register:   (form: RegisteredForm) => void
  unregister: (stagingId: number) => void
  /** Find an open wizard matching a feature name (case-insensitive). */
  findByFeature: (featureName: string) => RegisteredForm | null
  /** Fill a specific open wizard by staging_id. Returns true if found. */
  fillByStagingId: (stagingId: number, values: CameraFormValues) => boolean
  /** Fill the open wizard matching a feature name. Returns true if found. */
  fillByFeature: (featureName: string, values: CameraFormValues) => boolean
  /** All currently-open feature keys (for the proposal card to know what's open). */
  openFeatureKeys: () => string[]
}

export const useCameraFormFillBus = create<CameraFormFillBus>((set, get) => ({
  forms: {},

  register: (form) =>
    set((s) => ({ forms: { ...s.forms, [form.stagingId]: form } })),

  unregister: (stagingId) =>
    set((s) => {
      const next = { ...s.forms }
      delete next[stagingId]
      return { forms: next }
    }),

  findByFeature: (featureName) => {
    const key = featureName.trim().toLowerCase()
    const forms = Object.values(get().forms)
    // Exact key match first, then substring either direction (handles
    // "Astrophotography" vs "Astrophotography Mode").
    return (
      forms.find((f) => f.featureKey === key) ??
      forms.find((f) => f.featureKey.includes(key) || key.includes(f.featureKey)) ??
      null
    )
  },

  fillByStagingId: (stagingId, values) => {
    const form = get().forms[stagingId]
    if (!form) return false
    form.fill(values)
    return true
  },

  fillByFeature: (featureName, values) => {
    const form = get().findByFeature(featureName)
    if (!form) return false
    form.fill(values)
    return true
  },

  openFeatureKeys: () => Object.values(get().forms).map((f) => f.featureKey),
}))
