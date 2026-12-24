-- Emailed sign-in codes, the backup for a lost phone (routes/auth.js, routes/me.js, lib/mailer.js).
-- users.email holds only an address its owner has confirmed with a code; until then it waits in email_codes.
-- A code is kept as a hash, works once, for 10 minutes, and dies after 5 wrong tries.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
CREATE UNIQUE INDEX users_email ON users(lower(email));
CREATE TABLE email_codes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify','signin')),
  email      TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);
CREATE INDEX email_codes_user ON email_codes(user_id, purpose, created_at);
CREATE INDEX email_codes_age ON email_codes(created_at);
