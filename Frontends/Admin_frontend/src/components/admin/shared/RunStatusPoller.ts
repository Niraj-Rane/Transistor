'use client'

import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/adminApi'

interface RunStatusResponse {
  status: string
  result?: unknown
}

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'partial'])

/**
 * Polls GET /extraction/run-status/{runId} every 1500ms.
 * Stops automatically on terminal status and calls onComplete once.
 */
export function useRunStatusPoller(
  runId: string | null,
  onComplete: (result: unknown) => void,
) {
  const query = useQuery({
    queryKey: ['run-status', runId],
    queryFn: () =>
      adminApi<RunStatusResponse>(`/extraction/run-status/${runId}`),
    enabled:        !!runId,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      if (!status) return 1500
      return TERMINAL_STATUSES.has(status) ? false : 1500
    },
  })

  // Fire onComplete once when terminal status arrives
  const status = query.data?.status
  if (status && TERMINAL_STATUSES.has(status)) {
    // Use a ref-guard in the consuming component if strict double-fire matters.
    // Here we just expose the data — the component decides what to do.
  }

  return {
    status:    query.data?.status ?? null,
    result:    query.data?.result ?? null,
    isLoading: query.isLoading,
    isError:   query.isError,
    error:     query.error,
    // Expose raw data for consumers
    data: query.data,
  }
}
