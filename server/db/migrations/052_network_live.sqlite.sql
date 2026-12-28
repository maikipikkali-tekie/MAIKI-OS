-- The network platform's live view: each device's health (CPU, memory, temperature) and the name it gives itself, the
-- address of the neighbour behind each port (so the map can join equipment up), Wi-Fi signal for wireless devices, and two
-- histories for the graphs: health per device, and traffic per port (5-minute averages, kept two days by default).
ALTER TABLE net_devices ADD COLUMN sys_name TEXT NOT NULL DEFAULT '';
ALTER TABLE net_devices ADD COLUMN cpu_pct INTEGER;
ALTER TABLE net_devices ADD COLUMN mem_pct INTEGER;
ALTER TABLE net_devices ADD COLUMN temp_c REAL;
ALTER TABLE net_ports ADD COLUMN neighbor_addr TEXT NOT NULL DEFAULT '';
ALTER TABLE net_clients ADD COLUMN wireless INTEGER NOT NULL DEFAULT 0;
ALTER TABLE net_clients ADD COLUMN signal_dbm INTEGER;

CREATE TABLE net_health (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    device_id      TEXT NOT NULL,
    at             TEXT NOT NULL,
    cpu_pct        INTEGER,
    mem_pct        INTEGER,
    temp_c         REAL,
    PRIMARY KEY (property_id, device_id, at)
);
CREATE TRIGGER rls_net_health_ins BEFORE INSERT ON net_health WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_health_upd BEFORE UPDATE ON net_health WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_health_del BEFORE DELETE ON net_health WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE net_port_traffic (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    device_id      TEXT NOT NULL,
    if_index       INTEGER NOT NULL,
    at             TEXT NOT NULL,
    in_bps         INTEGER NOT NULL,
    out_bps        INTEGER NOT NULL,
    n              INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (property_id, device_id, if_index, at)
);
CREATE TRIGGER rls_net_port_traffic_ins BEFORE INSERT ON net_port_traffic WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_port_traffic_upd BEFORE UPDATE ON net_port_traffic WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_port_traffic_del BEFORE DELETE ON net_port_traffic WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE INDEX net_health_age ON net_health(at);
CREATE INDEX net_port_traffic_age ON net_port_traffic(at);
