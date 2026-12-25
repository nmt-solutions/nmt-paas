# Retiring an ephemeral worker

## Approved acceptance boundaries for Story 68

- The primary Chromium journey uses Projects and Admin to verify drain,
  persistent progress after reload, recovery, evidence, lost replies and
  the effect on owner placement and pool commitments at phone width.
  The disposable console cannot prove concurrent PostgreSQL locking.
- The management and capacity APIs on disposable PostgreSQL check operator
  scope, current policy, competing and stale requests, restart, retained
  data and holds. These checks cannot establish presentation.
- Independent loopback peers verify the private manager, inventory,
  fencing, sanitization and release contracts against synthetic identities
  and a memory-backed fake disk. They cannot establish physical erasure,
  actual fencing, P18 or authorization for a real machine.

## Availability and approval

**Live retirement is closed.** The shipped MAAS configuration is empty.
P18 failed after the controller reported Ready and an independent full read
found the canary. Keep the disk from `dxhy4x` quarantined even if moved or
registered under another name. Never approve that disk, the controller or
the sample machine. No live provider, reimage, power or erase procedure is
included. Public workload admission stays closed.

The [MAAS rehearsal](maas-worker.md) has three separately pinned TLS
listeners on literal loopback. A separate retirement approval in the
disposable console copy binds a dedicated ephemeral role, node, host,
system ID, hardware UUID and one synthetic disk with a UUID serial and
known length up to 1 MiB. The third listener independently inspects
ownership, fencing, protected data, identity removal, full disk contents
and command outcomes. Its private evidence stays off the browser.
Changing those pins invalidates an outstanding retirement. Enrollment,
planning policy, account demand and credentials cannot grant approval.

## Operator journey

1. Under **Admin → Machine provisioning**, match the named machine and
   choose **Retire**. Confirm **Drain and retire** and complete recent
   verification. The pool operator authorizes one immutable enrollment.
   This permanently withdraws the worker, even if it was already drained.
   Ordinary [node drain](node-recovery.md) remains reversible elsewhere.
2. **Workload nodes** shows remaining reservations. Unissued requests can
   wait again under the original deadline. Use **Execution recovery → Stop
   and verify** for missing receipts. An expired lease, missing guest or
   empty work list cannot settle a guest or certify fencing. Issued work
   keeps its owner and charge under [execution recovery](execution-recovery.md).
3. **Check retirement** revalidates signed cleanup for issued work and
   requires independent proof of guest termination, detached writers and
   durable exclusion of new starts. Resolve any inventory conflict before
   retrying. A lost manager cleanup response leaves a fenced operation.
   The next check inspects the signed bootstrap tombstone for that same
   operation. Independent confirmation and local revocation precede release.
4. **Quarantined** keeps the slot and price held. **Verify and release**
   checks the original fence and the entire approved fake disk. A partial
   read, changed identity, nonzero byte, surviving canary or digest mismatch
   blocks release. The test fixture alone changes its in-memory buffer.
   The console never writes a disk.
5. **Release unconfirmed** preserves the command ID. **Check release**
   reconciles both inventory views and fresh independent evidence against
   the retirement, enrollment, scan and command. A retry needs a matching
   terminal rejection that excludes late delivery and the same deployed
   machine. Leave an ambiguous command isolated. **Released** returns one
   pool slot. The price still counts against budget. The revoked identity,
   serial and enrollment stay reserved permanently. Expand **Retirement
   evidence** to review the verified byte count and release time.

Retirement refuses database and maintenance history, occupied machines,
retained volumes, application image storage and resume pins. It leaves
[disks and backups](postgresql-retention.md) intact. Use separate authorized
data-preservation or migration procedures for those hosts. Retirement
cannot delete, move or unlock their data.

## Deployment and recovery

Apply `20261225043531_worker_retirement` after the MAAS migration and
upgrade the database package, console and coordinators together. Remove
older writers first. Preserve the [separate provisioner](existing-host-enrollment.md).
Give the console read access to retirement status and the verified length.
The provisioner needs to lock node, machine and pool rows, inspect assignment
and occupancy history, insert and advance retirement rows and withdraw
node authority. Keep inventory registration, DDL, truncation and deletion
outside application roles. Keep the private manager connection through
verified cleanup. Remove its routing and signing material after revocation.

PostgreSQL serializes the drain with placement and pins the set of issued
guest assignments. Losing an assignment during a partial restore blocks
the retirement even if the node reports no guests. Every operator action uses
the current policy and node revisions. A check claims one attempt for up to
60 seconds. Transactions end before network I/O. On a crash, reload, let
the claim expire and check again. Late replies cannot advance a newer
attempt. A policy edit invalidates an outstanding check. Turning planning
off does not prevent the current operator from explicitly retiring a
previously paid machine. Preserve the retirement ledger and independent
journals across recovery. Do not drop a hold or edit the evidence to
resolve a disagreement.

## Local verification and remaining acceptance

Use the [isolated console harness](console-status-and-logs.md), the workspace
builds in [existing host verification](existing-host-enrollment.md) and
a separate disposable loopback PostgreSQL database for the API suites.
Redis and PostgreSQL 18.6 tools are required for the placement and node
recovery regressions.

```sh
npm run test:capacity --workspace web
npm run test:auth --workspace web
cd apps/web
npx --no-install playwright test test/console/maas.spec.ts test/console/private-placement.spec.ts test/postgres/node-recovery.spec.ts --workers=1
```

P18 and separate authorized Linux/KVM acceptance still require new,
independently approved disposable hardware. Verify actual process and
writer fencing across reboot, ownership and key withdrawal, journal
durability, controller permissions, late-command exclusion, independent
media verification and protected-data recovery. The synthetic single-disk
scan and loopback release response establish none of these physical facts.
