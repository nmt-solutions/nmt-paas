# Customer finalization hooks

## Approved acceptance boundaries for Story 45

- Chromium drives the owner's Release dialog through failure, cancellation,
  blocked dispatch and recovery. Reloads and disposable guest observations
  verify separate outcomes and cleanup, without proving host isolation.
- The Jobs SDK and build report exercise registration, retry safety and
  guest handler selection. They cannot verify the account's current plan.
- PostgreSQL, BullMQ and the signed node and guest contracts exercise
  concurrent delivery, pinned releases, limits, revoked authority, overdue
  stop confirmations, confirmed termination and measured usage. Real Linux
  fencing and public activation require separate evidence.

## Register on the task

Add either hook or both to the [task definition](jobs-task-setup.md).
The guest receives the original JSON input and the same run ID on every
attempt. Returning normally succeeds. Throwing or rejecting fails the hook.
Return values and exception details stay in the guest.

```ts
import { task } from "@nmt/jobs";
import { createReport, markFailed, discardDraft } from "../reports.js";

export const report = task({
  id: "report",
  run: ({ id }: { id: string }) => createReport(id),
  onFailure: {
    run: async ({ id }, { runId }) => {
      await markFailed(id, runId);
    },
  },
  onCancel: {
    run: async ({ id }, { runId }) => {
      await discardDraft(id, runId);
    },
  },
});
```

Each hook defaults to one attempt. Only declare a hook safe to repeat if
the destination can handle duplicate effects, including after a lost reply.
For example, on Starter or Pro, add
`retry: { safe: true, maxAdditionalAttempts: 2 }` alongside that hook's
`run`. The task's own retry setting never opts in either hook.

| Plan    | Time per hook attempt | Total attempts |
| ------- | --------------------: | -------------: |
| Free    |            30 seconds |              1 |
| Starter |            60 seconds |              3 |
| Pro     |           300 seconds |              3 |

The **Hardware** dialog's **Customer hook** selection applies to new
runs. Without a separate selection the hook uses the task size. Both
require verified hardware for their workload. Each hook uses the owner's
shared compute and task concurrency. A later upgrade cannot extend the
accepted limits. The original deadline and data retention clock still apply.

## Outcomes and recovery

In **Projects**, open **Release** for the Jobs service. **Recent runs**
shows the task outcome and a separate line for its hook. Open **Hook
history** for timing, retry decisions and confirmed hardware release.
If the worker goes offline during shutdown, the hook shows **Recovery
required** once the confirmation window ends. Hardware stays reserved
until the platform can verify the stop.

- A confirmed handler failure selects `onFailure` after task retries end.
  A successful task, an expired queue entry or an uncertain interruption
  does not select a failure hook. Check external effects after an interruption.
- Owner cancellation selects `onCancel`, including for queued runs and
  released waits. For an active guest, [mandatory cleanup](task-cleanup.md)
  must confirm termination first. Cancellation takes precedence over a
  pending failure. A committed successful task stays successful.
- The terminal task and hook intent commit together. The worker rechecks
  ownership, caller access, the pinned build, compatibility, allowance,
  capacity and time remaining. A hold delays dispatch without consuming
  an attempt. Restoring allowance leaves compatibility review in force.
- Each attempt gets fresh scratch, a new request, a separate VM and a
  single-use verifier. It cannot checkpoint, replace a result or start
  another hook. A lost reply keeps hardware reserved until a signed stop.
  Only opted-in hooks can retry after interruption, with the same
  [backoff](task-retries.md) as tasks. External effects can occur more
  than once.

## Disposable verification

Pause old workers before applying `20261224084019_task_hooks`. Deploy the
matching database, API SDK, Jobs SDK, worker and node manager together.
Existing releases have no hooks. Follow the
[loopback setup](task-execution.md#disposable-verification) with fresh
local data, synthetic sources and the checked-in public gates closed.

```sh
npm test --workspace @nmt/jobs
npm run build --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
npm run test:node --workspace @repo/api-sdk
npm run test:image-publication --workspace web
cd apps/web
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
npx playwright test test/console/task-hooks.spec.ts test/console/task-cancellation.spec.ts test/console/task-cleanup.spec.ts --workers=1 --output=.next/hook-results
```

The browser fixture changes the disposable allowance and compatibility
record and restarts the worker. Only a separate approved Linux test can
verify Kata isolation, actual fencing and enforcement of physical limits.
