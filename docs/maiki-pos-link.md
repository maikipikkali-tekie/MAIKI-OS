# The Maiki POS link

Maiki OS keeps the building: rooms, guests, check-in and check-out, room codes, cleaning, technicians.
Maiki POS (its own app, `E:\MAIKI POS 2026`) keeps the money: room bills, the kitchen and bar, payments, M-PESA, cash-ups, payroll and KRA.
One signed link per property joins them. The full how-to for managers is in Maiki POS: `docs/MAIKI-OS-LINK.md`.

## Setting it up

1. **In Maiki OS**, an admin opens **Admin → Maiki POS link**, enters the Maiki POS address (for example `https://192.168.100.8:5280`)
   and presses **Make the link**. You confirm it's you, then Maiki OS shows four things **once**: its address, the link ID (`lnk_` and
   12 letters and digits), the property ID and the secret.
2. **In Maiki POS**, open **Settings → Connections → Maiki OS · rooms and guest page**. Choose **Live**, fill in the four fields and save.
3. Press **Test the link** on either side. Then press **Sync now** in Maiki POS.

The link ID never changes. **New secret** gives a new secret for the same link ID: type it into Maiki POS again.

## What crosses the link

| Maiki POS asks Maiki OS | Maiki OS asks Maiki POS |
|---|---|
| `GET /v1/link/hello`: the property and how many rooms | `GET /api/v1/link/hello`: the test button |
| `GET /v1/link/rooms`: number, floor, type, rate, beds | `GET /api/v1/link/balance?stay=`: what is owed, before a check-out |
| `GET /v1/link/stays`: in house, and left in the last 3 days | `POST /api/v1/link/ping`: rooms or stays changed, pull them now |
| `GET /v1/link/cleaning?since=`: rooms cleaned, for commission | `GET /api/v1/link/menu`, `…/image?id=`: the guest page menu |
| `GET /v1/link/staff`: name, role, phone, active (no sign-in details) | `GET /api/v1/link/orders?stay=`, `POST …/order`: guest orders |

- **Check-out:** if anything is owed on the Maiki POS room bill, or Maiki POS does not answer, reception is stopped. A manager can still
  check the guest out with a reason, which goes into the audit trail.
- **Guest orders:** the room page gets an **Order** tab only where the link is on with guest ordering. Prices come only from Maiki POS, an
  order can only go on the guest's own stay, at most 20 an hour.
- **Off:** with no link, or `MAIKI_MODULES_OFF=pos`, check-out and the guest page work exactly as before.
- **Switch the link off (admins):** **Admin → Maiki POS link → Switch the link off**, for a property that does not use Maiki POS yet,
  or while Maiki POS is down for a long time. It asks you to confirm it's you and goes into the audit trail (`pos_link.off`,
  `pos_link.on`). While it is off, check-out no longer asks Maiki POS, guests cannot order, and Maiki POS's requests are refused.
  The link ID, secret and address are kept, so **Switch the link on** brings it straight back. Saving the address never switches it
  back on by itself. Only admins see the panel; managers and front desk cannot switch it.

## Safety

- Every call, both ways, carries `X-Maiki-Key` (the link ID), `X-Maiki-Time`, `X-Maiki-Nonce` and `X-Maiki-Signature`:
  HMAC-SHA256 of the method, path, time, nonce and the body's SHA-256. More than 5 minutes off, or a nonce seen before, is refused.
- Every answer carries `X-Maiki-Reply`, so an answer cannot be forged on the way back.
- A request that fails any check gets a plain 404, whichever check it failed.
- The secret is sealed with the master key, and is never shown again after it is made.
- Saving the link needs a fresh sign-in, and is audited (`pos_link.save`), as are tests and guest orders.
