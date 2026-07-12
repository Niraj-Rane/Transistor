// Thin fetch client for the Transistor user backend (FastAPI).
// Product reads (catalog) need no auth. Chat/recommendation endpoints are
// login-gated: this client attaches the Supabase JWT as `Authorization: Bearer`
// when a session exists, plus `X-Anon-Session` so the backend can merge a user's
// anonymous chat history into their account on first login.

import { supabase } from './supabaseClient'
import { getAnonSession } from '@/store/authStore'

const BASE_URL =
  process.env.NEXT_PUBLIC_USER_API_URL ?? 'http://127.0.0.1:8001'

// Build the auth headers for a request. Reads the current Supabase session
// token (if any) and the persisted anonymous session id. Both are optional:
// product reads work with neither; gated endpoints require the token.
async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {}
  try {
    const { data } = await supabase.auth.getSession()
    const token = data.session?.access_token
    if (token) headers['Authorization'] = `Bearer ${token}`
  } catch {
    /* no session — proceed unauthenticated */
  }
  const anon = getAnonSession()
  if (anon) headers['X-Anon-Session'] = anon
  return headers
}

export interface UserApiOptions {
  method?: 'GET' | 'POST'
  body?: unknown
  // Per-call fetch cache mode. Defaults to 'no-store' (gated/personal reads must
  // never be cached). Cacheable public reads (e.g. the catalog filter-index,
  // which carries Cache-Control + ETag) pass 'default' so the browser HTTP cache
  // and conditional revalidation kick in.
  cache?: RequestCache
}

export class UserApiError extends Error {
  constructor(
    public status: number,
    public detail: unknown,
    public path: string,
  ) {
    super(`UserApi ${status} on ${path}`)
    this.name = 'UserApiError'
  }
}

export async function userApi<T = unknown>(
  path: string,
  opts: UserApiOptions = {},
): Promise<T> {
  const { method = 'GET', body, cache = 'no-store' } = opts
  const url = `${BASE_URL}${path}`

  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache,
  })

  let payload: unknown = null
  const ct = res.headers.get('content-type') ?? ''
  payload = ct.includes('application/json')
    ? await res.json().catch(() => null)
    : await res.text().catch(() => null)

  if (!res.ok) throw new UserApiError(res.status, payload, path)
  return payload as T
}

// ── SSE streaming client ────────────────────────────────────────────────────
// Reads a text/event-stream response frame-by-frame and invokes onEvent for each
// parsed SSE frame. Used by POST /recommend/stream so the UI can animate live
// pipeline progress. Resolves when the stream closes; rejects on transport error
// or a non-OK initial response.
export interface SseHandlers {
  onEvent: (event: string, data: any) => void
  signal?: AbortSignal
}

export async function streamSse(
  path: string,
  body: unknown,
  { onEvent, signal }: SseHandlers,
): Promise<void> {
  const url = `${BASE_URL}${path}`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(await authHeaders()),
    },
    body: JSON.stringify(body ?? {}),
    cache: 'no-store',
    signal,
  })

  if (!res.ok || !res.body) {
    // Pre-stream failure (e.g. 409 wrong phase) arrives as a normal JSON error.
    let detail: unknown = null
    try { detail = await res.json() } catch { /* ignore */ }
    throw new UserApiError(res.status, detail, path)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  // SSE frames are separated by a blank line; each frame has `event:` and
  // `data:` lines. Parse incrementally as chunks arrive.
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let sep: number
    while ((sep = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, sep)
      buffer = buffer.slice(sep + 2)

      let evName = 'message'
      const dataLines: string[] = []
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) evName = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
      }
      if (dataLines.length === 0) continue
      let parsed: any = null
      try { parsed = JSON.parse(dataLines.join('\n')) } catch { parsed = dataLines.join('\n') }
      onEvent(evName, parsed)
    }
  }
}
