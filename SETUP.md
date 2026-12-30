# Setting up Maiki OS after install

Do this once the server answers ([INSTALL.md](INSTALL.md)). Everything here happens in the portal, in a browser, as
the platform admin. Each step is recorded in **Audit & security**, with who did it, when and from which machine.

Tick the boxes in [CHECKLIST.md](CHECKLIST.md) as you go.

## 1. First sign-in (the platform admin)

1. Open `https://<your domain>/`.
2. Sign in as `u_admin` with the first password that `vm-up.sh` printed.
3. Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and so on).
   Admins must use one.
4. **Save the eight recovery codes** in your password manager. Each works once, if the phone is lost.
5. Choose your own password. Maiki refuses common, guessable and earlier passwords.
6. Open **Audit & security** and press **Verify integrity**. It should say the trail is intact.

Add a **second platform admin** early (step 3), so one lost phone never locks the company out.

## 2. Properties

**Admin › Add property**, once per property:

- name, kind (hotel, serviced apartments, hostel, office, residential block, and so on), city and address;
- floors and rooms;
- internet links (the provider and which link is the main one).

Each property gets its own random payment-callback secrets. Nobody types or sees them.

## 3. People

**Admin › People › Add person** for each person, with the right role:

| Role | Who | Sees |
|---|---|---|
| Platform admin | Maiki's own administrators | every property, every setting |
| Property manager | runs one property | that property: rooms, people, finance, reports |
| Front desk | check-in, check-out, guest requests | that property's desk and rooms |
| Housekeeping | cleaning | that property's cleaning board |
| Technician | Maiki field staff | only the tickets they are sent to |

Each new person gets a temporary password to change at first sign-in. **Roles & access** shows and changes what each
role may do.

## 4. Support teams

**Admin › Teams**:

- **Central teams** (L1 service desk, L2 engineers, L3 platform) take Maiki technicians and reach every property.
- Each property's **on-site team** takes its manager, front desk and housekeeping.
- The first person in a team is its **lead** (hands out work, gets escalations). **Make lead** changes it.

## 5. Prices and the property checklist

**Prices & setup**, for each property:

1. Room types and rates, and what a stay includes.
2. Facilities (pool, gym, restaurant…) and their prices. Their opening hours and bookings are on the **Facilities** page;
   guests see what is open now.
3. Work through the property's **set-up checklist** on the same page until every line is done.

## 6. Rooms and guests

1. **Rooms** shows every room's state (ready, occupied, dirty, out of order).
2. At check-in the front desk gives the guest a **room code**. The guest opens the guest page on their phone, types the
   code, and can raise requests, see the bill and rate the stay. The code stops working at check-out.
3. **Cleaning** gets each room after check-out.

Guest and resident names, phones and emails are encrypted in the database with the master key.

## 7. Alerts

**My account** and **Admin**: each person chooses how they hear about tickets (inbox, push, SMS, WhatsApp).
SMS and WhatsApp stay printed-only (`log`) until the provider accounts exist; then set their keys on the server and
send yourself a test alert.

## 8. Equipment on each property (when it is installed)

Each of these needs something on the property's own network. Do them as the equipment arrives.

| What | Where in the portal | Guide |
|---|---|---|
| Network figures (equipment, VLANs, traffic) | **Network › Collector › Set up the collector** | [deploy/network-collector/README.md](deploy/network-collector/README.md) |
| Room hardware (key cards, meters) | **Rooms**, each room's hardware | [docs/room-hardware.md](docs/room-hardware.md) |
| Energy (solar, battery, generator) | **Energy** | [docs/commissioning.md](docs/commissioning.md), [docs/tbb-nova.md](docs/tbb-nova.md) |
| CCTV cameras | **Vision › Cameras**: **Site relay**, then **Add camera** and **Test connection** | [docs/connecting-cameras.md](docs/connecting-cameras.md) |
| Room and lobby TVs | **Media** | [docs/cctv-tv-enable.md](docs/cctv-tv-enable.md) |

CCTV and TV are off on the server until a property has its site relay box. Turning them on is in
[docs/cctv-tv-enable.md](docs/cctv-tv-enable.md).

## 9. Check the whole thing once

1. On a phone on mobile data, sign in as a front-desk person and raise a ticket. It appears on the PC without refreshing.
2. Attach a photo; open it again from another account that may see the ticket.
3. **Audit & security** shows both, with the phone's own address.
4. **Admin** shows the age of the last good backup.
