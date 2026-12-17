-- Guest page extras (see 021_guest_extras.sqlite.sql).
ALTER TABLE properties ADD COLUMN wifi_name TEXT;
ALTER TABLE properties ADD COLUMN wifi_password TEXT;
ALTER TABLE tickets ADD COLUMN guest_rating INTEGER CHECK (guest_rating IS NULL OR guest_rating BETWEEN 1 AND 5);
ALTER TABLE tickets ADD COLUMN guest_comment TEXT;
ALTER TABLE tickets ADD COLUMN rated_at TIMESTAMPTZ;
CREATE TABLE guest_requests (
    id           TEXT PRIMARY KEY,
    property_id  TEXT NOT NULL REFERENCES properties(id),
    room_id      TEXT NOT NULL REFERENCES rooms(id),
    kind         TEXT NOT NULL CHECK (kind IN ('towels','cleaning','toiletries','water')),
    note         TEXT NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL,
    done_at      TIMESTAMPTZ,
    done_by      TEXT REFERENCES users(id)
);
CREATE INDEX idx_guest_requests_open ON guest_requests(property_id, done_at, created_at);
CREATE INDEX idx_guest_requests_room ON guest_requests(room_id, created_at);
ALTER TABLE guest_requests ENABLE ROW LEVEL SECURITY; ALTER TABLE guest_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON guest_requests USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
