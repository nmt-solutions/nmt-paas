# PostgreSQL engine upgrades

## Approved acceptance boundaries

- The primary Projects browser journey confirms the change, reloads status
  and reconnects through the private SQL endpoint to check both engine
  versions, recent commits and recovery. Loopback cannot prove Linux isolation.
- The authenticated PostgreSQL API and persistent execution coordinator
  exercise stale confirmations, competing changes, ownership, capacity,
  custody and lost replies. They cannot establish physical fencing.
- Catalog policy and the signed execution adapter check exact version and
  image pairs and reject mismatched evidence. Synthetic signatures cannot
  approve a production image.
- The private broker, object store and disposable PostgreSQL servers exercise
  write exclusion, encrypted backup verification and interrupted handoffs.
  They cannot establish live R2 access or deployment readiness.

Public admission stays closed. Real acceptance requires #71 and its
prerequisites on the separate approved host.

## Owner workflow

In **Projects**, open **Hardware** beside a running database. The engine
version comes from the current execution. **Upgrade to 18.6** appears only
for a reviewed earlier version and image with a verified recovery copy.
Wait for snapshots or recovery checks to finish. Review **Engine images**
for both digests. Finish any open transactions and choose **Confirm upgrade**.
The browser can close after submission.

The upgrade closes connections and rolls back unfinished transactions.
It keeps committed data, the private host, consumer password, size and
scaling settings. External access starts off. Reconnect after verification.
As with [restore](postgresql-restore.md), the original disk stays offline
and counts toward the account limit. On Free the two 1 GB disks use all
2 GB of storage. Each disk keeps its own backup history. The encrypted
copies share the existing account backup limit.

If preflight fails, check the recovery key, backup access and available
capacity. An error while creating the new copy can disconnect clients.
Reconnect to the original database after the failure. Convert unlogged
relations to logged storage before retrying. No automatic conversion or
data deletion takes place.

If a reply is lost, reload and choose **Inspect** once confirmation ends.
The reservation stays held while a writer might exist. After confirmed
termination of a failed target, use **Request start** and **Start database**
to recover the original disk under its old engine. The incomplete disk
remains quarantined and charged. Once an upgrade has served traffic a
restart always uses the upgraded disk.

## Deployment contract

Keep `upgrade` null in the shipped PostgreSQL review. There is no approved
production source. The only catalog target remains **18.6**. After separate
validation the management and private broker review would need the same
`upgrade.from` and `upgrade.to`, each containing an exact `version` and
`image` digest. The source must be an earlier 18.x minor. The target
must match the current catalog and image review. The native node requires
the independent retained `postgresSource` version and image alongside
`postgresImage`, P10 and the existing evidence. Never initialize an earlier
version. Deploy the matching SDK, coordinator, broker and node together.
The operation uses the existing execution JSON and backup ledger.

The service, production environment, execution, request, prerequisite
backup and both pins bind the confirmation. The broker rechecks the
encrypted prerequisite, independent keys, both SQL credentials, size,
shared allowance and capacity before interrupting connections. It claims
the backup request ID and pauses connections in the same transaction.
If even the smallest encrypted object cannot fit, the upgrade stays
unavailable. The exact size is checked again once the copy is compressed.
The broker blocks
gateway admission, sets the dedicated database connection limit to zero
and commits a protected operation marker. It terminates consumer sessions,
checks for outstanding sessions, prepared transactions and unlogged data,
then captures a fresh encrypted physical base including WAL. The original
prerequisite alone can never supply an upgrade target.

Readback verifies that new base against the current system identifier.
The broker checks the fence again and requests the existing restore
reservation and signed stop. Only confirmed detach and duration evidence
allow settlement and a fresh start grant. Stage the exact new base under
that grant. Verify the system identifier, fence marker, server version,
TLS, credentials, storage guards and quota before accepting signed readiness.
On failure before shutdown, only the attachment holding the current claim
can reopen the source. A later authorized restart can clear an interrupted
fence. Storage pressure and independent credential revocation still apply.

Follow [provisioning](postgresql-provisioning.md), [backups](postgresql-backups.md)
and [restore](postgresql-restore.md) for deployment prerequisites. Measure
archive, scratch, recovery and startup costs against real deadlines.
Verify binary and image provenance, extension and on-disk compatibility,
exclusive mounts, fencing, independent key custody, quotas and private
object storage before enabling a pair.

## Disposable verification

Use [the Windows backup tool setup](postgresql-backups.md#disposable-verification)
to prepare a new temporary `$tools` directory, verify the EDB client archive
and put PostgreSQL 18.6 first on the process PATH. Keep those utilities and
both servers outside Git. Install the second server in the same temporary
directory. After the first download the package is available offline.

```powershell
$source = Join-Path $tools 'source'
New-Item -ItemType Directory -Path $source
Push-Location $source
try {
  npm pack --prefer-offline --ignore-scripts @embedded-postgres/windows-x64@18.4.0-beta.17
  tar.exe -xf embedded-postgres-windows-x64-18.4.0-beta.17.tgz
  $older = Join-Path $source 'package/native/bin'
  $newer = Join-Path $tools 'package/native/bin'
  if ((Get-FileHash "$older/postgres.exe").Hash -ne 'BECADFA646F4576467452EC94C513B1414E8BFEEDC36F63E94D37C55219206FF') { throw "Unexpected source" }
  if ((Get-FileHash "$newer/postgres.exe").Hash -ne 'AF5B897CB69C9CE692A4A15ECD022B540DB85DB1ADD0F66D2B9F0697BE2451A0') { throw "Unexpected target" }
  $env:Path += ";$older"
} finally {
  Pop-Location
}
```

Run from the repository root with Chromium and OpenSSL available. Use a
single PostgreSQL browser worker and keep the suite separate from other
PostgreSQL browser runs.

```powershell
npm run build --workspace @repo/api-sdk
npm run build --workspace @repo/database
npm run test:node --workspace @repo/api-sdk
Push-Location apps/web
try {
  node --import ./tests/server-only.mjs --import tsx --test tests/postgres-history.test.ts tests/postgres-backups.test.ts tests/catalog.test.ts
  ../../node_modules/.bin/playwright.cmd test test/postgres/upgrade.spec.ts test/postgres/upgrade-recovery.spec.ts --workers=1 --output=.next/upgrade-results
} finally {
  Pop-Location
}
```

Run the [restore and capacity checks](postgresql-restore.md#disposable-verification)
with isolated loopback databases. Run `go test -mod=readonly ./...` and
`go vet -mod=readonly ./...` in `apps/node-manager` on a machine allowed
to run compiled Go tests. Stop disposable clusters before removing their
temporary directories.

The fixture substitutes a prior provisioning default only in the temporary
console copy. The two executable hashes stand in for independently reviewed
image digests. SQL must report 180004 before the change and 180006 after
reconnection. No production version, image or provider is approved here.
