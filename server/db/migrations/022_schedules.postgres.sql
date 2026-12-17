-- Routine maintenance (see 022_schedules.sqlite.sql).
CREATE TABLE maintenance_schedules (
    id              TEXT PRIMARY KEY,
    property_id     TEXT NOT NULL REFERENCES properties(id),
    title           TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    category        TEXT NOT NULL CHECK (category IN ('network','power','payments','tv_media','cctv','access','other')),
    priority        TEXT NOT NULL CHECK (priority IN ('P2','P3','P4')),
    room_number     TEXT,
    facility_id     TEXT REFERENCES facilities(id),
    every_days      INTEGER NOT NULL CHECK (every_days BETWEEN 1 AND 366),
    next_due        TIMESTAMPTZ NOT NULL,
    active          INTEGER NOT NULL DEFAULT 1,
    last_run_at     TIMESTAMPTZ,
    last_ticket_id  TEXT,
    created_by      TEXT REFERENCES users(id),
    created_at      TIMESTAMPTZ NOT NULL,
    removed_at      TIMESTAMPTZ
);
CREATE INDEX idx_schedules_due ON maintenance_schedules(active, next_due);
CREATE INDEX idx_schedules_property ON maintenance_schedules(property_id);
ALTER TABLE maintenance_schedules ENABLE ROW LEVEL SECURITY; ALTER TABLE maintenance_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON maintenance_schedules USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
