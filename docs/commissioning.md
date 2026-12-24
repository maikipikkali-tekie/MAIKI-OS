# Commissioning a property: energy feed and mobile money

For the installer and the property's manager, on site, before the property goes live on Maiki OS. Work through it with the person who runs the server, because the settings are typed on the server, never sent in a chat. Tick each line, and write the date, your name and anything odd at the end.

## Before you go
- [ ] The property is set up in Maiki (Admin, Add property) and you have its property ID, e.g. `prop_kilimani`.
- [ ] You have the NOVA station ID, the inverter and logger models, and their firmware versions.
- [ ] You have a read-only feed for the station: either the installer's gateway on the site network, or an endpoint and token from TBB. The NOVA app's own sign-in page cannot be used as a feed.
- [ ] Rehearse once with the simulator on a laptop, so you know what each fault looks like in Maiki:
  ```sh
  node server/scripts/nova-sim.js --site A --token practice
  # in another window, change the fault while Energy is open:
  curl -X POST http://127.0.0.1:9080/control -d '{"fault":"grid-down"}'
  ```
  `GET http://127.0.0.1:9080/control` lists all 20 faults.

## 1. Energy feed (TBB NOVA)
**Connect**
- [ ] The person running the server adds the site to `MAIKI_NOVA_SITES` (docs/tbb-nova.md), restarts the app, and confirms that only one copy of the app is polling.
- [ ] Energy, on the property, shows **current** readings within 30 seconds.

**Compare, at the same minute, Maiki against the NOVA app and the meters.** Do it twice: once in sun, once after dark.
- [ ] Solar matches. Watch for a 1000× error from kW vs W: the feed itself cannot reveal it, so a wrong `scale` passes every automatic check.
- [ ] Battery: positive means discharging. Check the direction while it is charging.
- [ ] Grid: positive means importing.
- [ ] State of charge, in %.
- [ ] Load, and that the inverter output and the heat pumps are not counted twice.
- [ ] Is a reading for the whole site, or for one phase or one inverter? Write down which.
- [ ] The logger's real upload interval. Write it down: a faster dashboard cannot make it upload faster.

**Faults, on the real equipment, where it is safe to do so**
- [ ] Unplug the logger's network: Energy shows **Feed offline or invalid** within a minute, and readings disappear rather than freeze.
- [ ] Plug it back: readings return by themselves.
- [ ] Mains off, if the property allows a short test: **Grid unavailable** appears. Only if the feed sends `gridUp`, since a zero grid reading alone proves nothing.
- [ ] An inverter fault, if one can be raised safely: **Inverter fault** appears.
- [ ] Set the low-battery level for the site (`lowBatteryPct`, default 20 %) with the manager.
- [ ] The logger clock is right, to within a minute. A logger ahead of time is refused, and one behind looks stale.

## 2. Mobile money (sandbox first)
In this version the adapters talk only to the providers' **sandboxes**. Sandbox money is not real: Maiki records it as simulated and leaves it out of every Finance total. Going live with real money is a later, separate decision.

**Settings**, typed on the server in `MAIKI_PAYMENT_SITES` (JSON on one line, keyed by property ID):
```
MAIKI_PAYMENT_SITES={"prop_x":{"mpesa":{"adapter":"daraja","shortcode":"174379","passkey":"…","consumerKey":"…","consumerSecret":"…"},"airtel":{"adapter":"airtel","clientId":"…","clientSecret":"…"}}}
```
- [ ] The keys come from the Daraja portal and the Airtel Africa developer portal, and are typed straight into `deploy/.env.production` on the server. They are never sent in a chat, an email or a photo.
- [ ] `MAIKI_APP_URL` is the public https address. Each property's M-Pesa callback address is made from it plus a secret part, so nobody can guess it.
- [ ] On a server with `NODE_ENV=production` (the staging box), also set `MAIKI_PAYMENTS_SANDBOX=1`. Never set it on the live server.
- [ ] Restart the app, and run the preflight: `bash deploy/security-gates.sh preflight`.

**M-Pesa (Daraja sandbox)**
- [ ] Take a payment for a small bill with the sandbox test phone. The prompt arrives, the PIN is entered, and the bill turns paid within a minute.
- [ ] Cancel one on the phone: the bill shows failed and can be paid again.
- [ ] Ignore one: after 15 minutes it shows **timed out**, and the next night's reconciliation asks again.
- [ ] Finance, Mobile money, **Run now**: no issues.

**Airtel Money (Airtel Africa sandbox)**
- [ ] The same three: paid, failed, ignored.

**Check what cannot be faked**
- [ ] A callback sent by hand to the callback address does not mark a bill paid. Maiki pays only on its own question to the provider.
- [ ] A bill with cents cannot be sent to M-Pesa, which takes whole shillings. Maiki says so.

## 3. Sign-off
| Item | Result | By | Date |
|---|---|---|---|
| Energy readings match the NOVA app and the meters | | | |
| Energy faults seen as expected | | | |
| M-Pesa sandbox: paid, failed, timed out | | | |
| Airtel sandbox: paid, failed, timed out | | | |
| Reconciliation clean | | | |

Anything odd:
