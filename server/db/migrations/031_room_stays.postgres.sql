CREATE TABLE room_stays (
  id TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  resident TEXT,
  guests INTEGER NOT NULL DEFAULT 1 CHECK(guests > 0),
  status TEXT NOT NULL CHECK(status IN ('confirmed','waiting','in_house','departed','cancelled','no_show')),
  arrival_at TIMESTAMPTZ,
  departure_at TIMESTAMPTZ,
  checked_in_at TIMESTAMPTZ,
  checked_out_at TIMESTAMPTZ,
  waiting_at TIMESTAMPTZ,
  rate_kes INTEGER,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL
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
UPDATE room_access_codes SET revoked_at = now() WHERE revoked_at IS NULL;
ALTER TABLE room_stays ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_stays FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON room_stays USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
