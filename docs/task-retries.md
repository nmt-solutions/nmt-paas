# Safe task retries

## Approved acceptance boundaries for Story 40

- Chromium drives the authenticated Release dialog from publication to a
  persisted run timeline, including success after failure, exhaustion,
  restart and review after an unsafe interruption. The disposable guest
  cannot prove real workload isolation.
- The Jobs SDK and private build adapter check explicit retry safety,
  definition validation and plan limits. They cannot prove runtime cleanup.
- PostgreSQL, BullMQ and the signed execution adapter exercise timing,
  competing claims, missing notifications, holds, capacity, usage, cleanup
  and stale results. These tests cannot verify the approved Linux host
  or authorize public execution.

## Opt in on a task

[Ordinary task definitions](jobs-task-setup.md) get one attempt by default.
Only opt in if repeating the handler with the same input is safe, including
after a lost reply. For example, the destination could apply an upsert by
record ID.

```ts
import { task } from "@nmt/jobs";
import { upsertReport } from "../reports.js";

export const sync = task({
  id: "sync",
  retry: { safe: true, maxAdditionalAttempts: 2 },
  run: async ({ id }: { id: string }) => upsertReport(id),
});
```

This allows three attempts in total. The additional count must be an
integer from zero through 3 on Free, 5 on Starter or 10 on Pro. Discovery
checks the declaration. Publication and new pins check plan eligibility.
A later upgrade never increases the accepted limit. Each new claim also
checks the current plan. A [submission key](task-submission.md) deduplicates
acceptance. It cannot deduplicate effects in a handler.

In **Projects**, open **Release** on the Jobs service. Each task shows
its timeout and retry policy. Under **Recent runs**, expand **Attempt
history** to see each attempt's start, confirmed stop, outcome and any
scheduled retry. A queued retry can still wait for capacity, allowance
or compatibility review. A successful run has a single **Result**.
For an interrupted run with retries off, check the destination for
effects before choosing **New run**. That action prepares a separate
submission with a new key.

## Timing and recovery

Apply the development migration `20261224054200_task_retries` with the
matching database package. Pause old workers before switching versions.
It links existing running and completed reservations to attempt one and
keeps retries off for previously accepted work.

[Execution](task-execution.md) gives each admitted attempt its own
reservation and generation. The first uses the run ID as its request ID.
Retries use fresh IDs. Only the active attempt may exchange a guest
credential. Unconfirmed cleanup retains capacity and blocks a successor.
The signed stop, compute charge, outcome, retry decision and any new
outbox intent commit together. A retryable running attempt retains one
queue slot and its original payload bytes until no retry remains possible.
Waiting consumes no attempt or running compute.

On a failed or interrupted attempt, full jitter draws a delay from zero
through 5 seconds for the first retry, 10 seconds for the second and
twice the previous window thereafter, capped at 15 minutes. PostgreSQL
stores the due time on the completed attempt. Lost notifications and
outbox reconstruction preserve it. The claim rechecks this time, the
original deadline, ownership, caller access, publication, holds, capacity
and allowance. Each attempt uses the original release, hardware and
payload. No retry starts at or after the absolute deadline. Only the
terminal transition starts input and result retention.

## Disposable verification

Use the [loopback setup](task-execution.md#disposable-verification) with
a fresh PostgreSQL database, a local Redis executable on PATH and Chrome
or Chromium. The browser fixture restarts the console worker against
the same disposable database. It simulates dependency failure and lost
assignment replies in the test guest adapter. The checked-in activation
settings remain closed.

```sh
npm test --workspace @nmt/jobs
npm run build --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
npm run test:catalog --workspace web
npm run test:image-publication --workspace web
cd apps/web
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
npx playwright test test/console/task-retries.spec.ts test/console/task-execution.spec.ts test/console/task-submission.spec.ts test/console/job-releases.spec.ts test/console/jobs.spec.ts --workers=1 --output=.next/retry-results
```
