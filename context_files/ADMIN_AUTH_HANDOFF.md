# Admin Auth System — Backend + DB (Session Handoff)

Status: **Backend + DB complete and verified.** Frontend login is the next session.
Built before A4 (Gemini Batch API), as agreed.

## Decisions locked this session
- Password login only, **no Google OAuth** on the admin side (sensitive area).
- **argon2id** hashing (argon2-cffi).
- **Per-browser-session** tokens: short-lived JWT held in memory by the frontend,
  no refresh token, no localStorage. Closing the browser ends the session.
- Leader account seeded with a **placeholder password + forced reset on first login**.
- Permission scale (one model across both apps): **0 leader, 1 admin, 2 logged-in user, 3 anonymous**.
  Admin backend enforces 0/1; 2/3 live on the user side.

## Bootstrap credentials (change on first login)
- username: `sanket`  (level 0, leader)
- password: `ChangeMe!Transistor0`
- `must_change_password = true` — first login returns a reset ticket, not a session.
  You set a real password via `/auth/change-password`, which then issues your session.

## Secrets added to `.env` (already written)
- `JWT_SECRET_KEY` — HS256 session signing.
- `API_KEY_ENCRYPTION_KEY` — Fernet master key for encrypting admins' API keys.
- `ADMIN_SESSION_TTL_MINUTES=480`, `ADMIN_MAX_FAILED_LOGINS=8`, `ADMIN_LOCKOUT_MINUTES=15`.
- Legacy `ADMIN_API_KEY` kept but **no longer used** for auth.

## Before you run the backend
Install the one new dependency:
```
pip install argon2-cffi==23.1.0
```
(Already added to requirements.txt.)

## Database (migrations 081, 082)
- `admin.admins` — accounts (argon2 hash, permission_level, must_change_password,
  is_active, failed_login_count, locked_until, mobile_number for future OTP).
- `admin.admin_sessions` — server-side sessions (token bound by SHA-256 of jti;
  revoke/expiry re-checked every request -> force-logout works instantly).
- `admin.admin_api_keys` — per-admin Fernet-encrypted keys (provider, label, last4).

## New backend files
- `app/core/security.py` — argon2, JWT issue/verify, Fernet encrypt/decrypt.
- `app/core/auth_deps.py` — `get_current_admin`, `require_level(n)`, `require_leader`, `require_admin`.
- `app/api/auth.py` — `/auth/login`, `/auth/change-password`, `/auth/logout`, `/auth/me`.
- `app/api/admins.py` — admin management (leader-only) + API-key CRUD (self-service + leader override).
- `app/repositories/admin_repository.py` — DB access for the admin schema.
- `app/services/admin_key_resolver.py` — resolves an admin's decrypted key (level-1 own key; leader any/env fallback).

## Modified
- `app/main.py` — registers `/auth` (public) and `/admins`; attaches `require_admin`
  to **every** pipeline router (scraper, youtube, inference, extraction, approval,
  embeddings, products, copilot, diagnostics, admin_lookup). Previously only
  `/approval` was protected.
- `app/api/approval.py` — dropped the static `X-API-Key` check; now uses `require_admin`.
- `app/core/config.py` — new secrets + validation; `ADMIN_API_KEY` no longer required.
- `app/services/gemini_client.py` — added `get_gemini_client_for_key(api_key)` seam
  for per-admin key routing (not yet called with a non-None key — see below).

## API key access rule (as requested)
- Level 1 admin: can add/see/use **only their own** key; must supply a paid Gemini key.
- Level 0 leader: can list/use **all** keys (`GET /admins/api-keys?all=true`), add keys
  for any admin, and falls back to the env `GEMINI_API_KEY` if they have no personal key.
- Raw keys are Fernet-encrypted at rest and never returned by any endpoint (only last4).

## Frontend (DONE this session)
New files (Admin_frontend):
- `src/store/authStore.ts` — in-memory token + identity (no localStorage; drops on tab close = "sign in every time").
- `src/lib/auth.ts` — typed `/auth/*` wrappers (login, change-password, me, logout).
- `src/lib/adminsApi.ts` — typed `/admins/*` wrappers (admin mgmt + API-key vault).
- `src/app/login/page.tsx` — password login (no Google) + inline forced-reset step. Two-pane `lp-scene` design, gold-thread signature.
- `src/components/admin/shared/AuthGuard.tsx` — gates the (admin) group; no token -> `/login?next=`.
- `src/components/admin/shared/AdminUserMenu.tsx` — navbar identity + links + sign out.
- `src/app/(admin)/admin/api-keys/page.tsx` — every admin's key vault (leader: all-admins toggle).
- `src/app/(admin)/admin/admins/page.tsx` — leader-only admin management.

Modified:
- `src/lib/adminApi.ts` — sends `Authorization: Bearer` on every call; 401 -> clear session + redirect to login. Dropped `X-API-Key`/`NEXT_PUBLIC_ADMIN_API_KEY`. Added `apiErrorMessage()`.
- `src/app/(admin)/layout.tsx` — wrapped in `<AuthGuard>`.
- `src/components/admin/shared/AdminNavbar.tsx` — added `<AdminUserMenu />`.
- `src/app/globals.css` — appended scoped `.lp-login-*` styles.
- `.env.local` / `.env.example` — removed `NEXT_PUBLIC_ADMIN_API_KEY`.

Verified: the four core `.ts` files type-check clean (incl. the LoginResponse union + isResetRequired guard); all lucide icons resolve. Full `next build` should be run on your machine as a final check.

First-run: sign in as `sanket` / `ChangeMe!Transistor0` -> forced reset -> lands in `/admin`.

## Deferred (still NOT done)
1. **Per-admin key wiring into the pipeline** — thread the acting admin's id
   through the job/worker layer so `resolve_key_for_admin()` +
   `get_gemini_client_for_key()` drive each Gemini call with the right key.
   The seam exists; the worker/governor still uses the single module client today.
2. **Mobile OTP second factor** — `mobile_number` column exists; slots in between
   password success and token issuance when you want it.
3. **Authenticated password rotation UI** — `changePassword()` wrapper exists in
   `lib/auth.ts`; no settings page wired yet (only the forced-reset flow is in UI).

## Security note you should act on
The old admin key `Sanket1312145` is now removed from the frontend env. Treat it
as compromised (it shipped in the browser bundle historically) and rotate/remove
the backend `ADMIN_API_KEY` when convenient. Also: all `user`/`public` tables
still have **RLS disabled** — anyone with the anon key can read/write them. Worth
addressing before public launch (separate task).
