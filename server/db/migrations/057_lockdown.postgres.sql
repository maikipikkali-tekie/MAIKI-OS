-- Lockdown: during an attack a super admin can pause every sign-in except the super admins' own for a set time (at most
-- a day), and optionally sign everyone else out. One row at most; it ends by itself at until. Not property data.
CREATE TABLE IF NOT EXISTS security_lockdown (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  until TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  set_by TEXT,
  set_at TIMESTAMPTZ NOT NULL
);
