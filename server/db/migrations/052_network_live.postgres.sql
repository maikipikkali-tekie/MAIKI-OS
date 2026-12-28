-- The network platform's live view: device health, neighbour addresses, Wi-Fi signal, health and per-port traffic history.
-- See the SQLite file for the notes.
ALTER TABLE net_devices ADD COLUMN IF NOT EXISTS sys_name TEXT NOT NULL DEFAULT '';
ALTER TABLE net_devices ADD COLUMN IF NOT EXISTS cpu_pct INTEGER;
ALTER TABLE net_devices ADD COLUMN IF NOT EXISTS mem_pct INTEGER;
ALTER TABLE net_devices ADD COLUMN IF NOT EXISTS temp_c REAL;
ALTER TABLE net_ports ADD COLUMN IF NOT EXISTS neighbor_addr TEXT NOT NULL DEFAULT '';
ALTER TABLE net_clients ADD COLUMN IF NOT EXISTS wireless INTEGER NOT NULL DEFAULT 0;
ALTER TABLE net_clients ADD COLUMN IF NOT EXISTS signal_dbm INTEGER;

CREATE TABLE IF NOT EXISTS net_health (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    device_id      TEXT NOT NULL,
    at             TIMESTAMPTZ NOT NULL,
    cpu_pct        INTEGER,
    mem_pct        INTEGER,
    temp_c         REAL,
    PRIMARY KEY (property_id, device_id, at)
);
ALTER TABLE net_health ENABLE ROW LEVEL SECURITY; ALTER TABLE net_health FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant ON net_health;
CREATE POLICY tenant ON net_health USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

CREATE TABLE IF NOT EXISTS net_port_traffic (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    device_id      TEXT NOT NULL,
    if_index       INTEGER NOT NULL,
    at             TIMESTAMPTZ NOT NULL,
    in_bps         BIGINT NOT NULL,
    out_bps        BIGINT NOT NULL,
    n              INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (property_id, device_id, if_index, at)
);
ALTER TABLE net_port_traffic ENABLE ROW LEVEL SECURITY; ALTER TABLE net_port_traffic FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant ON net_port_traffic;
CREATE POLICY tenant ON net_port_traffic USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

CREATE INDEX IF NOT EXISTS net_health_age ON net_health(at);
CREATE INDEX IF NOT EXISTS net_port_traffic_age ON net_port_traffic(at);
