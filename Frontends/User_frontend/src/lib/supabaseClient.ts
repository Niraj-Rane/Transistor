// Browser Supabase client — the ONLY place auth credentials are handled.
// Login (email/password + Google OAuth) happens here, directly against Supabase
// Auth. The FastAPI backend never sees a password or issues a token; it only
// verifies the JWT this client obtains. supabase-js persists + refreshes the
// session automatically (localStorage), so a logged-in user stays logged in
// across reloads.

import { createClient } from '@supabase/supabase-js'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  // Surfaced at build/boot rather than as a silent runtime failure.
  // eslint-disable-next-line no-console
  console.warn(
    '[supabase] NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY are not set. ' +
      'Auth will not work until these are configured in .env.local.',
  )
}

export const supabase = createClient(url ?? '', anonKey ?? '', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true, // handle the Google OAuth redirect hash on return
    // PKCE is the safer OAuth flow for browser clients: the code-for-token
    // exchange is bound to a client-generated verifier, so an intercepted auth
    // code alone can't be redeemed. (supabase-js still persists the resulting
    // session in localStorage — see the security note below.)
    flowType: 'pkce',
  },
})

// SECURITY NOTE — token storage & XSS.
// supabase-js persists the session (access + refresh token) in localStorage by
// design. localStorage is readable by any script running on this origin, so a
// successful XSS would expose the tokens. Two things keep that risk low:
//   1. The app has no HTML-injection sinks — no dangerouslySetInnerHTML / innerHTML
//      / eval / document.write — so there is currently no XSS vector to exploit.
//   2. A strict Content-Security-Policy (see next.config.js) is the primary
//      defence-in-depth: it blocks unauthorised inline/remote script execution,
//      which is what a token-stealing XSS payload would need.
// Moving tokens to httpOnly cookies would require the server-side @supabase/ssr
// cookie flow and change how the FastAPI backend receives credentials (it
// currently verifies a Bearer JWT); that is a larger change tracked separately.
// Until then, the CSP + the absence of injection sinks are the mitigation.
