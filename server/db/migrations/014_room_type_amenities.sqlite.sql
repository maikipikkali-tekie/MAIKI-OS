-- What every room of a type comes with. New rooms copy it; changing it updates the type's rooms.
CREATE TABLE room_type_amenities (
    room_type_id TEXT NOT NULL REFERENCES room_types(id),
    code         TEXT NOT NULL CHECK (code IN ('wifi','tv','hot_water','kettle','work_desk','smart_lock','safe','minibar','iron','balcony','bathtub','coffee_machine','sofa_bed','ceiling_fan')),
    PRIMARY KEY (room_type_id, code)
);
-- Existing properties: take each type's amenities from its rooms.
INSERT INTO room_type_amenities (room_type_id, code)
  SELECT DISTINCT r.room_type_id, a.code FROM room_amenities a JOIN rooms r ON r.id = a.room_id WHERE r.room_type_id IS NOT NULL;
