# Rooms rollout

## 1. Turnover and access

A repair request leaves the occupant in place. Use Start maintenance on an empty room to explicitly block allocation. If the room is occupied and needs to close, transfer the resident first. Unblocking sends the room through housekeeping.

## 2. Reservations and stays

Rooms now includes upcoming reservations, arrivals, waiting, in-house, departure, exception and seven-night views. Choose a room to book a future interval or check in a walk-in. Times use Africa/Nairobi. Overlaps are rejected. A departure and arrival can share a scheduled timestamp, but physical check-in requires checkout and cleaning. An open-ended legacy allocation blocks overlapping dates until a departure is recorded. Use Change departure to shorten or extend an active stay. Transfer keeps the stay reference and rate and sends the old unit for cleaning. Issue a fresh code on arrival or transfer.

## 3. Bed allocation

For new inventory use Prices & setup, Add a room, Allocation. Choose a room type with the per-bed nightly rate and maximum physical occupancy. A new shared room 501 can create units 501A, 501B and 501C. The parent is never sold separately. Devices are registered on A. Other modules that count room rows count bookable units, including beds. Existing rooms are not converted.

## 4. Cleaning

Prices and setup permission holders can select the turnover policy in Cleaning. Basic keeps the fast completion workflow. Standard requires a recorded start. Strict requires a start, submission and manager inspection. Maintenance assignment permission controls approval and reclean. Daily service does not release occupied rooms.

## 5. Billing

Issue a manual room charge from a checked-in stay or enable automatic billing under Rooms → Finance. The stay account and unpaid amounts follow a transfer. Physical checkout with an unpaid linked invoice requires a manager or administrator and a reason. The amount remains in the front desk outstanding list. Historical invoices without a verified stay link remain separate.

## 6. Review

Check Exceptions and Waiting each shift. Handover CSV lists room state, inspections, open repairs, stay references and dates without names. Recent ended stays and cancellations appear in room details. Calendar shows active and future allocations, not a historical occupancy report.

## Deployment

Back up the database before updating. Deploy the server and rebuilt client together. Migrations 031–033 preserve room assignments and existing arrival timestamps. Reconcile anonymous occupied stays, unknown departure times and affected future bookings with reception. The migration revokes old room portal codes because they lack stay ownership. Reissue codes for current stays. Previous room-only guest records remain available to authorised staff and are not linked to new guests.

## Phase 1 — Scheduled checkout

Before rollout, review all past and upcoming in-house departure times. The server checks on startup, including overdue stays from before the upgrade, and every minute thereafter (MAIKI_CHECKOUT_INTERVAL_MS, default 60000). Apply migration 034 with the normal server upgrade. No open browser is required.

Reception enters Nairobi time. Extend a stay before its deadline if the resident remains. Missing departure times require manual review under Exceptions, except for stays on monthly rent, which may stay open without a departure. Exceptions also lists overdue departures, missed arrivals and bookings in rooms under maintenance. A positive pending or failed linked invoice holds checkout until settlement or manual manager approval with a reason. Enter all charges before departure. The scheduler cannot detect unissued charges.

The system rechecks the current stay and departure under the room lock. Successful checkout records the processing time, revokes guest portal access, retains future bookings, sends the unit to Cleaning and records a system checkout in the audit log. The scheduled time does not prove physical vacancy. Housekeeping should confirm vacancy before entry and contact reception if the resident remains. Normal cleaning and inspection rules still apply.

## Phase 2 — Shift handover

The front desk shows departures within the next hour and overdue stays, linked to room details. Staff with payment access can see balance holds. Handover CSV includes checkout status. The Rooms header separates physical rooms from sellable units where beds are allocated individually.

## Phase 3 — Housekeeping and shared maintenance

Deploy migration 035 with the server and client. Each new turnover goes to an enabled housekeeping account at that property with the fewest pending and active cleans. Scheduling does not consider shifts or presence. With no eligible account the room stays unassigned. Existing queued rooms can be assigned manually. Under Cleaning, managers with maintenance assignment permission can reassign or clear pending work. Assigned to me filters the queue. Assignments guide the team, and another authorised cleaner can still start an unstarted job. Start records the actual worker.

Before completing a clean, optionally record the condition of bedding, furniture, fixtures and appliances. Missing or damaged items require notes and create one repair request per checklist. The checklist is visible through inspection and retained in audit history. It does not change the cleaning policy, block the room or charge the resident. Report unsafe conditions to reception for an explicit block.

From a bed's room panel, use Maintenance for all beds to block a shared room together. Occupancy or an independent block prevents the entire change. Future bookings remain scheduled for reception to review. Release the shared block together to return all beds to cleaning. Single-bed maintenance remains separate.

## Phase 4 — Guests (the guest book)

Back up the property database. Deploy migration 036, the API and rebuilt staff portal together. Existing stays retain their original names. They are never matched automatically. Front-office staff can use Rooms → Guests. Directory searches use the selected property and return up to 50 profiles per page.

Semesters were removed on 2027-01-02 (migration 064). Every booking, group booking and waiting-list entry takes its own arrival and departure, and a longer stay is lengthened with **Extend** on the room. The old semester tables stay in the database, unused, so nothing recorded is lost.

1. Register a guest or download the CSV template under Import CSV. Use one line per guest, up to 250 records. Keep the columns in template order: reference, name, phone, email. The reference and name are required. Preserve leading zeroes in spreadsheet IDs. References are uppercased and unique within the property. Review flagged rows before confirming. A rejected batch creates no profiles.
2. Select a profile to update contact details. No programme or institution is kept (lists made with the old five-column template still import; that column is dropped). The reference remains fixed. Existing stays retain the name recorded at booking. For an unlinked reservation or current stay, verify identity and use Link existing stay. A linked stay cannot be reassigned to another guest through this screen.
3. **Check in now** for a guest at the desk (the first option on a profile): the departure starts at 10:00 tomorrow (change it, or clear it for an open stay on monthly rent), then pick a room. Only clean, empty rooms that are free until the departure are listed. One step checks the guest in and links the stay to the profile.
4. **Book a room** for one guest: choose the arrival and, if known, the departure (Nairobi time), then a free room or bed. Standard room availability and guest overlap checks apply. Complete physical check-in through Rooms. In the room panel, **Check in** and **Book** also start with the usual departure filled in, and a greyed-out button says what is still missing. Importing profiles does not reserve inventory or issue invoices.
5. To keep a guest longer, use **Extend** on the room. The stay keeps its ID, invoice links, guest access rules and rate. For breaks, create a separate reservation.

For verification, run the Rooms API suite and SQLite upgrade rehearsal. After building the client run `node --no-warnings server/test/test_residents_ui.js` with Playwright Chromium installed. The browser test uses demo data in memory.

## Phase 5 — Stay finance

Back up before applying migration 037. Rebuild and deploy the client alongside the API. Existing stays remain on manual billing. Previously paid invoices retain their paid value without inventing historical cash receipts. Use Rooms → Finance with front-office and payment viewing permissions. Payment recording requires invoice permission.

* Managers and administrators can enable automatic billing for an active stay without prior accommodation charges. Review the catch-up total before activating. Nightly billing posts a minimum of one night at the booked rate and all completed nights since arrival. The checkout scheduler posts subsequent completed nights after Nairobi midnight, recovers missed runs and caps billing at scheduled departure. A balance hold does not add nights. Extend stays explicitly.
* **Monthly rent** (long stays, tenants, staff housing) posts the first month at once, then one month each time the check-in day comes round (a 31st becomes the month's last day), until the scheduled departure. Each month posts once, even if two billing runs overlap. Checkout waits while a started month has not been posted. A new stay requires its own billing choice. Stopping automation preserves posted charges and leaves the stay on manual billing.
* Record completed cash or bank transactions with unique evidence references. Partial receipts reduce the balance. Deposits are held separately and remain returnable after departure. Managers record external deposit returns and refunds. Refunds require a paid invoice with sufficient recorded receipts, affect net receipts and leave that invoice settled. These records do not send funds.
* Reconciliation covers stay-linked movements recorded since migration. Review provider attempts and compare references with external statements. Export the Nairobi day's CSV. A manager closes a past day once, entering verified net cash movement and explaining differences. The snapshot covers the posting date. Later confirmations appear on their recording day.
* The outbound mobile integration is a simulator. Production refuses mobile initiation until a live adapter is installed. Demo callbacks can settle demo invoices and appear separately from collected funds. Provider tests use local signed fixtures. Real provider statement matching, payout execution and PostgreSQL rollout verification remain outstanding.

Run `npm run test:finance` from server. Build the client before running `node --no-warnings server/test/test_residents_ui.js` from the project root.

## Phase 6 — Room equipment and key verification

Deploy migration 038 and follow the [room gateway pilot](room-hardware.md). Rooms shows mapped equipment, occupancy exceptions and manual key verification tasks. Energy shows reporting room meters separately from the property inverter. Access changes and equipment controls remain with the installed systems.

## Phases 7 through 14

Back up the database and rehearse the upgrade on a copy. Finish queued technician actions in the original tab before updating. The new version uses per-account keys and cannot determine the owner of legacy queued actions. Apply migrations 039 through 042 in order and deploy the client and server together. For rollback, restore the matching application version and database backup together. Reconcile writes made since the backup before reopening.

### Reports and overview

Open Reports and select a property and date range. Occupancy tracking starts when the baseline runs. Earlier days show no occupancy figure. Compare the latest day with Rooms and spot-check transfers, maintenance and shared rooms. A shared room with any occupied bed counts as one occupied room. Bed occupancy is reported separately. The report uses Nairobi day boundaries and the current state for today. Posted charges and the estimated value of blocked capacity are separate from cash collected. Review actual repair costs before recording them. Excel XML, CSV and print are available.

The overview shows preview lists alongside totals. Urgent units have a pending arrival due within two hours or overdue and are still occupied, under maintenance or being cleaned. The overview refreshes this check every minute while visible and when room events arrive. Review the calendar and confirm physical departure before entering. The alerts do not move guests or release beds.

### Allocation and resident requests

In Rooms, open Guests and choose Group booking. Choose the group's arrival and departure (the departure may stay open), then paste up to 100 pairs of guest reference and unit number, separated by commas or tabs, without headings. Preview and verify names before reserving. All reservations are checked again together. An error leaves the batch unsaved. Physical check-in and billing remain separate.

For a guest without a room, open the profile, choose the dates and join the waiting list. Preferences are notes for staff. The list is ordered by request time, drops entries whose departure has passed and reserves no capacity. The same guest cannot wait twice for dates that meet, nor for dates they are already booked on. Booking the guest for dates that meet an entry removes it; an entry is withdrawn from the list by its own Withdraw button.

The guest phone shows the scheduled departure and accepts requests for extensions, transfers and visitors. The room code may be shared. Keep private records and financial statements off this screen. Reception checks requests under Rooms. Update the stay through the normal controls before marking a request handled. Pending requests do not delay automatic checkout. Verify the visitor and host consent in person before admission. Record exit even if the host has since checked out. The register does not operate physical locks. Agree on visitor data retention before use. Records currently remain in the database.

### Staffing, reliability and portfolio review

Under Cleaning, supervisors can pause assignments for 1 to 24 hours or resume immediately. Existing work remains assigned. Reassign it manually when necessary. If nobody is available, incoming work remains unassigned.

On the technician page, keep the tab open while actions are queued. Rejected actions stop the queue. Check the job before retrying because a response can be lost after the server accepts a write. Discard only after reviewing the action. The queue survives reloads in the same tab. Closing the tab can erase it.

Super admins can compare current room and bed counts across properties in Reports. Each shared bed counts as one inventory unit in this table. The live snapshot is independent of the historical date filter.

### Verification and remaining work

From the project root, run `npm run test:finance --workspace @maiki/server`, then `npm run build --workspace @maiki/client`, then `npm run test:hardware --workspace @maiki/server`. The hardware suite uses fixtures.

- Rehearse PostgreSQL migration and tenant isolation on a staging copy. Reconcile report totals against on-site records.
- Verify payment integration with live provider contracts and statements before enabling mobile collection.
- Commission the gateway with actual lock and submeter interfaces. Validate outage procedures and verify physical access on site before enabling any future hardware control.
- Validate NOVA readings against installed equipment. Passing a simulated feed does not establish live accuracy.
