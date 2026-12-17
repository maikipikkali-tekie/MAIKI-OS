-- Maiki Vision: the property's CCTV. Cameras (never in guest rooms), their health, what they saw (motion, people,
-- vehicles, people after hours), saved snapshots, and a log of who watched which camera. Camera addresses and
-- passwords are stored encrypted. Every row belongs to a property and obeys row-level security like the rest.
CREATE TABLE vision_settings (
    property_id         TEXT PRIMARY KEY REFERENCES properties(id),
    after_from          TEXT NOT NULL DEFAULT '22:00',
    after_to            TEXT NOT NULL DEFAULT '06:00',
    offline_ticket_min  INTEGER NOT NULL DEFAULT 10 CHECK (offline_ticket_min BETWEEN 1 AND 1440),
    keep_events_days    INTEGER NOT NULL DEFAULT 30 CHECK (keep_events_days BETWEEN 1 AND 365),
    updated_at          TIMESTAMPTZ NOT NULL,
    updated_by          TEXT
);
CREATE TABLE cameras (
    id                TEXT PRIMARY KEY,
    property_id       TEXT NOT NULL REFERENCES properties(id),
    name              TEXT NOT NULL,
    zone              TEXT NOT NULL CHECK (zone IN ('entrance','reception','lobby','corridor','stairs','lift','parking','gate','perimeter','pool','restaurant','bar','gym','kitchen','store','back_office','server_room','other')),
    kind              TEXT NOT NULL DEFAULT 'dome' CHECK (kind IN ('bullet','dome','ptz','turret','fisheye','doorbell')),
    source            TEXT NOT NULL CHECK (source IN ('simulated','snapshot')),
    url_sealed        TEXT,
    auth              TEXT NOT NULL DEFAULT 'none' CHECK (auth IN ('none','basic','digest')),
    user_sealed       TEXT,
    pass_sealed       TEXT,
    host              TEXT NOT NULL DEFAULT '',
    make              TEXT NOT NULL DEFAULT '',
    model             TEXT NOT NULL DEFAULT '',
    resolution        TEXT NOT NULL DEFAULT '',
    recording         TEXT NOT NULL DEFAULT 'motion' CHECK (recording IN ('continuous','motion','off')),
    retention_days    INTEGER NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 1 AND 365),
    watch_after_hours INTEGER NOT NULL DEFAULT 0,
    status            TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
    last_frame_at     TIMESTAMPTZ,
    last_error        TEXT NOT NULL DEFAULT '',
    offline_since     TIMESTAMPTZ,
    position          INTEGER NOT NULL DEFAULT 0,
    created_at        TIMESTAMPTZ NOT NULL,
    created_by        TEXT,
    updated_at        TIMESTAMPTZ,
    removed_at        TIMESTAMPTZ
);
CREATE TABLE camera_events (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    camera_id     TEXT NOT NULL REFERENCES cameras(id),
    kind          TEXT NOT NULL CHECK (kind IN ('motion','person','vehicle','after_hours','offline','online','snapshot')),
    severity      TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
    at            TIMESTAMPTZ NOT NULL,
    detail        TEXT NOT NULL DEFAULT '',
    frame_key     TEXT,
    frame_sha     TEXT,
    by_user       TEXT,
    ack_at        TIMESTAMPTZ,
    ack_by        TEXT,
    ticket_id     TEXT
);
CREATE TABLE camera_views (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    camera_id     TEXT NOT NULL REFERENCES cameras(id),
    user_id       TEXT NOT NULL,
    at            TIMESTAMPTZ NOT NULL,
    ip            TEXT
);
CREATE INDEX idx_cameras_property ON cameras(property_id, position);
CREATE INDEX idx_camera_events_property ON camera_events(property_id, at);
CREATE INDEX idx_camera_events_camera ON camera_events(camera_id, at);
CREATE INDEX idx_camera_views_property ON camera_views(property_id, at);
ALTER TABLE vision_settings ENABLE ROW LEVEL SECURITY; ALTER TABLE vision_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON vision_settings USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE cameras ENABLE ROW LEVEL SECURITY; ALTER TABLE cameras FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON cameras USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE camera_events ENABLE ROW LEVEL SECURITY; ALTER TABLE camera_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON camera_events USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE camera_views ENABLE ROW LEVEL SECURITY; ALTER TABLE camera_views FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON camera_views USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
