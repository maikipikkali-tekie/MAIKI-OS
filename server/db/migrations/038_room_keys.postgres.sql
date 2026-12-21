CREATE TABLE room_key_tasks (
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id),
  room_id TEXT NOT NULL REFERENCES rooms(id), stay_id TEXT NOT NULL REFERENCES room_stays(id),
  physical_room TEXT NOT NULL, operation TEXT NOT NULL CHECK(operation IN ('issue','revoke')),
  created_at TIMESTAMPTZ NOT NULL, completed_at TIMESTAMPTZ, completed_by TEXT, cancelled_at TIMESTAMPTZ
);
CREATE INDEX key_queue ON room_key_tasks(property_id,completed_at,cancelled_at);
ALTER TABLE room_key_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_key_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON room_key_tasks USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
