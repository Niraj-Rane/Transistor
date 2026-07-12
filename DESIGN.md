# DESIGN.md — Transistor user frontend

Visual system + working state for the **user frontend**. Originally the landing page (`Frontends/User_frontend/src/app/page.tsx`); the light `.lp-scene` language has since been rolled out to the whole user app.
Strategy lives in [PRODUCT.md](PRODUCT.md). To continue in a new chat: read this file + PRODUCT.md, then run `/impeccable polish` (or the next step in "Backlog" below).

## Scope & guardrails

- **The entire user frontend is now light, scoped under `.lp-scene`** (defined in `globals.css`). Migrated pages: landing (`/`), Find my Phone (`/find`), Browse/Search (`/browse`), Phone specs (`/phone/[modelId]`), Compare (`/compare`), and the demo comparison (`/compare-demo`). They wrap in `.lp-scene` and use `LandingNavbar` (the landing uses it plain; app pages pass `app`). The legacy dark `.store-scene` + `StoreNavbar` are **no longer used by any page** (kept in the tree only as dead code — safe to delete later).
- **Light-app helper classes** (under `.lp-scene` in `globals.css`): `.lp-surface` (off-white chat/panel), `.lp-panel-blue` (blue-wash card), `.lp-btn-blue` (sapphire button), `.lp-opt` (selectable option chip with `data-selected`). Plus the existing `.lp-card`, `.lp-chip`, `.lp-cta-*`.
- **`LandingNavbar` is path-aware** (`components/landing/LandingNavbar.tsx`): plain (landing) shows Search · Compare · Find my Phone (gold CTA). With `app`, it shows Home · Search · Compare · Find my Phone but **hides whichever link is the current page** (via `usePathname`) and drops the gold CTA on `/find`.
- Catalog lives at `src/app/browse/page.tsx`.
- **`My data schema.xlsx`** (in user's Downloads) is the spec catalog source. Layout: col A = field names (191 rows), each subsequent column = one phone (Samsung S25 Ultra = col 2, iPhone 17 Pro Max = col 4, etc.). `/compare-demo` data was generated from it into `src/lib/compareDemoData.ts`.
- **SECRET SAUCE — never expose the recommendation algorithm on this public page.** No pipeline steps, no vector/embedding/nearest-neighbour/rerank terms, no per-signal weights or formulas. Describe matching only in plain benefit language ("checks every phone against what you said matters", "same answers → same shortlist", "ranked by fit, not ads"). The data-depth section (the spec *catalog* depth) is fine to show — that's the selling point; the *ranking math* is not.
- Dev server runs on **port 3001** (`pnpm dev`). The user usually has it running. To screenshot without taking their port, a second launch config **`user-frontend-alt` (port 3010)** exists in `.claude/launch.json` — start it with the preview tool, screenshot, stop it. (Preview screenshots are occasionally stale; verify with `preview_eval` computed styles when in doubt.)

## Theme

Premium / trustworthy / luxury-professional, **mascot-led**, warm-but-not-clinical. Physical scene: a clean, well-lit showroom — confident, calm, gold-accented. Light off-white surface, deep-blue identity, gold as the rare luxury accent. Distinctive (custom 3D mascot, committed palette) — must never read as AI-template.

## Color — 60 / 30 / 10 (white / blue / gold)

All tokens defined in `src/app/globals.css` under `.lp-scene`.

- **60% soft off-white** (never pure #FFF): bg `--color-bg-base #F2F5FA`, surface `--lp-paper-2 #FAFBFE`.
- **30% blue** (trust): `--lp-blue-deep #13316E` (sapphire — **all buttons, the two bands, the closing**), `--lp-accent #1B4DD1` (royal — **links only now**), `--lp-glow #3BB3FF` (mascot edge-glow azure). Ink is navy `--lp-ink #16223C`.
- **10% gold** (luxury accent): `--lp-gold #C2A14A` (fills/marks, e.g. the nav "Find my Phone" button bg + chips), `--lp-gold-2 #D8BE6E` (gold on dark/navy), `--lp-gold-text #A87F1A` (**large** gold text on white — headline accent, step numerals), `--lp-gold-deep #74590F` (**small** gold text on white, AA-safe — formula weights, chip text, demo labels).

**Locked color rules** (from the critique pass):
- **gold = text emphasis** · **royal = links only** · **sapphire = surfaces/buttons/bands**.
- Gold-on-white contrast ceiling: bright `#C2A14A` is unreadable as text on white (~2.2:1) — only usable as a *fill* (the button). Hence the two gold-text tokens above. Don't put `--lp-gold` on white text.
- Body text `--color-text-body #3A465C`, muted `--color-text-muted #5E6A82` (both AA on the off-white).
- Ambient page auras (`.lp-scene::before`) = soft blue + gold radial washes. No saffron/orange anymore (the page started warm-saffron, then was re-themed to blue/gold).

## Typography (scoped under `.lp-scene`; dark app keeps Geist)

- Display: **Fraunces** (`--font-display`), via `.lp-serif` (500) / `.lp-serif-bold` (600). Headlines ~clamp up to 76px, tracking −0.02 to −0.03em.
- Body/UI: **Hanken Grotesk** (`--font-sans`). Loaded in `layout.tsx` via `next/font/google`.
- Note: Fraunces is on impeccable's reflex-reject list but is **kept deliberately** as committed identity (the user approved it). Small spec tags use sans, not mono (mono read too "futuristic").

## The mascot — "Qbit"

- Custom Blender cube (black body, azure glowing edges, two glowing eyes). GLB at `public/models/mascot.glb` (source `src/assets/models/Mascot.glb`).
- Rendered via `@google/model-viewer` in `components/landing/MascotViewer.tsx`: **static** (no auto-rotate, no drag), fixed 3/4 `camera-orbit="210deg 80deg 8.6m"`, plays only the eye-blink, reduced-motion pauses it. CSS float + azure/gold glow halo around it (`.lp-mascot-stage` / `.lp-glow-orb`).
- **GLB GOTCHA:** Blender exports the blink as **two separate per-eye clips**, so model-viewer (one clip at a time) only blinks one eye. Fix = merge them into one "Blink" clip with the persisted script:
  `node Frontends/User_frontend/scripts/merge-glb-anim.mjs Frontends/User_frontend/public/models/mascot.glb` (then copy to `src/assets/models/Mascot.glb`). **Re-run after every Blender re-export**, then hard-refresh (browsers cache GLBs by URL).

## Key files

- `src/app/page.tsx` — the whole landing page (sections inline).
- `src/app/find/page.tsx` — Find my Phone conversational funnel (chat → recommend → Q&A). Expandable result cards (first open, rest collapsed; chevron toggles, name is static, variant chips link to specs). Debug "Buyer profile" rail kept visible per user. Centered chat (mirror-spacer trick) flanked by results rail (left) + debug rail (right) at `xl`.
- `src/app/browse/page.tsx` — catalog + filter sidebar.
- `src/app/phone/[modelId]/page.tsx` — spec sheet; `Row` is a fixed `grid-cols-2` so key/value never cross center.
- `src/app/compare/page.tsx` — comparison table; empty state shows a 2-phone `ComparePreview` teaser linking to `/compare-demo`.
- `src/app/compare-demo/page.tsx` + `src/lib/compareDemoData.ts` — static S25 Ultra vs iPhone 17 Pro Max full-datasheet comparison (matching values muted, differences in ink).
- `src/components/landing/LandingNavbar.tsx` — path-aware nav (see Scope). `MascotViewer.tsx`, `primitives.tsx` (Reveal/MeterBar), `InterviewDemo.tsx`.
- `src/components/store/*` — shared app components, all reskinned light: `PhoneGridCard`, `Filters`, `PhoneSpecView`, `specPrimitives` (Section/Row/Divider), `CompareTray`, `ComparePicker`.
- `src/app/globals.css` — all `.lp-*` tokens + component classes.
- `src/app/layout.tsx` — fonts.

## Section order (page.tsx)

Hero → How it works (3 steps) → **Why trust it (sapphire band)** → Data depth (real S25 Ultra camera datasheet, from `My data schema.xlsx`) → **Made for India (sapphire band)** → See it run (InterviewDemo) → Voices (pull-quotes) → Lineup (logo carousel, left→right) → **Closing (sapphire band + mascot)** → Footer. (The old "Under the hood" pipeline section was removed — it exposed the algorithm.) Kicker (gold dot) appears on **only one** section ("How it works") by design — don't reintroduce it everywhere.

## Current status

- **Landing**: last `/impeccable critique` **32/40 (Good)**, snapshot in `.impeccable/critique/`. Body copy was bumped up one step site-wide on a later pass.
- **Find page**: `/impeccable critique` **30/40 (Good)**, snapshot in `.impeccable/critique/`. Detector clean after swapping the bouncing typing-dots for a `think-pulse` (scale/opacity, reduced-motion fallback) and adding card-stagger + question-card fade-in. Known open items the user **declined** for now: debug rail visible to end users (P1), top-match signalled by colour alone since `#1` was removed (P2), generic error copy, gold creeping past its 10% budget.
- The whole app migrated landing→light this session (find, browse, phone, compare, compare-demo). Typecheck is clean except one **pre-existing** `TS1252` (ES5 nested-function decl at `find/page.tsx` `selectInGroup`) that SWC compiles fine.

## Backlog (next steps)

1. **`/impeccable polish`** — landing: remove dead `.lp-cta-dark` CSS; InterviewDemo MeterBar labels still mono → sans; tidy spacing rhythm. App: cross-page price colour is inconsistent (gold hero on `/phone` vs ink on cards) — pick one role.
2. **`/impeccable adapt`** — mobile nav (Search/Compare hidden < `sm` on the landing variant); the find page's results/debug rails only show at `xl` (inline fallback below).
3. **a11y** (from find critique) — reduced-motion path for the chat typewriter; a text "Top match" label so rank isn't colour-only; verify focus rings on option buttons.
4. **Cleanup** — `.store-scene` + `StoreNavbar` are now dead code; delete once confirmed unused.
5. **Perf** — two `<model-viewer>` (WebGL) instances (hero + closing) can tax low-end mobile; consider lazy-mounting the closing one.
6. Re-run **`/impeccable critique`** on the migrated pages to track scores.
