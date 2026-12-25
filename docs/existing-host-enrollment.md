# Adding an approved existing host

## Approved acceptance boundaries for Story 67

- The primary Chromium journey uses Projects and Admin to request capacity,
  verify the operator, add an approved machine, reconcile a lost response,
  reload, handle failure and clean up. It checks denials and placement.
  PGlite cannot establish concurrent PostgreSQL behavior.
- The authenticated API and resource request workflow on disposable
  PostgreSQL exercise stale authority, competing claims, cancellation,
  inventory and budget holds. They cannot establish presentation.
- The signed SDK and Linux manager contracts cover the fixed template,
  private routing, single-use grants, durable host identity and cleanup.
  Independent loopback peers cannot prove actual hardware, deployment,
  private network isolation or sanitization.

## Operator workflow

Start with [machine provisioning policy](provisioning-policy.md). Inventory
registration and machine preparation are separate from customer requests.
The operator must have admin permission, recent verification and ownership
of the pool. Enabling a pool permits planning. Adding an existing host also
requires an explicit operator action on a funded, waiting request.

1. In **Admin → Machine provisioning**, find the planned host in its pool.
   Choose **Add** and complete verification if requested. The browser submits
   the operation ID, observed pool revision, attempt and action. It cannot
   choose a connection, key, machine, price or template.
2. **Checking host** means a claim is outstanding. Reload to read status.
   After an interruption allow up to 60 seconds for a claim to expire.
   **Outcome unknown** keeps the slot and cost. **Check outcome** inspects
   the same operation and retries preparation only on signed absence.
3. **Preflight failed** keeps the host out of placement. Check the local
   installation, bundle, identity and tunnel before another attempt.
   Changing policy, quarantine or expiry can leave cleanup as the only action.
4. **Clean up** permanently disables this pending identity. **Check cleanup**
   reconciles a lost cleanup response. Cleanup persists a tombstone even
   when preparation has yet to arrive. It never touches a workload, disk,
   existing node or unrelated file. The machine and price remain held for
   independent review. No retirement, credit or automatic reuse is implied.
5. **Enrolled** records the completed operation. **Workload nodes** shows
   current health, expiry, drain, reservations and revocation. Use the
   [normal node controls](node-recovery.md) after enrollment. Planning
   and the enrolled node occupy one slot in total. The allocator retries
   the original service request separately under its original deadline.

## Deployment requirements

Apply `20261225032658_existing_host` after the policy migration. Upgrade the
database package, SDK, management processes and native Linux amd64 manager
together. The inventory starts empty. Leave unverified machines quarantined.
The approved catalog, pool defaults, per-host measurements and
[activation gates](service-hardware.md) still apply.

- A trusted inventory administrator verifies the existing, dedicated Linux
  machine, unique machine ID, owning operator, manager keys, installation,
  price and private tunnel. Use the exact [node enrollment](node-enrollment.md)
  host hash, bundle digest, KVM, canary, storage and network requirements.
  This adapter assumes an installed manager and runtime. It installs the
  approved identity only. It cannot open SSH, install software, run scripts,
  buy a machine, or manage power.
- Register the pool and machine through trusted inventory. Add one
  `ExistingHosts` row with the matching `poolId`, `hostId`, `bundleDigest`,
  a fresh lowercase UUID `nodeId`, a short non-sensitive display `name`,
  `publicKey` (receipt key in lowercase raw hex), exact local tunnel
  `endpoint` and `template` set to `existing-linux-v1`. Approvals are immutable.
  Use literal loopback, a dedicated port and the exact `/api/v1` prefix.
  Protect the encrypted, mutually authenticated tunnel from browsers and
  workloads. No shared listener, DNS, redirect, proxy or single-node fallback
  is supported for bootstrap.
- Give the console read access to the approval name and host ID for status
  and retain its policy and unissued planning privileges. Keep registration,
  DDL, truncation and removal out of application roles. Configure
  `PROVISIONER_DATABASE_URL` for the server-side provisioner using a separate
  PostgreSQL principal on the **same** primary and schema. It must read
  inventory and commitments, lock the same demand, account, grant, service,
  node and pool rows as the allocator, perform normal account reconciliation,
  update attempt and outcome columns and insert verified workload nodes.
  It has no authority to register inventory or change policy. Review
  column privileges, trigger access and row policies before deployment.
  The local fixtures share a disposable database principal.
- In the provisioner's [private directory](private-node-placement.md),
  supply the exact matching `WORKLOAD_NODE_CONNECTIONS` entry and an
  additional `provisionerKey` (base64 Ed25519 PKCS#8 DER). This signing
  pair must be unique per host and separate from management, receipt and
  broker keys. Give the manager only its corresponding
  `NODE_PROVISIONER_VERIFICATION_KEY` (base64 SPKI DER). Keep the private
  provisioner key off ordinary worker replicas. Protect all keys at runtime
  and exclude connection details, requests, headers and grants from logs.
- On the manager, leave the manual `/etc/nmt/preflight.json` absent. Install
  a protected read-only `/etc/nmt/existing-host.json` with exactly seven
  string fields. Copy the reviewed `template`, `poolId`, `nodeId`, `hostId`
  and `bundleDigest`. Set `ownerId` to the pool operator ID and `networkPeer`
  to the independent private TLS peer specified for node enrollment.
  Never use a customer account or browser values to populate this file.
  Provide an empty persistent `/var/lib/nmt/bootstrap` directory writable
  only by the manager, with protected parents and reliable file locks,
  atomic rename and directory sync. Retain its journal across restarts
  and restores. Never remove a tombstone to retry a machine.

## Recovery contract

The provisioner checks current demand, owner and service, hardware evidence,
account funding, pool approval, price, budget, count, endpoint and pins under
the allocator's locks. It commits uncertainty and an attempt number before
network access. No transaction spans an HTTP exchange. The same checks
precede preparation, preflight and publication. Cleanup remains available
after withdrawal for the exact operator and operation only.

The private `POST /api/v1/node/bootstrap` route accepts only inspect, prepare
and cleanup with the fixed template, operation, pool, node, host, owner,
bundle digest and fresh challenge. The [single-use grant](scoped-node-operations.md)
expires on the manager after 15 seconds. A signed peer proof precedes
delivery. The manager signs the exact report with the receipt key using
the `nmt-bootstrap-v1` prefix and LF. Only a matching challenge and scope
can establish absence, preparation or cleanup. An unreadable or mismatched
journal leaves the outcome unresolved.

A second exchange uses ordinary management authority and a fresh, scoped
enrollment grant. Only a verified preflight with the pinned baseline, bundle
and positive headroom can commit the operation and node together within
20 seconds. The normal two-minute freshness rule and per-profile checks
still govern actual placement. Reconcile journals independently before
restoring management state. Keep uncertain machines isolated.

## Verification and remaining acceptance

Build `@nmt/jobs`, `@repo/api-sdk`, `@repo/database`, `@repo/redis` and
`@repo/queues`. Use the [isolated browser harness](console-status-and-logs.md)
and disposable loopback PostgreSQL for the following checks.

```sh
npm run test:node --workspace @repo/api-sdk
npm run test:capacity --workspace web
npm run test:auth --workspace web
npm run test:catalog --workspace web
cd apps/web
npx --no-install playwright test test/console/existing-host.spec.ts test/console/existing-host-failure.spec.ts test/console/provisioning-policy.spec.ts test/console/node-enrollment.spec.ts test/console/resource-starts.spec.ts --workers=1 --output=.next/host-results
```

The loopback peers simulate hardware and identity installation. Run
`go test -mod=readonly ./...` from `apps/node-manager` on an approved Linux
amd64 builder. Native Go test execution is blocked on this Windows machine.
Before real acceptance, independently authorize two dedicated Linux/KVM
hosts and verify least privilege, tunnel isolation, local journal recovery
across crashes, lost replies, real measurements, competing admission,
cleanup, drain and revocation under load. No public activation or real
enrollment is established here. The [MAAS adapter](maas-worker.md) uses
the same enrollment contract after deployment. Retirement remains separate.
The failed P18 disk remains quarantined regardless of its reported status.
