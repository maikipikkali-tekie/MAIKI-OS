-- Payment adapters (lib/payments): M-Pesa Daraja and Airtel Money sandboxes next to the simulator, and the daily
-- reconciliation. request_id is the provider's id for the payment prompt (Daraja CheckoutRequestID; for Airtel our
-- own transaction id), which the status query and the callbacks name. Each attempt keeps what the last check said.
ALTER TABLE payment_attempts ADD COLUMN adapter TEXT NOT NULL DEFAULT 'simulator';
ALTER TABLE payment_attempts ADD COLUMN request_id TEXT;
ALTER TABLE payment_attempts ADD COLUMN amount NUMERIC(12,2);
ALTER TABLE payment_attempts ADD COLUMN checks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payment_attempts ADD COLUMN checked_at TEXT;
ALTER TABLE payment_attempts ADD COLUMN result_code TEXT;
ALTER TABLE payment_attempts ADD COLUMN result_desc TEXT;
CREATE UNIQUE INDEX payment_attempts_request ON payment_attempts(provider, request_id);
CREATE INDEX payment_attempts_open ON payment_attempts(status, created_at);
CREATE TABLE payment_reconciliations (
  id          TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(id),
  day         TEXT NOT NULL,
  ran_at      TEXT NOT NULL,
  checked     INTEGER NOT NULL,
  settled     INTEGER NOT NULL,
  issues      INTEGER NOT NULL,
  details     TEXT NOT NULL,
  ran_by      TEXT NOT NULL
);
CREATE INDEX payment_reconciliations_recent ON payment_reconciliations(property_id, ran_at);
CREATE TRIGGER rls_payment_reconciliations_ins BEFORE INSERT ON payment_reconciliations WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_payment_reconciliations_upd BEFORE UPDATE ON payment_reconciliations WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_payment_reconciliations_del BEFORE DELETE ON payment_reconciliations WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
