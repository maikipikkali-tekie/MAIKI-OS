# Connecting other apps to Maiki OS

For property admins. Open **Integrations** in the portal. Managers can see what is connected. Only admins can connect apps, make API keys and add webhooks, and Maiki asks for your password again before each of those.

Maiki works with other apps in two directions:

| Direction | What it does | Where |
|---|---|---|
| **In** | Maiki fetches information on a schedule | Integrations → **Add an app** |
| **Out, when asked** | Another app reads from Maiki with a key | Integrations → **API keys** |
| **Out, as it happens** | Maiki tells another app or a team channel | Integrations → **Webhooks** |

Personal details never leave through any of these: no guest names, phone numbers, emails, or anything a guest or staff member wrote.

## Bringing information in

| App | What you enter | What you get |
|---|---|---|
| **Weather** | The property's latitude and longitude (in a map app, press and hold on the property) | The weather now and for three days, with hours of sun for the solar forecast. Free, no account. |
| **Exchange rates** | Your currency (KES) and the ones you want (USD, EUR, GBP…) | Today's rates, refreshed every few hours. Free, no account. |
| **Booking channel calendar** | The channel, the room number and the channel's calendar (.ics) export address | That room's bookings from the channel. A booking that overlaps a Maiki stay in the same room is raised at once to admins, managers and front desk as **Double booking**. |
| **Team calendar** | A Google, Outlook or Apple calendar's secret iCal address | Events such as conferences and functions |
| **Any app with a JSON address** | The address, a token if it needs one, and the values to keep (a label and a path such as `data.price`) | Those values, on the page, updated on a schedule |
| **UniFi room Wi-Fi keys** | The UniFi console's address on the property network, its API key, the site, the guest Wi-Fi's ID and each room's network ID | A Wi-Fi key per room, new for every stay, so guests can cast their own apps to their own room's TV. This is the only one that connects to the property's own network (private addresses only). See [guest-casting.md](guest-casting.md). |

To find a channel's calendar address:
- **Airbnb**: the listing → Availability → Connect calendars → Export calendar.
- **Booking.com** extranet: Rates & availability → Sync calendars → Export.
- **Google Calendar**: Settings → the calendar → Secret address in iCal format.

Saved addresses and tokens are sealed. Nobody can see them again, not even admins; to change one, enter it again.

**Update now** fetches straight away, and **History** shows the last runs. After three failures in a row the managers get a message. Maiki only connects to addresses on the public internet: it refuses the server itself, the property's own network and redirects.

## Letting other apps read from Maiki: API keys

1. **API keys** → give the key a name (for example "Accounting (Zapier)").
2. Tick what it may read: rooms and occupancy, bookings, tickets, invoices, or the bookings calendar.
3. Copy the key. **It is shown only once.**

A key only reads, only at this property, and is limited to 120 calls a minute. **Revoke** stops it at once.

The other app sends the key as `Authorization: Bearer mk_…` to:

```
GET /v1/open/rooms           room numbers, floors and states
GET /v1/open/occupancy       rooms by state and stays in house
GET /v1/open/bookings?from=2027-01-01&to=2027-01-31
GET /v1/open/tickets?since=2027-01-01
GET /v1/open/invoices?since=2027-01-01
GET /v1/open/calendar.ics?key=mk_…
```

**Accounting (QuickBooks, Xero, Zoho Books, Sage).** In Zapier or Make, combine an API key with the invoices scope and a webhook for **An invoice was made**. Each new invoice then becomes a sales entry in the accounting app. There is no direct sign-in link to these apps yet.

**Google Calendar and Outlook.** Make a key with the calendar scope, then add the calendar link Maiki shows: in Google Calendar, Other calendars → From URL. It lists bookings by room, never names.

**Blocking a booking channel.** Add `&room=109` to the calendar link and import it into that room's listing on the channel. Maiki's bookings then show there as **Not available**. Channels refresh imported calendars on their own schedule, often every few hours, so a booking can still slip through in the meantime. Maiki's double-booking alert is there for that case.

## Telling other apps what happened: webhooks

1. **Webhooks** → choose where to send.
2. Paste the address and tick the events.
3. Use **Send a test** to check it arrives.

| Send to | How to get the address |
|---|---|
| **Slack** | Apps → Incoming Webhooks → Add to a channel. The address must start with `https://hooks.slack.com/`. |
| **Microsoft Teams** | The channel → Workflows → "Post to a channel when a webhook request is received". |
| **Google Chat** | The space → Apps & integrations → Webhooks. |
| **Discord** | Channel settings → Integrations → Webhooks. |
| **Any app** (Zapier, Make, n8n, your own system) | The app's "catch hook" address. Maiki sends signed JSON, and the signing secret is shown once. |

The events you can choose:
- a ticket opened, changed or closed
- a booking made or cancelled
- check-in and check-out
- a guest request
- an invoice made
- payments checked
- an energy alert
- a double booking
- an integration that stopped updating

Each message carries numbers, rooms and states only.

A webhook that keeps failing is paused and the managers are told; **Switch on** starts it again.

**Checking the signature** (any-app format): compute HMAC-SHA256 of `X-Maiki-Timestamp + "." + body` with the secret, and compare it with the hex after `v1=` in `X-Maiki-Signature`. Refuse a timestamp more than five minutes old.
