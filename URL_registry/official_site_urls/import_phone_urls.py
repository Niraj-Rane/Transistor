import json
import os
from pathlib import Path
from supabase import create_client, Client
from dotenv import load_dotenv

load_dotenv()

# ══════════════════════════════════════════════════════════════
# Supabase client
# ══════════════════════════════════════════════════════════════

supabase: Client = create_client(
    os.getenv("SUPABASE_URL"),
    os.getenv("SUPABASE_SERVICE_ROLE_KEY")
)

# ══════════════════════════════════════════════════════════════
# File → (brand, site_name) mapping
#
# site_name values must exactly match pipeline.lookup_source_registry:
#   apple_official, nothing_official, google_pixel_newer,
#   google_pixel_older, iqoo_official, motorola_official,
#   oneplus_official, oppo_official, poco_official,
#   realme_official, vivo_official, xiaomi_and_redmi_official,
#   samsung_direct_scrape, samsung_one_click,
#   samsung_specs_expand_2019_2020, samsung_specs_expand_2020_2023,
#   samsung_specs_expand_2023_2026, smartprix, gsmarena,
#   devicespecification
#
# CMF phones use "nothing_official" — same website (in.nothing.tech),
# same config template. Brand column ("CMF") is what distinguishes
# them from Nothing phones in the registry.
#
# Both Redmi and Xiaomi share "xiaomi_and_redmi_official" — same
# mi.com website and same config template. Brand column ("Redmi"
# or "Xiaomi") distinguishes them in the registry.
#
# Samsung is split into 5 site_names by scrape strategy:
#   samsung_direct_scrape         → flagship/Z series (direct .specification__inner)
#   samsung_one_click             → S+ models needing tab click first
#   samsung_specs_expand_2019_2020 → older models with .product-specs__highlights-wrap
#   samsung_specs_expand_2020_2023 → mid-era models with .spec-highlight__detail-wrap
#   samsung_specs_expand_2023_2026 → recent models with #specs + CTA expand button
# ══════════════════════════════════════════════════════════════

FILE_CONFIG = {
    'apple_iphones_urls.json':                          ('Apple',    'apple_official'),
    'cmf_phones_urls.json':                             ('CMF',      'nothing_official'),
    'google_pixel_newer_phones_urls.json':              ('Google',   'google_pixel_newer'),
    'google_pixel_older_phones_urls.json':              ('Google',   'google_pixel_older'),
    'iqoo_phones_urls.json':                            ('iQOO',     'iqoo_official'),
    'motorola_phones_urls.json':                        ('Motorola', 'motorola_official'),
    'nothing_phones_urls.json':                         ('Nothing',  'nothing_official'),
    'oneplus_phones_urls.json':                         ('OnePlus',  'oneplus_official'),
    'oppo_phones_urls.json':                            ('OPPO',     'oppo_official'),
    'poco_phones_urls.json':                            ('POCO',     'poco_official'),
    'realme_phones_urls.json':                          ('Realme',   'realme_official'),
    'redmi_phones_urls.json':                           ('Redmi',    'xiaomi_and_redmi_official'),
    'xiaomi_phones_urls.json':                          ('Xiaomi',   'xiaomi_and_redmi_official'),
    'vivo_phones_urls.json':                            ('Vivo',     'vivo_official'),
    'samsung_direct_scrape_phones_urls.json':           ('Samsung',  'samsung_direct_scrape'),
    'samsung_one-click_phones_urls.json':               ('Samsung',  'samsung_one_click'),
    'samsung_specs-expand_2019-2020_phones_urls.json':  ('Samsung',  'samsung_specs_expand_2019_2020'),
    'samsung_specs-expand_2020-2023_phones_urls.json':  ('Samsung',  'samsung_specs_expand_2020_2023'),
    'samsung_specs-expand_2023-2026_phones_urls.json':  ('Samsung',  'samsung_specs_expand_2023_2026'),
}

# ══════════════════════════════════════════════════════════════
# scrape_identifier logic
#
# Pixel newer → model_name with spaces stripped
#   "Pixel 9 Pro XL 5G" → "Pixel9ProXL5G"
#   Injected as {{PHONE_ID}} into the DOM selector #{{PHONE_ID}}
#
# Pixel older → exact model_name as-is
#   "Pixel 5a 5G" → "Pixel 5a 5G"
#   Injected as {{PHONE_NAME}} for text-content matching
#
# All other brands → None (template uses {{URL}} only)
# ══════════════════════════════════════════════════════════════

def get_scrape_identifier(site_name: str, model_name: str) -> str | None:
    if site_name == 'google_pixel_newer':
        return model_name.replace(' ', '')   # e.g. "Pixel9ProXL5G"
    if site_name == 'google_pixel_older':
        return model_name                    # e.g. "Pixel 5a 5G"
    return None


# ══════════════════════════════════════════════════════════════
# Core import function
# ══════════════════════════════════════════════════════════════

def import_file(json_path: str, brand: str, site_name: str) -> dict:
    print(f"\n📱 {brand} — {site_name}")

    if not Path(json_path).exists():
        print(f"   ⚠️  File not found: {json_path}")
        return {'success': 0, 'errors': 0, 'skipped': True}

    with open(json_path, 'r', encoding='utf-8') as f:
        phones = json.load(f)

    if not phones:
        print(f"   ⚠️  Empty file")
        return {'success': 0, 'errors': 0, 'skipped': True}

    print(f"   {len(phones)} models found")

    records = []
    for phone in phones:
        model_name = phone.get('model_name')
        url        = phone.get('url')

        if not model_name or not url:
            print(f"   ⚠️  Skipping invalid entry: {phone}")
            continue

        records.append({
            'brand':             brand,
            'model_name':        model_name,
            'url':               url,
            'site_name':         site_name,
            'scrape_identifier': get_scrape_identifier(site_name, model_name),
            'status':            'not_scraped',
        })

    if not records:
        print(f"   ⚠️  No valid records after validation")
        return {'success': 0, 'errors': 0, 'skipped': True}

    # Upsert in batches of 500
    # on_conflict matches the unique index: (brand, model_name, site_name)
    # DO UPDATE ensures scrape_identifier and url stay current on re-runs
    BATCH = 500
    success_count = 0
    error_count   = 0

    for i in range(0, len(records), BATCH):
        batch = records[i : i + BATCH]
        batch_num = i // BATCH + 1
        try:
            response = (
                supabase
                .schema('pipeline')
                .table('url_registry')
                .upsert(
                    batch,
                    on_conflict='brand,model_name,site_name'
                )
                .execute()
            )
            inserted = len(response.data) if response.data else len(batch)
            success_count += inserted
            print(f"   ✅ Batch {batch_num}: {inserted} records upserted")
        except Exception as e:
            print(f"   ❌ Batch {batch_num}: {e}")
            error_count += len(batch)

    return {'success': success_count, 'errors': error_count, 'skipped': False}


# ══════════════════════════════════════════════════════════════
# Main
# ══════════════════════════════════════════════════════════════

def main():
    print("=" * 60)
    print("🚀 Phone URL Import — pipeline.url_registry")
    print("=" * 60)

    # Resolve directory of this script so it works from any cwd
    script_dir = Path(__file__).parent
    results = {}

    for filename, (brand, site_name) in FILE_CONFIG.items():
        json_path = script_dir / filename
        result    = import_file(str(json_path), brand, site_name)
        results[filename] = result

    # ── Overall summary ───────────────────────────────────────
    print("\n" + "=" * 60)
    print("📊 Import Summary")
    print("=" * 60)

    total_success = sum(r['success'] for r in results.values())
    total_errors  = sum(r['errors']  for r in results.values())
    total_skipped = sum(1 for r in results.values() if r['skipped'])

    print(f"   ✅ Total records upserted : {total_success}")
    print(f"   ❌ Total errors           : {total_errors}")
    print(f"   ⚠️  Files skipped          : {total_skipped}")

    # ── Database verification ─────────────────────────────────
    print("\n📊 Records in database by brand:")
    try:
        response = (
            supabase
            .schema('pipeline')
            .table('url_registry')
            .select('brand, site_name')
            .execute()
        )

        # Count by brand
        brand_counts: dict[str, int] = {}
        for row in response.data:
            brand_counts[row['brand']] = brand_counts.get(row['brand'], 0) + 1

        for brand, count in sorted(brand_counts.items()):
            print(f"   {brand:<12} {count} URLs")

        print(f"\n   Total: {len(response.data)} URLs")

        # Samsung breakdown by site_name
        print("\n📊 Samsung breakdown by site_name:")
        site_counts: dict[str, int] = {}
        for row in response.data:
            if row['brand'] == 'Samsung':
                site_counts[row['site_name']] = site_counts.get(row['site_name'], 0) + 1
        for site, count in sorted(site_counts.items()):
            print(f"   {site:<45} {count} URLs")

        # Pixel verification — confirm scrape_identifiers populated
        print("\n📊 Google Pixel scrape_identifier spot check:")
        pixel_response = (
            supabase
            .schema('pipeline')
            .table('url_registry')
            .select('model_name, site_name, scrape_identifier')
            .eq('brand', 'Google')
            .order('site_name')
            .order('model_name')
            .execute()
        )
        for row in pixel_response.data:
            identifier = row['scrape_identifier'] or '— (none)'
            print(f"   [{row['site_name']}]  {row['model_name']:<25}  →  {identifier}")

    except Exception as e:
        print(f"   ⚠️  Could not fetch verification data: {e}")


if __name__ == '__main__':
    main()
