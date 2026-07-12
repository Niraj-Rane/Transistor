-- =====================================================================
-- Migration 92 - alert_rules + alert_events (B8)  Status: APPLIED (via MCP).
-- =====================================================================
-- Configurable alerting. Two tables:
--   alert_rules  : leader-editable threshold definitions
--   alert_events : fired alerts (append-only-ish), read by the navbar bell
--
-- v1 evaluation is ON-READ (no cron): the /admin/monitoring/alerts/evaluate
-- endpoint checks live metrics against enabled rules and upserts one OPEN event
-- per breaching rule. A partial unique index guarantees at most one open event
-- per rule so re-evaluation refreshes rather than duplicates.
-- =====================================================================

CREATE TABLE IF NOT EXISTS admin.alert_rules (
    rule_id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    metric        text NOT NULL,
    comparator    text NOT NULL DEFAULT 'gt',
    threshold     numeric NOT NULL,
    window_hours  integer NOT NULL DEFAULT 24,
    severity      text NOT NULL DEFAULT 'warning',
    enabled       boolean NOT NULL DEFAULT true,
    label         text,
    created_by    uuid REFERENCES admin.admins(admin_id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_alert_metric CHECK (metric IN (
        'gemini_cost_inr_today',
        'gemini_retry_rate',
        'youtube_units_today',
        'youtube_keys_exhausted',
        'proxy_failure_rate',
        'runs_failed',
        'run_stuck_minutes'
    )),
    CONSTRAINT chk_alert_comparator CHECK (comparator IN ('gt','gte','lt','lte')),
    CONSTRAINT chk_alert_severity CHECK (severity IN ('info','warning','critical'))
);

CREATE TABLE IF NOT EXISTS admin.alert_events (
    event_id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rule_id        bigint REFERENCES admin.alert_rules(rule_id) ON DELETE CASCADE,
    metric         text NOT NULL,
    severity       text NOT NULL,
    observed_value numeric,
    threshold      numeric,
    message        text,
    status         text NOT NULL DEFAULT 'open',
    fired_at       timestamptz NOT NULL DEFAULT now(),
    acknowledged_at timestamptz,
    acknowledged_by uuid REFERENCES admin.admins(admin_id) ON DELETE SET NULL,

    CONSTRAINT chk_event_status CHECK (status IN ('open','acknowledged'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_alert_open_per_rule
    ON admin.alert_events (rule_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_alert_events_fired
    ON admin.alert_events (fired_at DESC);
CREATE INDEX IF NOT EXISTS idx_alert_events_status
    ON admin.alert_events (status, fired_at DESC);

GRANT INSERT, SELECT, UPDATE, DELETE ON admin.alert_rules  TO service_role;
GRANT INSERT, SELECT, UPDATE, DELETE ON admin.alert_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE admin.alert_rules_rule_id_seq   TO service_role;
GRANT USAGE, SELECT ON SEQUENCE admin.alert_events_event_id_seq TO service_role;

COMMENT ON TABLE admin.alert_rules IS
    'B8: leader-editable alert threshold rules. Evaluated on-read (v1) by /admin/monitoring/alerts/evaluate.';
COMMENT ON TABLE admin.alert_events IS
    'B8: fired alerts. One open event per rule (partial unique index). Read by the navbar alerts bell.';
