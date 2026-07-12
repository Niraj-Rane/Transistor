# Admin Frontend Development Roadmap

**Document Version:** 1.1
**Audience:** Antigravity (AI coding agent)
**Companion Document:** `admin_frontend_proposal.md` v3.1 (system design — read first, this roadmap is the execution plan)
**Status:** Ready for phase-by-phase implementation

---

## How To Use This Roadmap

1. Read the v3.1 proposal in full before starting. This roadmap does NOT re-specify UI details — it sequences the work.
2. Execute phases in order. Do not skip ahead. Each phase has hard dependencies on earlier phases.
3. After each phase, run the **Verification** step. Do not advance until verification passes.
4. If a phase calls for a backend endpoint that's marked "not yet built" — stop, flag it to the project owner, and either skip that phase or stub the UI.
5. Every endpoint call must use the API client from Phase 1. Never call `fetch()` directly from a component.

---

## Project Structure

The frontend lives at the repo root, sibling to the existing backend:

```
[repo root]/
├── raw_pipeline_dev/            ← existing FastAPI backend (do not modify)
│   └── admin_backend/app/
└── specai/                      ← new Next.js project (this roadmap builds here)
    ├── src/
    │   ├── app/
    │   │   └── (admin)/
    │   │       ├── layout.tsx
    │   │       └── admin/
    │   │           ├── page.tsx
    │   │           ├── scraper/page.tsx
    │   │           ├── youtube/page.tsx
    │   │           ├── extraction/page.tsx
    │   │           ├── normalizer/page.tsx
    │   │           ├── enrichment/page.tsx
    │   │           ├── jarvis/
    │   │           │   ├── page.tsx
    │   │           │   └── [final_id]/page.tsx
    │   │           └── products/page.tsx
    │   ├── components/admin/
    │   ├── lib/
    │   ├── store/
    │   └── types/
    ├── public/
    ├── .env.local
    └── package.json
```

---

## Tech Stack

| Layer | Choice |
|---|---|
| Framework | Next.js 14+ App Router |
| Language | TypeScript (strict mode) |
| Package Manager | pnpm |
| Styling | Tailwind CSS v3 + CSS custom properties |
| UI Primitives | shadcn/ui (Radix-based) — structure and behaviour only (see note below) |
| State | Zustand (with `persist` middleware for the admin store) |
| Server State | TanStack Query (`@tanstack/react-query`) — for non-streaming reads |
| Fonts | Geist + Geist Mono (no Inter for admin — data-dense UI uses Geist throughout) |
| Icons | Lucide React |

**Do not add:** Rive, Framer Motion, Spline, GSAP — these are user-facing concerns, not admin. Admin uses native CSS transitions only.

### shadcn/ui — What It Does and Does Not Own

shadcn handles **structure and behaviour only**. It provides accessible primitives (focus traps, keyboard navigation, ARIA roles, portals). It owns nothing visual in this project.

| Responsibility | Owner |
|---|---|
| Dialog, Tabs, Tooltip, Dropdown, Sheet, Badge, Resizable panels | shadcn — use as-is |
| Button shape and border-radius | shadcn base + `className` override |
| All background colours | Custom CSS (`--color-bg-*` variables) |
| Glassmorphism (backdrop-blur, rgba fills) | Custom CSS utility classes (see Step 0.5) |
| Blue glow on borders and cards | Custom CSS (`--glow-*` variables) |
| Animated border sweep on active/running elements | Custom `@keyframes` (see Step 0.5) |
| Status dots, gate pills, log entries | Fully custom components — shadcn has nothing for these |

Example: a shadcn `Dialog` with the project's glass treatment:
```tsx
<DialogContent className="
  bg-[rgba(8,10,15,0.75)]
  backdrop-blur-xl
  border border-[rgba(0,102,255,0.15)]
  shadow-[0_0_60px_rgba(0,102,255,0.12)]
">
```
shadcn handles portal, focus trap, escape key, aria. The `className` handles what it looks like. This pattern applies to every shadcn component in the project.

---

## Backend Dependencies

Before or during development, the following backend endpoints must be built. Phases that depend on them are marked.

| Endpoint | Status | Blocks Phase |
|---|---|---|
| `GET /admin/lookup/schema` | Not built | Phase 11 |
| `GET /admin/lookup/values` | Not built — must union committed rows + pending `inserted_new` staging rows | Phase 11 |
| `GET /admin/products` | Not built | Phase 14 |
| `GET /admin/products/{model_id}` | Not built | Phase 14 |
| `GET /approval/source-file/{type}/{id}` | Stub — returns `content: null` | Phase 10 (Phase 10 builds the UI but it shows a placeholder until this is fixed) |

**CORS precheck:** The backend's `main.py` must have `CORSMiddleware` configured to allow origin `http://localhost:3000`. If not, every Phase 1+ API call will fail. Confirm before starting Phase 0:

```python
# Expected in raw_pipeline_dev/admin_backend/app/main.py
from fastapi.middleware.cors import CORSMiddleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
```

If missing, flag to project owner and pause until added.

---

## Phase 0 — Project Bootstrap

**Goal:** Create the Next.js project, install dependencies, configure environment, scaffold the empty admin route group.

### Step 0.1 — Create project

From the repo root (sibling to `raw_pipeline_dev/`):

```bash
pnpm create next-app@latest specai --typescript --tailwind --app --src-dir --import-alias "@/*"
cd specai
```

When prompted: Yes to ESLint, Yes to `src/` directory, Yes to App Router, No to Turbopack (stick with webpack for stability).

### Step 0.2 — Install dependencies

```bash
pnpm add zustand @tanstack/react-query
pnpm add lucide-react
pnpm add geist
pnpm add clsx tailwind-merge
pnpm add -D @types/node
```

### Step 0.3 — Initialize shadcn/ui

```bash
pnpm dlx shadcn@latest init
```

When prompted:
- Style: **Default**
- Base colour: **Slate** — we override all CSS variables in Step 0.5, so the base choice doesn't matter visually, but Slate is semantically closest
- CSS variables: **Yes**

Install the components used by the admin UI:

```bash
pnpm dlx shadcn@latest add button input label select dropdown-menu dialog tabs tooltip badge separator resizable
```

`resizable` is `react-resizable-panels` under the hood — used for the Jarvis split view in Phase 8. Install it now so Phase 8 doesn't need a separate install step.

### Step 0.4 — Environment configuration

Create `specai/.env.local`:

```env
NEXT_PUBLIC_ADMIN_API_URL=http://localhost:8000
NEXT_PUBLIC_ADMIN_API_KEY=<paste-the-value-of-ADMIN_API_KEY-from-backend-env-here>
```

Get the `ADMIN_API_KEY` value from the backend's `.env` file (variable `ADMIN_API_KEY`). This is the value `/approval/*` endpoints check.

Add `.env.local` to `.gitignore` (Next.js does this by default — verify it's there).

### Step 0.5 — Visual Design System (globals.css + tailwind.config.ts)

This step defines the entire visual language. Everything that makes the UI look the way it does lives here. Do not spread visual constants across components — reference these classes and variables everywhere.

Replace the contents of `src/app/globals.css` with the following in full:

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

/* ============================================================
   DESIGN TOKENS
   ============================================================ */

:root {
  /* Backgrounds — layered depth system */
  --color-bg-base:       #080A0F;   /* Page background — near-black with blue undertone */
  --color-bg-surface:    #0D1117;   /* Cards, panels */
  --color-bg-elevated:   #161B22;   /* Hover states, elevated surfaces */

  /* Borders */
  --color-border:        #1C2333;
  --color-border-subtle: #0F1319;

  /* Brand blue */
  --color-blue-primary:  #0066FF;
  --color-blue-hover:    #3385FF;

  /* Typography */
  --color-text-primary:  #FFFFFF;
  --color-text-body:     #CDD9E5;
  --color-text-muted:    #8B949E;
  --color-text-disabled: #484F58;

  /* Pipeline status colours */
  --color-pending:   #8B949E;
  --color-running:   #388BFD;
  --color-partial:   #D29922;
  --color-raw:       #F0C040;
  --color-done:      #2EA043;
  --color-error:     #F85149;
  --color-conflict:  #D29922;
  --color-ai:        #A371F7;

  /* Glow system — applied via box-shadow */
  --glow-sm:   0 0 8px  rgba(0, 102, 255, 0.25);
  --glow-md:   0 0 20px rgba(0, 102, 255, 0.30), 0 0 60px rgba(0, 102, 255, 0.10);
  --glow-lg:   0 0 40px rgba(0, 102, 255, 0.35), 0 0 80px rgba(0, 102, 255, 0.15);
}

/* ============================================================
   BASE
   ============================================================ */

html, body {
  background: var(--color-bg-base);
  color: var(--color-text-body);
  font-family: var(--font-geist-sans), system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}

.font-mono { font-family: var(--font-geist-mono), monospace; }

/* ============================================================
   GLASSMORPHISM UTILITIES
   Apply these classes directly to elements. Mix with Tailwind.
   ============================================================ */

/*
  .glass — standard card / panel
  Use on: sidebar items, data cards, list rows, tool panels
*/
.glass {
  background: rgba(255, 255, 255, 0.03);
  backdrop-filter: blur(20px) saturate(180%);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
}

/*
  .glass-blue — selected / active state
  Use on: selected phone in queue, active pipeline step, focused card
*/
.glass-blue {
  background: rgba(0, 102, 255, 0.05);
  backdrop-filter: blur(24px) saturate(200%);
  -webkit-backdrop-filter: blur(24px) saturate(200%);
  border: 1px solid rgba(0, 102, 255, 0.20);
  box-shadow: 0 0 30px rgba(0, 102, 255, 0.08),
              inset 0 1px 0 rgba(255, 255, 255, 0.05);
  border-radius: 12px;
}

/*
  .glass-heavy — modals, dialogs, drawers, sheets
  Use on: shadcn Dialog content, LogDrawer, confirmation modals
*/
.glass-heavy {
  background: rgba(8, 10, 15, 0.85);
  backdrop-filter: blur(40px) saturate(160%);
  -webkit-backdrop-filter: blur(40px) saturate(160%);
  border: 1px solid rgba(255, 255, 255, 0.06);
}

/*
  .glass-glow — high-emphasis panels, active Jarvis session header
  Use on: gate bar, active pipeline step header, commit bar
*/
.glass-glow {
  background: rgba(0, 102, 255, 0.04);
  backdrop-filter: blur(32px);
  -webkit-backdrop-filter: blur(32px);
  border: 1px solid rgba(0, 102, 255, 0.15);
  box-shadow: 0 0 60px  rgba(0, 102, 255, 0.12),
              0 0 120px rgba(0, 102, 255, 0.06),
              inset 0 1px 0 rgba(255, 255, 255, 0.08),
              inset 0 -1px 0 rgba(0, 102, 255, 0.10);
}

/*
  .glass-card — performance-safe default for lists
  No backdrop-filter at rest. Only activates on hover (reduces GPU cost).
  Use on: phone list rows, video list rows, staging queue cards
*/
.glass-card {
  background: rgba(255, 255, 255, 0.02);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 10px;
  transition: background 0.25s ease, border-color 0.25s ease,
              box-shadow 0.25s ease, transform 0.25s ease;
}
.glass-card:hover {
  background: rgba(0, 102, 255, 0.05);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border-color: rgba(0, 102, 255, 0.20);
  box-shadow: var(--glow-sm);
  transform: translateY(-2px);
}

/* Mobile: disable backdrop-filter at rest — GPU cost too high on mid-range devices */
@media (max-width: 768px) {
  .glass          { backdrop-filter: none; -webkit-backdrop-filter: none; }
  .glass-blue     { backdrop-filter: none; -webkit-backdrop-filter: none; }
  .glass-card     { backdrop-filter: none; -webkit-backdrop-filter: none; }
  .glass-card:active {
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
  }
}

/* Maximum 6 backdrop-filter elements visible simultaneously on screen */

/* ============================================================
   GLOW UTILITIES
   Apply via className="glow-sm" etc. or use the CSS vars directly.
   ============================================================ */

.glow-sm  { box-shadow: var(--glow-sm); }
.glow-md  { box-shadow: var(--glow-md); }
.glow-lg  { box-shadow: var(--glow-lg); }

/* ============================================================
   ANIMATED BORDER SWEEP
   The moving blue light that travels around the edge of an element.

   Usage rules:
   - Apply .border-sweep ONLY to elements in an active/running state.
   - Remove it (conditionally with className) when state returns to idle.
   - Never apply to more than 2–3 elements simultaneously on screen.
   - Use on: pipeline step cards while run is in-flight, Jarvis session
     header while session is open, commit bar while commit is processing.

   How it works:
   The element has a transparent border. The background is split into
   two layers via background-clip — the inner layer fills with the
   surface colour (hiding the gradient underneath), the outer layer
   (the border area) shows a moving blue gradient. This creates a
   light-sweep effect on the border without affecting content.
   ============================================================ */

@keyframes border-sweep {
  0%   { background-position: 0% 50%; }
  100% { background-position: 300% 50%; }
}

.border-sweep {
  border: 1px solid transparent;
  background:
    linear-gradient(var(--color-bg-surface), var(--color-bg-surface)) padding-box,
    linear-gradient(
      90deg,
      transparent        0%,
      transparent       30%,
      rgba(0, 102, 255, 0.6) 45%,
      rgba(0, 170, 255, 1.0) 50%,
      rgba(0, 102, 255, 0.6) 55%,
      transparent       70%,
      transparent      100%
    ) border-box;
  background-size: 300% 100%;
  animation: border-sweep 2.4s linear infinite;
}

/* Variant: slower, dimmer — for ambient "session active" state */
.border-sweep-slow {
  border: 1px solid transparent;
  background:
    linear-gradient(var(--color-bg-surface), var(--color-bg-surface)) padding-box,
    linear-gradient(
      90deg,
      transparent        0%,
      transparent       35%,
      rgba(0, 102, 255, 0.35) 48%,
      rgba(0, 170, 255, 0.6)  50%,
      rgba(0, 102, 255, 0.35) 52%,
      transparent       65%,
      transparent      100%
    ) border-box;
  background-size: 300% 100%;
  animation: border-sweep 4s linear infinite;
}

/* ============================================================
   STATUS DOT ANIMATIONS
   ============================================================ */

@keyframes status-pulse {
  0%, 100% { opacity: 1;   transform: scale(1); }
  50%      { opacity: 0.4; transform: scale(0.85); }
}
.status-pulse {
  animation: status-pulse 1.5s ease-in-out infinite;
  will-change: opacity, transform;
}

/* ============================================================
   ADMIN LAYOUT UTILITIES
   ============================================================ */

/* Scrollable panels — custom thin scrollbar for admin panels */
.panel-scroll {
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.1) transparent;
}
.panel-scroll::-webkit-scrollbar       { width: 4px; }
.panel-scroll::-webkit-scrollbar-track { background: transparent; }
.panel-scroll::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.1);
  border-radius: 9999px;
}
.panel-scroll::-webkit-scrollbar-thumb:hover {
  background: rgba(0, 102, 255, 0.4);
}

/* Evidence highlight — applied to text spans when click-to-highlight fires */
.evidence-highlight {
  background: rgba(0, 102, 255, 0.25);
  border-radius: 2px;
  outline: 1px solid rgba(0, 170, 255, 0.5);
  transition: background 0.2s ease;
}
```

Update `tailwind.config.ts` to consume the design tokens:

```typescript
import type { Config } from 'tailwindcss'

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        'bg-base':        'var(--color-bg-base)',
        'bg-surface':     'var(--color-bg-surface)',
        'bg-elevated':    'var(--color-bg-elevated)',
        'border-default': 'var(--color-border)',
        'border-subtle':  'var(--color-border-subtle)',
        'text-primary':   'var(--color-text-primary)',
        'text-body':      'var(--color-text-body)',
        'text-muted':     'var(--color-text-muted)',
        'text-disabled':  'var(--color-text-disabled)',
        'blue-primary':   'var(--color-blue-primary)',
        'blue-hover':     'var(--color-blue-hover)',
        'status-pending':  'var(--color-pending)',
        'status-running':  'var(--color-running)',
        'status-partial':  'var(--color-partial)',
        'status-raw':      'var(--color-raw)',
        'status-done':     'var(--color-done)',
        'status-error':    'var(--color-error)',
        'status-conflict': 'var(--color-conflict)',
        'status-ai':       'var(--color-ai)',
      },
      boxShadow: {
        'glow-sm': 'var(--glow-sm)',
        'glow-md': 'var(--glow-md)',
        'glow-lg': 'var(--glow-lg)',
      },
    },
  },
  plugins: [],
}
export default config
```

### Visual design system — class usage reference

| Class | Use on |
|---|---|
| `.glass` | Standard cards, panels, sidebar sections |
| `.glass-blue` | Selected item in a list, active/focused card |
| `.glass-heavy` | Dialogs, drawers, modals, LogDrawer |
| `.glass-glow` | Gate bar, commit bar, high-emphasis headers |
| `.glass-card` | List rows — phone rows, video rows, staging cards (GPU-safe) |
| `.glow-sm/md/lg` | Standalone glow on buttons or badges (not cards) |
| `.border-sweep` | Any card/element actively running a pipeline operation |
| `.border-sweep-slow` | Jarvis shell header while a session is open |
| `.status-pulse` | The running (blue) StatusDot only |
| `.panel-scroll` | Any scrollable side panel or inner container |
| `.evidence-highlight` | Text spans in the source file viewer (Phase 10) |

### Step 0.6 — Geist font setup

In `src/app/layout.tsx`:

```typescript
import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import './globals.css'

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>{children}</body>
    </html>
  )
}
```

### Step 0.7 — Scaffold empty admin route group

Create empty placeholder pages so navigation works from Phase 1 onward:

```
src/app/(admin)/admin/page.tsx                       ← redirects to /admin/scraper
src/app/(admin)/admin/scraper/page.tsx               ← placeholder
src/app/(admin)/admin/youtube/page.tsx               ← placeholder
src/app/(admin)/admin/extraction/page.tsx            ← placeholder
src/app/(admin)/admin/normalizer/page.tsx            ← placeholder
src/app/(admin)/admin/enrichment/page.tsx            ← placeholder
src/app/(admin)/admin/jarvis/page.tsx                ← placeholder
src/app/(admin)/admin/jarvis/[final_id]/page.tsx     ← placeholder
src/app/(admin)/admin/products/page.tsx              ← placeholder
```

Each placeholder returns a heading like `<h1>Scraper page — not yet built</h1>`.

`/admin/page.tsx` does `redirect('/admin/scraper')` from `next/navigation`.

The `(admin)/layout.tsx` for now just renders `{children}` — the real shell comes in Phase 1.

### Verification

1. `pnpm dev` starts on port 3000 with no errors.
2. Navigate to `http://localhost:3000/admin` — redirects to `/admin/scraper` and shows the placeholder.
3. Navigate to every other `/admin/*` route — each shows its placeholder.
4. Confirm `pnpm tsc --noEmit` passes with zero TypeScript errors.

---

## Phase 1 — Foundation: API Client, Stores, Layout, Shared Components

**Goal:** Build the entire foundation layer — API client (with auth middleware and log emission), Zustand stores, admin shell layout with navbar and log drawer, plus all shared components used across every page.

This is the single most important phase. Quality here determines the rest.

### Step 1.1 — API client

Create `src/lib/adminApi.ts`. This is the only place in the codebase that calls `fetch()`. Everything else uses this module.

```typescript
import { useLogStore } from '@/store/logStore'

const BASE_URL = process.env.NEXT_PUBLIC_ADMIN_API_URL!
const API_KEY  = process.env.NEXT_PUBLIC_ADMIN_API_KEY!

interface AdminApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  body?: unknown
  query?: Record<string, string | number | boolean | undefined>
}

export class AdminApiError extends Error {
  constructor(public status: number, public detail: unknown, public path: string) {
    super(`AdminApi ${status} on ${path}`)
  }
}

export async function adminApi<T = unknown>(path: string, opts: AdminApiOptions = {}): Promise<T> {
  const { method = 'GET', body, query } = opts

  // Build URL with query params
  let url = `${BASE_URL}${path}`
  if (query) {
    const qs = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&')
    if (qs) url += `?${qs}`
  }

  // Build headers
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (path.startsWith('/approval/')) {
    headers['X-API-Key']    = API_KEY
    headers['X-Admin-User'] = 'admin'
  }

  const startedAt = Date.now()
  const logId = useLogStore.getState().pushPending({ method, path: url.replace(BASE_URL, '') })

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

    useLogStore.getState().resolvePending(logId, { status: res.status, durationMs: duration })

    if (!res.ok) throw new AdminApiError(res.status, payload, path)
    return payload as T
  } catch (err) {
    if (err instanceof AdminApiError) throw err
    useLogStore.getState().resolvePending(logId, { status: 0, durationMs: Date.now() - startedAt })
    throw err
  }
}
```

### Step 1.2 — Zustand stores

Create `src/store/adminStore.ts`:

```typescript
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface AdminStore {
  selectedBrand:       string | null
  selectedModel:       string | null
  urlRegistryId:       number | null
  extractionOutputId:  number | null  // from Run A response (used by Normalizer)
  normalizedId:        number | null  // from /extraction/normalise response (used by validate-pre-ui)
  finalId:             number | null  // from promote-normalized or resolve-conflicts
  enrichmentRunId:     number | null  // from /extraction/enrich response (used by resolve-conflicts)

  setPhone:              (brand: string, model: string, urlRegistryId: number) => void
  setExtractionOutputId: (id: number) => void
  setNormalizedId:       (id: number) => void
  setFinalId:            (id: number) => void
  setEnrichmentRunId:    (id: number) => void
  clear:                 () => void
}

export const useAdminStore = create<AdminStore>()(
  persist(
    (set) => ({
      selectedBrand:      null,
      selectedModel:      null,
      urlRegistryId:      null,
      extractionOutputId: null,
      normalizedId:       null,
      finalId:            null,
      enrichmentRunId:    null,

      setPhone: (brand, model, urlRegistryId) => set({
        selectedBrand: brand,
        selectedModel: model,
        urlRegistryId,
        // Reset downstream IDs when phone changes
        extractionOutputId: null,
        normalizedId: null,
        finalId: null,
        enrichmentRunId: null,
      }),
      setExtractionOutputId: (id) => set({ extractionOutputId: id }),
      setNormalizedId:       (id) => set({ normalizedId: id }),
      setFinalId:            (id) => set({ finalId: id }),
      setEnrichmentRunId:    (id) => set({ enrichmentRunId: id }),
      clear: () => set({
        selectedBrand: null, selectedModel: null, urlRegistryId: null,
        extractionOutputId: null, normalizedId: null, finalId: null, enrichmentRunId: null,
      }),
    }),
    { name: 'admin-store' }
  )
)
```

Create `src/store/logStore.ts`:

```typescript
import { create } from 'zustand'

export interface LogEntry {
  id:       string
  method:   string
  path:     string
  status:   number | null   // null while in-flight
  startedAt: number
  durationMs: number | null
}

interface LogStore {
  entries: LogEntry[]
  open:    boolean
  toggleOpen: () => void
  pushPending: (e: { method: string; path: string }) => string
  resolvePending: (id: string, e: { status: number; durationMs: number }) => void
  clear: () => void
}

export const useLogStore = create<LogStore>((set) => ({
  entries: [],
  open: false,
  toggleOpen: () => set((s) => ({ open: !s.open })),
  pushPending: (e) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    set((s) => ({
      entries: [{ id, method: e.method, path: e.path, status: null, startedAt: Date.now(), durationMs: null }, ...s.entries].slice(0, 50),
    }))
    return id
  },
  resolvePending: (id, e) => set((s) => ({
    entries: s.entries.map((entry) => entry.id === id ? { ...entry, status: e.status, durationMs: e.durationMs } : entry),
  })),
  clear: () => set({ entries: [] }),
}))
```

### Step 1.3 — Admin shell layout

`src/app/(admin)/layout.tsx`:

```typescript
import { AdminNavbar } from '@/components/admin/shared/AdminNavbar'
import { LogDrawer } from '@/components/admin/shared/LogDrawer'
import { QueryProvider } from '@/components/admin/shared/QueryProvider'

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <QueryProvider>
      <div className="min-h-screen bg-bg-base">
        <AdminNavbar />
        <LogDrawer />
        <main className="px-6 py-6">{children}</main>
      </div>
    </QueryProvider>
  )
}
```

Create `src/components/admin/shared/QueryProvider.tsx` — wraps `QueryClientProvider` from TanStack Query.

### Step 1.4 — AdminNavbar

`src/components/admin/shared/AdminNavbar.tsx` — implements the navbar spec from Section 3 of the proposal. Includes the DB health dot that polls `GET /admin/health/db` every 60 seconds (use TanStack Query with `refetchInterval: 60000`), the page links (Scraper / YouTube / Extraction / Normalizer / Enrichment / Jarvis / Products), the active page underline, and the Logs button with pulsing count badge.

The DB health dot is a `StatusDot` (built next) that turns green on success, red on error, blue (pulsing) while in-flight.

### Step 1.5 — Shared components

Build each of these in `src/components/admin/shared/`. Match the spec in Section 18 of the proposal.

**`StatusDot.tsx`** — Accepts a `color` prop matching the Tailwind status classes (`pending` / `running` / `partial` / `raw` / `done` / `error` / `conflict` / `ai`). When color is `running`, applies the `status-pulse` class.

**`StatusBadge.tsx`** — Wraps `StatusDot` with a label. Used in tables and lists.

**`PhoneSelector.tsx`** — Two cascading dropdowns (Brand → Model). Brand list from `GET /admin/brands`. Model list from `GET /admin/models?brand=...`. On model selection, calls `setPhone(brand, model, urlRegistryId)` on the admin store. The models endpoint returns rows including `url_registry_id` (or equivalent — read the response shape from the actual endpoint when you implement). Used on Extraction, Normalizer, Enrichment, YouTube pages.

**`LogDrawer.tsx`** — Slides down from below the navbar when `useLogStore().open` is true. Renders entries as rows: `timestamp · method · path · status · duration`. Color rule: status 200–299 green, 400–499 amber, 500+ red, null (in-flight) blue pulsing.

**`RunStatusPoller.tsx`** — A hook, not a component. Signature: `useRunStatusPoller(runId: string | null, onComplete: (result: unknown) => void)`. Polls `GET /extraction/run-status/{run_id}` every 1500ms via TanStack Query. Stops on terminal status (`completed`, `failed`, `partial`). Calls `onComplete` once.

**`ConfirmActionButton.tsx`** — A button that, on first click, swaps its label to "Click again to confirm" (with amber border) and only fires the action on the second click. Reverts to original after 3 seconds without confirmation. Used on destructive triggers throughout.

**`Toast.tsx`** + **`useToast` hook** — Minimal toast system. Top-right corner. Three variants: success (green), warning (amber), error (red). Auto-dismiss after 4 seconds. Used everywhere for non-blocking confirmations.

### Verification

1. Navigate to `http://localhost:3000/admin/scraper` — see the navbar with all page links, DB health dot turns green within 1 second.
2. Click the Logs button — drawer slides down showing the `GET /admin/health/db` call(s) so far.
3. Click each navbar link — page underline moves, URL changes, no errors in browser console.
4. Open the React DevTools Components tab — `useAdminStore` is visible, currently has all nulls.
5. Verify `localStorage` has an `admin-store` key (Zustand persist working).
6. With the backend stopped, the DB dot turns red and the Logs drawer shows the failed call. Restart the backend — dot turns green again on the next poll.

---

## Phase 2 — Page 1: Scraper

**Goal:** Build the Scraper page following Section 5 of the proposal.

### Endpoints used
- `GET /admin/brands`
- `GET /admin/models?brand=...`
- `GET /admin/sites?brand=...&model=...`
- `POST /admin/scrape`

### Files to create
- `src/app/(admin)/admin/scraper/page.tsx` — top-level page, three columns
- `src/components/admin/scraper/BrandList.tsx`
- `src/components/admin/scraper/ModelList.tsx`
- `src/components/admin/scraper/SiteList.tsx`

### Implementation notes

- The Scraper page does NOT use the shared `PhoneSelector` — it has its own three-column UX showing all brands/models/sites with status dots, not dropdowns. This is a different interaction pattern.
- Each list uses TanStack Query for data fetching. Brand list mounts and fetches immediately. Model list fetches when a brand is selected. Site list fetches when a model is selected.
- Status dot colors follow the table in Section 5:
  - Models: 🔴 all `not_scraped` · 🟠 mix · 🟡 all `scraped_raw` · 🟢 all `stored_mainDB`
  - Sites: 🔴 `not_scraped` · 🔵 `currently_scraping` · 🟢 `scraped_raw` or `stored_mainDB`
- Trigger Scrape button is disabled until all three (brand + model + site) are selected.
- After triggering, show inline result below the button: `✅ Scrape completed · GSMArena · Galaxy S25 Ultra · exec: 142 · 2.3s` (success) or `❌ Failed · {detail}` (failure).
- Re-scraping a `stored_mainDB` site: show an amber warning note above the trigger button, but the button still works.
- After a successful scrape, refetch the site list to update the status dot.

### Verification
1. Select Samsung → Galaxy S25 Ultra → GSMArena → click Trigger Scrape. Verify the request appears in the Logs drawer with status 200. Verify the inline result shows execution_id and duration. Verify the GSMArena dot updates from red → green (or stays in the right state).
2. With backend stopped, click Trigger Scrape — should show a clean error message, not crash.
3. Browser back/forward navigation preserves selected brand/model state (it doesn't need to — but state should not leak across pages).

---

## Phase 3 — Page 2: YouTube

**Goal:** Build the YouTube page following Section 6 of the proposal.

### Endpoints used
- `GET /admin/youtube/phones?brand=...`
- `GET /admin/youtube/videos?brand=...&model=...`
- `POST /admin/youtube/search`
- `POST /admin/youtube/fetch-transcript`
- `POST /admin/youtube/fetch-transcripts-for-model`
- `GET /admin/youtube/transcript/{video_registry_id}/srt`

### Files to create
- `src/app/(admin)/admin/youtube/page.tsx`
- `src/components/admin/youtube/VideoList.tsx`
- `src/components/admin/youtube/TranscriptPanel.tsx`

### Implementation notes

- Uses the shared `PhoneSelector` at top.
- Two sections below the selector: **SEARCH** (just a `[Search Videos]` button calling `POST /admin/youtube/search`) and **VIDEO LIST** (from `GET /admin/youtube/videos`).
- Below those, a **FETCH TRANSCRIPTS** section with a video dropdown and two buttons: `[Fetch Transcript]` (single) and `[Fetch All Transcripts]` (bulk).
- Clicking a video row in the VIDEO LIST syncs the dropdown in the FETCH section, and vice versa.
- `[Fetch All Transcripts]` calls `POST /admin/youtube/fetch-transcripts-for-model`. While running, video badges update in sequence as each completes — refetch the video list every 3 seconds while the bulk fetch is in-flight, stop when no videos are in `currently_fetching` state.
- Video badges: ⚫ `not_fetched` · 🟡 `currently_fetching` · 🟢 `fetched_raw` · 🔴 `failed`.
- For fetched videos, render an SRT link that calls `GET /admin/youtube/transcript/{id}/srt` and opens the signed URL in a new tab.

### Verification
1. Select a brand+model. The video list should populate from `/youtube/videos`.
2. Click `[Search Videos]`. Logs drawer shows the POST. Video list refetches.
3. Pick an unfetched video, click `[Fetch Transcript]`. Watch the badge cycle yellow → green. SRT link appears.
4. Click `[Fetch All Transcripts]`. Badges should update sequentially as each video completes.

---

## Phase 4 — Page 3: Extraction

**Goal:** Build the Extraction page following Section 7 of the proposal. This is the first page that introduces polling and the HTTP 422 validation-block pattern.

### Endpoints used
- `POST /extraction/run-a` · `POST /extraction/run-b` · `POST /extraction/run-all`
- `GET /extraction/run-status/{run_id}`
- `GET /extraction/recent-runs?url_registry_id=...`

### Files to create
- `src/app/(admin)/admin/extraction/page.tsx`
- `src/components/admin/extraction/RunTriggerPanel.tsx`
- `src/components/admin/extraction/RunHistoryTable.tsx`

### Implementation notes

- PhoneSelector at top. Below it, three buttons: `[Run A — Specs]` `[Run B — Experiences]` `[Run All]`.
- Each run POST returns either:
  - **HTTP 200** with `{ success: true, run_id, output_id, ... }` → start polling via `useRunStatusPoller(runId, onComplete)`. Show 🔵 `Run A running · run_id: abc-123` while polling.
  - **HTTP 422** with `{ blocking_reasons: [...], warnings: [...] }` → run never started, no polling. Show blockers in red, warnings in amber.
- The API client's `AdminApiError` carries the response body in `err.detail`. The component reads `err.detail.blocking_reasons` and `err.detail.warnings` on 422.
- On Run A completion (terminal status from poller), extract `output_id` from the response and call `setExtractionOutputId(output_id)`. **This is the critical step that enables Phase 5.**
- Recent Runs table at bottom, populated from `GET /extraction/recent-runs?url_registry_id=...`. Columns: run type · status · started_at · summary stats · duration. Refetches when a phone is selected and after every new run completes.
- Run All triggers A + B in parallel (the backend handles this). Polling uses the returned `run_id` — same polling logic, single subscription.
- Run buttons disable while a run is in-flight. Re-enable on terminal status.

### Verification
1. Select a phone. Run A. Observe the running indicator, then the success message with field count + duration. Check the store via React DevTools — `extractionOutputId` should now be populated.
2. Try Run A on a phone with no scraped data → expect HTTP 422 with `blocking_reasons` rendered in red.
3. Recent Runs table updates after each completion.
4. Stop the backend mid-run → poller should fail gracefully, surface the error, re-enable the run button.

---

## Phase 5 — Page 4: Normalizer

**Goal:** Build the Normalizer page following Section 8 of the proposal, including the hybrid `output_id` selector.

### Endpoints used
- `POST /extraction/normalise`
- `POST /extraction/cache/refresh`
- `GET /extraction/recent-runs?url_registry_id=...` (for the output_id dropdown)

### Files to create
- `src/app/(admin)/admin/normalizer/page.tsx`
- `src/components/admin/normalizer/CacheBar.tsx`
- `src/components/admin/normalizer/OutputSelector.tsx`
- `src/components/admin/normalizer/StagedValuesList.tsx`

### Implementation notes

**Cache Bar** at top, always visible. Shows last-built time + row count. `[Refresh Cache]` button calls `POST /extraction/cache/refresh`. When cache is stale (backend will return a stale flag in response — verify with the actual endpoint), show amber warning: "New lookup values seeded — refresh before normalising". If cache is stale and admin clicks Run Normaliser, show a blocking modal that requires refresh first.

**Output Selector (the hybrid pattern):**

```
Output to normalise:  [Run A #142 (latest, 2 min ago) ▾]
```

- On phone selection, fetch `GET /extraction/recent-runs?url_registry_id=...`.
- Filter to successful Run A runs only.
- Default-select the most recent one. Auto-call `setExtractionOutputId(id)` on the admin store.
- The dropdown allows the admin to pick an older Run A output. On change, update the store.
- If `extractionOutputId` is already set in the store from the Extraction page (admin just came from there), pre-select it.
- If no successful Run A runs exist for this phone, show a disabled state: "No Run A output available — run Run A first."

**Run Normaliser button** — calls `POST /extraction/normalise` with `{ output_id: extractionOutputId }`. On success, the response includes `normalized_id`. Immediately call `setNormalizedId(normalizedId)`.

**Result display** — three-stat block (Resolved / Staged / Null counts) + a list of staged values with their target lookup tables (read-only, just for visibility — actual resolution happens in Jarvis).

The "no cache refresh and no re-normalisation needed after staging resolution" note from Section 8 is a UX assurance — there's no button or action here for it.

### Verification
1. From the Extraction page, after running Run A, navigate to Normalizer. The output dropdown should auto-select that Run A's output_id.
2. Click `[Run Normaliser]`. On success, the three stats appear. Check the store — `normalizedId` should be populated.
3. Manually switch the dropdown to an older Run A output — store updates.
4. Pick a fresh phone with no Run A runs — selector shows disabled state.

---

## Phase 6 — Page 5: Enrichment

**Goal:** Build the Enrichment page following Section 9 of the proposal. Two-column layout with skip path and full path. Both paths end at `POST /extraction/validate-pre-ui` before navigating to Jarvis.

### Endpoints used
- `POST /extraction/promote-normalized` (skip path)
- `POST /extraction/gaps` (full path)
- `POST /extraction/enrich` (full path)
- `POST /extraction/resolve-conflicts` (full path)
- `POST /extraction/validate-pre-ui` (both paths)
- `GET /extraction/validation-status-pre-ui/{final_id}` (optional, for refresh)

### Files to create
- `src/app/(admin)/admin/enrichment/page.tsx`
- `src/components/admin/enrichment/SkipPanel.tsx`
- `src/components/admin/enrichment/GapAnalysisPanel.tsx`
- `src/components/admin/enrichment/EnrichmentPanel.tsx`
- `src/components/admin/enrichment/ConflictResolutionPanel.tsx`
- `src/components/admin/enrichment/ValidatePreUIPanel.tsx` (shared between both paths)

### Implementation notes

**Two-column layout.** Left column = Skip Enrichment (primary, 95% path). Right column = Full Enrichment (with 4 numbered steps).

**Skip path (left):**
1. `POST /extraction/promote-normalized` with `{ normalized_id }` → response includes `final_id`. Call `setFinalId(final_id)`.
2. `POST /extraction/validate-pre-ui` with `{ final_id, url_registry_id, normalized_id }` (all from the store).
3. On success (response.passed = true OR only warnings): navigate to `/admin/jarvis/{final_id}` via `router.push`.
4. On hard errors: show error list in red. Do not navigate. Admin can fix upstream and retry.

**Full path (right):**
1. **Gap Analysis** — `POST /extraction/gaps` with `{ normalized_id }`. Show the gap field list grouped by category (filled / staged / null). Unlocks Step 2.
2. **Enrichment** — `POST /extraction/enrich` with `{ normalized_id, brand: selectedBrand, model: selectedModel }`. Response includes `enrichment_run_id`. Call `setEnrichmentRunId(id)`. Unlocks Step 3.
3. **Conflict Resolution** — `POST /extraction/resolve-conflicts` with `{ normalized_id, enrichment_run_id }`. Response includes `final_id`. Call `setFinalId(final_id)`. Unlocks Step 4.
4. **Pre-UI Validation** — same `validate-pre-ui` call as the skip path. Unlocks Step 5 ("Open in Jarvis") which is a button that navigates.

Each step shows a status dot: pending (gray) → running (blue pulse) → done (green) → error (red).

**Hard errors block navigation.** Warnings are shown in amber but the `[Open in Jarvis]` button stays enabled.

### Verification
1. From Normalizer with `normalized_id` set, navigate to Enrichment. Both panels are visible.
2. Click `[Open in Jarvis]` on the Skip path. Watch the two API calls (promote → validate-pre-ui) in the Logs drawer. On success, URL changes to `/admin/jarvis/{final_id}`.
3. On the Full path, run each step in sequence. Verify each unlocks the next.
4. Try the Full path on a phone with no enrichable gaps → `gaps` should return an empty list, but enrich/resolve-conflicts should still work.
5. If validate-pre-ui returns hard errors, navigation should be blocked.

---

## Phase 7 — Jarvis Queue

**Goal:** Build the Jarvis phone queue at `/admin/jarvis` following Section 10 of the proposal. This is the first page that uses the `X-API-Key` header.

### Endpoints used
- `GET /approval/phones` (auth required)

### Files to create
- `src/app/(admin)/admin/jarvis/page.tsx`
- `src/components/admin/jarvis/JarvisPhoneQueue.tsx`

### Implementation notes

- Filter bar at top: `[All ▾]` `[Ready ▾]` `[Search...]` — read-only filters applied client-side over the full list (or pass query params if the endpoint supports it; check the actual endpoint behavior).
- Each row shows: phone name, ready badge, and 5 gate pills (spec / experience / conflicts / staged / commit).
- Pill colors: green ✅ for cleared, red ❌ for not cleared, amber ⚠ with count for staged > 0.
- Clicking a row navigates to `/admin/jarvis/{final_id}`.
- **This is the first page where auth fires.** If the X-API-Key is wrong or missing, every row gets a 401. The API client will throw `AdminApiError(401, ...)` — catch it in the page component and show a top-level error: "Authentication failed — check NEXT_PUBLIC_ADMIN_API_KEY in .env.local."

### Verification
1. Navigate to `/admin/jarvis`. The X-API-Key header should appear in the Network tab on the `/approval/phones` request (DevTools → Network → Headers).
2. The queue lists phones with gate pills matching the backend's `gate_conditions`.
3. Temporarily set `NEXT_PUBLIC_ADMIN_API_KEY=wrong` in `.env.local` and restart the dev server — page should show the auth error message.
4. Click a row → navigates to `/admin/jarvis/{final_id}` (which is still a placeholder — Phase 8 builds the editor).

---

## Phase 8 — Jarvis Shell

**Goal:** Build the Jarvis editor shell at `/admin/jarvis/[final_id]` — the split-view layout, session lifecycle, gate bar (with dual data sources), and the on-mount evidence-table fetch. This is the foundation for Phases 9–13.

### Endpoints used
- `POST /approval/session/start` (on mount)
- `POST /approval/session/close` (on leave / commit)
- `GET /approval/phone/{final_id}` (for gate condition pills, refetched after every action)
- `GET /approval/validate-pre-commit/{final_id}` (for pre-commit result line)
- `GET /approval/evidence-table/{final_id}` (on mount, cached for the duration of the session)

### Files to create
- `src/app/(admin)/admin/jarvis/[final_id]/page.tsx`
- `src/components/admin/jarvis/JarvisShell.tsx`
- `src/components/admin/jarvis/Splitter.tsx`
- `src/components/admin/jarvis/commit/GateBar.tsx`
- `src/components/admin/jarvis/useJarvisSession.ts` (custom hook for session lifecycle)
- `src/store/jarvisStore.ts` (component-scoped state via Zustand — `sessionId`, evidence map, refetch triggers)

### Implementation notes

**`jarvisStore` design.** Unlike `adminStore` which spans pages, `jarvisStore` is per-Jarvis-session. It should NOT persist to localStorage (use plain `create()`, not `persist`). Holds:
- `sessionId: string | null`
- `evidenceMap: Map<string, EvidenceEntry> | null` (keyed by `field_path`)
- `phonePackage: ApprovalPackage | null` (the response from `GET /approval/phone/{final_id}`)
- `preCommitResult: PreCommitResult | null` (from `GET /approval/validate-pre-commit/{final_id}`)
- Setters + a `refreshPhonePackage()` function that refetches and updates the store. Called after every mutation.

**Session lifecycle (`useJarvisSession`).** On mount:
1. `POST /approval/session/start` → store `session_id`.
2. `GET /approval/phone/{final_id}` → store phone package.
3. `GET /approval/evidence-table/{final_id}` → build `Map<field_path, evidence>` and store it.
4. `GET /approval/validate-pre-commit/{final_id}` → store pre-commit result (may be null on first visit).

On unmount / navigation away: `POST /approval/session/close`. Use `useEffect` cleanup + a `beforeunload` listener as a fallback.

**Split view (`Splitter.tsx`).** Pure controlled drag-to-resize divider. Minimum 180px on each side. Use mouse events; no library needed.

**Gate Bar (`GateBar.tsx`).** Two independent data sources, exactly as Section 11 specifies:

| Source | Renders |
|---|---|
| `phonePackage` (from `GET /approval/phone/{final_id}`) | The 5 gate condition pills: spec / experience / conflicts / staged / commit |
| `preCommitResult` (from `GET /approval/validate-pre-commit/{final_id}`) | The result line below the pills: `✓ passed · 2 warnings` |

Both update independently:
- Gate pills refresh on every mutation (call `refreshPhonePackage()` from any panel after a successful POST).
- Pre-commit result refreshes only on mount + after the admin clicks the `[Pre-commit validation]` button (Phase 13).

### Verification
1. Click a phone in the Jarvis queue → URL changes, shell loads.
2. Logs drawer shows the 4 mount calls (session/start, phone, evidence-table, validate-pre-commit). All 200.
3. Gate bar shows 5 pills + an empty/last-result line.
4. Splitter drags smoothly. Min widths respected.
5. Navigate away → Logs shows session/close fired.
6. With the wrong API key, session/start returns 401 → show auth error and stop loading the shell.

---

## Phase 9 — Jarvis Left Panel: JSON Editor

**Goal:** Build the left panel with Raw and Rendered views, including double-click edit, conflict resolution, click-to-highlight emission, and the spec approve button.

### Endpoints used
- `POST /approval/spec/override`
- `POST /approval/resolve-conflict`
- `POST /approval/spec/approve`

### Files to create
- `src/components/admin/jarvis/json/JsonRawView.tsx`
- `src/components/admin/jarvis/json/JsonRenderedView.tsx`
- `src/components/admin/jarvis/json/FieldRow.tsx`
- `src/components/admin/jarvis/json/ConflictRow.tsx`

### Implementation notes

**Raw view.** Syntax-highlighted, read-only JSON tree of `phonePackage.final_json`. Use a lightweight syntax highlighter — write one in 40 lines rather than pulling in a library. Keys blue, strings green, numbers amber, booleans purple, nulls red.

**Rendered view.** Grouped by section (display, performance, camera, battery, etc. — the top-level keys of `final_json`). Each field is a `FieldRow` with:

- Field label (left).
- Value (right). Doubles as the click target for highlight emission.
- Source dot: 🟣 purple if AI-enriched (check evidence map for `enriched: true`), 🟢 green if grounded, ⚫ gray otherwise.
- On hover: tooltip from the cached evidence map (no API call — Phase 8 already fetched the bulk evidence-table).
- On click: emit a `highlightRequest` event (use a simple event bus — `mitt` package or a single Zustand store field). Phase 10 + 11 right panels listen for this event and scroll/highlight.
- On double-click: replace the value with an inline `<input>`. On blur or Enter, POST to `/approval/spec/override` with `{ session_id, field_path, new_value, override_reason }`. The override_reason can default to `"admin manual override"`. On success: refetch phone package, show undo button on this row.
- Undo button: appears for 30 seconds after override, sends another `/spec/override` with the previous value.

**Conflict rows.** When a field has unresolved conflict (detected from the phone package — there should be a `conflicts` array or per-field flag), render two values side-by-side with amber highlight. Admin picks one → POST `/approval/resolve-conflict`. On success, refetch.

**Null fields.** Render in red/faded color. Double-click to fill, same as override flow.

**Spec Approve button.** Above the panel: `[Approve Spec ✓]`. Disabled until all conflicts cleared. Calls `POST /approval/spec/approve` with `{ session_id, final_id }`. On success, the `spec` gate pill turns green.

### Verification
1. JSON renders correctly in both views.
2. Hover over a field → tooltip shows evidence text + source.
3. Click a field → (Phase 10/11 not yet built, but check the event bus value updates).
4. Double-click a field, change value, blur → request fires, value updates, undo button appears.
5. Conflict rows visible for fields with conflicts. Resolve one → amber highlight clears.
6. Approve Spec button enabled only when no conflicts remain. Click → spec pill turns green.

---

## Phase 10 — Jarvis Right Panel: Scraped Files & Transcripts

**Goal:** Build the Scraped Files and Transcripts tabs in the right panel. **Note: `GET /approval/source-file/{type}/{id}` is currently a stub returning `content: null`.** Build the UI as fully spec'd, but render a placeholder when content is null.

### Endpoints used
- `GET /approval/source-file/{type}/{id}` (stub — see note above)

### Files to create
- `src/components/admin/jarvis/JarvisRightPanel.tsx` (the tab container — also wires up Staged tab from Phase 11 and Experiences tab from Phase 12)
- `src/components/admin/jarvis/sources/ScrapedFilesTab.tsx`
- `src/components/admin/jarvis/sources/TranscriptsTab.tsx`
- `src/components/admin/jarvis/sources/SourceFileViewer.tsx`
- `src/components/admin/jarvis/sources/TranscriptViewer.tsx`

### Implementation notes

**Tab container.** Tabs at top: `[Scraped Files]` `[Transcripts]` `[Staged (N)]` `[Experiences]`. The Staged badge shows `phonePackage.gate_conditions.pending_staging_values` and disappears at 0.

**Scraped Files tab.** Source chips at top (one per scrape source — read from `phonePackage.sources` or similar field). Click chip to switch. Inside: markdown rendered (use `react-markdown` if needed, but most content is plain — try without first). Toggle button top-right: `Markdown view ↔ Screenshots`.

**Stub handling.** When `source-file` returns `content: null`, render this placeholder inside the viewer:

```
┌─────────────────────────────────────────────────┐
│  ⚠ Backend stub: signed URL proxy not yet built │
│                                                  │
│  This endpoint currently returns no content.    │
│  See proposal Section 19 — P1 Jarvis blocker.   │
└─────────────────────────────────────────────────┘
```

**Click-to-highlight listener.** Subscribe to the `highlightRequest` event bus. When fired with `{ field_path }`:
1. Look up the evidence map for that field.
2. If `evidence.raw_id` matches the active source file, scroll to `char_start` and apply a yellow highlight from `char_start` to `char_end` (use `<mark>` tags inserted into the rendered markdown).
3. If `raw_id` doesn't match the active chip, switch chips first, then scroll/highlight.
4. If the source content is the stub placeholder, just highlight the source chip in the tab.

**Transcripts tab.** Same chip pattern, one chip per transcript channel. Toggle: `Transcript view ↔ Watch video`. Transcript view = SRT-style rendering. Video view = `<iframe>` with the stored `video_url`. Same click-to-highlight behavior using `raw_transcript_id` instead of `raw_id`.

### Verification
1. Scraped Files tab loads, shows source chips, content shows stub placeholder.
2. Transcripts tab loads, shows channel chips.
3. From the left panel, click a field with evidence in a scraped source → right panel auto-switches to that source chip (highlight non-functional due to stub — log a console message confirming the field_path + char_start/char_end values were received correctly).
4. Click a field with transcript evidence → right panel switches to Transcripts tab and correct chip.
5. Video view: iframe loads YouTube video.

---

## Phase 11 — Jarvis Right Panel: Staged Queue & Dynamic Wizard

**Goal:** Build the Staged tab — the most complex panel. Schema-driven wizard with three resolution paths (Insert new / Map to existing / Commit as null).

### Endpoints used
- `GET /approval/staging-queue?url_registry_id=...`
- `POST /approval/staging/resolve`
- `GET /admin/lookup/schema?table=...` ⚠ **not yet built — Phase 11 is blocked until this exists**
- `GET /admin/lookup/values?table=...&column=...` ⚠ **not yet built — must union committed rows + pending inserted_new staging rows**

### Files to create
- `src/components/admin/jarvis/staging/StagingQueueTab.tsx`
- `src/components/admin/jarvis/staging/StagingCard.tsx`
- `src/components/admin/jarvis/staging/DynamicWizard.tsx`
- `src/components/admin/jarvis/staging/LookupDropdown.tsx`
- `src/components/admin/jarvis/staging/CameraFeatureWizard.tsx` (special two-mode wizard, see Section 15)

### Implementation notes

**Before starting this phase, confirm with project owner that the two `/admin/lookup/*` endpoints are built.** If not, stop here and resume when they are.

**StagingQueueTab.** Fetches `GET /approval/staging-queue?url_registry_id=...`. Groups results by `target_lookup_table`. Each entry rendered as a `StagingCard` with the unresolved value and a `∨` to expand.

**DynamicWizard.** When a card expands:
1. Call `GET /admin/lookup/schema?table={target_lookup_table}` to get column definitions.
2. Render fields based on column type (text → input, boolean → toggle, CHECK enum → dropdown, FK → LookupDropdown, serial/timestamps → hidden).
3. Brand input is pre-filled from the staging entry and rendered read-only.
4. Footer has three buttons: `[Insert new]` `[Map to existing]` `[Commit as null]`.

**LookupDropdown.** Fetches `GET /admin/lookup/values?table=...&column=...`. Shows all existing values. Last option is always `+ Add new` — converts to inline text input with live prefix-match suggestions from the same fetched values. **The backend must include pending `inserted_new` staging rows in the response** — if not, surface a warning to the project owner (see proposal Section 18 implementation note).

**Camera feature wizard (special case).** For `lookup_camera_features` only, render the two-mode subcategory selector from Section 15 of the proposal:
- Mode 1 (default): top-down. Ontology Category → Subcategory → Canonical.
- Mode 2 (bypass): Canonical-first. Subcategory auto-fills read-only from the selected canonical's DB row. New canonical typed → subcategory unlocks with `⚠ Required — not in DB`.

Use a `<Tabs>` component or a simple toggle. The wizard switches its field layout based on the mode.

**Three resolution paths — exact request bodies from Section 15.**

Path 1 — Insert new:
```json
POST /approval/staging/resolve
{
  "staging_id": 142,
  "final_id": 88,
  "url_registry_id": 12,
  "resolution": "inserted_new",
  "resolved_lookup_id": null,
  "resolution_target_table": "mobile_specs.lookup_camera_features",
  "new_row_data": { ... wizard form values ... }
}
```

Path 2 — Map to existing:
```json
POST /approval/staging/resolve
{
  "staging_id": 142,
  "final_id": 88,
  "url_registry_id": 12,
  "resolution": "mapped_to_existing",
  "resolved_lookup_id": 7,
  "new_row_data": null
}
```

Path 3 — Commit as null:
```json
POST /approval/staging/resolve
{
  "staging_id": 142,
  "final_id": 88,
  "url_registry_id": 12,
  "resolution": "commit_as_null"
}
```

On success for all three: wizard collapses, card moves to resolved list with green pill, `pending_staging_values` decrements, `refreshPhonePackage()` fires so the gate bar updates. For Path 2 only, also expect `final_merged_json` to change in the left panel (re-fetch the phone package shows the new resolved FK).

### Verification
1. Open a phone with staging entries → Staged tab shows count badge.
2. Expand a card → wizard renders with correct fields for that lookup table.
3. Path 1: fill wizard, click Insert new → request fires, card collapses, badge decrements, gate pill stays unchanged (deferred — not back-propagated yet).
4. Path 2: click Map to existing, pick an existing canonical → request fires, badge decrements, left panel field updates with the resolved FK on next refetch.
5. Path 3: click Commit as null → request fires, badge decrements.
6. Camera feature wizard: switch between mode 1 and mode 2; auto-fill works correctly.
7. New canonical typed in Path 1, then immediately reopen another card for same table → the new canonical appears in the dropdown (this verifies the lookup/values endpoint unions pending staging rows).

---

## Phase 12 — Jarvis Right Panel: Experiences

**Goal:** Build the Experiences tab. This section was dropped from the v3.1 proposal but is required — all six experience endpoints exist on the backend.

### Endpoints used
- `GET /approval/experiences/{url_registry_id}` (list)
- `GET /approval/experience/{experience_id}` (refetch single after edit)
- `POST /approval/experience/edit`
- `POST /approval/experience/suppress`
- `POST /approval/experience/restore`
- `POST /approval/experiences/approve`

### Files to create
- `src/components/admin/jarvis/experiences/ExperiencesTab.tsx`
- `src/components/admin/jarvis/experiences/ExperienceCard.tsx`
- `src/components/admin/jarvis/experiences/ExperienceEditForm.tsx`

### Implementation notes

**Layout.** A scrollable list of experience cards, grouped by `category` (or whatever grouping field the API returns). Top of the panel: `[Approve All Experiences ✓]` button — disabled until all conflicts/issues are resolved.

**ExperienceCard.** Each card shows:
- Experience title / canonical
- Category
- Source channel + confidence score
- Suppressed pill (if `is_superseded` or `is_suppressed` is true) — visually faded
- Action buttons: `[Edit]` `[Suppress]` (or `[Restore]` if already suppressed)

**Edit flow.** Click `[Edit]` → expands inline form pre-populated from the experience. Save → `POST /approval/experience/edit` with `{ session_id, experience_id, ...changes }`. On success, refetch via `GET /approval/experience/{experience_id}` and update the card. Show success toast.

**Suppress/Restore.** Single-button toggle. POST `/approval/experience/suppress` (or restore). On success, update card and refetch list.

**Approve All.** Calls `POST /approval/experiences/approve` with `{ session_id, url_registry_id }`. On success, the `experience` gate pill turns green. Same warning pattern as Approve Spec.

### Verification
1. Experiences tab loads with cards grouped by category.
2. Edit an experience → form opens, save → card updates with new values.
3. Suppress an experience → card visually fades, button changes to Restore.
4. Restore → card un-fades, button changes back to Suppress.
5. Approve All button enabled when all non-suppressed entries have confidence ≥ 0.50 (or whatever the backend's quality gate is). Click → experience pill turns green.

---

## Phase 13 — Jarvis Bottom Bar: Pre-Commit & Commit

**Goal:** Build the bottom bar with pre-commit validation and the two-press commit flow.

### Endpoints used
- `POST /approval/validate-pre-commit`
- `GET /approval/validate-pre-commit/{final_id}` (already used by gate bar in Phase 8)
- `POST /approval/commit`

### Files to create
- `src/components/admin/jarvis/commit/CommitBar.tsx`
- `src/components/admin/jarvis/commit/PreCommitResultDisplay.tsx`
- `src/components/admin/jarvis/commit/CommitConfirmationModal.tsx`

### Implementation notes

**Bottom bar layout.** Fixed at bottom of Jarvis shell. Two buttons: `[Pre-commit validation]` `[⚡ Commit]`. Result text to the right.

**Pre-commit button.** Calls `POST /approval/validate-pre-commit` with `{ session_id, final_id }`. On success, updates `preCommitResult` in jarvisStore → gate bar's result line refreshes. Errors render in red, warnings in amber.

**Commit button.** Disabled until:
- `preCommitResult.passed === true`
- All 5 gate condition pills green (read from `phonePackage.gate_conditions`)

**Two-press flow.** First press → `POST /approval/commit` with `{ session_id, final_id, confirmed_new_values: false }`. Response:
- If `requires_confirmation: true` and `pending_deferred_inserts: [...]` → render a modal listing every lookup row that Step 2.5 will insert, with table + canonical + key fields. Modal has `[Cancel]` and `[Confirm Commit]` buttons.
- If no deferred inserts → commit fires immediately (no modal). Skip to success handler.

Second press (from modal) → same endpoint with `confirmed_new_values: true`. On success:
- Auto-close the session (the backend should do this, but verify by checking response).
- Show success state: `model_id`, `rows_inserted`, `tables_written`.
- Render `[View in Products →]` button that navigates to `/admin/products?model_id={id}` (Products page is Phase 14).

### Verification
1. Click Pre-commit validation → result line updates.
2. With pre-commit failed, Commit button is disabled.
3. Resolve all blockers → Commit enables.
4. Click Commit on a phone with no deferred inserts → fires immediately, success state shown.
5. Click Commit on a phone with deferred inserts → confirmation modal lists the inserts.
6. Confirm → commit fires, success state shown.
7. Verify session_close was called (or the backend auto-closed).

---

## Phase 14 — Page 7: Products (Stub)

**Goal:** Build the Products page UI as a stub since both backend endpoints are not yet built.

### Endpoints used (not yet built)
- `GET /admin/products?brand=&search=&page=&limit=` — backend not built
- `GET /admin/products/{model_id}` — backend not built

### Files to create
- `src/app/(admin)/admin/products/page.tsx`
- `src/components/admin/products/ProductSearchBar.tsx`
- `src/components/admin/products/ProductCard.tsx`
- `src/components/admin/products/ProductSpecView.tsx` (renders when `?model_id=` query param is present)

### Implementation notes

Render the full UI shell described in Section 17, but populate it with a placeholder state:

```
┌─────────────────────────────────────────────────────────────┐
│  ⚠ Products endpoints not yet built                          │
│                                                              │
│  GET /admin/products and GET /admin/products/{model_id}      │
│  are scheduled. See proposal Section 17 + 19.                │
└─────────────────────────────────────────────────────────────┘
```

Build the search bar, brand filter dropdown, and card layout exactly to spec — wire them to mock data temporarily so the layout is testable. When the endpoints land, swap mock data for real fetches and the UI should work without further changes.

### Verification
1. Navigate to `/admin/products` — stub message + UI shell visible.
2. Navigate to `/admin/products?model_id=7` (from a successful commit) — UI shows the spec view shell with the stub message.

---

## Phase 15 — Polish & End-to-End Testing

**Goal:** Run the full pipeline against a real phone, fix any rough edges, ship.

### Steps

1. **End-to-end test.** Pick one phone (e.g., Motorola Edge 50 Fusion if `url_registry_id=2026` is still active). Run the pipeline through the UI from Scraper → Commit. Note every friction point.
2. **Error states.** Force every error path manually:
   - Backend down (network error)
   - Wrong API key (401)
   - Rate limit (429) — hit `/extraction/run-a` 11 times in a minute
   - Validation blocked (422)
   - Empty/null phone package (corrupt data)
   - Concurrent edits (open same phone in two tabs, edit in both)
   Each must show a clean error message, not a crash.
3. **Logs drawer.** Verify every API call appears with correct status colors. No silent failures.
4. **Gate bar refresh correctness.** After every mutation, gate pills should reflect new state within 1 second.
5. **Session leak check.** Navigate around between Jarvis sessions for different phones. Verify `session/close` always fires before `session/start` for the next phone.
6. **Keyboard navigation.** Tab through all interactive elements on every page. No traps.
7. **Browser console.** Should be free of errors and warnings in a normal pipeline run.
8. **Build check.** `pnpm build` succeeds with no TypeScript errors. `pnpm tsc --noEmit` passes.

### Done criteria

- A clean end-to-end pipeline run on one real phone, from Scraper through Commit, with no crashes and no surprise errors.
- All gate conditions can be cleared via the UI.
- Build passes.

---

## Appendix A — Response Shape Assumptions

The roadmap assumes the following response shapes. If the actual backend returns different shapes, the consuming component needs adjustment. **Verify by hitting each endpoint via Swagger UI before relying on shape.**

| Endpoint | Expected key fields |
|---|---|
| `GET /admin/models` | `models: [{ model_name, url_registry_id, ... }]` |
| `POST /extraction/run-a` | `success, run_id, output_id, ...` |
| `POST /extraction/normalise` | `success, normalized_id, resolved_count, staged_count, null_count, staged_values: [...]` |
| `POST /extraction/promote-normalized` | `success, final_id, ...` |
| `POST /extraction/enrich` | `success, enrichment_run_id, ...` |
| `POST /extraction/resolve-conflicts` | `success, final_id, ...` |
| `GET /approval/phone/{final_id}` | `final_json, gate_conditions: { spec_human_approved, experience_human_approved, experience_entries_reviewed, has_unresolved_conflicts, pending_staging_values }, sources: [...], conflicts: [...]` |
| `GET /approval/evidence-table/{final_id}` | `entries: [{ field_path, source_type, source_label, evidence_text, char_start, char_end, raw_id, raw_transcript_id, grounded }]` |
| `POST /approval/session/start` | `session_id, final_id, admin_user` |
| `POST /approval/commit` | First call: `{ requires_confirmation: true, pending_deferred_inserts: [...] }`. Second call: `{ success: true, model_id, rows_inserted, tables_written }` |

---

## Appendix B — Auth Header Cheatsheet

Every call to a path starting with `/approval/` automatically gets two headers from the API client:

```
X-API-Key:    <NEXT_PUBLIC_ADMIN_API_KEY from .env.local>
X-Admin-User: admin
```

All other paths (`/admin/*`, `/extraction/*`) get no special headers, just `Content-Type: application/json`.

If you see a 401 on a non-approval path, it's a bug — flag it. If you see a 401 on an approval path, the env var is wrong or the backend's `ADMIN_API_KEY` was rotated.

---

## Appendix C — Known Backend Gaps Summary

| Endpoint | Status | Impact |
|---|---|---|
| `GET /admin/lookup/schema` | Not built | Phase 11 blocked |
| `GET /admin/lookup/values` | Not built; must union committed + pending staging rows | Phase 11 blocked |
| `GET /admin/products` | Not built | Phase 14 stub only |
| `GET /admin/products/{model_id}` | Not built | Phase 14 stub only |
| `GET /approval/source-file/{type}/{id}` | Stub returning `content: null` | Phase 10 renders placeholder |

Coordinate with the backend before Phase 11 and Phase 14. Phase 10 ships with the placeholder and is upgraded transparently when the stub is replaced.

---

*End of Document*

**Maintained by:** Project Owner
**Reference:** `admin_frontend_proposal.md` v3.1 for all UI specifications
