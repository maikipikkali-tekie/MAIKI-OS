-- How a real camera connects: its make (which decides the stream address), the camera or NVR channel, main or sub
-- stream, RTSP port and transport. Maiki builds the address and sets the camera up on the site relay itself
-- (lib/camprofiles.js, lib/camsync.js). The stream path can hold a secret (a UniFi share code), so it is sealed.
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS brand TEXT NOT NULL DEFAULT '';
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS device TEXT NOT NULL DEFAULT 'camera' CHECK (device IN ('camera','nvr'));
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS channel INTEGER NOT NULL DEFAULT 1 CHECK (channel BETWEEN 1 AND 256);
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS stream TEXT NOT NULL DEFAULT 'main' CHECK (stream IN ('main','sub'));
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS rtsp_host TEXT NOT NULL DEFAULT '';
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS rtsp_port INTEGER NOT NULL DEFAULT 554 CHECK (rtsp_port BETWEEN 1 AND 65535);
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS rtsp_path_sealed TEXT;
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS transport TEXT NOT NULL DEFAULT 'tcp' CHECK (transport IN ('tcp','udp','automatic'));
-- what the relay last said: the stream's codec and size, and whether Maiki's copy of the camera is on the relay
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS codec TEXT NOT NULL DEFAULT '';
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS video_size TEXT NOT NULL DEFAULT '';
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS relay_state TEXT NOT NULL DEFAULT '' CHECK (relay_state IN ('','pending','synced','error'));
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS relay_error TEXT NOT NULL DEFAULT '';
