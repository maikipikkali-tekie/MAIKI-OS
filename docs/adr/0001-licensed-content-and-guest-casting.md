# 1. Films and series come only from licensed sources; guests bring their own through casting

Date: 2027-01-01. Status: accepted.

## Context

Maiki Media plays films and series on room TVs, and on phones and laptops (Movies & series). The owner asked whether
Maiki could connect to FebBox or Cinejoy to keep the library full of new films and series.

Those services stream films without the rights holders' permission. Showing a film to hotel guests, or to residents,
is a public, commercial showing. Under Kenya's Copyright Act it needs a licence from the rights holder (or their
agent), and the Kenya Copyright Board (KECOBO) enforces this. Apps and sites of this kind also often carry malware.

## Decision

- Maiki does not connect to unlicensed streaming sources. This covers FebBox, Cinejoy and any similar service.
- The library holds only titles the property may show: titles it has licensed for public showing, its own videos,
  adverts and free or openly licensed content. TV settings already says "Only offer titles you are licensed to show
  this way".
- Guests get current films and series by **casting their own apps** (Netflix, YouTube, Showmax, Prime Video and so
  on) from their phone to the room TV. Each room has its own Wi-Fi key, new for every stay, so a phone reaches only its
  own room's TV ([guest-casting.md](../guest-casting.md), `server/lib/roomwifi.js`).

## Consequences

- No licence cost or legal risk for the streaming services guests use: each guest watches under their own account.
- The room TVs must be Google TV or Android TV (Chromecast built in). The property's Wi-Fi must give each room its
  own network; the pilot does this with UniFi private pre-shared keys.
- Some of the films already on the pilot's media server carry downloaded-release names (for example `YTS`,
  `GalaxyRG`, `WEBRip`). They must be licensed for public showing, or removed, before guests can see them.
- If a licensed film catalogue is wanted later (a distributor's hotel catalogue, or a pay-TV operator's hotel
  service), it can be added as another source of titles. That is a new decision.
