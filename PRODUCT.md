# Product

## Register

brand

## Users

Two audiences, weighted equally:

1. **Indian phone buyers** — everyday people trying to decide which phone to buy in
   the Indian market. They arrive unsure, often overwhelmed by spec sheets and
   conflicting advice. Context: browsing on mobile or desktop, low patience, high
   skepticism of "recommendation" sites that feel like ads. They need to understand
   *what this is* and *how to start* within seconds.
2. **Final-year project evaluators / the report** — examiners and readers of the
   author's final-year report. The landing page doubles as the showcase surface, so
   it must read as rigorous and credible in print and on screen.

The job to be done is the same for both: quickly grasp that Transistor gives an
honest, explainable, India-aware phone recommendation — and feel invited to try it.

## Product Purpose

Transistor (SpecAI) is an AI-driven phone recommendation and comparison platform for
the Indian market. Unlike a general chatbot, it runs a **deterministic** pipeline over
a **curated, structured catalog** of real phones with live ₹ pricing: a conversational
"Find my Phone" interview builds a typed buyer profile, then a fixed-weight ranking
pipeline (hard filter → vector search → weighted rerank → bounded soft-signal nudge)
returns a ranked, explainable shortlist. Users can also browse/filter the catalog or
compare phones side by side.

The landing page's job: make a first-time visitor understand what Transistor is, why
it's trustworthy (deterministic, neutral, India-aware, honest about trade-offs), and
how to navigate to the three things they can do — Search, Compare, Find my Phone —
then invite them to start. Success = the visitor "gets it" fast and clicks into the
product, and the page reads as distinctive and credible (not a template).

## Brand Personality

**Warm, honest, and clear — confident without being cold.** Three words: *trustworthy,
approachable, sharp.* The product is technically rigorous (deterministic, auditable),
but the surface should feel human and welcoming, not clinical or intimidating. A
custom **mascot** (3D-rendered in Blender) anchors the personality and gives the brand
a friendly, memorable face — the guide that walks you from "I don't know what to buy"
to a confident answer.

Voice: plain-spoken and candid. It tells you what your budget *can't* do as readily as
what it can. No hype, no jargon walls, no overselling. Friendly, never cutesy;
precise, never sterile.

## Anti-references

This must NOT look like:

- **A generic AI / SaaS template** — symmetric icon-in-box card grids, a tiny
  tracked uppercase eyebrow above every section, numbered section scaffolding by
  reflex, purple-gradient-on-white, hero-metric clichés. If it looks AI-generated,
  it has failed.
- **A flashy e-commerce storefront** — discount-banner energy, hard-sell styling,
  busy product-grid noise.
- **A cliché "AI chatbot" UI** — chat-bubble hero, sparkles everywhere, "ask me
  anything" framing. Transistor is a structured instrument, not a chat box.
- **The heavy dark dashboard** look of the rest of the Transistor app — this page is
  deliberately the light, welcoming front door. (Dark mode may be added later as an
  option; keep theming token-driven so it's easy.)
- **Generic typography** — the current Geist sans/mono pairing reads as default and
  characterless. The brand needs a distinctive, warmer type voice of its own.

## Design Principles

1. **Clarity first.** A newcomer must understand what Transistor is and how to
   navigate (Search / Compare / Find my Phone) within seconds. Comprehension and easy
   wayfinding beat cleverness every time.
2. **Honesty is the feature.** The product's edge is candor — deterministic,
   neutral (no paid placements), and willing to say what a budget can't deliver. The
   design should make that trustworthiness *felt*, not just claimed.
3. **Warm, not clinical.** Approachable and human — led by the mascot and a friendly
   voice — while still signaling rigor. Confidence without coldness.
4. **Distinctive on purpose.** Characterful type, a memorable mascot, and a layout
   with its own point of view. Never reads as a template or as AI slop.
5. **India-aware and grounded.** ₹ pricing, per-carrier 5G, festive-sale timing,
   value-in-segment — the design should surface that this is built for India, not a
   global model bolted on.

## Accessibility & Inclusion

Best-effort, not held to a formal WCAG bar, but with real care:

- Maintain readable contrast for body text and interactive elements (target AA-ish;
  the report context rewards legibility, and the brief explicitly wants strong
  text/background contrast on light surfaces).
- Honor `prefers-reduced-motion` for every animation (non-negotiable per the brief).
- Keep theming token-driven so a future optional dark mode is straightforward.
- Don't rely on color alone to convey meaning.
