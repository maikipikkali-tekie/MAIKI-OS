CREATE INDEX stays_due_departure ON room_stays(departure_at) WHERE status='in_house';
CREATE INDEX invoices_stay_balance ON invoices(stay_id, status);
