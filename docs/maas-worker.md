# Provisioning one MAAS worker

## Approved acceptance boundaries for Story 67

- The primary Chromium journey requests capacity through Projects, verifies
  the operator in Admin and follows a paid plan through interrupted allocation,
  deployment and enrollment. Reloads check status, held cost, the one enrolled
  node and placement. PGlite cannot establish PostgreSQL lock behavior.
- The authenticated management workflow on disposable PostgreSQL checks
  competing claims, stale replies, policy and demand changes, restart and
  retained commitments. It cannot prove browser usability.
- Independent disposable loopback peers exercise the MAAS API 2.0 wire
  contract, private access evidence, bootstrap and signed preflight. They
  check machine identity, ambiguous outcomes, duplicate effects and secret
  exclusion. They cannot prove P18, actual BMC isolation, Linux deployment,
  capacity or media sanitization.

## Current availability

**Live provisioning is closed.** The shipped `apps/web/src/config/maas.json`
is empty. The only supported review is a disposable loopback rehearsal.
Neither a credential, an operator policy nor a Ready status enables live
use. The P18 erase failed. The disk from `dxhy4x` remains quarantined even
if moved or re-registered. Never approve that disk or the lab controller.
The database also excludes both recorded system IDs from MAAS workers.

Apply `20261225040915_maas_worker` after the existing-host migration.
Update the database package and all replicas before registering inventory.
The migration adds no approvals. Use the separate console, inventory and
[provisioner roles](existing-host-enrollment.md). The console needs read
access to the controller ID for pool eligibility. Only the provisioner
needs the other MAAS pins, the connection directory and permission to
update the operation stage, command ID and blocked status.

## Operator journey

1. A [funded start](resource-starts.md) waiting for a measured host can
   reserve one approved machine under the [pool policy](provisioning-policy.md).
   The owner sees the original wait and deadline in Projects. The owner
   cannot select a pool, provider, machine or cost.
2. Open **Admin → Machine provisioning** as the pool operator. Check the
   held amount and choose **Provision** for that worker. Complete recent
   verification if prompted. The operation can allocate, deploy and enroll
   only the approved identity.
3. **Allocation unconfirmed** or **Deployment unconfirmed** keeps the slot
   and price. **Check MAAS and continue** reads inventory and resumes the operation
   when the evidence agrees. An interrupted claim can take 60 seconds to
   expire. For **Deployment in progress**, check again after installation.
4. For **Check inventory and access**, verify the controller, ownership,
   operation record, private management isolation and machine pins. For
   **Preflight failed**, verify the installed image, host identity, tunnel
   and Linux/KVM evidence. The manager can reconcile a lost bootstrap
   response without installing a second identity. Leave disputed machines
   isolated. Cancellation, expiry, quarantine and withdrawal of policy
   stop further provisioning and retain issued commitments for review.
5. **Enrolled** and **Preflight passed** show the verified worker. The
   normal allocator handles placement under the original account limits.
   Check **Workload nodes** for reservations, drain and revocation. The
   operation and node share one slot and one fixed-price commitment.
   Only separately approved disposable workers support the
   [retirement rehearsal](worker-retirement.md). Provisioning cannot
   reclaim a machine, erase a disk or refund a cost.

## Boundaries and recovery

- Trusted inventory adds the controller ID, system ID, hardware UUID and
  boot disk serial together on the immutable `ExistingHosts` approval.
  The host hash, manager receipt key, private manager route, operator, bundle,
  node ID and pool keep the existing enrollment contract. An approval
  cannot switch adapters. Keep the machine quarantined until independently
  verified. Only dedicated ephemeral workers qualify.
- The test copy binds one pool, controller, MAAS account, resource pool,
  private BMC address and private preflight peer in reviewed application
  configuration. Two independent TLS authorities pin separate literal
  loopback listeners. There is no caller-supplied hostname, proxy, redirect
  or alternate connection. The fixture supplies a synthetic `MAAS_API_KEY`
  only for OAuth 1.0 authorization headers on the controller connection.
- A separate read-only access peer answers a fresh challenge for the
  controller and system ID. It must establish private controller and BMC
  access, the dedicated worker, matching disk, hardware, host and pool,
  absence of quarantine, and the operation responsible for allocation and
  deployment. This is an independent NMT evidence contract. No BMC
  credentials or direct BMC commands pass through the provisioner.
- The adapter checks the MAAS 3.7.5 API 2.0 version, authentication support,
  combined rack and region controller, current user, dedicated single-machine
  inventory and individual machine. Both views must agree on an unlocked
  amd64 Redfish machine, identity, pool, state, owner and deployed image.
  A pre-existing allocation, another owner, inconsistent or additional
  inventory, or missing evidence blocks progress. MAAS can omit
  `agent_name`. It is never accepted as proof.
- Each mutation commits its stage and fresh command UUID before sending.
  The stable operation UUID and command UUID travel in the MAAS comment.
  An ambiguous reply requires fresh evidence. A retry needs both the prior
  state in inventory and independent confirmation that the exact command
  was rejected without effect and cannot arrive later. A timeout, an empty
  response or unchanged inventory alone leaves the hold in place.
  Recheck demand, funding, ownership, policy revision, price, approvals,
  limits and the active claim under lock before issuing or publishing.
  No database transaction spans the network.
- The fixed `custom/nmt-ubuntu-2604` image contract assumes a prepared
  Linux manager with independent per-host key custody. The cloud-init
  block scalar writes only the seven approved fields to the manager's
  protected identity file. It contains no grants, private keys, credentials,
  commands or customer code. The [signed bootstrap](existing-host-enrollment.md)
  uses short-lived challenges after deployment. Fresh signed preflight and
  a final matching inventory check precede atomic enrollment. Normal
  profile and placement checks continue to apply.

## Verification and separate acceptance

Build the workspace packages listed in [existing host verification](existing-host-enrollment.md).
Use disposable loopback PostgreSQL for the capacity and authorization tests,
and the isolated [console harness](console-status-and-logs.md) for Chromium.

```sh
npm run test:capacity --workspace web
npm run test:auth --workspace web
npm run test:catalog --workspace web
npm run test:node --workspace @repo/api-sdk
cd apps/web
npx --no-install playwright test test/console/maas.spec.ts test/console/existing-host.spec.ts test/console/existing-host-failure.spec.ts test/console/provisioning-policy.spec.ts test/console/node-enrollment.spec.ts test/console/resource-starts.spec.ts --workers=1 --output=.next/maas-results
```

P18 remains failed. Before considering live use, independently authorize
a new disposable target and verify controller and private BMC isolation,
real API permissions and response shapes, exclusive operation evidence,
late command fencing, custom image delivery, machine identity and key
custody through reimaging. Test lost replies across real restarts, signed
bootstrap, Linux/KVM preflight, drain, release, revocation and independent
media sanitization under #35 and #112. The read-only access peer, image
and provider behavior here have only synthetic evidence. Public workload
activation remains separately gated.
