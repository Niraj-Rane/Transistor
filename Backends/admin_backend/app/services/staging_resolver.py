"""
staging_resolver.py — Section 3.2 of the Camera Features Ontology roadmap

auto_resolve_staging_at_commit() is called by commit_orchestrator.py at Step 2.5,
immediately after the commit_run_id audit row is created and before Step 3 (brand
resolution).

Responsibilities
────────────────
1. Fetch all rows from pipeline.lookup_value_staging WHERE
   url_registry_id = $1 AND status = 'pending_review'.
2. For each row branch on resolution_target_table:
     - NULL (default path)   → INSERT into target_lookup_table as a new canonical row.
     - 'mobile_specs.lookup_feature_aliases' → INSERT into the alias table.
     - Anything else         → log error, skip (defensive guard).
3. Hot-patch the in-memory LOOKUP_CACHE / ALIAS_CACHE so the rest of the commit
   picks up the new PK without a cache reload.
4. Back-patch final_json at the staging row's field_path:
     - If the current value at field_path is a list → APPEND the resolved PK.
     - Otherwise                                    → REPLACE with the resolved PK.
5. UPDATE the staging row: status='inserted_new', resolution='inserted_new',
   resolved_lookup_id=<new_pk or feature_id>.
6. Race condition (C7 scenario): if INSERT fails with UNIQUE violation (code 23505)
   fetch the existing PK and reuse it — two admins committing the same new value.

Returns
───────
{
  "inserted_count": int,    # how many staging rows were successfully resolved
  "patches": [...],         # back-patch descriptions for logging
  "errors": [...],          # per-row errors
}

The caller (commit_orchestrator Step 2.5) treats a non-empty errors[] as a
HARD FAILURE: the commit is aborted before any mobile_specs write and the
audit row is marked 'failed'. This module still does not raise mid-loop — it
resolves every row it can and reports the rest in errors[] — but "collected
error" no longer means "commit proceeds anyway".

Design rules
────────────
- All DB calls are synchronous (supabase-py). The caller wraps this function
  in asyncio.to_thread() — no async inside this module.
- Errors in individual rows are caught and appended to errors[] so that ALL
  unresolved values are reported in one pass (not just the first). The caller
  then aborts the commit when errors[] is non-empty.
"""

from __future__ import annotations

import logging
from typing import Any

from app.core.supabase_client import get_client
from app.repositories.mobile_specs_repository import fetch_brand_id
from app.services.normalizer import ALIAS_CACHE, LOOKUP_CACHE, clean_for_lookup

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Internal path helpers (intentionally self-contained — no import from normalizer
# to keep the dependency graph clean; these are tiny and copy-safe).
# ---------------------------------------------------------------------------

def _get_at_path(data: Any, field_path: str) -> Any:
    """
    Navigate a dotted + bracketed path string and return the value.
    Returns None if any segment is missing.
    Examples:
        "camera_features"       → data["camera_features"]
        "charging.cable_type"   → data["charging"]["cable_type"]
    """
    if not field_path:
        return data
    current: Any = data
    for part in _split_path(field_path):
        if current is None:
            return None
        if isinstance(part, int):
            current = current[part] if isinstance(current, list) and 0 <= part < len(current) else None
        elif isinstance(current, dict):
            current = current.get(part)
        else:
            return None
    return current


def _set_at_path(data: Any, field_path: str, value: Any) -> None:
    """
    Set the value at a dotted + bracketed field_path, creating intermediate
    dicts where needed. No-op if an intermediate list index is out of range.
    """
    parts = _split_path(field_path)
    current: Any = data
    for part in parts[:-1]:
        if isinstance(part, int):
            if isinstance(current, list) and 0 <= part < len(current):
                current = current[part]
            else:
                return
        elif isinstance(current, dict):
            if part not in current:
                current[part] = {}
            current = current[part]
        else:
            return
    last = parts[-1]
    if isinstance(last, int):
        if isinstance(current, list) and 0 <= last < len(current):
            current[last] = value
    elif isinstance(current, dict):
        current[last] = value


def _split_path(path: str) -> list[str | int]:
    """
    Tokenise a dotted + bracketed path into a list of keys / indices.
    "camera_features"       → ["camera_features"]
    "charging.cable_type"   → ["charging", "cable_type"]
    "camera_lenses[0].fov"  → ["camera_lenses", 0, "fov"]
    """
    import re
    tokens: list[str | int] = []
    for part in re.split(r"\.|(\[\d+\])", path):
        if not part:
            continue
        if part.startswith("[") and part.endswith("]"):
            tokens.append(int(part[1:-1]))
        else:
            tokens.append(part)
    return tokens


# ---------------------------------------------------------------------------
# Supabase error code helper
# ---------------------------------------------------------------------------

def _is_unique_violation(exc: Exception) -> bool:
    """
    Returns True if exc is a Supabase / PostgREST UNIQUE violation (code 23505).
    Supabase-py wraps errors in a PostgrestAPIError with a 'code' attribute.
    """
    code = getattr(exc, "code", None) or ""
    message = str(exc).lower()
    return code == "23505" or "unique" in message or "duplicate" in message


# ---------------------------------------------------------------------------
# Staging table helpers
# ---------------------------------------------------------------------------

def _fetch_pending_staging_rows(url_registry_id: int) -> list[dict]:
    """
    Fetch all staging rows for this url_registry_id that still need a DB insert
    at commit time. This is TWO populations:

      1. status = 'pending_review'
           Never locked in (or unlocked) — the classic pending path.

      2. status = 'inserted_new' AND resolved_lookup_id IS NULL
           DEFERRED inserts. POST /approval/staging/resolve marks a row
           'inserted_new' on lock-in but deliberately does NOT create the
           lookup row — it stashes resolution_target_table + new_row_data and
           leaves resolved_lookup_id NULL, documenting that "the actual insert
           happens at commit Step 2.5". If we only fetched 'pending_review',
           these deferred rows would be skipped forever and the values would
           silently vanish from the commit (the original camera-features bug).
           A row that was genuinely inserted has resolved_lookup_id set, so the
           NULL guard means we never re-insert an already-committed value.

      3. status = 'mapped_to_existing' AND new_row_data ? 'brand_alias'
           ALIAS BACK-PROPAGATION (camera features). 'map to existing' already
           carries a real resolved_lookup_id (the canonical feature_id) and
           already back-patched final_json at lock-in, so it needs NO canonical
           insert and NO further final_json patch. BUT when the admin mapped a
           brand-specific marketing name (e.g. Vivo's "Astro") onto an existing
           canonical ("Astrophotography"), that brand alias must be registered
           in lookup_feature_aliases so EVERY future phone of that brand
           auto-matches it instead of re-staging. These rows are fetched ONLY
           when new_row_data carries a brand_alias, and are handled as
           alias-only (Path 2, no _mark_staging_resolved — status/resolved_lookup_id
           stay 'mapped_to_existing' so the resolved-queue view is preserved).

    'committed_as_null' rows, and 'mapped_to_existing' rows WITHOUT an alias
    payload, are intentionally excluded: the latter already carry a real
    resolved_lookup_id (already back-patched into final_json) and the former
    must produce no insert.
    """
    client = get_client()
    result = (
        client
        .schema("pipeline")
        .table("lookup_value_staging")
        .select("*")
        .eq("url_registry_id", url_registry_id)
        .or_("status.eq.pending_review,"
             "and(status.eq.inserted_new,resolved_lookup_id.is.null),"
             "and(status.eq.mapped_to_existing,new_row_data->>brand_alias.not.is.null)")
        .execute()
    )
    return result.data or []


def _mark_staging_resolved(staging_id: int, resolved_pk: int) -> None:
    """
    Mark a staging row as resolved after a successful INSERT.
    """
    client = get_client()
    (
        client
        .schema("pipeline")
        .table("lookup_value_staging")
        .update({
            "status":              "inserted_new",
            "resolution":          "inserted_new",
            "resolved_lookup_id":  resolved_pk,
        })
        .eq("staging_id", staging_id)
        .execute()
    )


# ---------------------------------------------------------------------------
# Path 1 — Insert into target_lookup_table (default / canonical path)
# ---------------------------------------------------------------------------

def _insert_canonical(
    target_lookup_table: str,
    extracted_value: str,
    new_row_data: dict | None,
) -> int:
    """
    INSERT a new row into the canonical lookup table identified by target_lookup_table
    (format: "schema.table.column").

    If new_row_data is provided (camera features: full metadata payload), it is used
    as the insertion payload. Otherwise, the extracted_value is inserted as the sole
    value column (column name = third dot-segment of target_lookup_table).

    Returns the PK of the newly created row.

    Raises on error (including UNIQUE violation — caller handles C7 scenario).
    """
    parts = target_lookup_table.rsplit(".", 2)
    if len(parts) != 3:
        raise ValueError(
            f"_insert_canonical: unexpected target_lookup_table format={target_lookup_table!r}. "
            "Expected 'schema.table.column'."
        )
    schema, table, column = parts

    client = get_client()

    if new_row_data:
        payload = dict(new_row_data)
    else:
        # Guard (camera-features special case): lookup_camera_features has four
        # NOT-NULL columns with no default (ontology_category, subcategory,
        # ui_display_group, feature_type) plus the UNIQUE canonical. A bare
        # {canonical: value} insert can never satisfy them. Rather than emit a
        # cryptic Postgres NOT-NULL error, fail with an actionable message: the
        # value must be classified through the camera-features review workflow
        # (which populates new_row_data with the full 5-layer payload + alias)
        # before commit. See camera_features_master_reference.md §13.
        if table == "lookup_camera_features":
            raise RuntimeError(
                f"camera feature {extracted_value!r} reached commit unclassified: "
                f"new_row_data is empty, so its canonical / ontology_category / "
                f"subcategory / ui_display_group / feature_type and brand alias are "
                f"unknown. Classify it via the camera-features review workflow "
                f"(Stage 1 review table → approve → populate new_row_data) before "
                f"re-running the commit."
            )
        payload = {column: extracted_value}

    result = (
        client
        .schema(schema)
        .table(table)
        .insert(payload)
        .execute()
    )
    rows = result.data or []
    if not rows:
        raise RuntimeError(
            f"_insert_canonical: INSERT into {schema}.{table} returned no row. payload={payload!r}"
        )

    # Detect PK column: the _id-suffixed column that is not the value column
    pk_col = next(
        (k for k in rows[0] if k.endswith("_id") and k != column),
        None,
    )
    if pk_col is None:
        raise RuntimeError(
            f"_insert_canonical: could not detect PK column in result row={rows[0]!r}"
        )
    return int(rows[0][pk_col])


def _fetch_existing_canonical_pk(target_lookup_table: str, extracted_value: str) -> int | None:
    """
    C7 race handler — SELECT the existing PK from target_lookup_table using extracted_value.
    Returns None if no row found (should not happen after a UNIQUE violation).
    """
    parts = target_lookup_table.rsplit(".", 2)
    if len(parts) != 3:
        return None
    schema, table, column = parts

    client = get_client()
    result = (
        client
        .schema(schema)
        .table(table)
        .select("*")
        .eq(column, extracted_value)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    if not rows:
        return None
    pk_col = next((k for k in rows[0] if k.endswith("_id") and k != column), None)
    return int(rows[0][pk_col]) if pk_col else None


# ---------------------------------------------------------------------------
# Path 2 — Insert into lookup_feature_aliases
# ---------------------------------------------------------------------------

def _insert_alias(new_row_data: dict) -> tuple[int, int]:
    """
    INSERT a row into mobile_specs.lookup_feature_aliases.

    new_row_data must contain:
        feature_id  (int)  — the canonical camera feature this alias maps to
        brand_alias (str)  — the brand-specific marketing name
        brand_id    (int)  — the brand PK

    Returns (alias_id, feature_id). The caller uses feature_id (not alias_id)
    for back-patching final_json, because phone_camera_features stores feature_id.

    Raises on error (including UNIQUE violation — caller handles C7 scenario).
    """
    client = get_client()
    payload = {
        "feature_id":  new_row_data["feature_id"],
        "brand_alias": new_row_data["brand_alias"],
        "brand_id":    new_row_data["brand_id"],
    }
    result = (
        client
        .schema("mobile_specs")
        .table("lookup_feature_aliases")
        .insert(payload)
        .execute()
    )
    rows = result.data or []
    if not rows:
        raise RuntimeError(
            f"_insert_alias: INSERT into lookup_feature_aliases returned no row. payload={payload!r}"
        )
    alias_id = int(rows[0]["alias_id"])
    feature_id = int(new_row_data["feature_id"])
    return alias_id, feature_id


def _fetch_existing_alias_pk(brand_alias: str, brand_id: int) -> tuple[int | None, int | None]:
    """
    C7 race handler — SELECT the existing (alias_id, feature_id) from
    lookup_feature_aliases using the (brand_alias, brand_id) unique key.
    """
    client = get_client()
    result = (
        client
        .schema("mobile_specs")
        .table("lookup_feature_aliases")
        .select("alias_id, feature_id")
        .eq("brand_alias", brand_alias)
        .eq("brand_id", brand_id)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    if not rows:
        return None, None
    return int(rows[0]["alias_id"]), int(rows[0]["feature_id"])


# ---------------------------------------------------------------------------
# Path 3 — Case C: insert NEW canonical AND its brand alias in one operation
# (Camera Features master reference §8.2 Case C). One staging row produces both
# a lookup_camera_features row and a lookup_feature_aliases row pointing at it.
# ---------------------------------------------------------------------------

# Keys in new_row_data that belong to the ALIAS, not the canonical row. These
# are stripped out before the canonical INSERT so they don't hit columns that
# don't exist on lookup_camera_features.
_ALIAS_ONLY_KEYS = ("brand_alias", "brand_id", "brand_name", "feature_id")


def _insert_canonical_with_alias(
    target_lookup_table: str,
    new_row_data: dict,
) -> tuple[int, int]:
    """
    Case C — insert a new canonical row AND an alias row referencing it.

    new_row_data carries BOTH the canonical metadata (canonical, subcategory,
    ontology_category, ui_display_group, feature_type, is_ai_powered, description)
    AND the alias fields (brand_alias, brand_id).

    Steps:
      1. Strip alias-only keys, INSERT the canonical → feature_id.
         On UNIQUE violation (canonical already exists), SELECT its feature_id
         (C7 race / re-run safety).
      2. INSERT the alias (feature_id, brand_alias, brand_id).
         On UNIQUE violation (alias already exists for this brand), reuse it.
      3. Hot-patch both LOOKUP_CACHE and ALIAS_CACHE.

    Returns (feature_id, alias_id). The caller back-patches final_json with
    feature_id (phone_camera_features stores feature_id, never alias_id).
    """
    parts = target_lookup_table.rsplit(".", 2)
    if len(parts) != 3:
        raise ValueError(
            f"_insert_canonical_with_alias: unexpected target={target_lookup_table!r}. "
            "Expected 'schema.table.column'."
        )
    schema, table, column = parts

    brand_alias = new_row_data.get("brand_alias")
    brand_id    = new_row_data.get("brand_id")
    brand_name  = new_row_data.get("brand_name")
    if not brand_alias:
        raise ValueError(
            "_insert_canonical_with_alias: new_row_data missing 'brand_alias'."
        )

    # Resolve brand_id from brand_name when the frontend only sent the name
    # (it knows the brand from the phone, not the numeric PK). brand_id may be
    # None for a brand-agnostic alias, which is valid.
    if brand_id is None and brand_name:
        brand_id = fetch_brand_id(str(brand_name))
        if brand_id is None:
            logger.warning(
                "_insert_canonical_with_alias: could not resolve brand_id for "
                "brand_name=%r — inserting alias as brand-agnostic (brand_id=NULL).",
                brand_name,
            )

    # Step 1 — canonical payload = everything EXCEPT alias-only keys
    canonical_payload = {
        k: v for k, v in new_row_data.items() if k not in _ALIAS_ONLY_KEYS
    }
    canonical_value = canonical_payload.get(column)

    client = get_client()
    try:
        result = (
            client.schema(schema).table(table).insert(canonical_payload).execute()
        )
        rows = result.data or []
        if not rows:
            raise RuntimeError(
                f"_insert_canonical_with_alias: canonical INSERT returned no row. "
                f"payload={canonical_payload!r}"
            )
        pk_col = next((k for k in rows[0] if k.endswith("_id") and k != column), None)
        if pk_col is None:
            raise RuntimeError(
                f"_insert_canonical_with_alias: could not detect PK col in {rows[0]!r}"
            )
        feature_id = int(rows[0][pk_col])
    except Exception as exc:
        if _is_unique_violation(exc) and canonical_value is not None:
            feature_id = _fetch_existing_canonical_pk(target_lookup_table, str(canonical_value))
            if feature_id is None:
                raise RuntimeError(
                    f"C7 race: canonical UNIQUE violation for {canonical_value!r} "
                    "but could not SELECT existing feature_id."
                ) from exc
            logger.info(
                "staging_resolver: canonical %r already exists — reusing feature_id=%d",
                canonical_value, feature_id,
            )
        else:
            raise

    # Hot-patch LOOKUP_CACHE for the canonical
    if canonical_value is not None:
        LOOKUP_CACHE.setdefault(target_lookup_table, {})[
            clean_for_lookup(str(canonical_value))
        ] = feature_id

    # Step 2 — alias INSERT pointing at the (new or existing) canonical
    try:
        alias_id, _ = _insert_alias({
            "feature_id":  feature_id,
            "brand_alias": brand_alias,
            "brand_id":    brand_id,
        })
        logger.info(
            "staging_resolver: Case C — canonical %r (feature_id=%d) + alias %r (alias_id=%d)",
            canonical_value, feature_id, brand_alias, alias_id,
        )
    except Exception as exc:
        if _is_unique_violation(exc):
            alias_id, existing_feature_id = _fetch_existing_alias_pk(brand_alias, brand_id)
            if existing_feature_id is not None:
                feature_id = existing_feature_id
            logger.info(
                "staging_resolver: Case C — alias %r already exists for brand_id=%s — reusing",
                brand_alias, brand_id,
            )
        else:
            raise

    # Hot-patch ALIAS_CACHE
    ALIAS_CACHE.setdefault(clean_for_lookup(str(brand_alias)), {})[brand_id] = feature_id

    return feature_id, alias_id


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------

def _auto_resolve_staging_at_commit_sync(
    url_registry_id: int,
    final_json: dict,
) -> dict:
    """
    Synchronous core of auto_resolve_staging_at_commit. Called inside
    asyncio.to_thread() by the orchestrator.
    """
    rows = _fetch_pending_staging_rows(url_registry_id)
    if not rows:
        return {"inserted_count": 0, "patches": [], "errors": []}

    inserted_count = 0
    patches: list[dict] = []
    errors: list[dict] = []

    for row in rows:
        staging_id:              int       = row["staging_id"]
        extracted_value:         str       = str(row.get("extracted_value") or "")
        target_lookup_table:     str | None = row.get("target_lookup_table")
        resolution_target_table: str | None = row.get("resolution_target_table")
        field_path:              str | None = row.get("field_path") or ""
        new_row_data:            dict | None = row.get("new_row_data")

        # ALIAS-ONLY rows: a 'mapped_to_existing' row pulled in solely to register
        # its brand alias (see _fetch_pending_staging_rows population #3). The
        # canonical mapping + final_json patch already happened at lock-in, so we
        # run ONLY the alias insert and skip the final_json back-patch and
        # _mark_staging_resolved (which would clobber the row's 'mapped_to_existing'
        # status / resolved_lookup_id and corrupt the resolved-queue view).
        _alias_only: bool = (
            row.get("status") == "mapped_to_existing"
            and isinstance(new_row_data, dict)
            and bool(new_row_data.get("brand_alias"))
        )

        # The effective insertion target.
        #
        # resolution_target_table is written by the frontend resolve flow and
        # has been observed to arrive in 2-part 'schema.table' form (missing the
        # column), whereas target_lookup_table is reliably 3-part
        # 'schema.table.column'. The downstream _insert_canonical[_with_alias]
        # helpers rsplit('.', 2) and REQUIRE 3 parts, so a 2-part value makes
        # every row fail with "Expected 'schema.table.column'".
        #
        # Normalize: use resolution_target_table only when it is the special
        # alias-table sentinel (intentionally a bare table ref, handled by
        # Path 2) OR when it already has 3 parts. Otherwise fall back to the
        # reliably-3-part target_lookup_table. This makes the resolver robust to
        # either shape the frontend writes, without a re-lock.
        _ALIAS_TABLE = "mobile_specs.lookup_feature_aliases"

        def _dotcount(s: str | None) -> int:
            return s.count(".") if s else -1

        if resolution_target_table == _ALIAS_TABLE:
            effective_target = resolution_target_table
        elif _dotcount(resolution_target_table) >= 2:
            # 3-part (schema.table.column) — use as-is.
            effective_target = resolution_target_table
        else:
            # 2-part / missing — fall back to the 3-part target_lookup_table.
            effective_target = target_lookup_table or resolution_target_table

        try:
            # ── Path 3: Case C — new canonical + alias in one row ────────────
            # Fires when the target is a canonical lookup table AND new_row_data
            # carries a brand_alias (camera features: create canonical + alias).
            if (
                not _alias_only
                and effective_target
                and effective_target != "mobile_specs.lookup_feature_aliases"
                and isinstance(new_row_data, dict)
                and new_row_data.get("brand_alias")
            ):
                feature_id, _alias_id = _insert_canonical_with_alias(
                    effective_target, new_row_data
                )
                resolved_pk = feature_id

            # ── Path 2: alias insert ─────────────────────────────────────────
            elif resolution_target_table == "mobile_specs.lookup_feature_aliases" or _alias_only:
                if not new_row_data or "feature_id" not in new_row_data or "brand_alias" not in new_row_data:
                    raise ValueError(
                        f"staging_id={staging_id}: alias path requires new_row_data with "
                        "feature_id, brand_alias, brand_id."
                    )

                try:
                    alias_id, feature_id = _insert_alias(new_row_data)
                    logger.info(
                        "staging_resolver: inserted alias_id=%d brand_alias=%r → feature_id=%d",
                        alias_id, new_row_data["brand_alias"], feature_id,
                    )
                except Exception as exc:
                    if _is_unique_violation(exc):
                        alias_id, feature_id = _fetch_existing_alias_pk(
                            new_row_data["brand_alias"],
                            new_row_data["brand_id"],
                        )
                        if feature_id is None:
                            raise RuntimeError(
                                f"C7 race: could not find existing alias for "
                                f"brand_alias={new_row_data['brand_alias']!r} brand_id={new_row_data['brand_id']}"
                            ) from exc
                        logger.info(
                            "staging_resolver: race detected for alias=%r brand_id=%d "
                            "— reusing existing feature_id=%d",
                            new_row_data["brand_alias"], new_row_data["brand_id"], feature_id,
                        )
                    else:
                        raise

                # Hot-patch ALIAS_CACHE
                cleaned_alias = clean_for_lookup(str(new_row_data["brand_alias"]))
                ALIAS_CACHE.setdefault(cleaned_alias, {})[new_row_data.get("brand_id")] = feature_id

                # Back-patch final_json with the canonical feature_id (NOT alias_id)
                resolved_pk = feature_id

            # ── Path 1: canonical insert ─────────────────────────────────────
            elif effective_target:
                try:
                    new_pk = _insert_canonical(effective_target, extracted_value, new_row_data)
                    logger.info(
                        "staging_resolver: inserted into %s extracted_value=%r → pk=%d",
                        effective_target, extracted_value, new_pk,
                    )
                except Exception as exc:
                    if _is_unique_violation(exc):
                        new_pk = _fetch_existing_canonical_pk(effective_target, extracted_value)
                        if new_pk is None:
                            raise RuntimeError(
                                f"C7 race: UNIQUE violation on {effective_target} for "
                                f"value={extracted_value!r} but could not SELECT existing row."
                            ) from exc
                        logger.info(
                            "staging_resolver: race detected for value=%r in %s "
                            "— reusing existing pk=%d",
                            extracted_value, effective_target, new_pk,
                        )
                    else:
                        raise

                # Hot-patch LOOKUP_CACHE
                parts = effective_target.rsplit(".", 2)
                if len(parts) == 3:
                    LOOKUP_CACHE.setdefault(effective_target, {})[
                        clean_for_lookup(extracted_value)
                    ] = new_pk

                resolved_pk = new_pk

            else:
                # Neither path has a valid target — skip with warning
                logger.warning(
                    "staging_resolver: staging_id=%d has no target table — skipping.",
                    staging_id,
                )
                errors.append({
                    "staging_id": staging_id,
                    "error":      "no effective target table",
                })
                continue

            # ── Back-patch final_json ────────────────────────────────────────
            # Alias-only rows already had final_json patched at lock-in (the
            # canonical feature_id is in place); patching again would be a no-op
            # at best and is skipped to keep intent explicit.
            if field_path and not _alias_only:
                current_val = _get_at_path(final_json, field_path)
                if isinstance(current_val, list):
                    # Array FK path — APPEND the resolved PK
                    if resolved_pk not in current_val:
                        current_val.append(resolved_pk)
                    # _get_at_path returns the live list object, so mutation is in-place
                else:
                    # Scalar FK path — REPLACE
                    _set_at_path(final_json, field_path, resolved_pk)

                patches.append({
                    "staging_id":  staging_id,
                    "field_path":  field_path,
                    "resolved_pk": resolved_pk,
                    "mode":        "append" if isinstance(current_val, list) else "replace",
                })

            # ── Mark staging row resolved ────────────────────────────────────
            # Alias-only rows keep their existing 'mapped_to_existing' status and
            # resolved_lookup_id (the canonical feature_id) untouched — only the
            # alias side-table got a new row. Re-marking would flip status to
            # 'inserted_new' and corrupt the resolved-queue display.
            if not _alias_only:
                _mark_staging_resolved(staging_id, resolved_pk)
            inserted_count += 1

        except Exception as exc:
            logger.error(
                "staging_resolver: FAILED to resolve staging_id=%d extracted_value=%r: %s",
                staging_id, extracted_value, exc,
            )
            errors.append({
                "staging_id":     staging_id,
                "extracted_value": extracted_value,
                "error":          str(exc),
            })
            # Do NOT re-raise — collect error and continue with remaining rows

    return {
        "inserted_count": inserted_count,
        "patches":        patches,
        "errors":         errors,
    }


async def auto_resolve_staging_at_commit(
    url_registry_id: int,
    final_json: dict,
) -> dict:
    """
    Async wrapper. Called from commit_orchestrator.py Step 2.5.

    Wraps _auto_resolve_staging_at_commit_sync in asyncio.to_thread() so the
    synchronous supabase-py calls do not block the event loop.

    Returns:
        {
          "inserted_count": int,
          "patches": [...],
          "errors": [...],
        }
    """
    import asyncio
    return await asyncio.to_thread(
        _auto_resolve_staging_at_commit_sync,
        url_registry_id,
        final_json,
    )
