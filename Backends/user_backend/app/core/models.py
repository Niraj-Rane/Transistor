"""
core/models.py — Pydantic models for the recommendation engine.

BuyerProfile is the central data object. It is:
  - Built progressively by the funnel (one field per question turn)
  - Validated by Pydantic on every LLM parse (out-of-enum values are rejected)
  - Persisted to user.buyer_profiles after each update
  - Handed to the recommendation orchestrator when signal_score >= SIGNAL_THRESHOLD
  - Snapshotted into recommendation_results.profile_snapshot at recommendation time

All enum fields use Literal types from constants.py, which MUST match the DB
CHECK constraints exactly — the schema owns the shape.

Do NOT add fields here without also adding CHECK constraints to buyer_profiles.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from app.core.constants import (
    BudgetBand,
    PrimaryUse,
    PerformancePriority,
    CameraImportance,
    FormFactor,
)


class BuyerProfile(BaseModel):
    """
    Structured slot-fill produced by the conversational preference funnel.

    Fields map 1:1 to user.buyer_profiles columns. Enum Literal types prevent
    any value outside the allowed set from being stored — Pydantic raises
    ValidationError before a DB write is attempted.

    All list fields default to [] (not None) for clean iteration.
    signal_score is recomputed deterministically after every turn — never stored
    from LLM output.
    """

    # Conversation linkage
    conversation_id: str

    # Free-text opener (verbatim, unvalidated — used for intent_summary generation)
    open_query_text: str | None = None

    # LLM-generated 1-2 sentence summary of the open query
    intent_summary: str | None = None

    # Budget — all three are set together; band is derived from min/max
    budget_min: int | None = None    # INR
    budget_max: int | None = None    # INR
    budget_band: BudgetBand | None = None

    # Use case + priorities (structured enums — LLM output validated against these)
    primary_use: PrimaryUse | None = None
    performance_priority: PerformancePriority | None = None
    camera_importance: CameraImportance | None = None

    # Brand preference (list of brand_name strings from public.brands)
    brand_include: list[str] = Field(default_factory=list)
    brand_exclude: list[str] = Field(default_factory=list)

    # Form factor
    form_factor: FormFactor | None = None

    # Funnel tracking (deterministic — not LLM-driven)
    questions_asked: list[str] = Field(default_factory=list)  # question bank IDs
    signal_score: int = 0

    # Extended preferences (Phase 2b) — answers to the expanded question bank
    # live here as a flat dict instead of typed columns, so new questions need
    # no migration. Keys are the new field names (e.g. "min_ram", "camera_usage",
    # "isp"); values are validated in code (question_bank option values / custom
    # parsers), not by a DB CHECK. Stored in user.buyer_profiles.extra_preferences
    # (jsonb). Winners can later be promoted to typed columns.
    extra_preferences: dict = Field(default_factory=dict)

    class Config:
        extra = "ignore"

    def to_db_patch(self) -> dict:
        patch: dict = {}
        if self.open_query_text is not None:
            patch["open_query_text"] = self.open_query_text
        if self.intent_summary is not None:
            patch["intent_summary"] = self.intent_summary
        if self.budget_min is not None:
            patch["budget_min"] = self.budget_min
        if self.budget_max is not None:
            patch["budget_max"] = self.budget_max
        if self.budget_band is not None:
            patch["budget_band"] = self.budget_band
        if self.primary_use is not None:
            patch["primary_use"] = self.primary_use
        if self.performance_priority is not None:
            patch["performance_priority"] = self.performance_priority
        if self.camera_importance is not None:
            patch["camera_importance"] = self.camera_importance
        # Always write list fields — an empty list IS a meaningful state (the user
        # cleared their brand filter). The old `if self.brand_include:` guard
        # silently dropped clears, leaving the old value in the DB (M5 fix).
        patch["brand_include"] = self.brand_include
        patch["brand_exclude"] = self.brand_exclude
        if self.form_factor is not None:
            patch["form_factor"] = self.form_factor
        patch["questions_asked"] = self.questions_asked
        patch["signal_score"] = self.signal_score
        # Always write extra_preferences (jsonb) — like the list fields, an empty
        # dict is a meaningful state, and the column is NOT NULL DEFAULT '{}'.
        patch["extra_preferences"] = self.extra_preferences
        return patch

    @classmethod
    def from_db_row(cls, row: dict) -> "BuyerProfile":
        return cls(**row)
