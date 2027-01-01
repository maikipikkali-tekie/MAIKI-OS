-- Films and series to watch on a phone or laptop ("Movies & series"): the property switches it on for its guests (the
-- guest app's Watch tab) and for its staff (the portal), each on its own. The titles are the ones marked "On demand",
-- within the on-demand age limit. Both off until a manager switches them on.
ALTER TABLE media_settings ADD COLUMN IF NOT EXISTS guest_watch INTEGER NOT NULL DEFAULT 0 CHECK (guest_watch IN (0,1));
ALTER TABLE media_settings ADD COLUMN IF NOT EXISTS staff_watch INTEGER NOT NULL DEFAULT 0 CHECK (staff_watch IN (0,1));
