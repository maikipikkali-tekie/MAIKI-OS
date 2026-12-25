CREATE TABLE allocation_queue(
 property_id TEXT NOT NULL REFERENCES properties(id),
 resident_id TEXT NOT NULL REFERENCES residents(id),
 term_id TEXT NOT NULL REFERENCES academic_terms(id),
 preference TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(property_id,resident_id,term_id)
);
CREATE INDEX queue_order ON allocation_queue(property_id,created_at);
ALTER TABLE allocation_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE allocation_queue FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON allocation_queue USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
