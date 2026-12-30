# Moving to the system server

This is the plan for putting Maiki OS on the real system server. It is prepared, not done. Do it once the server
exists and [CHECKLIST.md](CHECKLIST.md) section A is ticked.

## What moves, and what does not

| | Moves | Why |
|---|---|---|
| The code | yes, from `E:\MAIKI OS 2026` | the final, reviewed copy, with its own history |
| The test VM's data (test properties, people, tickets, photos) | **no** | it is test data; the system server starts empty |
| Settings and secrets | **no**, made new on the server | a new server gets its own master key and database passwords |
| CCTV and TV | off until each property has its relay box | they need equipment on the property's own network |

The test VM (`maiki.internal`) keeps running as the rehearsal box. Try upgrades there first.

## Steps

1. **Freeze the code.** In `E:\MAIKI OS 2026`, `git status` says "nothing to commit". Note the commit:
   `git log -1 --oneline` → ______________.
2. **Install** with [INSTALL.md](INSTALL.md), steps 1 to 5, on the system server.
3. **Back it up** before anyone uses it: INSTALL.md step 6, then a restore drill.
4. **Set it up** with [SETUP.md](SETUP.md): first admin, properties, people, teams, prices.
5. **Test it** with [CHECKLIST.md](CHECKLIST.md) section H.
6. **Tell people** the address, and give each person their first password in person or by phone, never in a group chat.

## If you do want to keep the VM's data

Only for data worth keeping (not test data). It needs the VM's `MAIKI_MASTER_KEY`, or nobody's authenticator and no
guest details open after the move. Follow [DEPLOY.md](DEPLOY.md), "Move to a real server":
backup on the VM → copy → `vm-up.sh` on the new server → put the old master key in → `restore.sh`.

## Going back

Nothing changes on the VM during the move. If the system server has a problem in the first days:
1. tell people to use the VM's address again (reachable from this PC's network, or on the internet while `go-online.sh` is on);
2. fix the system server;
3. move again. Anything entered on the VM in the meantime would need its own data move (above).

## Later upgrades

Make each change in `E:\MAIKI OS 2026`, run the tests, commit, try it on the VM, then on the system server:
[DEPLOY.md](DEPLOY.md), section 7 (upgrades and rollback). The database moves forward by itself at start-up;
back it up first.
