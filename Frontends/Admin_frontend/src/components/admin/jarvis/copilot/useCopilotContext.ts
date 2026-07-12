'use client'

/**
 * useCopilotContext — React hook that assembles the live CopilotPageContext.
 *
 * Reads:
 *   - usePathname()              → current route (no (admin) parens in URL)
 *   - useJarvisStore            → phonePackage, finalId (live editor state)
 *   - useCopilotStore          → focusedFieldPath (set by panels)
 *   - phone-queue React Query   → brand + model name (shared cache key with
 *                                 JarvisShell: ['jarvis-phones-lookup'])
 *
 * Exposes:
 *   - context     : the current CopilotPageContext (recomputed on render)
 *   - getContext(): a function returning a fresh snapshot at call time. The chat
 *                   panel calls this the instant the user hits send, so the turn
 *                   ships the freshest page state rather than a stale closure.
 */

import { useCallback } from 'react'
import { usePathname } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore } from '@/store/jarvisStore'
import { useCopilotStore } from '@/store/copilotStore'
import { useCopilotActionRegistry } from '@/store/copilotActionRegistry'
import {
  buildCopilotPageContext,
  capturePageText,
  type CopilotPageContext,
} from './copilotContext'

interface PhoneQueueItem {
  final_id:   number
  brand:      string
  model_name: string
}
interface PhonesResponse {
  phones: PhoneQueueItem[]
  total:  number
}

export function useCopilotContext(): {
  context: CopilotPageContext
  getContext: () => CopilotPageContext
} {
  const pathname = usePathname()

  const phonePackage     = useJarvisStore((s) => s.phonePackage)
  const finalId          = useJarvisStore((s) => s.finalId)
  const focusedFieldPath = useCopilotStore((s) => s.focusedFieldPath)

  // Shares the exact query key JarvisShell uses, so this is a cache hit when an
  // editor is open and a cheap background fetch otherwise.
  const { data: phoneList } = useQuery({
    queryKey: ['jarvis-phones-lookup'],
    queryFn:  () => adminApi<PhonesResponse>('/approval/phones', { query: { limit: 500 } }),
    staleTime: 5 * 60 * 1000,
  })

  const resolvedFinalId = phonePackage?.final_id ?? finalId ?? null
  const phoneInfo = resolvedFinalId != null
    ? phoneList?.phones.find((p) => p.final_id === resolvedFinalId)
    : undefined

  const buildArgs = {
    route:            pathname ?? '',
    phonePackage:     phonePackage ?? null,
    finalId:          resolvedFinalId,
    brand:            phoneInfo?.brand ?? null,
    modelName:        phoneInfo?.model_name ?? null,
    focusedFieldPath: focusedFieldPath ?? null,
    // page_text is captured lazily in getContext (send time), not every render.
    fields:           useCopilotActionRegistry.getState().snapshot(),
  }

  const context = buildCopilotPageContext(buildArgs)

  // Snapshot function — recomputes from the LATEST store state at call time,
  // not from the render-time closure. Reads store via getState() so a send
  // handler always captures current focus + package even if state changed since
  // last render.
  const getContext = useCallback((): CopilotPageContext => {
    const js = useJarvisStore.getState()
    const cs = useCopilotStore.getState()
    const fid = js.phonePackage?.final_id ?? js.finalId ?? null
    const info = fid != null
      ? phoneList?.phones.find((p) => p.final_id === fid)
      : undefined
    return buildCopilotPageContext({
      route:            pathname ?? '',
      phonePackage:     js.phonePackage ?? null,
      finalId:          fid,
      brand:            info?.brand ?? null,
      modelName:        info?.model_name ?? null,
      focusedFieldPath: cs.focusedFieldPath ?? null,
      // Capture the freshest page text + registered fields at send time.
      pageText:         capturePageText(),
      fields:           useCopilotActionRegistry.getState().snapshot(),
    })
  }, [pathname, phoneList])

  return { context, getContext }
}
