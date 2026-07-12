-- =====================================================================
-- Migration 93 - seed default alert rules (B8)  Status: APPLIED (via MCP).
-- =====================================================================
-- A few sensible starter thresholds so the alerts dashboard isn't empty on first
-- load. A leader can edit or delete any of them. Guarded by NOT EXISTS so a
-- re-run never duplicates (only seeds when the rules table is empty).
-- =====================================================================

INSERT INTO admin.alert_rules (metric, comparator, threshold, window_hours, severity, label, enabled)
SELECT * FROM (VALUES
    ('gemini_cost_inr_today'::text, 'gt'::text, 500::numeric, 24, 'warning'::text, 'Gemini spend over 500 INR today', true),
    ('gemini_retry_rate',           'gt', 0.30,  6,  'warning', 'Gemini retry rate over 30% (6h)', true),
    ('youtube_keys_exhausted',      'gte', 1,    24, 'warning', 'At least one YouTube key exhausted', true),
    ('proxy_failure_rate',          'gt', 0.40,  24, 'critical','Proxy failure rate over 40% (24h)', true),
    ('run_stuck_minutes',           'gt', 30,    24, 'critical','A pipeline run stuck over 30 min', true)
) AS v(metric, comparator, threshold, window_hours, severity, label, enabled)
WHERE NOT EXISTS (SELECT 1 FROM admin.alert_rules);
