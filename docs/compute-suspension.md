# Account compute suspension

## Approved acceptance boundaries for Story 53

- Chromium drives sign-in, Account, Projects and Jobs against a persistent
  disposable database. Verify usage and billing access, cross-project stops,
  retained history, authorized stop and deletion, and outcomes after reload.
  A loopback guest and a real local PostgreSQL connection expose resource
  effects. These fixtures cannot verify the separate workload host.
- The authenticated Jobs and project APIs and workers on disposable PostgreSQL
  exercise concurrent delivery, rejection, saved receipts and deadlines.
  They cannot establish how the console presents those outcomes.
- Signed machine and private guest contracts exercise lost replies, bounded
  cancellation, cleanup, revoked authority and retry safety. They provide
  no evidence for public activation, payments or real provider integrations.

## When compute runs out

Suspension begins when the owner has spent the current UTC month's
included allowance and all eligible [purchased compute](compute-extensions.md).
A [reservation](compute-reservations.md) can leave nothing
available while a workload still has time to run. That condition alone
does not suspend the account.

The coordinator checks the owner, grant month and exact execution again
before stopping frontend, backend, database, build, task and hook compute.
Cleanup continues when admission is closed. A missed reply keeps hardware
and the remaining reservation held until the signed stop is confirmed.
Database sessions close and retained disks, backups and release history
remain available under their existing retention policies.

**Account** shows usage, the next reset and plan allowances under
**Billing**. Purchases are unavailable in this release. During suspension,
owners can still inspect a service, record a manual stop or delete an owned
project. **Keep database stopped** records that choice on the retained
database without contacting the previous writer. Once compute returns,
[automatic recovery](compute-recovery.md) respects those choices.

Accepted [tasks](task-submission.md) keep their release, deadline and
queue entry. New submissions receive HTTP 429 with the UTC reset time.
Replaying an accepted key still returns its receipt after access checks.
An active attempt loses guest access and gets at most 30 seconds to stop,
bounded by the original lease and timeout. Only a declared retry-safe task
or hook with attempts remaining can retry after interruption. Its next
attempt still waits for allowance and compatibility clearance. Missed
schedule occurrences do not accumulate.

## Verify locally

Use the [console fixtures](console-status-and-logs.md), [PostgreSQL backup
tools](postgresql-backups.md) and [task worker setup](task-replicas.md).
Build the workspace packages including `@nmt/jobs`. In `apps/web`, use
an isolated loopback database for these checks. On Windows put the system
`tar.exe` ahead of Git's Unix tools so backup paths use Windows drive letters.

```sh
npx playwright test test/console/compute-reservations.spec.ts test/console/compute-suspension.spec.ts test/console/task-submission.spec.ts test/console/automatic-releases.spec.ts test/postgres/retention.spec.ts --workers=1
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-schedules.test.ts
```
