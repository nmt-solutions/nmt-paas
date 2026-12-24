# Durable task waits

## Approved acceptance boundaries for Story 42

- Chromium drives the signed-in owner through release, submission, running,
  waiting, worker restart and completion. The result shows the progress
  received by the pinned handler. The disposable host and usage ledger
  show released capacity and no running charge during the wait. They
  cannot establish hardware isolation.
- The Jobs SDK guest runs a synthetic export in a child process. It checks
  explicit JSON progress, limits and restart behavior without proving
  private transport or persistence.
- PostgreSQL, BullMQ and the authenticated guest and signed node contracts
  exercise competing signals, lost replies, scope, cleanup, metering,
  holds, quotas, deadlines, retry decisions and retention. They cannot
  verify real Linux termination or authorize public workloads.

## Return a wait

Use the handler's second argument. On first entry, `checkpoint` is
`undefined`. Return `waitFor` with a positive whole number of seconds and
the JSON value the next execution needs. The next guest calls the same
export from the beginning with the original input and that value.

```ts
import { task, type TaskContext } from "@nmt/jobs";

export const report = task({
  id: "report",
  run(
    input: { name: string },
    { checkpoint, waitFor }: TaskContext<{ page: number }>,
  ) {
    if (!checkpoint) return waitFor(60, { page: 2 });
    return { name: input.name, page: checkpoint.page };
  },
});
```

JavaScript handlers can omit the types. A wait returns control to the
guest runner. It does not preserve a JavaScript stack, timer, open file
or network connection. Design external effects for possible interruption.
There is no exactly-once guarantee. Keep credentials out of checkpoints.

Under **Projects**, open the Jobs service's **Release** dialog. **Waiting**
shows when the run can resume and confirms that the hardware was released.
**Checkpoint** loads the last confirmed progress on demand. The run may
still need capacity, allowance or compatibility review. **Resumed** means
a fresh guest is running the pinned handler. Expand **Attempt history**
for the latest 12 executions and **Result** for the final JSON.

## Limits and recovery

| Plan    | Maximum checkpoint bytes | Waits per run |
| ------- | -----------------------: | ------------: |
| Free    |                   64,000 |           100 |
| Starter |                  256,000 |         1,000 |
| Pro     |                1,000,000 |        10,000 |

Progress must round-trip through compact UTF-8 JSON. JSON `null` is valid.
The build pins the byte ceiling and acceptance pins the wait count. The
current plan can further restrict both. The requested time must precede
the original deadline. The default seven days include waits and holds.
An invalid or oversized checkpoint cannot schedule a successor.

Each account shares storage across projects. Retained images, schedule
inputs, run inputs, checkpoints and results all count toward the limit.
Jobs checks the available space before each new write. Repeating an
accepted request uses no extra space. If a scheduled run would exceed
the limit, the console shows **Storage limit reached**. The scheduler
tries again at the next interval.

The [private task channel](task-execution.md) carries the one-use credential
and a body of `wait:<seconds>:<compact JSON>`. An ordinary JSON result cannot
match this prefix. The broker authenticates the guest, checks current access,
locks the run and account, checks queue and retained object space, records
the database wake time and progress, and consumes the credential together.
The owner, run and attempt identify the wait. Its execution ID and generation
bind the progress to the specific guest. Replays cannot change it.

Until signed cleanup arrives, the reservation stays held. Confirming that
stop commits the measured runtime charge, release, attempt decision and
next outbox intent together. There is no running CU charge while released.
The worker reconstructs lost notifications from PostgreSQL. It checks the
stop signature, due time, deadline, release, caller, plan, allowance,
compatibility and capacity before a new claim. A [safe retry](task-retries.md)
after a failure keeps the most recent progress. Voluntary waits do not
consume retries or increase their backoff. Input, checkpoints and result
expire together 7, 14 or 30 days after termination according to the accepted
plan. The submission key has its own longer retention.

## Disposable verification

Apply development migration `20261224064841_task_checkpoints` after
`20261224063954_removed_schedule_requests`. Update the Jobs guest package,
database package, API SDK, private node manager and workers together.
Previously accepted runs have no wait budget. The additional task channel
space allows a 4 MB input and 1 MB checkpoint on the same assignment.

Follow the [loopback setup](task-execution.md#disposable-verification).
Use a fresh PostgreSQL database, Redis on PATH and local Chromium or Chrome.

```sh
npm test --workspace @nmt/jobs
npm run build --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
npm run test:node
cd apps/web
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-schedules.test.ts
npx playwright test test/console/task-checkpoints.spec.ts test/console/task-execution.spec.ts test/console/task-retries.spec.ts test/console/task-submission.spec.ts test/console/task-schedules.spec.ts --workers=1 --output=.next/checkpoint-results
```

The browser fixture pauses delivery and restarts the worker against the same
PGlite database. Synthetic guest processes and signed receipts cannot establish
real Kata isolation, host metering or public readiness. Public activation stays
closed.
