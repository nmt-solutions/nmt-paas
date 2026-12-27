# PostgreSQL data retention

## Approved acceptance boundaries

- Drive Projects in Chromium. Reload after stops, reopen the same private
  database and read committed SQL markers. Verify separate owner confirmation
  and observable removal of only the selected data. This cannot prove host
  isolation.
- Exercise the authenticated owner API and persistent coordinator with
  competing requests, changed ownership, eligibility, usage and lost replies.
  These checks cannot prove physical detach.
- Exercise the signed execution, private storage and archive adapters with
  disposable PostgreSQL and synthetic identities. Check stale evidence,
  interrupted deletion, retries and unaffected resources. Loopback cannot
  establish real storage sanitization or provider approval.

Public activation remains closed. Real acceptance depends on #72 and its
prerequisites on the separate approved Linux host.

## Stop and resume

Open **Projects**, then **Hardware** beside the database. **Stop database**
ends connections and rolls back unfinished transactions. Committed data
stays on the disk. Expand **Retained data** to see the disk ID, PostgreSQL
version, capacity, backup IDs and archive bytes.

The existing execution coordinator checks the owner's shared grant. On
exhaustion it requests a signed stop even for a busy database. Use **View
allowance** to check the reset date. After a reset or extension,
[automatic recovery](compute-recovery.md) checks eligibility before
reopening the same disk. Choose **Keep database stopped** to prevent
automatic recovery. Use **Request start** and **Start database** when
you want it running again. A connection can only wake an
[idle suspension](postgresql-idle.md).

If confirmation is lost, use **Inspect**. The hardware stays reserved
until signed termination establishes the exact disk and running time.
The original UTC grant receives the charge once. The next writer needs
its own admission, current hardware evidence, an eligible size, sufficient
capacity and compute, the same node and current credentials. There is no
automatic downgrade or data shrink. A missing or inaccessible volume
cannot be replaced with an empty cluster. Stopped time consumes no compute.
Persistent data and [encrypted backups](postgresql-backups.md) still count.
Inactivity and quota suspension start no deletion timer.

## Delete a specific disk

1. Review the retained IDs. [Retire the service](service-retirement.md)
   to revoke access and finish cleanup. This leaves its data in place.
   Resolve any pending stop or credential revocation first.
2. Open **Retired services**, then **Retained data**. If the project
   is already retired, use **Retired projects** to finish retiring its
   databases and manage their disks. This never reactivates the project.
   Select **Delete data** beside one disk. Check the full ID before
   confirming **Permanently delete**. This also deletes that disk's
   snapshots, automatic backups and recovery history. Other disks,
   including earlier restore sources, require separate confirmation.
3. Reload to check progress. **Retry deletion** continues after an outage.
   Keep the project until any pending deletion finishes. This operation
   needs no compute grant and cannot be undone.

An outstanding backup or recovery check, an ambiguous transfer or a
missing proof blocks deletion. Fence the original broker before reconciling
an interrupted upload against its manifest. Resolve the exact outstanding
request, key or receipt. Never clear a charge on timeout or substitute a
different volume, signer or object namespace.

## Private broker contract

Deploy the database package, SDK, console and private broker together.
The terminal execution records the confirmed inventory revision, retry
attempt and remaining work in the existing JSON ledger. No new environment
setting, migration or public node operation is required.

For each detached volume retain the original last start command and
storage identity independently. Restore that inventory on broker restart.
Under the exclusive attachment lock, verify ownership, absence of live
attachments and release of the device and mounts. Only then call
`processPostgresDeletion` from the broker's detached-volume loop.
Each pass checks for an explicit request, rechecks ownership, retirement,
signed receipts and the full inventory, then removes at most one archive
or disk. Keep the lock until the pass ends and poll pending work again.
No transaction spans storage I/O. A mismatched or late completion cannot
settle a newer attempt.

For file-backed disks use `detachedPostgresFile(writer, root, identity)`
with the canonical, private broker directory and original device and inode
from attachment. Only a single-link regular file named `<volume UUID>.disk`
is eligible. Keep the matching `.retired` record for retries. Never reuse
a volume UUID. A different storage backend requires equivalent exclusive
fencing, idempotent removal and an exact receipt. The browser fixture uses
private temporary directories. Verify real device release, durable journal
recovery, media sanitization, credentials and private bucket policy on the
approved infrastructure before deployment.

## Disposable verification

Use a fresh checkout with `npm ci`, Chromium, OpenSSL and the checked
[18.6 utilities](postgresql-backups.md#disposable-verification). For the
upgrade regressions add the [18.4 server](postgresql-upgrades.md#disposable-verification).
Run the following from the repository root with those temporary tools on
the process PATH. Keep all PostgreSQL browser runs serial.

```powershell
npm run build --workspace @repo/api-sdk
npm run build --workspace @repo/database
npm run build --workspace @repo/redis
npm run build --workspace @repo/queues
npm run test:node --workspace @repo/api-sdk
Push-Location apps/web
try {
  node --import ./tests/server-only.mjs --import tsx --test tests/postgres-history.test.ts tests/postgres-backups.test.ts tests/catalog.test.ts
  ../../node_modules/.bin/playwright.cmd test test/postgres/retention.spec.ts test/postgres/deletion.spec.ts --workers=1 --output=.next/retention-results
} finally {
  Pop-Location
}
```

For the transaction and disk tests use a separate fresh PostgreSQL
cluster under the temporary tools directory. The runner creates isolated
application and custody schemas and uses synthetic credentials.

```powershell
$port = node -e "const server = require('net').createServer().listen(0, '127.0.0.1', () => {console.log(server.address().port);server.close()})"
$key = node -e "console.log(require('crypto').randomBytes(30).toString('hex'))"
$key | Set-Content -Encoding ascii "$tools/secret"
initdb -D "$tools/management" -U fixture -A scram-sha-256 --pwfile="$tools/secret" --no-locale -E UTF8
if ($LASTEXITCODE -ne 0) { throw "Could not initialize disposable cluster" }
pg_ctl -D "$tools/management" -o "-h 127.0.0.1 -p $port -c unix_socket_directories=" -l "$tools/management.log" -w start
if ($LASTEXITCODE -ne 0) { throw "Could not start disposable cluster" }
$previous = $env:AUTH_TEST_DATABASE_URL
try {
  $env:AUTH_TEST_DATABASE_URL = "postgresql://fixture:$key@127.0.0.1:$port/postgres"
  npm run test:capacity --workspace web
} finally {
  $env:AUTH_TEST_DATABASE_URL = $previous
  pg_ctl -D "$tools/management" -m fast -w stop
}
```

Remove only the disposable directory after shutdown. The tests never need
existing account credentials, a public SQL listener or real object storage.
