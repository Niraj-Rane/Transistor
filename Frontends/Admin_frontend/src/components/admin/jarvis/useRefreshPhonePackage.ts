'use client'

import { useCallback } from 'react'
import { adminApi } from '@/lib/adminApi'
import { useJarvisStore, type ApprovalPackage } from '@/store/jarvisStore'

/**
 * useRefreshPhonePackage — re-fetches /approval/phone/{finalId} and updates
 * the store. Call this after any mutation (spec/override, resolve-conflict,
 * spec/approve) so the GateBar and all dependent panels stay in sync.
 *
 * Reads finalId directly from jarvisStore so this hook can be called from
 * any component without prop drilling.
 */
export function useRefreshPhonePackage() {
  const finalId       = useJarvisStore((s) => s.finalId)
  const setPhonePackage = useJarvisStore((s) => s.setPhonePackage)

  return useCallback(async () => {
    if (!finalId) return
    try {
      const pkg = await adminApi<ApprovalPackage>(`/approval/phone/${finalId}`)
      setPhonePackage(pkg)
    } catch (err) {
      console.warn('useRefreshPhonePackage: fetch failed', err)
    }
  }, [finalId, setPhonePackage])
}
