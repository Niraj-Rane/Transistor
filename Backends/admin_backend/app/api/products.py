"""
Products API — Admin endpoints for the mobile_specs schema.

GET /admin/products            → list of committed phones (card summaries)
GET /admin/products/{model_id} → full spec detail for one phone

THIN WRAPPER
------------
All assembly logic now lives in `app.services.spec_assembler`. This router is a
thin HTTP layer over it:

    list_products()         → spec_assembler.assemble_list_cards(client)
    get_product_spec(id)    → spec_assembler.assemble_spec_json(client, id)

The admin page ALWAYS reads live, raw data (never the catalog cache) so edits
show immediately. The user side reads the pre-baked blob from catalog.phone_spec_blobs
(baked by the commit hook, which calls the SAME assemble_spec_json) — so the admin
page and the user page can never drift.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException

from app.core.supabase_client import get_client
from app.services.spec_assembler import assemble_spec_json, assemble_list_cards

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/admin/products", tags=["products"])


# ---------------------------------------------------------------------------
# GET /admin/products  — card list (live)
# ---------------------------------------------------------------------------

@router.get("")
async def list_products():
    client = get_client()
    return await assemble_list_cards(client)


# ---------------------------------------------------------------------------
# GET /admin/products/{model_id}  — full spec detail (live)
# ---------------------------------------------------------------------------

@router.get("/{model_id}")
async def get_product_spec(model_id: int):
    client = get_client()
    blob = await assemble_spec_json(client, model_id)
    if blob is None:
        raise HTTPException(status_code=404, detail=f"model_id={model_id} not found")
    return blob
