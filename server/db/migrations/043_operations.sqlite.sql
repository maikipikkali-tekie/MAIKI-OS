CREATE INDEX stays_arrivals ON room_stays(property_id,status,arrival_at);
CREATE INDEX stays_unit_schedule ON room_stays(room_id,status,arrival_at);
CREATE INDEX desk_history ON desk_requests(property_id,stay_id,created_at);
CREATE INDEX desk_open ON desk_requests(property_id,created_at) WHERE status IN ('pending','inside');
