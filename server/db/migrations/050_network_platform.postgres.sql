-- The network platform: what each property's on-site box reads from its switches, router and access points over SNMP
-- (deploy/network-collector), sent signed with the collector password. Equipment, ports with traffic and VLAN,
-- VLANs, the devices seen on the network (by MAC: IP, name, VLAN, port), and traffic history (total, per VLAN,
-- per internet link). Equipment passwords stay on the box; only what it measured comes here.

CREATE TABLE net_collectors (
    property_id    TEXT PRIMARY KEY REFERENCES properties(id),
    token_sealed   TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
    reported_at    TIMESTAMPTZ,
    version        TEXT NOT NULL DEFAULT '',
    last_error     TEXT NOT NULL DEFAULT '',
    ticket_id      TEXT,
    updated_at     TIMESTAMPTZ NOT NULL,
    updated_by     TEXT
);
ALTER TABLE net_collectors ENABLE ROW LEVEL SECURITY; ALTER TABLE net_collectors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON net_collectors USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

CREATE TABLE net_devices (
    id             TEXT PRIMARY KEY,
    property_id    TEXT NOT NULL REFERENCES properties(id),
    dkey           TEXT NOT NULL,
    name           TEXT NOT NULL,
    kind           TEXT NOT NULL CHECK (kind IN ('router','switch','ap','firewall','other')),
    address        TEXT NOT NULL DEFAULT '',
    description    TEXT NOT NULL DEFAULT '',
    uptime_s       BIGINT,
    status         TEXT NOT NULL CHECK (status IN ('up','down')),
    last_error     TEXT NOT NULL DEFAULT '',
    ports_up       INTEGER NOT NULL DEFAULT 0,
    ports_total    INTEGER NOT NULL DEFAULT 0,
    first_seen_at  TIMESTAMPTZ NOT NULL,
    last_seen_at   TIMESTAMPTZ,
    down_since     TIMESTAMPTZ,
    ticket_id      TEXT,
    updated_at     TIMESTAMPTZ NOT NULL,
    UNIQUE (property_id, dkey)
);
ALTER TABLE net_devices ENABLE ROW LEVEL SECURITY; ALTER TABLE net_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON net_devices USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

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
    in_bps         BIGINT,
    out_bps        BIGINT,
    in_errors      BIGINT,
    out_errors     BIGINT,
    clients        INTEGER NOT NULL DEFAULT 0,
    updated_at     TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (device_id, if_index)
);
ALTER TABLE net_ports ENABLE ROW LEVEL SECURITY; ALTER TABLE net_ports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON net_ports USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

CREATE TABLE net_vlans (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    vlan_id        INTEGER NOT NULL CHECK (vlan_id BETWEEN 1 AND 4094),
    name           TEXT NOT NULL DEFAULT '',
    clients        INTEGER NOT NULL DEFAULT 0,
    in_bps         BIGINT,
    out_bps        BIGINT,
    updated_at     TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (property_id, vlan_id)
);
ALTER TABLE net_vlans ENABLE ROW LEVEL SECURITY; ALTER TABLE net_vlans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON net_vlans USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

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
    in_bps         BIGINT,
    out_bps        BIGINT,
    first_seen_at  TIMESTAMPTZ NOT NULL,
    last_seen_at   TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (property_id, mac)
);
ALTER TABLE net_clients ENABLE ROW LEVEL SECURITY; ALTER TABLE net_clients FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON net_clients USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

CREATE TABLE net_traffic (
    property_id    TEXT NOT NULL REFERENCES properties(id),
    at             TIMESTAMPTZ NOT NULL,
    scope          TEXT NOT NULL CHECK (scope IN ('total','vlan','link')),
    skey           TEXT NOT NULL,
    in_bps         BIGINT NOT NULL,
    out_bps        BIGINT NOT NULL,
    PRIMARY KEY (property_id, scope, skey, at)
);
ALTER TABLE net_traffic ENABLE ROW LEVEL SECURITY; ALTER TABLE net_traffic FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON net_traffic USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

CREATE INDEX net_devices_prop ON net_devices(property_id, status);
CREATE INDEX net_ports_prop ON net_ports(property_id, vlan_id);
CREATE INDEX net_clients_seen ON net_clients(property_id, last_seen_at);
CREATE INDEX net_traffic_age ON net_traffic(at);
