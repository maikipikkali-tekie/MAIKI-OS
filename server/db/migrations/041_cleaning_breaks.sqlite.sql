CREATE TABLE cleaning_breaks(
 property_id TEXT NOT NULL REFERENCES properties(id),
 cleaner_id TEXT NOT NULL REFERENCES users(id),
 until_at TEXT NOT NULL,
 PRIMARY KEY(property_id,cleaner_id)
);
CREATE TRIGGER rls_cleaning_breaks_ins BEFORE INSERT ON cleaning_breaks WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_cleaning_breaks_upd BEFORE UPDATE ON cleaning_breaks WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_cleaning_breaks_del BEFORE DELETE ON cleaning_breaks WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
