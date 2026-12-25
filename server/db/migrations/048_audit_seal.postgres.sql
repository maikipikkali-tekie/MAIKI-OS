-- 048: a keyed seal on every audit row (lib/auditchain.js) and an index for the payment replay check.
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS row_mac TEXT;
CREATE INDEX IF NOT EXISTS payment_webhook_log_hash ON payment_webhook_log(raw_payload_hash);
CREATE INDEX IF NOT EXISTS payment_webhook_log_received ON payment_webhook_log(received_at);
