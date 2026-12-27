# Mandatory task cleanup

## Approved acceptance boundaries for Story 44

- Chromium drives an owner through publication and a failed run, a lost
  stop reply and a console worker restart. It checks progress after reload,
  guest removal and measured usage while customer finalization is unavailable.
  This cannot establish real workload isolation.
- The private guest and signed node contracts, PostgreSQL and the worker
  process exercise revoked authority, failed or stale replies, missing
  release data during a stop, concurrent recovery, capacity and one-time
  settlement. Physical termination and public activation require separate
  host checks.

## What owners see

Open **Projects** and choose **Release** on the Jobs service.
**Cleaning up** means the attempt is ending. **Task access revoked**
means the guest can no longer submit output. An owner cancellation
continues to show **Cancelling**.

**Recovery required · Hardware held** means the platform still needs proof
that the guest stopped. **Retrying cleanup** means NMT is checking again.
An operator can inspect the incident in [Execution recovery](execution-recovery.md).
After confirmation, expand **Attempt history** to see the outcome and
when the hardware was released. Check any external effects before
resubmitting interrupted work.

## Recovery contract

The existing PostgreSQL reservation is the cleanup record. Each attempt
owns a separate request, execution and generation. A committed outcome or
[cancellation cutoff](task-cancellation.md) withdraws the guest verifier
and requests cleanup. Lost guest exchanges and unconfirmed machine replies
record an interruption without replacing an accepted result or checkpoint.
The worker also withdraws access on revoked nodes, which cannot supply
trusted cleanup evidence. Their reservations stay held.

Reconciliation runs from PostgreSQL even with delivery paused, allowance
exhausted or a compatibility hold in place. With public admission closed
it only recovers previously issued tasks. It sends no assignment or
renewal. Mandatory cleanup never invokes a customer hook.

Every stop commits its command identity before contacting the node. An
interrupted stop retains its confirmation window. Later requests keep the
original grace cutoff and target the same guest. The reservation must
match the issued identity before dispatch and on receipt. Missing release
data keeps the reservation held until the record is restored. Only a matching
signed terminal observation can settle the [remaining usage](compute-usage.md), release
the hold and settle the attempt together. Normal retry, checkpoint,
deadline and terminal retention rules still apply.

## Disposable verification

Use the [loopback setup](task-execution.md#disposable-verification) and
the migrations through `20261224072817_task_cancellation`. No new migration
or credential is required. From `apps/web`, run

```sh
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
npx playwright test test/console/task-cleanup.spec.ts --workers=1 --output=.next/task-cleanup-results
```

The browser fixture loses the first stop receipt, kills the worker
during the next stop and restarts with admission closed. It uses a
synthetic failed task with no customer hook, an exhausted allowance and
a compatibility hold. Public workloads stay disabled. Real VM termination
and fencing still require the separate approved Linux host.
