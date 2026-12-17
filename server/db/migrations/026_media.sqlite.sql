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
    last_scan_at    TEXT,
    last_scan_note  TEXT NOT NULL DEFAULT '',
    updated_at      TEXT NOT NULL,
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
    size_bytes    INTEGER NOT NULL DEFAULT 0,
    duration_s    NUMERIC,
    playable      INTEGER NOT NULL DEFAULT 1,
    sha256        TEXT,
    missing       INTEGER NOT NULL DEFAULT 0,
    added_at      TEXT NOT NULL,
    added_by      TEXT,
    updated_at    TEXT,
    removed_at    TEXT,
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
    created_at    TEXT NOT NULL,
    updated_at    TEXT,
    removed_at    TEXT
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
    created_at    TEXT NOT NULL,
    created_by    TEXT,
    removed_at    TEXT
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
    created_at    TEXT NOT NULL,
    created_by    TEXT,
    updated_at    TEXT,
    removed_at    TEXT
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
    paired_at        TEXT NOT NULL,
    paired_by        TEXT,
    last_seen_at     TEXT,
    last_ip          TEXT,
    now_playing      TEXT NOT NULL DEFAULT '',
    user_agent       TEXT NOT NULL DEFAULT '',
    removed_at       TEXT
);
CREATE TABLE tv_messages (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    kind          TEXT NOT NULL CHECK (kind IN ('ticker','announcement')),
    text          TEXT NOT NULL,
    places        TEXT NOT NULL DEFAULT '[]',
    screen_ids    TEXT NOT NULL DEFAULT '[]',
    starts_at     TEXT NOT NULL,
    ends_at       TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    created_by    TEXT,
    removed_at    TEXT
);
CREATE TABLE ad_plays (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    campaign_id   TEXT NOT NULL REFERENCES ad_campaigns(id),
    screen_id     TEXT NOT NULL REFERENCES tv_screens(id),
    at            TEXT NOT NULL
);
CREATE INDEX idx_media_items_property ON media_items(property_id, kind);
CREATE INDEX idx_tv_channels_property ON tv_channels(property_id);
CREATE INDEX idx_tv_channel_items_channel ON tv_channel_items(channel_id, position);
CREATE INDEX idx_tv_slots_channel ON tv_slots(channel_id);
CREATE INDEX idx_ad_campaigns_property ON ad_campaigns(property_id);
CREATE INDEX idx_tv_screens_property ON tv_screens(property_id);
CREATE INDEX idx_tv_messages_property ON tv_messages(property_id, ends_at);
CREATE INDEX idx_ad_plays_property ON ad_plays(property_id, at);
CREATE TRIGGER rls_media_settings_ins BEFORE INSERT ON media_settings WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_media_settings_upd BEFORE UPDATE ON media_settings WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_media_settings_del BEFORE DELETE ON media_settings WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_media_items_ins BEFORE INSERT ON media_items WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_media_items_upd BEFORE UPDATE ON media_items WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_media_items_del BEFORE DELETE ON media_items WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_channels_ins BEFORE INSERT ON tv_channels WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_channels_upd BEFORE UPDATE ON tv_channels WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_channels_del BEFORE DELETE ON tv_channels WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_channel_items_ins BEFORE INSERT ON tv_channel_items WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_channel_items_upd BEFORE UPDATE ON tv_channel_items WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_channel_items_del BEFORE DELETE ON tv_channel_items WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_slots_ins BEFORE INSERT ON tv_slots WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_slots_upd BEFORE UPDATE ON tv_slots WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_slots_del BEFORE DELETE ON tv_slots WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_ad_campaigns_ins BEFORE INSERT ON ad_campaigns WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_ad_campaigns_upd BEFORE UPDATE ON ad_campaigns WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_ad_campaigns_del BEFORE DELETE ON ad_campaigns WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_screens_ins BEFORE INSERT ON tv_screens WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_screens_upd BEFORE UPDATE ON tv_screens WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_screens_del BEFORE DELETE ON tv_screens WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_messages_ins BEFORE INSERT ON tv_messages WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_messages_upd BEFORE UPDATE ON tv_messages WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_tv_messages_del BEFORE DELETE ON tv_messages WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_ad_plays_ins BEFORE INSERT ON ad_plays WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_ad_plays_upd BEFORE UPDATE ON ad_plays WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_ad_plays_del BEFORE DELETE ON ad_plays WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
