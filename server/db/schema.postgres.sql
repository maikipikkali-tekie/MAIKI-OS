-- Maiki Backend — PostgreSQL schema (authoritative / production)
-- Run this on the real server. TimescaleDB extension recommended for
-- isp_readings specifically (it's a hypertable candidate — high write
-- volume, always queried by time range).
--
-- Design notes:
--   - Every tenant-scoped table carries property_id and is never queried
--     without it — that's the multi-tenancy boundary from the security
--     master prompt, enforced at the query layer, not just convention.
--   - Money is NUMERIC, never FLOAT — a payments table with float rounding
--     errors is a production incident waiting to happen.
--   - Only phone_last4 is stored, never a full phone number, per the
--     Payments Service spec.
--   - provider_reference has a UNIQUE constraint — the database itself
--     refuses a duplicate charge even if the application logic somehow
--     didn't catch a webhook retry.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ---------------------------------------------------------------- Identity
CREATE TABLE users (
    id            TEXT PRIMARY KEY,               -- e.g. u_manager
    role          TEXT NOT NULL CHECK (role IN ('guest','housekeeping','frontdesk','technician','manager','admin')),
    name          TEXT NOT NULL,
    property_id   TEXT,                           -- NULL for platform admin
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Property
CREATE TABLE properties (
    id            TEXT PRIMARY KEY,               -- e.g. prop_kilimani
    name          TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE property_secrets (
    property_id           TEXT PRIMARY KEY REFERENCES properties(id),
    mpesa_webhook_secret   TEXT NOT NULL,
    airtel_webhook_secret  TEXT NOT NULL
    -- Real deployment: this table doesn't exist at all — secrets live in
    -- Infisical/Vault, fetched at request time, never persisted alongside
    -- application data. Kept here only so the local prototype has one
    -- consistent source of truth to migrate away from later.
);

-- ---------------------------------------------------------------- Payments
CREATE TABLE invoices (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    room_id       TEXT,
    category      TEXT NOT NULL CHECK (category IN ('room_charge','utility','iptv','internet_package','maintenance')),
    amount        NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    currency      TEXT NOT NULL DEFAULT 'KES',
    description   TEXT,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','void')),
    created_by    TEXT NOT NULL REFERENCES users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_invoices_property ON invoices(property_id, created_at DESC);

CREATE TABLE payment_attempts (
    id                  TEXT PRIMARY KEY,
    invoice_id          TEXT NOT NULL REFERENCES invoices(id),
    provider            TEXT NOT NULL CHECK (provider IN ('mpesa','airtel_money')),
    phone_last4         TEXT NOT NULL,
    provider_reference  TEXT UNIQUE,               -- NULL until webhook settles it
    status              TEXT NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated','pending','success','failed','timeout')),
    initiated_by        TEXT NOT NULL,              -- user id or 'guest_self_service'
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_payment_attempts_invoice ON payment_attempts(invoice_id);

CREATE TABLE payment_webhook_log (
    id                 TEXT PRIMARY KEY,
    provider           TEXT NOT NULL,
    raw_payload_hash   TEXT NOT NULL,
    invoice_id         TEXT,
    processed          BOOLEAN NOT NULL DEFAULT false,
    received_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Network
CREATE TABLE isp_links (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    provider      TEXT NOT NULL CHECK (provider IN ('safaricom','airtel','faiba','starlink','liquid')),
    label         TEXT NOT NULL,
    is_primary    BOOLEAN NOT NULL DEFAULT false,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Candidate TimescaleDB hypertable: SELECT create_hypertable('isp_readings','timestamp');
CREATE TABLE isp_readings (
    id                    BIGSERIAL PRIMARY KEY,
    isp_link_id           TEXT NOT NULL REFERENCES isp_links(id),
    timestamp             TIMESTAMPTZ NOT NULL DEFAULT now(),
    latency_ms            INTEGER NOT NULL,
    packet_loss_pct       NUMERIC(5,2) NOT NULL,
    throughput_down_mbps  NUMERIC(6,1),
    throughput_up_mbps    NUMERIC(6,1),
    status                TEXT NOT NULL CHECK (status IN ('healthy','degraded','down'))
);
CREATE INDEX idx_isp_readings_link_time ON isp_readings(isp_link_id, timestamp DESC);

CREATE TABLE failover_events (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    from_link_id   TEXT REFERENCES isp_links(id),
    to_link_id     TEXT NOT NULL REFERENCES isp_links(id),
    trigger        TEXT NOT NULL CHECK (trigger IN ('auto','manual')),
    triggered_by   TEXT NOT NULL,                  -- user id or 'system'
    reason         TEXT,
    timestamp      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Audit
-- Central trail per the security master prompt — every sensitive action,
-- one table, never per-service, so a manager can see everything in order.
CREATE TABLE audit_log (
    id          TEXT PRIMARY KEY,
    actor_id    TEXT NOT NULL,
    action      TEXT NOT NULL,
    details     JSONB,
    timestamp   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_log_time ON audit_log(timestamp DESC);
