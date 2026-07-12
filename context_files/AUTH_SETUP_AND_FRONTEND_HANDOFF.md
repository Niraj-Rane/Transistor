# Transistor — Auth Setup & Frontend Wiring (Handoff)

This backend is **built and verified**. What remains is (A) a one-time Supabase
dashboard config you do with clicks, and (B) frontend login code. This document
covers both. Login uses **supabase-js directly from the browser** (the secure
pattern — credentials never touch the FastAPI backend, which only *verifies* the
resulting JWT).

Your project ref: `wpdnncabcyoelslhtqub`
Your auth callback URL: `https://wpdnncabcyoelslhtqub.supabase.co/auth/v1/callback`

---

## Part A — Supabase Dashboard (one-time, ~10 min, no code)

### A1. Enable Email provider
1. Dashboard → **Authentication → Sign In / Providers**.
2. Enable **Email**. For fastest UX during dev, you can turn OFF "Confirm email"
   (turn it back on for production so addresses are verified).

### A2. Enable Google provider
1. **Google Cloud Console** (console.cloud.google.com):
   - Create/select a project.
   - **APIs & Services → OAuth consent screen**: User type **External**, fill the
     app name + support email. Add yourself under **Test users** while developing.
   - **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
     - Application type: **Web application**.
     - **Authorized JavaScript origins**: `http://localhost:3000` (your dev URL),
       and your production URL later.
     - **Authorized redirect URIs**: paste
       `https://wpdnncabcyoelslhtqub.supabase.co/auth/v1/callback`
   - Click Create → copy the **Client ID** and **Client Secret**.
2. Back in **Supabase → Authentication → Providers → Google**:
   - Enable it, paste the **Client ID** and **Client Secret**, Save.

### A3. URL configuration
Dashboard → **Authentication → URL Configuration**:
- **Site URL**: `http://localhost:3000` (change to production URL when you deploy).
- **Redirect URLs**: add `http://localhost:3000/**` (and your prod URL later).

### A4. Confirm JWT signing (asymmetric = recommended)
Dashboard → **Authentication → (JWT / Signing Keys)**. Newer projects sign with
asymmetric keys (RS256/ES256) and expose a JWKS endpoint — the backend defaults
to this and needs no secret. If your project still uses the **legacy HS256
shared secret**, copy it into the backend `.env` as `SUPABASE_JWT_SECRET`. If
unsure, leave it blank first and test; if `/auth/me` rejects valid tokens, set it.

---

## Part B — Backend `.env`

Add to the user_backend `.env` (values you already have + these):

```
# Frontend build reads this (safe to expose — it's the public anon key):
SUPABASE_ANON_KEY=<your project anon key from Settings → API>

# Backend JWT verification — leave JWKS unset to use the default:
#   https://wpdnncabcyoelslhtqub.supabase.co/auth/v1/.well-known/jwks.json
# SUPABASE_JWKS_URL=
# Only if your project uses the legacy HS256 secret:
# SUPABASE_JWT_SECRET=<legacy jwt secret>
SUPABASE_JWT_AUD=authenticated
AUTH_REQUIRED_FOR_CHAT=true
```

Restart the backend. Verify: `GET /auth/me` with no token → 401; with a valid
token (from a logged-in browser) → your account JSON.

---

## Part C — Frontend (supabase-js)

Install: `npm install @supabase/supabase-js`

### C1. Supabase client (`lib/supabaseClient.ts`)
```ts
import { createClient } from '@supabase/supabase-js';

export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,      // https://wpdnncabcyoelslhtqub.supabase.co
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!  // the public anon key
);
```

### C2. Auth helpers (`lib/auth.ts`)
```ts
import { supabase } from './supabaseClient';

// Email/password sign-up and sign-in
export async function signUpEmail(email: string, password: string) {
  return supabase.auth.signUp({ email, password });
}
export async function signInEmail(email: string, password: string) {
  return supabase.auth.signInWithPassword({ email, password });
}

// Google
export async function signInGoogle() {
  return supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${window.location.origin}` },
  });
}

export async function signOut() {
  return supabase.auth.signOut();
}

// The access token to send to the FastAPI backend
export async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}
```

### C3. Authenticated fetch to the backend (`lib/api.ts`)
The key detail: send the Supabase JWT as `Authorization: Bearer`, and on the
FIRST call after login, also send the anonymous session id as `X-Anon-Session`
so the backend MERGES the user's anonymous chat history into their account.

```ts
import { getAccessToken } from './auth';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL!; // e.g. http://localhost:8000

// The anonymous session_uuid your app already stores (cookie/localStorage)
function getAnonSession(): string | null {
  return localStorage.getItem('transistor_session_uuid'); // adjust to your key
}

export async function apiFetch(path: string, init: RequestInit = {}) {
  const token = await getAccessToken();
  const headers = new Headers(init.headers || {});
  headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const anon = getAnonSession();
  if (anon) headers.set('X-Anon-Session', anon); // triggers first-login merge
  return fetch(`${BACKEND}${path}`, { ...init, headers });
}

// Call this once right after a successful login to confirm session + run merge:
export async function confirmLoginAndMerge() {
  const res = await apiFetch('/auth/me');
  if (!res.ok) throw new Error('Auth confirm failed');
  return res.json(); // { user_id, is_anonymous:false, display_name, ... }
}
```

### C4. Login UI (`components/LoginPanel.tsx`) — minimal example
```tsx
import { useState } from 'react';
import { signInEmail, signUpEmail, signInGoogle } from '../lib/auth';
import { confirmLoginAndMerge } from '../lib/api';

export function LoginPanel({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [err, setErr] = useState<string | null>(null);

  async function handleEmail() {
    setErr(null);
    const fn = mode === 'in' ? signInEmail : signUpEmail;
    const { error } = await fn(email, password);
    if (error) return setErr(error.message);
    await confirmLoginAndMerge(); // carries anon history into the account
    onLoggedIn();
  }

  return (
    <div>
      <button onClick={() => signInGoogle()}>Continue with Google</button>
      <div>or</div>
      <input value={email} onChange={e => setEmail(e.target.value)} placeholder="Email" />
      <input value={password} onChange={e => setPassword(e.target.value)} type="password" placeholder="Password" />
      <button onClick={handleEmail}>{mode === 'in' ? 'Sign in' : 'Create account'}</button>
      <button onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>
        {mode === 'in' ? 'Need an account? Sign up' : 'Have an account? Sign in'}
      </button>
      {err && <p>{err}</p>}
    </div>
  );
}
```

### C5. Handling the Google redirect + session on load
supabase-js persists the session automatically. On app mount, listen for auth
changes and run the merge once when a user becomes signed in via Google:
```ts
import { supabase } from './lib/supabaseClient';
import { confirmLoginAndMerge } from './lib/api';

supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_IN' && session) {
    confirmLoginAndMerge().catch(() => {}); // idempotent; safe to call again
  }
});
```

---

## What's gated vs. open (per your product decision)

**Requires login (401 without a valid token):**
`POST /conversation/start`, `POST /conversation/turn`, `POST /conversation/qa`,
`POST /recommend`, `POST /recommend/stream`.

**Open to anonymous users (unchanged):**
browse, search, comparison — everything under `products.*` and the read-only
history/session endpoints. Login gating for chat is controlled by
`AUTH_REQUIRED_FOR_CHAT` and the `require_user` dependency on the routes above.

When the frontend calls a gated endpoint, if it gets a **401**, show the
LoginPanel; after login, retry the call.

---

## What the backend does (already built & verified)

- **`app_users` identity anchor** with `auth_user_id` link + `is_anonymous` flag.
- **JWT verification** (`auth_service.py`): asymmetric JWKS first, HS256 fallback;
  verifies signature, expiry (`exp`), audience (`authenticated`), requires `sub`.
  (Verified: accepts valid tokens; rejects expired / wrong-audience / tampered /
  missing-sub.)
- **`require_user` / `optional_user`** dependencies (`auth_deps.py`).
- **First-login merge** (`X-Anon-Session` header → reassign anonymous
  conversations to the account). (Verified end-to-end at the DB level.)
- **Ownership checks** on every gated conversation route (a user can only act on
  their own conversations; others → 404).
- **`/auth/me`** and **`/auth/profile`** endpoints.

No password, OAuth token, or credential ever passes through the FastAPI backend.

---

## Deferred (per your instruction)

- **Per-user usage limits on the recommendation chat** — the hooks are in place
  (every gated request now resolves to a stable `user_id`), so a per-user daily
  cap is a small add later.
- **RLS** — application-level ownership checks enforce access today; RLS becomes
  defense-in-depth in the later security pass. The ownership filters already
  written keep working unchanged once RLS lands.
