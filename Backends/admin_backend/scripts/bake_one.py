"""
bake_one.py — One-off / manual bake utility.

Run from the admin_backend root (where `app/` is importable):

    # bake a single phone
    python -m scripts.bake_one 6

    # bake every committed phone (nightly backstop, run manually)
    python -m scripts.bake_one --all

This calls the SAME assembler + bake_service the commit hook uses, so the row it
writes to catalog.phone_spec_blobs is identical to what a fresh commit produces.

Use it to:
  - Backfill phones committed BEFORE the bake hook existed (e.g. model_id=6).
  - Repair a blob after a manual mobile_specs edit.
  - Sanity-check the assembler against the live admin product page.
"""

from __future__ import annotations

import asyncio
import sys

from app.services.bake_service import rebake_phone, rebake_all


async def _main() -> int:
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        return 2

    if args[0] in ("--all", "-a"):
        summary = await rebake_all()
        print(f"rebake_all -> {summary}")
        return 0

    try:
        model_id = int(args[0])
    except ValueError:
        print(f"error: expected an integer model_id or --all, got {args[0]!r}")
        return 2

    ok = await rebake_phone(model_id)
    if ok:
        print(f"baked catalog blob for model_id={model_id}")
        return 0
    print(f"model_id={model_id} not found -- nothing baked")
    return 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main()))
