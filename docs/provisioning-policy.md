# Operator policy for machine provisioning

## Approved acceptance boundaries for Story 66

- The primary Chromium journey signs in as an owner and an operator, saves
  policy after recent verification, competes for capacity through Projects,
  reloads Admin and Hardware and checks reservations, usage and the wait
  deadline. The disposable console cannot prove PostgreSQL lock ordering.
- The authenticated console API checks operator scope, stale revisions and
  forged infrastructure choices. It cannot establish presentation.
- Resource requests, reconciliation and the provisioning handoff on disposable
  PostgreSQL check concurrent workers, price and count holds, uncertain outcomes,
  restart, cancellation and expiry. Synthetic inventory cannot verify real
  machines, provider costs, enrollment or sanitization.

## Operator workflow

Deploy the `20261225025745_provisioning_policy` migration and the database
package with all console and reconciliation replicas. The migration creates
empty inventory. There is no registration API or environment switch.

1. In **Admin → Machine provisioning**, an operator with the admin permission
   sees only assigned pools. Each starts off with four slots and a ₹0 budget.
2. Choose a limit from one to four and enable planning. For a paid machine,
   check the displayed machine price and enter a total budget in rupees.
   Both are required for a paid plan. A zero-price machine needs no budget.
3. Choose **Save policy** and complete recent verification when requested.
   A concurrent edit requires a refresh. The console shows the saved policy,
   planned and uncertain machines, occupied slots and held amount. Enabling
   planning cannot open public admission or run a machine. An approved
   [existing host](existing-host-enrollment.md) has a separate Add action.
   A [MAAS worker](maas-worker.md) has a separate Provision action in
   disposable rehearsals only.
4. Turn planning off to withdraw unissued plans. Existing workloads and
   uncertain operations stay in place. An enabled policy cannot reduce
   limits below commitments. No renewal, monthly reset, refund or unattended
   release of uncertain costs is assumed.

A trusted inventory administrator registers each pool with an immutable
operator ID, name and one fixed, all-inclusive price per machine in integer
INR paise. Treat this as a ceiling for the complete operation. Leave variable,
recurring or unverified costs out. Each candidate has one globally unique
host ID and one reviewed bundle digest using the
[node identity format](node-enrollment.md). Machines start quarantined.
Keep inventory registration and changes separate from console writes.
Register or reorganize inventory with planning off, after reconciling
existing commitments. Restrict the console role to reading machine inventory,
editing only the policy columns, and managing unissued plans. Never register
the failed P18 erase target. Its disk remains quarantined.

## Durable handoff

- Service definitions, releases and owner requests retain their original
  identities. [Resource starts](resource-starts.md) own the wait deadline
  and physical allocation. Only an existing verified node can receive an
  allocation. A plan never inserts a workload node, consumes customer
  compute or assigns a disk.
- A funded, unpinned start with no placement can request a machine. Match
  a reviewed host and bundle for that workload, size and storage. Existing
  database writers, resumed volumes, resizes, maintenance, invalid sizes and
  account waits cannot trigger a new machine. A task attempt that rolls back
  before reservation retains its existing queued run and deadline. It cannot
  leave a speculative machine order behind.
- The allocator locks eligible pools in ID order and reads commitments
  again under lock. Registered nodes count even if revoked or draining.
  A machine counts once, including a pending or uncertain operation.
  The budget covers the pool's provisioning commitments. It excludes costs
  incurred outside that policy. Each owner and request pair can hold one
  operation. Selection follows pool ID then host ID and never crosses a
  quarantine. There is no customer pool, price or machine input.
- A pending operation is unissued. Losing a required measurement, leaving
  the host wait, quarantine or withdrawal of approval removes unissued
  work. The ordinary five-second recovery sweep retries eligible requests
  under the original 900-second deadline. A released slot can serve another
  request. Owners see the wait in **Projects → Hardware** without machine
  identities, operator details or prices.
- The server-only `provisioningHandoff` lists operation IDs, pins, price,
  originating revision and state for reconciliation. A read grants no
  authority. The [existing-host adapter](existing-host-enrollment.md)
  rechecks current policy, demand, ownership, evidence and deadline under
  lock and persists uncertainty before any external action. It reconciles
  ambiguous outcomes under the same ID before retry. Expiry, cancellation
  and disabling the pool cannot clear uncertainty. Enrolled and cleaned
  operations retain their commitments and leave the handoff. The
  [MAAS adapter](maas-worker.md) adds allocation and deployment checks to
  this claim. Only a completed [ephemeral worker retirement](worker-retirement.md)
  returns an enrolled slot. The original price continues to count against
  the approved budget. The machine and its enrollment stay excluded.

## Disposable verification

Build `@nmt/jobs`, `@repo/api-sdk`, `@repo/database` and `@repo/redis`.
From `apps/web`, run the following with the [console harness](console-status-and-logs.md)
and an isolated loopback `AUTH_TEST_DATABASE_URL` for the PostgreSQL tests.

```sh
npx --no-install playwright test test/console/provisioning-policy.spec.ts test/console/resource-starts.spec.ts test/console/node-enrollment.spec.ts --workers=1 --output=.next/policy-results
npm run test:capacity
npm run test:auth
npm run test:catalog
```

The browser uses synthetic identities and PGlite. PostgreSQL tests seed an
uncertain adapter outcome and restart reconciliation in another Node process.
This evidence covers planning only. Public activation, spending and all
machine actions stay closed. Linux/KVM hosts are separate. No live provider,
real capacity, billing, isolation or sanitization acceptance is claimed.
