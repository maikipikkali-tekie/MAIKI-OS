ALTER TABLE ticket_events DROP CONSTRAINT IF EXISTS ticket_events_type_check;
ALTER TABLE ticket_events ADD CONSTRAINT ticket_events_type_check CHECK (type IN ('created','assigned','status_change','escalated','comment','internal_note','sla_warning','sla_breach','reopened','auto_closed','priority_change'));

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS guest_ref TEXT;
CREATE INDEX idx_tickets_guest ON tickets(guest_ref, status);
CREATE TABLE room_access_codes (
    id          TEXT PRIMARY KEY,
    room_id     TEXT NOT NULL REFERENCES rooms(id),
    code_hash   TEXT NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_by  TEXT NOT NULL REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL,
    revoked_at  TIMESTAMPTZ
);
CREATE INDEX idx_room_codes ON room_access_codes(room_id, revoked_at);
