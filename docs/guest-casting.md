# Guests cast their own apps to the room TV

Guests watch their own Netflix, YouTube, Showmax or Prime Video on the room TV. They play it from their own phone
and use their own account. The property needs no streaming licence for this, because each guest brings a service
they already pay for.

Each room has its own Wi-Fi key, and a new key is made for every stay. The key puts the phone on the room's own
network, where the only TV is that room's TV. So a guest can cast only to their own room's TV, and nobody can cast
to theirs. Maiki makes the key at check-in and removes it at check-out.

This guide is for the person who sets up the property's TVs and network.

> **Not yet checked on real equipment.** Maiki's side has been tested against a stand-in that behaves like the UniFi
> controller's API (`server/test/test_cast.js`). It has not yet been run against a real UniFi console. Do the
> two-phone test at the end of this guide before you switch casting on for guests.

## What you need

- **A Google TV or Android TV in each room.** These have Chromecast built in. Maiki TV runs on them in the browser,
  and they receive casts.
- **A UniFi network with private pre-shared keys (PPSK).** You need a UniFi OS console, such as a Dream Machine,
  Cloud Gateway or Cloud Key Gen2+, running UniFi Network 8 or later, with UniFi access points.
- **The Maiki server must reach the console over https.** This works when they are on the same network or joined
  through Tailscale. The console must have a private address, such as 192.168.1.1. Maiki refuses public addresses
  for this connection.

## 1. The network (UniFi)

1. **One network (VLAN) per room.** Each network gets a name and a VLAN ID, for example `Room 204`, VLAN 204. Give
   each one DHCP and internet access.
2. **The room's TV goes on its room's network.** Plug the TV into a switch port set to that VLAN, or join it to the
   guest Wi-Fi with that room's fixed key (see step 4).
3. **One guest Wi-Fi name (SSID)** with **Private Pre-Shared Keys** switched on (Settings → WiFi → the guest network →
   Security: WPA2, Private Pre-Shared Keys). Every key on it puts the phone on the network the key names.
4. **The TV's own key.** On the same Wi-Fi, add one key per room for the TV, on the room's network. Maiki never
   touches keys that it did not make, so the TVs stay connected.
5. **Don't isolate clients inside a room's network.** Casting needs the phone and the TV on the same network to find
   each other (mDNS). Keep the rooms' networks apart from each other and from staff and cameras, using UniFi's
   network isolation or firewall rules between VLANs.
6. **Don't add an mDNS reflector between room networks.** It would show every room's TV to every phone.
7. **An API key for Maiki:** on the console, Settings → Control Plane → Integrations → Create API key. Copy it once.
8. **Two IDs from the console:**
   - the guest Wi-Fi's ID;
   - each room network's ID.

   Both are 24 letters and digits. They are in the address bar when you open the Wi-Fi or the network in the
   console, or in the answer from `https://<console>/proxy/network/api/s/default/rest/wlanconf` and
   `.../rest/networkconf`.

## 2. The TVs (Google TV / Android TV)

1. **Give each TV a Cast name:** Settings → System → About → Device name, for example `Room 204 TV`. This is what the
   guest picks in their phone's Cast list.
2. **Use no account on the TV,** or a property account only, and no personal accounts. In Settings → Accounts, turn
   on *Apps only mode* (Google TV) if the model has it, so nobody signs into apps on the TV itself.
3. **Start Maiki TV when the TV turns on:**
   - open the TV's browser at `https://<your Maiki address>/tv` and pair it in TV & media → Screens;
   - or use a kiosk or launcher app that opens that address at start.
4. **Enter the Cast name in Maiki too:** TV & media → Screens → the TV → Cast name. Use exactly the name from step 1.

## 3. Connect Maiki to the console

1. Go to Integrations → Add an app → **UniFi room Wi-Fi keys**. You need to be an admin, and Maiki asks you to
   confirm it's you.
2. Fill in:
   - the controller address, such as `https://192.168.1.1`;
   - the API key;
   - the site (usually `default`);
   - the guest Wi-Fi's ID;
   - the rooms, one per line: the room number, then the room network's ID (`204 = 64f0c2a1b2c3d4e5f6a70204`).
3. Optional: paste the console certificate's SHA-256 fingerprint. Maiki then talks only to the console with that
   certificate. Without it, Maiki accepts the console's own self-made certificate, but only at the private address
   you gave.
4. **Connect and fetch now** sends the keys for the rooms that have a guest now. The card shows, for example, "2 room
   keys on Maiki Guests, 1 other key left as they were". Keys you added by hand are counted as "other" and are never
   changed.
5. Go to TV & media → TV settings → **Guests cast their own apps** and switch it on. The line under the switch says
   how many rooms have a key now.

## What Maiki does with the keys

| When | What happens |
|---|---|
| Check-in (or a guest moved to another room) | A new 12-character key is made for the stay and sent to the console, on that room's network. It is usually there within seconds. |
| Every 5 minutes | The console's list is put in line with the stays: missing keys are added, old ones removed. |
| Check-out (by reception, or automatically at the departure time) | The key is removed from the console. The last guest's phone can no longer join, so it can no longer reach the TV. |
| Reception taps **Make a new key** (room page) | The old key stops working, and the guest's app and TV show the new one (the TV's **Your apps** page checks every 3 seconds while it is open, other TV pages within 15 seconds). Use it when a guest has shared their key, or lost their phone. |
| The console cannot be reached | The guest sees "Ask reception for the Wi-Fi", never an old or unsent key. Reception gets one inbox message per room, and Maiki keeps trying. After 3 failed tries in a row, the admins also hear that the integration has stopped updating. |

**Where guests see the key:**
- the guest app: the Room tab → *Your room's Wi-Fi*, and *Watch your own apps*;
- the room TV: the welcome page, and Menu → *Your apps*. This page has a QR code that joins the Wi-Fi in one scan.

**Keeping keys safe:**
- Keys are stored sealed with the master key.
- Keys never appear in the audit trail or the integration history. Those record only that a key was made, shown or
  renewed, and for which room.
- Reception sees whether a key is ready. To see the key itself, they must confirm it's them, and that is recorded in
  the audit trail.

**Removing the integration** takes Maiki's keys off the console first. If the console cannot be reached at that
moment, Maiki says so. Then remove the keys by hand on the console: they are the ones on the guest Wi-Fi that you did
not add.

## The two-phone test (do this before switching casting on)

1. Check in test guests to two rooms, A and B.
2. On phone 1, join the guest Wi-Fi with room A's key, from the guest app or the TV's QR code.
3. Open YouTube, tap Cast. **Only room A's TV is in the list.** Cast a video. It plays on room A's TV.
4. On phone 2, join with room B's key. **Room A's TV is not in its list.**
5. Check out room A. Within a minute, phone 1 drops off the Wi-Fi and cannot rejoin with the old key.
6. On room A's TV, open YouTube and Netflix directly. **No account from phone 1 should be left signed in.** If one
   is, sign it out, and add "sign out the TV's apps" to the housekeeping checklist for that TV model.
7. Unplug the console for a few minutes and check in room C. The guest app says "Ask reception for the Wi-Fi", and
   reception gets an inbox message. Plug the console back in: the key arrives by itself within 5 minutes.

## Why not a film library from the internet?

See [adr/0001-licensed-content-and-guest-casting.md](adr/0001-licensed-content-and-guest-casting.md). In short:
showing films to guests is a public showing, and it needs the rights holder's licence. Casting lets each guest
watch the services they already pay for.
