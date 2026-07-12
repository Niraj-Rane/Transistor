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
# File → brand mapping
#
# All entries use site_name = 'gsmarena' — mapped to the
# gsmarena_config_template in pipeline.lookup_source_registry.
#
# scrape_identifier is always NULL for GSMArena — the template
# uses {{URL}} only, one dedicated URL per phone.
#
# Files live in a separate folder from the official site URLs.
# Point GSMARENA_DIR at that folder before running.
# ══════════════════════════════════════════════════════════════

GSMARENA_DIR = Path(__file__).parent  # ← change this to your gsmarena folder path

FILE_CONFIG = {
    'apple_iphone_gsmarena_urls.json':   'Apple',
    'cmf_gsmarena_urls.json':            'CMF',
    'google_pixel_gsmarena_urls.json':   'Google',
    'iqoo_gsmarena_urls.json':           'iQOO',
    'motorola_gsmarena_urls.json':       'Motorola',
    'nothing_gsmarena_urls.json':        'Nothing',
    'oneplus_gsmarena_urls.json':        'OnePlus',
    'oppo_gsmarena_urls.json':           'OPPO',
    'poco_gsmarena_urls.json':           'POCO',
    'realme_gsmarena_urls.json':         'Realme',
    'redmi_gsmarena_urls.json':          'Redmi',
    'samsung_gsmarena_urls.json':        'Samsung',
    'vivo_gsmarena_urls.json':           'Vivo',
    'xiaomi_gsmarena_urls.json':         'Xiaomi',
}

SITE_NAME = 'gsmarena'


# ══════════════════════════════════════════════════════════════
# Core import function
# ══════════════════════════════════════════════════════════════

def import_file(json_path: str, brand: str) -> dict:
    print(f"\n📱 {brand} — {SITE_NAME}")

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
            'site_name':         SITE_NAME,
            'scrape_identifier': None,
            'status':            'not_scraped',
        })

    if not records:
        print(f"   ⚠️  No valid records after validation")
        return {'success': 0, 'errors': 0, 'skipped': True}

    # Upsert in batches of 500
    # on_conflict matches the unique index: (brand, model_name, site_name)
    # DO UPDATE ensures url stays current on re-runs
    BATCH = 500
    success_count = 0
    error_count   = 0

    for i in range(0, len(records), BATCH):
        batch     = records[i : i + BATCH]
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
    print("🚀 GSMArena URL Import — pipeline.url_registry")
    print("=" * 60)
    print(f"   Source folder: {GSMARENA_DIR.resolve()}")

    results = {}

    for filename, brand in FILE_CONFIG.items():
        json_path = GSMARENA_DIR / filename
        result    = import_file(str(json_path), brand)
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
    print("\n📊 GSMArena records in database by brand:")
    try:
        response = (
            supabase
            .schema('pipeline')
            .table('url_registry')
            .select('brand')
            .eq('site_name', SITE_NAME)
            .execute()
        )

        brand_counts: dict[str, int] = {}
        for row in response.data:
            brand_counts[row['brand']] = brand_counts.get(row['brand'], 0) + 1

        for brand, count in sorted(brand_counts.items()):
            print(f"   {brand:<12} {count} URLs")

        print(f"\n   Total GSMArena URLs: {len(response.data)}")

    except Exception as e:
        print(f"   ⚠️  Could not fetch verification data: {e}")


if __name__ == '__main__':
    main()
