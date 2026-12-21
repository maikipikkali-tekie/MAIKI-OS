CREATE TABLE residents (
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id),
  reference TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL,
  programme TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, UNIQUE(property_id,reference)
);
CREATE TABLE academic_terms (
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id),
  name TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
  CHECK(ends_at>starts_at), UNIQUE(property_id,name)
);
ALTER TABLE room_stays ADD COLUMN resident_id TEXT REFERENCES residents(id);
ALTER TABLE room_stays ADD COLUMN term_id TEXT REFERENCES academic_terms(id);
CREATE INDEX stays_resident ON room_stays(property_id,resident_id,status);
CREATE TRIGGER rls_residents_ins BEFORE INSERT ON residents WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_residents_upd BEFORE UPDATE ON residents WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_residents_del BEFORE DELETE ON residents WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_academic_terms_ins BEFORE INSERT ON academic_terms WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_academic_terms_upd BEFORE UPDATE ON academic_terms WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_academic_terms_del BEFORE DELETE ON academic_terms WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
