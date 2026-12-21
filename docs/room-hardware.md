# Room equipment pilot

## What is connected

Maiki OS reads a property gateway using HTTPS GET. A local bridge on the same server may use HTTP on 127.0.0.1 or ::1. There is no vendor-specific door protocol or control endpoint. The gateway must translate the actual equipment protocol into the contract below. The [NOVA property monitor](tbb-nova.md) remains separate. A site inverter total cannot identify individual room consumption.

## Prepare a pilot

1. Record the property ID, physical room numbers, door controller and lock models, submeter models, and read-only interface documentation. Obtain a redacted example response and confirm that the gateway supports one request every 15 seconds. Verify the physical circuits and that no meter is counted twice.
2. Back up the database and deploy migration 038, the server and rebuilt portal together. Keep one collector instance per site. Use an isolated pilot property to check mappings before adding the remaining rooms.
3. Install a server-only environment variable named `MAIKI_ROOM_SITES`. Use one JSON object keyed by property ID. This example contains placeholders.

```json
{
  "prop_example": {
    "url": "https://gateway.example.invalid/rooms",
    "siteId": "campus-a",
    "token": "replace-with-read-only-token",
    "vacantKw": 0.3,
    "rooms": {
      "501": {"meter":"M501","smart_lock":"L501","wifi_ap":"AP501","tv":"TV501"},
      "502": {"smart_lock":"L502"}
    }
  }
}
```

For environment files keep the JSON on one line. Store credentials on the server only. The optional token is sent as a bearer token. Each device ID must be unique within a property. For beds 501A and 501B, use the shared physical room 501. Do not map the same circuit to each bed. Restart the server after configuration changes. Invalid configuration stops startup. To remove the integration, restore the previous environment configuration and restart. Reconcile outstanding key tasks first.

## Gateway response

Return JSON up to 4 MiB with an exact string site ID and a devices array. Each device needs its own measurement timestamp with a timezone. Replace example times with actual observation times. A gateway refresh must never replace an old observation time with the current time.

```json
{
  "siteId":"campus-a",
  "devices":[
    {"id":"M501","kind":"meter","at":"2026-12-21T10:12:03+03:00","status":"online","kw":0.52,"kwhToday":3.41},
    {"id":"L501","kind":"smart_lock","at":"2026-12-21T10:12:02+03:00","status":"online","locked":true,"batteryPct":82},
    {"id":"AP501","kind":"wifi_ap","at":"2026-12-21T10:12:00+03:00","status":"online"},
    {"id":"TV501","kind":"tv","at":"2026-12-21T10:12:01+03:00","status":"offline"},
    {"id":"L502","kind":"smart_lock","at":"2026-12-21T10:12:02+03:00","status":"fault"}
  ]
}
```

* Status accepts online, offline or fault. Online meters require non-negative numeric kW. Optional kWh today is a meter-provided Nairobi calendar-day total. No measurement is estimated or converted to a charge.
* Lock battery is an optional number from 0 to 100. The low battery threshold is 20%. Optional locked is a boolean reported by the controller. It does not confirm that a particular guest credential works or has been revoked.
* The collector rejects duplicate device IDs, mismatched kinds, future times over five seconds ahead and backwards timestamps. Missing devices, failed polls and readings at least 120 seconds old supply no live values. The previous timestamp can remain on screen. Refreshing the portal cannot improve the device sampling rate.
* Live readings, alert counters and last timestamps are in memory. Restarting the collector resets them. Key verification records and inbox notifications persist. The aggregate is limited to reporting room meters. A configured room meter disables demonstration energy data for that property.
* Staff need Rooms access. Power readings also require Energy viewing permission. Lock position requires front-office or room maintenance permission. Front-office staff confirm physical key checks. The property manager and property administrator inbox receives equipment alerts after three consecutive polls of the same issue. More than five new issues are grouped. A high-load warning requires every unit to be vacant and demand at or above vacantKw.

## Verify operations

1. Compare the displayed room number, kW, daily kWh, battery and lock status against the controller and meters at the same instant. Check zero load and an occupied shared room. A physical room appears once in Energy.
2. Disconnect the test feed and confirm live values disappear. Reconnect it, stop advancing a test timestamp and confirm it becomes stale. Review alert recipients and verify recovery before rollout.
3. Check in a test resident. Reception issues the key in the installed lock system and confirms that step in Rooms. Verify access separately at the door. Existing stays from before commissioning require a manual review.
4. Move the test resident between beds in the same room. The physical credential stays with the resident. Transfer to a different door and verify the old key is revoked and the new one issued. Test manual and scheduled checkout. Revoke only the departing resident's credential. Another bed may still be occupied.
5. During outages follow the property’s existing physical access procedure. Never rely on a portal checkout, a task acknowledgement or an occupancy flag to guarantee that a door changed state. No automation here locks or unlocks a door, cuts power or changes a safety circuit.

Run the client build followed by `npm run test:hardware --workspace @maiki/server` with Playwright Chromium installed. The tests use local fixtures and do not certify any installed hardware.
