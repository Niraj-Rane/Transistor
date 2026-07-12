"""
core/constants.py — Enums, question bank IDs, signal weights.

Single source of truth for all constrained enum values that must match the DB
CHECK constraints in user.buyer_profiles. Pydantic validation against these
enums is the firewall that prevents hallucinated LLM values from reaching the DB.

Phase U1: BuyerProfile enums + SIGNAL_WEIGHTS
Phase U2: QUESTION_PRIORITY + question ID constants (added in question_bank.py)
"""

from __future__ import annotations

from typing import Literal

# ── Budget band ───────────────────────────────────────────────────────────────
# Must match: CHECK (budget_band IN ('affordable','budget','mid','flagship_killer','flagship'))
# INR bands:
#   affordable      0 – 15,000
#   budget      15,000 – 25,000
#   mid         25,000 – 50,000
#   flagship_killer 50,000 – 80,000
#   flagship    80,000 – (no ceiling)
BudgetBand = Literal[
    "ultra_budget",
    "budget",
    "midrange",
    "premium_midrange",
    "flagship_killer",
    "flagship",
    "ultra_flagship",
]

BUDGET_BAND_RANGES: dict[str, tuple[int, int | None]] = {
    "ultra_budget":     (0,       7_000),
    "budget":           (7_000,   15_000),
    "midrange":         (15_000,  25_000),
    "premium_midrange": (25_000,  45_000),
    "flagship_killer":  (45_000,  80_000),
    "flagship":         (80_000,  120_000),
    "ultra_flagship":   (120_000, None),
}

# ── Realistic capability ladder per band (constraint relaxation) ──────────────
# What a phone in each budget band CAN realistically offer in India. Used by the
# relaxation engine to (a) detect aspirational over-spec'd requests (e.g. 7 years
# of OS updates at a midrange budget) and (b) decide which constraint is the most
# over-spec'd and should relax first. These are the *ceilings that are realistic*
# for the band, not hard limits — a phone exceeding them is welcome, but the user
# should not be left with zero results for demanding more than the band can give.
#
# os_update_years: realistic max OS-version updates a phone in this band ships with.
# storage_gb:      realistic max BASE/common storage a phone in this band offers.
BAND_REALISTIC_OS_UPDATE_YEARS: dict[str, int] = {
    "ultra_budget":     1,
    "budget":           2,
    "midrange":         3,
    "premium_midrange": 4,
    "flagship_killer":  5,
    "flagship":         6,
    "ultra_flagship":   7,
}

BAND_REALISTIC_STORAGE_GB: dict[str, int] = {
    "ultra_budget":     64,
    "budget":           128,
    "midrange":         256,
    "premium_midrange": 256,
    "flagship_killer":  512,
    "flagship":         512,
    "ultra_flagship":   1024,
}

# Storage tier ladder (GB), ascending. The relaxation engine steps DOWN this
# ladder one tier at a time when storage is the most over-spec'd constraint.
STORAGE_TIERS_GB: tuple[int, ...] = (64, 128, 256, 512, 1024)

# Battery capacity tier ladder (mAh), ascending. The three funnel picks map to
# the thresholds High>6800 / Moderate 4800 / Decent 4000 (anchored to real
# phones). The relaxation engine steps DOWN High→Moderate→Decent→off when battery
# is the most over-spec'd constraint.
BATTERY_TIERS_MAH: tuple[int, ...] = (4000, 4800, 6801)

# Realistic max battery capacity (mAh) typical for each band, for over-spec
# detection. Lower bands often have BIG batteries (budget phones prioritise it),
# so this is less about "can't afford" and more about availability; kept modest
# so a "High battery" ask is rarely flagged as over-spec'd.
BAND_REALISTIC_BATTERY_MAH: dict[str, int] = {
    "ultra_budget":     6801,
    "budget":           6801,
    "midrange":         6801,
    "premium_midrange": 4800,
    "flagship_killer":  4800,
    "flagship":         4800,
    "ultra_flagship":   4800,
}

# Floors the relaxation engine will never go below (last-resort values before it
# starts relaxing brand). update-years floor of 1, storage floor of the smallest
# tier. (Updates can also relax to 0 meaning "don't filter on updates at all".)
RELAX_MIN_UPDATE_YEARS_FLOOR: int = 1
RELAX_MIN_STORAGE_FLOOR_GB: int = 64

# ── Feasibility / over-ask warning thresholds ─────────────────────────────────
# Used by feasibility_service to warn the user (inline, at the conflicting turn)
# when a choice realistically can't be met at their stated budget. These DO NOT
# change the profile or the relaxation engine — they only drive an honest,
# in-conversation heads-up so the user isn't surprised by the results later.
#
# Only HARD-capability axes are checked (things a budget genuinely can't buy):
# update-years, storage, battery, rich-AI features, and exotic form factors.
# Reasonable-at-any-budget axes (camera, performance, ISP, usage) are NEVER
# flagged — wanting a good camera on a budget is a normal, satisfiable wish.

# Lowest band at which "rich AI features" (ai_importance == 'important') is
# realistic. On-device AI suites (Galaxy AI, Gemini-grade features, etc.) are a
# premium-midrange-and-up reality in India; asking for them below this is flagged.
AI_FEATURES_MIN_BAND: str = "premium_midrange"

# Lowest band at which a foldable / flip phone realistically exists. Foldables
# start around the flagship-killer price in India; asking for one below this is
# flagged. (form_factor 'fold' / 'flip' both gated by the same floor.)
FOLDABLE_MIN_BAND: str = "flagship_killer"

# Ordered band ranking, cheapest → most expensive, for "is band X at least Y?"
# comparisons in the feasibility checks. Index = relative price tier.
BAND_ORDER: tuple[str, ...] = (
    "ultra_budget",
    "budget",
    "midrange",
    "premium_midrange",
    "flagship_killer",
    "flagship",
    "ultra_flagship",
)

# ── Primary use ───────────────────────────────────────────────────────────────
# Must match: CHECK (primary_use IN ('gaming','camera','social','work','general','student'))
PrimaryUse = Literal["gaming", "camera", "social", "work", "general", "student"]

# ── Performance priority ──────────────────────────────────────────────────────
# Must match: CHECK (performance_priority IN ('performance','battery','balanced'))
PerformancePriority = Literal["performance", "battery", "balanced"]

# ── Camera importance ─────────────────────────────────────────────────────────
# Must match: CHECK (camera_importance IN ('critical','important','not_priority'))
CameraImportance = Literal["critical", "important", "not_priority"]

# ── Form factor ───────────────────────────────────────────────────────────────
# Must match: CHECK (form_factor IN ('standard','fold','flip'))
FormFactor = Literal["standard", "fold", "flip"]

# ── Conversation status / phase ───────────────────────────────────────────────
# Must match conversations table CHECK constraints
ConversationStatus = Literal["active", "completed", "abandoned"]
ConversationPhase  = Literal["funnel", "recommendation", "qa"]
ConversationType   = Literal["preference", "query"]

# ── Message role ──────────────────────────────────────────────────────────────
MessageRole = Literal["user", "assistant", "system"]

# ── Q&A routing labels ────────────────────────────────────────────────────────
# Must match the user.messages.qa_intent CHECK constraint. 'followup'/'new_search'
# are the post-recommendation Q&A intents; the two 'midfunnel_*' values tag
# free-text asides typed into the always-open chat bar DURING the funnel
# (a question the user asked vs. a new requirement they stated).
QAIntent = Literal[
    "followup",
    "new_search",
    "midfunnel_question",
    "midfunnel_requirement",
]

# ── Signal score weights (compute_signal_score in profile_service.py) ─────────
# Points awarded per filled profile slot / extra-preference key.
#
# Weights are DIFFERENTIATED by channel importance (not flat):
#   HARD filters (budget, brand, storage/RAM, longevity, OS) carry the MOST
#     weight — they decide which phones even qualify.
#   SOFT/reranker signals (battery, durability, ISP, AI) carry MEDIUM weight.
#   EMBEDDING signals (use, perf, camera*, software, display) carry LOWER weight
#     individually (there are many of them, and they refine rather than gate).
#
# `open_query_text` does NOT score (Phase 1) — its value is realized only via the
# slots it lets the LLM pre-fill.
#
# With FUNNEL_MIN_QUESTIONS=12 the FLOOR drives stopping, so the score is mainly
# a progress signal now; the weights still sum past 100 across all questions, and
# compute_signal_score clamps to 100.
SIGNAL_WEIGHTS: dict[str, int] = {
    # ── HARD filters (highest) ──
    "budget_band":              16,
    "brand_include_or_exclude": 12,
    "min_storage":              12,  # storage_ram (storage only; RAM is via performance_priority)
    "min_update_years":         10,  # longevity
    "os_preference":            10,  # os_pref
    # ── SOFT / reranker (medium) ──
    "charging_pref":             7,  # battery question: charging-speed pick
    "durability_priority":        7,
    "isp":                       6,
    "camera_importance":         7,
    # ── EMBEDDING (lower, many of them) ──
    "primary_use":               6,
    "performance_priority":      5,
    "camera_usage":              4,
    "camera_style":              4,
    "min_battery_capacity":      4,  # battery question: capacity pick (hard filter)
    "display_pref":              3,
    "ai_importance":             3,
    # special_requirements: free-text closer — no signal weight.
}
# The set of extra_preferences keys that contribute to the signal score, so
# compute_signal_score can iterate them without hardcoding.
SIGNAL_EXTRA_PREF_KEYS: tuple[str, ...] = (
    "min_storage",
    "min_update_years",
    "os_preference",
    "camera_usage",
    "camera_style",
    "min_battery_capacity",
    "charging_pref",
    "charger_required",
    "durability_priority",
    "display_pref",
    "isp",
    "ai_importance",
)


# ── Phase 3 reranker: graded tier → [0,1] score maps ──────────────────────────
# These map the DETERMINISTIC tier strings produced by the Run C inference engine
# (pipeline.inferred_specs) onto a [0,1] desirability score. The vocabularies are
# taken verbatim from the inference rule groups — any tier not listed falls back
# to a neutral 0.5 in the reranker (never a crash). Unknown / null → neutral.
#
# These feed the BOUNDED SOFT-SIGNAL NUDGE only (±RERANK_SOFT_NUDGE_CAP), never
# the headline 4-way blend (semantic/budget/recency/support).

# 5G per-carrier compatibility (jio_5g_tier / airtel_5g_tier / vi_5g_tier / bsnl_5g_tier)
# Source: inference_rules_group_a (excellent|very_good|good|basic|incompatible)
FIVE_G_TIER_SCORE: dict[str, float] = {
    "excellent":    1.00,
    "very_good":    0.80,
    "good":         0.60,
    "basic":        0.35,
    "incompatible": 0.00,
}

# Battery endurance in segment (endurance_tier_in_segment)
# Source: inference_rules_group_d (excellent|good|weak) + percentile tiers.
ENDURANCE_TIER_SCORE: dict[str, float] = {
    "exceptional": 1.00,
    "excellent":   0.90,
    "good":        0.70,
    "average":     0.50,
    "weak":        0.25,
    "poor":        0.10,
}

# Charging speed (charging_speed_tier)
# Source: inference_rules_group_d (ultra_fast|very_fast|fast|moderate|slow|unknown)
CHARGING_TIER_SCORE: dict[str, float] = {
    "ultra_fast": 1.00,
    "very_fast":  0.85,
    "fast":       0.65,
    "moderate":   0.45,
    "slow":       0.20,
    "unknown":    0.50,
}

# Main camera hardware (main_camera_hw)
# Source: inference_rules_group_e (flagship|premium|standard|basic)
CAMERA_HW_TIER_SCORE: dict[str, float] = {
    "flagship": 1.00,
    "premium":  0.80,
    "standard": 0.55,
    "basic":    0.30,
}

# Optical zoom (zoom_capability)
# Source: inference_rules_group_e (exceptional|very_good|good|basic|none)
ZOOM_TIER_SCORE: dict[str, float] = {
    "exceptional": 1.00,
    "very_good":   0.85,
    "good":        0.65,
    "basic":       0.40,
    "none":        0.20,
}

# Build material (build_material_tier) — durability proxy.
# Source: inference rule groups (premium|glass|metal|...|plastic).
BUILD_TIER_SCORE: dict[str, float] = {
    "premium":  1.00,
    "glass":    0.85,
    "metal":    0.80,
    "hybrid":   0.60,
    "standard": 0.50,
    "plastic":  0.35,
    "basic":    0.25,
}

# Display durability (display_durability)
# Source: inference_rules_group (premium|standard|basic).
DISPLAY_DURABILITY_SCORE: dict[str, float] = {
    "premium":  1.00,
    "enhanced": 0.80,
    "standard": 0.55,
    "basic":    0.30,
    "none":     0.20,
}

# IP-rating tier (ip_resistance.ip_tier jsonb) — durability proxy.
IP_TIER_SCORE: dict[str, float] = {
    "premium":  1.00,
    "good":     0.75,
    "basic":    0.45,
    "splash":   0.35,
    "none":     0.15,
}

# Software cleanliness (software_cleanliness) — used to match the Android skin
# preferences (os_preference) that are NOT hard-filtered. The user's os_preference
# enum is mapped to a target cleanliness position [0,1]; the phone's cleanliness
# tier is mapped to the same axis; the nudge rewards small distance. The exact
# inference vocabulary (e.g. "near_clean") is mapped tolerantly — unknown → 0.5.
SOFTWARE_CLEANLINESS_POSITION: dict[str, float] = {
    "stock":       1.00,
    "near_stock":  0.90,
    "near_clean":  0.85,
    "clean":       0.80,
    "light":       0.65,
    "moderate":    0.50,
    "feature_rich":0.40,
    "heavy":       0.25,
    "bloated":     0.10,
}

# User os_preference enum → target position on the same cleanliness axis.
# (ios is handled by the hard filter, not here; no_preference → no nudge.)
OS_PREFERENCE_TARGET_POSITION: dict[str, float] = {
    "stock_clean":        1.00,
    "clean_light":        0.80,
    "clean_feature_rich": 0.55,
    "rich_with_bloat":    0.30,
    "lean_with_bloat":    0.20,
}
