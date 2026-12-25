-- CCTV and TV, next parts: one on-site relay per property (MediaMTX on the property's own box) for live camera video,
-- recordings and playback, events from the box, and live TV channels. Cameras with a relay path have live video;
-- channels with a relay path are live TV. Everything stays switched off where MAIKI_MODULES_OFF says so.

CREATE TABLE site_relays (
    property_id    TEXT PRIMARY KEY REFERENCES properties(id),
    url_sealed     TEXT NOT NULL,
    token_sealed   TEXT,
    host           TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
    last_check_at  TEXT,
    last_error     TEXT NOT NULL DEFAULT '',
    disk_pct       INTEGER,
    reported_at    TEXT,
    updated_at     TEXT NOT NULL,
    updated_by     TEXT
);
CREATE TRIGGER rls_site_relays_ins BEFORE INSERT ON site_relays WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_site_relays_upd BEFORE UPDATE ON site_relays WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_site_relays_del BEFORE DELETE ON site_relays WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

-- A real camera's stream on the relay (live video, recordings); empty = still pictures only.
ALTER TABLE cameras ADD COLUMN stream_path TEXT NOT NULL DEFAULT '';
ALTER TABLE cameras ADD COLUMN recording_ok_at TEXT;
ALTER TABLE cameras ADD COLUMN health_ticket_id TEXT;

-- New event kinds from the box: line crossing, tampering, storage and recording problems; and the clip around each event.
-- (SQLite can't alter a CHECK: rebuild the table, keeping every row, its indexes and its write guards.)
CREATE TABLE camera_events_new (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    camera_id     TEXT NOT NULL REFERENCES cameras(id),
    kind          TEXT NOT NULL CHECK (kind IN ('motion','person','vehicle','after_hours','offline','online','snapshot','line','tamper','storage','recording_stopped')),
    severity      TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
    at            TEXT NOT NULL,
    detail        TEXT NOT NULL DEFAULT '',
    frame_key     TEXT,
    frame_sha     TEXT,
    by_user       TEXT,
    ack_at        TEXT,
    ack_by        TEXT,
    ticket_id     TEXT,
    clip_start    TEXT,
    clip_secs     INTEGER,
    source_ref    TEXT
);
INSERT INTO camera_events_new (id, property_id, camera_id, kind, severity, at, detail, frame_key, frame_sha, by_user, ack_at, ack_by, ticket_id)
  SELECT id, property_id, camera_id, kind, severity, at, detail, frame_key, frame_sha, by_user, ack_at, ack_by, ticket_id FROM camera_events;
DROP TABLE camera_events;
ALTER TABLE camera_events_new RENAME TO camera_events;
CREATE INDEX idx_camera_events_property ON camera_events(property_id, at);
CREATE INDEX idx_camera_events_camera ON camera_events(camera_id, at);
CREATE UNIQUE INDEX camera_events_source_ref ON camera_events(property_id, source_ref) WHERE source_ref IS NOT NULL;
CREATE TRIGGER rls_camera_events_ins BEFORE INSERT ON camera_events WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_camera_events_upd BEFORE UPDATE ON camera_events WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_camera_events_del BEFORE DELETE ON camera_events WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

-- What was watched: live, a recording (and which moment), or a clip attached to a ticket.
ALTER TABLE camera_views ADD COLUMN kind TEXT NOT NULL DEFAULT 'live';
ALTER TABLE camera_views ADD COLUMN at_time TEXT;

-- Live TV: a channel with a relay path plays that stream (IPTV) instead of a playlist.
ALTER TABLE tv_channels ADD COLUMN live_path TEXT NOT NULL DEFAULT '';
-- Room TVs greet the guest by first name (on by default; the property can turn it off).
ALTER TABLE media_settings ADD COLUMN greet_by_name INTEGER NOT NULL DEFAULT 1;
