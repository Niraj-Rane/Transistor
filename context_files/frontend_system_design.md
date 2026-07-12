# Frontend System Design Document
## AI-Powered Tech Product Recommendation Platform

**Document Version:** 1.0  
**Last Updated:** April 2026  
**Status:** MVP Planning Phase  
**Audience:** Developers, AI Coding Assistants (Claude Code, Cursor), Designers

---

## Table of Contents

1. [Introduction](#1-introduction)
2. [Product Overview](#2-product-overview)
3. [Prerequisites & Backend Integration](#3-prerequisites--backend-integration)
4. [Why Next.js Over React + Vite](#4-why-nextjs-over-react--vite)
5. [Tech Stack](#5-tech-stack)
6. [Design Language & Visual System](#6-design-language--visual-system)
7. [Brand Identity & The Cube Character](#7-brand-identity--the-cube-character)
8. [Tier System & Access Control](#8-tier-system--access-control)
9. [SEO Strategy & Data Architecture](#9-seo-strategy--data-architecture)
10. [Folder & Module Structure](#10-folder--module-structure)
11. [Routing Architecture](#11-routing-architecture)
12. [Global Components](#12-global-components)
13. [User-Side Pages (MVP)](#13-user-side-pages-mvp)
14. [User-Side Pages (Additional)](#14-user-side-pages-additional)
15. [Admin-Side Pages](#15-admin-side-pages)
16. [Color Coding System](#16-color-coding-system)
17. [Animation System](#17-animation-system)
18. [Welcome Intro Animation](#18-welcome-intro-animation)
19. [Signup Page Character Animations](#19-signup-page-character-animations)
20. [Floating AI Assistant Widget](#20-floating-ai-assistant-widget)
21. [MVP Features vs Additional Features](#21-mvp-features-vs-additional-features)
22. [Performance & Optimization](#22-performance--optimization)
23. [Build & Deployment Notes](#23-build--deployment-notes)

---

## 1. Introduction

This document serves as the **canonical reference** for the frontend development of an AI-powered tech product recommendation platform. It is intended to be read by human developers and used as a system prompt / context document for AI coding assistants (Claude Code, Cursor, GitHub Copilot) to understand the full scope, design decisions, and implementation expectations.

### Purpose of This Document

- Define the complete visual and technical design system
- Provide an unambiguous reference for every page, component, and feature
- Establish the brand identity and character system
- Document the access tier architecture for frontend gating
- Serve as the single source of truth when making implementation decisions

### Product Philosophy

This platform sits at the intersection of **AI intelligence** and **premium consumer experience**. It is not a spec-listing website (that is GSMArena). It is not a listicle blog (that is 91Mobiles). It is a **personalised AI decision engine** that helps users — from first-time buyers to tech enthusiasts — make the right purchase decision with confidence.

Every design decision must reinforce three qualities:
1. **Trust** — the user is about to spend ₹20,000–₹1,00,000. They need to feel safe.
2. **Intelligence** — the AI must feel capable and considered, not generic.
3. **Delight** — the experience must be memorable enough to return to and share.

---

## 2. Product Overview

### Core Value Proposition

> *"Tell us what you need. We find your perfect phone."*

The platform uses a combination of structured spec data, YouTube review transcripts converted to vector embeddings, and an LLM-powered recommendation engine to deliver hyper-personalised product recommendations.

### Key Differentiators vs Competitors

| Feature | GSMArena | 91Mobiles | Smartprix | This Platform |
|---|---|---|---|---|
| AI Recommendations | ❌ | ❌ | ❌ | ✅ Personalised |
| Real-life performance data | ❌ | ❌ | ❌ | ✅ YouTube → Vectors |
| Personalised chat flow | ❌ | ❌ | ❌ | ✅ Trivia-style quiz |
| Price history | ❌ | Partial | ✅ | ✅ |
| Premium UI | ❌ | ❌ | ❌ | ✅ Glassmorphic |
| Brand mascot | ❌ | ❌ | ❌ | ✅ The Cube |
| "Worth the upgrade?" | ❌ | ❌ | ❌ | ✅ |

### Target Audience

- **Primary:** Indian smartphone buyers aged 18–35, both tech-savvy and everyday consumers
- **Secondary:** Tech enthusiasts who research before buying
- **Geography:** India-first (₹ pricing, Indian carrier support, regional availability)

### Platform Scope (MVP)

MVP focuses exclusively on **smartphones**. Post-MVP will expand to laptops, tablets, headphones, TWS earbuds, and smartwatches.

---

## 3. Prerequisites & Backend Integration

### Backend Stack

| Component | Technology |
|---|---|
| Language | Python 3.11+ |
| Framework | FastAPI |
| Database | Supabase (PostgreSQL) |
| Vector DB | Supabase pgvector |
| Storage | Supabase Storage |
| LLM (Extraction) | Google Gemini |
| LLM (Recommendations) | Claude / GPT-4 |
| Scraping | Python + Playwright |
| Transcript Pipeline | YouTube Data API + custom cleaning |

### Key Backend API Groups

The frontend consumes two API routers:

**Admin Router (`/admin/...`)**
```
GET  /admin/health/db                          — DB connectivity check
GET  /admin/brands                             — All brands (for dropdowns)
GET  /admin/models?brand=                      — Models per brand + status colors
GET  /admin/sites?brand=&model=                — Sites per brand+model + badge colors
POST /admin/scrape                             — Trigger scrape pipeline
POST /admin/youtube/search                     — Trigger YouTube video search
GET  /admin/youtube/phones?brand=              — Phone list with YT search stats
GET  /admin/youtube/videos?brand=&model=       — Video list with status badges
POST /admin/youtube/fetch-transcript           — Trigger transcript pipeline
GET  /admin/youtube/transcript/{id}/srt        — Signed URL for SRT file
POST /admin/youtube/debug/score-video          — Debug: score a single video
```

**Extraction Router (`/extraction/...`)**
```
POST /extraction/validate                      — Pre-extraction validation
GET  /extraction/validation-status/{id}        — Latest validation record
POST /extraction/run-a                         — Trigger spec extraction (Run A)
POST /extraction/run-all                       — Trigger Run A + Run B parallel
POST /extraction/normalise                     — Normalise extracted specs
POST /extraction/cache/refresh                 — Rebuild in-memory lookup cache
POST /extraction/gaps                          — Gap analysis on normalised output
```

**User-Facing APIs (to be built)**
```
GET  /products/{slug}                          — Full product data (SSG-ready)
GET  /products/{slug}/specs/essential          — Guest-visible specs only
GET  /products/{slug}/specs/full               — Auth-gated full specs
GET  /products/compare?ids=                    — Multi-product comparison data
POST /chat/recommend                           — Streaming recommendation endpoint
POST /chat/assistant                           — Floating assistant endpoint
GET  /search?q=                               — Search products
GET  /prices/{slug}/history                    — Price history (launch/ATL/current)
```

### Frontend ↔ Backend Communication Rules

1. **Streaming responses** use native `fetch()` with `ReadableStream`, never Axios
2. **Authenticated requests** include JWT in `Authorization: Bearer <token>` header
3. **Guest requests** are unauthenticated — backend returns limited data
4. **Full spec requests** require auth — frontend calls `/specs/full` only after login check
5. **Admin routes** are protected — require admin role JWT

### Environment Variables Required

```env
NEXT_PUBLIC_API_URL=https://api.yourdomain.com
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=...
```

---

## 4. Why Next.js Over React + Vite

This is a deliberate architectural decision. Here is the complete rationale:

### SEO is Non-Negotiable for This Product

The business model depends on organic search traffic. Users search Google for:
- *"Samsung Galaxy S25 Ultra specs"* → land on `/product/samsung-galaxy-s25-ultra`
- *"iPhone 16 Pro Max vs S25 Ultra"* → land on `/compare/iphone-16-pro-max-vs-s25-ultra`
- *"best phone under 30000"* → land on `/phones/best-under-30000`

React + Vite is a **Single Page Application (SPA)**. Google's crawler must execute JavaScript to see content — unreliable, slow to index, poor for ranking. Next.js generates real HTML at build time.

### Rendering Strategy Per Page

| Page | Strategy | Reason |
|---|---|---|
| `/product/[slug]` | **SSG + ISR** | Generated at build, revalidated daily. Google indexes full HTML. |
| `/compare/[slug-vs-slug]` | **SSG** | Pre-generated for top 500 comparisons. Pure SEO pages. |
| `/phones/best-under-[price]` | **ISR** (weekly) | Content changes weekly. |
| `/chat` | **CSR** | Pure user interaction, no SEO needed. |
| `/compare` (dynamic) | **SSR** | User-selected comparison, needs fresh data. |
| `/search` | **SSR** | Dynamic query results. |
| `/` (landing) | **SSG** | Marketing page, rarely changes. |
| `/auth` | **CSR** | No SEO value, pure interaction. |
| Admin pages | **CSR** | Internal tool, no SEO. |

### Additional Next.js Advantages

- **App Router**: File-based routing with layouts, loading states, error boundaries built-in
- **API Routes**: Proxy sensitive operations (affiliate API calls, admin actions) without exposing keys
- **Image Optimisation**: `next/image` serves WebP, resizes automatically, lazy-loads — critical for product photography
- **Metadata API**: Dynamic OG images, structured data (JSON-LD) per product page
- **Middleware**: Auth checks, redirect logic, rate limiting at the edge
- **Font Optimisation**: `next/font` loads Geist and Inter with zero layout shift

### The Definitive Comparison

```
React + Vite            Next.js 14 (App Router)
─────────────────       ──────────────────────────
SPA only                SSG / SSR / ISR / CSR per route
Client-side render      Server-side render where needed
Manual routing          File-based routing (automatic)
No built-in SEO         SEO-first architecture
No image optim.         Built-in next/image
Manual code split       Automatic code splitting
No metadata API         Dynamic metadata + OG images
Separate API server     Built-in API routes
```

**Verdict:** For a product that lives or dies on Google organic traffic, Next.js is the only correct choice.

---

## 5. Tech Stack

### Core Framework

| Layer | Choice | Version |
|---|---|---|
| Framework | **Next.js** | 14+ (App Router) |
| Language | **TypeScript** | 5.x |
| Runtime | **Node.js** | 20+ |
| Package Manager | **pnpm** | (preferred for speed) |

### Styling

| Tool | Purpose |
|---|---|
| **Tailwind CSS v3** | Utility-first styling, zero runtime cost |
| **shadcn/ui** | Copy-paste component library (Radix primitives, accessible, dark mode built-in) |
| **CSS Custom Properties** | Design tokens (colors, spacing, glow values) |

### Animation & Character

| Tool | Purpose |
|---|---|
| **Rive** (`@rive-app/react-canvas`) | Cube character — interactive state machine, all animation states |
| **Framer Motion** | Page transitions, chat message entrances, intro sequence orchestration |
| **Spline** (`@splinetool/react-spline`) | 3D hero cube on landing page only (lazy loaded) |
| **GSAP** (optional) | Complex timeline animations if Framer Motion insufficient |

### State Management

| Tool | Purpose |
|---|---|
| **Zustand** | Global state — cube state, comparison cart, floating assistant toggle, user session |
| **React Query / TanStack Query** | Server state — product data, search results, price history |
| **React Context** | Page-aware context passed to floating assistant |

### Data Fetching

| Tool | Purpose |
|---|---|
| **Native fetch + ReadableStream** | Streaming AI responses (MUST use, not Axios) |
| **TanStack Query** | Non-streaming API calls with caching |
| **SWR** (alternative) | Alternative to TanStack Query |

### UI Components & Icons

| Tool | Purpose |
|---|---|
| **shadcn/ui** | Base components (dialogs, sheets, tooltips, tabs) |
| **Lucide React** | Icons (already bundled with shadcn) |
| **Recharts** | Price history charts |
| **react-markdown** | Render AI response markdown in chat |

### Fonts

| Font | Usage | Source |
|---|---|---|
| **Geist** | Headings, display text, product names | `next/font/google` or Vercel CDN |
| **Inter** | Body text, descriptions, labels | `next/font/google` |
| **Geist Mono** | Spec values, code, admin data | `next/font/google` |

### Design & Prototyping Tools

| Tool | Purpose |
|---|---|
| **Figma** | UI mockups, component design, design system |
| **Rive Editor** (browser) | Character animation, state machine authoring |
| **Spline** (browser) | 3D hero scene creation |
| **Google Stitch** | AI-assisted illustration generation (used for cube concept) |

### Development Tools

| Tool | Purpose |
|---|---|
| **Cursor** | AI-assisted code editing |
| **Claude Code** | AI code generation, component scaffolding |
| **ESLint + Prettier** | Code quality |
| **Husky** | Pre-commit hooks |

### Initial Setup Commands

```bash
# Create project
npx create-next-app@latest specai --typescript --tailwind --app --src-dir

cd specai

# Core dependencies
pnpm add @rive-app/react-canvas framer-motion zustand @tanstack/react-query
pnpm add @splinetool/react-spline recharts react-markdown
pnpm add @radix-ui/react-dialog @radix-ui/react-tooltip @radix-ui/react-tabs

# shadcn/ui init
npx shadcn@latest init

# Fonts
pnpm add geist

# Dev dependencies
pnpm add -D @types/node eslint prettier husky lint-staged
```

---

## 6. Design Language & Visual System

### Design Philosophy

The visual language sits at the intersection of four reference points:
- **Linear.app** — Sharp typography, dark surfaces, developer precision
- **Apple.com** — Cinematic scroll animations, premium product photography treatment
- **Vercel.com** — Electric glow on dark, layered surface hierarchy
- **Google AI Studio** — Clean, intelligent, tool-forward dark UI

The result is described as: **"Near-futuristic premium intelligence"** — not cyberpunk, not minimal flat, but a sophisticated dark glass environment that feels like a premium tool from 5 years in the future.

### Color Palette

```css
:root {
  /* Backgrounds — layered depth system */
  --color-bg-base:       #080A0F;   /* Page background — near black with blue undertone */
  --color-bg-surface:    #0D1117;   /* Cards, panels — GitHub dark feel */
  --color-bg-elevated:   #161B22;   /* Elevated surfaces, hover states */

  /* Borders */
  --color-border:        #1C2333;   /* Default dividers */
  --color-border-subtle: #0F1319;   /* Barely visible separators */
  --color-border-glow:   rgba(0, 102, 255, 0.2); /* Blue-tinted borders */

  /* Brand Blue — Electric */
  --color-blue-primary:  #0066FF;   /* Primary accent, CTAs, glows */
  --color-blue-hover:    #3385FF;   /* Hover state */
  --color-blue-muted:    #0044BB;   /* Pressed / active state */
  --color-blue-subtle:   rgba(0, 102, 255, 0.08); /* Very subtle fills */

  /* Typography */
  --color-text-primary:  #FFFFFF;   /* Headings */
  --color-text-body:     #CDD9E5;   /* Body text — not pure white */
  --color-text-muted:    #8B949E;   /* Labels, timestamps, secondary */
  --color-text-disabled: #484F58;   /* Disabled state */

  /* Semantic Colors */
  --color-success:       #2EA043;   /* Green — good match, in stock */
  --color-warning:       #D29922;   /* Amber — conflicts, alerts */
  --color-error:         #F85149;   /* Red — errors, conflicts */
  --color-info:          #388BFD;   /* Blue-lighter — info states */

  /* Glow System */
  --glow-sm:   0 0 8px  rgba(0, 102, 255, 0.25);
  --glow-md:   0 0 20px rgba(0, 102, 255, 0.30), 0 0 60px rgba(0, 102, 255, 0.10);
  --glow-lg:   0 0 40px rgba(0, 102, 255, 0.35), 0 0 80px rgba(0, 102, 255, 0.15);
  --glow-cube: 0 0 12px rgba(0, 170, 255, 0.60), 0 0 30px rgba(0, 102, 255, 0.30);
}

/* Light mode overrides */
[data-theme="light"] {
  --color-bg-base:       #F6F8FA;
  --color-bg-surface:    #FFFFFF;
  --color-bg-elevated:   #F0F4F8;
  --color-border:        #D0D7DE;
  --color-text-primary:  #1C2128;
  --color-text-body:     #3B4350;
  --color-text-muted:    #656D76;
  --color-blue-primary:  #0066FF;   /* Blue stays consistent */
}
```

### Glassmorphism System

Glassmorphism is the signature visual effect of this platform. It creates the "premium near-futuristic" feel. Used on cards, modals, chat bubbles, navigation, and the floating assistant.

**Rule:** Maximum 4–6 backdrop-filter elements visible simultaneously on mobile. Never on the root background.

```css
/* Base glass — product cards, standard panels */
.glass {
  background: rgba(255, 255, 255, 0.03);
  backdrop-filter: blur(20px) saturate(180%);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 16px;
}

/* Blue-tinted glass — selected cards, active states */
.glass-blue {
  background: rgba(0, 102, 255, 0.05);
  backdrop-filter: blur(24px) saturate(200%);
  border: 1px solid rgba(0, 102, 255, 0.20);
  box-shadow: 0 0 30px rgba(0, 102, 255, 0.08),
              inset 0 1px 0 rgba(255, 255, 255, 0.05);
}

/* Heavy frost — modals, bottom sheets */
.glass-heavy {
  background: rgba(8, 10, 15, 0.75);
  backdrop-filter: blur(40px) saturate(160%);
  border: 1px solid rgba(255, 255, 255, 0.06);
}

/* Glow-through — hero elements, CTA cards */
.glass-glow {
  background: rgba(0, 102, 255, 0.04);
  backdrop-filter: blur(32px);
  border: 1px solid rgba(0, 102, 255, 0.15);
  box-shadow: 0 0 60px  rgba(0, 102, 255, 0.12),
              0 0 120px rgba(0, 102, 255, 0.06),
              inset 0 1px 0 rgba(255, 255, 255, 0.08),
              inset 0 -1px 0 rgba(0, 102, 255, 0.10);
}

/* Performance-safe card (no backdrop-filter at rest) */
.glass-card {
  background: rgba(255, 255, 255, 0.02);
  border: 1px solid rgba(255, 255, 255, 0.06);
  transition: all 0.3s ease;
}
.glass-card:hover {
  background: rgba(0, 102, 255, 0.05);
  backdrop-filter: blur(20px);
  border-color: rgba(0, 102, 255, 0.20);
  box-shadow: var(--glow-sm);
  transform: translateY(-4px);
}
```

### Typography System

```css
/* Display — hero headlines */
.text-display {
  font-family: 'Geist', sans-serif;
  font-size: clamp(48px, 8vw, 80px);
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.0;
}

/* H1 — Section headings */
.text-h1 {
  font-family: 'Geist', sans-serif;
  font-size: clamp(32px, 5vw, 48px);
  font-weight: 600;
  letter-spacing: -0.02em;
}

/* H2 — Sub-sections */
.text-h2 {
  font-family: 'Geist', sans-serif;
  font-size: clamp(24px, 3vw, 32px);
  font-weight: 600;
  letter-spacing: -0.01em;
}

/* H3 — Card titles */
.text-h3 {
  font-family: 'Geist', sans-serif;
  font-size: 20px;
  font-weight: 600;
}

/* Body */
.text-body {
  font-family: 'Inter', sans-serif;
  font-size: 15px;
  line-height: 1.65;
  font-weight: 400;
}

/* Labels / Metadata */
.text-label {
  font-family: 'Inter', sans-serif;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

/* Spec values (admin + product pages) */
.text-mono {
  font-family: 'Geist Mono', monospace;
  font-size: 13px;
}
```

### UI Shape Language

Mixed: **sharp structure, rounded interactive elements**

```
Layout containers:     border-radius: 0 (sharp)
Section dividers:      hard lines, no radius
Cards:                 border-radius: 12px–16px
Buttons (primary):     border-radius: 8px
Buttons (pill/chips):  border-radius: 9999px
Input fields:          border-radius: 8px
Modals / sheets:       border-radius: 20px top
Avatar / cube:         no radius (it's a cube)
Badge indicators:      border-radius: 9999px
```

### Visual Reference Websites

| Site | What to absorb |
|---|---|
| linear.app | Grid background on hero, card hover states, sharp typography rhythm |
| vercel.com | Glow on CTA, dark surface layering system |
| code.google.com/s/results | Clean structured data presentation, search result design |
| ai.google.dev/aistudio | Dark tool UI, model/parameter panels, minimalist headers |
| perplexity.ai | Chat alongside source panel, source citation design |
| arc.net | Personality in utility tools, color use |
| apple.com/iphone | Product photography treatment, scroll-reveal animations |

---

## 7. Brand Identity & The Cube Character

### The Character Concept

The mascot is a **glowing cube** — dark matte body, electric blue glowing edges, two expressive rectangular eyes. It is simultaneously:
- The brand mascot
- The AI assistant avatar
- The floating widget personality
- The onboarding guide

The character has **no name in the document** — the product name and character name should be decided before launch. Placeholder: **"Byte"**.

### Character Visual Specifications

```
Shape:          Perfect cube, slightly beveled edges (5% bevel)
Body color:     #080A0F (matches background — feels like it's made of darkness)
Edge glow:      #00AAFF stroke, 2px, with feGaussianBlur filter
Eye color:      #0066FF fill, glowing (strength 4.0 emission equivalent)
Eye default:    Two tall rectangles, slightly rounded corners
Arms:           Two small stubby rounded cylinders, dark with subtle edge glow
Scale:          Floating assistant: 64×64px | Chat companion: 120×120px | Hero: 300×300px
```

### Eye Shape System (Emotion Language)

The cube communicates entirely through eye shape changes. The body never changes — only the eyes.

| State | Eye Shape | Description |
|---|---|---|
| **Idle / Alert** | `[ | ] [ | ]` | Tall rectangles, slow blink |
| **Happy / Found result** | `[  ][  ]` | Wide squares, slight bounce |
| **Relaxed / Chill** | `[—] [—]` | Horizontal dashes |
| **Surprised** | `[ O ][ O ]` | Large rounds |
| **Focused / Reading** | `[—][—]` | Narrowed dashes, leaning forward |
| **Sleeping / Loading** | `[~][~]` | Wavy closed |
| **Peeking** | `[/][/]` | One side open |
| **Embarrassed** | `[-][-]` | Small flat lines, slight tilt |

### Rive State Machine Architecture

The character is built in **Rive** (rive.app) as a single `.riv` file used everywhere.

```
STATE MACHINE: "CubeBrain"

BOOLEAN INPUTS:
  isThinking          → AI is processing
  isTyping            → User is typing in chat
  hasResult           → Recommendations found
  passwordVisible     → Show-password toggled ON
  coverEyes           → Password field focused (hidden)
  isIdle              → No interaction for 30+ seconds

NUMBER INPUTS:
  activeField         → 0=none, 1=name, 2=email, 3=password, 4=confirm
  cursorX             → 0.0–1.0 (normalised mouse X)
  cursorY             → 0.0–1.0 (normalised mouse Y)
  emotionIntensity    → 0.0–1.0 (blend strength)

TRIGGER INPUTS:
  celebrate           → One-shot: results found, signup success
  wave                → One-shot: first visit greeting
  error               → One-shot: something went wrong
  thumbsUp            → One-shot: user selected good option

ANIMATION STATES:
  Idle                → Float + blink + occasional fidget
  Thinking            → Eye spin/rotate, body pulse
  Typing              → Lean forward, eyes narrow
  HasResult           → Jump, eyes wide, bounce
  CoverEyes           → Arms raise to cover eyes
  TurnAway            → Full 180° rotation (password visible)
  PeekAndBonk         → One eye peeks, gets pushed back
  Celebrate           → Full joy explosion (one-shot → Idle)
  Wave                → Arm raises, waves 3x (one-shot → Idle)
  Error               → Fall, get up, shrug (one-shot → Idle)
  Sleeping            → Droopy eyes, slow float, zzz
  EyeTracking         → Eyes follow cursorX/cursorY (blends with all states)

PRIORITY 1 ANIMATIONS (Ship with MVP):
  ✅ Float idle
  ✅ Blink (random 3–6s)
  ✅ Think/spin eyes
  ✅ Wave
  ✅ Celebrate
  ✅ Eye tracking (cursor follow)
  ✅ Cover eyes (password hidden)
  ✅ Turn away (password visible)
  ✅ Lean forward (typing)

PRIORITY 2 ANIMATIONS (Post-MVP):
  ⬜ Phone fidget (holds tiny phone, scrolls)
  ⬜ Laptop mode (tiny laptop, typing)
  ⬜ Headphones (head bob, relaxed dashes)
  ⬜ Jogging (earphones, running in place)
  ⬜ Sleeping (deep idle, zzz bubbles)
  ⬜ Error/fall (tips over, gets back up)
  ⬜ Shrug animation
  ⬜ Night mode (tiny sleep cap, droopy)
  ⬜ Price drop slide-in (fast entrance with sale tag)
```

### CSS Glow Effect for Character

The glow effect that makes the 2D Rive character look like the 3D concept images:

```css
.cube-wrapper {
  position: relative;
  filter: drop-shadow(0 0 12px rgba(0, 170, 255, 0.60))
          drop-shadow(0 0 30px rgba(0, 102, 255, 0.30))
          drop-shadow(0 0 60px rgba(0, 102, 255, 0.15));
  animation: cube-float 3s ease-in-out infinite;
}

@keyframes cube-float {
  0%, 100% { transform: translateY(0px) rotate(-1deg); }
  50%       { transform: translateY(-8px) rotate(1deg); }
}
```

### React Integration

```typescript
// components/cube/CubeCharacter.tsx
import { useRive, useStateMachineInput } from '@rive-app/react-canvas'
import { useEffect } from 'react'
import { useCubeStore } from '@/store/cubeStore'

interface CubeCharacterProps {
  size?: number
  context?: 'chat' | 'product' | 'compare' | 'auth' | 'floating' | 'hero'
  activeField?: 'name' | 'email' | 'password' | 'confirm' | null
  passwordVisible?: boolean
}

export const CubeCharacter = ({ size = 120, context = 'floating', activeField = null, passwordVisible = false }: CubeCharacterProps) => {
  const { isThinking, isTyping, hasResult, celebrateTrigger } = useCubeStore()

  const { rive, RiveComponent } = useRive({
    src: '/cube.riv',
    stateMachines: 'CubeBrain',
    autoplay: true,
  })

  const inputThinking   = useStateMachineInput(rive, 'CubeBrain', 'isThinking')
  const inputTyping     = useStateMachineInput(rive, 'CubeBrain', 'isTyping')
  const inputPwdVisible = useStateMachineInput(rive, 'CubeBrain', 'passwordVisible')
  const inputCoverEyes  = useStateMachineInput(rive, 'CubeBrain', 'coverEyes')
  const inputField      = useStateMachineInput(rive, 'CubeBrain', 'activeField')
  const inputCursorX    = useStateMachineInput(rive, 'CubeBrain', 'cursorX')
  const inputCursorY    = useStateMachineInput(rive, 'CubeBrain', 'cursorY')
  const triggerCelebrate = useStateMachineInput(rive, 'CubeBrain', 'celebrate', true)
  const triggerWave      = useStateMachineInput(rive, 'CubeBrain', 'wave', true)

  useEffect(() => {
    if (inputThinking) inputThinking.value = isThinking
    if (inputTyping)   inputTyping.value   = isTyping
  }, [isThinking, isTyping])

  useEffect(() => {
    if (inputPwdVisible) inputPwdVisible.value = passwordVisible
    if (inputCoverEyes)  inputCoverEyes.value  = activeField === 'password' && !passwordVisible
  }, [passwordVisible, activeField])

  useEffect(() => {
    const map = { name: 1, email: 2, password: 3, confirm: 4 }
    if (inputField) inputField.value = activeField ? map[activeField] : 0
  }, [activeField])

  useEffect(() => {
    if (celebrateTrigger > 0 && triggerCelebrate) triggerCelebrate.fire()
  }, [celebrateTrigger])

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (inputCursorX) inputCursorX.value = e.clientX / window.innerWidth
      if (inputCursorY) inputCursorY.value = e.clientY / window.innerHeight
    }
    window.addEventListener('mousemove', handleMouseMove)
    return () => window.removeEventListener('mousemove', handleMouseMove)
  }, [inputCursorX, inputCursorY])

  return (
    <div className="cube-wrapper">
      <RiveComponent style={{ width: size, height: size }} aria-hidden="true" />
    </div>
  )
}
```

---

## 8. Tier System & Access Control

### Tier Architecture

The platform has five access levels: two free tiers (guest and registered) and three paid tiers.

| Feature | Guest (No Login) | Free (Signed Up) | Lite | Pro | Ultra |
|---|---|---|---|---|---|
| **Specs** | Essential only (6 of 47) | **Full detailed** | Full | Full | Full |
| **Comparison** | Unlimited | Unlimited | Unlimited | Unlimited | Unlimited |
| **AI Recommendation searches** | ❌ | 3/month | 5–6/week | 20–25/month | 50/month |
| **Floating widget assistant** | Very limited | Limited | Moderate | High | Highest |
| **Price tracker (view)** | ❌ | ❌ | ✅ | ✅ | ✅ |
| **Price drop alerts** | ❌ | ❌ | ❌ | 3 products | 10–15 products |
| **Family sharing** | ❌ | ❌ | ❌ | ❌ | +2 accounts |
| **Free Lite trial** | ❌ | **2 weeks on signup** | — | — | — |
| **Search credit rollover** | ❌ | ❌ | ❌ | ✅ (up to 1.5×) | ✅ (up to 1.5×) |
| **Weekly price** | — | — | ₹35 | — | — |
| **Monthly price** | — | Free | ₹100 | ₹249 | ₹749 |
| **Annual price** | — | Free | ₹799 | ₹1,999 | ₹5,999 |

### Signup Requirements

- Login via **mobile OTP** (primary) + email (secondary)
- Email alone cannot create an account — prevents duplicate accounts via email
- **Device fingerprinting** (fingerprintjs) detects multi-account abuse on same device
- Trial abuse: shadow-limit (silently reduce quality, don't show hard error)

### The Sign-Up Gate UX

When a guest user hits the spec wall, the UI shows a slide-up bottom sheet (not a page redirect):

> *"You're viewing 6 of 47 specs. Sign up free to unlock everything — including AI recommendations and price tracking."*

This communicates: what they're missing (quantified), that it's free, and previews premium features.

### Search Counter UI

Every user with a search limit sees a persistent counter:

```
"2 of 3 searches used this month"  →  [Upgrade to Lite]
```

Counter shown in the chat page header and account dropdown. Never surprise a user with a wall.

---

## 9. SEO Strategy & Data Architecture

### The Spec Gate SEO Solution

Guests see limited specs. The SEO requirement is that Google indexes full specs. These are not in conflict:

**Approach: Hybrid HTML + JSON-LD + Authenticated API**

```
SSG HTML (served to everyone including Google):
  → Essential specs in visible HTML
  → Full specs in <script type="application/ld+json"> (invisible to users, indexed by Google)
  → "Sign up to see full specs" gate UI element

Client-side fetch (after auth check):
  → API call: GET /products/{slug}/specs/full
  → Returns full spec JSON
  → React renders it into the DOM
  → Nothing to "unblur" — the data wasn't in the DOM
```

**Why this is safe:** CSS blur can be removed in DevTools. This approach never puts the full spec data in the HTML for guests. Google reads JSON-LD which is a `<script>` tag — users don't see it, Google does. This is explicitly permitted by Google's structured data guidelines.

### JSON-LD Structured Data Per Product Page

```json
{
  "@context": "https://schema.org",
  "@type": "Product",
  "name": "Samsung Galaxy S25 Ultra",
  "brand": { "@type": "Brand", "name": "Samsung" },
  "description": "...",
  "image": "...",
  "offers": {
    "@type": "Offer",
    "price": "129999",
    "priceCurrency": "INR",
    "availability": "https://schema.org/InStock"
  },
  "additionalProperty": [
    { "@type": "PropertyValue", "name": "Display", "value": "6.9-inch LTPO Dynamic AMOLED 2X" },
    { "@type": "PropertyValue", "name": "Processor", "value": "Snapdragon 8 Elite" },
    { "@type": "PropertyValue", "name": "Battery", "value": "5000 mAh" },
    { "@type": "PropertyValue", "name": "Charging", "value": "45W wired, PD 3.0" }
    // ... all specs
  ]
}
```

### Dynamic OG Images

Every product page generates a custom Open Graph image via `next/og` (ImageResponse API):

```typescript
// app/product/[slug]/opengraph-image.tsx
import { ImageResponse } from 'next/og'

export default async function OGImage({ params }) {
  const product = await getProduct(params.slug)
  return new ImageResponse(
    <div style={{ background: '#080A0F', display: 'flex', ... }}>
      <img src={product.imageUrl} />
      <div>{product.name}</div>
      <div>{product.price} | {product.processor}</div>
      <div style={{ color: '#0066FF' }}>YourBrand</div>
    </div>
  )
}
```

### High-Value SEO Pages

| Page Template | Example URL | Monthly Searches (India est.) |
|---|---|---|
| Product detail | `/product/samsung-galaxy-s25-ultra` | 50k–200k per model |
| Versus pages | `/compare/s25-ultra-vs-iphone-16-pro-max` | 20k–100k per pair |
| Best-under pages | `/phones/best-under-30000` | 100k+ |
| Brand listing | `/phones/samsung` | 50k+ |

---

## 10. Folder & Module Structure

```
specai/
├── public/
│   ├── cube.riv                    ← Rive character file (single file for all states)
│   ├── fonts/                      ← Local font fallbacks
│   └── images/
│       └── og-default.png          ← Default OG image
│
├── src/
│   ├── app/                        ← Next.js App Router
│   │   ├── layout.tsx              ← Root layout (fonts, providers, FloatingAssistant)
│   │   ├── globals.css             ← CSS variables, glass utilities, animations
│   │   │
│   │   ├── (marketing)/            ← Route group: no shared app shell
│   │   │   └── page.tsx            → / (Landing page)
│   │   │
│   │   ├── (auth)/                 ← Route group: minimal layout
│   │   │   ├── layout.tsx
│   │   │   └── auth/
│   │   │       └── page.tsx        → /auth (Login + Signup)
│   │   │
│   │   ├── (app)/                  ← Route group: full app shell (Navbar + Widget)
│   │   │   ├── layout.tsx          ← Navbar, FloatingAssistant, PageContextProvider
│   │   │   ├── chat/
│   │   │   │   └── page.tsx        → /chat
│   │   │   ├── product/
│   │   │   │   └── [slug]/
│   │   │   │       ├── page.tsx    → /product/samsung-galaxy-s25-ultra
│   │   │   │       └── opengraph-image.tsx
│   │   │   ├── compare/
│   │   │   │   └── page.tsx        → /compare (dynamic)
│   │   │   ├── search/
│   │   │   │   └── page.tsx        → /search?q=
│   │   │   ├── pricing/
│   │   │   │   └── page.tsx        → /pricing
│   │   │   └── account/
│   │   │       └── page.tsx        → /account
│   │   │
│   │   ├── (seo)/                  ← Route group: SEO-generated pages
│   │   │   ├── compare/
│   │   │   │   └── [slug]/
│   │   │   │       └── page.tsx    → /compare/s25-ultra-vs-iphone-16-pro-max
│   │   │   └── phones/
│   │   │       ├── [brand]/
│   │   │       │   └── page.tsx    → /phones/samsung
│   │   │       └── best-under-[price]/
│   │   │           └── page.tsx    → /phones/best-under-30000
│   │   │
│   │   ├── (admin)/                ← Route group: Admin, separate layout, auth-gated
│   │   │   ├── layout.tsx          ← Admin nav, no Cube widget
│   │   │   ├── admin/
│   │   │   │   ├── page.tsx        → /admin (Dashboard)
│   │   │   │   ├── scraper/
│   │   │   │   │   └── page.tsx    → /admin/scraper
│   │   │   │   ├── youtube/
│   │   │   │   │   └── page.tsx    → /admin/youtube
│   │   │   │   ├── validate/
│   │   │   │   │   └── [jobId]/
│   │   │   │   │       └── page.tsx → /admin/validate/[jobId]
│   │   │   │   └── products/
│   │   │   │       └── page.tsx    → /admin/products
│   │   │
│   │   ├── not-found.tsx           → 404 page
│   │   ├── error.tsx               → Error boundary page
│   │   └── loading.tsx             → Root loading state
│   │
│   ├── components/
│   │   ├── cube/
│   │   │   ├── CubeCharacter.tsx   ← Main Rive component
│   │   │   ├── CubeFloating.tsx    ← Floating assistant wrapper
│   │   │   ├── CubeSignup.tsx      ← Auth page multi-cube setup
│   │   │   ├── CubeIntro.tsx       ← Welcome intro sequence
│   │   │   └── useCubeState.ts     ← Hook: maps app state → Rive inputs
│   │   │
│   │   ├── chat/
│   │   │   ├── ChatWindow.tsx
│   │   │   ├── MessageList.tsx
│   │   │   ├── UserMessage.tsx
│   │   │   ├── AIMessage.tsx
│   │   │   ├── ChatInput.tsx
│   │   │   ├── TypingIndicator.tsx
│   │   │   ├── QuizOption.tsx      ← Button-option answer chips
│   │   │   └── RecommendationPanel.tsx
│   │   │
│   │   ├── product/
│   │   │   ├── ProductCard.tsx
│   │   │   ├── ProductHero.tsx
│   │   │   ├── SpecsTable.tsx
│   │   │   ├── SpecGlossaryTooltip.tsx
│   │   │   ├── PriceHistory.tsx
│   │   │   ├── PriceHistoryChart.tsx
│   │   │   ├── YouTubeEmbed.tsx
│   │   │   └── ServiceCenterMap.tsx
│   │   │
│   │   ├── compare/
│   │   │   ├── CompareTable.tsx
│   │   │   ├── CompareSelector.tsx
│   │   │   ├── CompareBar.tsx      ← Floating bottom comparison bar
│   │   │   └── ShareCompareButton.tsx
│   │   │
│   │   ├── layout/
│   │   │   ├── Navbar.tsx
│   │   │   ├── Footer.tsx
│   │   │   ├── AdminNavbar.tsx
│   │   │   └── PageContextProvider.tsx
│   │   │
│   │   ├── assistant/
│   │   │   ├── FloatingAssistant.tsx
│   │   │   ├── AssistantDrawer.tsx
│   │   │   └── useAssistantChat.ts
│   │   │
│   │   ├── auth/
│   │   │   ├── SignupForm.tsx
│   │   │   ├── LoginForm.tsx
│   │   │   └── OTPInput.tsx
│   │   │
│   │   └── ui/                     ← shadcn/ui components (auto-generated)
│   │       ├── button.tsx
│   │       ├── dialog.tsx
│   │       ├── tooltip.tsx
│   │       └── ...
│   │
│   ├── hooks/
│   │   ├── useStreamingChat.ts     ← Core: fetch + ReadableStream
│   │   ├── usePageContext.ts       ← Current page data for assistant
│   │   ├── useCompareCart.ts       ← Global comparison cart
│   │   ├── useAuth.ts              ← Auth state + JWT management
│   │   ├── useTierGate.ts          ← Check feature access by tier
│   │   └── useFirstVisit.ts        ← Detect first visit for intro
│   │
│   ├── store/
│   │   ├── cubeStore.ts            ← Zustand: cube state machine inputs
│   │   ├── compareStore.ts         ← Zustand: comparison cart (persisted)
│   │   ├── assistantStore.ts       ← Zustand: assistant open/close, history
│   │   └── userStore.ts            ← Zustand: user session, tier
│   │
│   ├── lib/
│   │   ├── api.ts                  ← Typed API client
│   │   ├── streaming.ts            ← SSE/streaming utilities
│   │   ├── auth.ts                 ← JWT helpers
│   │   ├── seo.ts                  ← Metadata generators
│   │   └── glossary.json           ← Spec term definitions (150+ terms)
│   │
│   └── types/
│       ├── product.ts
│       ├── chat.ts
│       ├── user.ts
│       └── api.ts
```

---

## 11. Routing Architecture

### Route Groups Strategy

Next.js App Router **route groups** allow different layouts for different page categories without affecting URLs:

```
(marketing)  → Landing page. No navbar, no floating widget. Full immersive layout.
(auth)       → Login/Signup. Split layout, no floating widget (cubes are in the page itself).
(app)        → All user-facing app pages. Shared Navbar + FloatingAssistant.
(seo)        → Auto-generated SEO pages. Same as (app) layout but with richer metadata.
(admin)      → Admin pages. Completely separate layout, AdminNavbar, no cube widget.
```

### Static Generation for SEO Pages

```typescript
// app/(seo)/product/[slug]/page.tsx

export async function generateStaticParams() {
  const products = await getAllProductSlugs() // fetch from API at build time
  return products.map(slug => ({ slug }))
}

export const revalidate = 86400 // ISR: revalidate every 24 hours

export async function generateMetadata({ params }) {
  const product = await getProduct(params.slug)
  return {
    title: `${product.name} Specs, Price & Review | YourBrand`,
    description: `Full specs, price history, and AI-powered review of ${product.name}. Updated daily.`,
    openGraph: { images: [{ url: `/product/${params.slug}/opengraph-image` }] }
  }
}
```

### Shareable Comparison URLs

Comparison pages support shareable URLs with phone slugs:

```
/compare?ids=samsung-s25-ultra,iphone-16-pro-max,oneplus-13
```

For static versus pages (top 500 comparisons):

```
/compare/samsung-s25-ultra-vs-iphone-16-pro-max
```

---

## 12. Global Components

### Navbar

**Behavior:** Transparent on landing page hero. Glassmorphic (`glass-heavy`) on scroll + on all app pages. Never fully opaque.

**Contents (Desktop):**
```
[Logo + Cube (small, idle)] ←→ [Search bar] ←→ [Pricing] [Sign In] [Search counter badge]
```

**Contents (Mobile):**
```
[Logo] ←→ [Search icon] [Hamburger]
```

**Search counter badge:** Only visible for logged-in users with search limits. Shows remaining searches inline in the navbar.

### Footer (User-facing pages)

Minimal. Three columns:
```
Column 1: Logo + tagline + cube icon (tiny)
Column 2: Product links (Chat, Compare, Pricing)
Column 3: Company links (About, Blog, Contact, Legal)
```

Dark glass surface. No heavy footer — this is a web app, not a content site.

### Floating Compare Bar

Appears at the bottom of every page when 2+ products are in the compare cart. Glass panel, slides up from bottom:

```
[Phone 1 thumbnail] [Phone 2 thumbnail] [+ Add] [Compare Now →] [✕]
```

Persists across navigation. Stored in Zustand + localStorage.

---

## 13. User-Side Pages (MVP)

### Page 1: `/auth` — Login & Signup

**Layout:** Full screen. Left side (60%): multi-cube animation scene. Right side (40%): glass panel with form.

**Left Side — The Cube Scene:**
- 3–4 cubes floating at different sizes and positions
- All idle by default, floating gently
- When form is active, cubes react contextually (see Section 19)
- Background: deep dark with subtle radial blue gradient behind cubes

**Right Side — Glass Form Panel:**
```
Glass panel (glass-heavy class)
├── Product logo + name
├── Tab: [Sign Up] [Log In]
│
├── SIGN UP FORM:
│   ├── Name field
│   ├── Email field
│   ├── Mobile number field (primary — OTP sent here)
│   ├── Password field (with show/hide toggle)
│   ├── Confirm password field
│   └── [Get OTP] button → OTP input appears
│
├── LOG IN FORM:
│   ├── Mobile number / Email
│   ├── Password field (with show/hide toggle)
│   └── [Login] button
│
└── "By signing up, you agree to our Terms & Privacy Policy"
```

**Character Behaviour on This Page:** See Section 19 for full animation details.

---

### Page 2: `/chat` — AI Recommendation Chat

**This is the core product.** Everything else supports it.

**Layout (Mobile-first):**
```
┌─────────────────────────────────────┐
│  NAVBAR                             │
│  [← Back] Chat with Byte  [2/3 🔵] │
├─────────────────────────────────────┤
│                                     │
│  [Cube floating, idle]              │
│  "Hi! I'm Byte. Let's find your     │
│   perfect phone. To get started..." │
│                                     │
│  ┌─────────────────────────────┐    │
│  │ AI MESSAGE BUBBLE (glass)   │    │
│  │ "What's your primary use    │    │
│  │  case for this phone?"      │    │
│  └─────────────────────────────┘    │
│                                     │
│  [📷 Camera] [🎮 Gaming] [💼 Work] │
│  [📱 Social Media] [Other...]       │
│              ← Quiz option chips    │
│                                     │
│  ┌──────────────────────────────┐   │
│  │ [Type your answer...] [Send] │   │
│  └──────────────────────────────┘   │
│                                     │
└─────────────────────────────────────┘
```

**Onboarding Quiz Flow (Discovery Call):**

The AI asks 6–7 targeted questions before searching. Each question has:
- 3–4 button-chip options (pre-defined)
- 1 free-text "Other / Tell me more" option
- A progress indicator: "Question 4 of 7"

```
Question sequence (example):
Q1: "What's your primary use case?"
    [Camera] [Gaming] [Business/Work] [Social Media] [Other]

Q2: "What's your budget range?"
    [Under ₹15,000] [₹15k–30k] [₹30k–50k] [₹50k–80k] [₹80k+]

Q3: "Are you upgrading from another phone?"
    [Yes, tell you which] [No, first smartphone] [Skip]

Q4: "Battery life or performance — what matters more?"
    [All-day battery] [Raw performance] [Balance both]

Q5: "Screen preference?"
    [Big screen (6.5"+)] [Compact (under 6.3")] [No preference]

Q6: "Brand preference?"
    [Samsung] [Apple] [OnePlus] [Google] [Open to anything]

Q7 (conditional): "Any specific feature must-haves?"
    [Wireless charging] [Expandable storage] [IP rating] [Nothing specific]
```

After Q7: Cube thinks (spinning eye animation), AI triggers search pipeline, **RecommendationPanel slides in from the right**.

**RecommendationPanel:**
- 4–5 product cards in horizontal scroll (mobile) or grid (desktop)
- Each card: phone image, name, price, match score badge, 3 key specs
- Buttons: [View Details] [Add to Compare]
- AI message below: brief reasoning ("I recommended these because...")

**Chat Bubble Design:**
```
AI messages:   glass-blue, left-aligned, cube avatar
User messages: glass + blue border, right-aligned, no avatar
Typing:        three pulsing dots in glass-blue bubble
```

---

### Page 3: `/product/[slug]` — Product Detail

**Rendering:** SSG + ISR (daily). Full SEO metadata. JSON-LD structured data.

**Sections (top to bottom):**

```
1. PRODUCT HERO
   ├── Phone image (high-res, centered, slight float animation)
   ├── Brand + Model name (Geist, display size)
   ├── Current lowest price (large, blue-tinted)
   ├── Launch price + All-time lowest (smaller, muted)
   ├── [Buy on Flipkart ↗] [Buy on Amazon ↗] (affiliate links)
   ├── [Add to Compare] [Save to Wishlist]
   └── Match score badge (if arrived from /chat)

2. QUICK SPECS BAR
   Glass strip: Processor | RAM | Camera | Battery | Display
   (Swipeable on mobile)

3. FULL SPECS TABLE
   ├── For guests: essential specs visible, rest behind sign-up gate
   ├── For registered users: full specs, grouped by category
   ├── Category groups: Display | Performance | Camera | Battery |
   │                    Connectivity | Design | Software
   ├── Each spec has hover tooltip (SpecGlossaryTooltip)
   └── Sign-up gate: slide-up bottom sheet (not page redirect)

4. PRICE HISTORY
   ├── Three values: Launch Price | All-Time Low | Current Lowest
   ├── Recharts line graph (price over time)
   ├── Source: Flipkart + Amazon affiliate APIs
   └── [Set Price Drop Alert] (Lite+ users only)

5. YOUTUBE REVIEWS
   ├── Heading: "What Reviewers Are Saying"
   ├── 2–4 YouTube iframes (standard YouTube embed, creator's views/likes)
   ├── Reviewer credit: Channel name, subscriber count, review date
   └── Note: transcripts used internally for AI — NOT shown to user

6. ASK ABOUT THIS PHONE
   ├── Mini chat window (product-aware)
   ├── Pre-loaded with product context
   └── Same floating assistant, opened in-page

7. SERVICE CENTERS (Post-MVP)
   ├── "Find nearest [Brand] service center"
   ├── Google Maps Places API
   └── Top 3 results: name, rating, distance, hours

8. SIMILAR PRODUCTS
   3–4 product cards (glass-card style)
```

---

### Page 4: `/compare` — Product Comparison

**Rendering:** SSR (dynamic selections by user)

**Layout:**
```
┌─────────────────────────────────────────────────┐
│ Compare Phones                         [+ Add]  │
├──────────┬──────────┬──────────┬────────────────┤
│ Phone 1  │ Phone 2  │ Phone 3  │                │
│ [image]  │ [image]  │ [image]  │                │
│ Name     │ Name     │ Name     │                │
│ Price    │ Price    │ Price    │                │
├──────────┴──────────┴──────────┴────────────────┤
│ DISPLAY                                         │
│ Size      6.9"       6.3"       6.7"            │
│ Type      LTPO AMOLED OLED     AMOLED           │
│ Refresh   1-120Hz   60-120Hz  1-120Hz           │
├─────────────────────────────────────────────────┤
│ PERFORMANCE                                     │
│ ...                                             │
└─────────────────────────────────────────────────┘
```

**Features:**
- Sticky header row (phone names + images stay visible while scrolling specs)
- Row highlight on hover (entire row lights up blue)
- Differences highlighted: if values differ, show in amber
- Maximum 4 phones simultaneously
- Shareable URL: `[Copy Link]` button generates `/compare?ids=...`
- Glass treatment on header, alternating subtle tints on rows

---

### Page 5: `/` — Landing Page

**Rendering:** SSG

**Single-page scroll structure:**

```
SECTION 1: HERO
  ├── Spline 3D cube (lazy loaded, landing only)
  ├── Headline: "Find Your Perfect Phone. Powered by AI."
  ├── Subheading: "Tell us what you need. We'll do the rest."
  ├── [Start Finding →] CTA (primary, glowing)
  ├── [See How It Works] (secondary, ghost)
  └── Subtle animated grid background (CSS, matches Linear.app)

SECTION 2: SOCIAL PROOF
  └── Subtle logos or stats (optional at MVP)

SECTION 3: HOW IT WORKS
  ├── 3 steps with cube character
  │   Step 1: "Tell us your needs" → cube curious face
  │   Step 2: "AI analyses 1000s of reviews" → cube thinking
  │   Step 3: "Get your perfect match" → cube celebrating
  └── Scroll-triggered entrance animations (Framer Motion)

SECTION 4: FEATURES
  ├── 4 glass cards in grid:
  │   [AI Chat] [Price Tracker] [Real Reviews] [Side-by-Side Compare]
  └── Card hover: blue glow, slight elevation

SECTION 5: SAMPLE PRODUCT CARDS
  └── 3 featured phones (static, for visual demonstration)

SECTION 6: PRICING TEASER
  └── Simple 3-tier overview → [See Full Pricing]

SECTION 7: CTA SECTION
  ├── "Start for free. No credit card required."
  ├── [Create Free Account →]
  └── Cube doing a wave animation
```

---

## 14. User-Side Pages (Additional)

### `/pricing` — Pricing Page

Glass tier cards in a horizontal row. The recommended tier (Pro) gets `glass-glow` treatment — it literally glows compared to others. Annual toggle at top. Tier comparison table below cards.

### `/search` — Search Results

For direct search engine landings (`/search?q=samsung+s25+ultra`). Grid of product cards. Filter sidebar (glass panel). Cube idle in empty state.

### `/account` — Profile & Settings

Subscription status card (glass-glow for active tier). Usage stats (searches used/remaining). Notification preferences. Theme toggle (dark/light). Delete account.

### `/compare/[slug-vs-slug]` — Static Versus Pages

Pre-generated for top 500 search pairs. Full SSG. Rich metadata. Same layout as `/compare` but with canonical URL and SEO-optimised `<h1>`.

### `/phones/[brand]` — Brand Pages

All phones from a brand. Filterable grid. ISR weekly.

### `/phones/best-under-[price]` — Category SEO Pages

AI-curated weekly list. ISR weekly revalidation. Heavy JSON-LD.

### `/not-found` — 404 Page

Stickman character looks into an empty open box. Cube is nowhere to be found. Text: *"This page doesn't exist. Maybe Byte took it."* [Go Home] button.

### `/error` — Error Page

Cube has fallen over. Gets back up slowly. Shrug animation. Text: *"Something went wrong. Byte is on it."* [Try Again] button.

---

## 15. Admin-Side Pages

The admin interface handles the complete data pipeline from scraping to database insertion. It uses the same design language (dark glass) but with a **more functional, data-dense aesthetic** appropriate for an internal tool. The cube character does **not** appear in the admin UI.

### Admin Color Additions

Admin-specific semantic colors beyond the main palette:

```css
--admin-pipeline-pending:   #8B949E;  /* gray   — not started */
--admin-pipeline-running:   #388BFD;  /* blue   — in progress */
--admin-pipeline-partial:   #D29922;  /* amber  — partially done */
--admin-pipeline-raw:       #F0C040;  /* yellow — scraped_raw */
--admin-pipeline-done:      #2EA043;  /* green  — stored_mainDB */
--admin-pipeline-error:     #F85149;  /* red    — failed */
```

---

### Admin Page 1: `/admin` — Dashboard

**Rendering:** CSR (internal, no SEO)

**Layout:**
```
┌─────────────────────────────────────────────────┐
│  ADMIN NAVBAR: [Dashboard][Scraper][YouTube][Validate][Products] │
├─────────────────────────────────────────────────┤
│  DB Health: 🟢 Connected    Last updated: 2m ago │
├──────────┬──────────┬──────────┬────────────────┤
│ Total    │ Scraped  │ In Main  │ Pending Extract │
│ 1,247    │ 891      │ 634      │ 257             │
│ phones   │          │ DB       │                 │
├──────────┴──────────┴──────────┴────────────────┤
│  RECENT PIPELINE ACTIVITY                       │
│  [Job log table: brand, model, status, time]    │
└─────────────────────────────────────────────────┘
```

---

### Admin Page 2: `/admin/scraper` — Scraper Trigger

**APIs used:** `GET /admin/brands`, `GET /admin/models`, `GET /admin/sites`, `POST /admin/scrape`

**Layout:**
```
Step 1: Select Brand
  ┌──────────────────────┐
  │ Samsung      🔴      │  ← color dot = aggregate model status
  │ Apple        🟢      │
  │ OnePlus      🟡      │
  └──────────────────────┘

Step 2: Select Model (filtered by brand)
  ┌──────────────────────┐
  │ Galaxy S25 Ultra  🟠 │
  │ Galaxy S25+       🟢 │
  └──────────────────────┘

Step 3: Select Site
  ┌──────────────────────┐
  │ GSMArena         🔴  │  ← badge = this site's scrape status
  │ Samsung Official 🟢  │
  │ Smartprix        🔴  │
  └──────────────────────┘

[Trigger Scrape] button → shows progress, live status updates
```

**Color Dot System for Models:**

| Color | Meaning |
|---|---|
| 🔴 Red | All sites `not_scraped` |
| 🟠 Orange | Mix — some done, some not |
| 🟡 Yellow | All `scraped_raw` |
| 🟢 Green | All `stored_mainDB` |

**Color Badge System for Sites:**

| Color | Status |
|---|---|
| 🔴 Red | `not_scraped` |
| 🔵 Blue | `currently_scraping` |
| 🟢 Green | `scraped_raw` or `stored_mainDB` |

---

### Admin Page 3: `/admin/youtube` — YouTube Pipeline

**APIs used:** `GET /admin/youtube/phones`, `GET /admin/youtube/videos`, `POST /admin/youtube/search`, `POST /admin/youtube/fetch-transcript`

**Layout:**
```
LEFT PANEL: Phone List
  Brand selector dropdown
  ┌─────────────────────────┐
  │ Galaxy S25 Ultra  🟢    │  ← green = has fetched transcripts
  │ Galaxy S25+       🟡    │
  │ Galaxy S25        🔴    │
  └─────────────────────────┘
  [Search Videos for Selected Phone]

RIGHT PANEL: Video List (when phone selected)
  ┌────────────────────────────────────────┐
  │ MKBHD - Galaxy S25 Ultra Review  🟢   │
  │ Trakin Tech - S25 Ultra...        🟢   │
  │ Technical Guruji - ...            🔴   │
  └────────────────────────────────────────┘
  [Fetch Transcript for Selected Video]
```

**Video Badge Colors:**

| Color | Status |
|---|---|
| ⚫ Gray | `not_fetched` |
| 🟡 Yellow | `currently_fetching` |
| 🟢 Green | `fetched_raw` |
| 🔴 Red | `failed` |

---

### Admin Page 4: `/admin/validate/[jobId]` — Data Validation (Diff View)

This is the most complex and important admin page. It allows human review of AI-extracted data before committing to the main database.

**Reference:** See uploaded image `Screenshot__109_.png` for the design baseline.

**Full Layout:**
```
┌─────────────────────────────────────────────────────────────────┐
│ Samsung Galaxy S25 Ultra  [2 conflicts] [1 unresolved]          │
│ [43/45 fields filled]     [Edit field] [Skip & flag] [Approve ✓]│
├─────────────────────────────────────────────────────────────────┤
│ [UI view] [JSON view]                                           │
├───────────────────────────┬─────────────────────────────────────┤
│ LEFT: FINAL VALUES        │ RIGHT: SOURCE FILES                 │
│ (to commit to DB)         │ [GSMArena] [Samsung OEM] [Transcript]│
│                           │                                     │
│ CHARGING                  │ GSMARENA · RAW MARKDOWN EXCERPT     │
│ Battery capacity   5000mAh│                                     │
│ Wired charging     45W    │ BATTERY                             │
│ PD support    🔵 PD 3.0 ↗ │   Capacity  [5000 mAh]              │
│ Charger in box ⚠️ Conflict│   Type      Li-Ion                  │
│                           │   Charging  [45W, PD3.0] Super Fast │
│ DISPLAY                   │                                     │
│ Panel type  LTPO AMOLED 2X│ TRAKIN TECH · TRANSCRIPT EXCERPT    │
│ Refresh     1-120Hz       │ CONFLICT HIGHLIGHT                  │
│ Peak bright 2600 nits     │                                     │
│                           │ "...the S25 Ultra comes with the    │
│ ● Enriched (grounded)     │ phone in the box but [no charger]   │
│ ● Conflict — needs review │ Samsung has removed it..."          │
│ ● From source file        │                                     │
│                           │ "...Samsung's website says the phone│
│                           │ [comes with a 45W charger in the    │
│                           │ box] for the Indian market..."      │
│                           │                                     │
│                           │ Two sources disagree on charger_in_ │
│                           │ box — Indian market differs global  │
└───────────────────────────┴─────────────────────────────────────┘
```

**Hover Tooltip on Left Panel:**
When admin hovers over any value in the left panel, a tooltip appears:
```
┌────────────────────────────────────────┐
│ ENRICHMENT · GSMARENA.COM              │
│ "supports USB Power Delivery 3.0 for  │
│  third-party charger compatibility"    │
│ confidence 0.91 · grounded search     │
└────────────────────────────────────────┘
```

**Indicator Legend:**
- 🟢 **Green dot** = Enriched (grounded search, high confidence)
- 🔴 **Red dot** = Conflict — needs human review
- ⚫ **Gray dot** = Directly from source file, no enrichment

**Tabs:**
- **UI View**: The visual diff layout shown above
- **JSON View**: Raw JSON object of the final data to be committed (editable)

**Actions:**
- **Edit field**: Click any field to edit the value inline
- **Skip & flag**: Mark the phone for later review, move to next
- **Approve & commit**: Write validated data to main database

**Validation Status Bar:**
```
[2 conflicts] [1 unresolved] [43/45 fields filled]
```
All conflicts must be resolved before "Approve & commit" is enabled.

---

### Admin Page 5: `/admin/products` — Product Manager

Table view of all products in the database. Filter by brand, status, date. Click to view/edit. Bulk operations (delete, re-extract).

---

## 16. Color Coding System

### Status Colors (Unified Across Admin + User UI)

| Color | Hex | Usage |
|---|---|---|
| 🔴 **Red** | `#F85149` | Error, not started, not scraped, conflict |
| 🟠 **Orange** | `#E8810A` | Partial completion, mixed states |
| 🟡 **Yellow** | `#F0C040` | Scraped raw, pending processing |
| 🟢 **Green** | `#2EA043` | Complete, success, stored, good match |
| 🔵 **Blue** | `#388BFD` | In progress, actively running, informational |
| ⚫ **Gray** | `#8B949E` | Not started, unknown, neutral |
| 🟣 **Purple** | `#A371F7` | AI-enriched data (premium source) |
| ⚠️ **Amber** | `#D29922` | Warning, conflict, needs attention |

### Indicator Dot Component

Used everywhere across admin and user UI:

```typescript
// components/ui/StatusDot.tsx
type DotColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'gray' | 'purple' | 'amber'

const dotColors: Record<DotColor, string> = {
  red:    'bg-[#F85149] shadow-[0_0_6px_#F85149]',
  orange: 'bg-[#E8810A] shadow-[0_0_6px_#E8810A]',
  yellow: 'bg-[#F0C040] shadow-[0_0_6px_#F0C040]',
  green:  'bg-[#2EA043] shadow-[0_0_6px_#2EA043]',
  blue:   'bg-[#388BFD] shadow-[0_0_6px_#388BFD]',
  gray:   'bg-[#8B949E]',
  purple: 'bg-[#A371F7] shadow-[0_0_6px_#A371F7]',
  amber:  'bg-[#D29922] shadow-[0_0_6px_#D29922]',
}

export const StatusDot = ({ color, size = 8 }: { color: DotColor, size?: number }) => (
  <span className={`inline-block rounded-full ${dotColors[color]}`}
        style={{ width: size, height: size }} />
)
```

---

## 17. Animation System

### Tiered Animation Philosophy

Animations are divided into three tiers by cost and impact:

**Tier 1 — Micro-interactions (always on, near zero cost)**
- Button hover: `scale(1.02)` + glow intensifies — `transition: all 0.2s ease`
- Card hover: `translateY(-4px)` + border tints blue — `transition: all 0.3s ease`
- Chat messages: fade-in + `translateY(8px → 0)` on appear — Framer Motion
- Typing indicator: three dots, staggered pulse CSS animation
- Status dots: subtle pulse on `running/blue` state

**Tier 2 — Meaningful transitions (Framer Motion)**
- Page transitions: `opacity 0→1` + `translateY(16px→0)`, 300ms
- Recommendation panel sliding in from right after AI responds
- Compare table columns animating in staggered on load
- Bottom sheet / modal entrance: slide up from bottom with spring physics
- Floating assistant expand/collapse: spring physics

**Tier 3 — Hero/Landing moments (maximum impact, used sparingly)**
- Welcome intro/unboxing sequence (Section 18)
- Landing page hero text reveal
- Background grid animation (CSS only)
- Cube celebration animation (Rive)

### Framer Motion Page Transitions

```typescript
// components/layout/PageTransition.tsx
const pageVariants = {
  hidden:  { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.3, ease: 'easeOut' } },
  exit:    { opacity: 0, y: -8, transition: { duration: 0.2 } },
}

export const PageTransition = ({ children }) => (
  <motion.div variants={pageVariants} initial="hidden" animate="visible" exit="exit">
    {children}
  </motion.div>
)
```

### CSS Performance Rules

```css
/* Always use transform/opacity — never width/height/top/left for animation */
/* Bad: */
.card { transition: width 0.3s; }
/* Good: */
.card { transition: transform 0.3s, opacity 0.3s; }

/* will-change only on elements that animate frequently */
.floating-cube { will-change: transform; }
.chat-message  { will-change: opacity, transform; }

/* Backdrop-filter: max 6 elements on screen simultaneously */
/* On mobile: disable backdrop-filter at rest, enable only on hover */
@media (max-width: 768px) {
  .glass-card { backdrop-filter: none; }
  .glass-card:active { backdrop-filter: blur(16px); }
}
```

---

## 18. Welcome Intro Animation (First Visit Only)

Plays once on first visit. Never shown to returning users. Skippable after 2 seconds.

### Detection

```typescript
// hooks/useFirstVisit.ts
export const useFirstVisit = () => {
  const [isFirstVisit, setIsFirstVisit] = useState(false)
  useEffect(() => {
    const visited = localStorage.getItem('hasVisited')
    if (!visited) {
      setIsFirstVisit(true)
      localStorage.setItem('hasVisited', 'true')
    }
  }, [])
  return isFirstVisit
}
```

### Animation Sequence (7.5 seconds)

```
0.0s–0.8s  │ Pure black screen
            │ Single point of electric blue light appears in center
            │ Expands slowly — the suggestion of something inside

0.8s–1.5s  │ A cardboard box drops into frame from above (SVG animation)
            │ Landing impact: subtle screen shake (Framer Motion)
            │ Box shaking/vibrating — something alive is inside
            │ Sound: silent (no audio ever)

1.5s–2.0s  │ "Skip" button fades in (bottom right)
            │ Tap/click to skip entire sequence

1.5s–2.5s  │ Stickman enters from left (thin white/blue wireframe lines)
            │ Leans in, inspects box, does a double-take
            │ Steps back, shrugs, grabs the lid bravely

2.5s–3.0s  │ Second stickman runs in from right to help
            │ Both pull the lid together — feet sliding, comedic
            │ Lid resistance — dramatic tension

3.0s–3.5s  │ LID BURSTS OPEN — explosive force
            │ Stickmen fly backwards off screen
            │ Electric blue light erupts from box interior
            │ Box sides burst outward, flatten on ground

3.5s–4.2s  │ THE CUBE rockets upward out of box (Framer Motion spring)
            │ Trail of blue light behind it
            │ Cube reaches peak height — hangs in air
            │ Glowing edges fully rendered, eyes open slowly

4.2s–5.0s  │ Cube floats down gently — spring bounce landing
            │ Looks left, looks right, locks eyes with user
            │ Sitting stickman (dazed from being blown back) gives thumbs up

4.8s–5.5s  │ Tech products float up around the cube:
            │   Phone — glowing outline, left side
            │   Laptop — lid opens as it rises, right side
            │   Headphones — arc over cube's head like a crown
            │   TWS earbuds — pop up below like bubbles
            │ Each with minimal electric blue glow outline

5.5s–6.5s  │ Products orbit cube once
            │ Cube looks at each one proudly
            │ Product/brand name assembles letter by letter below
            │ Geist font, electric blue, staggered character entrance

6.5s–7.5s  │ Tagline fades in under the product name
            │ Cube waves at user
            │ Products fade out
            │ Cube + logo fade/zoom to their permanent positions
            │ Cube flies bottom-right (becomes floating assistant)
            │ Logo stays as navbar
            │ Page content fades in beneath
```

### Stickman Design Specification

```
Style:        Thin stroke lines (2px), white/light-blue (#E8F4FF)
Body:         Classic stick figure proportions — big head, long limbs
Glow:         Subtle feGaussianBlur (2px) on all strokes, same color
No fill:      Pure wireframe — consistent with cube aesthetic
Emotion:      Conveyed through pose only, no facial features
Appears only: In the intro sequence. Never seen again.
```

### Technical Implementation

```typescript
// components/cube/CubeIntro.tsx
import { motion, AnimatePresence, useAnimation } from 'framer-motion'
import { useFirstVisit } from '@/hooks/useFirstVisit'

export const CubeIntro = ({ onComplete }: { onComplete: () => void }) => {
  const isFirstVisit = useFirstVisit()
  if (!isFirstVisit) return null

  // Full sequence orchestrated with Framer Motion timeline
  // Box, stickmen, and products are SVG components
  // Cube is the Rive component rendered at hero size
  // Text assembly uses staggerChildren
  return (
    <AnimatePresence>
      <motion.div className="fixed inset-0 bg-[#080A0F] z-[9999] flex items-center justify-center">
        {/* Sequence components */}
        <SkipButton onSkip={onComplete} />
      </motion.div>
    </AnimatePresence>
  )
}
```

---

## 19. Signup Page Character Animations

This is one of the most memorable features of the platform. 3–4 cube characters react to form interaction in real time. Each character is a separate Rive instance sharing the same `.riv` file.

### Character Positions

```
Layout reference (left side of auth page):

    [Cube A]              ← large, center, primary
  [Cube B]  [Cube C]     ← smaller, flanking
      [Cube D]            ← smallest, lower corner
```

All cubes float independently (different speed/phase offsets for variation).

### Field-by-Field Behavior Map

```
PAGE LOADS (initial state):
  All cubes idle, floating
  After 1 second: Cube A notices the form
  Nudges Cube B, points enthusiastically at the form panel
  Cube B and C also turn to look, excited
  Expression: wide square eyes, slight forward lean

─────────────────────────────────────────────────

NAME FIELD (focused):
  All cubes lean forward curiously
  Eyes widen — watching each letter being typed
  Cube A tilts head slightly (cube rotates ±5°)
  Cube B nods approvingly
  Expression: tall rectangular eyes, focused

─────────────────────────────────────────────────

EMAIL FIELD (focused):
  Cubes squint — focused, analytical mode
  Cube A pulls out tiny magnifying glass prop (post-MVP)
  Others lean in to observe
  On valid email format: Cube B gives thumbs up
  On invalid format:     Cube A facepalms, Cube C shakes head
  Expression: narrowed horizontal eyes

─────────────────────────────────────────────────

PHONE NUMBER FIELD (focused):
  Cube A holds tiny phone prop to face (post-MVP)
  Others lean in to look at it
  Expression: curious, slightly tilted

─────────────────────────────────────────────────

PASSWORD FIELD FOCUSED — PASSWORD HIDDEN:
  ALL cubes simultaneously cover eyes with arms
  Speed: instant (snap, not slow)
  Cube D tries to peek between arms → Cube B reaches over and slaps arms down
  Cube A shakes head firmly — "no peeking"
  Expression: arms-over-eyes pose (unique state)

─────────────────────────────────────────────────

PASSWORD FIELD — PASSWORD VISIBLE (show-password toggled ON):
  ALL cubes spin 180° instantly — backs to screen
  Cube C starts to slowly rotate back (curiosity overcoming manners)
  Cube A grabs Cube C's face, yanks it back
  They stand rigid, arms crossed, deliberately not looking
  One cube performs exaggerated "I see nothing" pose
  Expression: backs turned, no eyes visible

─────────────────────────────────────────────────

PASSWORD FIELD — PASSWORD HIDDEN AGAIN:
  Cubes slowly, reluctantly turn back around
  Relieved expressions (wide eyes, slight bounce)

─────────────────────────────────────────────────

CONFIRM PASSWORD FIELD (focused):
  Cubes watch carefully
  PASSWORDS MATCH: Group celebration — jump, spin, confetti particles
  PASSWORDS DON'T MATCH: Cubes look at each other, shake heads
  One does a slow facepalm, another points back at field encouragingly

─────────────────────────────────────────────────

SUBMIT BUTTON CLICKED (loading state):
  Cubes huddle together, arms around each other
  All eyes darting left-right anxiously
  Subtle trembling animation

─────────────────────────────────────────────────

SUCCESS (account created):
  ABSOLUTE EXPLOSION OF JOY
  All cubes jumping, spinning, waving
  Cube A does victory dance
  Confetti particles (CSS/canvas)
  Cubes collectively gesture toward the app: "come on in!"
  Transition: cubes "open a door" → user's view transitions to /chat

─────────────────────────────────────────────────

ERROR (already registered / wrong OTP):
  All cubes deflate
  Cube B kicks the ground
  Cube A hugs Cube B, points back at form
  Encouraging: "try again, you've got this"
```

### Implementation Architecture

```typescript
// components/auth/SignupCubeScene.tsx
const SignupCubeScene = ({ activeField, passwordVisible, formState }) => {
  // Each cube is an independent CubeCharacter instance
  // Props passed per character based on current form state
  return (
    <div className="relative w-full h-full">
      <CubeCharacter size={160} position="center-large"
        activeField={activeField} passwordVisible={passwordVisible}
        role="primary" />
      <CubeCharacter size={100} position="left-medium"
        activeField={activeField} passwordVisible={passwordVisible}
        role="secondary" delay={0.1} />
      <CubeCharacter size={90}  position="right-medium"
        activeField={activeField} passwordVisible={passwordVisible}
        role="secondary" delay={0.2} />
      <CubeCharacter size={70}  position="lower-small"
        activeField={activeField} passwordVisible={passwordVisible}
        role="tertiary" delay={0.3} />
    </div>
  )
}
```

---

## 20. Floating AI Assistant Widget

### Concept

The floating assistant is a **persistent, page-aware** AI chat widget. It appears on all user-facing app pages (not on the landing page, not on admin pages, not on the auth page). It knows what the user is currently viewing and responds contextually.

### Visual Design

```
COLLAPSED STATE (default):
  Bottom-right corner
  ┌────────────────┐
  │  [Cube 48px]  │  ← cube idle, subtle float
  │  "Ask Byte"   │  ← label fades in on hover
  └────────────────┘
  Glass pill shape, blue glow on hover

EXPANDED STATE:
  Slides up from bottom-right corner (spring animation)
  ┌────────────────────────────────┐  height: 480px
  │  [Cube 56px]  Ask Byte   [✕]  │  width: 340px
  ├────────────────────────────────┤  glass-heavy
  │                                │
  │  [Chat message area]           │
  │                                │
  │  "Currently viewing:           │
  │   Samsung Galaxy S25 Ultra"    │  ← page context bar
  ├────────────────────────────────┤
  │  [Ask about this phone...]  →  │
  └────────────────────────────────┘
```

### Page Awareness Architecture

```typescript
// components/layout/PageContextProvider.tsx
interface PageContext {
  route: string
  productSlug: string | null
  productName: string | null
  productData: EssentialProductData | null
  compareIds: string[] | null
  chatSessionSummary: string | null
}

// Passed via React Context to FloatingAssistant
// Sent as system prompt prefix in every API call
```

### Domain Restriction

The floating assistant is restricted to:
- Tech product questions
- Spec clarifications
- Price and availability questions
- Comparison questions
- Feature explanations

Off-topic questions (weather, general knowledge, coding help) receive:
> *"I'm only able to help with tech product questions! Ask me about specs, prices, or comparisons. 😊"*

---

## 21. MVP Features vs Additional Features

### MVP (Month 1–2, College Submission)

| Feature | Priority | Notes |
|---|---|---|
| Welcome intro animation | P0 | First impression, 7.5 second sequence |
| Cube character (idle, think, wave, celebrate) | P0 | Core brand identity |
| Signup/login page cube animations | P0 | Most memorable feature |
| Landing page hero | P1 | Spline 3D cube, headline, CTA |
| Chat/recommendation page | P1 | Core product |
| Onboarding quiz flow | P1 | 6–7 questions, button + free text |
| Product detail page | P1 | SSG, specs, price, YouTube embed |
| Comparison page | P1 | Side-by-side, shareable URL |
| Floating assistant widget | P2 | Page-aware, domain-restricted |
| Spec glossary tooltips (hybrid) | P2 | Local JSON first, widget fallback |
| Price history (3 values) | P2 | Launch / ATL / Current |
| Tier gating (guest/free/paid) | P2 | Spec gate, search counter |
| Affiliate buy buttons | P2 | Flipkart + Amazon |

### Additional Features (Post-MVP / Production)

| Feature | Notes |
|---|---|
| Price drop alerts | Lite+: none. Pro: 3 products. Ultra: 10–15 |
| "Worth the upgrade?" tool | Enter current phone, get verdict |
| "Budget stretcher" tool | Show what extra ₹3k–5k gets you |
| Google Maps service centers | Places API, nearest brand service center |
| Full cube animation suite | Phone fidget, laptop, headphones, jogging |
| Restock alerts | Email/push when phone comes back in stock |
| My shortlist / wishlist | Persisted, with price alert integration |
| Launch calendar | Upcoming phone launches |
| EMI calculator | ₹X/month on 12-month EMI |
| Regional price comparison | Flipkart vs Amazon vs Croma vs Reliance |
| Referral system | +2 searches/month for successful referral |
| Search credit rollover | Unused credits carry to next month (1.5× cap) |
| Light mode | Full implementation of light theme |
| Notification preferences | Price drops, new launches in saved brands |

---

## 22. Performance & Optimization

### Core Web Vitals Targets

| Metric | Target | Notes |
|---|---|---|
| LCP | < 2.5s | Product images via `next/image`, preloaded |
| FID / INP | < 100ms | No heavy JS on initial render |
| CLS | < 0.1 | All images have explicit width/height |
| TTFB | < 800ms | SSG pages load from CDN (Vercel Edge) |

### Mobile Performance Rules

The primary audience is on Indian mid-range Android phones (₹10k–₹25k range). Design for:
- **Redmi Note 13 / Realme performance as baseline**
- Never more than 6 backdrop-filter elements visible simultaneously
- Rive `.riv` file ≤ 300KB total
- Spline 3D (landing only) lazy-loaded, not blocking initial render
- Product images: WebP via `next/image`, lazy loaded with blur placeholder
- Preload critical fonts, defer non-critical

### Image Strategy

```typescript
// All product images use next/image
import Image from 'next/image'

<Image
  src={product.imageUrl}
  alt={`${product.name} front view`}
  width={400}
  height={400}
  priority={isAboveFold}   // true for hero, false for cards
  placeholder="blur"
  blurDataURL={product.blurHash}
/>
```

### Code Splitting

- Spline component: `dynamic(() => import('./SplineHero'), { ssr: false })`
- Admin components: `dynamic(() => import('./AdminDiffView'))`
- Recharts: `dynamic(() => import('./PriceHistoryChart'), { ssr: false })`

---

## 23. Build & Deployment Notes

### Environment

```
Development:  localhost:3000
Staging:      staging.yourdomain.com
Production:   yourdomain.com
Admin:        admin.yourdomain.com (or /admin path, auth-gated)
```

### Recommended Hosting

**Vercel** — optimal for Next.js:
- Edge caching for SSG pages
- ISR built-in
- Automatic `next/image` optimisation
- Built-in `next/og` for dynamic OG images
- Free hobby tier sufficient for MVP

### Build Commands

```bash
# Development
pnpm dev

# Build + check
pnpm build && pnpm lint

# Type check
pnpm tsc --noEmit

# Production
pnpm start
```

### Pre-Launch Checklist

```
SEO:
  ✅ JSON-LD on all product pages
  ✅ Dynamic metadata (title, description, OG image) per page
  ✅ robots.txt — allow product pages, disallow /admin
  ✅ sitemap.xml — auto-generated from product slugs
  ✅ Canonical URLs on versus pages

Performance:
  ✅ Lighthouse score ≥ 90 on product pages
  ✅ Rive file ≤ 300KB
  ✅ No layout shift on font load (next/font)
  ✅ All images have alt text

Accessibility:
  ✅ Cube character has aria-hidden="true" (decorative)
  ✅ All interactive elements keyboard-navigable
  ✅ Color contrast meets WCAG AA
  ✅ Focus indicators visible

Security:
  ✅ Admin routes protected by middleware (JWT check)
  ✅ API keys in server-side only (never NEXT_PUBLIC)
  ✅ Affiliate API calls proxied through Next.js API routes
```

---

## Appendix A: AI Coding Assistant Instructions

When using Claude Code, Cursor, or any AI assistant to build this project, provide this document as context and add the following instructions:

```
You are building a Next.js 14 App Router frontend for an AI-powered 
tech product recommendation platform. 

Design system:
- Dark theme: background #080A0F, surface #0D1117
- Primary accent: #0066FF (electric blue)
- Typography: Geist for headings, Inter for body
- Glassmorphism: use the .glass, .glass-blue, .glass-glow utility classes
- The cube mascot is a Rive component at /public/cube.riv
- Global cube state is managed via Zustand in /src/store/cubeStore.ts

Key rules:
- NEVER use Axios for streaming — use native fetch + ReadableStream
- ALWAYS use next/image, never <img> tags
- ALWAYS use TypeScript with strict types
- CSS animations use transform/opacity only, never width/height/top/left
- Maximum 6 backdrop-filter elements visible simultaneously on mobile
- The floating assistant widget has domain restriction (tech only)

Reference this document for all design and architecture decisions.
```

---

## Appendix B: Glossary

| Term | Definition |
|---|---|
| SSG | Static Site Generation — HTML generated at build time |
| ISR | Incremental Static Regeneration — SSG with periodic revalidation |
| SSR | Server-Side Rendering — HTML generated per request on server |
| CSR | Client-Side Rendering — HTML generated in browser |
| Rive | Browser-based animation tool with interactive state machines |
| State Machine | Logic system defining how animation states transition |
| Glassmorphism | Frosted glass visual effect using backdrop-filter + transparency |
| JSON-LD | Structured data format embedded in `<script>` tags for Google |
| OG Image | Open Graph image shown when a URL is shared on social media |
| Glow | CSS drop-shadow/box-shadow using RGBA blue at low opacity |
| Run A | Spec extraction pipeline (structured specs from scraped data) |
| Run B | Experience extraction pipeline (real-life performance from transcripts) |
| Byte | Placeholder name for the cube character mascot |
| Tier | Access level: Guest → Free → Lite → Pro → Ultra |

---

*End of Document*

**Document maintained by:** Project Owner  
**For questions:** Refer to conversation history with Claude (April 2026)  
**Next review:** Before starting admin UI development
