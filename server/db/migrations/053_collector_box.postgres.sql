-- Which box is sending a property's network reports. Each collector sends an id worked out from its own machine;
-- a second box reporting with the same password while the first is still reporting means the password was copied
-- (a security alert, and the newcomer is refused). Also an index so old internet readings can be pruned quickly.
ALTER TABLE net_collectors ADD COLUMN box_id TEXT NOT NULL DEFAULT '';
ALTER TABLE net_collectors ADD COLUMN box_ip TEXT NOT NULL DEFAULT '';
ALTER TABLE net_collectors ADD COLUMN box_seen_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_isp_readings_time ON isp_readings(timestamp);
