# PostgreSQL restore

## Approved acceptance boundaries

- The Projects browser journey selects a verified snapshot or UTC time,
  checks durable results across reloads and reconnects through the private
  SQL endpoint to read marker rows. Loopback cannot establish guest isolation.
- The authenticated PostgreSQL API and persistent execution coordinator
  exercise ownership, invalid points, concurrent requests, shared limits
  and interrupted handoffs. They cannot prove physical disk fencing.
- The private backup broker, PostgreSQL 18.6 and signed node adapter exercise
  key rotation and loss, integrity checks, replay, detach, stale grants and
  lost replies. Synthetic receipts cannot approve R2 or Linux deployment.

Public workload activation stays closed. Real acceptance depends on #70
and its prerequisites on the separate approved host and private R2 bucket.

## Owner workflow

Open **Projects**, **Hardware** for a running database, then **Backups**.
Choose **Restore snapshot** or **Restore backup** beside a verified point.
Wait for any snapshot or recovery check on that disk to finish first.
For point-in-time recovery enter a UTC time with milliseconds in the available
range and choose **Restore to time**. Review the selected time and confirm.
The date beside a physical backup identifies its capture request. Only
time recovery requests a particular transaction boundary.

The database keeps its service, private hostname, size and current consumer
password. Clients disconnect and external access starts off. The old disk
stays offline and still counts toward storage. On Free, two 1 GB volumes
consume the entire 2 GB persistent allowance. Verified objects stay charged
to the shared backup budget. A new volume starts its own backup history.

If a check fails before shutdown, the current database stays in place.
Repair the missing key or archive, or free capacity and retry. After an
uncertain stop or start, reload and use **Inspect**. Only a signed observation
can release a hold or confirm a replacement. If a target cannot start, confirm
its termination, then use **Request start** and **Start database** to reopen
the retained source. The incomplete disk stays quarantined and charged.
There is no automatic data deletion.

## Broker and execution contract

Use the migrations, protected credentials, approved tools and private
scratch described in [backups](postgresql-backups.md) and
[history](postgresql-history.md). The existing ResourceStarts execution
record carries the request, manifest digest and handoff state. Deploy
coordinator, broker, monitoring and admission changes together before
allowing restores. An older scheduler cannot account for the second disk.

The source broker reads the complete base and required WAL before requesting
a stop. The selection pins the prerequisite objects during verification.
The stop claim checks current ownership, plan, credentials, review, measured
size, free capacity and compute budget. It reserves both disks including
protected space, plus the larger compute allocation and a successor lease.
The stop revokes client access. The coordinator settles signed running time
and claims a single fresh request, execution and volume on the same node in
one transaction. A changed plan or stale proof prevents a successor.

The trusted private attachment broker must identify a restore before
starting PostgreSQL. For a new, empty target with initialization off, call
`stagePostgresRestore(command, scratch)` under the original start grant.
The broker checks the owner and exclusive mount before writing
`/data/pgdata`. Supply bounded encrypted scratch. Never use an
owner-supplied path, run initdb as a fallback or attach the old disk.
Keep the node's quota and retained-file checks in force. Replace configuration,
HBA, endpoint keys and certificates from the trusted deployment. Keep the
endpoint closed until the broker verifies the SQL marker, current credentials,
storage guards and requested time, and management accepts signed readiness.
Use the original independent credential identity for future reattachments.
Replace the gateway attachment with the verified volume's identity.

Keep every referenced recovery root during key rotation. Publish a new
active version in broker configuration and retain earlier versions in
independent custody for as long as any base or WAL still uses them.
Recheck recovery and credential revocation on the deployed path. Verify
peak scratch and target space including replay, startup and lease deadlines,
disk fencing, retained volumes and private R2 access before activation.
An oversized or slow recovery must fail closed.

## Disposable verification

Follow [the Windows tool setup](postgresql-backups.md#disposable-verification)
to verify the PostgreSQL 18.6 server and utilities. Use the repository's
Node dependencies, OpenSSL and Playwright Chromium. Run from the repository
root with that process-local tool path. Keep the PostgreSQL suites serial.

```powershell
Push-Location apps/web
try {
  node --import ./tests/server-only.mjs --import tsx --test tests/postgres-history.test.ts tests/postgres-backups.test.ts tests/catalog.test.ts
  ../../node_modules/.bin/playwright.cmd test test/postgres/restore.spec.ts test/postgres/restore-time.spec.ts test/postgres/restore-interrupted.spec.ts test/postgres/backups.spec.ts test/postgres/history.spec.ts --workers=1 --output=.next/restore-results
} finally {
  Pop-Location
}
```

Set `AUTH_TEST_DATABASE_URL` to an isolated, disposable PostgreSQL database
on loopback with schema creation rights. Run
`npm run test:capacity --workspace web` from the repository root. It
includes the concurrent selection and idempotent retry checks. Stop the
temporary cluster and remove only its disposable files after the suite.

The console tests use generated credentials, private loopback SQL, synthetic
node evidence and a disposable object store. They compare rows committed
before and after a snapshot or UTC target, check a withdrawn and rotated key,
interrupt a handoff, lose both replies, and reopen the retained source after
an object read fails. They also check owner isolation, stale requests,
storage holds, metering and denial of private access before signed readiness.
