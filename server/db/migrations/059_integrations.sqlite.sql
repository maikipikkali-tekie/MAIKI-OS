-- Integrations: Maiki fetches information from other apps (weather, exchange rates, booking-channel calendars, any
-- app with a JSON address) and other apps read from Maiki (API keys with scopes, calendar feeds) or hear from it
-- (webhooks, team chat). Every row belongs to one property. Passwords, tokens and secret addresses are sealed with
-- the master key; API keys are kept only as a SHA-256 hash. Personal details never leave through these paths.

CREATE TABLE integrations (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    kind           TEXT NOT NULL,
    name           TEXT NOT NULL,
    config         TEXT NOT NULL DEFAULT '{}',
    secret_sealed  TEXT,
    enabled        INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    every_min      INTEGER NOT NULL DEFAULT 60 CHECK (every_min BETWEEN 5 AND 1440),
    status         TEXT NOT NULL DEFAULT 'never' CHECK (status IN ('never','ok','error')),
    fails          INTEGER NOT NULL DEFAULT 0,
    last_run_at    TEXT,
    last_ok_at     TEXT,
    last_error     TEXT NOT NULL DEFAULT '',
    last_note      TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL,
    created_by     TEXT,
    updated_at     TEXT NOT NULL
);
CREATE TRIGGER rls_integrations_ins BEFORE INSERT ON integrations WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_integrations_upd BEFORE UPDATE ON integrations WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_integrations_del BEFORE DELETE ON integrations WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE integration_runs (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    integration_id TEXT NOT NULL,
    started_at     TEXT NOT NULL,
    ms             INTEGER NOT NULL DEFAULT 0,
    ok             INTEGER NOT NULL CHECK (ok IN (0,1)),
    items          INTEGER NOT NULL DEFAULT 0,
    note           TEXT NOT NULL DEFAULT '',
    via            TEXT NOT NULL DEFAULT 'schedule' CHECK (via IN ('schedule','manual','test'))
);
CREATE TRIGGER rls_integration_runs_ins BEFORE INSERT ON integration_runs WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_integration_runs_upd BEFORE UPDATE ON integration_runs WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_integration_runs_del BEFORE DELETE ON integration_runs WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE integration_data (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    integration_id TEXT NOT NULL,
    dkey           TEXT NOT NULL,
    value          TEXT NOT NULL,
    fetched_at     TEXT NOT NULL,
    PRIMARY KEY (integration_id, dkey)
);
CREATE TRIGGER rls_integration_data_ins BEFORE INSERT ON integration_data WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_integration_data_upd BEFORE UPDATE ON integration_data WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_integration_data_del BEFORE DELETE ON integration_data WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE channel_bookings (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    integration_id TEXT NOT NULL,
    room_id        TEXT,
    uid            TEXT NOT NULL,
    starts_on      TEXT NOT NULL,
    ends_on        TEXT NOT NULL,
    summary        TEXT NOT NULL DEFAULT '',
    seen_at        TEXT NOT NULL,
    UNIQUE (integration_id, uid)
);
CREATE TRIGGER rls_channel_bookings_ins BEFORE INSERT ON channel_bookings WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_channel_bookings_upd BEFORE UPDATE ON channel_bookings WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_channel_bookings_del BEFORE DELETE ON channel_bookings WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE api_keys (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    name           TEXT NOT NULL,
    prefix         TEXT NOT NULL,
    key_hash       TEXT NOT NULL UNIQUE,
    scopes         TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    created_by     TEXT,
    last_used_at   TEXT,
    last_ip        TEXT,
    uses           INTEGER NOT NULL DEFAULT 0,
    revoked_at     TEXT
);
CREATE TRIGGER rls_api_keys_ins BEFORE INSERT ON api_keys WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_api_keys_upd BEFORE UPDATE ON api_keys WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_api_keys_del BEFORE DELETE ON api_keys WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE webhooks (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    name           TEXT NOT NULL,
    format         TEXT NOT NULL DEFAULT 'maiki' CHECK (format IN ('maiki','slack','teams','google_chat','discord')),
    url_sealed     TEXT NOT NULL,
    host           TEXT NOT NULL,
    secret_sealed  TEXT,
    events         TEXT NOT NULL,
    enabled        INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    fails          INTEGER NOT NULL DEFAULT 0,
    last_status    INTEGER,
    last_at        TEXT,
    paused_reason  TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL,
    created_by     TEXT
);
CREATE TRIGGER rls_webhooks_ins BEFORE INSERT ON webhooks WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_webhooks_upd BEFORE UPDATE ON webhooks WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_webhooks_del BEFORE DELETE ON webhooks WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE webhook_deliveries (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    webhook_id     TEXT NOT NULL,
    event          TEXT NOT NULL,
    body           TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    state          TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','sent','failed')),
    attempts       INTEGER NOT NULL DEFAULT 0,
    next_at        TEXT NOT NULL,
    status         INTEGER,
    error          TEXT NOT NULL DEFAULT ''
);
CREATE TRIGGER rls_webhook_deliveries_ins BEFORE INSERT ON webhook_deliveries WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_webhook_deliveries_upd BEFORE UPDATE ON webhook_deliveries WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_webhook_deliveries_del BEFORE DELETE ON webhook_deliveries WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE INDEX idx_integration_runs ON integration_runs(integration_id, started_at);
CREATE INDEX idx_channel_bookings_room ON channel_bookings(room_id, starts_on);
CREATE INDEX idx_webhook_due ON webhook_deliveries(state, next_at);
CREATE INDEX idx_integrations_prop ON integrations(property_id);
