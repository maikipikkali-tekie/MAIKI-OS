# Maiki OS go-live checklist

Tick each box (`[x]`) as it is done, and write the date and your initials at the end of each section. A section is
finished only when every box in it is ticked. Details for each step are in [INSTALL.md](INSTALL.md) and
[SETUP.md](SETUP.md).

## A. Before the install

- [ ] The server is ready: Ubuntu 24.04, 2 processors, 4 GB memory, 40 GB disk or more
- [ ] SSH works from your PC, with a strong password or a key
- [ ] The domain points at the server (or the private name is in each PC's hosts file)
- [ ] Ports 80 and 443 reach the server from where people will use it
- [ ] A password manager is ready for the master key, the backup key and the recovery codes
- [ ] `git status` in `E:\MAIKI OS 2026` says "nothing to commit"

Done on ________ by ______

## B. Install

- [ ] Package made with `git archive` (INSTALL.md step 1)
- [ ] Package copied to the server and unpacked
- [ ] `vm-up.sh` finished with "Maiki OS is running"
- [ ] First `u_admin` password written down (it is shown once)
- [ ] `MAIKI_MASTER_KEY` copied into the password manager
- [ ] `MAIKI_NEVER_BLOCK` emptied on a real server
- [ ] `MAIKI_DEV_LOGIN=0` and `MAIKI_PAYMENT_SIMULATOR=0`
- [ ] `bash security-gates.sh preflight` passes
- [ ] `https://<domain>/v1/health` answers `"status":"ok"`
- [ ] `bash security-gates.sh live` passes (public domain only)

Done on ________ by ______

## C. Backups

- [ ] `backup.sh --nightly` run: one checked backup now, then every night
- [ ] `backup.sh --health` says the last backup is good
- [ ] Off-site storage set up, at a different company from the server
- [ ] age key made on your PC; the secret line kept in the password manager **and** on paper, away from the server
- [ ] `backup.sh --offsite-test` passes, then a real backup ends with "Off-site: off-site copy in …"
- [ ] Restore drill run (`drill.sh --latest-offsite`). Time taken: ______ minutes (must be well under 2 hours)
- [ ] **Admin** page shows the backup age and the drill

Done on ________ by ______

## D. First admin

- [ ] Signed in as `u_admin`
- [ ] Authenticator app set up
- [ ] Eight recovery codes saved in the password manager
- [ ] Own password chosen
- [ ] **Audit & security › Verify integrity** says the trail is intact
- [ ] A second platform admin added, with their own authenticator

Done on ________ by ______

## E. Each property

Copy this section once per property.

Property: ______________________

- [ ] Added in **Admin › Add property** (kind, city, address)
- [ ] Floors and rooms entered; the count matches the building
- [ ] Internet links entered, main link marked
- [ ] Manager, front desk and housekeeping added in **Admin › People**
- [ ] Each person signed in once and changed their password
- [ ] On-site team set in **Admin › Teams**, with its lead
- [ ] Room types, rates and facilities in **Prices & setup**
- [ ] Facility opening hours in **Facilities**
- [ ] The property's set-up checklist on **Prices & setup** fully done
- [ ] A test check-in: room code given, the guest page opens on a phone with it
- [ ] A test check-out: the code stops working, the room goes to **Cleaning**
- [ ] A test ticket from the guest page reaches the on-site team

Done on ________ by ______

## F. Central support

- [ ] Maiki technicians added (role Technician)
- [ ] L1, L2 and L3 central teams filled, each with a lead
- [ ] A ticket sent to a technician opens on their phone in the tech app, and only that ticket
- [ ] Alerts: each person chose how they hear about tickets
- [ ] SMS and WhatsApp keys set and a test alert received (or noted: still printed-only)
- [ ] Email codes for lost phones: SMTP set and a test code received (or noted: not set)

Done on ________ by ______

## G. Equipment on site (as it arrives)

Mark a line "n/a" if the property does not have it yet.

- [ ] Network collector installed on the property's box; **Network › Collector** says "Collector reporting"
- [ ] Each switch and router answers in `collector.js --check`
- [ ] Room hardware gateway listed in `MAIKI_ROOM_SITES`; a key card test works
- [ ] Energy feed listed in `MAIKI_NOVA_SITES`; **Energy** shows live readings
- [ ] Site relay box set up (`relay-setup.sh`) for CCTV and TV
- [ ] **Vision › Cameras › Site relay** saved and its status is OK
- [ ] Each camera added with **Test connection** passing, set to H.264
- [ ] Camera recording days set to what the relay's disk can hold
- [ ] `vision` (and `media` for TVs) removed from `MAIKI_MODULES_OFF`, app restarted
- [ ] Each room TV paired and showing the welcome screen

Done on ________ by ______

## H. Last checks before real guests

- [ ] From a phone on mobile data: sign in, raise a ticket, see it on the PC without refreshing
- [ ] A ticket photo opens for someone allowed to see the ticket, and not for someone who isn't
- [ ] **Audit & security** shows those actions with the phone's own address
- [ ] Uptime check on `https://<domain>/v1/health` every minute, alerting by SMS or email
- [ ] `bash security-gates.sh zap` passes, or each warning is accepted with a reason
- [ ] An independent penetration test is booked before real payments
- [ ] Everyone who will use it knows who to call when it is down

Go-live approved on ________ by ______
