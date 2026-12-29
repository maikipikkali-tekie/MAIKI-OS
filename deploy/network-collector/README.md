# Maiki network collector

A small program for the property's own box (the on-site Linux machine, inside the property's network). Every
minute it reads the switches, router and access points over SNMP, times the internet links, and sends what it
measured to Maiki, signed with the collector password. It only reads the network. It changes nothing on the equipment.

It works with any brand that speaks standard SNMP: Huawei, MikroTik, TP-Link, Cisco, Ubiquiti, Ruckus, HPE Aruba and others. It reads:

| What | From (standard MIB) |
|---|---|
| Name, model, uptime | SNMPv2-MIB |
| Every port: up/down, speed, label, traffic, errors | IF-MIB (64-bit counters) |
| VLAN names and each port's VLAN | Q-BRIDGE-MIB |
| Which device (MAC address) is behind which port | Q-BRIDGE-MIB, or BRIDGE-MIB on simpler switches |
| Each device's IP address | IP-MIB on the router (its ARP table) |
| Which ports lead to other equipment (uplinks), for the map | LLDP-MIB |
| CPU load and memory in use | HOST-RESOURCES-MIB, where the equipment has it |

Where a brand does it differently, the collector falls back by itself:

| Brand or kind | What is different | What the collector does |
|---|---|---|
| Cisco IOS / IOS-XE (Catalyst) | No Q-BRIDGE-MIB. One MAC table per VLAN. CDP rather than LLDP | VLANs from CISCO-VTP-MIB, access VLANs from CISCO-VLAN-MEMBERSHIP-MIB, a trunk's native VLAN, neighbours from CDP, and each VLAN's MAC table read on its own (`community@VLAN` on v2c, context `vlan-N` on v3) |
| Older TP-Link, and anything on SNMP v1 | No 64-bit counters, sometimes no ifXTable | 32-bit counters, with a wrap-around counted, and speed from `ifSpeed` |
| Switches with one MAC table for all VLANs (shared learning) | The table's number is not the VLAN | Each device gets its port's VLAN |
| Ubiquiti UniFi and EdgeSwitch | Standard MIBs. Access points don't share their Wi-Fi clients | Wireless devices show behind the switch port the access point is plugged into |
| Huawei VRP | Standard MIBs, but the default view can hide tables | `--check` says which, and the command to open the view |
| MikroTik RouterOS | Little or none of the bridge's MAC table over SNMP. Its own MIB has more | Neighbours (MNDP, LLDP and CDP in one table) with their names and addresses, the Wi-Fi clients of its radios and of CAPsMAN with signal strength and each device's own traffic, and temperature from its gauges |
| Equipment that drops bulk requests | No answer to GETBULK | Reads one row at a time |

Each device's brand is worked out from its description and the maker's number in `sysObjectID`. Maiki shows it on the
Equipment tab, with a note on any device that does not share something the platform uses.

Traffic per second is worked out on the box from two readings a minute apart. The first report after a start
carries no rates. Rates appear from the second report.

## MikroTik on migration day

When the property moves onto a MikroTik (or already has one), the box can find it and write its setup for you:

1. **Find it.** `node collector.js --discover` listens for a minute. Every MikroTik on the box's network announces
   itself (MNDP), and each one is listed with its address, name, model, RouterOS version and MAC address.
2. **Make its read-only access.** `MAIKI_NETWORK_CONFIG=/etc/maiki/network.json node collector.js --mikrotik-setup 192.168.88.1 --name "Core router" --kind router --save`
   - It prints the RouterOS commands to paste into the MikroTik's terminal (Winbox: New Terminal, or SSH):
     a read-only SNMP v3 user with SHA authentication and AES encryption, allowed only from the box's address;
     SNMP on; neighbour discovery on the inside ports (the LAN interface list); and a firewall rule letting the box's SNMP in.
     Nothing in them gives write access.
   - With `--save` it adds the MikroTik to the settings file with the same freshly made keys. Run it again later and
     it keeps those keys. Without `--save` it only prints.
   - `--collector <address>` sets the box's address by hand (it is found by itself otherwise). `--routeros 6` for RouterOS 6.
   - The keys are made on the box and stay on the box. They never go to Maiki.
3. **Paste the commands** into the MikroTik, then check with `node collector.js --check`. If the default `public`
   community is enabled, limit it or turn it off so only the new user can read.

A MikroTik does not share which switch port each device is on. Keep the switches behind it in the settings too:
the MikroTik gives the addresses, neighbours and Wi-Fi clients, and the switches give the ports.

## Install (about 15 minutes)

1. **On each switch, router and access point**, switch on SNMP read-only and allow only the box's address.
   Use SNMPv3 with a password and encryption (authPriv, SHA + AES) wherever the equipment has it. Use v2c with a
   long random community only where it has no v3. Never use the communities "public" or "private". Switch on LLDP
   too, so uplinks are found.
2. **In the Maiki portal**, open Network, then Collector, and choose "Set up the collector". Copy the password it
   shows. It is shown only once.
3. **On the box** (Debian or Ubuntu, Node 18 or newer):
   ```sh
   sudo apt install nodejs npm ieee-data          # ieee-data gives device makers' names
   sudo useradd --system --no-create-home maiki-net
   sudo mkdir -p /opt/maiki-network-collector /etc/maiki
   sudo cp collector.js package.json maiki-network.service /opt/maiki-network-collector/
   cd /opt/maiki-network-collector && sudo npm install --omit=dev
   sudo cp network.example.json /etc/maiki/network.json      # then edit it, see below
   sudo sh -c 'umask 077; cat > /etc/maiki/network-password'  # paste the password, Enter, then Ctrl-D
   sudo chown maiki-net /etc/maiki/network-password /etc/maiki/network.json
   sudo chmod 600 /etc/maiki/network-password /etc/maiki/network.json
   ```
4. **Check each device** without sending anything:
   `sudo -u maiki-net MAIKI_NETWORK_CONFIG=/etc/maiki/network.json node collector.js --check`.
   For each piece of equipment it says whether it answered, its brand, how many ports, VLANs, devices and neighbours
   it shared, and, for anything missing, what to change on that device (for example the Cisco or Huawei command).
   Fix what it lists and run it again. `--once --print` shows the full report that would be sent.
5. **Start it**: `sudo cp maiki-network.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now maiki-network`.
   Within two minutes the portal shows "Collector reporting". Logs: `journalctl -u maiki-network -f`.

## Settings (`/etc/maiki/network.json`)

| Key | What it is |
|---|---|
| `maikiUrl` | The Maiki address, e.g. `https://maiki.example.com` |
| `property` | The property's id. The example settings on the Collector tab have it filled in |
| `passwordFile` | Where the collector password is (default `/etc/maiki/network-password`) |
| `intervalSec` | Seconds between reports (default 60, at least 15; 15 to 30 makes the portal's live map follow closely) |
| `devices[]` | One entry per piece of equipment: `key` (short, unique, never change it), `name`, `kind` (`router`, `switch`, `ap`, `firewall`, `other`), `address`, `snmp` |
| `snmp` | v3: `version: "3"`, `user`, `authProtocol` (`sha`, `sha256`, `md5`), `authKey`, `privProtocol` (`aes`, `aes256b`, `des`), `privKey`. v2c: `version: "2c"`, `community`. Optional `port`, `timeoutMs` |
| `devices[].arp` | `true` to also read the IP address table of a switch that routes (layer-3 switches) |
| `devices[].uplinks` | Port names that lead to other equipment, for switches without LLDP or CDP, e.g. `["Gi1/0/48"]` |
| `devices[].neighbours` | What a port leads to, by the other equipment's name, for equipment without LLDP or CDP, e.g. `{ "ether2": "Core switch" }`. The port counts as an uplink and the map draws the cable |
| `devices[].vendor` | Set the brand by hand if it is not recognised |
| `devices[].perVlanFdb` | `false` to stop reading a Cisco's MAC table per VLAN; `true` to do it on another brand that needs it |
| `snmp.bulk` | `false` for equipment that drops bulk requests (found by itself too) |
| `links[]` | One entry per internet line: `linkId` (the Collector tab's example settings list each line's id), `target` (host:port to time, default `1.1.1.1:443`), `localAddress` (the box's address on that line, so each line is timed on its own), `device` and `port` (the router port that line plugs into, for its traffic) |
| `names` | Names for devices by IP address, e.g. `{ "192.168.1.20": "Reception PC" }` |
| `reverseDns` | `false` to skip looking up device names in the local DNS |
| `boxId` | Rarely needed: 32 hex characters to use as this box's id instead of the one worked out from the machine (see below) |

Equipment passwords stay in this file on the box. They are never sent to Maiki.

**One box per password.** Each report carries an id worked out from the box's machine (`/etc/machine-id`). If a second machine
reports with the same password while this one still does, Maiki refuses it (`409 box_conflict`) and raises a security alert: the
password was copied. Replacing the box is fine: once the old one has been quiet for 15 minutes the new one is accepted, or make a
new password on the Collector tab and the next box to use it becomes the property's box.

## What it can and cannot see

- A device plugged straight into a switch port gets its own download and upload figures.
- Devices on Wi-Fi share their access point's port, so only the access point's total is measured. The device is still listed, with its VLAN and access point. On MikroTik access points (local radios and CAPsMAN) each Wi-Fi device gets its own traffic and signal strength.
- The map joins equipment by what each port says is behind it: the neighbour's address first, then its name. Equipment with no LLDP, CDP or MikroTik neighbours, and no `neighbours` in the settings, shows on the map's last row, not linked.
- Health (CPU, memory) comes from HOST-RESOURCES-MIB. MikroTik, Linux-based equipment and many managed switches share it; Cisco IOS mostly does not. Temperature is read from MikroTik only.
- A device's VLAN comes from the switch's MAC table where the switch keeps one per VLAN, otherwise from the port's VLAN. On a trunk port without per-VLAN tables, that is the trunk's native VLAN.
- 32-bit counters (SNMP v1, older switches) wrap every 34 seconds at a full gigabit. On a port busier than about 500 Mbit/s a minute's traffic can be missed. The Equipment tab says so on that device.
- Phones and laptops often use a private (random) MAC address. They are listed, marked "private address", and the maker is unknown.
- If a piece of equipment stops answering, Maiki shows it as "not answering" at once and raises a ticket after 5 minutes. If the collector itself goes quiet for 15 minutes, Maiki raises a ticket too.
