# Cancelling task runs

## Approved acceptance boundaries for Story 43

- Chromium drives the signed-in owner's Release dialog across queued,
  waiting and running cancellations. A second session checks foreign access.
  Reload, delayed output and disposable machine and usage observations
  exercise persistent outcomes. They cannot verify Linux isolation.
- The authenticated console API, PostgreSQL, BullMQ and the private guest
  and signed node contracts exercise concurrent actions, delayed startup
  receipts, stale authority, time limits, recovery, capacity and billing.
  Physical termination and public activation require separate host checks.

## Stop a run

Open **Projects**, choose **Release** for the Jobs service and select
**Cancel run** next to the run ID. Use **Older runs** to reach a run outside
the latest five. The action affects that one submission.
Future schedule occurrences stay enabled. Cancellation cannot undo effects
the handler already produced.

- **Queued**, including a queued retry, and **Waiting** become **Cancelled**
  immediately. A checkpoint remains readable for its normal retention period.
- A running or starting attempt shows **Cancelling**. Its guest credential
  is withdrawn and the worker requests a bounded stop. **Recovery required**
  means the platform cannot yet confirm termination. Hardware stays reserved
  while the worker checks again. The existing operator recovery flow can
  inspect the same execution.
- **Cancelled** is final. Reusing the submission key returns the original
  run. A successful result already committed before cancellation still wins.
  A pending retry or checkpoint never starts a successor after cancellation.

The original deadline includes time spent waiting for capacity, allowance,
compatibility review, retry backoff and checkpoint resumption. After that
deadline no new guest or result is accepted. A reset, extension or
compatibility acknowledgment cannot revive the run.

## Stop evidence

The console sends a same-origin JSON `DELETE /api/jobs/runs` with just
`runId`. Only the current owner can cancel. A backend submission key
cannot stop work. Cancellation requires no remaining compute allowance.
The database serializes the request with dispatch and result acceptance.

The signed task stop carries the original grace cutoff. The node allows
up to 30 seconds for graceful exit, shortened by the lease or execution
deadline. Delivery delays and retries consume the same window. Hard stop
confirmation has a 30-second timeout. A timeout alone never frees capacity.
Only a matching signed cleanup receipt settles the measured running time,
ends the attempt and releases hardware in one transaction. Otherwise the
platform retains the reservation for recovery. A released wait costs no
runtime CU. Normal terminal data and submission key retention still apply.

## Disposable verification

Apply `20261224072817_task_cancellation` after the checkpoint migration.
Deploy the matching database package, API SDK, node manager and workers
together. Follow the [loopback setup](task-execution.md#disposable-verification).
From `apps/web`, run

```sh
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
npx playwright test test/console/task-cancellation.spec.ts --workers=1 --output=.next/cancel-results
```

The fixture uses synthetic users, a private database and a disposable signed
node. Public activation stays closed. The approved Linux host still needs
independent shutdown, fencing, metering and isolation evidence.
