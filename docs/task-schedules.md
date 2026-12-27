# Minute schedules

## Approved acceptance boundaries for Story 41

- Chromium drives the signed-in owner through publishing a Jobs service,
  saving and removing a schedule and reopening its runs. A controlled clock
  and a disposable guest show which version ran, how many times it ran and
  what happens across suspension and restart. This cannot verify a real
  workload host or hosted identity.
- The console API checks input, ownership and stale selections. It cannot
  establish that independent workers agree on the same occurrence.
- The PostgreSQL transaction and worker contracts exercise competing saves,
  duplicate delivery, failed commits, quota restoration, immutable pins and
  deadlines across projects. They cannot establish customer side effects
  or public activation.

## Set up recurring work

In **Projects**, open **Release** on a published Jobs service. Choose
**Schedule** on a task, set the interval in whole minutes, enter JSON and
choose **Save schedule**. The first occurrence is the current UTC minute
plus the interval. Saving at 10:00:42 with a three-minute interval gives
10:03, 10:06 and 10:09. Each occurrence has one minute to be accepted.
After downtime, only the current minute can run. Missed minutes are skipped.

**Schedules** shows the next time in UTC and the reason for the last skip.
**Recent runs** shows the scheduled time alongside the run ID, version,
status and result. **Remove** stops future occurrences and drops the
schedule's input. Only the account and save request IDs are kept for
the life of the account to prevent a delayed save from restoring it.
Accepted runs keep their own input, immutable version,
retry policy, hardware and absolute deadline. Save another schedule to
change the input or cadence.

Each occurrence uses the latest successful [job release](job-releases.md)
in the original source scope. A failed push keeps the previous release
eligible. Changing repository, installation, branch or service root cannot
send the saved input to another source. A missing task or held version
skips the occurrence without falling back to older code.

## Limits and recovery

The [catalog](platform-runtime-and-limits.md) allows 5 active schedules on
Free, 50 on Starter and 250 on Pro across the owner's projects. Saving and
checking eligibility use the account lock. After a downgrade, the oldest
schedules within the new limit remain eligible. The rest skip each minute
they are due. Removing a schedule or retiring its service frees a slot.

Apply the development migrations `20261224062416_task_schedules` and
`20261224063954_removed_schedule_requests` with the matching database
package. The existing task worker checks PostgreSQL every
second, independently of Redis delivery. It locks the current project,
account, service and schedule, then rechecks database time. The schedule ID
and UTC minute identify one occurrence. PostgreSQL enforces uniqueness on
accepted runs. The next due time commits with the [run, version pin, queue
reservation and outbox intent](task-submission.md). A storage failure rolls
back the whole transaction. A full queue, exhausted allowance or unavailable
task advances the schedule without a run. Late or duplicate polls cannot
shift the interval or replay an earlier minute.

The grant records the time allowance returns, including while all workers
are down. The first eligible occurrence must be strictly later than that
time. After an exhausted month, the UTC reset itself is the restoration
time. A one-minute schedule can run again at 00:01 UTC. Suspension never
extends an accepted run's seven-day deadline.

## Disposable verification

Follow the [task execution setup](task-execution.md#disposable-verification)
with the migration above, local Chromium or Chrome and Redis on PATH.
Use a fresh loopback PostgreSQL database for `AUTH_TEST_DATABASE_URL`.
Both fixtures replace the schedule clock only inside their isolated database.
They leave run acceptance, lease, cleanup and deadline clocks alone.

```sh
npm run build --workspace @nmt/jobs --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
cd apps/web
node tests/run-auth-workflows.mjs tests/task-schedules.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
npx playwright test test/console/task-schedules.spec.ts test/console/task-submission.spec.ts test/console/task-execution.spec.ts test/console/task-retries.spec.ts --workers=1 --output=.next/schedule-results
```

Only disposable fixtures enable the task worker for these tests. Real Linux
isolation and release checks remain separate. Public activation stays closed.
