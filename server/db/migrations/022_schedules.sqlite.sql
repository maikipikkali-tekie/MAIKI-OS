-- Routine maintenance: jobs that come round on their own (service the generator every 90 days, clean the AC
-- filters in room 204 every 30). When one falls due the server raises a normal ticket for it. Property rows: RLS.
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
    next_due        TEXT NOT NULL,
    active          INTEGER NOT NULL DEFAULT 1,
    last_run_at     TEXT,
    last_ticket_id  TEXT,
    created_by      TEXT REFERENCES users(id),
    created_at      TEXT NOT NULL,
    removed_at      TEXT
);
CREATE INDEX idx_schedules_due ON maintenance_schedules(active, next_due);
CREATE INDEX idx_schedules_property ON maintenance_schedules(property_id);
CREATE TRIGGER rls_maintenance_schedules_ins BEFORE INSERT ON maintenance_schedules WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_maintenance_schedules_upd BEFORE UPDATE ON maintenance_schedules WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_maintenance_schedules_del BEFORE DELETE ON maintenance_schedules WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
