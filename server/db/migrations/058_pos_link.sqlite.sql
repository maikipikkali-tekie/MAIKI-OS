-- Phase 36: the signed link with Maiki POS, one per property. The secret is sealed with the master key (lib/secrets.js).
CREATE TABLE pos_links(
 property_id TEXT PRIMARY KEY REFERENCES properties(id),
 key_id TEXT NOT NULL UNIQUE, secret_sealed TEXT NOT NULL, pos_url TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), guest_ordering INTEGER NOT NULL DEFAULT 1 CHECK(guest_ordering IN (0,1)),
 last_ok_at TEXT, last_error TEXT, updated_by TEXT, updated_at TEXT NOT NULL
);
CREATE TRIGGER rls_pos_links_ins BEFORE INSERT ON pos_links WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_pos_links_upd BEFORE UPDATE ON pos_links WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_pos_links_del BEFORE DELETE ON pos_links WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
