# Transistor — User-Side Recommendation Funnel: Handoff (Phase 2b COMPLETE → Phase 3 NEXT)

**Date:** 2026-06-16
**Status:** Conversational "Find my phone" funnel is FULLY BUILT and verified working end-to-end through profile-building. Q&A is complete. Profile now builds richly and correctly. **Ready to start Phase 3 (scoring/ranking upgrade).**

This document continues a long multi-session build. Prior transcripts (in `/mnt/transcripts/` on the Claude side, not on disk):
- `2026-06-15-20-12-47-transistor-reco-funnel-phase2b.txt`
- `2026-06-15-10-48-33-transistor-user-frontend-reco-engine.txt`
- `2026-06-14-19-27-57-transistor-user-side-build.txt`

---

## PROJECT LAYOUT (verbatim paths)

- Admin backend: `D:\Transistor\Backends\admin_backend\`
- User backend: `D:\Transistor\Backends\user_backend\` (port **8001**)
- Admin frontend: `D:\Transistor\Frontends\Admin_frontend\` (port 3000)
- User frontend: `D:\Transistor\Frontends\User_frontend\` (Next.js 14.2.35, React 18, port **3001**) — **open via `localhost:3001` NOT 127.0.0.1** (CORS)
- Supabase project ID: `wpdnncabcyoelslhtqub`
- Migration log (append every migration): `D:\Transistor\context_files\Database_migration.md`
- Schemas: public, mobile_specs, pipeline, embeddings, user, catalog
- Only **1 phone committed**: Motorola Edge 50 Fusion, model_id=6 (₹25,999 base 8+128, ₹27,999 12+256)
- Brands in `public.brands` — ONLY 5 exist: Apple(3), Google(5), Motorola(4), Samsung(1), Vivo(2)

## STACK / MODELS
- FastAPI, Supabase (Postgres + Storage), Python 3.11, Gemini for LLM.
- Reasoning model: `gemini-2.5-flash`. Classifier: `gemini-2.5-flash-lite`. Embeddings: `gemini-embedding-001` (768-dim, L2-normalized, in `embeddings.phone_embeddings`).
- KNN RPC: `embeddings.search_phones_by_vector(query_vector vector, candidate_ids bigint[], probes integer, result_limit integer)` — EXISTS, matches code. (Doc's `match_phone_embeddings` name is STALE/wrong.)

## RECURRING TOOL ISSUE
Filesystem MCP `edit_file` intermittently fails "could not find exact match" on lines containing em-dashes / box-drawing chars (the `──` comment rules), because the dash COUNT varies. Workaround: anchor edits on unique dash-free code lines (e.g. a function signature), not on comment banners. The MCP has also hard-timed-out (4 min) occasionally then recovered.

---

## WHAT THE FUNNEL DOES (current architecture)

Conversational "Find my phone" flow at `/find`:
1. **Greeting** (frontend-rendered, 4 bubbles): greeting → who I am ("Qbit, your personal phone-finding assistant") → purpose (build your "Ideal Phone" profile, then match) → the job + offer ("if you know what you want tell me; if not I'll ask questions").
2. **Open query** (free text) → `POST /conversation/start` returns prompt text; user's text → `POST /conversation/turn` (turn_type=open_query). LLM `parse_open_query` pre-fills slots. A **domain pre-check** (Flash-Lite) runs first; off-topic → canned refusal.
3. **Funnel turns** → deterministic `next_question` + `check_funnel_status` (pure Python, LLM never decides stopping). Each turn: apply answer → recompute signal → return next question card or ready_to_recommend.
4. **Show my matches** → `POST /recommend` → shortlist cards.
5. **Q&A** → `POST /conversation/qa` (followup grounded answer OR new_search re-runs pipeline & swaps shortlist).

**Invariant:** the LLM never decides when to stop or which slot to fill next. That's `next_question()` and `compute_signal_score()` — plain Python. The LLM only does: parse_open_query, make_acknowledgement, rephrase_question, domain_precheck, Q&A.

---

## ENDPOINT CONTRACTS (authoritative, from code)

- `POST /conversation/start` body `{session_uuid?}` → `{session_uuid, conversation_id, first_question}`. 5/min. Greeting rendered by FRONTEND; backend returns only open-query prompt text.
- `POST /conversation/turn` body `{conversation_id, turn_type:"open_query"|"follow_up", question_id?, answer_option?, answer_options?(list — multi-select), custom_text?}` → `{acknowledgement, question_card|null, profile, ready_to_recommend, signal_score, refused?}`. 30/min.
  - open_query needs custom_text; follow_up needs question_id + (answer_option | answer_options | custom_text).
- `POST /recommend` body `{conversation_id}` → `{recommendation_id, mode, query_string, candidate_count, shortlist[]}`.
- `POST /conversation/qa` body `{conversation_id, message}` → `{answer, route, action?, notice?, post_reco_turns, +shortlist/recommendation_id/mode on new_search}`.
- question_card shape: `{question_id, text, options:[{id,label}], allow_custom, custom_placeholder, multi_select}`.
- shortlist item: `{model_id, model_name, brand_name, launch_price, image_url, similarity, budget_fit, recency, support_runway, blended_score, is_cold_start, explanation?}`.

---

## KEY FILES (user_backend)

- `app/core/models.py` — `BuyerProfile` pydantic model. Has typed slots (budget_band/min/max, primary_use, performance_priority, camera_importance, brand_include/exclude, form_factor, intent_summary, open_query_text, questions_asked, signal_score) PLUS **`extra_preferences: dict`** (Phase 2b — jsonb). `to_db_patch` always writes extra_preferences; `from_db_row` reads it. Model config `extra="ignore"`.
- `app/core/constants.py` — enums (must match DB CHECK constraints), `BudgetBand` Literal, `BUDGET_BAND_RANGES`, `SIGNAL_WEIGHTS`, `SIGNAL_EXTRA_PREF_KEYS`.
- `app/core/config.py` — tunables (env-overridable).
- `app/services/question_bank.py` — 17-question bank (data), grouping, ordering.
- `app/services/conversation_engine.py` — next_question, _is_question_needed, apply_answer, _parse_custom, check_funnel_status, parse_open_query, make_acknowledgement, rephrase_question.
- `app/services/profile_service.py` — apply_profile_patch (DEEP-merges extra_preferences), compute_signal_score, load/persist.
- `app/services/safety_service.py` — domain_precheck (broadened prompt), spend cap, canned refusal.
- `app/api/conversation.py` — start + turn endpoints; TurnRequest has answer_options.
- `app/repositories/profile_repository.py` — writes patch dict directly (jsonb auto-serialized).
- Frontend: `D:\Transistor\Frontends\User_frontend\src\app\find\page.tsx` (the whole funnel UI), `src/lib/types.ts`, `src/lib/userApi.ts`.

---

## THE 17-QUESTION BANK (question_bank.py)

5 TYPED (fill BuyerProfile columns) + 12 fill `extra_preferences` jsonb (no per-field migration needed):

| id | fills | channel | multi? | custom? |
|----|-------|---------|--------|---------|
| budget | budget_band/min/max | HARD | no | yes (parse_custom_budget) |
| brand | brand_include/exclude | HARD | **YES** | yes |
| storage_ram | extra.min_ram, min_storage | HARD | no | no |
| longevity | extra.min_update_years | HARD | no | no |
| os_pref | extra.os_preference | HARD | no | no |
| primary_use | primary_use | embedding | no | no |
| perf_battery | performance_priority | — | no | no |
| camera | camera_importance | reranker | no | no |
| camera_usage | extra.camera_usage | embedding | no | no |
| camera_style | extra.camera_style | embedding | no | no |
| software_pref | extra.software_pref | embedding | no | no |
| battery | extra.battery_priority | reranker | no | no |
| durability | extra.durability_priority | reranker | no | no |
| display_pref | extra.display_pref | embedding | no | no |
| isp | extra.isp | reranker | no | no |
| ai_features | extra.ai_importance | embedding | no | no |
| special_requirements | extra.special_requirements | embedding free-text | no | yes (closer) |

**Brand question:** `multi_select: True`, options = `br_all` ("All / No preference" → fills all 12 brand names) + 12 individual brands: Apple, Samsung, Motorola, Vivo, Oppo, Google, OnePlus, Realme, Xiaomi (Redmi → stored "Xiaomi"), Nothing, Poco, iQOO. **NOTE: only 5 brands exist in DB; the other 7 are aspirational (selecting them alone → zero hard-filter results until catalog grows). Flagged & accepted.**

**Camera_style** options have NO brand names (was "Pixel/iPhone style" / "Samsung/Vivo style" — removed): now just "Natural & true-to-life" / "Punchy & vivid, social-ready" / "No preference".

**Ordering** (`build_question_order(seed)`): HARD_QUESTIONS fixed first (budget→brand→storage_ram→longevity→os_pref), then SOFT_EMBEDDING_QUESTIONS **shuffled** (seeded by stable md5 of conversation_id → stable within a conversation, varies between), then CLOSER_QUESTION (special_requirements) last. `_order_seed(profile)` = `int(md5(conversation_id)[:8],16)`. `QUESTION_PRIORITY` kept as back-compat constant.

`question_card(question, display_text)` exposes `multi_select`.

---

## STOPPING LOGIC (check_funnel_status in conversation_engine.py)

Order of checks:
1. If `questions_answered < FUNNEL_MIN_QUESTIONS (=12)` and there's a next question → keep asking.
2. **Mandatory questions** forced before any stop, regardless of signal: loop over `("primary_use", CLOSER_QUESTION)` — if unanswered & needed, return it. (**primary_use is now MANDATORY** — was getting left null; this guarantees it + special_requirements always asked.)
3. If `next_question` is None → ready.
4. If `signal_score >= SIGNAL_THRESHOLD (=80)` → ready.
5. Else → next question.

**Config (config.py):** `FUNNEL_MIN_QUESTIONS=12`, `FUNNEL_MAX_QUESTIONS=13`, `SIGNAL_THRESHOLD=80`, `BUDGET_HEADROOM=0.15`, `REPHRASE_ENABLED=true`, `REPHRASE_PROBABILITY=0.5`, `REPHRASE_TIMEOUT_S=2.5`, `RERANK_WEIGHTS={"semantic":0.65,"budget":0.15,"recency":0.12,"support":0.08}`, `KNN_PROBES=10`, `QA_SOFT_CAP=6`, `QA_HARD_CAP=10`, `DAILY_LLM_CALL_CAP=10000`.

So in practice the funnel asks ~12-13 questions, hard filters always first, soft/embedding shuffled, primary_use + special_requirements guaranteed. Signal is now mostly a progress indicator (floor drives stopping).

---

## SIGNAL WEIGHTS (constants.py — DIFFERENTIATED, not flat)

compute_signal_score clamps to 100. open_query_text does NOT score (only the slots it pre-fills do).
- HARD (highest): budget_band 16, brand_include_or_exclude 12, min_ram 12, min_update_years 10, os_preference 10.
- SOFT/reranker (medium): battery_priority 7, durability_priority 7, camera_importance 7, isp 6.
- EMBEDDING (lower): primary_use 6, performance_priority 5, camera_usage 4, camera_style 4, software_pref 4, display_pref 3, ai_importance 3.
- special_requirements: NO weight (free-text closer).
`SIGNAL_EXTRA_PREF_KEYS` tuple lists the extra_preferences keys that score; compute_signal_score iterates it.

---

## REPHRASING (rephrase_question)
- `REPHRASE_ENABLED=true`. Probability-gated: `if random.random() > REPHRASE_PROBABILITY: return base_text` (~50% rephrased).
- Wrapped in `asyncio.wait_for(..., timeout=REPHRASE_TIMEOUT_S=2.5)` → falls back to base_text on timeout, so a slow Gemini call never stalls a turn. (`import asyncio` added at top of conversation_engine.py.)

---

## DOMAIN PRE-CHECK (safety_service.py)
The classifier prompt was too narrow ("Is this about smartphones?") and rejected cooperative openers like "I don't know, ask me questions" as off_topic. **REWRITTEN** to understand it's screening the first message to a phone-finder that leads with questions: explicitly treats "I don't know / you decide / just ask me / help me choose / surprise me / hi" as on_topic; only rejects clearly unrelated subjects (cooking, math, politics, code) or role-break attempts. **Verified:** "I want to complete my homework" → correctly refused; "i have no idea" → correctly proceeds.

---

## FRONTEND (page.tsx) — current UX

**Layout:** `h-screen` fixed, no page scroll. Single centered conversation column (`max-w-3xl mx-auto`) + debug panel as `hidden lg:flex w-80 h-full` right column. Chat stream is the ONLY scroll region. Interaction zone pinned at bottom of conversation column. (NOTE: user tried two-column-pair / full-height-panel variants and REVERTED to this. Don't re-attempt the centering rework unless asked.)

**Select-then-confirm (cautious):** Options do NOT send on tap. Tapping selects (highlights); a **Confirm** button appears; only Confirm sends. `selected` state lifted to parent `FindPage` (reset in `applyTurn`). `confirmCard()` routes single→answerOption, multi→answerOptions.

**Multi-select brand:** checkboxes (Check icon), "N selected" count, Confirm. `answerOptions(ids, label)` POSTs `answer_options` list.

**Always-visible bottom input bar:** The text input is ALWAYS pinned at the bottom. Options (question card) render ABOVE it. Behaviour by context (`sendBottomBar`, `bottomPlaceholder`, `bottomInputActive`):
- open-query stage → sends opener.
- results/qa phase → sends Q&A.
- active card with allow_custom (brand, budget, special_requirements) → sends custom answer; card shows hint "…or type your own answer in the box below."
- active card option-only (primary_use, perf, camera, etc.) → input DISABLED/greyed, placeholder "Tap an option above to answer."
`Composer` got a `disabled?` prop (greys input + blocks Enter/send).

**Q→A in chat:** when answered, the question text is pushed into the stream (assistant) then the answer (user), so transcript reads Q→A→acknowledgement. ThinkingBubble (animated dots) shows while busy.

**Debug panel (`ProfileDebugPanel`):** shows typed slots + an "extended preferences" group (extra_preferences entries) + raw JSON. Expanded by default. `extra_preferences?` added to frontend BuyerProfile type. `QuestionCard` type has `multi_select?`.

**Q&A `sendQa`:** handles followup (push answer) AND new_search (swap shortlist, setPhase results, empty-result message). force_new_conversation → notice.

---

## MIGRATIONS APPLIED THIS PHASE (all logged in Database_migration.md)
- `phase2a_budget_bands_and_extra_prefs`: dropped+recreated `buyer_profiles_budget_band_check` for **7 bands** (ultra_budget<7k, budget 7-15k, midrange 15-25k, premium_midrange 25-45k, flagship_killer 45-80k, flagship 80k-120k, ultra_flagship >120k); added `extra_preferences jsonb NOT NULL DEFAULT '{}'`.
- (Earlier session) `grant_user_backend_rw_to_authenticator`, `grant_anon_authenticated_rw_user_schema` (DEV/MVP looseness — anon can write user schema; PRODUCTION TODO: mint real user_backend_rw JWT + REVOKE), router double-prefix fix, PostgREST embed alias fix.

**STANDING RULE:** Tell Sanket before applying any DB migration; append every migration to `Database_migration.md` (newest at END, anchor on prior catalog rollback block).

---

## VERIFIED WORKING (last test)
Open query "i want a phone with decent battery and fast enough charging, a clean UI, and a cool looking phone" → built a full profile: budget midrange (15-25k), primary_use general, performance balanced, brand_include [Samsung, Motorola, Nothing, OnePlus], 12 questions asked, signal 100, extra_preferences fully populated incl. special_requirements free text ("10x zoom + dual stereo speakers"). primary_use correctly filled. Off-topic homework request correctly refused.

---

## DATA FOUNDATION FOR PHASE 3 (verified earlier via Supabase MCP)
- `mobile_specs.os_and_security` HAS `os_update_years` + `security_update_years` (longevity CAN be a hard filter).
- `pipeline.inferred_specs` is RICH — backs nearly every desired field: jio/airtel/vi/bsnl_5g_tier, india_4g_coverage, has_low_band_4g, chipset_tier, gaming_tier_*, ram_tier_in_segment, multitasking_longevity, ecosystem_depth/profile, endurance_tier_*, charging_speed_tier, charger_in_box, main_camera_hw, camera_versatility, zoom_capability, video_capability, build_material_tier, display_durability, ip_resistance, portability, panel_class, outdoor_visibility, hdr_effective, refresh_rate_class, multimedia_tier, software_cleanliness, os_update_years, security_update_years, use_case_fitness, target_audience.
- Run B usable experiences filter: `is_suppressed=false AND is_superseded=false AND confidence>=0.75` (57 rows for model_id=6).
- Hard-filter FK `fk_variant_phone` (variant→phones) exists; PostgREST embed depends on it.

## REENGINEERED FUNNEL CHANNELS (3 usable ranking channels)
- **HARD filter** (mobile_specs WHERE → drops candidates): budget, brand, min_ram/min_storage, longevity (os_update_years), os_preference, IP rating, form factor.
- **RERANKER term** (numeric from inferred_specs + weight): battery_priority, durability_priority, camera_importance, isp (5G band match).
- **EMBEDDING text** (shapes similarity via query_composer): primary_use, software_pref, camera_usage/style, display_pref, ai_importance, special_requirements free text.

## SCORING REFERENCE DOC
`user_backend_system_design_v2.md` (uploaded earlier; read via container `view` only — Filesystem MCP scoped to D:\Transistor so it can't see it). v2.0 April 2026, RICHER scoring than the built reranker. Key sections:
- §9.3 **TWO-PEAK India recency**: Peak1 6wk-3mo=0.85, valley 3-9mo=0.75, Peak2 9-15mo=0.90, decay after, >48mo hard-excluded. (recency weight 0.20 in doc vs 0.12 built).
- §9.4 **support multiplier** 0.5-1.15 by update-years remaining.
- §9.5 **sale-season ×1.15** (Diwali/BBD/Republic/Independence).
- §9.6 user segments (SKIP per decision).
Built reranker is SIMPLER: linear recency (≤12mo=1.0 → 0 at 36mo) in `cold_start_ranker.py`/`reranker.py`, weights semantic0.65/budget0.15/recency0.12/support0.08.

---

## ============ PHASE 3 — NEXT (NOT STARTED) ============

Wire the collected profile (esp. extra_preferences) into ACTUAL ranking. Currently the new fields are collected, stored, and scored toward signal, but DO NOT affect ranking yet.

1. **Hard filters** (hard_filter_service): apply min_ram, min_storage, min_update_years (os_update_years), os_preference, brand_include, budget band. Budget filter is band-aware (see #4).
2. **Reranker terms** (reranker.py): add terms for battery_priority, durability_priority, camera_importance, isp (5G band compatibility per carrier — Jio n28/n78/n41/n5, Airtel n78/n1/n3/n40/n38/n8, Vi/BSNL variants). Rebalance weights (currently 0.65/0.15/0.12/0.08).
3. **Embedding query** (query_composer): fold primary_use, software_pref, camera_usage/style, display_pref, ai_importance, special_requirements free text into the KNN query string.
4. **Band-aware price-fit**: when user picked a BAND → full 1.0 anywhere in-band, down-rank only in 15% headroom above; open-ended top band = 1.0 in-band. When user gave a PRECISE number → ideal = budget_max*0.85, decay both directions. Needs a **`budget_is_precise` flag** (set when parse_custom_budget extracts an exact figure). 85%-of-target ONLY applies in the precise case.
5. **Apply v2-doc scoring model**: two-peak India recency, support multiplier (0.5-1.15), sale-season ×1.15. Skip user segments.
6. **Refactor prerequisite** (decided earlier, may already be partly done — VERIFY): extract spec-assembly from `products.py` endpoint into reusable `assemble_spec_json(client, model_id) -> dict`. User-side reads pre-assembled `cached_spec_json` (populated at commit time via commit_orchestrator hook; invalidated on writes + nightly cron). Admin side reads live/raw. Blob shape: `{"field":{"display":"≈630,000","raw":630000}}` for filterable; display-only for cosmetic.

## OTHER PENDING / OPTIONAL
- Latency ~7-8s/turn — make_acknowledgement runs every turn; could move to flash-lite or make optional.
- Debug panel hidden on <lg screens (dev-only, acceptable).
- PRODUCTION TODO: mint real user_backend_rw JWT + REVOKE anon/authenticated writes on user schema (rollback in migration log).
- The 7 aspirational brands have no phones — Phase 3 hard filter will return empty if only those are picked. Fine until catalog grows.

## STANDING RULES
- Verify actual DB/code state, don't assume. Surgical edits preferred. Concise, verification-first.
- Always restart user backend after backend code/config changes (or rely on --reload).
- Tell Sanket before any migration; log every migration in Database_migration.md.
- Cross-references Claude + ChatGPT as auditors.
- Team: Niraj Rane, Swapnali Pimpare, Aditi Rakh; guides Mrs. Abha Pathak, Mrs. Tejaswini Mali. Final-year Computer Engineering project (NCIRPIS-2026).
