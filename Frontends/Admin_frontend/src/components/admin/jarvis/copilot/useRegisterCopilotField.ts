'use client'

/**
 * useRegisterCopilotField — the hook pages use to expose a fillable field to the
 * Copilot. Registers on mount, keeps the live props (currentValue, options,
 * enabled) synced on every render, and unregisters on unmount.
 *
 * Usage (e.g. on the Scraper page):
 *
 *   useRegisterCopilotField({
 *     id: 'brand',
 *     label: 'Brand',
 *     type: 'select',
 *     order: 0,
 *     currentValue: selectedBrand,
 *     options: (brandsQ.data?.brands ?? []).map((b) => ({ value: b })),
 *     enabled: true,
 *     apply: (v) => { handleBrandPick(v); return true },
 *   })
 *
 * The `apply` closure should call the page's REAL handler so React state updates
 * exactly as a manual selection would. Never register triggering actions
 * (Search/Pull/Commit/Delete) — only data-entry fields.
 */

import { useEffect, useRef } from 'react'
import {
  useCopilotActionRegistry,
  type CopilotField,
} from '@/store/copilotActionRegistry'

export function useRegisterCopilotField(field: CopilotField) {
  const register   = useCopilotActionRegistry((s) => s.register)
  const unregister = useCopilotActionRegistry((s) => s.unregister)
  const update     = useCopilotActionRegistry((s) => s.update)

  // Keep the latest apply closure in a ref so the registered field always calls
  // the current handler (closures capture fresh state each render).
  const applyRef = useRef(field.apply)
  applyRef.current = field.apply

  // Register once (per id); a stable apply wrapper delegates to the ref.
  useEffect(() => {
    register({
      ...field,
      apply: (value: string) => applyRef.current(value),
    })
    return () => unregister(field.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field.id])

  // Sync the live, frequently-changing props on every render.
  useEffect(() => {
    update(field.id, {
      label:        field.label,
      type:         field.type,
      currentValue: field.currentValue,
      options:      field.options,
      enabled:      field.enabled,
      order:        field.order,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    field.id,
    field.label,
    field.type,
    field.currentValue,
    field.enabled,
    field.order,
    // options is an array; stringify for a cheap dependency compare
    JSON.stringify(field.options),
  ])
}
