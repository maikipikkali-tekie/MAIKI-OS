-- A shared room is represented only by its individual bookable units.
-- Never create a second sellable row for the parent.
ALTER TABLE rooms ADD COLUMN shared_room TEXT;
ALTER TABLE rooms ADD COLUMN bed_label TEXT;
CREATE UNIQUE INDEX room_bed_unique ON rooms(property_id,shared_room,bed_label);
