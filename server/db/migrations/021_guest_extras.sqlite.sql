-- Guest page extras: the property's guest Wi-Fi card, a rating for each fix, and housekeeping requests
-- (towels, a room clean…) a guest sends from their phone. Requests are property rows and obey RLS.
ALTER TABLE properties ADD COLUMN wifi_name TEXT;
ALTER TABLE properties ADD COLUMN wifi_password TEXT;
ALTER TABLE tickets ADD COLUMN guest_rating INTEGER CHECK (guest_rating IS NULL OR guest_rating BETWEEN 1 AND 5);
ALTER TABLE tickets ADD COLUMN guest_comment TEXT;
ALTER TABLE tickets ADD COLUMN rated_at TEXT;
CREATE TABLE guest_requests (
    id           TEXT PRIMARY KEY,
    property_id  TEXT NOT NULL REFERENCES properties(id),
    room_id      TEXT NOT NULL REFERENCES rooms(id),
    kind         TEXT NOT NULL CHECK (kind IN ('towels','cleaning','toiletries','water')),
    note         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    done_at      TEXT,
    done_by      TEXT REFERENCES users(id)
);
CREATE INDEX idx_guest_requests_open ON guest_requests(property_id, done_at, created_at);
CREATE INDEX idx_guest_requests_room ON guest_requests(room_id, created_at);
CREATE TRIGGER rls_guest_requests_ins BEFORE INSERT ON guest_requests WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_guest_requests_upd BEFORE UPDATE ON guest_requests WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_guest_requests_del BEFORE DELETE ON guest_requests WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
