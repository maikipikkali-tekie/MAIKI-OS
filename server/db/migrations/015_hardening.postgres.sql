-- Session revocation: every token carries the account's token_version; bumping it signs the account out everywhere.
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;

-- The last passwords of each account, so a password change cannot go back to a recent one.
CREATE TABLE password_history (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id),
    password_hash TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_password_history_user ON password_history(user_id, created_at);

-- Tamper-evident audit trail: each row carries a sequence number and a hash over the previous row's hash
-- and its own fields. Rows from before this migration have no hash and are reported as "not chained".
ALTER TABLE audit_log ADD COLUMN seq INTEGER;
ALTER TABLE audit_log ADD COLUMN prev_hash TEXT;
ALTER TABLE audit_log ADD COLUMN row_hash TEXT;
CREATE UNIQUE INDEX idx_audit_log_seq ON audit_log(seq);
