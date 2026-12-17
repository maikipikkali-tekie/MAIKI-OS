-- Real sign-in: password hashes, lockout, TOTP multi-factor, recovery codes.
ALTER TABLE users ADD COLUMN password_hash TEXT;
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN failed_logins INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until TEXT;
ALTER TABLE users ADD COLUMN phone TEXT;            -- E.164, used only for job alerts

CREATE TABLE user_mfa (
    user_id        TEXT PRIMARY KEY REFERENCES users(id),
    secret_enc     TEXT NOT NULL,                    -- AES-256-GCM, never stored in clear
    confirmed      INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0,1)),
    last_used_step INTEGER NOT NULL DEFAULT 0,       -- blocks re-use of the same 30s code
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE mfa_recovery_codes (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id),
    code_hash  TEXT NOT NULL,
    used_at    TEXT
);
CREATE INDEX idx_recovery_user ON mfa_recovery_codes(user_id);
