"""
Copilot service — backend logic for the Jarvis Copilot.

Two capabilities:
  1. chat(): page-aware free-form chat. Builds the general system prompt, passes
     the page-context snapshot + trimmed history, returns a plain-text reply.
  2. propose_camera_features(): the Stage-1 camera-feature classifier. Fetches the
     existing canonicals (and this brand's aliases) so the model resolves against
     real rows, then calls Gemini in JSON mode with the strict ontology schema.

NOTHING here writes to the database. propose_camera_features returns a proposal
the admin reviews; applying it goes through the existing /approval staging
mutations (wired on the frontend in Phase 4).

Model choice: camera classification is the most reasoning-heavy task, so it uses
EXTRACTION_MODEL (gemini-3.1-flash-lite) — the strongest available in this stack.
Chat uses the same for quality; both are cheap relative to the value.
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from pydantic import BaseModel, Field

from app.core.supabase_client import get_client
from app.services.gemini_client import (
    call_gemini_json,
    get_gemini_client,
    EXTRACTION_MODEL,
)
from app.services.copilot_prompts import (
    build_general_copilot_prompt,
    build_camera_feature_prompt,
    build_ai_feature_prompt,
)
from app.services import copilot_pending_store as pending_store
from google.genai import types

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Pydantic schemas — Stage-1 camera proposal (Gemini response_schema)
# ---------------------------------------------------------------------------

class CameraProposalRow(BaseModel):
    input_name:        str
    action:            str
    canonical:         str
    canonical_id:      int | None = None
    ontology_category: str
    ui_display_group:  str
    feature_type:      str
    is_ai:             bool = False
    subcategory:       str
    description:       str = ""
    brand_alias:       str = ""
    confidence:        float = 0.0
    flag_reason:       str | None = None


class CameraProposalSummary(BaseModel):
    new_canonicals: int = 0
    new_aliases:    int = 0
    alias_only:     int = 0
    flagged:        int = 0
    discarded:      int = 0


class CameraProposal(BaseModel):
    phone_brand: str = ""
    rows:        list[CameraProposalRow] = Field(default_factory=list)
    summary:     CameraProposalSummary = Field(default_factory=CameraProposalSummary)
    notes:       str = ""


# ---------------------------------------------------------------------------
# Pydantic schemas — field-fill proposal (page form autofill)
# ---------------------------------------------------------------------------

class FieldFillRow(BaseModel):
    """One proposed field set. `field_id` MUST match a registered field id; for
    select fields, `value` MUST be one of that field's option values (the model
    is given the options and told to resolve to one)."""
    field_id:    str
    label:       str = ""
    value:       str
    # Human-readable display of the value (e.g. option label) for the preview.
    value_label: str = ""
    reason:      str = ""
    confidence:  float = 0.0
    # Set when the model could not confidently resolve to an option.
    flag_reason: str | None = None


class FieldFillProposal(BaseModel):
    fills:   list[FieldFillRow] = Field(default_factory=list)
    # A short natural-language summary the panel shows above the preview.
    message: str = ""
    notes:   str = ""


# ---------------------------------------------------------------------------
# DB helpers — fetch existing camera ontology rows
# ---------------------------------------------------------------------------

_CAMERA_CANON_TABLE = "lookup_camera_features"
_CAMERA_ALIAS_TABLE = "lookup_feature_aliases"
_AI_CANON_TABLE = "lookup_ai_features"
# NOTE: the AI feature alias table (lookup_ai_feature_aliases) was dropped — AI
# features have no brand-alias layer (every spelling is its own canonical row).
# _fetch_ai_brand_aliases is therefore a no-op kept only for call-site symmetry.


async def _fetch_existing_canonicals() -> list[dict[str, Any]]:
    """All canonical rows from mobile_specs.lookup_camera_features."""
    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema("mobile_specs")
            .table(_CAMERA_CANON_TABLE)
            .select("feature_id, canonical, ontology_category, subcategory, ui_display_group")
            .execute()
        )
        return result.data or []
    except Exception as exc:
        logger.warning("copilot: failed to fetch existing canonicals: %s", exc)
        return []


async def _fetch_brand_aliases(brand_id: int | None) -> list[dict[str, Any]]:
    """
    Aliases for one brand from mobile_specs.lookup_feature_aliases. Returns []
    when brand_id is None (we simply can't scope aliases without it).
    """
    if brand_id is None:
        return []
    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema("mobile_specs")
            .table(_CAMERA_ALIAS_TABLE)
            .select("alias_id, brand_alias, feature_id, brand_id")
            .eq("brand_id", brand_id)
            .execute()
        )
        return result.data or []
    except Exception as exc:
        logger.warning("copilot: failed to fetch brand aliases (brand_id=%s): %s", brand_id, exc)
        return []


async def _fetch_phone_mapped_camera_features(final_id: int | None) -> list[dict[str, Any]]:
    """
    Camera features ALREADY attached to this phone, as seen in the Jarvis left
    rendered-JSON panel. Source of truth for an in-review phone is final_json:
    final_json['camera_features'] holds resolved feature_ids. We join those to
    lookup_camera_features to return [{feature_id, canonical}]. Returns [] when
    final_id is unknown or the phone has no camera features yet.

    Used for checklist reconciliation STEP 1 (skip what's already on the phone).
    """
    if final_id is None:
        return []
    try:
        from app.repositories.extraction_repository import fetch_final_merged_json
        merged = await asyncio.to_thread(fetch_final_merged_json, final_id)
        if not merged:
            return []
        final_json = merged.get("final_json") or {}
        cf = final_json.get("camera_features")
        # camera_features may be a flat list of ids, or a dict of group->ids.
        feat_ids: list[int] = []
        if isinstance(cf, list):
            feat_ids = [v for v in cf if isinstance(v, int)]
        elif isinstance(cf, dict):
            for v in cf.values():
                if isinstance(v, list):
                    feat_ids.extend(i for i in v if isinstance(i, int))
                elif isinstance(v, int):
                    feat_ids.append(v)
        feat_ids = list(dict.fromkeys(feat_ids))  # dedupe, keep order
        if not feat_ids:
            return []
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema("mobile_specs")
            .table(_CAMERA_CANON_TABLE)
            .select("feature_id, canonical")
            .in_("feature_id", feat_ids)
            .execute()
        )
        return result.data or []
    except Exception as exc:
        logger.warning("copilot: failed to fetch phone-mapped camera features (final_id=%s): %s", final_id, exc)
        return []


async def _fetch_phone_staged_camera_values(final_id: int | None) -> list[dict[str, Any]]:
    """
    Camera-feature values already in THIS phone's staging queue (right panel).
    Resolves final_id -> url_registry_id, then reads pipeline.lookup_value_staging
    rows whose target table is the camera-features lookup. Returns
    [{extracted_value, canonical, feature_id}] where canonical/feature_id are
    filled in for already-resolved rows (resolved_lookup_id), else None.

    Used for checklist reconciliation STEP 2 (don't re-stage what's staged).
    """
    if final_id is None:
        return []
    try:
        from app.repositories.extraction_repository import fetch_final_merged_json
        merged = await asyncio.to_thread(fetch_final_merged_json, final_id)
        if not merged:
            return []
        url_registry_id = merged.get("url_registry_id")
        if url_registry_id is None:
            return []
        rows = await asyncio.to_thread(
            lambda: get_client()
            .schema("pipeline")
            .table("lookup_value_staging")
            .select("extracted_value, target_lookup_table, resolved_lookup_id, status")
            .eq("url_registry_id", url_registry_id)
            .execute()
        )
        staged = [
            r for r in (rows.data or [])
            if "lookup_camera_features" in str(r.get("target_lookup_table") or "")
        ]
        if not staged:
            return []
        # Enrich resolved rows with their canonical name for better matching.
        resolved_ids = list({
            r["resolved_lookup_id"] for r in staged
            if r.get("resolved_lookup_id") is not None
        })
        canon_by_id: dict[int, str] = {}
        if resolved_ids:
            cres = await asyncio.to_thread(
                lambda: get_client()
                .schema("mobile_specs")
                .table(_CAMERA_CANON_TABLE)
                .select("feature_id, canonical")
                .in_("feature_id", resolved_ids)
                .execute()
            )
            canon_by_id = {c["feature_id"]: c["canonical"] for c in (cres.data or [])}
        out: list[dict[str, Any]] = []
        for r in staged:
            fid = r.get("resolved_lookup_id")
            out.append({
                "extracted_value": r.get("extracted_value"),
                "feature_id":      fid,
                "canonical":       canon_by_id.get(fid) if fid is not None else None,
            })
        return out
    except Exception as exc:
        logger.warning("copilot: failed to fetch phone staged camera values (final_id=%s): %s", final_id, exc)
        return []


async def _resolve_brand_id(brand: str | None) -> int | None:
    """Resolve a brand name to public.brands.brand_id. None if not found."""
    if not brand:
        return None
    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema("public")
            .table("brands")
            .select("brand_id, brand_name")
            .ilike("brand_name", brand.strip())
            .limit(1)
            .execute()
        )
        if result.data:
            return result.data[0].get("brand_id")
    except Exception as exc:
        logger.warning("copilot: failed to resolve brand_id for %r: %s", brand, exc)
    return None


# ---------------------------------------------------------------------------
# Capability 1 — page-aware chat
# ---------------------------------------------------------------------------

async def chat(
    message: str,
    page_context: dict[str, Any],
    history: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """
    Free-form, page-aware chat turn. Returns {"reply": str, "proposal": None}.

    page_context is the CopilotPageContext dict sent by the frontend. history is
    a trimmed list of {role, content} prior turns.
    """
    system_prompt = build_general_copilot_prompt()

    # Assemble the conversation: prior turns + a final user turn that embeds the
    # page context as ground truth alongside the question.
    contents: list[types.Content] = []
    for turn in (history or []):
        role = turn.get("role", "user")
        # Gemini roles are 'user' and 'model'.
        gemini_role = "model" if role == "assistant" else "user"
        contents.append(
            types.Content(role=gemini_role, parts=[types.Part(text=turn.get("content", ""))])
        )

    context_blob = json.dumps(page_context, ensure_ascii=False, indent=2)
    final_user = (
        f"CURRENT PAGE CONTEXT (ground truth):\n{context_blob}\n\n"
        f"ADMIN MESSAGE:\n{message}"
    )
    contents.append(types.Content(role="user", parts=[types.Part(text=final_user)]))

    try:
        response = await get_gemini_client().aio.models.generate_content(
            model=EXTRACTION_MODEL,
            contents=contents,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                temperature=0.3,
            ),
        )
        reply = (response.text or "").strip()
        if not reply:
            reply = "I couldn't generate a response for that. Try rephrasing?"
    except Exception as exc:
        logger.error("copilot.chat error: %s", exc)
        raise

    return {"reply": reply, "proposal": None}


# ---------------------------------------------------------------------------
# Capability 3 — field-fill proposal (form autofill, propose-then-confirm)
# ---------------------------------------------------------------------------

async def propose_field_fills(
    message: str,
    fields: list[dict[str, Any]],
    page_name: str = "",
    page_text: str = "",
) -> dict[str, Any]:
    """
    Given the admin's request and the page's REGISTERED fillable fields, return a
    structured proposal of which fields to set to what. The model must resolve
    select values to a real option, and may only reference registered field ids.

    This NEVER triggers actions: the field list contains only data-entry fields
    the page chose to expose. There is no 'run'/'submit' field to target.
    """
    if not fields:
        return FieldFillProposal(
            message="There are no fillable fields registered on this page."
        ).model_dump()

    from app.services.copilot_prompts import build_field_fill_prompt

    system_prompt = build_field_fill_prompt(page_name=page_name)

    # Give the model the exact fields + options as ground truth.
    fields_blob = json.dumps(fields, ensure_ascii=False, indent=2)
    user_content = (
        f"PAGE: {page_name}\n"
        f"REGISTERED FILLABLE FIELDS (you may ONLY set these; for 'select' "
        f"fields you MUST pick one of the listed option values):\n{fields_blob}\n\n"
        f"ADMIN REQUEST:\n{message}\n\n"
        f"Return the fills needed to satisfy the request. If a requested value "
        f"does not match any option for a select field, include it with a "
        f"flag_reason instead of guessing."
    )

    try:
        parsed = await call_gemini_json(
            system_prompt=system_prompt,
            user_content=user_content,
            output_schema=FieldFillProposal,
            temperature=0.1,
            model=EXTRACTION_MODEL,
        )
    except Exception as exc:
        logger.error("copilot.propose_field_fills error: %s", exc)
        raise

    try:
        proposal = FieldFillProposal.model_validate(parsed)
    except Exception as exc:
        logger.warning("copilot: fill proposal failed validation, returning raw: %s", exc)
        return parsed if isinstance(parsed, dict) else FieldFillProposal().model_dump()

    # Defensive server-side filter: drop any fill that references an unknown
    # field id. For selects, only flag a value mismatch when the field's options
    # are actually loaded — a dependent field (e.g. model before brand is set)
    # has an EMPTY options list, and we must NOT flag those: the value is
    # validated at apply time once the parent populates the options. Flagging
    # them here is exactly what produced the spurious 'options list is empty'
    # warning and prevented the full chain from being proposed.
    valid_by_id = {f["id"]: f for f in fields if "id" in f}
    safe_fills = []
    for fill in proposal.fills:
        fdef = valid_by_id.get(fill.field_id)
        if not fdef:
            logger.info("copilot: dropping fill for unknown field_id=%s", fill.field_id)
            continue
        if fdef.get("type") == "select" and not fill.flag_reason:
            opts = [o.get("value") for o in (fdef.get("options") or [])]
            # Only validate against a NON-EMPTY option list. Empty => dependent
            # field whose parent isn't set yet; defer to apply-time resolution.
            if opts and fill.value not in opts:
                # Try a case-insensitive / label match before giving up.
                lowered = {str(o).lower() for o in opts}
                label_match = any(
                    str(o.get("label", "")).lower() == fill.value.lower()
                    for o in (fdef.get("options") or [])
                )
                if fill.value.lower() not in lowered and not label_match:
                    fill.flag_reason = f"'{fill.value}' is not an available option"
        safe_fills.append(fill)
    proposal.fills = safe_fills

    return proposal.model_dump()


# ---------------------------------------------------------------------------
# Capability 2 — Stage-1 camera-feature proposal
# ---------------------------------------------------------------------------

async def propose_camera_features(
    brand: str | None,
    features: list[str],
    final_id: int | None = None,
) -> dict[str, Any]:
    """
    Classify a raw list of camera-feature names into the 5-layer ontology.

    Returns the CameraProposal as a dict. The model resolves against:
      - PERSISTENT memory: live DB canonicals (always fetched fresh) + brand aliases.
      - SESSION memory: this phone's pending (proposed-not-committed) canonicals
        from copilot_pending_store, keyed by final_id, so it won't duplicate a
        canonical it already proposed earlier this session for the same phone.
    After classifying, any NEW canonical it proposes is recorded into the session
    store so the NEXT classification for this phone sees it.
    """
    cleaned = [f.strip() for f in features if f and f.strip()]
    if not cleaned:
        return CameraProposal(phone_brand=brand or "").model_dump()

    brand_id = await _resolve_brand_id(brand)
    canonicals, aliases, already_mapped, already_staged = await asyncio.gather(
        _fetch_existing_canonicals(),
        _fetch_brand_aliases(brand_id),
        _fetch_phone_mapped_camera_features(final_id),
        _fetch_phone_staged_camera_values(final_id),
    )

    # Merge in this phone's pending canonicals (session memory) so the model can
    # MAP to something it proposed earlier this session instead of duplicating.
    pending = pending_store.get_pending(final_id, "camera")
    merged_canonicals = _merge_pending_camera(canonicals, pending)

    system_prompt = build_camera_feature_prompt(
        existing_canonicals=merged_canonicals,
        existing_aliases=aliases,
        brand=brand,
        already_mapped=already_mapped,
        already_staged=already_staged,
    )

    user_content = (
        f"Brand: {brand or 'unknown'}\n"
        f"Raw camera features to classify ({len(cleaned)}):\n"
        + "\n".join(f"- {f}" for f in cleaned)
    )

    try:
        parsed = await call_gemini_json(
            system_prompt=system_prompt,
            user_content=user_content,
            output_schema=CameraProposal,
            temperature=0.1,
            model=EXTRACTION_MODEL,
        )
    except Exception as exc:
        logger.error("copilot.propose_camera_features error (brand=%s): %s", brand, exc)
        raise

    # Validate/normalize through the Pydantic model so the response shape is
    # guaranteed even if the model drifted slightly.
    try:
        proposal = CameraProposal.model_validate(parsed)
    except Exception as exc:
        logger.warning("copilot: proposal failed schema validation, returning raw: %s", exc)
        return parsed if isinstance(parsed, dict) else CameraProposal(phone_brand=brand or "").model_dump()

    # Record any NEW canonical into this phone's session memory so the next
    # classification won't propose it again.
    _record_new_camera_canonicals(final_id, proposal)

    # Attach brand_id so the frontend can build correct alias inserts later.
    out = proposal.model_dump()
    out["_brand_id"] = brand_id
    return out


def _merge_pending_camera(
    db_canonicals: list[dict[str, Any]],
    pending: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge DB canonicals with session-pending ones, deduped by canonical name
    (case-insensitive). Pending entries are marked feature_id=None so the model
    treats them as 'exists but not yet committed' and maps to them."""
    seen = {str(c.get("canonical", "")).strip().lower() for c in db_canonicals}
    merged = list(db_canonicals)
    for p in pending:
        name = str(p.get("canonical", "")).strip().lower()
        if name and name not in seen:
            seen.add(name)
            merged.append({
                "feature_id": None,  # not in DB yet
                "canonical": p.get("canonical"),
                "ontology_category": p.get("ontology_category"),
                "ui_display_group": p.get("ui_display_group"),
                "subcategory": p.get("subcategory"),
            })
    return merged


def _record_new_camera_canonicals(final_id: int | None, proposal: CameraProposal) -> None:
    """Store each NEW-canonical row into this phone's session memory."""
    if final_id is None:
        return
    for row in proposal.rows:
        if row.action.startswith("NEW") and row.canonical:
            pending_store.add_pending(
                final_id, "camera", row.canonical,
                {
                    "canonical": row.canonical,
                    "ontology_category": row.ontology_category,
                    "ui_display_group": row.ui_display_group,
                    "subcategory": row.subcategory,
                    "feature_type": row.feature_type,
                    "is_ai": row.is_ai,
                    "description": row.description,
                    "brand_alias": row.brand_alias,
                },
            )


# ---------------------------------------------------------------------------
# Capability 4 — Stage-1 AI-feature proposal
# ---------------------------------------------------------------------------

async def _fetch_existing_ai_canonicals() -> list[dict[str, Any]]:
    """All canonical rows from mobile_specs.lookup_ai_features."""
    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema("mobile_specs")
            .table(_AI_CANON_TABLE)
            .select("ai_feature_id, feature_name, category, requires_internet")
            .execute()
        )
        return result.data or []
    except Exception as exc:
        logger.warning("copilot: failed to fetch AI canonicals: %s", exc)
        return []


async def _fetch_ai_brand_aliases(brand_id: int | None) -> list[dict[str, Any]]:
    """AI features have no brand-alias table (lookup_ai_feature_aliases was
    dropped). Always returns []; kept so propose_ai_features keeps the same
    gather() shape as the camera path."""
    return []


async def propose_ai_features(
    brand: str | None,
    features: list[str],
    final_id: int | None = None,
) -> dict[str, Any]:
    """
    Classify a raw list of AI-feature names into the AI ontology (8 categories +
    requires_internet). Returns the same review-table shape as the camera
    proposal for UI reuse. Uses the same persistent (live DB) + session (per-phone
    pending) memory model as the camera classifier.
    """
    cleaned = [f.strip() for f in features if f and f.strip()]
    if not cleaned:
        return CameraProposal(phone_brand=brand or "").model_dump()

    brand_id = await _resolve_brand_id(brand)
    canonicals, aliases = await asyncio.gather(
        _fetch_existing_ai_canonicals(),
        _fetch_ai_brand_aliases(brand_id),
    )

    # Merge this phone's pending AI canonicals (session memory) into the DB set.
    pending = pending_store.get_pending(final_id, "ai")
    merged_canonicals = _merge_pending_ai(canonicals, pending)

    system_prompt = build_ai_feature_prompt(
        existing_canonicals=merged_canonicals,
        existing_aliases=aliases,
        brand=brand,
    )

    user_content = (
        f"Brand: {brand or 'unknown'}\n"
        f"Raw AI features to classify ({len(cleaned)}):\n"
        + "\n".join(f"- {f}" for f in cleaned)
    )

    try:
        parsed = await call_gemini_json(
            system_prompt=system_prompt,
            user_content=user_content,
            output_schema=CameraProposal,  # reused review-table shape
            temperature=0.1,
            model=EXTRACTION_MODEL,
        )
    except Exception as exc:
        logger.error("copilot.propose_ai_features error (brand=%s): %s", brand, exc)
        raise

    try:
        proposal = CameraProposal.model_validate(parsed)
    except Exception as exc:
        logger.warning("copilot: AI proposal failed schema validation, returning raw: %s", exc)
        return parsed if isinstance(parsed, dict) else CameraProposal(phone_brand=brand or "").model_dump()

    # Record any NEW AI canonical into this phone's session memory.
    _record_new_ai_canonicals(final_id, proposal)

    out = proposal.model_dump()
    out["_brand_id"] = brand_id
    out["_domain"] = "ai"  # lets the frontend route apply to the AI tables
    return out


def _merge_pending_ai(
    db_canonicals: list[dict[str, Any]],
    pending: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge DB AI canonicals (feature_name) with session-pending ones, deduped
    by name (case-insensitive). Pending entries get ai_feature_id=None."""
    seen = {str(c.get("feature_name", "")).strip().lower() for c in db_canonicals}
    merged = list(db_canonicals)
    for p in pending:
        name = str(p.get("canonical", "")).strip().lower()  # session stores under 'canonical'
        if name and name not in seen:
            seen.add(name)
            merged.append({
                "ai_feature_id": None,
                "feature_name": p.get("canonical"),
                "category": p.get("ontology_category"),
                "requires_internet": p.get("requires_internet"),
            })
    return merged


def _record_new_ai_canonicals(final_id: int | None, proposal: CameraProposal) -> None:
    """Store each NEW AI canonical into this phone's session memory. The AI
    classifier maps category into ontology_category and requires_internet into
    subcategory ('Cloud'/'On-device') per build_ai_feature_prompt."""
    if final_id is None:
        return
    for row in proposal.rows:
        if row.action.startswith("NEW") and row.canonical:
            requires_internet = str(row.subcategory).strip().lower() == "cloud"
            pending_store.add_pending(
                final_id, "ai", row.canonical,
                {
                    "canonical": row.canonical,
                    "ontology_category": row.ontology_category,
                    "ui_display_group": row.ui_display_group,
                    "subcategory": row.subcategory,
                    "requires_internet": requires_internet,
                    "description": row.description,
                    "brand_alias": row.brand_alias,
                },
            )
