-- The in-app inbox behind the bell (see 019_inbox.sqlite.sql).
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
    created_at   TIMESTAMPTZ NOT NULL,
    read_at      TIMESTAMPTZ
);
CREATE INDEX idx_inbox_user ON inbox(user_id, read_at, created_at);
CREATE UNIQUE INDEX idx_inbox_dedupe ON inbox(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
ALTER TABLE inbox ENABLE ROW LEVEL SECURITY; ALTER TABLE inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON inbox USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
