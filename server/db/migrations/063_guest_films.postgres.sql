-- One switch per property: "Guests can see films and series". Off hides every film and episode from guests (the
-- channels on every TV, the room TVs' On demand list, the TV guide, the guest app's TV remote and Watch tab) while
-- nothing is removed: the library, the channels' playlists and timetables, and staff viewing in the portal stay as they
-- are. Pictures, clips, adverts and live channels still play. On by default, so nothing changes until a manager turns it off.
ALTER TABLE media_settings ADD COLUMN IF NOT EXISTS guest_films INTEGER NOT NULL DEFAULT 1 CHECK (guest_films IN (0,1));
