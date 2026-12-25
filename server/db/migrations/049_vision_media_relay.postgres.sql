-- CCTV and TV, next parts: one on-site relay per property (MediaMTX on the property's own box) for live camera video,
-- recordings and playback, events from the box, and live TV channels. See the SQLite file for the notes.

CREATE TABLE IF NOT EXISTS site_relays (
    property_id    TEXT PRIMARY KEY REFERENCES properties(id),
    url_sealed     TEXT NOT NULL,
    token_sealed   TEXT,
    host           TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
    last_check_at  TIMESTAMPTZ,
    last_error     TEXT NOT NULL DEFAULT '',
    disk_pct       INTEGER,
    reported_at    TIMESTAMPTZ,
    updated_at     TIMESTAMPTZ NOT NULL,
    updated_by     TEXT
);
ALTER TABLE site_relays ENABLE ROW LEVEL SECURITY; ALTER TABLE site_relays FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant ON site_relays;
CREATE POLICY tenant ON site_relays USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

ALTER TABLE cameras ADD COLUMN IF NOT EXISTS stream_path TEXT NOT NULL DEFAULT '';
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS recording_ok_at TIMESTAMPTZ;
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS health_ticket_id TEXT;

ALTER TABLE camera_events DROP CONSTRAINT IF EXISTS camera_events_kind_check;
ALTER TABLE camera_events ADD CONSTRAINT camera_events_kind_check CHECK (kind IN ('motion','person','vehicle','after_hours','offline','online','snapshot','line','tamper','storage','recording_stopped'));
ALTER TABLE camera_events ADD COLUMN IF NOT EXISTS clip_start TIMESTAMPTZ;
ALTER TABLE camera_events ADD COLUMN IF NOT EXISTS clip_secs INTEGER;
ALTER TABLE camera_events ADD COLUMN IF NOT EXISTS source_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS camera_events_source_ref ON camera_events(property_id, source_ref) WHERE source_ref IS NOT NULL;

ALTER TABLE camera_views ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'live';
ALTER TABLE camera_views ADD COLUMN IF NOT EXISTS at_time TIMESTAMPTZ;

ALTER TABLE tv_channels ADD COLUMN IF NOT EXISTS live_path TEXT NOT NULL DEFAULT '';
ALTER TABLE media_settings ADD COLUMN IF NOT EXISTS greet_by_name INTEGER NOT NULL DEFAULT 1;
