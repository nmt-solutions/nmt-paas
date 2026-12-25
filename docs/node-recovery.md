# Recovering work on private nodes

## Approved acceptance boundaries for Story 65

- The primary Chromium journey uses separate owner and operator sessions and
  two independent loopback managers. Verify drain, loss of contact, blocked
  work, retained data and recovery after reload against observable guests.
  The browser fixture cannot prove physical termination or concurrent locks.
- The management and owner APIs on disposable PostgreSQL exercise competing
  recovery claims, revocation during delivery, disk affinity, capacity and
  retry safety. These checks cannot establish the browser experience.
- The signed manager, SDK and guest broker contracts exercise changed boots,
  stale assignments and results, lost replies and scoped cleanup. Synthetic
  observations cannot establish Linux process, KVM or storage fencing.

## Drain an enrolled node

Apply `20261225020342_node_drain` before deploying the database package and
all coordinators and private brokers together. Take older replicas out of
service first. They cannot enforce the drain. Use the existing
[private connections](private-node-placement.md) for each approved manager.

1. Under **Admin → Workload nodes**, confirm the host identity, select
   **Drain** and complete recent verification. This interrupts running work,
   including databases. Use it only when a service interruption is acceptable.
2. **Draining** withdraws the advertisement immediately. Existing private
   streams lose authority, and the coordinator requests a stop on the
   original manager even when public admission is closed. Unissued starts
   return to the queue under their original deadlines. Existing disk affinity
   still applies. Finish separately managed maintenance before resuming.
3. If a stop fails, review **Execution recovery**. Restore the authenticated
   connection to that manager and use **Stop and verify**. A lost response
   can leave a hold even if the guest has disappeared. The node must check
   absence again and sign the current operation. See the
   [incident procedure](execution-recovery.md).
4. **Drained** means there are no remaining execution reservations. Retained
   disks and backups still belong to their owners. Do not erase, reassign or
   provision the machine on the strength of this status. **Resume** requires
   zero reservations and the current inventory revision. Select **Check
   again** for a fresh signed preflight before admitting work. No stale check
   can reopen capacity. Starting [worker retirement](worker-retirement.md)
   permanently withdraws resume and reserves revocation for verified cleanup.

**Revoke** permanently disables the identity. It also discards the authority
to acknowledge outstanding stops. Isolate the host, close its private tunnel
and preserve its journal, process and disk evidence. **Node revoked** or
**Assignment changed** blocks in-console recovery. A conflicting node pin
holds both candidate hosts. The incident belongs to the original operator.
Even on the right node, a changed volume, generation, image or hardware
profile invalidates the assignment. Preserve the original journal binding.
Do not reconstruct it from a damaged row. There is no override, reassignment
or timeout that releases an uncertain guest.

## What owners see

In **Projects → Hardware**, a blocked start shows why hardware is held.
Database connections pause. The disk stays on its original host. After
confirmed cleanup and a successful new preflight, request a start on that
host to reopen the retained data. A spare can run unrelated eligible work.
An unexpected guest boot or credential change prevents either guest identity
from restoring a running observation. Stop and verify before restarting.

An unconfirmed attempt keeps its original reservation, owner and funded
lease. Its authenticated cumulative duration settles once on confirmed
cleanup. A missing heartbeat, reboot or lease expiry cannot establish that
the old writer is gone. A signed cleanup for another command, an expired
confirmation window or a withdrawn signer cannot settle the hold. A
task's original release, deadline, retry budget, checkpoint and compatibility
restrictions continue to apply. Only [retry-safe work](task-retries.md)
can retry after interruption. An already committed outcome survives cleanup.

## Verification and remaining acceptance

Build `@nmt/jobs`, `@repo/api-sdk`, `@repo/database` and `@repo/redis`.
From `apps/web` with the [disposable console](console-status-and-logs.md),
PostgreSQL 18.6 tools and OpenSSL available, run the following. The standalone
tests need a separate disposable loopback `AUTH_TEST_DATABASE_URL`. The
focused task cases seed deliveries on a real PostgreSQL outbox. They do
not require Redis or verify BullMQ transport.

```sh
npx --no-install playwright test test/postgres/node-recovery.spec.ts test/console/executions.spec.ts test/console/execution-recovery.spec.ts test/console/node-enrollment.spec.ts test/console/private-bindings.spec.ts test/console/source-releases.spec.ts --workers=1
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
node tests/run-auth-workflows.mjs tests/auth-workflows.test.ts
node tests/run-auth-workflows.mjs tests/image-cleanup.test.ts
node tests/run-auth-workflows.mjs --test-name-pattern="stale assignment cannot|revocation during a drain" tests/task-execution.test.ts
```

The browser uses two separately signed loopback listeners and a disposable
PostgreSQL 18.6 cluster. It verifies a committed row after reconnecting and
reopening the same disk. The guest identities, KVM evidence, resource
limits, partition and node receipts are synthetic. The reboot test changes
the reported boot identity. It does not reboot any machine.

Actual multi-host acceptance for #108 remains open. Use two separately
authorized Linux/KVM workload hosts on the [approved bundle](adr/0006-use-kata-containerd-qemu-for-public-workloads.md)
with independent host and key registration, measured profiles, protected
journals, dedicated data devices and authenticated private links. Run
`go test -mod=readonly ./...` in `apps/node-manager` on an approved builder.
Repeat the partition, lost stop, drain, revocation and reboot cases under
load. Record the lease and generation, local watchdog expiry, process and
VM absence, detached mounts, writer exclusion, retained SQL rows, closed
traffic, rejected old grants and results, and reconciled usage before reuse.
Keep unresolved machines isolated. Public admission and provisioning stay
closed.
