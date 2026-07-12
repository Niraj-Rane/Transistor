---
target: Find my Phone (/find)
total_score: 30
p0_count: 0
p1_count: 1
timestamp: 2026-06-24T13-52-46Z
slug: frontends-user-frontend-src-app-find-page-tsx
---
# Critique — Find my Phone (`/find`)

## Design Health Score

| # | Heuristic | Score | Key Issue |
|---|-----------|-------|-----------|
| 1 | Visibility of System Status | 4 | Typing dots, staged recommend tracker, signal bar (gold at 90%), streaming text — exemplary |
| 2 | Match System / Real World | 3 | Plain language + ₹ + Qbit persona, but the "Buyer profile (debug)" rail leaks field names/raw JSON to end users |
| 3 | User Control and Freedom | 3 | Restart + editable custom answers + select-then-confirm, but no way to change one prior answer (full restart only) |
| 4 | Consistency and Standards | 3 | Cohesive after reskin; price color differs cross-page (gold hero on /phone vs ink on cards) |
| 5 | Error Prevention | 3 | Confirm-before-send, disabled input with hint on option-only cards |
| 6 | Recognition Rather Than Recall | 3 | Options as buttons, one question at a time, profile visible |
| 7 | Flexibility and Efficiency | 3 | Custom text + multi-select + early "Show my matches"; no keyboard option nav |
| 8 | Aesthetic and Minimalist Design | 3 | Clean light system; debug rail is non-minimal for end users; gold creeping past 10% budget |
| 9 | Error Recovery | 2 | Generic "Something went wrong." copy; empty-results case is good though |
| 10 | Help and Documentation | 3 | Intro greeting teaches the flow; no persistent contextual help |
| **Total** | | **30/40** | **Good** |

## Anti-Patterns Verdict

**LLM assessment:** Does NOT read as AI slop. The light editorial language (Fraunces display + Hanken body), committed navy/sapphire/gold palette, the Qbit persona, expandable rank-tinted cards, and the staged recommend tracker give it a real point of view. No eyebrow scaffolding, no hero-metric template, no identical card grids, no gradient text. Glass was removed in favor of solid light surfaces.

**Deterministic scan:** 1 finding on `/find` — `bounce-easing` at page.tsx:987 (`think-bounce` keyframe on the typing-indicator dots, `translateY(-4px)`). Borderline: a gentle typing-dot bob is a recognized convention, but it is true bounce easing and has no `prefers-reduced-motion` fallback. browse/phone/components scan clean (exit 0).

**Visual overlays:** unavailable — browser overlay skipped (dev server owns port 3001; second server would corrupt `.next`). Fallback: source review + CLI detector.

## Overall Impression
A genuinely good, characterful funnel that disappears into the task. The biggest opportunity isn't aesthetics — it's that two end-user-facing concerns ride along from the dev build: the raw debug panel and the loss of an explicit "top match" signal now that #1 is conveyed by color alone.

## What's Working
1. **System status is best-in-class.** Every async beat is visible — typewriter streaming, the staged recommend tracker, the signal bar that turns gold at 90%. Users never wonder what's happening.
2. **Committed, on-brand identity.** Serif-for-headings / sans-for-everything discipline, sapphire surfaces, gold emphasis — it matches the landing page without putting display type on controls.
3. **Expandable cards reduce load.** First match open, rest collapsed to photo + name + variants + fit note — strong progressive disclosure.

## Priority Issues

- **[P1] Debug panel ships to end users.** The "Buyer profile (debug)" rail exposes raw JSON, `signal` score, and internal field names (`budget_band`, `open_query_text`) to real buyers. Undermines "Match real world" + "Minimalist". **Fix:** gate it behind a dev-only flag (env / query param), not always-on. **Command:** `$impeccable harden`
- **[P2] Top match is signalled by color alone.** Removing "#1" left rank conveyed only by gold-vs-blue tint — invisible to color-blind/screen-reader users (WCAG "don't rely on color alone"). **Fix:** add a small text/icon "Top match" label on the first card. **Command:** `$impeccable clarify`
- **[P2] Motion ignores `prefers-reduced-motion`.** The typewriter (`ChatBubble` setInterval) and `think-bounce` dots run regardless of the user's reduced-motion setting; the bounce dots also use tacky easing. **Fix:** instant text + opacity-pulse fallback under the media query; swap bounce for ease-out opacity. **Command:** `$impeccable animate`
- **[P2] Generic error copy.** "Something went wrong." doesn't tell users what to do. **Fix:** specific, recoverable messages (retry affordance, what failed). **Command:** `$impeccable clarify`
- **[P3] Gold is creeping past its 10% budget.** Title accent + sparkle + #1 border/tint + highlight labels + charger warning + hero price all use gold. **Fix:** demote a couple (e.g. highlight labels → ink) to keep gold rare. **Command:** `$impeccable colorize`

## Persona Red Flags

**Jordan (First-Timer):** Opens the funnel and sees a panel of `budget_band: —`, `open_query_text: null`, raw JSON. Confusing and trust-eroding even though collapsible. The funnel itself is clear, but the debug rail says "this is unfinished."

**Sam (Accessibility):** The top recommendation is distinguished only by gold tint — no text label, fails color-only guidance. Typewriter + bounce animations have no reduced-motion path. Question-option buttons need verified visible focus rings.

**Casey (Mobile):** Strong — composer sits in the thumb zone, session persists via sessionStorage across interruptions, results fall back to an inline list below `xl`. Touch targets adequate.

## Minor Observations
- Cross-page price color: gold on the /phone hero vs ink on grid/result cards — pick one role for "price".
- The left results rail uses a hardcoded `68px` spacer keyed to header height — fragile if the title size changes.
- No "edit a previous answer" — only full Restart; a back-one-step would help.

## Questions to Consider
- Should the debug panel exist in the shipped user funnel at all, or is it purely a dev affordance?
- Now that ranking is visual-only, what's the most honest way to say "this is your best match" in words?
- Is the gold doing too much work on the results screen?
