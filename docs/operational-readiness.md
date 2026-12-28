# Operational readiness for Story 74

[Story 74](https://github.com/nmt-solutions/nmt-paas/issues/121) remains
open. The release enables WorkOS sign-in. Public admission remains closed.

## Approved test boundaries

Use the [Testing Decisions in #28](https://github.com/nmt-solutions/nmt-paas/issues/28).

- Chromium drives the isolated console as owner and operator. Check Admin
  after reload, follow incident references, inspect audit events and observe
  held work, database access and recovery. This cannot establish concurrent
  ordering, real identity or host isolation.
- Authenticated management requests and the signed SDK check operator scope,
  recent verification, stale selections and conflicting receipts. A successful
  request cannot prove termination or safe reuse.
- Disposable PostgreSQL, Redis, offline recovery commands and loopback peers
  check restored data, revoked authority, queue replay and interrupted
  operations. Synthetic reviews and keys cannot establish independent
  assessment, external custody, provider permissions or live approval.

## Respond to an incident

1. Record UTC time, reporter, affected scope, incident owner, impact, last
   trusted event, containment decision and the next update time in the
   restricted incident record. Escalate suspected cross-tenant access,
   credential loss, ambiguous writers or failed isolation immediately to
   security and the on-call operator. Keep affected operations closed. If
   management integrity is uncertain, use the offline fence below first.
2. Sign in on the management origin with the assigned administrator and
   MFA. Under **Admin → Operational health**, open **Incident reference**.
   Match it to the execution, node or operation in the linked view. Record
   the resource ID, generation, time and outcome. Use **Audit history**
   to correlate **Identity**, **Commands** and **Policy** events. The
   [365-day audit window](admin-audit.md) is scoped to current authority.
   A blank view cannot clear another operator's incident. Preserve independent
   evidence before expiry. Exclude keys, payloads, personal data and raw logs
   from tickets.
3. **For suspected abuse**, verify the report and affected owner, service
   and production environment with the authorized responder. Preserve
   siblings, accepted work, metering and evidence. Contain the affected
   access first. An owner can revoke the affected [service credential](service-credentials.md)
   or private binding. Escalate session invalidation and external credential
   replacement to their custodians. For unexpected machine demand, disable
   planning on the assigned pool, save and reload. Account for issued
   commitments separately. Disabling planning cannot recall a machine.
   Admin has no general tenant suspension or impersonation action. A node
   drain affects every guest there and needs an impact decision.
4. **For a partition**, open **Review execution**. Match the issuing
   node, execution and generation. Restore the trusted private link,
   choose **Stop and verify** and complete recent verification. On a lost
   reply reload, keep the reservation and retry the same stop when offered.
   Require matching signed absence and a durable confirmation. If the
   identity is compromised, isolate it outside management and revoke it.
   Revocation is permanent and removes authority to confirm stops.
   [Preserve unresolved holds](node-recovery.md) and escalate for independent
   inspection. Never reassign a writer on timeout.
5. **For a management restore**, follow [the custodian procedure](control-plane-recovery.md).
   A confirmed stop releases its execution reservation. A separate node
   quarantine survives. Use **Review node** and compare the ID and revision
   in **Node details** to the protected incident inventory. Only the
   independent inventory review and offline custodian can clear that hold.
   Resume and recheck separately. A held pool, retired machine, compatibility
   hold or unverified settlement keeps its own restrictions.
6. Verify retained data and service access with the owner, check the audit
   after reload, reconcile usage and all pending effects, and monitor for
   recurrence. Match unknown [mail](owner-notifications.md) and
   [order](account-payments.md) outcomes to signed evidence before any retry.
   Keep unresolved items with a named responder. Record communications,
   recovery time, remaining impact and corrective actions. Escalate required
   customer or regulatory notices to the designated human lead. Local drills
   send no notices and cannot validate a staffed escalation path.

## Patch a workload node

1. Match the node, original operator, approved bundle, rollback candidate
   and maintenance window to the change record. Review affected guests,
   volumes, current backups and the interruption with their owners. Keep
   provisioning off for unreviewed replacements.
2. Under **Admin → Workload nodes**, select **Drain** and verify. Confirm
   that new demand waits. Resolve each outstanding stop as above. Require
   **Drained**, zero reservations and independent checks for guests,
   writers and mounts. Retained disks still belong to their owners.
3. On the separately authorized Linux system only, the change owner must
   validate provenance, install the reviewed bundle and record the actual
   boot, OS, kernel, runtime and image digests. A changed baseline or
   profile needs new approval and measured evidence. Preserve the known
   good configuration and data. There is no patch installer in Admin.
4. After offline clearance, choose **Resume** and **Check again**.
   **Node needs a check** links to the affected node. On failed,
   interrupted or expired preflight, withhold the machine. Investigate
   the reported cause, drain again before further maintenance and revert
   to a reviewed, compatible bundle if safe. Never change pins just to
   match a reply. Repeat [preflight](node-enrollment.md), inspect the
   original request and deadlines, confirm audit entries and check that
   only eligible reservations return. A reservation alone cannot prove
   that a service started.

## Recover data and keys

- **Management loss.** Use the [offline commands](control-plane-recovery.md#fence-restore-and-resume)
  with a separate custodian. Fence the current epoch before restore. Isolate
  all former writers and workers. Confirm the latest acknowledged WAL,
  seal its survivor, then replay the physical base through the seal onto a
  new empty target. Missing WAL, an uncertain leader or a mismatched key
  means stay fenced. Reconcile the same incident to completion before
  resuming a single target. Require new sessions and fresh verification.
  Check the restored time, held nodes, task IDs, deadlines, receipts and
  grants after restart. Never replay the old queue as instructions.
- **Customer database loss.** Follow [Backups](postgresql-backups.md) and
  [Restore](postgresql-restore.md) with the owner. Verify the base and
  continuous WAL window, requested UTC timestamp, archive keys and room
  for the retained source plus replacement. Stop on missing evidence.
  Require a signed stop before changing writers. Check a known committed
  row and reconnect permissions on the intended volume. Keep the old disk
  offline and charged. A management restore alone cannot restore customer
  contents or establish point-in-time coverage.
- **Key loss.** Independently identify the current management and secret
  authorities. Recover the original environment, service and offline
  recovery keys and every required archive key version from their separate
  custodians. Match protected version references, never record key bytes.
  Confirm access with the normal proof and authenticated restore. An
  unknown, stale or missing authority stops recovery. Never seed a new
  authority or replace a root to make an old copy readable. Use
  [Secrets → Recover](scoped-secrets.md#independent-custody-and-recovery)
  as the owner only for the current active backup. Reload, check its
  version and verify access. A revoked binding must stay unusable. A
  compromise also requires replacement at the source, consumer review
  and a separately controlled root migration. Retain independent records
  of key release, denied attempts, restore outcome and cleanup.

## Independent assessment and release evidence

**Pending.** No independent report, signed disposition or launch decision
was supplied for this revision. The number and severity of independent
findings are unknown. Keep [#121](https://github.com/nmt-solutions/nmt-paas/issues/121)
open. The local discrepancies below are engineering observations only.

Record the assessor, independence, reviewed commit and deployment digests,
date, authorized scope, exclusions and protected report reference. Include
management separation, tenant boundaries, VM isolation, secrets, storage,
recovery, provider roles and abuse response. For each report finding retain
its ID, affected assets and versions, impact and severity, evidence reference,
owner, containment, required correction and due date. Record disposition,
decision maker and date, fix revision, independent retest and remaining
risk. An absent assessment, unknown scope or unresolved issue defeating
isolation blocks acceptance. Require separate operator approval on the
actual reviewed deployment. A console action cannot provide this evidence.

Use [#27](https://github.com/nmt-solutions/nmt-paas/issues/27) for the current
classifications. P19 records the matrix. It grants no activation. The
historical results below belong to their original targets. Attach UTC time,
operator, exact scope, configuration and resource references, allowed and
denied results, recovery and verified cleanup to each new acceptance record.

- **Linux and hardware.** The [accepted boot](https://github.com/nmt-solutions/nmt-paas/issues/27#issuecomment-6925427164)
  covered Ubuntu 26.04.1 and kernel 7.0.0-43-generic. The
  [current boot check](poc/kata-boot-2026-12-27.md) covers 7.0.0-48-generic.
  The [PID candidate](https://github.com/nmt-solutions/nmt-paas/issues/27#issuecomment-6944896274)
  did not close P02/P03. Require measurements for every offered host and profile
  for the actual [Kata stack](adr/0006-use-kata-containerd-qemu-for-public-workloads.md),
  including guest limits and overhead. P05 build scratch and cancellation,
  P07 volume ownership and usable bytes, P09 database placement and safe
  exhaustion remain open. Confirm patch rollback, physical isolation,
  termination, retained data and cross-host recovery there.
- **Identity and source.** [WorkOS session primitives](https://github.com/nmt-solutions/nmt-paas/issues/27#issuecomment-6942806430)
  and [a signed push](https://github.com/nmt-solutions/nmt-paas/issues/27#issuecomment-6946357061)
  leave P15 open. Require hosted browser sign-in, inbox ownership, signed
  MFA, revocation, scoped GitHub App installation and removal and separate
  management and workload origins. [DNS and HTTPS remain deferred](https://github.com/nmt-solutions/nmt-paas/issues/27#issuecomment-6947346385).
- **Sender.** [P17](https://github.com/nmt-solutions/nmt-paas/issues/27#issuecomment-6945939222)
  established scoped synthetic delivery, bounce, signed callbacks and
  deduplication. Verify the deployed transactional subdomain, exact sender,
  sending-only permission, denied administration, stable webhook, durable
  inbox and revocation before [mail activation](owner-notifications.md).
- **Buckets and keys.** [P10](https://github.com/nmt-solutions/nmt-paas/issues/27#issuecomment-6926667184)
  covered private disposable R2 buckets, cross-bucket denials and encrypted
  recovery. Require final private bucket and prefix grants, separate backup
  and artifact access, retention and cleanup, actual base and WAL recovery
  and a witnessed independent key retrieval and revocation exercise.
- **Registry.** [P14 stays deferred](https://github.com/nmt-solutions/nmt-paas/issues/27#issuecomment-6941196906).
  Require private publication, digest-bound delivery, foreign denial and
  separate publisher, reader and [cleanup](image-cleanup.md) permissions.
  Verify pinned releases and running consumers survive cleanup.
- **Pools.** Verify assigned operators, pinned machines, private management,
  budget and [pool limits](provisioning-policy.md), controller scope, lost
  reply reconciliation and independent sanitization before reuse. Planning
  defaults off with four slots and zero spend. P18 failed independent erase
  verification. Keep the [failed disk](worker-retirement.md) quarantined
  wherever attached. A controller status cannot clear it.
- **Future paid release.** The current release only compares plans. Before
  enabling payments, P16 needs merchant and product approval, enabled INR methods
  and limits, price and plan bindings, restricted account permissions and
  test-mode capture, callbacks, unknown outcomes and duplicate settlement
  checks. Independently verify separate renewal consent, replacement,
  cancellation and grace against the same usage ledger. Require explicit
  human authorization for each live debit or refund with merchant, amount,
  purpose and window. Record settlement and reversal references and prove
  one correct grant. A redirect or authorized mandate grants no compute.

The [Story 73 gaps](release-verification.md#outstanding-release-evidence)
remain open. The Go manager and builder tests still need an approved
execution environment. Windows Application Control blocked the earlier
run. Both queue producers and cross-producer recovery need verification.
[#122](https://github.com/nmt-solutions/nmt-paas/issues/122)
requires #27, #121 and the full first-consumer acceptance. No local pass,
operator toggle or credential enables launch.

## Reproduce the local drills

Start in a clean worktree with no environment files. Use the
[Story 73 tools and build](release-verification.md#run-the-local-journeys).
These five projects need the PostgreSQL 18.6 server, initdb and pg_ctl,
Redis, OpenSSL and Chromium. The management fixture takes its own online
base and replays WAL. No existing database or provider settings are needed
for the browser. Keep System32 ahead of Git's usr/bin on Windows. Use a
private temporary Node compile cache for the test process. Run each
command alone. Keep the original reporter, one worker and no retries.

```powershell
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run build --workspace @nmt/jobs --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues --workspace api --workspace worker
npm run test:release --workspace web -- --list --reporter=list
npm run test:release --workspace web -- --project=console-restore
npm run test:release --workspace web -- --project=writer-restore
npm run test:release --workspace web -- --project=maintenance
npm run test:release --workspace web -- --project=incidents
npm run test:release --workspace web -- --project=custody
node --test apps/web/tests/release-runner.test.mjs
npm run test:node --workspace @repo/api-sdk
Push-Location apps/web
node --import ./tests/server-only.mjs --import tsx --test --test-force-exit tests/control-plane.test.ts
Pop-Location
```

Only the following three commands require `AUTH_TEST_DATABASE_URL`. Use a
fresh disposable loopback PostgreSQL 18.6 cluster with a private password,
no URL options and permission to create an isolated custody database.
The [test runner](../apps/web/tests/run-auth-workflows.mjs) creates and
drops new schemas for each invocation. Stop the cluster and remove the
temporary data after the last command.

```powershell
Push-Location apps/web
node tests/run-auth-workflows.mjs "--test-name-pattern=^(concurrent requests issue|provisioning policy needs|worker retirement requires|one operator can|only complete current preflight|revocation fences|only verified operators|a failed receipt write|audit |snapshot audit|health follows|the audit store)" tests/auth-workflows.test.ts
node tests/run-auth-workflows.mjs tests/scoped-secrets.test.ts
node tests/run-auth-workflows.mjs "--test-name-pattern=^(a changed node assignment|a stale disk assignment|an older node revision|draining stops|a writer stop delivered|a lost administrative database stop|drain withdraws|partition recovery|an owner inspecting during operator recovery|provisioning stops offering|provisioning pins operator)" tests/resource-starts.test.ts
Pop-Location
```

## Local evidence on 25 December 2026

The clean worktree and integration branch started at
`53a6518021d088d687092250110ab97b83667477`. The browser code and selected
cases are recorded in `8ea30504bebb96a7ce0c6b919df7c6611c2ded44`.
The runs used Windows x64, Node 26.12.0, npm 11.20.0, Playwright 1.66.1,
Chrome 159.0.8154.113, PostgreSQL 18.6, Redis 8.10.3 and OpenSSL 3.5.7.
All accounts, provider responses, inventory evidence, task code and keys
were synthetic. No patch was installed on a workload host.

### Initial failures

From `apps/web`, the following direct runs each failed one assertion
before its corresponding console change.

```powershell
npx --no-install playwright test test/postgres/control-recovery.spec.ts --workers=1 --output=.next/121-red
npx --no-install playwright test test/console/node-maintenance.spec.ts --workers=1 --output=.next/121-maintenance-red
npx --no-install playwright test test/console/control-recovery.spec.ts --workers=1 --output=.next/121-control-red
```

- `test/postgres/control-recovery.spec.ts` showed **No current incidents**
  after the writer's signed stop while the same page showed **Quarantined**.
- `test/console/node-maintenance.spec.ts` showed **No current incidents**
  after a fresh check reported **Runtime verification failed** for a
  changed bundle. The inventory already withheld capacity.
- `test/console/control-recovery.spec.ts` could display the node ID but
  lacked **Revision 2** for the held inventory returned by the operator API.

The first two passed individually after their changes with the output
suffix changed from `-red` to `-green`. The third ran
again in the console restore project. The two alerts share the signed-in
operator's node query with **Workload nodes**. A stale inventory cannot
give an all-clear. No new clearance, admission or spending authority was added.

### Observed browser outcomes

The five new projects passed all 15 distinct cases in nine files between
16:47 and 16:57 UTC. No skips or retries. Discovery listed 77 cases in 27
files. The original 62 cases were outside this run. Keep the two earlier
intermittent failures in checkpoint resumption and point-in-time restore
[open for investigation](release-verification.md#initial-failures-and-corrections).

- **Console restore** (1). The old cookie received 401 after recovery. A
  current node ID and revision received 428 for resume before step-up and
  412 after verification while quarantined. The replayed notification
  assigned no task. After the separate fixture clearance, resume and a
  successful preflight, one pinned run succeeded. The same result and one
  confirmed synthetic order survived another console restart.
- **Writer restore** (1). A live reservation blocked clearance. The original
  writer disappeared after a confirmed stop, but the quarantine reference
  remained visible after reload. Once cleared and checked, the same volume
  reopened on the next generation and returned the committed row `115`.
- **Maintenance** (5). Stalled polling hid headroom and withheld the
  all-clear. The changed bundle left the owner waiting with the original
  deadline. Another administrator had no node or incident. Corrected
  evidence returned one reservation and no running guest. Both policy
  events survived reload. In a separate pool, five requests produced at
  most four plans and ₹50 held. Disabling planning removed the unissued
  commitments without starting anything.
- **Incidents** (2). An unacknowledged stop kept hardware held even when
  the peer showed no guest. The second confirmation released capacity
  and persisted in the command audit. In the partition drill the private
  SQL connection closed, the revoked spare retained its guest and the
  original volume reopened with row `108` on the next generation.
- **Custody** (6). After a stale restore, recovery repaired the saved
  consumer to version 2 under key 2. From another stale copy the owner
  revoked version 2. Reload showed no access or recovery action.
  Sibling and foreign access failed. The audit retained the
  check without its private name or value, and a different administrator
  had no matching entries.

### Supporting checks

- The release reporter regression passed its complete, omitted and repeated
  case checks. Nine SDK tests passed, including signed command scope,
  pinned preflight evidence and confirmation of the original runtime.
- The offline control-plane test passed. Warm and restarted readers could
  not use a fenced primary or a stale authority. The stale WAL copy and
  wrong recovery keys were denied. Incomplete reconciliation blocked
  resume. One synthetic capture received one grant, the uncertain order
  received none, and 31 interrupted notices stayed in review. Clearance
  required a separate review and left the idle node drained.
- Thirteen selected authorization cases passed, including concurrent
  enrollment and restart, revocation during a pending check, verified
  operator and pool scope, failed audit writes and 365-day expiry.
- Nineteen secret contracts passed. A stale application backup could not
  restore revoked access. Interrupted rotation required the current
  independent key. Failed audit writes and unavailable custody denied use.
- Eleven selected reservation cases passed. Conflicting assignments,
  stale revisions and revocation preserved holds. Competing coordinators
  could stop only the issued guest. A spare could not mount the writer's
  retained disk.

These 54 supporting cases ran sequentially by suite from 16:57 to 16:59 UTC
with no skips or cancellations. The three schema-based commands used the
source cluster from the [disposable management fixture](../apps/web/test/management-postgres.ts).
Its temporary clusters were removed after the checks. The tests cover
application behavior with synthetic peers. Real operator staffing, patch
installation, external key custody, provider approval and release acceptance
remain outstanding.

Scoped Prettier and root `npm run lint` and `npm run check-types` passed.
Both root checks ran the web workspace and reused seven cached results.

### Integration follow-up

After merging at `183a0adc6ece5ae52c5ee788b0168ee12ab13c14`, a separate
stall in the health summary left **No current incidents** visible for
20 seconds while the node and recovery checks kept updating. Expiring
the summary first exposed a second failure. **Check again** stayed
disabled until the stalled request completed.

Reproduce the check from `apps/web` with
`npx --no-install playwright test test/console/admin-audit.spec.ts --workers=1`.
The test holds one summary request open. It checks that Admin withdraws
the all-clear, allows a manual refresh and shows a fresh result before
the held request returns. All six cases in the custody project passed
with this check. It extends the existing audit journey and does not add
to the 15-case count.
