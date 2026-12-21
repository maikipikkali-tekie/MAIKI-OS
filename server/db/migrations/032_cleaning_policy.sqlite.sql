ALTER TABLE rooms ADD COLUMN inspection_pending INTEGER NOT NULL DEFAULT 0 CHECK(inspection_pending IN (0,1));
ALTER TABLE properties ADD COLUMN cleaning_policy TEXT NOT NULL DEFAULT 'basic' CHECK(cleaning_policy IN ('basic','standard','strict'));
CREATE INDEX invoices_by_stay ON invoices(property_id,stay_id);
CREATE INDEX requests_by_stay ON guest_requests(stay_id,created_at);
