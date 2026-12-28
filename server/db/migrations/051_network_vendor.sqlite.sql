-- The network collector now says which brand each device is (from its description and sysObjectID) and what it did not
-- share over SNMP (no MAC table, no VLANs, only 32-bit counters, ...), so the portal can say where the picture is incomplete.
-- gaps: a comma-separated list of short codes (ports, counters32, macs, vlans, port_vlans, neighbours, arp).
ALTER TABLE net_devices ADD COLUMN vendor TEXT NOT NULL DEFAULT '';
ALTER TABLE net_devices ADD COLUMN gaps TEXT NOT NULL DEFAULT '';
