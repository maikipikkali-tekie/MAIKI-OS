CREATE TABLE room_activity (
  property_id TEXT NOT NULL REFERENCES properties(id),
  room_id TEXT NOT NULL REFERENCES rooms(id), revision INTEGER NOT NULL,
  status TEXT NOT NULL, action TEXT NOT NULL, actor TEXT,
  at TEXT NOT NULL, rate_kes INTEGER, turnover_minutes INTEGER,
  PRIMARY KEY(room_id, revision)
);
CREATE INDEX activity_period ON room_activity(property_id,at);
CREATE INDEX activity_history ON room_activity(property_id,room_id,at);
CREATE INDEX stay_history ON room_stays(property_id,checked_out_at);
CREATE INDEX stays_arrived ON room_stays(property_id,checked_in_at);
ALTER TABLE maintenance_requests ADD COLUMN cost_kes NUMERIC(12,2);
ALTER TABLE maintenance_requests ADD COLUMN cost_at TEXT;
INSERT INTO room_activity(property_id,room_id,revision,status,action,at,rate_kes)
 SELECT r.property_id,r.id,r.revision,r.status,'baseline',strftime('%Y-%m-%dT%H:%M:%fZ','now'),t.nightly_rate_kes
 FROM rooms r LEFT JOIN room_types t ON r.room_type_id=t.id;
CREATE TRIGGER rls_room_activity_ins BEFORE INSERT ON room_activity WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_room_activity_upd BEFORE UPDATE ON room_activity WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_room_activity_del BEFORE DELETE ON room_activity WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
