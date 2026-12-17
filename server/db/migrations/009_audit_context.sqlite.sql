-- Audit trail: which machine an action came from, and who the actor was at the time.
-- The name and role are copied in (not joined) so the record stays true if the account is renamed or removed.
ALTER TABLE audit_log ADD COLUMN actor_name TEXT;
ALTER TABLE audit_log ADD COLUMN actor_role TEXT;
ALTER TABLE audit_log ADD COLUMN ip TEXT;          -- caller's network address
ALTER TABLE audit_log ADD COLUMN device TEXT;      -- e.g. "Chrome on Windows (computer)"
ALTER TABLE audit_log ADD COLUMN user_agent TEXT;  -- the raw browser string, for investigations
ALTER TABLE audit_log ADD COLUMN device_id TEXT;   -- per-browser ID sent by the web apps
CREATE INDEX idx_audit_log_actor ON audit_log(actor_id, timestamp);
CREATE INDEX idx_audit_log_action ON audit_log(action, timestamp);
