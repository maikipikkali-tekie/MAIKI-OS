-- The media server: a second box on the property's network that keeps the films, uploads and camera recordings, so
-- a full media disk can never stop the app or the database. One per property. Its address and password are sealed
-- with the master key. Without a row, media stays on the app server as before.
CREATE TABLE IF NOT EXISTS media_stores (
    property_id    TEXT PRIMARY KEY REFERENCES properties(id),
    url_sealed     TEXT NOT NULL,
    secret_sealed  TEXT,
    host           TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
    last_check_at  TIMESTAMPTZ,
    last_error     TEXT NOT NULL DEFAULT '',
    free_bytes     BIGINT,
    total_bytes    BIGINT,
    alerted_at     TIMESTAMPTZ,
    updated_at     TIMESTAMPTZ NOT NULL,
    updated_by     TEXT
);
ALTER TABLE media_stores ENABLE ROW LEVEL SECURITY; ALTER TABLE media_stores FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant ON media_stores;
CREATE POLICY tenant ON media_stores USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

-- Where each item's file is: 'local' (the app server, as before) or 'store' (the property's media server).
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS stored_on TEXT NOT NULL DEFAULT 'local';
