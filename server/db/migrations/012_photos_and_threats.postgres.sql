-- Photos on tickets (WhatsApp-style confirmation pictures). Stored as base64 text so both drivers
-- handle them the same; the client shrinks pictures to ~1600px JPEG and strips EXIF/GPS first.
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  uploaded_by TEXT,
  guest INTEGER NOT NULL DEFAULT 0,
  internal INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  sha256 TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_ticket ON attachments(ticket_id);

-- Threat detection: what the detectors saw, mapped to MITRE ATT&CK.
CREATE TABLE IF NOT EXISTS security_alerts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL,
  tactic TEXT NOT NULL,
  technique TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  actor_id TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  first_seen TIMESTAMPTZ NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  handled_by TEXT,
  handled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_security_alerts_seen ON security_alerts(last_seen);
CREATE INDEX IF NOT EXISTS idx_security_alerts_ip ON security_alerts(ip);

-- Addresses refused at the door (automatic for attacks, or by an admin).
CREATE TABLE IF NOT EXISTS blocked_ips (
  ip TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  blocked_by TEXT,
  auto INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ
);
