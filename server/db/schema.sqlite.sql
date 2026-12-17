-- Maiki Backend — SQLite schema (local dev / this sandbox only)
-- Same tables and constraints as schema.postgres.sql, translated for
-- SQLite's type system (TEXT timestamps in ISO 8601, JSON stored as TEXT,
-- no native BOOLEAN — 0/1 integers instead). This is NOT the production
-- database — see db/connection.js for how the driver is chosen.

PRAGMA foreign_keys = ON;

CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    role          TEXT NOT NULL CHECK (role IN ('guest','housekeeping','frontdesk','technician','manager','admin')),
    name          TEXT NOT NULL,
    property_id   TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE properties (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE property_secrets (
    property_id            TEXT PRIMARY KEY REFERENCES properties(id),
    mpesa_webhook_secret    TEXT NOT NULL,
    airtel_webhook_secret   TEXT NOT NULL
);

CREATE TABLE invoices (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    room_id       TEXT,
    category      TEXT NOT NULL CHECK (category IN ('room_charge','utility','iptv','internet_package','maintenance')),
    amount        NUMERIC NOT NULL CHECK (amount > 0),
    currency      TEXT NOT NULL DEFAULT 'KES',
    description   TEXT,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','void')),
    created_by    TEXT NOT NULL REFERENCES users(id),
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_invoices_property ON invoices(property_id, created_at DESC);

CREATE TABLE payment_attempts (
    id                  TEXT PRIMARY KEY,
    invoice_id          TEXT NOT NULL REFERENCES invoices(id),
    provider            TEXT NOT NULL CHECK (provider IN ('mpesa','airtel_money')),
    phone_last4         TEXT NOT NULL,
    provider_reference  TEXT UNIQUE,
    status              TEXT NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated','pending','success','failed','timeout')),
    initiated_by        TEXT NOT NULL,
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_payment_attempts_invoice ON payment_attempts(invoice_id);

CREATE TABLE payment_webhook_log (
    id                 TEXT PRIMARY KEY,
    provider           TEXT NOT NULL,
    raw_payload_hash   TEXT NOT NULL,
    invoice_id         TEXT,
    processed          INTEGER NOT NULL DEFAULT 0,
    received_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE isp_links (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    provider      TEXT NOT NULL CHECK (provider IN ('safaricom','airtel','faiba','starlink','liquid')),
    label         TEXT NOT NULL,
    is_primary    INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE isp_readings (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    isp_link_id           TEXT NOT NULL REFERENCES isp_links(id),
    timestamp             TEXT NOT NULL DEFAULT (datetime('now')),
    latency_ms            INTEGER NOT NULL,
    packet_loss_pct       NUMERIC NOT NULL,
    throughput_down_mbps  NUMERIC,
    throughput_up_mbps    NUMERIC,
    status                TEXT NOT NULL CHECK (status IN ('healthy','degraded','down'))
);
CREATE INDEX idx_isp_readings_link_time ON isp_readings(isp_link_id, timestamp DESC);

CREATE TABLE failover_events (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    from_link_id   TEXT REFERENCES isp_links(id),
    to_link_id     TEXT NOT NULL REFERENCES isp_links(id),
    trigger        TEXT NOT NULL CHECK (trigger IN ('auto','manual')),
    triggered_by   TEXT NOT NULL,
    reason         TEXT,
    timestamp      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE audit_log (
    id          TEXT PRIMARY KEY,
    actor_id    TEXT NOT NULL,
    action      TEXT NOT NULL,
    details     TEXT,   -- JSON-encoded
    timestamp   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_audit_log_time ON audit_log(timestamp DESC);
