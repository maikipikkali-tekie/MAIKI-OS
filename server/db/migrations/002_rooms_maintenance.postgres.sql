CREATE TABLE rooms (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    number        TEXT NOT NULL,
    floor         INTEGER NOT NULL,
    status        TEXT NOT NULL DEFAULT 'vacant' CHECK (status IN ('vacant','occupied','cleaning','maintenance')),
    checkout_at   TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (property_id, number)
);
CREATE INDEX idx_rooms_property_status ON rooms(property_id, status);

CREATE TABLE maintenance_requests (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    room_id       TEXT NOT NULL REFERENCES rooms(id),
    title         TEXT NOT NULL,
    description   TEXT,
    priority      TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
    status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','assigned','resolved')),
    created_by    TEXT NOT NULL REFERENCES users(id),
    assigned_to   TEXT REFERENCES users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at   TIMESTAMPTZ
);
CREATE INDEX idx_maint_property_status ON maintenance_requests(property_id, status);
