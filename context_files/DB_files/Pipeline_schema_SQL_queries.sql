-- Step 24: Schema and trigger
CREATE SCHEMA IF NOT EXISTS pipeline;

CREATE OR REPLACE FUNCTION public.trigger_set_timestamp()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

-- Step 25: Config Template Table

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
 
-- Step 26: URL Registry table
-- Step 26.1: Lookup Table for site name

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
 
-- Step 26.2: URL registry main table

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

-- Migration: Create atomic increment function for YouTube search count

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

-- Step 27: Scraper execution table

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
 
-- Step 28: Raw Scraped data table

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
 
-- Step 29: Youtube channels table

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
-- Step 30: Transcript search logs table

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
 
-- Step 31: Youtube video url registry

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
 
-- Step 31.5 RPC functions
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


-- Step 32: Transcript extraction logs table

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
 
-- Step 33: Raw Transcript data table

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
