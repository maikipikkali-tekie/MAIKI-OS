-- Rooms and facilities: types, amenities, devices, facilities, and ticket links.
CREATE TABLE room_types (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    name          TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    beds          TEXT NOT NULL,
    max_guests    INTEGER NOT NULL CHECK (max_guests BETWEEN 1 AND 12),
    size_sqm      INTEGER NOT NULL CHECK (size_sqm > 0),
    nightly_rate_kes INTEGER NOT NULL CHECK (nightly_rate_kes >= 0),
    UNIQUE (property_id, name)
);

ALTER TABLE rooms ADD COLUMN room_type_id TEXT REFERENCES room_types(id);

CREATE TABLE room_amenities (
    room_id  TEXT NOT NULL REFERENCES rooms(id),
    code     TEXT NOT NULL CHECK (code IN ('wifi','tv','hot_water','kettle','work_desk','smart_lock','safe','minibar','iron','balcony','bathtub','coffee_machine','sofa_bed','ceiling_fan')),
    PRIMARY KEY (room_id, code)
);

CREATE TABLE room_devices (
    id          TEXT PRIMARY KEY,
    room_id     TEXT NOT NULL REFERENCES rooms(id),
    kind        TEXT NOT NULL CHECK (kind IN ('tv','wifi_ap','smart_lock')),
    label       TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('online','offline','low_battery')),
    detail      TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL,
    UNIQUE (room_id, kind)
);

CREATE TABLE facilities (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    name           TEXT NOT NULL,
    kind           TEXT NOT NULL CHECK (kind IN ('reception','restaurant','pool','gym','parking','laundry','conference','generator','solar','other')),
    location       TEXT NOT NULL DEFAULT '',
    opens          TEXT NOT NULL CHECK (opens GLOB '[0-2][0-9]:[0-5][0-9]'),
    closes         TEXT NOT NULL CHECK (closes GLOB '[0-2][0-9]:[0-5][0-9]'),
    capacity       INTEGER CHECK (capacity IS NULL OR capacity > 0),
    status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','limited','closed','maintenance')),
    note           TEXT NOT NULL DEFAULT '',
    guest_facing   INTEGER NOT NULL DEFAULT 1 CHECK (guest_facing IN (0,1)),
    UNIQUE (property_id, name)
);
CREATE INDEX idx_facilities_property ON facilities(property_id);

ALTER TABLE tickets ADD COLUMN facility_id TEXT REFERENCES facilities(id);
CREATE INDEX idx_tickets_room ON tickets(room_id, status);
CREATE INDEX idx_tickets_facility ON tickets(facility_id, status);
