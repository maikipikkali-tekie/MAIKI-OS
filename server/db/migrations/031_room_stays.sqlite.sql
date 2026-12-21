CREATE TABLE room_stays (
  id TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  resident TEXT,
  guests INTEGER NOT NULL DEFAULT 1 CHECK(guests > 0),
  status TEXT NOT NULL CHECK(status IN ('confirmed','waiting','in_house','departed','cancelled','no_show')),
  arrival_at TEXT,
  departure_at TEXT,
  checked_in_at TEXT,
  checked_out_at TEXT,
  waiting_at TEXT,
  rate_kes INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX stays_schedule ON room_stays(property_id,room_id,status,arrival_at);
CREATE UNIQUE INDEX stays_one_active ON room_stays(room_id) WHERE status='in_house';
ALTER TABLE guest_requests ADD COLUMN stay_id TEXT;
ALTER TABLE room_access_codes ADD COLUMN stay_id TEXT;
ALTER TABLE rooms ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN stay_id TEXT;

-- Preserve unknown dates. Do not attribute earlier guests' requests to the current resident.
INSERT INTO room_stays(id,property_id,room_id,status,checked_in_at,departure_at,created_at)
 SELECT 'legacy_' || id, property_id,id,'in_house',status_changed_at,checkout_at,created_at FROM rooms WHERE status='occupied';
INSERT INTO room_stays(id,property_id,room_id,status,arrival_at,created_at)
 SELECT 'arrival_' || id,property_id,id,'confirmed',arrival_at,created_at FROM rooms WHERE arrival_at IS NOT NULL;
UPDATE room_access_codes SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE revoked_at IS NULL;
CREATE TRIGGER rls_stays_ins BEFORE INSERT ON room_stays WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_stays_upd BEFORE UPDATE ON room_stays WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_stays_del BEFORE DELETE ON room_stays WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
