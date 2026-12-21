CREATE TABLE cleaning_breaks(
 property_id TEXT NOT NULL REFERENCES properties(id),
 cleaner_id TEXT NOT NULL REFERENCES users(id),
 until_at TEXT NOT NULL,
 PRIMARY KEY(property_id,cleaner_id)
);
ALTER TABLE cleaning_breaks ENABLE ROW LEVEL SECURITY;
ALTER TABLE cleaning_breaks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON cleaning_breaks USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
