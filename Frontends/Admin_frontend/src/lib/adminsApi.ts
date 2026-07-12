import { adminApi } from './adminApi'

/**
 * Wrappers for /admins/* — admin management (leader) and API-key vault (all).
 * Raw key values are never returned by the backend; only last4 + metadata.
 */

export interface ApiKeyMeta {
  key_id: string
  admin_id: string
  provider: string
  key_label: string | null
  key_last4: string | null
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface AdminRow {
  admin_id: string
  username: string
  email: string | null
  permission_level: number
  display_name: string | null
  mobile_number: string | null
  must_change_password: boolean
  is_active: boolean
  failed_login_count: number
  locked_until: string | null
  last_login_at: string | null
  created_at: string
  updated_at: string
}

// ── API keys ────────────────────────────────────────────────
export async function listApiKeys(all = false): Promise<ApiKeyMeta[]> {
  const res = await adminApi<{ api_keys: ApiKeyMeta[] }>('/admins/api-keys', {
    query: all ? { all: true } : undefined,
  })
  return res.api_keys
}

export interface InfraKeyChild {
  name: string
  full?: string | null
  last4?: string | null
}

export interface InfraKey {
  name: string
  provider: string
  present: boolean
  last4?: string | null
  full?: string | null
  note?: string | null
  children?: InfraKeyChild[]
}

/** God-only: masked (last4) view of the shared/infrastructure env secrets. */
export async function listInfrastructureKeys(): Promise<InfraKey[]> {
  const res = await adminApi<{ infrastructure_keys: InfraKey[] }>('/admins/infrastructure-keys')
  return res.infrastructure_keys
}

export async function addApiKey(input: {
  api_key: string
  provider?: string
  key_label?: string
  target_admin_id?: string
}): Promise<ApiKeyMeta> {
  return adminApi('/admins/api-keys', { method: 'POST', body: input })
}

export async function updateApiKey(
  keyId: string,
  patch: { is_active?: boolean; key_label?: string },
): Promise<void> {
  await adminApi(`/admins/api-keys/${keyId}`, { method: 'PATCH', body: patch })
}

export async function deleteApiKey(keyId: string): Promise<void> {
  await adminApi(`/admins/api-keys/${keyId}`, { method: 'DELETE' })
}

// ── Admins (leader only) ────────────────────────────────────
export async function listAdmins(): Promise<AdminRow[]> {
  const res = await adminApi<{ admins: AdminRow[] }>('/admins')
  return res.admins
}

export async function createAdmin(input: {
  username: string
  password: string
  display_name?: string
  email?: string
  mobile_number?: string
  permission_level?: number
}): Promise<{ admin_id: string; username: string; permission_level: number }> {
  return adminApi('/admins', { method: 'POST', body: input })
}

export async function updateAdmin(
  adminId: string,
  patch: {
    display_name?: string
    email?: string
    mobile_number?: string
    is_active?: boolean
    permission_level?: number
  },
): Promise<void> {
  await adminApi(`/admins/${adminId}`, { method: 'PATCH', body: patch })
}

export async function resetAdminPassword(adminId: string): Promise<void> {
  await adminApi(`/admins/${adminId}/reset-password`, { method: 'POST' })
}

export async function revokeAdminSessions(adminId: string): Promise<void> {
  await adminApi(`/admins/${adminId}/revoke-sessions`, { method: 'POST' })
}
