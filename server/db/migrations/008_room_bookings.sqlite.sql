-- Room bookings and state timing.
-- "Booked" is not a new status: it is a vacant (or still-being-cleaned) room with an expected arrival.
-- Adding columns avoids rebuilding the rooms table, which five other tables reference.
ALTER TABLE rooms ADD COLUMN arrival_at TEXT;          -- expected guest arrival (ISO 8601), NULL = no booking
ALTER TABLE rooms ADD COLUMN status_changed_at TEXT;   -- when the status last changed (ISO 8601)
CREATE INDEX idx_rooms_arrival ON rooms(property_id, arrival_at);

-- A housekeeping account for the pilot property (on a brand-new database the seed adds it instead).
INSERT OR IGNORE INTO users (id, role, name, property_id)
SELECT 'u_housekeeping', 'housekeeping', 'Grace (Housekeeping)', 'prop_kilimani'
WHERE EXISTS (SELECT 1 FROM properties WHERE id = 'prop_kilimani');
