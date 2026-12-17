-- Maiki Media: the property's own TV. Films, shows, adverts and pictures (from a folder on the property's server or
-- uploaded in the portal), channels with a looping playlist and fixed-time programmes, advert campaigns, the screens
-- (room TVs, lobby and restaurant monitors) that play them, ticker lines and full-screen announcements, and advert plays.
-- Every row belongs to a property and obeys row-level security like the rest.
CREATE TABLE media_settings (
    property_id     TEXT PRIMARY KEY REFERENCES properties(id),
    folder          TEXT NOT NULL DEFAULT '',
    ad_every_min    INTEGER NOT NULL DEFAULT 15 CHECK (ad_every_min BETWEEN 5 AND 120),
    ads_per_break   INTEGER NOT NULL DEFAULT 2 CHECK (ads_per_break BETWEEN 1 AND 6),
    welcome_title   TEXT NOT NULL DEFAULT '',
    welcome_text    TEXT NOT NULL DEFAULT '',
    wifi_on_tv      INTEGER NOT NULL DEFAULT 1,
    last_scan_at    TIMESTAMPTZ,
    last_scan_note  TEXT NOT NULL DEFAULT '',
    updated_at      TIMESTAMPTZ NOT NULL,
    updated_by      TEXT
);
CREATE TABLE media_items (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    source        TEXT NOT NULL CHECK (source IN ('folder','upload')),
    kind          TEXT NOT NULL CHECK (kind IN ('film','episode','video','advert','image')),
    title         TEXT NOT NULL,
    series        TEXT NOT NULL DEFAULT '',
    season        INTEGER,
    episode       INTEGER,
    year          INTEGER,
    genre         TEXT NOT NULL DEFAULT '',
    rating        TEXT NOT NULL DEFAULT 'all' CHECK (rating IN ('all','pg','16','18')),
    description   TEXT NOT NULL DEFAULT '',
    file_ref      TEXT NOT NULL,
    mime          TEXT NOT NULL,
    size_bytes    BIGINT NOT NULL DEFAULT 0,
    duration_s    NUMERIC,
    playable      INTEGER NOT NULL DEFAULT 1,
    sha256        TEXT,
    missing       INTEGER NOT NULL DEFAULT 0,
    added_at      TIMESTAMPTZ NOT NULL,
    added_by      TEXT,
    updated_at    TIMESTAMPTZ,
    removed_at    TIMESTAMPTZ,
    UNIQUE (property_id, source, file_ref)
);
CREATE TABLE tv_channels (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    number        INTEGER NOT NULL CHECK (number BETWEEN 1 AND 999),
    name          TEXT NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'tv' CHECK (kind IN ('tv','signage')),
    description   TEXT NOT NULL DEFAULT '',
    ads           INTEGER NOT NULL DEFAULT 1,
    image_secs    INTEGER NOT NULL DEFAULT 10 CHECK (image_secs BETWEEN 3 AND 120),
    created_at    TIMESTAMPTZ NOT NULL,
    updated_at    TIMESTAMPTZ,
    removed_at    TIMESTAMPTZ
);
CREATE TABLE tv_channel_items (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    channel_id    TEXT NOT NULL REFERENCES tv_channels(id),
    media_id      TEXT NOT NULL REFERENCES media_items(id),
    position      INTEGER NOT NULL,
    secs          INTEGER CHECK (secs IS NULL OR secs BETWEEN 3 AND 600)
);
CREATE TABLE tv_slots (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    channel_id    TEXT NOT NULL REFERENCES tv_channels(id),
    media_id      TEXT NOT NULL REFERENCES media_items(id),
    days          TEXT NOT NULL DEFAULT '1234567',
    start_min     INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
    from_date     TEXT,
    to_date       TEXT,
    created_at    TIMESTAMPTZ NOT NULL,
    created_by    TEXT,
    removed_at    TIMESTAMPTZ
);
CREATE TABLE ad_campaigns (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    name          TEXT NOT NULL,
    media_id      TEXT NOT NULL REFERENCES media_items(id),
    channel_ids   TEXT NOT NULL DEFAULT '[]',
    starts_on     TEXT NOT NULL,
    ends_on       TEXT,
    weight        INTEGER NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 10),
    active        INTEGER NOT NULL DEFAULT 1,
    created_at    TIMESTAMPTZ NOT NULL,
    created_by    TEXT,
    updated_at    TIMESTAMPTZ,
    removed_at    TIMESTAMPTZ
);
CREATE TABLE tv_screens (
    id               TEXT PRIMARY KEY,
    property_id      TEXT NOT NULL REFERENCES properties(id),
    name             TEXT NOT NULL,
    place            TEXT NOT NULL CHECK (place IN ('room','lobby','reception','restaurant','bar','gym','pool','conference','corridor','office','other')),
    room_id          TEXT REFERENCES rooms(id),
    channel_id       TEXT REFERENCES tv_channels(id),
    guest_can_switch INTEGER NOT NULL DEFAULT 1,
    token_hash       TEXT NOT NULL UNIQUE,
    paired_at        TIMESTAMPTZ NOT NULL,
    paired_by        TEXT,
    last_seen_at     TIMESTAMPTZ,
    last_ip          TEXT,
    now_playing      TEXT NOT NULL DEFAULT '',
    user_agent       TEXT NOT NULL DEFAULT '',
    removed_at       TIMESTAMPTZ
);
CREATE TABLE tv_messages (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    kind          TEXT NOT NULL CHECK (kind IN ('ticker','announcement')),
    text          TEXT NOT NULL,
    places        TEXT NOT NULL DEFAULT '[]',
    screen_ids    TEXT NOT NULL DEFAULT '[]',
    starts_at     TIMESTAMPTZ NOT NULL,
    ends_at       TIMESTAMPTZ NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL,
    created_by    TEXT,
    removed_at    TIMESTAMPTZ
);
CREATE TABLE ad_plays (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    campaign_id   TEXT NOT NULL REFERENCES ad_campaigns(id),
    screen_id     TEXT NOT NULL REFERENCES tv_screens(id),
    at            TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_media_items_property ON media_items(property_id, kind);
CREATE INDEX idx_tv_channels_property ON tv_channels(property_id);
CREATE INDEX idx_tv_channel_items_channel ON tv_channel_items(channel_id, position);
CREATE INDEX idx_tv_slots_channel ON tv_slots(channel_id);
CREATE INDEX idx_ad_campaigns_property ON ad_campaigns(property_id);
CREATE INDEX idx_tv_screens_property ON tv_screens(property_id);
CREATE INDEX idx_tv_messages_property ON tv_messages(property_id, ends_at);
CREATE INDEX idx_ad_plays_property ON ad_plays(property_id, at);
ALTER TABLE media_settings ENABLE ROW LEVEL SECURITY; ALTER TABLE media_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON media_settings USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE media_items ENABLE ROW LEVEL SECURITY; ALTER TABLE media_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON media_items USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE tv_channels ENABLE ROW LEVEL SECURITY; ALTER TABLE tv_channels FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tv_channels USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE tv_channel_items ENABLE ROW LEVEL SECURITY; ALTER TABLE tv_channel_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tv_channel_items USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE tv_slots ENABLE ROW LEVEL SECURITY; ALTER TABLE tv_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tv_slots USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE ad_campaigns ENABLE ROW LEVEL SECURITY; ALTER TABLE ad_campaigns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON ad_campaigns USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE tv_screens ENABLE ROW LEVEL SECURITY; ALTER TABLE tv_screens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tv_screens USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE tv_messages ENABLE ROW LEVEL SECURITY; ALTER TABLE tv_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tv_messages USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE ad_plays ENABLE ROW LEVEL SECURITY; ALTER TABLE ad_plays FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON ad_plays USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
