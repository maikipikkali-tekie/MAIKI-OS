-- Guests cast their own apps (Netflix, YouTube, Showmax, Prime...) from their phone to the room TV. The TVs are
-- Google TV / Android TV boxes with Chromecast built in. Each room has its own Wi-Fi key, new for every stay, on the
-- room's own network (VLAN) with its TV, so a guest can only ever see and cast to their own room's TV. The property's
-- Wi-Fi controller (UniFi private pre-shared keys) holds the keys; Maiki makes them at check-in and removes them at
-- check-out (lib/roomwifi.js). Keys are sealed with the master key. Casting is off until a manager switches it on.
ALTER TABLE media_settings ADD COLUMN IF NOT EXISTS guest_cast INTEGER NOT NULL DEFAULT 0 CHECK (guest_cast IN (0,1));
-- The name the TV shows in a phone's Cast list, such as "Room 204 TV".
ALTER TABLE tv_screens ADD COLUMN IF NOT EXISTS cast_name TEXT NOT NULL DEFAULT '';

-- One row per key. A room has at most one live key (pending, active or failed) at a time; an old key is 'retiring'
-- until the controller has dropped it, then the row goes.
CREATE TABLE IF NOT EXISTS room_wifi_keys (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    room_id        TEXT NOT NULL REFERENCES rooms(id),
    stay_id        TEXT,
    key_sealed     TEXT NOT NULL,
    state          TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','active','failed','retiring')),
    created_at     TIMESTAMPTZ NOT NULL,
    created_by     TEXT,
    pushed_at      TIMESTAMPTZ,
    last_error     TEXT NOT NULL DEFAULT '',
    notified       INTEGER NOT NULL DEFAULT 0 CHECK (notified IN (0,1))
);
CREATE INDEX IF NOT EXISTS room_wifi_keys_room ON room_wifi_keys (room_id, state);
CREATE INDEX IF NOT EXISTS room_wifi_keys_property ON room_wifi_keys (property_id, state);
ALTER TABLE room_wifi_keys ENABLE ROW LEVEL SECURITY; ALTER TABLE room_wifi_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant ON room_wifi_keys;
CREATE POLICY tenant ON room_wifi_keys USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
