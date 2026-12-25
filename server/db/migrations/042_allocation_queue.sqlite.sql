CREATE TABLE allocation_queue(
 property_id TEXT NOT NULL REFERENCES properties(id),
 resident_id TEXT NOT NULL REFERENCES residents(id),
 term_id TEXT NOT NULL REFERENCES academic_terms(id),
 preference TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(property_id,resident_id,term_id)
);
CREATE INDEX queue_order ON allocation_queue(property_id,created_at);
CREATE TRIGGER rls_allocation_queue_ins BEFORE INSERT ON allocation_queue WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_allocation_queue_upd BEFORE UPDATE ON allocation_queue WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_allocation_queue_del BEFORE DELETE ON allocation_queue WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
