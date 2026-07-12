"""
Admin Lookup API Router.

Phase 0  (Task 0.3):  GET /admin/health/db
Phase 1  (Tasks 1.1–1.3): GET /admin/brands, /admin/models, /admin/sites
Phase 11 (Lookup Wizard): GET /admin/lookup/schema, /admin/lookup/values
"""

import asyncio
import logging
from collections import defaultdict

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel

from app.core.supabase_client import get_client
from app.core.rate_limiter import limiter
from app.config.field_mapping import SCALAR_FK_MAP, ARRAY_FK_MAP

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin", tags=["admin"])


# ---------------------------------------------------------------------------
# Lookup table whitelist — only tables referenced in field_mapping are allowed.
# Built once at import time from SCALAR_FK_MAP + ARRAY_FK_MAP values.
# ---------------------------------------------------------------------------

def _build_allowed_tables() -> set[str]:
    """Extract the set of 'schema.table' strings from FK maps."""
    tables: set[str] = set()
    for table_path in list(SCALAR_FK_MAP.values()) + list(ARRAY_FK_MAP.values()):
        parts = table_path.rsplit(".", 1)
        if len(parts) == 2:
            tables.add(parts[0])          # "mobile_specs.lookup_panel_types"
    return tables

_ALLOWED_LOOKUP_TABLES: set[str] = _build_allowed_tables()

# Schema RPC result cache — populated on first call per table, cleared on cache/refresh.
# Lookup table schema never changes without a migration + restart, so no TTL needed.
_SCHEMA_CACHE: dict[str, list] = {}

# Resolved PK column cache, keyed by 'schema.table'. Separate from _SCHEMA_CACHE
# because the PK is resolved via a dedicated single-value RPC (get_lookup_pk)
# that is independent of the larger get_lookup_table_schema RPC. The schema RPC
# occasionally returned empty under cold-start/parallel-load races, which nulled
# pk_col and therefore EVERY row id for that table in /admin/lookup/values —
# making scalar-FK fields (battery_type, cable_type, ...) render as raw ints in
# the Jarvis rendered panel. Only ever cache a non-empty result.
_PK_CACHE: dict[str, str] = {}


def _structural_pk_guess(table_name: str) -> str:
    """
    Deterministic fallback PK column when the RPC can't be reached at all.

    Lookup tables in mobile_specs follow the convention lookup_<thing> with PK
    <thing>_id (e.g. lookup_battery_types -> battery_type... but PKs are not a
    simple singularisation, so this is a best-effort last resort only). We strip
    the 'lookup_' prefix and append '_id'; if a row lacks that column the caller
    still degrades gracefully (id=None) rather than crashing.
    """
    base = table_name[len("lookup_"):] if table_name.startswith("lookup_") else table_name
    return f"{base}_id"

# Postgres type → wizard field type mapping
_PG_TYPE_MAP: dict[str, str] = {
    "integer":                   "integer",
    "bigint":                    "integer",
    "smallint":                  "integer",
    "boolean":                   "boolean",
    "text":                      "text",
    "character varying":         "text",
    "timestamp with time zone":  "timestamp",
    "timestamp without time zone": "timestamp",
    "USER-DEFINED":              "text",       # enums
    "ARRAY":                     "text",
}


def _wizard_type(pg_type: str, col_name: str) -> str:
    """
    Map a Postgres data_type string to the wizard field type.
    Serial PKs are detected by convention (*_id columns that are PKs).
    """
    return _PG_TYPE_MAP.get(pg_type, "text")


# ---------------------------------------------------------------------------
# Task 0.3 — DB Health Check
# ---------------------------------------------------------------------------

@router.get("/health/db")
async def health_db():
    """
    Confirms Supabase Postgres connectivity by running a minimal query
    against the pipeline schema.

    Returns: { "status": "ok" } on success.
    Raises HTTP 500 on any DB error.
    """
    try:
        get_client() \
            .schema("pipeline") \
            .table("url_registry") \
            .select("url_id") \
            .limit(1) \
            .execute()
        return {"status": "ok"}
    except Exception as e:
        logger.error("DB health check failed: %s", e)
        raise HTTPException(status_code=500, detail=f"DB connection failed: {e}")


# ---------------------------------------------------------------------------
# Task 1.1 — GET /admin/brands
# ---------------------------------------------------------------------------

@router.get("/brands")
async def get_brands():
    """
    Returns all distinct brand values from pipeline.url_registry,
    sorted alphabetically.

    Uses the pipeline.get_distinct_brands() RPC, which dedupes server-side.
    A plain .select("brand") here is subject to PostgREST's default row cap
    (~1000 rows): url_registry has >2000 rows, so an unbounded select silently
    truncated the result set and dropped whichever brands' rows fell past the
    cutoff (Samsung, with 412 rows, was disappearing for exactly this reason).
    The RPC transfers ~14 rows instead of >2000 and can never be truncated.

    Response: { "brands": ["Apple", "CMF", "Google", ...] }
    """
    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema("pipeline")
            .rpc("get_distinct_brands", {})
            .execute()
        )
    except Exception as e:
        logger.error("get_brands DB error: %s", e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    brands = [row["brand"] for row in (result.data or [])]
    return {"brands": brands}


# ---------------------------------------------------------------------------
# Task 1.2 — GET /admin/models?brand=...
# ---------------------------------------------------------------------------

# Status sets used for colour logic
_DONE_STATUSES = {"scraped_raw", "stored_mainDB"}
_NOT_DONE_STATUSES = {"not_scraped", "currently_scraping"}


def _compute_model_color(statuses: list[str]) -> str:
    """
    Determines the aggregate colour for a model based on the statuses of
    all its source sites.

    | Condition                                                  | colour   |
    |------------------------------------------------------------|----------|
    | All sites are `not_scraped`                                | "red"    |
    | Mix — at least one not-done, at least one done             | "orange" |
    | All sites are `scraped_raw`                                | "yellow" |
    | All sites are `stored_mainDB`                              | "green"  |

    `currently_scraping` counts as "not done" for the orange condition.
    """
    status_set = set(statuses)

    has_done = bool(status_set & _DONE_STATUSES)
    has_not_done = bool(status_set & _NOT_DONE_STATUSES)

    if has_done and has_not_done:
        return "orange"

    if not has_done:
        # Everything is in the not-done bucket
        return "red"

    # All are done — now distinguish yellow vs green
    if all(s == "stored_mainDB" for s in statuses):
        return "green"
    return "yellow"


@router.get("/models")
async def get_models(brand: str = Query(..., description="Brand name to filter by")):
    """
    Returns all models for the given brand with an aggregate colour
    based on the scrape statuses of their source sites.

    Response:
        {
          "models": [
            { "model_name": "Galaxy S25", "color": "red" },
            ...
          ]
        }
    """
    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema("pipeline")
            .table("url_registry")
            .select("url_id, model_name, status, site_name")
            .eq("brand", brand)
            .execute()
        )
    except Exception as e:
        logger.error("get_models DB error (brand=%s): %s", brand, e)
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    if not result.data:
        return {"models": []}

    # Group statuses by model_name, preserving insertion order for sorted output
    model_statuses: dict[str, list[str]] = defaultdict(list)
    model_url_ids:  dict[str, int]       = {}
    for row in result.data:
        model_statuses[row["model_name"]].append(row["status"])
        if row["model_name"] not in model_url_ids or row.get("site_name") == "gsmarena":
            model_url_ids[row["model_name"]] = row["url_id"]

    models = [
        {
            "model_name":       model_name,
            "url_registry_id":  model_url_ids[model_name],
            "color":            _compute_model_color(statuses),
        }
        for model_name, statuses in sorted(model_statuses.items())
    ]
    return {"models": models}


# ---------------------------------------------------------------------------
# Task 1.3 — GET /admin/sites?brand=...&model=...
# ---------------------------------------------------------------------------

def _site_badge_color(status: str) -> str:
    """
    Maps a url_registry status value to a badge colour for the site level.

    | status             | badge_color |
    |--------------------|-------------|
    | not_scraped        | "red"       |
    | currently_scraping | "blue"      |
    | scraped_raw        | "green"     |
    | stored_mainDB      | "green"     |
    """
    if status == "currently_scraping":
        return "blue"
    if status in _DONE_STATUSES:
        return "green"
    return "red"  # not_scraped (and any unknown value)


@router.get("/sites")
async def get_sites(
    brand: str = Query(..., description="Brand name"),
    model: str = Query(..., description="Model name"),
):
    """
    Returns all source sites for the given brand + model, each with its
    current scrape status and badge colour.

    Joins url_registry → lookup_source_registry to get display_name.

    Response:
        {
          "sites": [
            {
              "site_name": "gsmarena",
              "display_name": "GSMArena",
              "status": "scraped_raw",
              "badge_color": "green"
            },
            ...
          ]
        }
    """
    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema("pipeline")
            .table("url_registry")
            .select("url_id, site_name, status, lookup_source_registry(display_name)")
            .eq("brand", brand)
            .eq("model_name", model)
            .execute()
        )
    except Exception as e:
        logger.error(
            "get_sites DB error (brand=%s, model=%s): %s", brand, model, e
        )
        raise HTTPException(status_code=500, detail=f"DB error: {e}")

    if not result.data:
        return {"sites": []}

    sites = [
        {
            "url_id":       row["url_id"],
            "site_name":    row["site_name"],
            "display_name": (
                row["lookup_source_registry"]["display_name"]
                if row.get("lookup_source_registry")
                else row["site_name"]
            ),
            "status":       row["status"],
            "badge_color":  _site_badge_color(row["status"]),
        }
        for row in result.data
    ]
    return {"sites": sites}


# ---------------------------------------------------------------------------
# Phase 11 — GET /admin/lookup/schema
# ---------------------------------------------------------------------------

def _validate_lookup_table(table: str) -> tuple[str, str]:
    """
    Validates the table param (e.g. 'mobile_specs.lookup_camera_features').
    Returns (schema, table_name). Raises 400 if not in the whitelist.
    """
    if table not in _ALLOWED_LOOKUP_TABLES:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Table '{table}' is not a recognised lookup table. "
                f"Allowed tables: {sorted(_ALLOWED_LOOKUP_TABLES)}"
            ),
        )
    parts = table.split(".", 1)
    if len(parts) != 2:
        raise HTTPException(status_code=400, detail=f"Invalid table format: '{table}'. Expected 'schema.table'.")
    return parts[0], parts[1]


@router.get("/lookup/schema")
async def get_lookup_schema(
    table: str = Query(..., description="Fully qualified table name, e.g. mobile_specs.lookup_camera_features"),
):
    """
    Returns column definitions for a lookup table so the wizard can render
    the right input type per column.

    Requires Migration 54 (RPC function `get_lookup_table_schema`).

    Response shape:
        {
          "table": "mobile_specs.lookup_camera_features",
          "columns": [
            { "name": "feature_name", "type": "text", "nullable": false,
              "is_pk": false, "is_fk": false },
            { "name": "subcategory_id", "type": "integer", "nullable": false,
              "is_pk": false, "is_fk": true,
              "fk_table": "mobile_specs.lookup_camera_subcategories",
              "fk_display_column": null },
            ...
          ]
        }
    """
    schema_name, table_name = _validate_lookup_table(table)

    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .rpc(
                "get_lookup_table_schema",
                {"p_schema": schema_name, "p_table": table_name},
            )
            .execute()
        )
    except Exception as e:
        logger.error("get_lookup_schema RPC error (table=%s): %s", table, e)
        raise HTTPException(
            status_code=500,
            detail=(
                f"Schema introspection failed: {e}. "
                f"Has Migration 54 (get_lookup_table_schema RPC) been applied?"
            ),
        )

    rows = result.data or []
    if not rows:
        raise HTTPException(
            status_code=404,
            detail=f"No columns found for table '{table}'. Does it exist in the database?",
        )

    columns = []
    for row in rows:
        pg_type = row.get("data_type", "text")
        col_name = row["column_name"]
        is_pk = row.get("is_pk", False)

        # Serial PKs get a special wizard type.
        # information_schema reports 'integer' for serial and 'bigint' for bigserial.
        wizard_type = "serial" if is_pk and pg_type in ("integer", "bigint") else _wizard_type(pg_type, col_name)

        col_def: dict = {
            "name":     col_name,
            "type":     wizard_type,
            "nullable": row.get("is_nullable", "YES") == "YES",
            "is_pk":    is_pk,
            "is_fk":    row.get("is_fk", False),
        }
        if row.get("is_fk"):
            fk_schema = row.get("fk_schema", "")
            fk_tbl    = row.get("fk_table", "")
            col_def["fk_table"] = f"{fk_schema}.{fk_tbl}" if fk_schema else fk_tbl
            col_def["fk_display_column"] = row.get("fk_column")

        # CHECK-constraint enum values: when a column is governed by a single-column
        # CHECK (... IN (...)) constraint, expose the allowed values so the wizard
        # renders a dropdown instead of a free-text input. None for unconstrained cols.
        allowed = row.get("allowed_values")
        if allowed:
            col_def["allowed_values"] = allowed
        columns.append(col_def)

    return {"table": table, "columns": columns}


# ---------------------------------------------------------------------------
# Phase 11 — PK resolution (dedicated, race-proof)
# ---------------------------------------------------------------------------

async def _resolve_pk(table: str, schema_name: str, table_name: str) -> str | None:
    """PK resolver (race-proof).
    Resolve the primary-key column for a lookup table, robustly.

    Order of attempts:
      1. _PK_CACHE (cached non-empty result from a previous request).
      2. get_lookup_pk RPC — a single-value pg_index lookup that returns exactly
         the PK column name (never an all-empty column set like the broader
         schema RPC could).
      3. _structural_pk_guess — last-resort naming-convention fallback so a
         transient total RPC outage still yields usable ids for conventionally
         named tables instead of nulling every row.

    A successful RPC result is cached. The structural guess is NOT cached (it is
    a guess; we want the next request to retry the authoritative RPC).
    """
    cached = _PK_CACHE.get(table)
    if cached:
        return cached

    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .rpc("get_lookup_pk", {"p_schema": schema_name, "p_table": table_name})
            .execute()
        )
        # rpc returning a scalar yields data as the bare value (or [{...}] in some
        # client versions); normalise both shapes.
        data = result.data
        pk: str | None = None
        if isinstance(data, str):
            pk = data
        elif isinstance(data, list) and data:
            first = data[0]
            pk = first if isinstance(first, str) else (first.get("get_lookup_pk") if isinstance(first, dict) else None)
        elif isinstance(data, dict):
            pk = data.get("get_lookup_pk")
        if pk:
            _PK_CACHE[table] = pk
            return pk
    except Exception as e:
        logger.warning("_resolve_pk: get_lookup_pk RPC failed for %s: %s", table, e)

    guess = _structural_pk_guess(table_name)
    logger.warning(
        "_resolve_pk: falling back to structural PK guess '%s' for %s "
        "(authoritative RPC unavailable; not cached).", guess, table,
    )
    return guess


# ---------------------------------------------------------------------------
# Phase 11 — GET /admin/lookup/values
# ---------------------------------------------------------------------------

@router.get("/lookup/values")
async def get_lookup_values(
    table:         str      = Query(..., description="Fully qualified table name, e.g. mobile_specs.lookup_camera_features"),
    column:        str      = Query(..., description="Column to return values for, e.g. feature_name"),
    filter_column: str | None = Query(None, description="Optional column to filter rows by, e.g. network_type"),
    filter_value:  str | None = Query(None, description="Value to filter filter_column by, e.g. 4G"),
):
    """
    Returns all existing canonical values for one column in a lookup table,
    plus any pending `inserted_new` staging rows for the same table so that
    values staged earlier in the same review session appear immediately.

    Response shape:
        {
          "table":   "mobile_specs.lookup_camera_features",
          "column":  "feature_name",
          "values": [
            { "id": 1, "value": "OIS",           "source": "committed" },
            { "id": null, "value": "Macro mode", "source": "pending_staging" }
          ],
          "includes_pending_staging": true
        }
    """
    schema_name, table_name = _validate_lookup_table(table)

    # --- Run both I/O calls in parallel (PK resolved separately via _resolve_pk) ---
    try:
        def _fetch_committed():
            q = get_client().schema(schema_name).table(table_name).select("*")
            if filter_column and filter_value:
                q = q.eq(filter_column, filter_value)
            return q.execute()

        committed_result, staging_result = await asyncio.gather(
            asyncio.to_thread(_fetch_committed),
            asyncio.to_thread(
                lambda: get_client()
                .schema("pipeline")
                .table("lookup_value_staging")
                .select("staging_id, extracted_value")
                .eq("target_lookup_table", table)
                .eq("status", "inserted_new")
                .execute()
            ),
        )
    except Exception as e:
        logger.error(
            "get_lookup_values: parallel fetch failed (table=%s): %s", table, e
        )
        raise HTTPException(status_code=500, detail=f"DB error querying {table}: {e}")

    committed_rows = committed_result.data or []

    # Resolve PK column via the dedicated race-proof resolver (NOT from the
    # broader schema RPC, whose empty returns used to null every row id).
    pk_col: str | None = await _resolve_pk(table, schema_name, table_name)
    if not pk_col:
        logger.warning(
            "get_lookup_values: could not resolve PK column for %s "
            "— row IDs will be null.", table
        )

    values = []
    for row in committed_rows:
        val = row.get(column)
        if val is None:
            continue
        item = {
            "id":     row.get(pk_col) if pk_col else None,
            "value":  val,
            "source": "committed",
        }
        # Camera features carry a ui_display_group (Layer 1 of the ontology) so
        # the rendered panel can bucket pills under their display group. Present
        # only for tables that have the column (select("*") already fetched it);
        # absent for all other lookup tables.
        if row.get("ui_display_group") is not None:
            item["ui_display_group"] = row["ui_display_group"]
        # AI features have no separate ui_display_group layer — their `category`
        # column already holds the UI-group label (AI Core Features, AI Photo
        # Features, ...). Surface it under the SAME ui_display_group key so the
        # rendered panel's existing camera-style grouping path applies verbatim,
        # with no AI-specific frontend plumbing. Only fills when ui_display_group
        # wasn't already set, so camera behaviour is untouched.
        elif row.get("category") is not None:
            item["ui_display_group"] = row["category"]
        values.append(item)

    # Union with pending staging rows, deduplicating
    staging_rows = staging_result.data or []
    committed_vals = {v["value"] for v in values}
    for srow in staging_rows:
        extracted = srow.get("extracted_value")
        if extracted and extracted not in committed_vals:
            values.append({
                "id":     None,
                "value":  extracted,
                "source": "pending_staging",
            })
            committed_vals.add(extracted)

    return {
        "table":                    table,
        "column":                   column,
        "values":                   values,
        "includes_pending_staging": True,
    }


# ---------------------------------------------------------------------------
# Phase 11 — POST /admin/lookup/insert
# ---------------------------------------------------------------------------

class InsertLookupRowRequest(BaseModel):
    table:    str
    row_data: dict


@router.post("/lookup/insert")
@limiter.limit("40/minute")
async def insert_lookup_value(req: InsertLookupRowRequest, request: Request):
    """
    Inserts a new row into a whitelisted lookup table and returns the inserted
    row (including the new PK).

    Used by the Jarvis FK array editor to add new canonical lookup values
    directly from the rendered spec view without going through the staging queue.

    Request body:
        { "table": "mobile_specs.lookup_sensors", "row_data": { "sensor_name": "NavIC" } }

    Response:
        { "inserted": { "sensor_id": 42, "sensor_name": "NavIC" }, "table": "..." }
    """
    schema_name, table_name = _validate_lookup_table(req.table)

    if not req.row_data:
        raise HTTPException(status_code=400, detail="row_data must not be empty.")

    try:
        result = await asyncio.to_thread(
            lambda: get_client()
            .schema(schema_name)
            .table(table_name)
            .insert(req.row_data)
            .execute()
        )
    except Exception as e:
        logger.error("insert_lookup_value DB error (table=%s): %s", req.table, e)
        raise HTTPException(status_code=500, detail=f"Insert failed: {e}")

    if not result.data:
        raise HTTPException(
            status_code=500,
            detail="Insert returned no data — check the row_data keys match the table schema.",
        )

    logger.info(
        "insert_lookup_value: inserted into %s — row=%s",
        req.table, result.data[0],
    )
    return {"inserted": result.data[0], "table": req.table}
