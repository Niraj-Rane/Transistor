"""
Task U2.1 — The Question Bank (Phase 2b expanded)

Fixed question bank encoded as data. Each question carries:
  - id:          unique string used in questions_asked tracking
  - fills:       which BuyerProfile fields this question populates
  - base_text:   the canonical question text (may be rephrased by U3)
  - options:     list of options, each with id, label, and a structured value dict
                 that is directly merged into BuyerProfile on selection
  - allow_custom: whether a free-text entry is accepted
  - custom_placeholder: hint text for the custom input

Option values are structured dicts that map directly to BuyerProfile fields.
An option with value={} means "no preference / skip" — no profile field is set.

PHASE 2b: the 5 original questions fill TYPED BuyerProfile columns (budget_band,
primary_use, performance_priority, camera_importance, brand_*). The 10 new
questions fill the `extra_preferences` jsonb dict instead, so no per-field
migration is needed. Their option values are shaped as
    {"extra_preferences": {"<field>": <value>}}
which profile_service.apply_profile_patch DEEP-MERGES into the existing dict.

Channel of each new field (how it influences ranking — wired in Phase 3):
  HARD FILTER : min_ram, min_storage, min_update_years, os_preference
  RERANKER    : battery_priority, durability_priority, isp, charger_required
  EMBEDDING   : camera_usage, camera_style, software_pref, display_pref,
                ai_importance  (+ the free-text special_requirements)

Brand names are aligned to public.brands.brand_name values confirmed in the DB:
  Apple, Google, Motorola, Samsung, Vivo

QUESTION_PRIORITY defines the gap-fill order (U2.2 next_question uses this).
"""

from __future__ import annotations

QUESTION_BANK: list[dict] = [
    # ── 1. Budget (TYPED) ─────────────────────────────────────────────────────
    {
        "id": "budget",
        "fills": ["budget_band", "budget_min", "budget_max"],
        "base_text": "What's your budget range?",
        "options": [
            {"id": "b1", "label": "Ultra budget, under ₹7k",
             "value": {"budget_band": "ultra_budget", "budget_min": 0, "budget_max": 7000}},
            {"id": "b2", "label": "Budget, ₹7–15k",
             "value": {"budget_band": "budget", "budget_min": 7000, "budget_max": 15000}},
            {"id": "b3", "label": "Midrange, ₹15–25k",
             "value": {"budget_band": "midrange", "budget_min": 15000, "budget_max": 25000}},
            {"id": "b4", "label": "Premium midrange, ₹25–45k",
             "value": {"budget_band": "premium_midrange", "budget_min": 25000, "budget_max": 45000}},
            {"id": "b5", "label": "Flagship killer, ₹45–80k",
             "value": {"budget_band": "flagship_killer", "budget_min": 45000, "budget_max": 80000}},
            {"id": "b6", "label": "Flagship, ₹80k–1.2L",
             "value": {"budget_band": "flagship", "budget_min": 80000, "budget_max": 120000}},
            {"id": "b7", "label": "Ultra flagship, above ₹1.2L",
             "value": {"budget_band": "ultra_flagship", "budget_min": 120000, "budget_max": None}},
            {"id": "b8", "label": "Not decided yet", "value": {}},
        ],
        "allow_custom": True,
        "custom_placeholder": "35k, or 30,000–50,000",
    },

    # ── 2. Primary use (TYPED, embedding) ─────────────────────────────────────
    {
        "id": "primary_use",
        "fills": ["primary_use"],
        "base_text": "What will you mainly use it for?",
        "options": [
            {"id": "u1", "label": "Gaming",              "value": {"primary_use": "gaming"}},
            {"id": "u2", "label": "Camera & photos",     "value": {"primary_use": "camera"}},
            {"id": "u3", "label": "Social media",        "value": {"primary_use": "social"}},
            {"id": "u4", "label": "Work & productivity", "value": {"primary_use": "work"}},
            {"id": "u5", "label": "All-round use",       "value": {"primary_use": "general"}},
            {"id": "u6", "label": "Student use",         "value": {"primary_use": "student"}},
        ],
        "allow_custom": True,
        "custom_placeholder": "editing videos, streaming, navigation…",
    },

    # ── 3. Performance level (TYPED) ─────────────────────────────────────
    # About chipset/RAM power, NOT a tradeoff against battery (the two aren't
    # inverse — battery is its own question).
    {
        "id": "perf_battery",
        "fills": ["performance_priority"],
        "base_text": "How much raw performance (speed & gaming power) do you need?",
        "options": [
            {"id": "p1", "label": "High — heavy gaming & demanding apps", "value": {"performance_priority": "performance"}},
            {"id": "p3", "label": "Balanced — capable but not extreme",    "value": {"performance_priority": "balanced"}},
            {"id": "p2", "label": "Just enough for smooth everyday use",  "value": {"performance_priority": "battery"}},
        ],
        "allow_custom": False,
    },

    # ── 4. Camera importance (TYPED, reranker) ────────────────────────────────
    {
        "id": "camera",
        "fills": ["camera_importance"],
        "base_text": "How much does camera quality matter?",
        "options": [
            {"id": "c1", "label": "It's the main thing",          "value": {"camera_importance": "critical"}},
            {"id": "c2", "label": "Important but not everything", "value": {"camera_importance": "important"}},
            {"id": "c3", "label": "Doesn't matter much",          "value": {"camera_importance": "not_priority"}},
        ],
        "allow_custom": False,
    },

    # ── 5. Brand (TYPED, hard filter) ─────────────────────────────────────────
    {
        "id": "brand",
        "fills": ["brand_include", "brand_exclude"],
        "base_text": "Any brand preference? (pick one or more, or choose All)",
        "multi_select": True,
        "options": [
            {"id": "br_all", "label": "All / No preference",
             "value": {"brand_include": ["Apple", "Samsung", "Motorola", "Vivo", "Oppo", "Google", "OnePlus", "Realme", "Xiaomi", "Nothing", "Poco", "iQOO"]}},
            {"id": "br_apple",    "label": "Apple",            "value": {"brand_include": ["Apple"]}},
            {"id": "br_samsung",  "label": "Samsung",          "value": {"brand_include": ["Samsung"]}},
            {"id": "br_motorola", "label": "Motorola",         "value": {"brand_include": ["Motorola"]}},
            {"id": "br_vivo",     "label": "Vivo",             "value": {"brand_include": ["Vivo"]}},
            {"id": "br_oppo",     "label": "Oppo",             "value": {"brand_include": ["Oppo"]}},
            {"id": "br_google",   "label": "Google",           "value": {"brand_include": ["Google"]}},
            {"id": "br_oneplus",  "label": "OnePlus",          "value": {"brand_include": ["OnePlus"]}},
            {"id": "br_realme",   "label": "Realme",           "value": {"brand_include": ["Realme"]}},
            {"id": "br_xiaomi",   "label": "Xiaomi (Redmi)",   "value": {"brand_include": ["Xiaomi"]}},
            {"id": "br_nothing",  "label": "Nothing",          "value": {"brand_include": ["Nothing"]}},
            {"id": "br_poco",     "label": "Poco",             "value": {"brand_include": ["Poco"]}},
            {"id": "br_iqoo",     "label": "iQOO",             "value": {"brand_include": ["iQOO"]}},
        ],
        "allow_custom": True,
        "custom_placeholder": "OnePlus, Nothing, Realme…",
    },

    # ── 6. Storage need (NEW, hard filter) ────────────────────────────────────
    # Storage only — RAM is driven by performance_priority (chipset/RAM tier),
    # not by how much the user stores. Keep these axes separate.
    {
        "id": "storage_ram",
        "fills": ["extra_preferences.min_storage"],
        "base_text": "How much do you store on your phone? (photos, apps, games)",
        "options": [
            {"id": "sr1", "label": "Light — basic apps & chats (under 128GB)",
             "value": {"extra_preferences": {"min_storage": 128}}},
            {"id": "sr2", "label": "Moderate — photos & some games (128GB)",
             "value": {"extra_preferences": {"min_storage": 128}}},
            {"id": "sr3", "label": "Heavy — lots of media & games (256GB)",
             "value": {"extra_preferences": {"min_storage": 256}}},
            {"id": "sr4", "label": "Power user — I fill everything up (512GB)",
             "value": {"extra_preferences": {"min_storage": 512}}},
            {"id": "sr5", "label": "Extremely high — maximum space (1TB or more)",
             "value": {"extra_preferences": {"min_storage": 1024}}},
            {"id": "sr6", "label": "No preference", "value": {}},
        ],
        "allow_custom": False,
    },

    # ── 7. Software-update longevity (NEW, hard filter) ───────────────────────
    {
        "id": "longevity",
        "fills": ["extra_preferences.min_update_years"],
        "base_text": "How long do you want to keep this phone getting updates?",
        "options": [
            {"id": "lg1", "label": "2 years is fine",
             "value": {"extra_preferences": {"min_update_years": 2}}},
            {"id": "lg2", "label": "At least 3–4 years",
             "value": {"extra_preferences": {"min_update_years": 3}}},
            {"id": "lg3", "label": "As future-proof as possible (5+ yrs)",
             "value": {"extra_preferences": {"min_update_years": 5}}},
            {"id": "lg4", "label": "No preference", "value": {}},
        ],
        "allow_custom": False,
    },

    # ── 8. OS / software skin preference (NEW, hard filter) ───────────────────
    # The iOS option (os1) is shown ONLY when Apple is in the brand selection
    # (or "All / No preference" was chosen). question_card() filters it out
    # otherwise — see _filter_os_options(). The five Android tiers follow the
    # skin taxonomy (cleanliness × feature-richness × bloatware), brand names
    # kept OUT of the visible labels.
    {
        "id": "os_pref",
        "fills": ["extra_preferences.os_preference"],
        "base_text": "How do you like your phone's software to feel?",
        "options": [
            {"id": "os_ios", "label": "iOS — Apple's ecosystem",
             "value": {"extra_preferences": {"os_preference": "ios"}}},
            {"id": "os_stock", "label": "Stock Android — cleanest, no extra apps",
             "value": {"extra_preferences": {"os_preference": "stock_clean"}}},
            {"id": "os_clean_light", "label": "Clean & light — minimal extras, few third-party apps",
             "value": {"extra_preferences": {"os_preference": "clean_light"}}},
            {"id": "os_clean_rich", "label": "Clean but feature-rich — lots of built-in features",
             "value": {"extra_preferences": {"os_preference": "clean_feature_rich"}}},
            {"id": "os_rich_bloat", "label": "Feature-packed — accept some pre-installed apps",
             "value": {"extra_preferences": {"os_preference": "rich_with_bloat"}}},
            {"id": "os_lean_bloat", "label": "Don't mind ads/pre-installed apps if it's cheaper",
             "value": {"extra_preferences": {"os_preference": "lean_with_bloat"}}},
            {"id": "os_none", "label": "No preference",
             "value": {"extra_preferences": {"os_preference": "no_preference"}}},
        ],
        "allow_custom": False,
    },

    # ── 9. Camera usage / volume (NEW, embedding) ─────────────────────────────
    {
        "id": "camera_usage",
        "fills": ["extra_preferences.camera_usage"],
        "base_text": "How often do you take photos or videos?",
        "options": [
            {"id": "cu1", "label": "Barely ever",
             "value": {"extra_preferences": {"camera_usage": "none"}}},
            {"id": "cu2", "label": "Casual snaps now and then",
             "value": {"extra_preferences": {"camera_usage": "casual"}}},
            {"id": "cu3", "label": "A lot — I love shooting",
             "value": {"extra_preferences": {"camera_usage": "heavy"}}},
            {"id": "cu4", "label": "Content for social media",
             "value": {"extra_preferences": {"camera_usage": "social_creator"}}},
            {"id": "cu5", "label": "Professional-level work",
             "value": {"extra_preferences": {"camera_usage": "professional"}}},
        ],
        "allow_custom": False,
    },

    # ── 10. Camera style (NEW, embedding) ─────────────────────────────────────
    {
        "id": "camera_style",
        "fills": ["extra_preferences.camera_style"],
        "base_text": "What photo style do you like?",
        "options": [
            {"id": "cs1", "label": "Natural & true-to-life",
             "value": {"extra_preferences": {"camera_style": "natural"}}},
            {"id": "cs2", "label": "Punchy & vivid, social-ready",
             "value": {"extra_preferences": {"camera_style": "punchy"}}},
            {"id": "cs3", "label": "No preference",
             "value": {"extra_preferences": {"camera_style": "no_preference"}}},
        ],
        "allow_custom": False,
    },

    # ── 11. (REMOVED) software_pref ──────────────────────────────────────────
    # Dropped: it duplicated os_pref (Q8) at a coarser resolution and confused
    # users (answering "clean & light" in os_pref then being asked "clean &
    # simple?" again). os_pref's 7-value skin taxonomy is a strict superset; the
    # embedding-channel "clean vs feature-rich" signal is now DERIVED from
    # os_preference in query_composer, so nothing is lost.

    # ── 12. Battery + charging + charger (NEW, grouped: 3 picks in one card) ──
    # GROUPED question: the user picks one option from EACH of three groups in a
    # single card (counts as ONE question toward the floor). The three picks fill
    # three independent extra_preferences fields on different ranking channels:
    #   capacity  → min_battery_capacity  (HARD FILTER, relaxable High→Mod→Decent)
    #   charging  → charging_pref          (RERANKER nudge on charging_speed_tier)
    #   charger   → charger_required       (HARD-FILTER-last-resort | disclosure | ignore)
    # mAh thresholds anchored to real phones: P4=10001/Nord6=9000 (High>6800),
    # Edge50Fusion=5000/iPhone17ProMax=5088 (Moderate 4800-6800),
    # iPhone17=3600 (Decent <4800).
    {
        "id": "battery",
        "fills": [
            "extra_preferences.min_battery_capacity",
            "extra_preferences.charging_pref",
            "extra_preferences.charger_required",
        ],
        "grouped": True,
        "base_text": "Tell us about battery and charging — pick one from each:",
        "groups": [
            {
                "group_id": "capacity",
                "label": "Battery size",
                "options": [
                    {"id": "cap_high", "label": "High — big battery, lasts well beyond a day",
                     "value": {"extra_preferences": {"min_battery_capacity": 6801}}},
                    {"id": "cap_mod", "label": "Moderate — comfortably lasts a full day",
                     "value": {"extra_preferences": {"min_battery_capacity": 4800}}},
                    {"id": "cap_decent", "label": "Decent — gets through a normal day",
                     "value": {"extra_preferences": {"min_battery_capacity": 4000}}},
                    {"id": "cap_none", "label": "No preference", "value": {}},
                ],
            },
            {
                "group_id": "charging",
                "label": "Charging speed",
                "options": [
                    {"id": "chg_fast", "label": "Very fast charging",
                     "value": {"extra_preferences": {"charging_pref": "very_fast"}}},
                    {"id": "chg_mod", "label": "Moderately fast is fine",
                     "value": {"extra_preferences": {"charging_pref": "moderately_fast"}}},
                    {"id": "chg_slow", "label": "Slow charging is okay",
                     "value": {"extra_preferences": {"charging_pref": "slow_ok"}}},
                    {"id": "chg_none", "label": "No preference", "value": {}},
                ],
            },
            {
                "group_id": "charger",
                "label": "Charger in the box",
                "options": [
                    {"id": "cgr_must", "label": "Must include a charger",
                     "value": {"extra_preferences": {"charger_required": "must"}}},
                    {"id": "cgr_good", "label": "Good to have one included",
                     "value": {"extra_preferences": {"charger_required": "good_to_have"}}},
                    {"id": "cgr_dont", "label": "Don't care / I have one",
                     "value": {"extra_preferences": {"charger_required": "dont_care"}}},
                ],
            },
        ],
        "options": [],  # grouped questions carry no flat options
        "allow_custom": False,
    },

    # ── 13. Durability / handling (NEW, reranker) ─────────────────────────────
    {
        "id": "durability",
        "fills": ["extra_preferences.durability_priority"],
        "base_text": "How do you handle your phone day to day?",
        "options": [
            {"id": "du1", "label": "Rough & tough — needs to survive falls/water",
             "value": {"extra_preferences": {"durability_priority": "rugged"}}},
            {"id": "du2", "label": "Normal care, a bit of protection helps",
             "value": {"extra_preferences": {"durability_priority": "balanced"}}},
            {"id": "du3", "label": "Very careful — not a concern",
             "value": {"extra_preferences": {"durability_priority": "not_priority"}}},
        ],
        "allow_custom": False,
    },

    # ── 14. Display & portability (NEW, embedding) ────────────────────────────
    {
        "id": "display_pref",
        "fills": ["extra_preferences.display_pref"],
        "base_text": "How do you like to hold and watch on your phone?",
        "options": [
            {"id": "dp1", "label": "Large screen for media",
             "value": {"extra_preferences": {"display_pref": "large_media"}}},
            {"id": "dp2", "label": "Compact, easy one-handed use",
             "value": {"extra_preferences": {"display_pref": "compact_onehand"}}},
            {"id": "dp3", "label": "No preference",
             "value": {"extra_preferences": {"display_pref": "no_preference"}}},
        ],
        "allow_custom": False,
    },

    # ── 15. ISP / telecom (NEW, reranker) ─────────────────────────────────────
    {
        "id": "isp",
        "fills": ["extra_preferences.isp"],
        "base_text": "Which mobile network do you use most? (affects 5G band support)",
        "options": [
            {"id": "is1", "label": "Jio",   "value": {"extra_preferences": {"isp": "jio"}}},
            {"id": "is2", "label": "Airtel", "value": {"extra_preferences": {"isp": "airtel"}}},
            {"id": "is3", "label": "Vi",     "value": {"extra_preferences": {"isp": "vi"}}},
            {"id": "is4", "label": "BSNL",   "value": {"extra_preferences": {"isp": "bsnl"}}},
            {"id": "is5", "label": "No preference / not sure",
             "value": {"extra_preferences": {"isp": "no_preference"}}},
        ],
        "allow_custom": False,
    },

    # ── 16. AI features (NEW, embedding) ──────────────────────────────────────
    {
        "id": "ai_features",
        "fills": ["extra_preferences.ai_importance"],
        "base_text": "Do you want a phone rich in AI features? (note: extensive AI features are mostly found on premium phones)",
        "no_rephrase": True,  # preserve the premium-phone caveat verbatim
        "options": [
            {"id": "ai1", "label": "Yes, AI features matter to me",
             "value": {"extra_preferences": {"ai_importance": "important"}}},
            {"id": "ai2", "label": "Nice to have",
             "value": {"extra_preferences": {"ai_importance": "nice_to_have"}}},
            {"id": "ai3", "label": "Don't care",
             "value": {"extra_preferences": {"ai_importance": "not_priority"}}},
        ],
        "allow_custom": False,
    },

    # ── 17. Final: special requirements (NEW, embedding free-text) ────────────
    # Always-last open question. Custom text is stored and folded into the
    # embedding query / intent. No options → effectively custom-only.
    {
        "id": "special_requirements",
        "fills": ["extra_preferences.special_requirements"],
        "base_text": "Anything else you'd like in your phone? (optional — any special need)",
        "options": [
            {"id": "sp1", "label": "Nothing specific", "value": {}},
        ],
        "allow_custom": True,
        "custom_placeholder": "stylus support, wireless charging, dual SIM…",
    },
]

# ── Question grouping & ordering (Phase 2b) ───────────────────────────────────
# Channel groups drive the funnel order:
#   HARD filters are ALWAYS asked first, in this fixed order (the non-negotiables
#   a buyer states up front: budget, brand, storage, longevity, OS).
#   SOFT + EMBEDDING questions are then asked in a RANDOMISED order (shuffled per
#   conversation) so the funnel doesn't feel scripted/identical every time.
#   special_requirements is ALWAYS the final question (free-text closer).
HARD_QUESTIONS: list[str] = [
    "budget",
    "brand",
    "storage_ram",
    "longevity",
    "os_pref",
]

# Soft (reranker) + embedding questions — order is randomised at runtime.
SOFT_EMBEDDING_QUESTIONS: list[str] = [
    "primary_use",
    "perf_battery",
    "camera",
    "camera_usage",
    "camera_style",
    "battery",
    "durability",
    "display_pref",
    "isp",
    "ai_features",
]

# Always last.
CLOSER_QUESTION: str = "special_requirements"


def build_question_order(seed: int | None = None) -> list[str]:
    """
    Produce the per-conversation question order:
      hard filters (fixed) → soft+embedding (shuffled) → special_requirements.

    `seed` makes the shuffle deterministic for a given conversation so the order
    is stable across turns (we don't want the order to change mid-funnel). Pass
    a stable integer derived from the conversation id.
    """
    import random

    soft = list(SOFT_EMBEDDING_QUESTIONS)
    rng = random.Random(seed)
    rng.shuffle(soft)
    return [*HARD_QUESTIONS, *soft, CLOSER_QUESTION]


# Backwards-compatible default order (hard → soft/embedding in declared order →
# closer). next_question() uses a per-conversation shuffled order instead, but
# some callers/tests may still import QUESTION_PRIORITY.
QUESTION_PRIORITY: list[str] = [*HARD_QUESTIONS, *SOFT_EMBEDDING_QUESTIONS, CLOSER_QUESTION]

# Fast lookup by question id
_QUESTION_BY_ID: dict[str, dict] = {q["id"]: q for q in QUESTION_BANK}

# Fast lookup by option id within each question (flat options only).
_OPTION_BY_ID: dict[str, dict[str, dict]] = {
    q["id"]: {opt["id"]: opt for opt in q["options"]}
    for q in QUESTION_BANK
}

# Fast lookup for GROUPED questions: question_id -> group_id -> option_id -> option.
_GROUP_OPTION_BY_ID: dict[str, dict[str, dict[str, dict]]] = {
    q["id"]: {
        g["group_id"]: {opt["id"]: opt for opt in g["options"]}
        for g in q.get("groups", [])
    }
    for q in QUESTION_BANK
    if q.get("grouped")
}

# Group ids (in order) for each grouped question, so the answer handler can
# validate that the user picked one option per group.
_GROUP_IDS: dict[str, list[str]] = {
    q["id"]: [g["group_id"] for g in q.get("groups", [])]
    for q in QUESTION_BANK
    if q.get("grouped")
}


def get_question(question_id: str) -> dict | None:
    """Return the question dict for a given id, or None if not found."""
    return _QUESTION_BY_ID.get(question_id)


def get_option(question_id: str, option_id: str) -> dict | None:
    """Return the option dict for a given question_id + option_id pair, or None.
    For GROUPED questions, also searches within all groups so callers that only
    have an option id can still resolve it."""
    flat = _OPTION_BY_ID.get(question_id, {}).get(option_id)
    if flat is not None:
        return flat
    for group_opts in _GROUP_OPTION_BY_ID.get(question_id, {}).values():
        if option_id in group_opts:
            return group_opts[option_id]
    return None


def is_grouped(question_id: str) -> bool:
    """True if the question is a grouped (multi-pick-one-per-group) question."""
    return question_id in _GROUP_IDS


def group_ids(question_id: str) -> list[str]:
    """Ordered group ids for a grouped question (empty list if not grouped)."""
    return _GROUP_IDS.get(question_id, [])


def get_group_option(question_id: str, group_id: str, option_id: str) -> dict | None:
    """Resolve an option within a specific group of a grouped question."""
    return _GROUP_OPTION_BY_ID.get(question_id, {}).get(group_id, {}).get(option_id)


def question_card(question: dict, display_text: str | None = None, profile=None) -> dict:
    """
    Shape a question dict into the API response card format.
    display_text overrides base_text (used when U3 rephrase is active).
    profile (optional BuyerProfile) enables context-aware option filtering —
    currently used to drop the iOS option from os_pref when Apple isn't in scope.

    GROUPED questions (e.g. battery) emit a `groups` array instead of flat
    `options`: each group has its own group_id, label, and option list, and the
    user picks one option from EACH group. The frontend renders sub-groups and
    sends a `group_answers` map back.
    """
    if question.get("grouped"):
        # Pre-selection: if the buyer already stated a value for one of this
        # grouped question's fields (e.g. min_battery_capacity captured from the
        # open query), mark the matching option selected so the card shows it as
        # already-chosen. The user can still change it. Currently only the battery
        # card's capacity group supports this.
        preselected = _grouped_preselections(question, profile)
        return {
            "question_id": question["id"],
            "text": display_text or question["base_text"],
            "grouped": True,
            "groups": [
                {
                    "group_id": g["group_id"],
                    "label": g["label"],
                    "options": [
                        {
                            "id": o["id"],
                            "label": o["label"],
                            **({"preselected": True} if preselected.get(g["group_id"]) == o["id"] else {}),
                        }
                        for o in g["options"]
                    ],
                    **({"preselected_option": preselected[g["group_id"]]} if g["group_id"] in preselected else {}),
                }
                for g in question["groups"]
            ],
            "options": [],
            "allow_custom": False,
            "multi_select": False,
        }

    options = question["options"]
    if question["id"] == "os_pref" and profile is not None:
        options = _filter_os_options(options, profile)
    allow_custom = question.get("allow_custom", False)
    out_options = [
        {"id": opt["id"], "label": opt["label"]}
        for opt in options
    ]
    # Discoverability: when free-text is allowed, append a VISIBLE option chip so
    # the user can SEE they may type their own answer (instead of guessing the
    # chat bar accepts it). The frontend, on seeing id=="custom", should reveal /
    # focus the text input rather than submitting "custom" as a value. The
    # custom_placeholder gives the input its hint text.
    if allow_custom:
        out_options.append({
            "id": "custom",
            "label": "✏️ Something else — type my own",
            "is_custom_entry": True,
        })
    return {
        "question_id": question["id"],
        "text": display_text or question["base_text"],
        "grouped": False,
        "options": out_options,
        "allow_custom": allow_custom,
        "custom_placeholder": question.get("custom_placeholder"),
        "multi_select": question.get("multi_select", False),
    }


# Maps a battery capacity value (mAh) back to its capacity option id, so a value
# the buyer already stated (e.g. from the open query) can be pre-selected on the
# battery card.
_BATTERY_CAPACITY_OPTION_FOR_MAH: dict[int, str] = {
    6801: "cap_high",
    4800: "cap_mod",
    4000: "cap_decent",
}


def _grouped_preselections(question: dict, profile) -> dict[str, str]:
    """Return {group_id: option_id} for any group of a grouped question whose
    backing field the profile already has a value for. Lets the card render an
    option as already-chosen (e.g. battery capacity captured from the open
    query). Empty dict when nothing is pre-fillable or profile is None."""
    if profile is None or question.get("id") != "battery":
        return {}
    extra = getattr(profile, "extra_preferences", None) or {}
    out: dict[str, str] = {}
    mah = extra.get("min_battery_capacity")
    if isinstance(mah, int):
        opt_id = _BATTERY_CAPACITY_OPTION_FOR_MAH.get(mah)
        if opt_id:
            out["capacity"] = opt_id
    return out


def _filter_os_options(options: list[dict], profile) -> list[dict]:
    """Drop the iOS option unless Apple is relevant to this buyer.

    iOS is shown only when Apple is in brand_include. Selecting "All / No
    preference" fills brand_include with every brand (incl. Apple), so that case
    naturally shows iOS too. If the user picked specific non-Apple brands, iOS is
    irrelevant and removed.
    """
    brand_include = getattr(profile, "brand_include", None) or []
    apple_in_scope = any(b.lower() == "apple" for b in brand_include)
    # If no brand preference was expressed at all, keep iOS (don't assume).
    if not brand_include:
        apple_in_scope = True
    if apple_in_scope:
        return options
    return [opt for opt in options if opt["id"] != "os_ios"]
