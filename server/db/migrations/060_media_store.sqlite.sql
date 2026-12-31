-- The media server: a second box on the property's network that keeps the films, uploads and camera recordings, so
-- a full media disk can never stop the app or the database. One per property. Its address and password are sealed
-- with the master key. Without a row, media stays on the app server as before.
CREATE TABLE media_stores (
    property_id    TEXT PRIMARY KEY REFERENCES properties(id),
    url_sealed     TEXT NOT NULL,
    secret_sealed  TEXT,
    host           TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
    last_check_at  TEXT,
    last_error     TEXT NOT NULL DEFAULT '',
    free_bytes     INTEGER,
    total_bytes    INTEGER,
    alerted_at     TEXT,
    updated_at     TEXT NOT NULL,
    updated_by     TEXT
);
CREATE TRIGGER rls_media_stores_ins BEFORE INSERT ON media_stores WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_media_stores_upd BEFORE UPDATE ON media_stores WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_media_stores_del BEFORE DELETE ON media_stores WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

-- Where each item's file is: 'local' (the app server, as before) or 'store' (the property's media server).
ALTER TABLE media_items ADD COLUMN stored_on TEXT NOT NULL DEFAULT 'local';
