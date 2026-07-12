## Step 24: Schema and trigger

#### pipeline (schema)

```sql
CREATE SCHEMA IF NOT EXISTS pipeline;
```

#### public.trigger_set_timestamp() [function]

```sql
CREATE OR REPLACE FUNCTION public.trigger_set_timestamp()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;
```

## Step 25: Config Template Table

#### pipeline.scraper_config_templates

```sql
CREATE TABLE pipeline.scraper_config_templates (
    template_id SERIAL PRIMARY KEY,
    template_name TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    config_template JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (template_name, version)
);
CREATE TRIGGER update_scraper_config_templates_updated_at
BEFORE UPDATE ON pipeline.scraper_config_templates
FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

COMMENT ON TABLE pipeline.scraper_config_templates IS 'Reusable Firecrawl JSON config templates. One per site type. Templates may contain {{URL}}, {{PHONE_ID}}, or {{PHONE_NAME}} placeholders substituted by the backend at runtime.';
COMMENT ON COLUMN pipeline.scraper_config_templates.config_template IS 'Full Firecrawl /scrape API config as JSONB. Placeholders: {{URL}} for all standard sites, {{PHONE_ID}} for newer Pixel models (spaces removed e.g. Pixel10a), {{PHONE_NAME}} for legacy Pixel models (exact text e.g. Pixel 5a (5G)).';

INSERT INTO pipeline.scraper_config_templates (template_name, version, config_template) VALUES

-- 1. apple
(
  'apple_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''#sections''); if (c) { document.body.innerHTML = c.outerHTML; }"
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": false,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 2. devicespecification
(
  'devicespecification_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 10000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 4000
      },
      {
        "type": "executeJavascript",
        "script": "const el = document.querySelector(''.checkbox > div''); if (el) el.click();"
      },
      {
        "type": "wait",
        "milliseconds": 3000
      },
      {
        "type": "scrape"
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ]
  }'::jsonb
),

-- 3. google_pixel_newer
(
  'google_pixel_newer_config_template',
  1,
  '{
    "url": "https://support.google.com/pixelphone/answer/7158570",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "click",
        "selector": "#{{PHONE_ID}}"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var btn=document.querySelector(''#{{PHONE_ID}}''); var content=btn?.parentElement.nextElementSibling.querySelector(''.zippy-content''); if(content){ document.body.innerHTML=content.outerHTML; document.body.style.margin=''0''; }"
      },
      {
        "type": "wait",
        "milliseconds": 500
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": false,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 4. google_pixel_older
(
  'google_pixel_older_config_template',
  1,
  '{
    "url": "https://support.google.com/pixelphone/answer/16043605",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "[...document.querySelectorAll(''a.zippy'')].find(a => a.textContent.trim() === ''{{PHONE_NAME}}'')?.click()"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var btn=[...document.querySelectorAll(''a.zippy'')].find(a=>a.textContent.trim()===''{{PHONE_NAME}}''); var content=btn?.parentElement.nextElementSibling.querySelector(''.zippy-content''); if(content){ document.body.innerHTML=content.outerHTML; document.body.style.margin=''0''; }"
      },
      {
        "type": "wait",
        "milliseconds": 500
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": false,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 5. gsmarena
(
  'gsmarena_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''#specs-list''); if (c) { document.body.innerHTML = c.outerHTML; }"
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": false,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 6. iqoo
(
  'iqoo_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 2000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 3000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''.nav-content'')?.remove();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": true,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 7. motorola
(
  'motorola_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 5000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "wait",
        "milliseconds": 1500
      },
      {
        "type": "click",
        "selector": "#technicalSpecs"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''#specifications-pdp''); if (c) { document.body.innerHTML = c.outerHTML; }"
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": false,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 8. nothing
(
  'nothing_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 5000
      },
      {
        "type": "executeJavascript",
        "script": "Array.from(document.querySelectorAll(''button'')).find(b => b.innerText.trim() === ''Stay on'')?.click();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var el=[...document.querySelectorAll(''h4.type-body'')].find(e=>e.textContent.trim()===''Specs''); if(el){ var clickable = el.closest(''button, div''); clickable?.click(); }"
      },
      {
        "type": "wait",
        "selector": "button[title=''Open section'']"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelectorAll(''button[title=\"Open section\"]'').forEach(b=>b.click());"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "var c=document.querySelector(''.hide-scrollbar.fixed''); if(c){ document.body.innerHTML=c.outerHTML; document.body.style.margin=''0''; }"
      },
      {
        "type": "wait",
        "milliseconds": 1000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "blockAds": true,
    "onlyMainContent": false,
    "timeout": 60000
  }'::jsonb
),

-- 9. oneplus
(
  'oneplus_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 2000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 3000
      },
      {
        "type": "executeJavascript",
        "script": "const selectors=[''#op-nav-container'',''#section-header'',''#navigation-container'']; selectors.forEach(sel=>{ document.querySelectorAll(sel).forEach(e=>e.remove()); });"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": true,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 10. oppo
(
  'oppo_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 2000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 3000
      },
      {
        "type": "executeJavascript",
        "script": "const selectors=[''.oppo-navbar-v2-black'',''.oppo-navbar-v2-light'']; selectors.forEach(sel=>{ document.querySelectorAll(sel).forEach(e=>e.remove()); }); document.querySelectorAll(''.op-content-wrapper'').forEach(e=>{ if(e.offsetHeight<150){ e.remove(); } });"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": true,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 11. poco
(
  'poco_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 3000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''#wm-ipp-base'')?.remove();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''.nav-bar.J_navBar'')?.remove();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "(async () => { const start = Date.now(); while (Date.now() - start < 10000) { const el = [...document.querySelectorAll(''*'')].find(e => e.textContent.trim() === ''Specs''); if (el) break; await new Promise(r => setTimeout(r, 500)); } })();"
      },
      {
        "type": "executeJavascript",
        "script": "(async () => { const el = [...document.querySelectorAll(''*'')].find(e => { const t = e.textContent.trim().toLowerCase(); return t.length < 30 && t === ''specs''; }); if (!el) return; const link = el.closest(''a''); if (link && link.href) { window.location.href = link.href; } else { let node = el; for (let i = 0; i < 5 && node; i++) { try { node.click(); } catch (e) {} node = node.parentElement; } } })();"
      },
      {
        "type": "wait",
        "milliseconds": 3000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "blockAds": true,
    "onlyMainContent": false,
    "timeout": 60000
  }'::jsonb
),

-- 12. realme
(
  'realme_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 2000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "const selectors=[''.sec-navbar-sticky'',''.product-nav'']; selectors.forEach(sel=>{ document.querySelectorAll(sel).forEach(e=>e.remove()); });"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": true,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 13. samsung_direct_scrape
(
  'samsung_direct_scrape_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 4000
      },
      {
        "type": "wait",
        "selector": ".specification__inner"
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''#wm-ipp-base'')?.remove();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelectorAll(''.floating-navigation__wrap'').forEach(e => e.remove());"
      },
      {
        "type": "wait",
        "milliseconds": 1500
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''.specification__inner''); if (c) { document.body.innerHTML = c.outerHTML; document.body.style.margin = ''0''; }"
      },
      {
        "type": "wait",
        "milliseconds": 1000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "blockAds": true,
    "onlyMainContent": false,
    "timeout": 60000
  }'::jsonb
),

-- 14. samsung_one-click
(
  'samsung_one-click_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 4000
      },
      {
        "type": "wait",
        "selector": "[id*=''tab-list-id01_pd_g_spec'']"
      },
      {
        "type": "click",
        "selector": "[id*=''tab-list-id01_pd_g_spec'']"
      },
      {
        "type": "wait",
        "selector": ".specification__inner"
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''#wm-ipp-base'')?.remove();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelectorAll(''.floating-navigation__wrap'').forEach(e => e.remove());"
      },
      {
        "type": "wait",
        "milliseconds": 1500
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''.specification__inner''); if (c) { document.body.innerHTML = c.outerHTML; document.body.style.margin = ''0''; }"
      },
      {
        "type": "wait",
        "milliseconds": 1000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "blockAds": true,
    "onlyMainContent": false,
    "timeout": 60000
  }'::jsonb
),

-- 15. samsung_specs-expand_2019-2020
(
  'samsung_specs-expand_2019-2020_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 4000
      },
      {
        "type": "wait",
        "selector": ".product-specs__highlights-list"
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''#wm-ipp-base'')?.remove();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelectorAll(''.product-details-anchor-navi'').forEach(e => e.remove());"
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''.show_btn'')?.click();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''.product-specs__highlights-wrap''); if (c) { document.body.innerHTML = c.outerHTML; document.body.style.margin = ''0''; }"
      },
      {
        "type": "wait",
        "milliseconds": 1000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "blockAds": true,
    "onlyMainContent": false,
    "timeout": 60000
  }'::jsonb
),

-- 16. samsung_specs-expand_2020-2023
(
  'samsung_specs-expand_2020-2023_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 4000
      },
      {
        "type": "wait",
        "selector": ".spec-highlight__detail-wrap"
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''#wm-ipp-base'')?.remove();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelectorAll(''#anchorContainer'').forEach(e => e.remove());"
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''.spec-highlight__button'')?.click();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''.spec-highlight__detail-wrap''); if (c) { document.body.innerHTML = c.outerHTML; document.body.style.margin = ''0''; }"
      },
      {
        "type": "wait",
        "milliseconds": 1000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "blockAds": true,
    "onlyMainContent": false,
    "timeout": 60000
  }'::jsonb
),

-- 17. samsung_specs-expand_2023-2026
(
  'samsung_specs-expand_2023-2026_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 4000
      },
      {
        "type": "wait",
        "selector": "#tabPanelid"
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''#wm-ipp-base'')?.remove();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelectorAll(''.pdd39-anchor-nav__header'').forEach(e => e.remove());"
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelector(''.cta.cta--underline-v2'')?.click();"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''#specs''); if (c) { document.body.innerHTML = c.outerHTML; document.body.style.margin = ''0''; }"
      },
      {
        "type": "wait",
        "milliseconds": 1000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "blockAds": true,
    "onlyMainContent": false,
    "timeout": 60000
  }'::jsonb
),

-- 18. smartprix
(
  'smartprix_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 1000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      },
      {
        "type": "executeJavascript",
        "script": "var c = document.querySelector(''div.sm-fullspecs.two-column''); if (c) { document.body.innerHTML = c.outerHTML; }"
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": false,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 19. vivo
(
  'vivo_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 2000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "document.querySelectorAll(''.nav-container'').forEach(e=>e.remove());"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": true,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
),

-- 20. xiaomi_and_redmi
(
  'xiaomi_and_redmi_config_template',
  1,
  '{
    "url": "{{URL}}",
    "formats": ["markdown"],
    "waitFor": 2000,
    "actions": [
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "executeJavascript",
        "script": "const selectors=[''.xm-navbar__container'',''.xm-navbar--fixed'',''.shared-header__navigation'',''.J_nav-bar-con'']; selectors.forEach(sel=>{ document.querySelectorAll(sel).forEach(e=>e.remove()); });"
      },
      {
        "type": "wait",
        "milliseconds": 2000
      },
      {
        "type": "screenshot",
        "fullPage": true
      }
    ],
    "onlyMainContent": true,
    "blockAds": true,
    "timeout": 60000
  }'::jsonb
)

ON CONFLICT (template_name, version) DO NOTHING;
```

## Step 26: URL Registry table

### Step 26.1: Lookup Table for site name

#### pipeline.lookup_source_registry

```sql
CREATE TABLE pipeline.lookup_source_registry (
    site_name TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    template_id INTEGER NOT NULL
        REFERENCES pipeline.scraper_config_templates(template_id),
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

COMMENT ON TABLE pipeline.lookup_source_registry IS
'Lookup table for supported phone specification sources (websites).';

COMMENT ON COLUMN pipeline.lookup_source_registry.site_name IS
'Stable identifier used as foreign key (e.g. gsmarena, smartprix, official).';

COMMENT ON COLUMN pipeline.lookup_source_registry.display_name IS
'Human-readable name shown in admin UI.';

INSERT INTO pipeline.lookup_source_registry (site_name, display_name, template_id)
VALUES
('apple_official', 'Apple Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'apple_config_template' ORDER BY version DESC LIMIT 1)),

('devicespecification', 'DeviceSpecification', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'devicespecification_config_template' ORDER BY version DESC LIMIT 1)),

('google_pixel_newer', 'Google Pixel (Pixel 6 onwards)', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'google_pixel_newer_config_template' ORDER BY version DESC LIMIT 1)),

('google_pixel_older', 'Google Pixel (Legacy Models)', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'google_pixel_older_config_template' ORDER BY version DESC LIMIT 1)),

('gsmarena', 'GSMArena', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'gsmarena_config_template' ORDER BY version DESC LIMIT 1)),

('iqoo_official', 'iQOO Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'iqoo_config_template' ORDER BY version DESC LIMIT 1)),

('motorola_official', 'Motorola Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'motorola_config_template' ORDER BY version DESC LIMIT 1)),

('nothing_official', 'Nothing / CMF Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'nothing_config_template' ORDER BY version DESC LIMIT 1)),

('oneplus_official', 'OnePlus Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'oneplus_config_template' ORDER BY version DESC LIMIT 1)),

('oppo_official', 'OPPO Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'oppo_config_template' ORDER BY version DESC LIMIT 1)),

('poco_official', 'POCO Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'poco_config_template' ORDER BY version DESC LIMIT 1)),

('realme_official', 'Realme Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'realme_config_template' ORDER BY version DESC LIMIT 1)),

('samsung_direct_scrape', 'Samsung (Direct Scrape)', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'samsung_direct_scrape_config_template' ORDER BY version DESC LIMIT 1)),

('samsung_one_click', 'Samsung (One-Click)', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'samsung_one-click_config_template' ORDER BY version DESC LIMIT 1)),

('samsung_specs_expand_2019_2020', 'Samsung Specs Expand (2019–2020)', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'samsung_specs-expand_2019-2020_config_template' ORDER BY version DESC LIMIT 1)),

('samsung_specs_expand_2020_2023', 'Samsung Specs Expand (2020–2023)', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'samsung_specs-expand_2020-2023_config_template' ORDER BY version DESC LIMIT 1)),

('samsung_specs_expand_2023_2026', 'Samsung Specs Expand (2023–2026)', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'samsung_specs-expand_2023-2026_config_template' ORDER BY version DESC LIMIT 1)),

('smartprix', 'Smartprix', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'smartprix_config_template' ORDER BY version DESC LIMIT 1)),

('vivo_official', 'Vivo Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'vivo_config_template' ORDER BY version DESC LIMIT 1)),

('xiaomi_and_redmi_official', 'Xiaomi & Redmi Official', (SELECT template_id FROM pipeline.scraper_config_templates WHERE template_name = 'xiaomi_and_redmi_config_template' ORDER BY version DESC LIMIT 1))

ON CONFLICT (site_name) DO NOTHING;
```

### Step 26.2: URL registry main table

#### pipeline.url_registry

```sql
CREATE TABLE pipeline.url_registry (
    url_id SERIAL PRIMARY KEY,
    brand TEXT NOT NULL,
    model_name TEXT NOT NULL,
    url TEXT NOT NULL,
    site_name TEXT NOT NULL
        REFERENCES pipeline.lookup_source_registry(site_name) ON UPDATE CASCADE,
    scrape_identifier TEXT,
    status TEXT NOT NULL DEFAULT 'not_scraped'
        CHECK (status IN ('not_scraped', 'currently_scraping', 'scraped_raw', 'stored_mainDB')),
    last_youtube_search_at TIMESTAMPTZ,
    youtube_search_count   INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TRIGGER update_url_registry_updated_at
BEFORE UPDATE ON pipeline.url_registry
FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

CREATE UNIQUE INDEX idx_url_registry_phone_source ON pipeline.url_registry (brand, model_name, site_name);
CREATE INDEX idx_url_registry_status       ON pipeline.url_registry (status);
CREATE INDEX idx_url_registry_site         ON pipeline.url_registry (site_name);
CREATE INDEX idx_url_registry_brand        ON pipeline.url_registry (brand);
CREATE INDEX idx_url_registry_brand_status ON pipeline.url_registry (brand, status);

COMMENT ON TABLE pipeline.url_registry IS 'One row per (brand, model, source site). Pixel phones use scrape_identifier instead of url since they share two Google support pages.';
COMMENT ON COLUMN pipeline.url_registry.scrape_identifier IS 'Pixel phones only. Newer: model name with spaces stripped (e.g. Pixel10a) → {{PHONE_ID}}. Older: exact display name (e.g. Pixel 5a (5G)) → {{PHONE_NAME}}.';
COMMENT ON COLUMN pipeline.url_registry.status IS 'Pipeline lifecycle: not_scraped → currently_scraping → scraped_raw → stored_mainDB. Prevents concurrent duplicate scrapes.';

-- Create atomic increment function for YouTube search count
CREATE OR REPLACE FUNCTION increment_youtube_search_count(_url_registry_id INT)
RETURNS VOID AS $$
BEGIN
  UPDATE pipeline.url_registry
  SET
    last_youtube_search_at = NOW(),
    youtube_search_count   = youtube_search_count + 1
  WHERE url_id = _url_registry_id;
END;
$$ LANGUAGE plpgsql;
```

## Step 27: Scraper execution table

#### pipeline.scrape_executions

```sql
CREATE TABLE pipeline.scrape_executions (
    execution_id    SERIAL      PRIMARY KEY,
    url_registry_id INTEGER     NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    template_id     INTEGER     NOT NULL
        REFERENCES pipeline.scraper_config_templates(template_id),
    success         BOOLEAN,
    duration_ms INTEGER,
    error_message   TEXT,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at     TIMESTAMPTZ
);

CREATE INDEX idx_executions_url_registry ON pipeline.scrape_executions (url_registry_id);
CREATE INDEX idx_executions_success      ON pipeline.scrape_executions (success);
CREATE INDEX idx_executions_template     ON pipeline.scrape_executions (template_id);
CREATE INDEX idx_executions_started_at   ON pipeline.scrape_executions (started_at DESC);

COMMENT ON TABLE pipeline.scrape_executions IS 'Append-only event log for every Firecrawl execution attempt (success and failure). Used to diagnose template breakage after site redesigns.';
COMMENT ON COLUMN pipeline.scrape_executions.error_message IS 'NULL on success. On failure: error returned by Firecrawl API or backend (timeout, network failure, etc.).';
COMMENT ON COLUMN pipeline.scrape_executions.duration_ms IS 'The time taken to execute a scraping process.';
COMMENT ON COLUMN pipeline.scrape_executions.finished_at IS 'NULL if execution crashed before completion. Populated by backend on both success and failure.';
```

## Step 28: Raw Scraped data table

```sql
-- Storage structure:
--   raw_files/
--     {brand}/{model}/official/
--       {brand}-{model}-official-{DD-MM-YY-HH-MM-SS}.md
--       screenshot_before-{brand}-{model}-official-{DD-MM-YY-HH-MM-SS}.png
--       screenshot_after-{brand}-{model}-official-{DD-MM-YY-HH-MM-SS}.png
--     {brand}/{model}/GSMarena/
--       {brand}-{model}-gsm-{DD-MM-YY-HH-MM-SS}.md
--       screenshot_before-{brand}-{model}-gsm-{DD-MM-YY-HH-MM-SS}.png
--       screenshot_after-{brand}-{model}-gsm-{DD-MM-YY-HH-MM-SS}.png
--     {brand}/{model}/Smartprix/
--       {brand}-{model}-smartprix-{DD-MM-YY-HH-MM-SS}.md
--       ...
```

#### pipeline.raw_scraped_data

```sql
CREATE TABLE pipeline.raw_scraped_data (
    raw_id SERIAL PRIMARY KEY,
    url_registry_id INTEGER NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    execution_id INTEGER NOT NULL UNIQUE
        REFERENCES pipeline.scrape_executions(execution_id) ON DELETE RESTRICT,
    template_id INTEGER NOT NULL
        REFERENCES pipeline.scraper_config_templates(template_id),
    phone_brand TEXT NOT NULL,
    phone_model TEXT NOT NULL,
    -- Supabase Storage URLs (private bucket, signed URLs generated at access time)
    markdown_path TEXT NOT NULL,
    screenshot_before_path TEXT,
    screenshot_after_path TEXT,
    file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes >= 0),
    status TEXT NOT NULL DEFAULT 'review_pending'
        CHECK (status IN ('review_pending','reviewed','forwarded_for_extraction')),
    scraped_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_raw_scraped_latest ON pipeline.raw_scraped_data (url_registry_id, scraped_at DESC);
CREATE INDEX idx_raw_scraped_status ON pipeline.raw_scraped_data (status);
CREATE INDEX idx_raw_scraped_brand  ON pipeline.raw_scraped_data (phone_brand);

COMMENT ON TABLE pipeline.raw_scraped_data IS 'One row per successful Firecrawl scrape. Stores Supabase Storage URLs for the markdown and screenshots. No inline content — files live in raw_files bucket.';
COMMENT ON COLUMN pipeline.raw_scraped_data.execution_id IS 'FK to scrape_executions. UNIQUE — one artifact row per execution. Links artifact back to the exact execution event that produced it.';
COMMENT ON COLUMN pipeline.raw_scraped_data.markdown_path IS 'Supabase Storage URL. Path: raw_files/{brand}/{model}/{source}/{brand}-{model}-{source_short}-{timestamp}.md';
COMMENT ON COLUMN pipeline.raw_scraped_data.screenshot_before_path IS 'NULL for sites with no before screenshot (e.g. nothing_official, apple_official).';
COMMENT ON COLUMN pipeline.raw_scraped_data.screenshot_after_path IS 'NULL for sites that do plain full-page scrapes with no DOM replacement (e.g. iqoo_official, oneplus_official, oppo_official, realme_official, vivo_official, xiaomi_and_redmi_official).';
COMMENT ON COLUMN pipeline.raw_scraped_data.status IS 'Post-scrape review state: review_pending → reviewed → forwarded_for_extraction.';
```

## Step 29: Youtube channels table

#### pipeline.youtube_channels

```sql
CREATE TABLE pipeline.youtube_channels (
    channel_id      SERIAL          PRIMARY KEY,
    yt_channel_id   TEXT            NOT NULL,
    channel_name    TEXT            NOT NULL,
    channel_handle  TEXT            NOT NULL,
    language        TEXT            NOT NULL,
    is_india_market BOOLEAN         NOT NULL DEFAULT TRUE,
    is_active       BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT youtube_channels_yt_channel_id_unique UNIQUE (yt_channel_id),
    CONSTRAINT youtube_channels_handle_unique         UNIQUE (channel_handle)
);

CREATE TRIGGER update_youtube_channels_updated_at
    BEFORE UPDATE ON pipeline.youtube_channels
    FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

COMMENT ON TABLE pipeline.youtube_channels IS
'Curated operational registry of YouTube channels for phone review ingestion.
Single source of channel identity — never duplicated downstream.
Only rows where is_active = TRUE are included in search runs.';

COMMENT ON COLUMN pipeline.youtube_channels.yt_channel_id IS
'YouTube channel ID as returned by the Data API v3 (e.g. UCBJycsmduvYEL83-oeldPoA).
Must be resolved via channels.list API before insert — handle alone is insufficient for search queries.';

COMMENT ON COLUMN pipeline.youtube_channels.channel_handle IS
'YouTube handle (e.g. @TrakinTechEnglish). Unique. Used for display and manual lookup.';

COMMENT ON COLUMN pipeline.youtube_channels.language IS
'Primary language(s) of channel content. Drives transcript fetch language priority.
Values: ''English'' | ''Hindi'' | ''Hindi/English''.';

COMMENT ON COLUMN pipeline.youtube_channels.is_india_market IS
'TRUE for Indian channels used in standard pipeline runs.
FALSE for international channels (e.g. MKBHD, Mrwhosetheboss, JerryRigEverything)
included only for selective use cases outside the Indian market analysis.';

COMMENT ON COLUMN pipeline.youtube_channels.is_active IS
'Set FALSE to pause a channel from all search runs without deleting its video or transcript history.';

INSERT INTO pipeline.youtube_channels
    (yt_channel_id, channel_name, channel_handle, language, is_india_market, is_active)
VALUES

-- Indian - English
('UCn7DATpF0Nk-YJmjw4gMwfg', 'Trakin Tech English', '@TrakinTechEnglish', 'English',       TRUE, TRUE),
('UCdp6GUwjKscp5ST4M4WgIpw', 'TechWiser',           '@techwiser',          'English',       TRUE, TRUE),
('UCvpfclapgcuJo0M_x65pfRw', 'Beebom',              '@beebomco',             'English',       TRUE, TRUE),
('UCKk9JCBLDy6bOp5cUAQYrUQ', 'Sillycorns',           '@SillycornsMedia',          'English',       TRUE, TRUE),
('UCGfluwZUeQNG5HvHuKfSKgw', 'MobiScrub',           '@mobiscrub',          'English',       TRUE, TRUE),

-- Indian - Hindi
('UCEPL07qzVsOcHd3sMUws65g', 'Trakin Tech',         '@TrakinTech',         'Hindi',         TRUE, TRUE),
('UCOhHO2ICt0ti9KAh-QHvttQ', 'Technical Guruji',    '@TechnicalGuruji',    'Hindi',         TRUE, TRUE),
('UCdoDYkupTElV62K7ttA_E4w', 'TechBar',             '@TechBar',            'Hindi',         TRUE, TRUE),
('UCXUJJNoP1QupwsYIWFXmsZg', 'Techburner',          '@TechBurner',         'Hindi',         TRUE, TRUE),
('UCcNFqmKvjYJ4uT7m73m9Gzw', 'MobiScrub Hindi',     '@MobiscrubHindi',     'Hindi',         TRUE, TRUE),
('UCS261lQDXjMvc8Jck-2CQEg', 'Gyan Therapy',        '@GyanTherapy',        'Hindi',         TRUE, TRUE),
('UC1tVU8H153ZFO9eRsxdJlhA', 'Technology Gyan',     '@TechnologyGyan',     'Hindi',         TRUE, TRUE),

-- International (selective use — not part of India market standard runs)
('UCBJycsmduvYEL83R_U4JriQ', 'Marques Brownlee (MKBHD)', '@mkbhd',              'English', FALSE, TRUE),
('UCMiJRAwDNSNzuYeN2uWa0pA', 'Mrwhosetheboss',          '@Mrwhosetheboss',     'English', FALSE, TRUE),
('UCWFKCr40YwOZQx8FHU_ZqqQ', 'JerryRigEverything',      '@JerryRigEverything', 'English', FALSE, TRUE)

ON CONFLICT (yt_channel_id) DO NOTHING; 
```

## Step 30: Transcript search logs table

#### pipeline.youtube_search_log

```sql
CREATE TABLE pipeline.youtube_search_log (
    search_log_id       SERIAL          PRIMARY KEY,
    url_registry_id     INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    searched_at         TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    videos_found        INTEGER         NOT NULL DEFAULT 0,
    channels_searched   INTEGER         NOT NULL DEFAULT 0,
    search_status       TEXT            NOT NULL,
    triggered_by        TEXT            NOT NULL,
    error_message       TEXT,

    CONSTRAINT youtube_search_log_videos_found_check
        CHECK (videos_found >= 0),
    CONSTRAINT youtube_search_log_channels_searched_check
        CHECK (channels_searched >= 0),
    CONSTRAINT youtube_search_log_search_status_check
        CHECK (search_status IN (
            'success_zero',
            'success_with_results',
            'failed'
        )),
    CONSTRAINT youtube_search_log_triggered_by_check
        CHECK (triggered_by IN (
            'initial',
            'admin_manual',
            'scheduled'
        ))
);

CREATE INDEX idx_yt_search_log_url_registry ON pipeline.youtube_search_log (url_registry_id);
CREATE INDEX idx_yt_search_log_searched_at  ON pipeline.youtube_search_log (searched_at DESC);
CREATE INDEX idx_yt_search_log_status       ON pipeline.youtube_search_log (search_status);

COMMENT ON TABLE pipeline.youtube_search_log IS
'Append-only log of every YouTube search run per phone. One row per search attempt.
Separates search lifecycle from video registry lifecycle.
Zero results logged as success_zero — valid terminal state, not a failure.
Source of truth for search history; url_registry.last_youtube_search_at is the fast-access
denormalized copy updated by the backend after each run.';

COMMENT ON COLUMN pipeline.youtube_search_log.search_status IS
'success_zero: search completed, no videos found on any active channel — valid terminal state.
success_with_results: search completed, one or more videos inserted into youtube_video_url_registry.
failed: search could not complete due to YouTube Data API error.';

COMMENT ON COLUMN pipeline.youtube_search_log.triggered_by IS
'initial: first search run when phone was added to pipeline.
admin_manual: operator triggered re-search from Admin UI.
scheduled: automated re-search run (future capability).';

COMMENT ON COLUMN pipeline.youtube_search_log.channels_searched IS
'Number of active channels included in this search run. Used to detect partial failures.';

COMMENT ON COLUMN pipeline.youtube_search_log.error_message IS
'NULL on success. Populated with YouTube API error detail on status = ''failed''.';
```

## Step 31: Youtube video url registry

#### pipeline.youtube_video_url_registry

```sql
CREATE TABLE pipeline.youtube_video_url_registry (
    video_registry_id   SERIAL          PRIMARY KEY,
    url_registry_id     INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    channel_id          INTEGER         NOT NULL
        REFERENCES pipeline.youtube_channels(channel_id) ON DELETE RESTRICT,
    yt_video_id         TEXT            NOT NULL,
    video_url           TEXT            NOT NULL,
    video_title         TEXT,
    published_at        TIMESTAMPTZ,
    status              TEXT            NOT NULL DEFAULT 'not_fetched',
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT youtube_video_url_registry_status_check
        CHECK (status IN (
            'not_fetched',
            'currently_fetching',
            'fetched_raw',
            'failed'
        )),
    CONSTRAINT youtube_video_url_registry_yt_video_id_length_check
        CHECK (char_length(yt_video_id) = 11),
    CONSTRAINT idx_yt_registry_phone_video
        UNIQUE (url_registry_id, yt_video_id)
);

CREATE TRIGGER update_youtube_video_url_registry_updated_at
    BEFORE UPDATE ON pipeline.youtube_video_url_registry
    FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

CREATE INDEX idx_yt_registry_url_registry ON pipeline.youtube_video_url_registry (url_registry_id);
CREATE INDEX idx_yt_registry_channel       ON pipeline.youtube_video_url_registry (channel_id);
CREATE INDEX idx_yt_registry_status        ON pipeline.youtube_video_url_registry (status);
CREATE INDEX idx_yt_registry_status_url    ON pipeline.youtube_video_url_registry (url_registry_id, status);

COMMENT ON TABLE pipeline.youtube_video_url_registry IS
'One row per (url_registry anchor, YouTube video). Populated by YouTube Data API v3 search runs.
Phone identity resolves via url_registry_id → pipeline.url_registry (JOIN to get brand, model_name).
Channel identity resolves via channel_id → pipeline.youtube_channels.
Convention: always use the gsmarena row for the phone (site_name = ''gsmarena'') as the
canonical url_registry anchor — it is the most stable, always-present source per phone.';

COMMENT ON COLUMN pipeline.youtube_video_url_registry.url_registry_id IS
'FK to pipeline.url_registry. Anchors video to a specific phone.
Convention: use site_name = ''gsmarena'' row as the stable canonical anchor per phone.
Phone brand/model resolved by joining url_registry at query time.';

COMMENT ON COLUMN pipeline.youtube_video_url_registry.channel_id IS
'FK to pipeline.youtube_channels. Channel identity lives solely here — not duplicated downstream.';

COMMENT ON COLUMN pipeline.youtube_video_url_registry.status IS
'Atomic transcript pipeline lifecycle for this video.
not_fetched:        Video registered, pipeline not yet triggered.
currently_fetching: Atomic pipeline is running (fetch + translate + process). Concurrent
                    fetch requests return 409 while in this state.
fetched_raw:        Full atomic pipeline completed — SRT stored, translated if needed,
                    processed TXT stored. Terminal success state.
failed:             Terminal content failure (private video, no captions, age-restricted).
                    Not retried automatically. Row preserved for audit.
stored_mainDB is not used in the YouTube pipeline — enrichment is incremental and
non-terminal. Extraction does not change video status.
Re-search inserts new rows only — does not modify rows already at fetched_raw or failed.';
```

## Step 31.5: RPC function

```sql
-- Migration: add_get_youtube_phones_for_brand_rpc
-- RPC function called by GET /admin/youtube/phones
-- Returns one row per phone (gsmarena anchor) with denorm search info and video counts.

CREATE OR REPLACE FUNCTION public.get_youtube_phones_for_brand(_brand TEXT)
RETURNS TABLE (
    url_registry_id         INTEGER,
    brand                   TEXT,
    model_name              TEXT,
    last_searched_at        TIMESTAMPTZ,
    search_count            INTEGER,
    last_search_status      TEXT,
    videos_total            BIGINT,
    videos_fetched_raw      BIGINT,
    videos_failed           BIGINT,
    videos_not_fetched      BIGINT
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        ur.url_id                       AS url_registry_id,
        ur.brand,
        ur.model_name,
        latest_log.searched_at          AS last_searched_at,
        ur.youtube_search_count         AS search_count,
        latest_log.search_status        AS last_search_status,
        COALESCE(vc.videos_total,       0) AS videos_total,
        COALESCE(vc.videos_fetched_raw, 0) AS videos_fetched_raw,
        COALESCE(vc.videos_failed,      0) AS videos_failed,
        COALESCE(vc.videos_not_fetched, 0) AS videos_not_fetched
    FROM pipeline.url_registry ur

    -- Most recent search log row for each phone
    LEFT JOIN LATERAL (
        SELECT searched_at, search_status
        FROM pipeline.youtube_search_log
        WHERE url_registry_id = ur.url_id
        ORDER BY searched_at DESC
        LIMIT 1
    ) latest_log ON TRUE

    -- Video counts per phone, pivoted by status
    LEFT JOIN LATERAL (
        SELECT
            COUNT(*)                                                    AS videos_total,
            COUNT(*) FILTER (WHERE status = 'fetched_raw')             AS videos_fetched_raw,
            COUNT(*) FILTER (WHERE status = 'failed')                  AS videos_failed,
            COUNT(*) FILTER (WHERE status IN ('not_fetched', 'currently_fetching')) AS videos_not_fetched
        FROM pipeline.youtube_video_url_registry
        WHERE url_registry_id = ur.url_id
    ) vc ON TRUE

    WHERE ur.brand    = _brand
      AND ur.site_name = 'gsmarena'

    ORDER BY ur.model_name ASC;
$$;
```

## Step 32: Transcript extraction logs table

#### pipeline.youtube_transcript_executions

```sql
CREATE TABLE pipeline.youtube_transcript_executions (
    transcript_exec_id  SERIAL          PRIMARY KEY,
    video_registry_id   INTEGER         NOT NULL
        REFERENCES pipeline.youtube_video_url_registry(video_registry_id) ON DELETE CASCADE,
    success             BOOLEAN         NOT NULL,
    duration_ms         INTEGER,
    language_code       TEXT,
    error_message       TEXT,
    started_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    finished_at         TIMESTAMPTZ
);

CREATE INDEX idx_yt_exec_video_registry ON pipeline.youtube_transcript_executions (video_registry_id);
CREATE INDEX idx_yt_exec_success        ON pipeline.youtube_transcript_executions (success);
CREATE INDEX idx_yt_exec_started_at     ON pipeline.youtube_transcript_executions (started_at DESC);

COMMENT ON TABLE pipeline.youtube_transcript_executions IS
'Append-only event log for every atomic transcript pipeline attempt (success and failure).
One row per triggered pipeline run per video. Covers the full atomic operation:
fetch → translate (if needed) → process to TXT.
Mirrors pipeline.scrape_executions design. Used to diagnose failures and measure pipeline performance.
Multiple rows may exist per video_registry_id if retries occur.';

COMMENT ON COLUMN pipeline.youtube_transcript_executions.language_code IS
'Language code returned by youtube-transcript-api (e.g. ''en'', ''hi'').
NULL if fetch failed before language was determined.';

COMMENT ON COLUMN pipeline.youtube_transcript_executions.finished_at IS
'NULL if execution crashed before completion. Populated by backend on both success and failure.';

COMMENT ON COLUMN pipeline.youtube_transcript_executions.error_message IS
'NULL on success. On failure: error returned by youtube-transcript-api or backend
(NoTranscriptFound, TranscriptsDisabled, network failure, etc.).';
```

## Step 33: Raw Transcript data table

#### pipeline.youtube_raw_transcript_data

```sql
CREATE TABLE pipeline.youtube_raw_transcript_data (
    raw_transcript_id           SERIAL          PRIMARY KEY,
    video_registry_id           INTEGER         NOT NULL UNIQUE
        REFERENCES pipeline.youtube_video_url_registry(video_registry_id) ON DELETE CASCADE,
    transcript_exec_id          INTEGER         NOT NULL
        REFERENCES pipeline.youtube_transcript_executions(transcript_exec_id) ON DELETE RESTRICT,

    -- Raw SRT artifact path — immutable, never overwritten by downstream steps
    srt_path                    TEXT            NOT NULL,

    -- Processed plain-text path — always populated at insert time (NOT NULL)
    -- Atomic pipeline guarantees processing is complete before row is inserted
    processed_transcript_path   TEXT            NOT NULL,

    -- Translated TXT path — populated for Hindi/mixed videos, NULL for English
    translated_transcript_path  TEXT,

    file_size_bytes             INTEGER         NOT NULL,
    language_code               TEXT,
    is_auto_generated           BOOLEAN         NOT NULL DEFAULT FALSE,

    translation_status          TEXT            NOT NULL DEFAULT 'not_required',
    translation_language_code   TEXT,

    -- Timestamp of full pipeline completion (fetch + translate + process)
    fetched_at                  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT youtube_raw_transcript_data_exec_unique
        UNIQUE (transcript_exec_id),

    CONSTRAINT youtube_raw_transcript_data_file_size_check
        CHECK (file_size_bytes >= 0),

    CONSTRAINT youtube_raw_transcript_data_translation_status_check
        CHECK (translation_status IN (
            'not_required',
            'translation_complete'
        ))
);

CREATE INDEX idx_yt_raw_video_registry     ON pipeline.youtube_raw_transcript_data (video_registry_id);
CREATE INDEX idx_yt_raw_latest             ON pipeline.youtube_raw_transcript_data (video_registry_id, fetched_at DESC);
CREATE INDEX idx_yt_raw_translation_status ON pipeline.youtube_raw_transcript_data (translation_status);

COMMENT ON TABLE pipeline.youtube_raw_transcript_data IS
'One row per successfully completed atomic transcript pipeline run.
Row existence signals full pipeline completion: SRT fetched, translated if required,
processed to TXT. Failed pipeline runs produce no row.
Identity resolves via video_registry_id → youtube_video_url_registry → url_registry.
No brand, model, channel_name, or yt_video_id duplication — all resolved via FK joins.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.transcript_exec_id IS
'UNIQUE — one artifact row per execution. Links transcript to the exact execution event
that produced it. Matches pipeline.raw_scraped_data.execution_id convention.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.srt_path IS
'Supabase Storage path for the raw SRT artifact in the raw_files bucket.
Immutable after fetch — never deleted or overwritten by processing or translation.
Format: {brand}/{model}/raw_transcripts/{brand}-{model}-{channel}-raw.srt
Source of truth. Can be reprocessed without re-fetching from YouTube.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.processed_transcript_path IS
'Supabase Storage path for the processed plain-text transcript.
NOT NULL — atomic pipeline guarantees this file exists before row is inserted.
Format: {brand}/{model}/processed_transcripts/{brand}-{model}-{channel}-processed.txt
This is the direct input to LangExtract. Sequence numbers and timestamps are stripped.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.translated_transcript_path IS
'Supabase Storage path for the LLM-translated transcript (Hindi/mixed videos only).
NULL for English videos where no translation was required.
Format: {brand}/{model}/processed_transcripts/{brand}-{model}-{channel}-translated.txt';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.file_size_bytes IS
'Size in bytes of the raw SRT file. NOT NULL — file always exists when row is inserted.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.language_code IS
'Language code of the fetched transcript as returned by youtube-transcript-api
(e.g. ''en'', ''hi''). Always the original fetched language, never a translated version.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.is_auto_generated IS
'TRUE if YouTube auto-generated captions were used because no manually created
transcript existed for this video.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.translation_status IS
'Terminal translation outcome only. In-progress states are never stored here because
the row is only inserted after the full atomic pipeline completes.
not_required:        English transcript — no translation was needed.
translation_complete: Hindi/mixed transcript was translated to English before processing.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.translation_language_code IS
'Target language of the LLM translation. Always ''en'' for current use case.
NULL for English videos where translation_status = not_required.';

COMMENT ON COLUMN pipeline.youtube_raw_transcript_data.fetched_at IS
'Timestamp of full atomic pipeline completion — not just fetch time.
Represents the moment the SRT was fetched, translation ran (if needed),
and the processed TXT was stored.';

-- Allow service role to use schema
GRANT USAGE ON SCHEMA pipeline TO service_role;

-- Allow full access on all tables
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA pipeline TO service_role;

-- Allow future tables too
ALTER DEFAULT PRIVILEGES IN SCHEMA pipeline
GRANT ALL ON TABLES TO service_role;
-- Allow service_role to use the sequence
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA pipeline TO service_role;

-- Also future sequences
ALTER DEFAULT PRIVILEGES IN SCHEMA pipeline
GRANT USAGE, SELECT ON SEQUENCES TO service_role;
```

---

## Extraction Pipeline (Steps 33B – 48.5 + Run B + Run C)

```sql
-- Extraction Pipeline Schema — Steps 33B through 48 + Experience + Inference
-- pipeline schema — admin-only, never exposed to users
-- Version: v3 — updated with:
--   - Source priority hierarchy: OEM official (1st) > YouTube transcript (2nd) > Aggregator (3rd)
--   - Numeric precision exception: aggregator beats transcript for exact numeric fields
--   - Source priority block in ECD / ecd_disambiguation.yaml
--   - run_b_value renamed to enrichment_value in merge_conflict_log (Run B = experience extraction)
--   - final_merged_json: human_approved split into spec_human_approved +
--       experience_human_approved + experience_entries_reviewed (5-condition commit gate)
--   - phone_experiences: admin_edited column added for O(1) colour-coding without join
--   - NEW: pipeline.pre_ui_validation_runs (Layer 1 — Pydantic, post-conflict, pre-admin-UI)
--   - NEW: pipeline.admin_experience_overrides (Run B admin edit log, append-only)
--   - NEW: pipeline.commit_validation_runs (Layer 3 — Pydantic, post-approval, pre-transaction)
--   - DB commit transaction now includes phone_experiences in same atomic write as mobile_specs
--   - All previous v2 fixes retained unchanged
```

## Step 33B: Pre-Extraction Validation Gate

#### pipeline.pre_extraction_validation

```sql
CREATE TABLE pipeline.pre_extraction_validation (
    validation_id           SERIAL          PRIMARY KEY,
    canonical_url_id        INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,

    total_urls_registered   INTEGER         NOT NULL DEFAULT 0,
    urls_scraped_success    INTEGER         NOT NULL DEFAULT 0,
    urls_not_attempted      INTEGER         NOT NULL DEFAULT 0,
    unscraped_url_ids       JSONB           NOT NULL DEFAULT '[]',
    official_url_scraped    BOOLEAN,
    gsmarena_scraped        BOOLEAN,
    youtube_search_done     BOOLEAN         NOT NULL DEFAULT FALSE,
    transcript_available    BOOLEAN         NOT NULL DEFAULT FALSE,
    can_proceed             BOOLEAN         NOT NULL DEFAULT FALSE,
    blocking_reasons        JSONB           NOT NULL DEFAULT '[]',
    warnings                JSONB           NOT NULL DEFAULT '[]',
    validated_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    validated_by            TEXT            NOT NULL,

    CONSTRAINT chk_val_validated_by CHECK (
        validated_by IN ('admin_manual', 'scheduled_check')
    ),
    CONSTRAINT chk_val_url_counts CHECK (
        total_urls_registered >= 0
        AND urls_scraped_success >= 0
        AND urls_not_attempted >= 0
    )
);

CREATE INDEX idx_pre_val_canonical      ON pipeline.pre_extraction_validation(canonical_url_id);
CREATE INDEX idx_pre_val_cannot_proceed ON pipeline.pre_extraction_validation(can_proceed)
    WHERE can_proceed = FALSE;

COMMENT ON TABLE pipeline.pre_extraction_validation IS
'GATE: Readiness check before spec extraction is permitted.
 RULES (all must pass for can_proceed = TRUE):
   1. urls_not_attempted = 0 — every registered URL must have been attempted
      (failed scrapes are acceptable; never-attempted are not)
   2. urls_scraped_success >= 1 — at least one source succeeded
   3. youtube_search_done = TRUE — at least one youtube_search_log entry with
      search_status IN (''success_zero'', ''success_with_results'')
      success_zero is valid — confirms no relevant videos exist for this phone
 NOTE: No requirement that both OEM and GSMArena are scraped.
   official_url_scraped/gsmarena_scraped are informational warnings, not blockers.
 blocking_reasons: [{"code": "urls_not_attempted", "url_ids": [45]}, ...]
 WHY: Prevents wasted LLM calls on phones with incomplete source coverage.
   A phone with only a failed scrape and no YouTube search would produce low-quality
   partial JSON requiring an immediate re-run.';

COMMENT ON COLUMN pipeline.pre_extraction_validation.official_url_scraped IS
'TRUE if OEM official URL exists AND was scraped successfully.
 NULL if no official URL in registry — not a blocking condition.
 FALSE if OEM URL exists but failed — WARNING in admin UI, NOT a hard block.
 NOTE: OEM data is highest-priority source (priority 1 of 3) in Run A extraction.
   A missing OEM source reduces extraction accuracy for fields where OEM is authoritative.';

COMMENT ON COLUMN pipeline.pre_extraction_validation.youtube_search_done IS
'TRUE if at least one youtube_search_log entry exists with search_status in
 (success_zero, success_with_results). success_zero counts — search ran, found nothing.
 FALSE blocks extraction — admin may have simply forgotten to run the YouTube search.
 NOTE: YouTube transcripts are priority 2 in Run A extraction (above aggregators,
   below OEM official). They are the India-market source for charger_in_box,
   in_the_box contents, and real-world confirmations.';

COMMENT ON COLUMN pipeline.pre_extraction_validation.transcript_available IS
'TRUE if at least one youtube_video_url_registry row exists with status=''fetched_raw''.
 Informational only — not a blocking condition. Phones with no transcript proceed
 with scraped sources only. transcript_available=FALSE means Run B will produce
 zero experience entries for this phone.';
```

## Step 34: Spec Extraction Runs (Run A)

```sql
-- extraction_schema_version tracks which YAML template + ECD was used.
-- Bump when spec_template.yaml or ECD structure changes.
```

#### pipeline.spec_extraction_runs

```sql
CREATE TABLE pipeline.spec_extraction_runs (
    extraction_run_id         SERIAL          PRIMARY KEY,
    url_registry_id           INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    raw_source_ids            JSONB           NOT NULL DEFAULT '[]',
    raw_transcript_id         INTEGER
        REFERENCES pipeline.youtube_raw_transcript_data(raw_transcript_id)
        ON DELETE SET NULL,
    jsonl_path                VARCHAR(500),
    model_used                TEXT            NOT NULL,
    extraction_schema_version TEXT            NOT NULL DEFAULT 'v1',
    status                    TEXT            NOT NULL DEFAULT 'running',
    input_token_count         INTEGER,
    output_token_count        INTEGER,
    error_message             TEXT,
    started_at                TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    finished_at               TIMESTAMPTZ,

    CONSTRAINT chk_spec_ext_status CHECK (
        status IN ('running', 'completed', 'failed')
    ),
    CONSTRAINT chk_spec_ext_tokens CHECK (
        input_token_count IS NULL OR input_token_count >= 0
    )
);

CREATE TRIGGER set_spec_extraction_runs_ts
    BEFORE UPDATE ON pipeline.spec_extraction_runs
    FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

CREATE INDEX idx_spec_ext_runs_url        ON pipeline.spec_extraction_runs(url_registry_id);
CREATE INDEX idx_spec_ext_runs_status     ON pipeline.spec_extraction_runs(status);
CREATE INDEX idx_spec_ext_runs_version    ON pipeline.spec_extraction_runs(extraction_schema_version);
CREATE INDEX idx_spec_ext_runs_started_at ON pipeline.spec_extraction_runs(started_at DESC);

COMMENT ON TABLE pipeline.spec_extraction_runs IS
'EVENT LOG: One row per Run A (LangExtract) attempt for a phone.
 SCOPE: Strict extraction only. No inference, no mapping, no enrichment.

 FILE FETCH SEQUENCE (backend before LLM call):
   1. raw_source_ids → query raw_scraped_data for each raw_id → markdown_path
      → Supabase Storage signed URL (60s TTL, never stored) → HTTP GET content.
   2. raw_transcript_id → youtube_raw_transcript_data → processed_transcript_path
      (use translated_transcript_path if translation_status = ''translation_complete'')
      → signed URL → HTTP GET → append after scraped content.
   3. Concatenated content + dynamically-trimmed ECD + YAML spec template
      → single Gemini call with JSON mode enforced.

 CONCATENATION ORDER (for schema comprehension quality — distinct from conflict priority):
   OEM official markdown → GSMArena → Smartprix → other aggregators → transcript TXT
   OEM first: provides clean, unambiguous field layout that anchors schema comprehension.
   Transcript last: conversational content should not anchor field structure.

 CONFLICT RESOLUTION PRIORITY (encoded in system prompt + ECD source_priority block):
   Priority 1 — OEM official: always wins. Direct manufacturer specification.
   Priority 2 — YouTube transcript: wins over aggregators for India-specific fields.
     India reviewers physically test the India retail unit. Reliable for:
     charger_in_box, in_the_box contents, India-specific colours, real confirmations.
   Priority 3 — Aggregator (GSMArena, Smartprix): fallback when OEM + transcript silent.
     May reflect global/EU specs rather than India market unit.

   NUMERIC PRECISION EXCEPTION: For fields requiring exact numeric values, aggregator
   beats transcript regardless of the above priority. Transcripts round and approximate.
   Affected fields: resolution_px_*, battery_capacity_mah, lens megapixels,
   body dimensions (mm), weight (grams), band enumeration (bands_5g/bands_4g).

 VERSIONING: extraction_schema_version tracks which spec_template.yaml + ECD was used.
 Bump to v2, v3 etc. when template structure changes. Enables targeted re-extraction
 and auditing of which phones were processed under which extraction logic.';

COMMENT ON COLUMN pipeline.spec_extraction_runs.jsonl_path IS
'Supabase Storage path for the LangExtract JSONL output file for this Run A.
 Format: {brand_slug}/{model_slug}/extractions/spec_{extraction_run_id}.jsonl
 NULL until Run A completes successfully and the file is uploaded.
 Used by GET /approval/visualization/spec/{run_id} to generate HTML on demand.
 The HTML visualization is NEVER stored — generated from this JSONL at serve time.
 See: langextract_migration_v4.md Section 10, Phase L4 implementation.';

COMMENT ON COLUMN pipeline.spec_extraction_runs.extraction_schema_version IS
'String version of the YAML template + ECD used in this run. Default: ''v1''.
 Bump when spec_template.yaml structure or ECD tables/sections change.
 The ECD includes the source_priority block from ecd_disambiguation.yaml.
 When source priority rules change, bump this version so affected phones can be re-run.
 Cross-reference with experience_extraction_runs.extraction_schema_version for Run B.';

COMMENT ON COLUMN pipeline.spec_extraction_runs.raw_source_ids IS
'JSONB array of raw_scraped_data.raw_id integers. Example: [12, 15, 18].
 Files fetched from Supabase Storage bucket ''raw_files'' via short-TTL signed URLs.
 Signed URLs are never stored — generated at access time, used once, discarded.
 CONCATENATION ORDER: OEM official → GSMArena → Smartprix → other aggregators.
 CONFLICT PRIORITY (in system prompt): OEM (1st) > transcript (2nd) > aggregator (3rd).
 These are distinct: concatenation order is for schema comprehension quality,
 priority order is for value conflict resolution.';

COMMENT ON COLUMN pipeline.spec_extraction_runs.raw_transcript_id IS
'FK to youtube_raw_transcript_data. References processed_transcript_path — timestamps-
 stripped clean TXT stored in bucket ''raw_files'' under:
   {brand_slug}/{model_slug}/processed_transcripts/{prefix}-processed.txt
   {brand_slug}/{model_slug}/processed_transcripts/{prefix}-translated.txt (Hindi)
 NULL if no transcript available when extraction was triggered.
 PRIORITY: transcript is priority 2 in conflict resolution (above aggregators, below OEM).
 Re-run extraction later once a transcript becomes available for better India-specific
 fields (charger_in_box, in_the_box, colour availability).';
```

## Step 35: Spec Extraction Output (Run A result)

```sql
-- evidence_json uses array-index path keys for all nested fields.
-- IMMUTABLE after insert — normalisation reads this, never writes back.
```

#### pipeline.spec_extraction_output

```sql
CREATE TABLE pipeline.spec_extraction_output (
    output_id               SERIAL          PRIMARY KEY,
    extraction_run_id       INTEGER         NOT NULL UNIQUE
        REFERENCES pipeline.spec_extraction_runs(extraction_run_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    partial_json            JSONB           NOT NULL,
    evidence_json           JSONB           NOT NULL DEFAULT '{}',
    null_field_count        INTEGER         NOT NULL DEFAULT 0,
    filled_field_count      INTEGER         NOT NULL DEFAULT 0,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_ext_output_counts CHECK (
        null_field_count >= 0 AND filled_field_count >= 0
    )
);

CREATE INDEX idx_spec_ext_output_url   ON pipeline.spec_extraction_output(url_registry_id);
CREATE INDEX idx_spec_ext_output_nulls ON pipeline.spec_extraction_output(null_field_count DESC);

COMMENT ON TABLE pipeline.spec_extraction_output IS
'ARTIFACT: Raw LLM output before normalisation. IMMUTABLE after insert.
 partial_json uses array structure for multi-row entities:
   displays[]       — array, one element per screen (foldables have 2+)
   variants[]       — array, one element per RAM/storage SKU
   cameras.lenses[] — array, one element per physical lens
 evidence_json uses array-index path notation matching partial_json structure.

 ADMIN UI hover tooltip flow:
   1. Admin hovers "cameras.lenses[0].megapixels" in left pane.
   2. Frontend: GET /approval/evidence/{final_id}/cameras.lenses[0].megapixels
   3. Backend reads evidence_json["cameras.lenses[0].megapixels"] → raw_id = 15
   4. Queries raw_scraped_data WHERE raw_id=15 → markdown_path
   5. Generates signed URL (60s TTL) → fetches content → returns to frontend.
   6. Frontend renders tooltip with evidence quote + source label + confidence.

 SOURCE PRIORITY NOTE: The evidence source_type field records which source type
 the LLM drew the value from. "scraped" with raw_id pointing to an OEM official
 markdown = highest authority. "transcript" = India market unit confirmation.
 "scraped" pointing to aggregator = lowest authority. All are traceable.';

COMMENT ON COLUMN pipeline.spec_extraction_output.partial_json IS
'Raw LLM output. Array fields use zero-based indexing:
   displays[0] = Main/primary screen
   displays[1] = Cover/secondary screen (foldables only)
   cameras.lenses[0] = Main lens, [1] = Ultra-wide, [2] = Telephoto, etc.
 Null fields are explicitly present (value: null).
 Non-canonical values ("5000mAh", "LPDDR 5X") normalised in the next step.
 RULE: Never write to this column after insert.
 FORBIDDEN FIELDS (discarded if LLM includes them):
   ppi (calculated by Run C from resolution + screen size)
   sensor_size_decimal (calculated by Run C from sensor_size_denominator)';

COMMENT ON COLUMN pipeline.spec_extraction_output.evidence_json IS
'Per-field evidence using array-index dot-notation path keys.
 STRUCTURE:
 {
   "basic.model_name":               {"evidence": "...", "source_type": "scraped",     "raw_id": 15},
   "displays[0].panel_type":         {"evidence": "...", "source_type": "scraped",     "raw_id": 15},
   "displays[1].panel_type":         {"evidence": "...", "source_type": "scraped",     "raw_id": 12},
   "variants[0].ram_capacity":       {"evidence": "...", "source_type": "scraped",     "raw_id": 15},
   "cameras.lenses[0].megapixels":   {"evidence": "...", "source_type": "scraped",     "raw_id": 15},
   "cameras.lenses[0].sensor_model": {"evidence": "...", "source_type": "transcript",  "raw_transcript_id": 7},
   "certifications.charger_in_box":  {"evidence": "...", "source_type": "transcript",  "raw_transcript_id": 7}
 }

 SOURCE TYPE INTERPRETATION:
   source_type="scraped" + raw_id → OEM official or aggregator markdown (check raw_scraped_data.source_type)
   source_type="transcript" + raw_transcript_id → YouTube transcript (India market reviewer)

 REFERENCE RESOLUTION (backend, at render time):
   source_type="scraped":    raw_id → raw_scraped_data.markdown_path → signed URL
   source_type="transcript": raw_transcript_id → youtube_raw_transcript_data.processed_transcript_path → signed URL

 PYDANTIC ENFORCEMENT (app-level via EvidenceEntry model, not DB constraint):
   source_type="scraped" requires raw_id IS NOT NULL.
   source_type="transcript" requires raw_transcript_id IS NOT NULL.
   If LLM returns value with no traceable evidence: field in partial_json, omitted
   from evidence_json. Admin sees value with greyed-out hover indicator.

 NEVER store file paths, bucket keys, or signed URLs here. Integer IDs only.';
```

## Step 36: Normalisation Runs

```sql
-- Three-step pre-staging fuzzy match eliminates ~90% of minor variation staging entries.
```

#### pipeline.normalization_runs

```sql
CREATE TABLE pipeline.normalization_runs (
    normalization_run_id    SERIAL          PRIMARY KEY,
    output_id               INTEGER         NOT NULL UNIQUE
        REFERENCES pipeline.spec_extraction_output(output_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    status                  TEXT            NOT NULL DEFAULT 'running',
    issues_found            JSONB           NOT NULL DEFAULT '[]',
    issue_count             INTEGER         NOT NULL DEFAULT 0,
    started_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    finished_at             TIMESTAMPTZ,
    error_message           TEXT,

    CONSTRAINT chk_norm_status CHECK (
        status IN ('running', 'completed', 'failed')
    )
);

CREATE INDEX idx_norm_runs_url    ON pipeline.normalization_runs(url_registry_id);
CREATE INDEX idx_norm_runs_status ON pipeline.normalization_runs(status);

COMMENT ON TABLE pipeline.normalization_runs IS
'EVENT LOG: Tracks the normalisation step applied to one spec_extraction_output.

 WHY REQUIRED: LLM outputs human-readable strings ("Super-AMOLED", "5000mAh", "LPDDR 5X").
 The database stores FK integer IDs or canonical string values. Normalisation bridges
 this gap without requiring the LLM to produce perfectly canonical output.

 NORMALISATION STEPS (applied in order):
   1. Regex clean + lowercase: collapse whitespace, hyphens, underscores.
      "Super-AMOLED" → "super amoled", "LPDDR 5X" → "lpddr5x"
   2. In-memory LOOKUP_CACHE exact match (built at startup from all lookup tables).
      "super amoled" → "Super AMOLED" PK. MAJOR source of resolution, zero DB queries.
   3. Levenshtein fuzzy match (distance ≤ 2) against all values in target lookup table.
      Catches typos, single-character variants, minor abbreviations.
   4. Unit standardisation: "5000mAh" → 5000, "f/1.8" → 1.8, "8GB" → 8
   5. Type coercion: "true"/"yes" → True, integer strings → int
   6. Constraint validation: out-of-range values → null + issue logged
   7. Array deduplication + sort (["HDR10+","HDR10+","Dolby Vision"] → ["Dolby Vision","HDR10+"])
   8. Discard RUN_C_CALCULATED_FIELDS if LLM included them (ppi, sensor_size_decimal)
   9. lookup_value_staging INSERT — ONLY if all steps 1–3 fail (genuinely new value)

 This order means "Super-AMOLED" is resolved at step 1, never reaches staging.
 Staging receives only genuine new standards (LPDDR6, UFS 5.0, new panel types).

 WEAKNESS: Levenshtein distance ≤ 2 can occasionally match wrong values for very short
 strings. Every fuzzy match correction is logged in issues_found for admin visibility.
 issues_found: Array of ALL corrections including fuzzy-match resolutions.
 Empty array = clean extraction.';

COMMENT ON COLUMN pipeline.normalization_runs.issues_found IS
'All auto-corrections including fuzzy-match resolutions:
 [
   {"field": "charging.battery_capacity", "issue": "unit suffix",
    "raw_value": "5000mAh", "corrected_value": 5000},
   {"field": "displays[0].panel_type", "issue": "fuzzy_match (distance 1)",
    "raw_value": "Super-AMOLED", "corrected_value": "Super AMOLED"},
   {"field": "variants[0].ram_type", "issue": "lookup_alias",
    "raw_value": "LPDDR 5X", "corrected_value": "LPDDR5X"},
   {"field": "cameras.lenses[0].ppi", "issue": "discarded_run_c_field",
    "raw_value": 460, "corrected_value": null}
 ]';
```

## Step 37: Normalised Spec JSON

#### pipeline.normalized_spec_json

```sql
CREATE TABLE pipeline.normalized_spec_json (
    normalized_id           SERIAL          PRIMARY KEY,
    normalization_run_id    INTEGER         NOT NULL UNIQUE
        REFERENCES pipeline.normalization_runs(normalization_run_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    normalized_json         JSONB           NOT NULL,
    remaining_null_count    INTEGER         NOT NULL DEFAULT 0,
    ready_for_enrichment    BOOLEAN         NOT NULL DEFAULT FALSE,
    ready_for_commit        BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE TRIGGER set_normalized_spec_json_ts
    BEFORE UPDATE ON pipeline.normalized_spec_json
    FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

CREATE INDEX idx_norm_json_url           ON pipeline.normalized_spec_json(url_registry_id);
CREATE INDEX idx_norm_json_enr_ready     ON pipeline.normalized_spec_json(ready_for_enrichment)
    WHERE ready_for_enrichment = TRUE;
CREATE INDEX idx_norm_json_commit_ready  ON pipeline.normalized_spec_json(ready_for_commit)
    WHERE ready_for_commit = TRUE;

COMMENT ON TABLE pipeline.normalized_spec_json IS
'ARTIFACT: Clean JSON after extraction + normalisation. Same array structure as partial_json.
 Base document for gap analysis, enrichment merge, and DB commit.

 PIPELINE QUEUE SIGNALS:
   ready_for_enrichment = TRUE: normalisation done AND remaining_null_count > 0
     → enrichment worker picks up this record.
   ready_for_commit = TRUE: enrichment done (or skipped if no nulls).
     → build final_merged_json and surface in admin approval UI
       (after Layer 1 pre-UI validation passes).
   If remaining_null_count = 0 after normalisation: enrichment skipped, ready_for_commit = TRUE.

 STAGING DEADLOCK MITIGATION:
   pending_staging_values > 0 in final_merged_json blocks commit (condition 2 of 5).
   After 7 days without admin resolution, admin UI shows "Commit with NULL" override.
   NULL is the correct committed state — storing raw strings as FK values corrupts schema.';
```

## Step 38: Lookup Value Staging

```sql
-- Only receives values that fail all three normalisation match steps.
-- Staging entry = genuinely new technology standard never seen before.
```

#### pipeline.lookup_value_staging

```sql
CREATE TABLE pipeline.lookup_value_staging (
    staging_id              SERIAL          PRIMARY KEY,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    source_stage            TEXT            NOT NULL,
    target_lookup_table     TEXT            NOT NULL,
    field_path              TEXT            NOT NULL,
    extracted_value         TEXT            NOT NULL,
    status                  TEXT            NOT NULL DEFAULT 'pending_review',
    resolution              TEXT,
    resolved_lookup_id      INTEGER,
    resolution_note         TEXT,
    reviewed_by             TEXT,
    reviewed_at             TIMESTAMPTZ,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_staging_status CHECK (
        status IN ('pending_review', 'inserted_new', 'mapped_to_existing', 'rejected')
    ),
    CONSTRAINT chk_staging_source CHECK (
        source_stage IN ('spec_extraction', 'normalization', 'enrichment')
    )
);

CREATE INDEX idx_staging_url     ON pipeline.lookup_value_staging(url_registry_id);
CREATE INDEX idx_staging_status  ON pipeline.lookup_value_staging(status);
CREATE INDEX idx_staging_table   ON pipeline.lookup_value_staging(target_lookup_table);
CREATE INDEX idx_staging_pending ON pipeline.lookup_value_staging(status)
    WHERE status = 'pending_review';

COMMENT ON TABLE pipeline.lookup_value_staging IS
'COLD START QUEUE: Genuinely new values that fail all three normalisation match steps.
 Minor variations like "Super-AMOLED" are caught by regex clean → never reach staging.
 Only truly new standards ("LTPO4 AMOLED", "LPDDR6") reach this table.

 RESOLUTION (entire operation runs in one Postgres transaction):
   inserted_new:       INSERT into target lookup table → resolved_lookup_id = new PK
                       UPDATE all pending normalized_spec_json + final_merged_json rows
   mapped_to_existing: resolved_lookup_id = existing PK
                       UPDATE affected JSON rows
   rejected:           scraping error or hallucination — discard

 One admin action resolves for ALL phones currently waiting on this value.
 field_path uses array-index notation: "displays[0].panel_type"

 COMMIT GATE IMPACT: pending_staging_values > 0 in final_merged_json = condition 2 of 5.
 Until this table has zero pending_review rows for the phone, commit is blocked.';

COMMENT ON COLUMN pipeline.lookup_value_staging.resolution_note IS
'Admin explanation. Stored permanently for audit and future reference.
 Example: "LTPO4 is Samsung fourth-gen LTPO backplane. Same base as LTPO OLED.
 Mapping to existing LTPO OLED row."';
```

## Step 39: Missing Fields Log

#### pipeline.missing_fields_log

```sql
CREATE TABLE pipeline.missing_fields_log (
    missing_field_id        SERIAL          PRIMARY KEY,
    normalized_id           INTEGER         NOT NULL
        REFERENCES pipeline.normalized_spec_json(normalized_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    field_path              TEXT            NOT NULL,
    missing_type            TEXT            NOT NULL DEFAULT 'type_a',
    priority                TEXT            NOT NULL DEFAULT 'medium',
    preferred_site_hint     TEXT,
    query_template_override TEXT,
    enrichment_attempted    BOOLEAN         NOT NULL DEFAULT FALSE,
    enrichment_succeeded    BOOLEAN,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_missing_type     CHECK (missing_type IN ('type_a', 'type_b')),
    CONSTRAINT chk_missing_priority CHECK (
        priority IN ('high', 'medium', 'low', 'skip')
    )
);

CREATE INDEX idx_missing_url         ON pipeline.missing_fields_log(url_registry_id);
CREATE INDEX idx_missing_normalized  ON pipeline.missing_fields_log(normalized_id);
CREATE INDEX idx_missing_priority    ON pipeline.missing_fields_log(priority);
CREATE INDEX idx_missing_unattempted ON pipeline.missing_fields_log(url_registry_id, priority)
    WHERE enrichment_attempted = FALSE AND priority != 'skip';

COMMENT ON TABLE pipeline.missing_fields_log IS
'WORK QUEUE: One row per NULL field after normalisation. Uses array-index path notation.
 Examples: "displays[0].pwm_frequency", "cameras.lenses[0].sensor_model"

 WHY REQUIRED: Without gap analysis, every null triggers a blind enrichment search.
 Gap analysis adds priority levels and site hints that make enrichment targeted.
 Type B candidate filtering reduces junction table API calls by 70–80%.

 TWO TYPES:
   type_a: Field completely absent in all sources → direct Gemini grounded search.
   type_b: Junction table gap — DB gap query found plausible candidates from
           similar phones. Only meaningful for phones with existing committed data.
           Requires type_b_gap_candidates rows before search begins.

 SITE HINTS (preferred_site_hint):
   certifications.sar_head/sar_body → "tec.fptc.gov.in"
     India SAR values (at 0mm separation) differ from EU values (at 10mm) on GSMArena.
     Always prefer the Indian type approval registry for an India-focused platform.
   chipset.npu_tops → resolved dynamically at runtime by chipset vendor brand
   charging.pd_support → "gsmarena.com"
   certifications.widevine_level → "gsmarena.com"

 STATUS:
   enrichment_succeeded = NULL:  not yet attempted
   enrichment_succeeded = FALSE: searched, nothing found — field stays NULL in commit
   priority = ''skip'':          intentionally omitted (unreleased date, regional variant)';
```

## Step 40: Type B Gap Candidates

#### pipeline.type_b_gap_candidates

```sql
CREATE TABLE pipeline.type_b_gap_candidates (
    gap_candidate_id        SERIAL          PRIMARY KEY,
    missing_field_id        INTEGER         NOT NULL
        REFERENCES pipeline.missing_fields_log(missing_field_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    candidate_value         TEXT            NOT NULL,
    lookup_table            TEXT            NOT NULL,
    lookup_row_id           INTEGER,
    inclusion_reason        TEXT,
    is_filtered_out         BOOLEAN         NOT NULL DEFAULT FALSE,
    filter_reason           TEXT,
    search_outcome          TEXT            NOT NULL DEFAULT 'pending',
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_gap_outcome CHECK (
        search_outcome IN (
            'pending', 'confirmed_present',
            'confirmed_absent', 'inconclusive'
        )
    )
);

CREATE INDEX idx_type_b_missing ON pipeline.type_b_gap_candidates(missing_field_id);
CREATE INDEX idx_type_b_url     ON pipeline.type_b_gap_candidates(url_registry_id);
CREATE INDEX idx_type_b_outcome ON pipeline.type_b_gap_candidates(search_outcome);
CREATE INDEX idx_type_b_active  ON pipeline.type_b_gap_candidates(missing_field_id)
    WHERE is_filtered_out = FALSE AND search_outcome = 'pending';

COMMENT ON TABLE pipeline.type_b_gap_candidates IS
'TYPE B ONLY: One row per candidate value from the DB gap query awaiting confirmation.
 Individual rows (not JSONB array) — each outcome arrives independently and needs
 its own atomic UPDATE.

 EXAMPLE — security_features for Samsung Galaxy S25 Ultra:
   "App Lock"      → is_filtered_out=FALSE, search_outcome=pending
   "Private Space" → is_filtered_out=FALSE (Android 15), search_outcome=pending
   "Titan M2"      → is_filtered_out=TRUE, filter_reason="Google Pixel only"
 Enrichment searches ONLY non-filtered candidates → 70–80% fewer API calls.

 OUTCOMES:
   confirmed_present → INSERT into phone junction table in mobile_specs
   confirmed_absent  → definitively NOT a feature of this phone
   inconclusive      → stays NULL, flagged for admin review';
```

## Step 41: Enrichment Runs

#### pipeline.enrichment_runs

```sql
CREATE TABLE pipeline.enrichment_runs (
    enrichment_run_id       SERIAL          PRIMARY KEY,
    normalized_id           INTEGER         NOT NULL
        REFERENCES pipeline.normalized_spec_json(normalized_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    search_provider         TEXT            NOT NULL DEFAULT 'gemini_grounding',
    fields_targeted         INTEGER         NOT NULL DEFAULT 0,
    fields_resolved         INTEGER         NOT NULL DEFAULT 0,
    total_api_cost_inr      DECIMAL(10,2)   NOT NULL DEFAULT 0.00,
    status                  TEXT            NOT NULL DEFAULT 'running',
    started_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    finished_at             TIMESTAMPTZ,
    error_message           TEXT,

    CONSTRAINT chk_enrichment_provider CHECK (
        search_provider IN ('gemini_grounding', 'brave', 'serp')
    ),
    CONSTRAINT chk_enrichment_status CHECK (
        status IN ('running', 'completed', 'partially_completed', 'failed')
    )
);

CREATE INDEX idx_enrichment_runs_url    ON pipeline.enrichment_runs(url_registry_id);
CREATE INDEX idx_enrichment_runs_status ON pipeline.enrichment_runs(status);

COMMENT ON TABLE pipeline.enrichment_runs IS
'BATCH SESSION: One run covers ALL missing fields for a phone.
 search_provider = ''gemini_grounding'': Gemini handles search + fetch + extract internally.
 No separate HTTP fetch layer or HTML stripping needed on our side.

 WHY GEMINI GROUNDING: One API call = search + fetch + extract. No Firecrawl credits,
 no HTML stripping infrastructure. Cost: ~₹2.94/query (paid tier).
 Full 600-phone build: ~₹13,000–17,000 one-time. Weekly new phone: ~₹42–59.
 WEAKNESS: Grounding occasionally cites generic homepages — handled by confidence penalty.
 Grounding knowledge may lag very recent launch data by days.

 DEDUPLICATION: For shared specs (chipset.npu_tops for phones sharing same chipset),
 backend checks for existing confirmed candidates before making a new API call.
 One query fills all phones with that chipset. Major cost reduction.

 COST (INR at ~₹84/$1):
   Free tier: 1,500 RPD grounded queries (shared with Flash RPD limit).
   Paid: $35/1,000 ≈ ₹2.94/query.';
```

## Step 42: Enrichment Search Queries

#### pipeline.enrichment_search_queries

```sql
CREATE TABLE pipeline.enrichment_search_queries (
    query_id                SERIAL          PRIMARY KEY,
    enrichment_run_id       INTEGER         NOT NULL
        REFERENCES pipeline.enrichment_runs(enrichment_run_id) ON DELETE CASCADE,
    missing_field_id        INTEGER         NOT NULL
        REFERENCES pipeline.missing_fields_log(missing_field_id) ON DELETE CASCADE,
    query_text              TEXT            NOT NULL,
    query_template_used     TEXT,
    type_b_candidates_queried JSONB         NOT NULL DEFAULT '[]',
    http_status             SMALLINT,
    grounding_used          BOOLEAN         NOT NULL DEFAULT TRUE,
    api_cost_inr            DECIMAL(10,2)   NOT NULL DEFAULT 0.00,
    queried_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    error_message           TEXT
);

CREATE INDEX idx_search_queries_run   ON pipeline.enrichment_search_queries(enrichment_run_id);
CREATE INDEX idx_search_queries_field ON pipeline.enrichment_search_queries(missing_field_id);

COMMENT ON TABLE pipeline.enrichment_search_queries IS
'EVENT LOG: One row per Gemini grounded API call.
 Gemini grounding handles search + fetch + extract. No separate HTTP fetch on our side.
 Source URLs from Gemini grounding citations captured in enrichment_field_candidates.source_url.
 api_cost_inr = ₹2.94/query (paid tier). Accumulates in enrichment_runs.total_api_cost_inr.';
```

## Step 43: Enrichment Field Candidates

```sql
-- Two confidence columns: raw_confidence (Gemini output) and
-- confidence (after source_url quality adjustment).
```

#### pipeline.enrichment_field_candidates

```sql
CREATE TABLE pipeline.enrichment_field_candidates (
    candidate_id            SERIAL          PRIMARY KEY,
    query_id                INTEGER         NOT NULL
        REFERENCES pipeline.enrichment_search_queries(query_id) ON DELETE CASCADE,
    missing_field_id        INTEGER         NOT NULL
        REFERENCES pipeline.missing_fields_log(missing_field_id) ON DELETE CASCADE,
    enrichment_run_id       INTEGER         NOT NULL
        REFERENCES pipeline.enrichment_runs(enrichment_run_id) ON DELETE CASCADE,

    field_path              TEXT            NOT NULL,
    extracted_value         JSONB           NOT NULL,

    -- raw_confidence: original confidence returned by Gemini (before quality adjustment)
    raw_confidence          DECIMAL(3,2)    NOT NULL,
    -- confidence: adjusted after source_url quality penalty (used in all selection logic)
    confidence              DECIMAL(3,2)    NOT NULL,

    evidence_text           TEXT,
    source_url              TEXT,
    source_domain           TEXT,
    source_tier             TEXT            NOT NULL DEFAULT 'unknown',

    is_selected             BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_raw_conf   CHECK (raw_confidence BETWEEN 0.00 AND 1.00),
    CONSTRAINT chk_confidence CHECK (confidence BETWEEN 0.00 AND 1.00),
    CONSTRAINT chk_source_tier CHECK (
        source_tier IN (
            'oem_official', 'trusted_aggregator',
            'tech_media', 'forum', 'unknown'
        )
    )
);

CREATE INDEX idx_field_cand_run      ON pipeline.enrichment_field_candidates(enrichment_run_id);
CREATE INDEX idx_field_cand_field    ON pipeline.enrichment_field_candidates(missing_field_id);
CREATE INDEX idx_field_cand_selected ON pipeline.enrichment_field_candidates(is_selected)
    WHERE is_selected = TRUE;

COMMENT ON TABLE pipeline.enrichment_field_candidates IS
'RESULTS STORE: One row per value Gemini extracted for a missing field.

 TWO CONFIDENCE COLUMNS:
   raw_confidence: Original Gemini output — stored for audit. NEVER used in logic.
   confidence: Adjusted after source_url quality penalty:
     URL contains brand slug AND model slug → no penalty (= raw_confidence)
     URL contains brand but not model       → raw_confidence × 0.85
     URL contains neither                   → raw_confidence × 0.80
     URL is NULL (parametric knowledge)     → raw_confidence × 0.85
   WHY: Prevents a high-confidence generic homepage from auto-selecting over a
   lower-confidence specific product page.

 AUTO-SELECTION (one is_selected=TRUE per field):
   1. source_tier=oem_official AND confidence >= 0.85 → select immediately
   2. Confidence delta between top two >= 0.20 → select higher
   3. All else → is_selected stays FALSE, field flagged for human review in admin UI

 ADMIN UI: evidence_text + source_url power the hover tooltip for enriched (teal) values.
   source_url is a public web URL — safe to pass directly to frontend for "View source" link.
   Unlike spec extraction evidence, enrichment evidence does NOT go through signed URL proxy.';

COMMENT ON COLUMN pipeline.enrichment_field_candidates.raw_confidence IS
'Original confidence from Gemini. Stored for audit. Do NOT use in selection logic.
 Use confidence (adjusted) for all auto-selection and conflict resolution logic.';

COMMENT ON COLUMN pipeline.enrichment_field_candidates.evidence_text IS
'Verbatim phrase Gemini used as evidence for this value.
 Example: "supports USB Power Delivery 3.0 for third-party charger compatibility"
 NULL if Gemini returned a value without a clear evidence phrase.
 ADMIN UI: Italic quote inside hover tooltip popover for teal (enrichment) values.';
```

## Step 44: Merge Conflict Log

```sql
-- Conflicts arise between Run A spec extraction and enrichment candidates.
-- NOTE: "run_b_value" in v1/v2 has been renamed to "enrichment_value" in v3
--   to avoid confusion with Run B (which now means experience extraction, not enrichment).
```

#### pipeline.merge_conflict_log

```sql
CREATE TABLE pipeline.merge_conflict_log (
    conflict_id             SERIAL          PRIMARY KEY,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    normalized_id           INTEGER         NOT NULL
        REFERENCES pipeline.normalized_spec_json(normalized_id) ON DELETE CASCADE,
    field_path              TEXT            NOT NULL,
    run_a_value             JSONB,
    enrichment_value        JSONB,
    enrichment_candidate_id INTEGER
        REFERENCES pipeline.enrichment_field_candidates(candidate_id) ON DELETE SET NULL,
    resolution              TEXT            NOT NULL DEFAULT 'pending',
    resolved_by             TEXT,
    human_chosen_value      JSONB,
    resolution_note         TEXT,
    resolved_at             TIMESTAMPTZ,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_conflict_resolution CHECK (
        resolution IN (
            'pending', 'kept_run_a', 'kept_enrichment',
            'human_override', 'flagged'
        )
    ),
    CONSTRAINT chk_conflict_resolved_by CHECK (
        resolved_by IS NULL OR
        resolved_by IN (
            'auto_source_priority', 'auto_confidence', 'human'
        )
    )
);

CREATE INDEX idx_conflict_url     ON pipeline.merge_conflict_log(url_registry_id);
CREATE INDEX idx_conflict_field   ON pipeline.merge_conflict_log(field_path);
CREATE INDEX idx_conflict_pending ON pipeline.merge_conflict_log(resolution)
    WHERE resolution IN ('pending', 'flagged');

COMMENT ON TABLE pipeline.merge_conflict_log IS
'CONFLICT REGISTRY: One row per genuine disagreement between Run A and enrichment.
 A conflict = BOTH have non-null values AND they differ. Fills are NOT conflicts.

 TERMINOLOGY: run_a_value = spec extraction output. enrichment_value = Gemini grounded
 search result. "Run B" in this codebase always means experience extraction (phone_experiences),
 NOT enrichment. This table was updated from v2 to rename run_b_value → enrichment_value.

 REAL EXAMPLE: certifications.charger_in_box
   run_a_value = false (transcript from international reviewer: "no charger in box")
   enrichment_value = true (Gemini: Samsung India press release shows charger included)
   → flagged: India market vs global market difference — admin must confirm.
   NOTE: transcript is priority 2, but enrichment found more specific India evidence.
   Correctly flagged for human review — admin confirms the India retail unit.

 AUTO-RESOLUTION ORDER:
   1. Run A from OEM official AND confidence >= 0.85 → kept_run_a, auto_source_priority
   2. Enrichment from OEM official AND Run A from aggregator → kept_enrichment, auto_source_priority
   3. Confidence delta >= 0.20 → keep higher, auto_confidence
   4. All else → flagged (admin must decide)

 COMMIT GATE: resolution IN (''pending'',''flagged'') → has_unresolved_conflicts=TRUE
   → condition 1 of 5 fails → commit blocked.';

COMMENT ON COLUMN pipeline.merge_conflict_log.resolution IS
'Resolution outcome:
   pending:          auto-resolution not yet attempted
   kept_run_a:       Run A value used (auto-resolved by source priority or confidence)
   kept_enrichment:  Enrichment value used (auto-resolved by source priority or confidence)
   human_override:   Admin manually chose a value (may differ from both run_a and enrichment)
   flagged:          Auto-resolution could not determine winner — admin must resolve';
```

### Step 44.5: Pre-UI System Validation Runs (Layer 1)

```sql
-- Runs after conflict resolution, before final_merged_json is surfaced to admin.
-- Uses Pydantic on the backend. No LLM, no API cost.
```

#### pipeline.pre_ui_validation_runs

```sql
CREATE TABLE pipeline.pre_ui_validation_runs (
    pre_ui_val_id           SERIAL          PRIMARY KEY,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    normalized_id           INTEGER         NOT NULL
        REFERENCES pipeline.normalized_spec_json(normalized_id) ON DELETE CASCADE,
    status                  TEXT            NOT NULL DEFAULT 'pending',
    errors                  JSONB           NOT NULL DEFAULT '[]',
    error_count             INTEGER         NOT NULL DEFAULT 0,
    warnings                JSONB           NOT NULL DEFAULT '[]',
    warning_count           INTEGER         NOT NULL DEFAULT 0,
    validated_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_pre_ui_status CHECK (
        status IN ('pending', 'passed', 'failed')
    ),
    CONSTRAINT chk_pre_ui_counts CHECK (
        error_count >= 0 AND warning_count >= 0
    )
);

CREATE INDEX idx_pre_ui_val_url    ON pipeline.pre_ui_validation_runs(url_registry_id);
CREATE INDEX idx_pre_ui_val_status ON pipeline.pre_ui_validation_runs(status);
CREATE INDEX idx_pre_ui_val_failed ON pipeline.pre_ui_validation_runs(status)
    WHERE status = 'failed';

COMMENT ON TABLE pipeline.pre_ui_validation_runs IS
'LAYER 1 VALIDATION: Pydantic structural validation before admin gate opens.
 Backend only. Zero API cost. Runs in milliseconds.

 WHY REQUIRED: Prevents admin from reviewing garbage data. If extraction, normalisation,
 or conflict resolution produced structurally invalid output, the admin would either
 approve bad data or waste time triaging a broken extraction. Layer 1 catches this
 before the admin gate opens.

 WHAT IT CHECKS (all are hard blocks unless noted):
   1. Schema structure: final_json conforms to YAML template shape. No unexpected keys.
   2. Required fields: model_name NOT NULL, variants ≥ 1, displays ≥ 1, lenses ≥ 1,
      variants[0].ram_capacity NOT NULL, displays[0].panel_type NOT NULL.
   3. Type correctness: numeric fields are numeric, booleans are boolean.
   4. Array minimum lengths: displays[], variants[], cameras.lenses[] each ≥ 1 element.
   5. Evidence integrity: non-null fields have evidence_json entries (warning if missing, not block).
   6. Run B minimum: ≥ 1 phone_experiences row with is_suppressed=FALSE AND confidence ≥ 0.50.
      WARNING only — phone may legitimately have no transcript.
   7. Confidence floor: fields below 0.30 confidence flagged as warnings.

 ON FAILURE: status=''failed'', errors JSONB populated. Admin gate does not open.
 ON PASS:    status=''passed'', errors=[]. Final merged JSON surfaced to admin gate.

 DISTINCTION FROM LAYER 3:
   Layer 1 (this table): runs on fresh pipeline data before any admin edits.
   Layer 3 (commit_validation_runs): runs on post-admin-edit data before the transaction.';

COMMENT ON COLUMN pipeline.pre_ui_validation_runs.errors IS
'Hard failures — admin gate blocked until resolved:
 [
   {"check": "required_field_null", "field": "basic.model_name", "message": "model_name is null"},
   {"check": "type_error", "field": "charging.battery_capacity_mah",
    "message": "Expected int, got string ''5000mAh''"},
   {"check": "array_empty", "field": "variants", "message": "variants array has 0 elements"}
 ]';

COMMENT ON COLUMN pipeline.pre_ui_validation_runs.warnings IS
'Non-blocking issues — shown in admin UI but do not prevent the gate from opening:
 [
   {"check": "missing_evidence", "field": "os_software.ui_skin",
    "message": "Value present but no evidence_json entry — greyed tooltip in UI"},
   {"check": "low_confidence", "field": "certifications.sar_head",
    "message": "Confidence 0.25 is below recommended floor 0.30"},
   {"check": "run_b_empty",
    "message": "No phone_experiences rows — transcript may not have been available"}
 ]';
```

## Step 45: Final Merged JSON

```sql
-- CHANGED in v3:
--   human_approved (BOOLEAN) replaced with three granular approval columns:
--     spec_human_approved         — admin approved the Run A spec data
--     experience_human_approved   — admin approved the Run B experience data
--     experience_entries_reviewed — no unreviewed or pending-delete entries in Run B panel
--   All three (plus conditions 1 and 2) must be TRUE for commit gate to open.
```

#### pipeline.final_merged_json

```sql
CREATE TABLE pipeline.final_merged_json (
    final_id                    SERIAL          PRIMARY KEY,
    url_registry_id             INTEGER         NOT NULL UNIQUE
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    normalized_id               INTEGER         NOT NULL
        REFERENCES pipeline.normalized_spec_json(normalized_id) ON DELETE RESTRICT,
    enrichment_run_id           INTEGER
        REFERENCES pipeline.enrichment_runs(enrichment_run_id) ON DELETE SET NULL,

    final_json                  JSONB           NOT NULL,
    fields_remaining_null       INTEGER         NOT NULL DEFAULT 0,

    -- COMMIT GATE CONDITIONS (all five must be TRUE for commit to proceed):
    -- Condition 1: No unresolved conflicts between Run A and enrichment
    has_unresolved_conflicts    BOOLEAN         NOT NULL DEFAULT FALSE,
    -- Condition 2: No lookup values awaiting staging resolution
    pending_staging_values      INTEGER         NOT NULL DEFAULT 0,
    -- Condition 3: Admin approved the spec data (Run A output after review)
    spec_human_approved         BOOLEAN         NOT NULL DEFAULT FALSE,
    -- Condition 4: Admin approved the experience data (Run B output after review)
    experience_human_approved   BOOLEAN         NOT NULL DEFAULT FALSE,
    -- Condition 5: All Run B entries individually reviewed (no unreviewed entries)
    experience_entries_reviewed BOOLEAN         NOT NULL DEFAULT FALSE,

    -- Derived gate state (TRUE only when all five conditions above are satisfied)
    ready_for_commit            BOOLEAN         NOT NULL DEFAULT FALSE,

    spec_approved_by            TEXT,
    spec_approved_at            TIMESTAMPTZ,
    experience_approved_by      TEXT,
    experience_approved_at      TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_pending_staging CHECK (pending_staging_values >= 0),
    CONSTRAINT chk_fields_null     CHECK (fields_remaining_null >= 0)
);

CREATE TRIGGER set_final_merged_json_ts
    BEFORE UPDATE ON pipeline.final_merged_json
    FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

CREATE INDEX idx_final_commit_ready ON pipeline.final_merged_json(ready_for_commit)
    WHERE ready_for_commit = TRUE;
CREATE INDEX idx_final_pending_conflict ON pipeline.final_merged_json(has_unresolved_conflicts)
    WHERE has_unresolved_conflicts = TRUE;
CREATE INDEX idx_final_spec_pending ON pipeline.final_merged_json(spec_human_approved)
    WHERE spec_human_approved = FALSE;
CREATE INDEX idx_final_exp_pending ON pipeline.final_merged_json(experience_human_approved)
    WHERE experience_human_approved = FALSE;

COMMENT ON TABLE pipeline.final_merged_json IS
'COMMIT ARTIFACT: Definitive JSON post-enrichment and post-resolution.
 UNIQUE on url_registry_id. On re-pipeline: UPDATE this row, do not insert new.

 FIVE-CONDITION COMMIT GATE (all must be TRUE — ready_for_commit is derived from these):
   1. has_unresolved_conflicts = FALSE
      All conflicts between Run A spec extraction and enrichment have been resolved.
   2. pending_staging_values = 0
      All new lookup values have been resolved or will commit as NULL.
   3. spec_human_approved = TRUE
      Admin explicitly reviewed and approved the spec data.
   4. experience_human_approved = TRUE
      Admin explicitly reviewed and approved the Run B experience data.
   5. experience_entries_reviewed = TRUE
      All phone_experiences entries for this phone have been individually reviewed
      (no entries in an unreviewed state). Resets to FALSE if Run B is re-run.

 WHY SPLIT FROM SINGLE human_approved (v2 design):
   Spec approval and experience approval are distinct decisions over distinct data types.
   An admin can approve specs without having reviewed experiences. Tracking them separately
   prevents accidental commit of unreviewed experience data.

 RE-RUN RESET RULES:
   If Run A is re-run: spec_human_approved = FALSE, experience_human_approved unchanged.
   If Run B is re-run: experience_human_approved = FALSE, experience_entries_reviewed = FALSE,
     spec_human_approved unchanged.
   ready_for_commit recalculated automatically on any condition change.

 ADMIN UI:
   Two views render this exact object:
     ui_view  — rendered as user-facing frontend shows it (formatted, sectioned)
     json_view — raw final_json (key names, nesting, null fields visible)
   All values in both views are inline-editable. Edits logged in admin_field_overrides.
   Colour (spec values): neutral=Run A, teal=enrichment fill, amber=admin edit, red=conflict.
   Colour (experience entries): neutral=LLM output, amber=admin edited, grey=suppressed.

 PENDING_STAGING DEADLOCK: After 7 days without staging resolution, admin UI shows
 "Commit with NULL" option. NULL is the correct state — not a raw string FK.';

COMMENT ON COLUMN pipeline.final_merged_json.has_unresolved_conflicts IS
'TRUE if any merge_conflict_log row for this url_registry_id has resolution IN
 (''pending'', ''flagged''). Backend updates this after each conflict resolution action.
 COMMIT GATE CONDITION 1: must be FALSE for commit to proceed.';

COMMENT ON COLUMN pipeline.final_merged_json.pending_staging_values IS
'Count of lookup_value_staging rows with status=''pending_review'' for this phone.
 Updated by backend whenever lookup_value_staging rows for this url_registry_id change.
 COMMIT GATE CONDITION 2: must be 0 for commit to proceed.
 If > 0, commit blocked. After 7 days stale, admin UI exposes "Commit with NULL" override.';

COMMENT ON COLUMN pipeline.final_merged_json.spec_human_approved IS
'COMMIT GATE CONDITION 3: Admin explicitly approved the spec data via the Run A review panel.
 Set to TRUE via POST /approval/spec/approve.
 Resets to FALSE if Run A is re-run for this phone.
 Stores approver identity in spec_approved_by.';

COMMENT ON COLUMN pipeline.final_merged_json.experience_human_approved IS
'COMMIT GATE CONDITION 4: Admin explicitly approved the Run B experience data.
 Set to TRUE via POST /approval/experiences/approve.
 Resets to FALSE if Run B is re-run for this phone.
 Stores approver identity in experience_approved_by.
 Can be TRUE even if no experiences exist (phone had no transcript — zero entries reviewed).';

COMMENT ON COLUMN pipeline.final_merged_json.experience_entries_reviewed IS
'COMMIT GATE CONDITION 5: All phone_experiences entries for this phone have been
 individually reviewed by the admin (fetched, read, or deliberately skipped).
 Set to TRUE alongside experience_human_approved via POST /approval/experiences/approve.
 Resets to FALSE if Run B is re-run for this phone.
 WHY SEPARATE FROM experience_human_approved: Prevents bulk approval without review.
 Admin must have opened each entry before approving.';

COMMENT ON COLUMN pipeline.final_merged_json.ready_for_commit IS
'Derived gate state. TRUE only when ALL FIVE conditions are satisfied:
   has_unresolved_conflicts = FALSE
   pending_staging_values = 0
   spec_human_approved = TRUE
   experience_human_approved = TRUE
   experience_entries_reviewed = TRUE
 Backend recalculates and updates this column whenever any condition changes.
 The commit orchestrator re-verifies all five atomically before opening the transaction —
 never trusts this cached value alone.';
```

## Step 46: Admin Review Sessions

#### pipeline.admin_review_sessions

```sql
CREATE TABLE pipeline.admin_review_sessions (
    session_id              SERIAL          PRIMARY KEY,
    final_id                INTEGER         NOT NULL
        REFERENCES pipeline.final_merged_json(final_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    admin_user              TEXT            NOT NULL,
    initial_view            TEXT            NOT NULL DEFAULT 'ui_view',
    session_outcome         TEXT,
    opened_at               TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    closed_at               TIMESTAMPTZ,

    CONSTRAINT chk_review_view CHECK (
        initial_view IN ('ui_view', 'json_view')
    ),
    CONSTRAINT chk_session_outcome CHECK (
        session_outcome IS NULL OR
        session_outcome IN ('approved', 'rejected', 'deferred', 'partial_edit')
    )
);

CREATE INDEX idx_review_sessions_final ON pipeline.admin_review_sessions(final_id);
CREATE INDEX idx_review_sessions_url   ON pipeline.admin_review_sessions(url_registry_id);

COMMENT ON TABLE pipeline.admin_review_sessions IS
'AUDIT LOG: One row per time admin opens the approval UI for a phone.
 Two views only: ui_view (spec sections rendered as user sees) and json_view (raw JSON).
 DB structure view not needed — Supabase Table Editor provides that.
 session_id links all admin_field_overrides and admin_experience_overrides in
 this session together for grouped audit queries.

 SCOPE: One session covers both the Run A spec review panel AND the Run B experience
 review panel. They are part of the same admin gate page and the same session.';
```

## Step 47: Admin Field Overrides (Run A spec edits)

#### pipeline.admin_field_overrides

```sql
CREATE TABLE pipeline.admin_field_overrides (
    override_id             SERIAL          PRIMARY KEY,
    session_id              INTEGER         NOT NULL
        REFERENCES pipeline.admin_review_sessions(session_id) ON DELETE CASCADE,
    final_id                INTEGER         NOT NULL
        REFERENCES pipeline.final_merged_json(final_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    field_path              TEXT            NOT NULL,
    previous_value          JSONB,
    new_value               JSONB           NOT NULL,
    override_reason         TEXT,
    resolves_conflict_id    INTEGER
        REFERENCES pipeline.merge_conflict_log(conflict_id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_overrides_session ON pipeline.admin_field_overrides(session_id);
CREATE INDEX idx_overrides_final   ON pipeline.admin_field_overrides(final_id);
CREATE INDEX idx_overrides_field   ON pipeline.admin_field_overrides(field_path);

COMMENT ON TABLE pipeline.admin_field_overrides IS
'EDIT LOG: One row per manual spec field edit. Append-only, never deleted.
 Uses array-index path notation: "displays[0].pwm_frequency", "cameras.lenses[1].aperture"
 Last override by created_at wins for any given (final_id, field_path).

 SCOPE: Covers spec data (Run A output) only.
   Run B experience edits are in admin_experience_overrides (separate table).
   This separation keeps spec and experience audit trails clean and independent.

 ADMIN UI colour: amber = at least one admin_field_overrides row exists for this field.

 FOLDABLE PHONES: body.height_mm = unfolded thickness (numeric column).
   Folded thickness goes in body.other_features as a text string.
   Never put folded thickness in body.height_mm.
   Admin editing body dimensions for a foldable should be aware of this convention.';
```

## Experience Extraction (Run B)

```sql
-- Run B is TRANSCRIPT ONLY. Raw scraped data excluded by design.
-- OEM marketing language intentionally excluded — prevents brand bias.
-- Run B runs in parallel with Run A. Its output waits passively until
-- the admin gate, then commits in the same atomic transaction as mobile_specs.
```

#### pipeline.lookup_experience_categories

```sql
CREATE TABLE pipeline.lookup_experience_categories (
    category_id     SERIAL          PRIMARY KEY,
    category_name   VARCHAR(50)     NOT NULL UNIQUE,
    description     TEXT,
    created_at      TIMESTAMPTZ     DEFAULT NOW() NOT NULL,
    updated_at      TIMESTAMPTZ     DEFAULT NOW() NOT NULL
);

CREATE TRIGGER set_lookup_experience_categories_ts
    BEFORE UPDATE ON pipeline.lookup_experience_categories
    FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

INSERT INTO pipeline.lookup_experience_categories (category_name, description) VALUES
('Thermal',        'Heat generation during gaming, charging, or sustained load'),
('Camera',         'Real-world photo and video quality impressions'),
('Battery Life',   'Subjective endurance across daily usage patterns'),
('Charging Speed', 'Perceived wired and wireless charging pace'),
('Display',        'Brightness, colour accuracy, outdoor legibility'),
('Performance',    'Smoothness, lag, app launch, multitasking feel'),
('Audio',          'Speaker loudness, clarity, bass, earpiece quality'),
('Build Quality',  'In-hand feel, materials, button feedback, creak'),
('Software',       'UI fluidity, bloatware density, update cadence'),
('Gaming',         'Frame rate consistency, control response, thermal throttling'),
('Call Quality',   'Voice clarity, earpiece volume, call stability'),
('Haptics',        'Vibration motor quality and tactile precision'),
('Connectivity',   'Wi-Fi stability, Bluetooth pairing, 5G band coverage'),
('In the Box',     'Impressions of included accessories and packaging'),
('Durability',     'Drop resistance, scratch behaviour, longevity'),
('Overall',        'General sentiment not tied to a single domain')
ON CONFLICT (category_name) DO NOTHING;
```

#### pipeline.experience_extraction_runs

```sql
CREATE TABLE pipeline.experience_extraction_runs (
    exp_run_id                SERIAL          PRIMARY KEY,
    raw_transcript_id         INTEGER         NOT NULL
        REFERENCES pipeline.youtube_raw_transcript_data(raw_transcript_id) ON DELETE CASCADE,
    url_registry_id           INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    jsonl_path                VARCHAR(500),
    model_used                TEXT            NOT NULL,
    extraction_schema_version TEXT            NOT NULL DEFAULT 'v1',
    status                    TEXT            NOT NULL DEFAULT 'running',
    experiences_extracted     INTEGER         NOT NULL DEFAULT 0,
    input_token_count         INTEGER,
    output_token_count        INTEGER,
    started_at                TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    finished_at               TIMESTAMPTZ,
    error_message             TEXT,

    CONSTRAINT chk_exp_run_status CHECK (
        status IN ('running', 'completed', 'failed')
    )
);

CREATE INDEX idx_exp_runs_transcript ON pipeline.experience_extraction_runs(raw_transcript_id);
CREATE INDEX idx_exp_runs_url        ON pipeline.experience_extraction_runs(url_registry_id);
CREATE INDEX idx_exp_runs_status     ON pipeline.experience_extraction_runs(status);
CREATE INDEX idx_exp_runs_version    ON pipeline.experience_extraction_runs(extraction_schema_version);

COMMENT ON TABLE pipeline.experience_extraction_runs IS
'EVENT LOG: One row per Run B attempt on a processed transcript.

 INPUT: Transcript TXT only — scraped markdown excluded by design.
   Spec sheets contain no subjective language. OEM marketing claims excluded
   to prevent brand bias in the experience vector layer.
   Future enhancement: Run B2 for OEM claims tagged as source_type=''oem_marketing''.

 PARALLEL WITH RUN A: Run A and Run B are triggered simultaneously via asyncio.gather().
   They share no state, read different inputs, write to different tables.
   Run A failure does not block Run B and vice versa.
   Run B output waits passively in phone_experiences until the admin approval gate.

 RE-RUN BEHAVIOUR: Run B is independently re-runnable without triggering Run A.
   When re-run:
     Old phone_experiences rows for this url_registry_id remain but are superseded
     (new rows link to the new exp_run_id).
     final_merged_json.experience_human_approved → FALSE (auto-reset by backend).
     final_merged_json.experience_entries_reviewed → FALSE (auto-reset by backend).
     Admin must re-review before commit gate unlocks.

 OUTPUT: pipeline.phone_experiences rows.
 extraction_schema_version: bump when experience extraction prompt changes.';

COMMENT ON COLUMN pipeline.experience_extraction_runs.jsonl_path IS
'Supabase Storage path for the LangExtract JSONL output file for this Run B transcript.
 Format: {brand_slug}/{model_slug}/extractions/exp_{exp_run_id}.jsonl
 NULL until Run B completes successfully and the file is uploaded.
 Used by GET /approval/visualization/exp/{exp_run_id} to generate HTML on demand.
 The HTML visualization is NEVER stored — generated from this JSONL at serve time.
 See: langextract_migration_v4.md Section 10, Phase L5 implementation.';
```

#### pipeline.phone_experiences

```sql
CREATE TABLE pipeline.phone_experiences (
    experience_id       SERIAL          PRIMARY KEY,
    exp_run_id          INTEGER         NOT NULL
        REFERENCES pipeline.experience_extraction_runs(exp_run_id) ON DELETE CASCADE,
    raw_transcript_id   INTEGER         NOT NULL
        REFERENCES pipeline.youtube_raw_transcript_data(raw_transcript_id) ON DELETE CASCADE,
    url_registry_id     INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    category_id         INTEGER         NOT NULL
        REFERENCES pipeline.lookup_experience_categories(category_id) ON DELETE RESTRICT,
    experience_text     TEXT            NOT NULL,
    sentiment           VARCHAR(10)     NOT NULL,
    evidence_quote      TEXT,
    confidence          DECIMAL(3,2)    NOT NULL,
    is_suppressed       BOOLEAN         NOT NULL DEFAULT FALSE,
    is_verified         BOOLEAN         NOT NULL DEFAULT FALSE,
    -- admin_edited: TRUE when any admin_experience_overrides row exists for this entry.
    -- Maintained by backend on every admin edit. Used for O(1) UI colour-coding.
    admin_edited        BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_exp_sentiment CHECK (
        sentiment IN ('Positive', 'Negative', 'Neutral', 'Mixed')
    ),
    CONSTRAINT chk_exp_confidence CHECK (confidence BETWEEN 0.00 AND 1.00),
    CONSTRAINT chk_exp_text_nonempty CHECK (LENGTH(TRIM(experience_text)) > 0)
);

CREATE TRIGGER set_phone_experiences_ts
    BEFORE UPDATE ON pipeline.phone_experiences
    FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

CREATE INDEX idx_exp_url          ON pipeline.phone_experiences(url_registry_id);
CREATE INDEX idx_exp_url_category ON pipeline.phone_experiences(url_registry_id, category_id);
CREATE INDEX idx_exp_transcript   ON pipeline.phone_experiences(raw_transcript_id);
CREATE INDEX idx_exp_sentiment    ON pipeline.phone_experiences(sentiment);
CREATE INDEX idx_exp_active       ON pipeline.phone_experiences(url_registry_id)
    WHERE is_suppressed = FALSE;
CREATE INDEX idx_exp_admin_edited ON pipeline.phone_experiences(experience_id)
    WHERE admin_edited = TRUE;

COMMENT ON TABLE pipeline.phone_experiences IS
'Run B output. Subjective reviewer observations from YouTube transcripts.
 Never shown to users directly. Feeds vector DB for semantic search and recommendations.
 Committed in same atomic DB transaction as mobile_specs tables.

 ADMIN REVIEW PANEL: Displayed below the Run A spec review panel in the Jarvis gate.
 Grouped by category_id for readability — admin reviews all Camera entries together, etc.
 experience_human_approved + experience_entries_reviewed on final_merged_json must be TRUE
 before commit gate unlocks (conditions 4 and 5 of 5).

 ADMIN EDITABLE FIELDS:
   experience_text: Admin may correct, improve neutrality, or fix LLM paraphrase errors.
     Any edit creates an admin_experience_overrides row. admin_edited set to TRUE.
   sentiment:       Admin may correct misclassified sentiment.
     Any edit creates an admin_experience_overrides row. admin_edited set to TRUE.
   is_suppressed:   Admin may suppress entries that are off-topic or hallucinated.
     Suppressed entries are excluded from the DB commit and from vector embeddings.

 IMMUTABLE FIELD:
   evidence_quote: Verbatim reviewer sentence. Permanent audit artifact.
     API returns 400 on any edit attempt. Even poor grammar must be preserved exactly.
     NULL if experience synthesised from multiple scattered transcript references.

 COLOUR CODING (admin UI):
   neutral:          admin_edited=FALSE, is_suppressed=FALSE
   amber:            admin_edited=TRUE
   grey/strikethrough: is_suppressed=TRUE

 VECTOR EMBEDDING SCOPE:
   Embed: is_suppressed=FALSE AND confidence >= 0.75
   Embed field: experience_text only (not evidence_quote, not raw JSON).

 QUERY ALWAYS: WHERE is_suppressed = FALSE AND confidence >= 0.75 for scoring and embedding.';

COMMENT ON COLUMN pipeline.phone_experiences.admin_edited IS
'TRUE when at least one admin_experience_overrides row exists for this experience_id.
 Maintained by backend on every successful edit (not via trigger — explicit backend update).
 Used for O(1) colour-coding in the admin UI without a join on every render.
 Does NOT reset to FALSE if the edit is effectively reverted — it is a permanent signal
 that the admin touched this entry.';

COMMENT ON COLUMN pipeline.phone_experiences.evidence_quote IS
'Verbatim sentence(s) the reviewer actually said. Colloquial, first-person, raw.
 This field is IMMUTABLE after insert. API returns HTTP 400 on any edit attempt.
 It is a permanent audit artifact linking experience_text back to the source transcript.
 NULL only if the experience was synthesised from multiple scattered references
 with no single attributable sentence.';

COMMENT ON COLUMN pipeline.phone_experiences.is_suppressed IS
'TRUE = admin deleted this entry. Will NOT be committed to mobile_specs or embedded.
 Suppression is effectively irreversible within this pipeline run.
   POST /approval/experience/restore sets is_suppressed=FALSE if admin changes mind.
 Suppressed entries remain in this table for audit — they are never physically deleted.';
```

### Step 47.5: Admin Experience Overrides (Run B experience edits)

```sql
-- Tracks admin edits to phone_experiences entries during the approval gate.
-- evidence_quote is NEVER editable — it is a permanent verbatim audit artifact.
```

#### pipeline.admin_experience_overrides

```sql
CREATE TABLE pipeline.admin_experience_overrides (
    exp_override_id         SERIAL          PRIMARY KEY,
    session_id              INTEGER         NOT NULL
        REFERENCES pipeline.admin_review_sessions(session_id) ON DELETE CASCADE,
    experience_id           INTEGER         NOT NULL
        REFERENCES pipeline.phone_experiences(experience_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    field_edited            TEXT            NOT NULL,
    previous_value          TEXT,
    new_value               TEXT            NOT NULL,
    override_reason         TEXT,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_exp_override_field CHECK (
        field_edited IN ('experience_text', 'sentiment')
    )
);

CREATE INDEX idx_exp_overrides_session    ON pipeline.admin_experience_overrides(session_id);
CREATE INDEX idx_exp_overrides_experience ON pipeline.admin_experience_overrides(experience_id);
CREATE INDEX idx_exp_overrides_url        ON pipeline.admin_experience_overrides(url_registry_id);

COMMENT ON TABLE pipeline.admin_experience_overrides IS
'EDIT LOG: One row per admin edit to a Run B experience entry. Append-only, never deleted.
 Last override by created_at wins for any given (experience_id, field_edited).

 EDITABLE FIELDS (field_edited constraint allows only):
   experience_text — the clean 1-3 sentence summary used for vector embedding.
     Admin may correct grammar, improve neutrality, or fix LLM paraphrase errors.
   sentiment       — Positive/Negative/Neutral/Mixed classification.
     Admin may correct misclassified sentiment.

 IMMUTABLE FIELD (never editable, not in this table):
   evidence_quote — verbatim reviewer sentence from transcript.
     This is a permanent audit artifact. API returns 400 on any attempt to edit it.
     Even poor grammar or colloquial language must be preserved exactly.

 ADMIN UI colour: amber = at least one admin_experience_overrides row exists for this entry.

 SUPPRESSION is tracked on phone_experiences.is_suppressed (not here).
 This table tracks content edits only; suppress/restore are column updates.';

COMMENT ON COLUMN pipeline.admin_experience_overrides.field_edited IS
'Constrained to experience_text or sentiment only.
 evidence_quote is never editable — enforced both by DB constraint and API (400 returned).';
```

## Step 48: DB Commit Runs

#### pipeline.db_commit_runs

```sql
CREATE TABLE pipeline.db_commit_runs (
    commit_run_id           SERIAL          PRIMARY KEY,
    final_id                INTEGER         NOT NULL
        REFERENCES pipeline.final_merged_json(final_id) ON DELETE RESTRICT,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    session_id              INTEGER
        REFERENCES pipeline.admin_review_sessions(session_id) ON DELETE SET NULL,
    model_id                INTEGER,
    status                  TEXT            NOT NULL DEFAULT 'running',
    tables_written          JSONB           NOT NULL DEFAULT '[]',
    rows_inserted           INTEGER         NOT NULL DEFAULT 0,
    rows_updated            INTEGER         NOT NULL DEFAULT 0,
    unresolved_fields       JSONB           NOT NULL DEFAULT '[]',
    started_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    finished_at             TIMESTAMPTZ,
    error_message           TEXT,

    CONSTRAINT chk_commit_status CHECK (
        status IN ('running', 'completed', 'failed', 'rolled_back')
    )
);

CREATE INDEX idx_db_commit_url    ON pipeline.db_commit_runs(url_registry_id);
CREATE INDEX idx_db_commit_status ON pipeline.db_commit_runs(status);
CREATE INDEX idx_db_commit_model  ON pipeline.db_commit_runs(model_id)
    WHERE model_id IS NOT NULL;

COMMENT ON TABLE pipeline.db_commit_runs IS
'EVENT LOG: Final Postgres transaction writing pipeline → mobile_specs.
 Atomic BEGIN/COMMIT — any failure triggers full ROLLBACK. No partial commits.

 PRE-COMMIT SEQUENCE (before transaction opens):
   1. Layer 3 backend Pydantic validation fires (commit_validation_runs).
      If validation fails → 400 returned, transaction never opened.
   2. Five-condition gate re-verified atomically from live DB values.
      Not trusted from cached ready_for_commit column.
   3. Only if both pass does the transaction open.

 TRANSACTION SCOPE (all in one atomic write):
   mobile_specs tables: phones → chipsets → variant[] → phone_displays[] →
     phone_display_features[] → body_features → charging_specs →
     phone_charger_technologies[] → audio → phone_audio_codecs[] →
     connectivity → phone_wifi_technologies[] → phone_location_services[] →
     phone_usb_features[] → network → phone_network_bands[] →
     sensors → phone_sensors[] → camera_overview → camera_lens_specs[] →
     lens_stabilization[] → os_and_security → phone_biometrics[] →
     phone_security_features[] → certifications → ai_capabilities →
     phone_ai_features[] → phone_extra_features[]
   pipeline tables (same transaction):
     phone_experiences (non-suppressed Run B rows → mark as committed)
   Finally:
     url_registry.status = ''stored_mainDB''

 WHY phone_experiences IN SAME TRANSACTION:
   Run A specs and Run B experiences form a coherent dataset for a phone.
   Committing them separately creates a window where specs exist but experiences
   do not — causing incomplete vector embeddings if the vector pipeline triggers
   mid-window. One transaction guarantees atomicity across both data types.

 AFTER SUCCESSFUL COMMIT:
   asyncio.create_task(run_inference_engine(model_id, url_registry_id))
   Run C fires asynchronously. Does not block the commit response.

 tables_written: array of table names touched. Used for rollback audit.
 unresolved_fields: fields committed as NULL (FK not resolved). Post-commit warnings.';

COMMENT ON COLUMN pipeline.db_commit_runs.unresolved_fields IS
'Fields in final_json written as NULL because FK could not be resolved at commit time.
 Example: [{"field": "displays[0].panel_type_id", "reason": "staging_pending",
            "value": "LTPO4 AMOLED"}]
 Admin sees these as post-commit warnings. Fixed via spec correction re-run after staging clears.
 These are committed as NULL (not rolled back) — NULL is a valid unknown state.
 A raw string in an FK column would violate schema integrity, which is worse than NULL.';
```

### Step 48.5: Commit Validation Runs (Layer 3)

```sql
-- Runs after admin approval, before the DB transaction opens.
-- Backend Pydantic pass — cannot be bypassed by the frontend.
```

#### pipeline.commit_validation_runs

```sql
CREATE TABLE pipeline.commit_validation_runs (
    commit_val_id           SERIAL          PRIMARY KEY,
    final_id                INTEGER         NOT NULL
        REFERENCES pipeline.final_merged_json(final_id) ON DELETE CASCADE,
    url_registry_id         INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    warnings                JSONB           NOT NULL DEFAULT '[]',
    warning_count           INTEGER         NOT NULL DEFAULT 0,
    status                  TEXT            NOT NULL DEFAULT 'pending',
    errors                  JSONB           NOT NULL DEFAULT '[]',
    error_count             INTEGER         NOT NULL DEFAULT 0,
    validated_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_commit_val_status CHECK (
        status IN ('pending', 'passed', 'failed')
    ),
    CONSTRAINT chk_commit_val_warning_count CHECK (warning_count >= 0),
    CONSTRAINT chk_commit_val_count CHECK (error_count >= 0)
);

CREATE INDEX idx_commit_val_final  ON pipeline.commit_validation_runs(final_id);
CREATE INDEX idx_commit_val_status ON pipeline.commit_validation_runs(status);
CREATE INDEX idx_commit_val_failed ON pipeline.commit_validation_runs(status)
    WHERE status = 'failed';

COMMENT ON TABLE pipeline.commit_validation_runs IS
'LAYER 3 VALIDATION: Strict Pydantic + FK pre-resolution check before transaction opens.
 Backend only. Zero API cost. Cannot be bypassed by frontend.
 One row per commit attempt. Multiple rows may exist per final_id if admin retries.

 WHY SEPARATE FROM LAYER 1 (pre_ui_validation_runs):
   Layer 1 runs on fresh pipeline data before any admin edits.
   Layer 3 (this table) runs on post-admin-edit data after the approve button is clicked.
   The admin may have introduced errors during editing that Layer 1 never saw.
   A Layer 3 failure is expected to be rare if Layers 1 and 2 (Zod) are working correctly.
   But it is the non-bypassable backend guarantee.

 WHAT IT CHECKS:
   1. Full Pydantic model validation on current final_merged_json.final_json
      (same model as Layer 1, re-run on post-edit data).
   2. FK pre-resolution: every SCALAR_FK_MAP field value must exist in LOOKUP_CACHE
      or be NULL. Raw string in FK field = hard failure.
   3. Five-condition gate re-checked atomically from live DB values (not cached booleans).
   4. Run B final: all non-suppressed phone_experiences rows have non-null experience_text
      and confidence >= 0.50.
   5. Structural consistency:
      Foldable brand but displays has only 1 entry → warning (not block).
      Non-foldable with displays[1] → warning (not block).

 ON FAILURE: status=''failed'', errors JSONB populated. 400 returned. Transaction NOT opened.
 ON PASS:    status=''passed''. Transaction opens immediately.';

COMMENT ON COLUMN pipeline.commit_validation_runs.errors IS
'Hard failures that block the transaction:
 [
   {"check": "fk_not_resolved", "field": "displays[0].panel_type",
    "value": "LTPO5 AMOLED", "message": "Value not in LOOKUP_CACHE and not NULL"},
   {"check": "five_condition_gate",
    "condition": "experience_human_approved",
    "message": "experience_human_approved is FALSE — experiences not approved"},
   {"check": "experience_text_null",
    "experience_id": 42,
    "message": "Non-suppressed experience has null experience_text"}
 ]';
```

## Spec Inference (Run C )

```sql
-- Run C fires AFTER db_commit_runs.status = ''completed''.
-- Reads clean mobile_specs data. Zero API cost.
```

#### pipeline.lookup_inference_rules

```sql
CREATE TABLE pipeline.lookup_inference_rules (
    rule_id             SERIAL          PRIMARY KEY,
    rule_name           TEXT            NOT NULL UNIQUE,
    category_id         INTEGER         NOT NULL
        REFERENCES pipeline.lookup_experience_categories(category_id) ON DELETE RESTRICT,
    input_field_paths   JSONB           NOT NULL,
    condition_logic     TEXT            NOT NULL,
    positive_template   TEXT            NOT NULL,
    negative_template   TEXT            NOT NULL,
    neutral_template    TEXT,
    sentiment_positive  VARCHAR(10)     NOT NULL DEFAULT 'Positive',
    sentiment_negative  VARCHAR(10)     NOT NULL DEFAULT 'Negative',
    sentiment_neutral   VARCHAR(10)     NOT NULL DEFAULT 'Neutral',
    thresholds          JSONB,
    confidence_score    DECIMAL(3,2)    NOT NULL DEFAULT 0.90,
    is_active           BOOLEAN         NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_rule_sent_pos CHECK (
        sentiment_positive IN ('Positive', 'Negative', 'Neutral', 'Mixed')
    ),
    CONSTRAINT chk_rule_sent_neg CHECK (
        sentiment_negative IN ('Positive', 'Negative', 'Neutral', 'Mixed')
    )
);

CREATE TRIGGER set_lookup_inference_rules_ts
    BEFORE UPDATE ON pipeline.lookup_inference_rules
    FOR EACH ROW EXECUTE FUNCTION public.trigger_set_timestamp();

CREATE INDEX idx_inference_rules_category ON pipeline.lookup_inference_rules(category_id);
CREATE INDEX idx_inference_rules_active   ON pipeline.lookup_inference_rules(is_active)
    WHERE is_active = TRUE;

COMMENT ON TABLE pipeline.lookup_inference_rules IS
'Dictionary of deterministic rules for the Python inference engine (Run C).
 No LLM. Zero API cost. Fires after DB commit. Reads clean mobile_specs data.

 WHY AFTER COMMIT: Run C reads from mobile_specs tables that do not exist until
 the commit transaction completes. Cannot run earlier.

 VECTOR PIPELINE CONTRIBUTION: Run C inferences (inference_text) are embedded
 alongside Run A spec summaries and Run B experience_text. This adds India-specific
 usability signals (Jio 5G compatibility, charger-in-box tier, hybrid SIM warning)
 to the semantic search and recommendation layer.

 INVERSE METRIC DIRECTIONS (critical — must document in condition_logic):
   camera.aperture:   LOWER f-number = better (MIN aperture = best low-light, NOT MAX)
   sar_head/sar_body: LOWER W/kg = less radiation = better
   pwm_frequency:     HIGHER Hz = less flicker = better eye comfort
   fabrication_node:  LOWER nm = more efficient = better
   battery_capacity:  HIGHER mAh = more endurance = better

 RULE EXAMPLES:
   "jio_5g_compatibility":  count n28+n78+n5+n8 → all 4 = Positive, 3 = Neutral, <3 = Negative
   "airtel_5g_compatibility": count n8+n78
   "battery_endurance_tier": mAh + panel_type + refresh → tiered score
   "multimedia_quality":    speaker_count + positions → Positive/Negative
   "charger_in_box_value":  boolean + wattage context → experience statement
   "hybrid_sim_limitation": sim_configuration contains "Hybrid" → Negative warning
   "aperture_low_light":    MIN(aperture) from main lens (NOT MAX — lower is better)

 thresholds JSONB: store rule boundaries here, not hardcoded in Python.
 Adjust thresholds without a code deploy by updating this column.';
```

#### pipeline.phone_spec_inferences

```sql
CREATE TABLE pipeline.phone_spec_inferences (
    inference_id         SERIAL          PRIMARY KEY,
    url_registry_id      INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    -- Cross-schema FK added via ALTER below after table creation
    model_id             INTEGER         NOT NULL,
    rule_id              INTEGER         NOT NULL
        REFERENCES pipeline.lookup_inference_rules(rule_id) ON DELETE RESTRICT,
    category_id          INTEGER         NOT NULL
        REFERENCES pipeline.lookup_experience_categories(category_id) ON DELETE RESTRICT,
    inference_text       TEXT            NOT NULL,
    sentiment            VARCHAR(10)     NOT NULL,
    input_field_snapshot JSONB           NOT NULL,
    confidence           DECIMAL(3,2)    NOT NULL,
    is_suppressed        BOOLEAN         NOT NULL DEFAULT FALSE,
    generated_at         TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_inference_phone_rule UNIQUE (model_id, rule_id),
    CONSTRAINT chk_inf_sentiment CHECK (
        sentiment IN ('Positive', 'Negative', 'Neutral', 'Mixed')
    ),
    CONSTRAINT chk_inf_confidence CHECK (confidence BETWEEN 0.00 AND 1.00),
    CONSTRAINT chk_inf_text_nonempty CHECK (LENGTH(TRIM(inference_text)) > 0)
);

-- Cross-schema FK: pipeline.phone_spec_inferences.model_id → mobile_specs.phones.model_id
-- ON DELETE CASCADE: if a phone is deleted from mobile_specs for re-processing,
-- its inferences are automatically cleaned up (no orphaned rows).
-- ON UPDATE CASCADE: if a model_id changes (rare), inferences follow.
ALTER TABLE pipeline.phone_spec_inferences
    ADD CONSTRAINT fk_inf_model
        FOREIGN KEY (model_id)
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE;

CREATE INDEX idx_spec_inf_url      ON pipeline.phone_spec_inferences(url_registry_id);
CREATE INDEX idx_spec_inf_model    ON pipeline.phone_spec_inferences(model_id);
CREATE INDEX idx_spec_inf_category ON pipeline.phone_spec_inferences(category_id);
CREATE INDEX idx_spec_inf_rule     ON pipeline.phone_spec_inferences(rule_id);
CREATE INDEX idx_spec_inf_active   ON pipeline.phone_spec_inferences(model_id)
    WHERE is_suppressed = FALSE;

COMMENT ON TABLE pipeline.phone_spec_inferences IS
'Deterministic inferences from clean mobile_specs data by Run C (post-commit).
 UNIQUE (model_id, rule_id) — one inference per rule per phone.
 Re-commit with updated specs → UPDATE, not INSERT (idempotent via ON CONFLICT).
 New rules in lookup_inference_rules → admin triggers batch re-inference for all phones.

 VECTOR PIPELINE CONTRIBUTION: inference_text is embedded alongside Run A spec summaries
 and Run B experience_text. Adds India-specific usability signals to semantic search:
   Jio/Airtel 5G band coverage, charger-in-box tier, hybrid SIM warning,
   battery endurance tier, multimedia quality score, etc.
 Embed scope: is_suppressed=FALSE only.

 CROSS-SCHEMA FK: model_id → mobile_specs.phones with ON DELETE CASCADE.
 Inferences are derived from committed spec data and must not outlive the phone record.

 APERTURE CRITICAL NOTE: Any camera inference rule using aperture must use MIN(aperture)
 NOT MAX(aperture). Aperture is an inverse metric — f/1.4 is numerically smaller but
 optically larger (more light). MIN(aperture) returns the best low-light lens.
 MAX(aperture) returns the worst. Document the direction in each rule''s condition_logic.

 input_field_snapshot: exact values used at generation time.
 Stale detection: if mobile_specs updated and new values differ from snapshot → regenerate.';
```

### Step 48.6: Inference Runs

#### pipeline.inference_runs
```sql
CREATE TABLE IF NOT EXISTS pipeline.inference_runs (
    inference_run_id    SERIAL          PRIMARY KEY,
    model_id            INTEGER         NOT NULL,
    url_registry_id     INTEGER         NOT NULL
        REFERENCES pipeline.url_registry(url_id) ON DELETE CASCADE,
    triggered_by        TEXT            NOT NULL DEFAULT 'post_commit',
        -- 'post_commit' | 'admin_batch'
    rules_evaluated     INTEGER         NOT NULL DEFAULT 0,
    rules_written       INTEGER         NOT NULL DEFAULT 0,
    rules_skipped       INTEGER         NOT NULL DEFAULT 0,
    errors              JSONB           NOT NULL DEFAULT '[]',
    status              TEXT            NOT NULL DEFAULT 'running',
        -- 'running' | 'completed' | 'partial_failure' | 'failed'
    started_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    finished_at         TIMESTAMPTZ,

    CONSTRAINT chk_inf_run_status CHECK (
        status IN ('running', 'completed', 'partial_failure', 'failed')
    ),
    CONSTRAINT chk_inf_run_triggered CHECK (
        triggered_by IN ('post_commit', 'admin_batch')
    )
);

CREATE INDEX IF NOT EXISTS idx_inf_runs_model   ON pipeline.inference_runs(model_id);
CREATE INDEX IF NOT EXISTS idx_inf_runs_url     ON pipeline.inference_runs(url_registry_id);
CREATE INDEX IF NOT EXISTS idx_inf_runs_status  ON pipeline.inference_runs(status);

COMMENT ON TABLE pipeline.inference_runs IS
'Audit log for Run C (inference engine) executions.
 One row per run_inference_engine call.
 Persists outcomes that are discarded on the async post-commit path.
 Use to answer: which phones had Run C run, when, with what outcome?

 status:
   running          → in progress (set on INSERT)
   completed        → all rules evaluated, zero errors
   partial_failure  → some rules evaluated, some errors
   failed           → fatal error before any rules evaluated

 triggered_by:
   post_commit      → fired automatically by commit_orchestrator
   admin_batch      → fired via POST /admin/inference/run-batch';
```