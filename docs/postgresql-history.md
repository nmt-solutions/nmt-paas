# PostgreSQL recovery history

## Approved acceptance boundaries

- The Projects browser journey creates a database, selects UTC times around
  committed markers and checks the available range and degradation after
  reload. The isolated console cannot prove deployed host isolation.
- The authenticated PostgreSQL API and durable broker exercise ownership,
  writer changes, policy edits, reservations, loss and stale results.
  They cannot establish private bucket policy.
- Catalog policy tests use controlled times and byte counts to exercise
  retention, prerequisite selection and gaps. They cannot prove replay.
- The private storage and PostgreSQL adapters recover rows at selected
  timestamps on separate disposable PostgreSQL 18.6 copies. Loopback
  evidence cannot approve R2 or the Linux workload host.

Public activation stays closed. Real acceptance depends on #69 and its
prerequisites. See [PostgreSQL restore](postgresql-restore.md) for the
separate admission, writer handoff and SQL verification steps.

## Owner workflow

Open **Projects**, **Hardware** for the running database, then **Backups**.
The UTC range ends at the most recent archived transaction boundary.
When the plan's time limit sets the start, it moves forward by whole UTC
minutes so **Earliest** stays selectable between refreshes. This can
shorten the range by less than one minute. A shorter remaining interval
still offers the last eligible instant. Choose **Earliest**, **Latest** or enter a
UTC time including seconds and milliseconds. **Check time** asks the private
broker to recheck the base and read every required WAL batch on private
scratch. This check does not start a database. A restore must separately validate
access, the range, the objects and the new target.

Free keeps up to six hours or 1,000,000,000 bytes of WAL changes. Starter
and Pro start at one day. Save whole days up to seven or thirty respectively.
The current plan caps the saved preference on every read. Increasing it
cannot recover discarded history. All encrypted objects, including the
prerequisites for the earliest time, share the existing account backup
budget with automatic backups and manual snapshots.

## Private broker

Apply the `postgres_history` migration after `postgres_backups`. Follow
[the backup setup](postgresql-backups.md) for TLS, key custody, executable
lookup, activation and scratch isolation. The deployment uses the approved
PostgreSQL 18.6 x86-64 layout with 16 MiB segments. Budget one additional
protected management session for archival. Keep both connections scoped to
the single signed writer. Archive work cannot run under a stale grant,
during a storage warning or on a suspended writer.

The broker takes the first segment after the streamed backup's verified
end record and a conservative start time from the database clock after
backup completion. It periodically commits a small transactional WAL
message and switches segments. The time immediately before that commit
provides a replay target even on an otherwise quiet database. The default
60-second interval in application configuration is a scheduling target.
Neither wall-clock time nor upload completion extends the available end.

Only complete closed files are read through the private TLS management
session. The broker checks long page headers, the cluster, timeline,
segment addresses, record parsing and the witness commit. PostgreSQL's
WAL parser counts record bytes including full-page images. Unused switch
padding does not count as changes. At the byte boundary the entire crossing
batch is excluded from timestamp selection. Its bytes may still be needed
for replay from the base. A missing batch ends continuous replay. Its recorded
changes and later changes still count toward the Free limit, so a gap cannot
reopen older times. A replacement covering the same segments counts once.
Encryption and accounting apply to the compressed
archive including every authentication tag and nonce.

The broker does not install a slot or block PostgreSQL recycling on an
object-store failure. A single capture is bounded to 32 closed segments
(512 MiB before compression). Keep at least that much private scratch
in addition to the archive, extracted base and WAL needed for offline
inspection. Enforce the scratch quota independently. If segments recycle
before capture or a batch is too large, keep the previous verified end.
New history across a permanent gap begins with the next successful
automatic physical backup. A gap alone never authorizes deletion of
the earlier copy.

## Retention and failures

The broker locks the owner and writer when reserving encrypted bytes and
when publishing after readback. It pins the scheduled base before offering
the range. Expiry of a snapshot or a rejected upload cannot remove the
base. A replacement must cover the eligible range and pass another read
before the old pin is released. Only batches ending before the first
required segment can be removed. The ledger withdraws them before issuing
DELETE and releases bytes after acknowledgement. A failed DELETE retries
under the writer fence. An ambiguous PUT keeps its charge until independently
reconciled as described in the backup guide.

The reported interval reflects the last verified objects. **Check time**
reads the physical backup and every batch up to the selected time. A lost
base withdraws the dependent range. A missing or damaged batch cuts the
range at the previous verified boundary. Repair custody and object access
before using **Check backup** to recheck an unavailable base.

Before extending the window, the broker checks recovery key custody for
each required key version against the private manifest. A missing or
incorrect root withdraws the range. Keep old roots until every object
using that version is gone. An outage never changes the live data or
grants a second writer.

## Disposable evidence

Use the version and SHA-256 checked EDB setup, temporary embedded server,
package builds and process-local PATH in
[disposable verification](postgresql-backups.md#disposable-verification).
Run from the repository root with one browser worker. The Redis and queue
package builds also supply the declarations needed by the root type check.

```powershell
npm run build --workspace @repo/redis
npm run build --workspace @repo/queues
Push-Location apps/web
node --import ./tests/server-only.mjs --import tsx --test tests/postgres-history.test.ts tests/postgres-backups.test.ts tests/catalog.test.ts
../../node_modules/.bin/playwright.cmd test test/postgres/history.spec.ts test/postgres/backups.spec.ts --workers=1 --output=.next/history-results
Pop-Location
```

The history journey uses five-second archive intervals in its isolated
configuration. The snapshot-only journey uses ten minutes to keep scheduled
WAL transfers out of its controlled byte-accounting scenarios. The history
fixture starts a disposable reader on IPv4 loopback with the exact selected
time and an explicit UTC offset. PostgreSQL must finish recovery before SQL
inspection. The reader stops and its scratch directory is removed after
each inspection. No restore is registered or attached to the writer's disk.

Repeat the capacity suite using the loopback database instructions in the
backup guide. Verify peak scratch, archive latency and throughput under the
supported write load, clock discipline, key recovery and private bucket
behavior on the approved infrastructure before deployment.
