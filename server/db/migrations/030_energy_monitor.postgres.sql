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
ALTER TABLE energy_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE energy_samples FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON energy_samples USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE energy_alarms ENABLE ROW LEVEL SECURITY;
ALTER TABLE energy_alarms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON energy_alarms USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
