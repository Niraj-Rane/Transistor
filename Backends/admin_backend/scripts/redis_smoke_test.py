"""
redis_smoke_test.py — verify the shared Redis client against the live instance.

Run from the admin_backend root (where `app/` is importable):

    python -m scripts.redis_smoke_test

Reads REDIS_URL from .env exactly like the app does, connects via the SAME
app.core.redis_client the backend uses, and exercises the operations C2/C3 rely
on: PING, SET/GET, INCR, EXPIRE/TTL, and DELETE. Prints a clear PASS/FAIL per
step. All test keys are namespaced under `smoketest:` and cleaned up at the end,
so this is safe to run against the production Upstash instance.

Exit code 0 = all good; non-zero = something failed (details printed).

Use it to:
  - Confirm a newly configured REDIS_URL actually connects (token + TLS correct).
  - Sanity-check connectivity/latency to Upstash from wherever the backend runs.
  - Prove the fail-open path: with REDIS_URL unset, the client no-ops cleanly.
"""

from __future__ import annotations

import asyncio
import sys
import time

from app.core import config
from app.core.redis_client import connect_redis, close_redis, get_redis, health_check


_PREFIX = "smoketest:"


async def _main() -> int:
    print("Redis smoke test")
    print("=" * 48)

    if not config.REDIS_URL:
        print("REDIS_URL is not set in .env.")
        print("The app will run WITHOUT Redis (rate limits / caches no-op).")
        print("Set REDIS_URL to run the live connectivity test.")
        # This is a valid, expected state — not a failure of the code.
        return 0

    # 1) Connect + PING (via the app's own client factory).
    print("1. Connecting…")
    client = await connect_redis()
    if client is None:
        print("   FAIL: connect_redis() returned None despite REDIS_URL being set.")
        print("   Check the token, host, and that the scheme is rediss:// (TLS).")
        return 1
    print("   PASS: connected.")

    # 2) Health check (what the /admin/diagnostics/redis endpoint returns).
    hc = await health_check()
    print(f"2. Health check: {hc}")
    if hc.get("status") != "ok":
        print("   FAIL: health check did not report ok.")
        await close_redis()
        return 1
    print(f"   PASS: PING ok in ~{hc.get('latency_ms')}ms.")

    r = get_redis()
    failures: list[str] = []

    try:
        # 3) SET / GET round trip.
        k = f"{_PREFIX}greeting"
        await r.set(k, "hello-transistor")
        got = await r.get(k)
        if got == "hello-transistor":
            print("3. SET/GET: PASS")
        else:
            print(f"3. SET/GET: FAIL (got {got!r})")
            failures.append("set/get")

        # 4) INCR — the primitive rate-limit counters are built on.
        ck = f"{_PREFIX}counter"
        await r.delete(ck)
        await r.incr(ck)
        await r.incr(ck)
        n = await r.get(ck)
        if n == "2":
            print("4. INCR: PASS (counter = 2)")
        else:
            print(f"4. INCR: FAIL (counter = {n!r})")
            failures.append("incr")

        # 5) EXPIRE / TTL — rate-limit windows depend on key expiry.
        tk = f"{_PREFIX}ttl"
        await r.set(tk, "x")
        await r.expire(tk, 30)
        ttl = await r.ttl(tk)
        if isinstance(ttl, int) and 0 < ttl <= 30:
            print(f"5. EXPIRE/TTL: PASS (ttl = {ttl}s)")
        else:
            print(f"5. EXPIRE/TTL: FAIL (ttl = {ttl!r})")
            failures.append("expire/ttl")

        # 6) Round-trip latency sample (5 pings).
        t0 = time.monotonic()
        for _ in range(5):
            await r.ping()
        avg_ms = (time.monotonic() - t0) / 5 * 1000
        print(f"6. Latency: ~{avg_ms:.1f}ms/op avg over 5 pings")

    finally:
        # Cleanup — remove every smoketest key regardless of outcome.
        try:
            keys = [key async for key in r.scan_iter(match=f"{_PREFIX}*")]
            if keys:
                await r.delete(*keys)
                print(f"7. Cleanup: removed {len(keys)} test key(s).")
            else:
                print("7. Cleanup: nothing to remove.")
        except Exception as exc:  # noqa: BLE001
            print(f"7. Cleanup: WARN — could not clean test keys: {exc}")

        await close_redis()

    print("=" * 48)
    if failures:
        print(f"RESULT: FAIL ({', '.join(failures)})")
        return 1
    print("RESULT: PASS — Redis is ready for C2/C3.")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main()))
