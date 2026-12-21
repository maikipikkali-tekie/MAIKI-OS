# Phase 15 deployment and recovery

## Release checks

Use Node 22.13 or newer and install the locked workspace dependencies and Playwright Chromium. Run these commands from the repository root against test fixtures, with production credentials and hardware configuration unset.

```sh
npm run build
npm test
npm run test:finance --workspace @maiki/server
npm run test:readiness --workspace @maiki/server
npm run test:hardware --workspace @maiki/server
npm run test:ui --workspace @maiki/server
```

The readiness suite runs the PostgreSQL schema and migrations in PGlite, tests a restricted role, restores an SQLite snapshot and runs 256 authenticated local reads with 16 concurrent clients against a demo property. Measure production capacity separately with representative data, physical storage, network latency and write traffic. Also run staging checks against the actual PostgreSQL server version, app role and connection pool. The existing PostgreSQL test helper drops and recreates its named test databases. Use a dedicated disposable test cluster.

Deploy migration 043 before enabling the updated client. The indexes cover arrival searches, per-unit stays and reception queues. Allow for index creation time on large properties.

## Automated SQLite recovery

Set MAIKI_BACKUP_DIR to a protected absolute directory outside the application and static web roots, preferably on separate storage. MAIKI_BACKUP_HOURS defaults to 24 and accepts 1 to 168. Configure one scheduler per database. It starts a worker at startup and on this interval, skipping overlapping runs. No snapshots run automatically until the directory is configured.

Run the following from the server directory with the same SQLITE_PATH and MAIKI_UPLOADS_DIR settings as the service.

```sh
node db/backup.js "BACKUP_ROOT"
node db/backup.js --health "BACKUP_ROOT"
node db/backup.js --verify "SNAPSHOT_DIRECTORY"
node db/backup.js --restore "SNAPSHOT_DIRECTORY" "NEW_RECOVERY_DIRECTORY"
```

Each snapshot directory has a manifest, maiki.db and any referenced ticket photos, uploaded media and saved camera frames. Keep the directory together. Verification checks SQLite integrity, foreign keys and file hashes. The manifest detects accidental corruption. Restrict access to prevent replacement of the manifest and its files. Archive external media folders, configuration and encryption keys separately. Keep recovery keys apart from database copies.

Monitor the health command's exit code. A missing snapshot, a verification failure or a snapshot older than the configured interval plus 15 minutes gives a nonzero result. Review worker errors and disk space. Failed jobs can leave hidden partial directories. No automatic deletion is enabled. Set storage retention and off-site replication according to the institution's policy, including visitor records and camera evidence.

Restore drills use a new destination. Stop writes before production cutover, retain the previous installation, check the recovered database and uploads in isolation, and reconcile bookings and payment receipts since the snapshot. Point SQLITE_PATH to the restored maiki.db and MAIKI_UPLOADS_DIR to its sibling uploads directory. Verify sign-in, guest isolation, checkout, invoices, attachments and camera evidence before resuming service. To roll back, stop the service and restore the previous configuration and matching application version.

For PostgreSQL use managed backups or pg_dump with a tested pg_restore procedure and a coordinated uploads backup. SQLite scheduling does not run on PostgreSQL.

## Offline technicians

Use HTTPS or localhost for durable storage and cross-tab locking. Pending actions persist in the browser profile, separated by technician ID. Treat devices as sensitive because pending comments and photos remain on disk. Use managed individual browser profiles. On browsers without Web Locks, keep the original tab open. Existing account-specific tab queues migrate on first use. Finish older unscoped queues before upgrading.

Reopen the app under the same account with a connection to sync. Review any rejected or interrupted action against the job before retrying. Discard only after review. Network failures can occur after the server accepts an action. Clearing site data, private browsing limits and storage quotas can cause loss of local work. No background transmission is promised while the app is closed.

## Site acceptance

Check meter mapping and timestamps against actual TBB NOVA and gateway readings. Rehearse stale readings, a network interruption and manual key control. Reconcile a provider-authorized payment and reversal against a statement in a controlled pilot. Fixture tests do not commission hardware or enable live mobile collection.
