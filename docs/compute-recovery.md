# Restore work after quota suspension

## Approved acceptance boundaries for Story 54

- Chromium drives the signed-in Projects, Account and Jobs workflows with a
  disposable database. Check partial restoration across reloads, manual stops,
  retained data, pinned versions and compatibility review against observable
  loopback guests. This fixture cannot exercise competing PostgreSQL locks.
- The owner API and workers on disposable PostgreSQL exercise concurrent
  reconciliation, grant changes, deadlines, retry decisions and dependency
  admission. These checks cannot verify the console presentation.
- Signed execution and private broker fixtures exercise missing replies,
  exclusive volume attachment and stale generations. They cannot verify
  the separate Linux host, payment capture or public workload activation.

## When compute returns

After [compute suspension](compute-suspension.md), the capacity worker
checks the owner's UTC grant even when nobody opens **Account**. It looks
for a later month or a recorded return to positive allowance in the same
month. Each start must still fit the current balance, plan, hardware and
available host capacity. Public activation remains closed.

In **Projects**, open **Release** to check the status. **Stop service** and
**Keep database stopped** survive a reset. A retired service stays off.
An interrupted build stays stopped. If cleanup is uncertain, use **Check
service** or **Inspect** to confirm the previous guest before starting
another one.

The worker checks the signed stop for the exact generation and retained
disk. It reopens only the last eligible PostgreSQL writer and restores an
app from its last serving image. The worker reserves hardware and claims
the successor in one transaction. A lost reply leaves that claim in place
for inspection. An [idle database](postgresql-idle.md) keeps its usual
connection wake policy.

**Waiting for a dependency** means an enabled private connection needs
a ready target or a [linked API](linked-api-holds.md) has yet to serve the
expected version. Other eligible services can start independently. New
attempts check readiness again before assignment. Only the explicit API
link binds a job to the backend version for compatibility review.

Accepted tasks keep their release, retry limits and absolute deadline.
[Compatibility review](job-compatibility-review.md) and
[retry safety](task-retries.md) still apply. Expired work stays terminal.
[Schedules](task-schedules.md) skip missed occurrences.

## Disposable verification

Use the [console fixtures](console-status-and-logs.md), [task worker
setup](task-replicas.md) and [PostgreSQL backup tools](postgresql-backups.md).
Build the workspace packages including `@nmt/jobs`. Run from `apps/web`
using a disposable loopback database and local Redis. On Windows put
System32 ahead of Git's Unix tools for archive paths.

```sh
npx playwright test test/console/compute-suspension.spec.ts test/console/linked-api.spec.ts test/postgres/retention.spec.ts test/postgres/idle.spec.ts --workers=1
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/linked-api.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-schedules.test.ts
```
