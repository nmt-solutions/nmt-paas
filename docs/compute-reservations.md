# Shared compute reservations

## Approved acceptance boundaries for Story 52

- Chromium drives the owner console across projects, reloads and a narrow
  viewport. Check admitted and waiting starts, remaining allowance, usage
  and release against the loopback guest. The browser database serializes
  transactions and cannot demonstrate concurrent PostgreSQL locking.
- The owner API and workers share a disposable PostgreSQL database. Race
  starts, renewals and delivery, then check the surviving reservations,
  signed usage, original grant and work that can proceed after cleanup.
  These checks cannot verify presentation.
- The signed execution contract and synthetic guest expose lost replies,
  interrupted workers and duplicate settlement. They cannot prove isolation,
  physical termination or live provider readiness. Public admission stays closed.

## What the owner sees

**Account** shows the monthly total used and the amount available across all
projects. Reserved compute covers work that already has hardware. Choose
**Exact units** to see all three amounts in milli-CU-milliseconds. At the
Free rate, a two-minute VM check at 0.5 CU reserves 60,000,000 units. The
check itself incurs no usage.

**Waiting for compute allowance** means the next reservation does not fit.
It holds neither hardware nor compute. Release an unissued reservation or
wait for another workload to finish. The existing [start queue](resource-starts.md)
rechecks eligibility up to its original deadline. Accepted tasks and hooks
keep their own durable queue and absolute deadline. Exhaustion, compatibility
holds and unavailable hardware remain independent decisions.

## One reservation per start

Deploy the console and workers together after the [usage migration](compute-usage.md).
The existing `ResourceStarts` row is the commitment. There is no second
counter to reset or refund after a crash. Under the account lock, read the
current grant and all other reserved or unconfirmed starts across projects
and hosts. The node lock protects concurrent physical assignment. Repeat
both checks before issuing authority and on renewal.

- A diagnostic holds its full cap. A release build holds its entire profile
  timeout. An app starts with 180 seconds for readiness and replacement.
  PostgreSQL starts with 300 seconds. A task or hook holds up to 300 seconds,
  limited by its attempt timeout. Platform maintenance costs no customer CU.
- An issued execution holds its funded interval less confirmed running time.
  For renewable workloads the interval ends at the earlier lease or hard
  deadline. A resize also covers the successor at its selected rate.
  During replacement both guests count independently.
- An extension that cannot fit leaves the original lease in place. Heartbeats
  can still record usage. Begin shutdown inside the funded interval, allowing
  up to 60 seconds for PostgreSQL or 30 seconds for apps, tasks and builds.
  Shorter attempts and builds retain their own timeouts. The additional
  confirmation window never grants compute.
- A missed reply or worker crash leaves the last committed authority held.
  Only verified termination settles the final signed duration and releases
  the hardware. Replaying a receipt cannot charge that interval twice.
  An issued lease belongs to its original UTC grant even after rollover.
  Any [purchased compute](compute-extensions.md) needed for that lease
  stays reserved across the reset if the purchase remains valid.
  Unissued starts still need room in the grant they will draw from.

## Reproduce on loopback

Use the [console setup](console-status-and-logs.md) and the
[task replica setup](task-replicas.md#reproduce-on-loopback). After building
the workspace packages, run from `apps/web` with disposable PostgreSQL and
`redis-server` available for the worker tests.

```sh
npx playwright test test/console/compute-reservations.spec.ts --workers=1 --output=.next/reservations-results
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
```

The browser starts with 600,000,000 units available. A 1 CU build runs
for 3,600 ms and a 0.5 CU app for 21,600 ms. After verified cleanup and
release of the competing reservation, 585,600,000 units remain.
