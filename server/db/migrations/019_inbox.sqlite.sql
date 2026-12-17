-- The in-app inbox behind the bell: one row per person per thing that needs them (a new job, an escalation,
-- a fix to confirm, a room ready). Written whatever their SMS / WhatsApp setting. Property rows obey RLS;
-- rows with no property (whole-system security alerts for the super admin) are visible to their owner only.
CREATE TABLE inbox (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id),
    property_id  TEXT REFERENCES properties(id),
    kind         TEXT NOT NULL,
    title        TEXT NOT NULL,
    body         TEXT NOT NULL DEFAULT '',
    link         TEXT,
    ticket_id    TEXT,
    dedupe_key   TEXT,
    created_at   TEXT NOT NULL,
    read_at      TEXT
);
CREATE INDEX idx_inbox_user ON inbox(user_id, read_at, created_at);
CREATE UNIQUE INDEX idx_inbox_dedupe ON inbox(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE TRIGGER rls_inbox_ins BEFORE INSERT ON inbox WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_inbox_upd BEFORE UPDATE ON inbox WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_inbox_del BEFORE DELETE ON inbox WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
