CREATE TABLE room_activity (
  property_id TEXT NOT NULL REFERENCES properties(id),
  room_id TEXT NOT NULL REFERENCES rooms(id), revision INTEGER NOT NULL,
  status TEXT NOT NULL, action TEXT NOT NULL, actor TEXT,
  at TIMESTAMPTZ NOT NULL, rate_kes INTEGER, turnover_minutes INTEGER,
  PRIMARY KEY(room_id, revision)
);
CREATE INDEX activity_period ON room_activity(property_id,at);
CREATE INDEX activity_history ON room_activity(property_id,room_id,at);
CREATE INDEX stay_history ON room_stays(property_id,checked_out_at);
CREATE INDEX stays_arrived ON room_stays(property_id,checked_in_at);
ALTER TABLE maintenance_requests ADD COLUMN cost_kes NUMERIC(12,2);
ALTER TABLE maintenance_requests ADD COLUMN cost_at TIMESTAMPTZ;
INSERT INTO room_activity(property_id,room_id,revision,status,action,at,rate_kes)
 SELECT r.property_id,r.id,r.revision,r.status,'baseline',now(),t.nightly_rate_kes
 FROM rooms r LEFT JOIN room_types t ON r.room_type_id=t.id;
ALTER TABLE room_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_activity FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON room_activity USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
