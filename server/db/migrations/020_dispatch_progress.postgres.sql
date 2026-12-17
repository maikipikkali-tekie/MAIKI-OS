-- A dispatched technician says when they set off and when they arrive, so the property knows someone is coming.
ALTER TABLE dispatches ADD COLUMN on_way_at TIMESTAMPTZ;
ALTER TABLE dispatches ADD COLUMN arrived_at TIMESTAMPTZ;
