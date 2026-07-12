import { adminApi } from './adminApi'
import type { AdminIdentity } from '@/store/authStore'

/**
 * Typed wrappers around the backend /auth/* endpoints.
 * All of these use skipAuth for login/change-password (no session yet) or the
 * normal Bearer path for me/logout.
 */

export interface LoginSuccess {
  access_token: string
  token_type: 'bearer'
  expires_at: string
  admin: AdminIdentity
  password_change_required?: undefined
}

export interface LoginResetRequired {
  password_change_required: true
  reset_ticket: string
  message: string
  access_token?: undefined
}

export type LoginResponse = LoginSuccess | LoginResetRequired

export function isResetRequired(r: LoginResponse): r is LoginResetRequired {
  return (r as LoginResetRequired).password_change_required === true
}

export async function login(username: string, password: string): Promise<LoginResponse> {
  return adminApi<LoginResponse>('/auth/login', {
    method: 'POST',
    body: { username, password },
    skipAuth: true,
  })
}

/** Change password via a reset ticket (forced first-login flow). Returns a session.
 *  On first login the admin also sets their display name and may pick a new
 *  username to replace the temporary one they were given. */
export async function changePasswordWithTicket(
  resetTicket: string,
  newPassword: string,
  opts?: { displayName?: string; newUsername?: string },
): Promise<LoginSuccess> {
  return adminApi<LoginSuccess>('/auth/change-password', {
    method: 'POST',
    body: {
      reset_ticket: resetTicket,
      new_password: newPassword,
      display_name: opts?.displayName,
      new_username: opts?.newUsername,
    },
    skipAuth: true,
  })
}

/** Change password while authenticated (rotation). Uses the current Bearer token. */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<{ password_changed: true }> {
  return adminApi('/auth/change-password', {
    method: 'POST',
    body: { current_password: currentPassword, new_password: newPassword },
  })
}

export async function fetchMe(): Promise<AdminIdentity & { must_change_password: boolean }> {
  return adminApi('/auth/me')
}

export async function logout(): Promise<void> {
  await adminApi('/auth/logout', { method: 'POST' })
}
