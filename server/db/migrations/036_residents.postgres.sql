CREATE TABLE residents (
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id),
  reference TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL,
  programme TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL, UNIQUE(property_id,reference)
);
CREATE TABLE academic_terms (
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id),
  name TEXT NOT NULL, starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL,
  CHECK(ends_at>starts_at), UNIQUE(property_id,name)
);
ALTER TABLE room_stays ADD COLUMN resident_id TEXT REFERENCES residents(id);
ALTER TABLE room_stays ADD COLUMN term_id TEXT REFERENCES academic_terms(id);
CREATE INDEX stays_resident ON room_stays(property_id,resident_id,status);
ALTER TABLE residents ENABLE ROW LEVEL SECURITY;
ALTER TABLE residents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON residents USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE academic_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_terms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON academic_terms USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
