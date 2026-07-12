import { useLogStore } from '@/store/logStore'
import { getAccessToken, clearSessionExternal } from '@/store/authStore'

const BASE_URL = process.env.NEXT_PUBLIC_ADMIN_API_URL!

export interface AdminApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: Record<string, string | number | boolean | undefined>
  /** Set true for the login/change-password calls that must NOT attach a token
   *  or trigger the 401 redirect (there's no session yet by definition). */
  skipAuth?: boolean
}

export class AdminApiError extends Error {
  constructor(
    public status: number,
    public detail: unknown,
    public path: string,
  ) {
    super(`AdminApi ${status} on ${path}`)
    this.name = 'AdminApiError'
  }
}

/** Extract a human-readable message from a FastAPI error body ({detail: ...}). */
export function apiErrorMessage(err: unknown, fallback = 'Something went wrong.'): string {
  if (err instanceof AdminApiError) {
    const d = err.detail
    if (typeof d === 'string') return d
    if (d && typeof d === 'object' && 'detail' in d) {
      const detail = (d as { detail: unknown }).detail
      if (typeof detail === 'string') return detail
      // Pydantic validation errors come back as an array of {msg, loc}.
      if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg)
    }
    return fallback
  }
  if (err instanceof Error) return err.message
  return fallback
}

export async function adminApi<T = unknown>(
  path: string,
  opts: AdminApiOptions = {},
): Promise<T> {
  const { method = 'GET', body, query, skipAuth = false } = opts

  // Build URL with query params
  let url = `${BASE_URL}${path}`
  if (query) {
    const qs = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&')
    if (qs) url += `?${qs}`
  }

  // Auth: attach the in-memory Bearer token to every request unless skipAuth.
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (!skipAuth) {
    const token = getAccessToken()
    if (token) headers['Authorization'] = `Bearer ${token}`
  }

  const startedAt = Date.now()
  const logId = useLogStore.getState().pushPending({
    method: method ?? 'GET',
    path: url.replace(BASE_URL, ''),
  })

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const duration = Date.now() - startedAt

    let payload: unknown = null
    const contentType = res.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      payload = await res.json().catch(() => null)
    } else {
      payload = await res.text().catch(() => null)
    }

    useLogStore.getState().resolvePending(logId, {
      status: res.status,
      durationMs: duration,
    })

    // 401 anywhere (except the auth calls) means the session is gone or expired.
    // Drop it and bounce to /login. The guard will send the admin back to where
    // they were after re-authenticating.
    if (res.status === 401 && !skipAuth) {
      clearSessionExternal()
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
        const next = encodeURIComponent(window.location.pathname + window.location.search)
        window.location.assign(`/login?next=${next}`)
      }
      throw new AdminApiError(res.status, payload, path)
    }

    if (!res.ok) throw new AdminApiError(res.status, payload, path)

    // Some endpoints (Run B Stage 2, batch transcript fetch) return HTTP 200
    // with { success: false, message, error }. Without this guard those sail
    // through as success and the failure is invisible. Surface them like an
    // error so parseApiError / reportError can classify them.
    // NOTE: if any endpoint legitimately returns { success: false } as a normal
    // inspectable result (not a failure), exclude its path here or handle the
    // body at that call site before it reaches the generic error path.
    if (
      payload &&
      typeof payload === 'object' &&
      'success' in payload &&
      (payload as { success: unknown }).success === false
    ) {
      throw new AdminApiError(res.status, payload, path)
    }

    return payload as T
  } catch (err) {
    if (err instanceof AdminApiError) throw err
    // Network error / fetch failure
    useLogStore.getState().resolvePending(logId, {
      status: 0,
      durationMs: Date.now() - startedAt,
    })
    throw err
  }
}
