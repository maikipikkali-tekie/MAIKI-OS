CREATE TABLE room_key_tasks (
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id),
  room_id TEXT NOT NULL REFERENCES rooms(id), stay_id TEXT NOT NULL REFERENCES room_stays(id),
  physical_room TEXT NOT NULL, operation TEXT NOT NULL CHECK(operation IN ('issue','revoke')),
  created_at TEXT NOT NULL, completed_at TEXT, completed_by TEXT, cancelled_at TEXT
);
CREATE INDEX key_queue ON room_key_tasks(property_id,completed_at,cancelled_at);
CREATE TRIGGER rls_room_keys_ins BEFORE INSERT ON room_key_tasks WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_room_keys_upd BEFORE UPDATE ON room_key_tasks WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_room_keys_del BEFORE DELETE ON room_key_tasks WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
