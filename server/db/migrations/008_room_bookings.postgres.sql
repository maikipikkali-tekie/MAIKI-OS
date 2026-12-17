-- Room bookings and state timing.
-- "Booked" is not a new status: it is a vacant (or still-being-cleaned) room with an expected arrival.
ALTER TABLE rooms ADD COLUMN arrival_at TIMESTAMPTZ;          -- expected guest arrival, NULL = no booking
ALTER TABLE rooms ADD COLUMN status_changed_at TIMESTAMPTZ;   -- when the status last changed
CREATE INDEX idx_rooms_arrival ON rooms(property_id, arrival_at);

-- A housekeeping account for the pilot property (on a brand-new database the seed adds it instead).
INSERT INTO users (id, role, name, property_id)
SELECT 'u_housekeeping', 'housekeeping', 'Grace (Housekeeping)', 'prop_kilimani'
WHERE EXISTS (SELECT 1 FROM properties WHERE id = 'prop_kilimani')
ON CONFLICT (id) DO NOTHING;
