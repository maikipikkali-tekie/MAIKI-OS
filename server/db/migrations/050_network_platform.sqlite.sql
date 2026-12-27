-- The network platform: what each property's on-site box reads from its switches, router and access points over SNMP
-- (deploy/network-collector), sent signed with the collector password. Equipment, ports with traffic and VLAN,
-- VLANs, the devices seen on the network (by MAC: IP, name, VLAN, port), and traffic history (total, per VLAN,
-- per internet link). Equipment passwords stay on the box; only what it measured comes here.

CREATE TABLE net_collectors (
    property_id    TEXT PRIMARY KEY REFERENCES properties(id),
    token_sealed   TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
    reported_at    TEXT,
    version        TEXT NOT NULL DEFAULT '',
    last_error     TEXT NOT NULL DEFAULT '',
    ticket_id      TEXT,
    updated_at     TEXT NOT NULL,
    updated_by     TEXT
);
CREATE TRIGGER rls_net_collectors_ins BEFORE INSERT ON net_collectors WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_collectors_upd BEFORE UPDATE ON net_collectors WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_collectors_del BEFORE DELETE ON net_collectors WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE net_devices (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    dkey           TEXT NOT NULL,
    name           TEXT NOT NULL,
    kind           TEXT NOT NULL CHECK (kind IN ('router','switch','ap','firewall','other')),
    address        TEXT NOT NULL DEFAULT '',
    description    TEXT NOT NULL DEFAULT '',
    uptime_s       INTEGER,
    status         TEXT NOT NULL CHECK (status IN ('up','down')),
    last_error     TEXT NOT NULL DEFAULT '',
    ports_up       INTEGER NOT NULL DEFAULT 0,
    ports_total    INTEGER NOT NULL DEFAULT 0,
    first_seen_at  TEXT NOT NULL,
    last_seen_at   TEXT,
    down_since     TEXT,
    ticket_id      TEXT,
    updated_at     TEXT NOT NULL,
    UNIQUE (property_id, dkey)
);
CREATE TRIGGER rls_net_devices_ins BEFORE INSERT ON net_devices WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_devices_upd BEFORE UPDATE ON net_devices WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_devices_del BEFORE DELETE ON net_devices WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE net_ports (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    device_id      TEXT NOT NULL REFERENCES net_devices(id),
    if_index       INTEGER NOT NULL,
    name           TEXT NOT NULL,
    alias          TEXT NOT NULL DEFAULT '',
    up             INTEGER NOT NULL,
    speed_mbps     INTEGER,
    vlan_id        INTEGER,
    uplink         INTEGER NOT NULL DEFAULT 0,
    neighbor       TEXT NOT NULL DEFAULT '',
    in_bps         INTEGER,
    out_bps        INTEGER,
    in_errors      INTEGER,
    out_errors     INTEGER,
    clients        INTEGER NOT NULL DEFAULT 0,
    updated_at     TEXT NOT NULL,
    PRIMARY KEY (device_id, if_index)
);
CREATE TRIGGER rls_net_ports_ins BEFORE INSERT ON net_ports WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_ports_upd BEFORE UPDATE ON net_ports WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_ports_del BEFORE DELETE ON net_ports WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE net_vlans (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    vlan_id        INTEGER NOT NULL CHECK (vlan_id BETWEEN 1 AND 4094),
    name           TEXT NOT NULL DEFAULT '',
    clients        INTEGER NOT NULL DEFAULT 0,
    in_bps         INTEGER,
    out_bps        INTEGER,
    updated_at     TEXT NOT NULL,
    PRIMARY KEY (property_id, vlan_id)
);
CREATE TRIGGER rls_net_vlans_ins BEFORE INSERT ON net_vlans WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_vlans_upd BEFORE UPDATE ON net_vlans WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_vlans_del BEFORE DELETE ON net_vlans WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE net_clients (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    mac            TEXT NOT NULL,
    ip             TEXT NOT NULL DEFAULT '',
    hostname       TEXT NOT NULL DEFAULT '',
    vendor         TEXT NOT NULL DEFAULT '',
    randomised     INTEGER NOT NULL DEFAULT 0,
    vlan_id        INTEGER,
    device_id      TEXT,
    if_index       INTEGER,
    port_name      TEXT NOT NULL DEFAULT '',
    shared_port    INTEGER NOT NULL DEFAULT 0,
    in_bps         INTEGER,
    out_bps        INTEGER,
    first_seen_at  TEXT NOT NULL,
    last_seen_at   TEXT NOT NULL,
    PRIMARY KEY (property_id, mac)
);
CREATE TRIGGER rls_net_clients_ins BEFORE INSERT ON net_clients WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_clients_upd BEFORE UPDATE ON net_clients WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_clients_del BEFORE DELETE ON net_clients WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE TABLE net_traffic (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    at             TEXT NOT NULL,
    scope          TEXT NOT NULL CHECK (scope IN ('total','vlan','link')),
    skey           TEXT NOT NULL,
    in_bps         INTEGER NOT NULL,
    out_bps        INTEGER NOT NULL,
    PRIMARY KEY (property_id, scope, skey, at)
);
CREATE TRIGGER rls_net_traffic_ins BEFORE INSERT ON net_traffic WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_traffic_upd BEFORE UPDATE ON net_traffic WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_net_traffic_del BEFORE DELETE ON net_traffic WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;

CREATE INDEX net_devices_prop ON net_devices(property_id, status);
CREATE INDEX net_ports_prop ON net_ports(property_id, vlan_id);
CREATE INDEX net_clients_seen ON net_clients(property_id, last_seen_at);
CREATE INDEX net_traffic_age ON net_traffic(at);
