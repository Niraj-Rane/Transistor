"""
Smart URL identification / validation for the Register Phones page (migration 084).

The register page must not accept "any random string" as a source URL. This module
validates a pasted URL against the chosen site template and, where a template needs
one, extracts a scrape_identifier.

GROUNDING (verified against live url_registry samples, 2026-07)
  Only the Google Pixel templates use scrape_identifier (34/34 rows). EVERY other
  site scrapes by raw URL (0 identifiers across 2000+ rows). So "smart identification"
  is almost entirely HOST + SHAPE validation of the pasted URL, plus identifier
  extraction for Pixel only.

  Real host/shape per site:
    gsmarena              gsmarena.com            /{slug}-{digits}.php
    smartprix             smartprix.com           /mobiles/{slug}
    devicespecifications  devicespecifications.com /en/model/{hex}
    apple_official        apple.com / support.apple.com
    samsung_*             samsung.com  (often wrapped in web.archive.org)
    <brand>_official      the brand's own domain

  WAYBACK: many historical rows are web.archive.org/web/{ts}/https://real-url .
  Validation unwraps the inner URL and validates THAT host, so archived sources
  are accepted.

POLICY (per user decision)
  - HOST mismatch  -> HARD FAIL (reject). Pasting a smartprix URL into the gsmarena
    slot is always an error.
  - SHAPE mismatch -> SOFT WARN (accept, attach a warning). Avoids false-rejecting
    legitimate regional / archived / edge URLs.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from urllib.parse import urlparse, unquote


@dataclass
class UrlValidationResult:
    ok: bool                              # False only on HARD failures (host / unparseable)
    normalized_url: str                   # the URL to store (inner URL if de-waybacked? see note)
    scrape_identifier: str | None = None  # extracted where the template needs it (Pixel)
    warnings: list[str] = field(default_factory=list)
    error: str | None = None              # set when ok is False


# Expected host(s) per site_name. A site matches if the effective host ENDS WITH
# one of these (so www. and regional subdomains pass). Wayback is unwrapped first.
_SITE_HOSTS: dict[str, tuple[str, ...]] = {
    "gsmarena": ("gsmarena.com",),
    "smartprix": ("smartprix.com",),
    "devicespecifications": ("devicespecifications.com",),
    "apple_official": ("apple.com",),
    "samsung_direct_scrape": ("samsung.com",),
    "samsung_one_click": ("samsung.com",),
    "samsung_specs_expand_2019_2020": ("samsung.com",),
    "samsung_specs_expand_2020_2023": ("samsung.com",),
    "samsung_specs_expand_2023_2026": ("samsung.com",),
    "oneplus_official": ("oneplus.in", "oneplus.com"),
    "oppo_official": ("oppo.com",),
    "vivo_official": ("vivo.com",),
    "iqoo_official": ("iqoo.com",),
    "realme_official": ("realme.com",),
    "poco_official": ("poco.in", "mi.com", "po.co"),
    "xiaomi_and_redmi_official": ("mi.com", "xiaomi.com"),
    "motorola_official": ("motorola.in", "motorola.com"),
    "nothing_official": ("nothing.tech",),
    "google_pixel_newer": ("support.google.com", "store.google.com"),
    "google_pixel_older": ("support.google.com", "store.google.com"),
}

# Optional shape checks (SOFT). Absence of an entry = no shape check for that site.
_SITE_SHAPE: dict[str, re.Pattern[str]] = {
    "gsmarena": re.compile(r"-\d+\.php\d*$", re.I),          # /slug-12938.php
    "smartprix": re.compile(r"/mobiles/[^/]+$", re.I),        # /mobiles/slug
    "devicespecifications": re.compile(r"/model/[0-9a-f]+", re.I),
}

# Sites that REQUIRE a scrape_identifier (Pixel). For these, the identifier is
# supplied by the admin (the support.google.com URL is shared/ambiguous), so we
# don't extract it from the URL -- we just require the caller passed one.
_IDENTIFIER_REQUIRED = {"google_pixel_newer", "google_pixel_older"}

_WAYBACK_RE = re.compile(r"^https?://web\.archive\.org/web/[^/]+/(https?://.+)$", re.I)


def _unwrap_wayback(url: str) -> tuple[str, bool]:
    """If url is a web.archive.org wrapper, return (inner_url, True); else (url, False)."""
    m = _WAYBACK_RE.match(url.strip())
    if m:
        return unquote(m.group(1)), True
    return url.strip(), False


def _host_of(url: str) -> str:
    return (urlparse(url).hostname or "").lower()


def validate_source_url(
    site_name: str,
    url: str,
    scrape_identifier: str | None = None,
) -> UrlValidationResult:
    """
    Validate a pasted URL for a given site template.

    Returns UrlValidationResult. ok=False only on HARD failures (unparseable URL,
    host mismatch, or a Pixel site with no identifier). Shape problems produce
    warnings but keep ok=True.

    NOTE on storage: we store the URL AS PASTED (including the web.archive.org
    wrapper if present) because the scrape config/Firecrawl fetches exactly that
    URL -- the historical rows are archived snapshots on purpose. Host validation
    is performed against the UNWRAPPED inner host so archived sources pass.
    """
    raw = (url or "").strip()
    if not raw:
        return UrlValidationResult(ok=False, normalized_url=raw, error="URL is empty.")

    # Must be an absolute http(s) URL.
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return UrlValidationResult(
            ok=False, normalized_url=raw,
            error="URL must be an absolute http(s) address, e.g. https://www.gsmarena.com/...",
        )

    warnings: list[str] = []

    # Unwrap Wayback for host validation only.
    effective_url, is_wayback = _unwrap_wayback(raw)
    if is_wayback:
        warnings.append("URL is a web.archive.org snapshot; the archived page will be scraped.")
    effective_host = _host_of(effective_url)

    # ---- HARD: host must match the template ----
    expected = _SITE_HOSTS.get(site_name)
    if expected is None:
        # Unknown site_name: we can't host-check. Warn but don't block (the caller
        # already validated site_name against lookup_source_registry).
        warnings.append(f"No host rule configured for site '{site_name}'; host not verified.")
    else:
        if not any(effective_host == h or effective_host.endswith("." + h) for h in expected):
            return UrlValidationResult(
                ok=False, normalized_url=raw,
                error=(
                    f"URL host {effective_host!r} does not match site '{site_name}' "
                    f"(expected {' or '.join(expected)}). Did you paste the wrong source's URL?"
                ),
            )

    # ---- SOFT: shape check ----
    shape = _SITE_SHAPE.get(site_name)
    if shape is not None and not shape.search(effective_url):
        warnings.append(
            f"URL path does not look like a typical {site_name} product page; "
            f"accepted anyway \u2014 double-check it points at a single phone."
        )

    # ---- Pixel: identifier required ----
    ident = (scrape_identifier or "").strip() or None
    if site_name in _IDENTIFIER_REQUIRED and not ident:
        return UrlValidationResult(
            ok=False, normalized_url=raw,
            error=(
                f"Site '{site_name}' requires a scrape identifier (e.g. 'Pixel10ProXL') "
                f"in addition to the URL."
            ),
        )

    return UrlValidationResult(
        ok=True,
        normalized_url=raw,
        scrape_identifier=ident,
        warnings=warnings,
    )
