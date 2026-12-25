CREATE TABLE energy_samples (
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL,
  at TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (property_id, site_id, at)
);
CREATE TABLE energy_alarms (
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL,
  at TEXT NOT NULL,
  message TEXT NOT NULL,
  PRIMARY KEY (property_id, site_id, at, message)
);
CREATE TRIGGER rls_energy_samples_ins BEFORE INSERT ON energy_samples WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_samples_upd BEFORE UPDATE ON energy_samples WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_samples_del BEFORE DELETE ON energy_samples WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_alarms_ins BEFORE INSERT ON energy_alarms WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_alarms_upd BEFORE UPDATE ON energy_alarms WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_alarms_del BEFORE DELETE ON energy_alarms WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
