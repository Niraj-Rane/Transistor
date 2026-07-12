'use client'

/**
 * copilotActionRegistry — a global registry of SAFE, fillable fields that the
 * Copilot may set on the current page. This is the security boundary for write
 * access: the Copilot can ONLY affect fields a page explicitly registers here.
 *
 * Design principles:
 *   - WRITE, NEVER TRIGGER. Pages register data-entry fields (brand, model, a
 *     text input, a toggle) — never side-effecting actions (Search, Pull, Fetch,
 *     Commit, Delete, Run). Those handlers are simply never registered, so the
 *     Copilot has no way to invoke them. Safety by construction, not by prompt.
 *   - REACT-NATIVE SETTERS. A field's `apply` calls the page's real handler
 *     (e.g. handleBrandPick), so custom dropdowns update through React state
 *     exactly as a click would — not via fragile DOM manipulation.
 *   - OPTIONS FOR RESOLUTION. Select-type fields publish their valid options so
 *     the Copilot resolves "Vivo X200 Pro" to the actual option value and never
 *     invents one.
 *   - PROPOSE THEN CONFIRM. The registry only APPLIES when called; the panel
 *     shows a preview the admin confirms first.
 *
 * Pages register on mount and unregister on unmount via useRegisterCopilotField.
 */

import { create } from 'zustand'

export type CopilotFieldType = 'text' | 'select' | 'toggle' | 'number'

export interface CopilotFieldOption {
  /** Stable value passed to apply(). */
  value: string
  /** Human label shown to the model + admin (defaults to value). */
  label?: string
}

export interface CopilotField {
  /** Unique within the current page, e.g. "brand", "model", "skip_fetched". */
  id: string
  /** Human label, e.g. "Brand", "Model". */
  label: string
  type: CopilotFieldType
  /** Current value as a display string (so the model knows present state). */
  currentValue: string | null
  /** For select fields: the valid options. The model must pick from these. */
  options?: CopilotFieldOption[]
  /** Whether the field is currently interactable (e.g. model disabled until a
   *  brand is chosen). The Copilot is told, and ordering hints follow from it. */
  enabled: boolean
  /**
   * Apply a value. For select, `value` is an option.value. For toggle, 'true'/
   * 'false'. For text/number, the raw string. Returns true on success.
   * MUST go through the page's React handler — never touch the DOM directly.
   */
  apply: (value: string) => boolean | Promise<boolean>
  /** Optional ordering hint for multi-step forms (brand=0, model=1, site=2). */
  order?: number
}

interface RegistryStore {
  /** Fields for the CURRENT page, keyed by id. Cleared as pages unmount. */
  fields: Record<string, CopilotField>
  register:   (field: CopilotField) => void
  unregister: (id: string) => void
  update:     (id: string, patch: Partial<CopilotField>) => void
  /** Snapshot the registered fields as a plain serializable list for the model. */
  snapshot:   () => SerializedField[]
  applyField: (id: string, value: string) => Promise<boolean>
}

/** What we send to the backend — no functions, just data. */
export interface SerializedField {
  id: string
  label: string
  type: CopilotFieldType
  currentValue: string | null
  options?: CopilotFieldOption[]
  enabled: boolean
  order?: number
}

export const useCopilotActionRegistry = create<RegistryStore>((set, get) => ({
  fields: {},

  register: (field) =>
    set((s) => ({ fields: { ...s.fields, [field.id]: field } })),

  unregister: (id) =>
    set((s) => {
      const next = { ...s.fields }
      delete next[id]
      return { fields: next }
    }),

  update: (id, patch) =>
    set((s) => {
      const cur = s.fields[id]
      if (!cur) return {}
      return { fields: { ...s.fields, [id]: { ...cur, ...patch } } }
    }),

  snapshot: () => {
    const fields = get().fields
    return Object.values(fields)
      .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
      .map((f) => ({
        id: f.id,
        label: f.label,
        type: f.type,
        currentValue: f.currentValue,
        options: f.options,
        enabled: f.enabled,
        order: f.order,
      }))
  },

  applyField: async (id, value) => {
    const field = get().fields[id]
    if (!field) return false
    if (!field.enabled) return false
    try {
      return await field.apply(value)
    } catch {
      return false
    }
  },
}))
