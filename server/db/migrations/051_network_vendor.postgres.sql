-- Each device's brand and what it did not share over SNMP. See the SQLite file for the notes.
ALTER TABLE net_devices ADD COLUMN IF NOT EXISTS vendor TEXT NOT NULL DEFAULT '';
ALTER TABLE net_devices ADD COLUMN IF NOT EXISTS gaps TEXT NOT NULL DEFAULT '';
