-- 1) Allow a 'priority_change' timeline event (SQLite can't alter a CHECK, so rebuild the table,
--    keeping every row and the append-only triggers).
CREATE TABLE ticket_events_new (
    id          TEXT PRIMARY KEY,
    ticket_id   TEXT NOT NULL REFERENCES tickets(id),
    actor_id    TEXT REFERENCES users(id),
    type        TEXT NOT NULL CHECK (type IN ('created','assigned','status_change','escalated','comment','internal_note','sla_warning','sla_breach','reopened','auto_closed','priority_change')),
    visibility  TEXT NOT NULL CHECK (visibility IN ('public','internal')),
    body        TEXT NOT NULL DEFAULT '',
    meta        TEXT NOT NULL DEFAULT '{}',
    created_at  TEXT NOT NULL
);
INSERT INTO ticket_events_new SELECT id, ticket_id, actor_id, type, visibility, body, meta, created_at FROM ticket_events;
DROP TABLE ticket_events;
ALTER TABLE ticket_events_new RENAME TO ticket_events;
CREATE INDEX idx_ticket_events_ticket ON ticket_events(ticket_id, created_at);
CREATE TRIGGER ticket_events_no_update BEFORE UPDATE ON ticket_events
BEGIN SELECT RAISE(ABORT, 'ticket_events is append-only'); END;
CREATE TRIGGER ticket_events_no_delete BEFORE DELETE ON ticket_events
BEGIN SELECT RAISE(ABORT, 'ticket_events is append-only'); END;

-- 2) Guest self-reporting: who raised it (a room, not a user), and per-stay room access codes.
ALTER TABLE tickets ADD COLUMN guest_ref TEXT;      -- 'guest:<roomId>' when a guest raised it
CREATE INDEX idx_tickets_guest ON tickets(guest_ref, status);
CREATE TABLE room_access_codes (
    id          TEXT PRIMARY KEY,
    room_id     TEXT NOT NULL REFERENCES rooms(id),
    code_hash   TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    created_by  TEXT NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL,
    revoked_at  TEXT
);
CREATE INDEX idx_room_codes ON room_access_codes(room_id, revoked_at);
