-- Phase 36: the signed link with Maiki POS, one per property. The secret is sealed with the master key (lib/secrets.js).
CREATE TABLE pos_links(
 property_id TEXT PRIMARY KEY REFERENCES properties(id),
 key_id TEXT NOT NULL UNIQUE, secret_sealed TEXT NOT NULL, pos_url TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), guest_ordering INTEGER NOT NULL DEFAULT 1 CHECK(guest_ordering IN (0,1)),
 last_ok_at TEXT, last_error TEXT, updated_by TEXT, updated_at TEXT NOT NULL
);
ALTER TABLE pos_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON pos_links USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
