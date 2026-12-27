# Encrypted PostgreSQL backups

## Approved acceptance boundaries

- The primary Projects browser journey provisions a synthetic owner’s database,
  creates a snapshot, reloads its status and checks SQL recovery, degraded
  storage and foreign access. Loopback cannot prove real host isolation.
- The authenticated PostgreSQL API and persistent broker check concurrent and
  stale requests, exact ownership, limits and durable outcomes. They cannot
  establish real bucket policy.
- Catalog policy checks exercise the clock, shared byte budget, snapshot count,
  expiry and protected restore points. They cannot prove archive integrity.
- The private object and PostgreSQL adapters exercise authenticated requests,
  encryption, complete reads, failures and recovery on a second disposable
  cluster. Local evidence cannot approve R2 or Linux activation.

Public admission stays closed. Verify the deployed backup path on the separate
approved host and private R2 bucket after #68 and its prerequisites. See
[recovery history](postgresql-history.md) for continuous WAL, its migration
and the additional approval boundaries. See
[PostgreSQL restore](postgresql-restore.md) for restoring an owned point
onto a separately admitted volume.

## Owner workflow

Open **Hardware** for the running database in Projects, then **Backups**.
**Create snapshot** stores an independent physical backup. **Check backup**
reads every object again and verifies its contents. A verification time
describes the last successful check. New checks need a healthy writer and
do not wake a stopped database. Selecting a verified time leaves the current
database unchanged. Creating a restore target is separate.

The private broker takes the first automatic backup after readiness. It
checks the last successful automatic backup when the same volume resumes.
Missed intervals lead to one due backup. The catalog sets these limits.

| Plan    | Automatic interval | Retention | Manual snapshots | Account backup storage |
| ------- | -----------------: | --------: | ---------------: | ---------------------: |
| Free    |           24 hours |    3 days |                1 |                   8 GB |
| Starter |            6 hours |    8 days |              100 |                  64 GB |
| Pro     |             1 hour |   31 days |              100 |                 512 GB |

Manual slots are counted across the owner's databases. Both kinds retain
their original expiry. A verified replacement must exist on the same
volume before expiry can remove an older unpinned point. If a point expires
or loses its history pin between uploads, the broker checks the newer copy
again before freeing space. This also works when the account is full.
If all points have expired and storage is full, keep the newest readable
copy until a new upload fits. Keep any base needed by history pinned. The ledger
charges actual encrypted bytes including nonce and tag overhead. Uncertain
transfers and deletes hold capacity. Retirement denies access and retains
the objects and their charge. No backup action deletes or stops a writer.

The database ledger stores the submission and original writer identities.
One transaction locks the project and account before reserving a manual
slot. After capture, another checks the current plan and reserves the exact
object bytes before any upload. Only a verified readback under the same
writer can publish the result. Retry a lost submission with its original
ID. A new writer cannot publish a previous writer's unfinished submission.

A missing or damaged object withdraws the point on its next check.
Retry **Check backup** after repairing access or the object. A failed
automatic backup retries while the writer remains healthy. A lost PUT
reply or failed cleanup leaves the charge held. Before releasing it,
an operator must fence the old request, reconcile the exact namespace
against the ledger and verify removal. There is no bulk purge or automatic
release of ambiguous uploads.

## Private broker setup

The [private bucket checks](private-artifacts.md) cover P10. The backup
adapter encrypted and restored test bytes on the deployment host. The
archive connection and recovery root are staged separately from the task
worker. Database admission and scheduled backups remain closed. They still
require the [PostgreSQL gates](postgresql-provisioning.md), the reviewed
migration and a physical restore with WAL replay on the approved runtime.

The approved broker supplies the fifth `initializePostgres` argument with
its private address, port, endpoint trust file and a dedicated, encrypted,
quota-limited scratch root. Keep TLS private keys outside deployed PGDATA.
Reserve capacity for the uncompressed cluster, included WAL and compressed
archives before attaching the broker. Measure peak space and I/O under load
on the approved host. Keep this filesystem separate from customer storage,
the protected reserve and the application tree. Reap abandoned scratch
only after fencing its broker. Keep the broker and tools under a dedicated
identity and protect executable lookup.

When enabled, the single admin HBA rule uses `postgres,replication` in the
database field. It still requires the same individual source address, TLS
and SCRAM. Keep the consumer rule unchanged. The backup client uses the
audited admin credential through a private temporary passfile. It verifies
the service hostname against the supplied trust file. It streams WAL with
the base and leaves no replication slot behind. A gap fails verification.
The broker reads back the complete encrypted archive, checks its SHA-256,
extracts it on private scratch, runs `pg_verifybackup` including WAL parsing,
and compares the control file with the live, volume-bound system identifier.

Give only the management broker credentials for a separate private backup
bucket. Set the bucket name and active key version in
`apps/web/src/config/postgres-backups.json`. Supply these connections and
credentials through protected delivery.

- `POSTGRES_BACKUP_ENDPOINT` is the R2 account S3 HTTPS origin.
- `POSTGRES_BACKUP_ACCESS_KEY` and `POSTGRES_BACKUP_SECRET` are restricted to
  the backup bucket. Require signed PUT, GET and DELETE, confidential
  transport and no anonymous reads. The loopback fixture accepts HTTP only
  on 127.0.0.1.
- `POSTGRES_RECOVERY_KEYS` is a JSON map of key versions to independent
  random 32-byte hex roots. Keep recovery copies separately protected outside
  object storage, control-plane backups, general workers and guests. Retain
  every referenced version until its last backup expires. Protect the
  control-plane manifest ledger separately as part of recovery.

Immutable backup IDs and the original ownership, environment, volume,
execution, digest, length and key version determine each archive namespace
and HKDF-SHA-256 subkey. Each chunk of up to 8 MiB uses AES-256-GCM, a fresh
12-byte nonce, full 16-byte tag and authenticated namespace and index.
The adapter signs headers with SigV4. No presigned URLs, provider key service,
versioning, multipart uploads or Object Lock are needed for this path.

## Disposable verification

Use an unprivileged account with Chromium, OpenSSL, tar with gzip support,
and PostgreSQL 18.6. Keep all tools and scratch data outside Git. From the
repository root, install the lockfile with `npm ci`, then build
`npm run build --workspace @repo/api-sdk` and
`npm run build --workspace @repo/database`.

On Windows the cached embedded distribution supplies the server. The EDB
archive supplies the matching backup clients and WAL parser. In PowerShell
use a new temporary directory and a process-local executable path.

```powershell
$tools = Join-Path $env:TEMP ("nmt-pg-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tools
Push-Location $tools
try {
  npm pack --offline --ignore-scripts @embedded-postgres/windows-x64@18.6.0-beta.19
  tar.exe -xf embedded-postgres-windows-x64-18.6.0-beta.19.tgz
  curl.exe -fLSs https://get.enterprisedb.com/postgresql/postgresql-18.6-1-windows-x64-binaries.zip -o tools.zip
  $expected = "FBE23DA234EE31547BF8A36D29DFD81E82B849DF2D2B78D2EECB43D360252F8C"
  if ((Get-FileHash tools.zip).Hash -ne $expected) { throw "Unexpected archive" }
  tar.exe -xf tools.zip pgsql/bin
  $env:Path = "$tools\package\native\bin;$tools\pgsql\bin;" + $env:Path
  pg_basebackup --version
  pg_verifybackup --version
  pg_waldump --version
} finally {
  Pop-Location
}
```

The digest identifies the exact downloaded binary archive used here.
Run the following from the repository root. Use a single Playwright worker
and avoid overlapping another PostgreSQL suite. Stop the disposable clusters
before removing the temporary tools.

```powershell
Push-Location apps/web
node --import ./tests/server-only.mjs --import tsx --test tests/postgres-backups.test.ts
../../node_modules/.bin/playwright.cmd test test/postgres/backups.spec.ts --workers=1 --output=.next/backup-results
Pop-Location
```

For the cross-project race, set `AUTH_TEST_DATABASE_URL` to a fresh disposable
PostgreSQL database on loopback with schema creation rights. Run
`npm run test:capacity --workspace web` from the repository root. The test
creates and drops isolated application and custody schemas. Its hardware
and readiness observations are synthetic.
