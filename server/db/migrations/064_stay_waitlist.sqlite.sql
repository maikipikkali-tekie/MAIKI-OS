-- Semesters are gone from the Rooms platform (2027-01-02): the waiting list is kept by dates. A guest waits for a room
-- from an arrival to a departure (open when not known yet), with an optional room or floor preference. Booking the
-- guest for dates that meet the entry closes it. The old per-semester list (allocation_queue, academic_terms) is left
-- in place, unused, so nothing already recorded is lost.
CREATE TABLE stay_waitlist(
 id TEXT PRIMARY KEY,
 property_id TEXT NOT NULL REFERENCES properties(id),
 resident_id TEXT NOT NULL REFERENCES residents(id),
 arrival_at TEXT NOT NULL,
 departure_at TEXT,
 preference TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 created_by TEXT
);
CREATE INDEX stay_waitlist_order ON stay_waitlist(property_id,created_at);
CREATE INDEX stay_waitlist_guest ON stay_waitlist(property_id,resident_id);
CREATE TRIGGER rls_stay_waitlist_ins BEFORE INSERT ON stay_waitlist WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_stay_waitlist_upd BEFORE UPDATE ON stay_waitlist WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
CREATE TRIGGER rls_stay_waitlist_del BEFORE DELETE ON stay_waitlist WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT,'rls_denied'); END;
