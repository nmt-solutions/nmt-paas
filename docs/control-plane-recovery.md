# Recover the management database

## Approved acceptance boundaries for Story 71

- Chromium is primary. Sign in through the isolated console. Follow Admin,
  Projects, a pinned task, a database and Account through recovery, restart
  and reload. Check retained data, actual queue delivery, resource holds
  and allowance. This cannot prove physical host isolation or live settlement.
- The offline recovery command and PostgreSQL storage contract exercise a
  fresh target, a rolled back copy, concurrent attempts, lost responses,
  revoked credentials, inventory gaps and independent authority. These tests
  cannot prove off-site custody, operational isolation or WAL durability.
- The authenticated API, dispatch workers, Redis and loopback adapters check
  old receipts, repeated delivery, quarantine and payment evidence against
  observable outcomes. These cannot grant workload or provider approval.

## Before the first protected backup

This procedure recovers the management PostgreSQL cluster. Keep customer
volumes, PostgreSQL backup manifests and WAL under their existing
[separate recovery procedure](postgresql-restore.md). Restoring management
does not grant permission to move, wipe, replace or attach any volume.

1. On Neon, verify the [tenant and timeline](production-release.md#neon)
   of the new primary before its initial migration. Never substitute a branch
   of that project for an independent authority. The restore procedure below
   requires a separately reviewed target that supports the specified
   `nmt-<epoch>` server name. On standard PostgreSQL, give the management
   cluster a unique, nonempty PostgreSQL `cluster_name`
   in the deployment configuration **outside the data directory** before
   applying the management migrations. Retain the database name. A local
   database with a null epoch is unenrolled and has no disaster recovery
   protection. Never use an unenrolled backup for recovery.
2. Install [control-authority.sql](../packages/database/database/control-authority.sql)
   once on a different PostgreSQL cluster with independent durability and
   access control. Use its current write leader for all fence reads. The
   coordinator rejects PostgreSQL standbys for both databases. A promoted
   copy can still be stale, so independently confirm the current leader
   and isolate superseded primaries before routing any traffic. Never
   recover it from management or Redis backups. A lost, stale or unavailable
   authority means stop and escalate. Do not initialize a replacement row.
3. Grant the coordinator role only `SELECT (epoch, phase, activation)` on
   `"ControlAuthority"`. Give it no access to reviews. Use that role for
   `CONTROL_AUTHORITY_DATABASE_URL` in each console, worker and provisioner.
   Give them read access only to management `ControlPlane` and
   `ControlNodeHolds`. Restrict writes to the offline custodian. Restrict
   review insertion to the separate inventory reviewer. Neither role belongs
   in the web application. The custodian needs to read the system identifier
   on both clusters at enrollment, inspect sessions and perform the documented
   recovery writes. Database owner credentials are inappropriate for runtime use.
4. Keep separate random 32-byte hexadecimal keys for `ENV_ENCRYPTION_KEY`,
   `SERVICE_SECRET_KEY` and the offline-only `CONTROL_RECOVERY_KEY`. Escrow
   each separately from the backups. The authority stores a keyed proof,
   never the keys. Keep the live [secret authority](scoped-secrets.md),
   revocation records, node identity pins, archive key versions and database
   recovery keys independently available. A mismatched proof blocks recovery.
   Never replace a missing key to force a restore.
5. Stop all management clients. In a protected offline session supply
   `CONTROL_DATABASE_URL` for management, the custodian connection in
   `CONTROL_AUTHORITY_DATABASE_URL` and the three keys through the secret
   manager. Use the matching deployment's application configuration. The
   offline command uses only the explicit management target. It needs no
   console database URLs or routing domain. Keep secrets out of arguments, history,
   traces and logs. From the repository root run
   `npm run control-plane --workspace web -- enroll`. Record the returned
   epoch in the incident inventory. Restart the protected processes.
6. Take consistent physical bases and continuously retain WAL through a
   synchronous survivor. Protect base files, WAL and manifests with
   authenticated encryption under separately held backup keys. Verify
   checksums, system identifier, timeline history, restore privileges and
   the latest acknowledged commit independently. Rehearse recovery to an
   empty isolated target. Preserve the audit retention window.

## Fence, restore and resume

Run each command below with the same npm prefix as enrollment. The UUID
arguments identify the incident and are safe to record. Keep a protected
timeline of custodians, actions, acknowledgments, reconciliation backlogs,
evidence references and unresolved holds.

1. Run `fence <active-epoch>`. Only the independent writable connection is
   needed. Record the **new epoch** returned by this command. A repeated
   request for the old epoch while fenced returns the same incident.
   New database checkouts must now fail, including on warm processes.
2. Isolate the previous primary, replicas and all old controllers, brokers,
   dispatchers and consumers. Block outgoing actions, invalidate old DB
   logins, Redis access and transport or signing credentials, and revoke
   compromised provider or identity sessions using the incident procedure.
   Stop existing sessions and verify isolation independently. A checkout
   check cannot recall a command already sent to a host or provider.
3. With the original cluster identity, run `seal <new-epoch>` only on the
   verified final WAL survivor with exclusive access. The command records a
   last-transaction marker in management and independent custody. Preserve
   WAL through that marker. If the source was lost, require evidence that
   the survivor includes **all** acknowledged writes before sealing. A base
   alone cannot prove which jobs were accepted or credentials revoked.
   If the tail is uncertain, stay fenced. Never seal an older backup.
4. Verify the encrypted backup and replay its complete WAL in a **new empty
   directory** on an isolated, compatible PostgreSQL target. Set the external
   cluster name to `nmt-<new-epoch>`. Keep client access closed. Use fresh
   runtime connection credentials, including for Redis. Update the offline
   target connections. Keep all other copies inaccessible.
5. Run `reconcile <new-epoch>`. Repeat while the response has
   `"remaining": true`. A failed step is safe to retry with the same epoch
   and target. A missing marker, wrong target or failed custody check stops
   progress. The initial changes commit together. Each pass processes up to
   32 interrupted notifications and 32 orders. Interrupted passes leave
   dispatch fenced. Compare the retained ownership, usage, task pins, holds,
   inbox and settlement identifiers against independent evidence.
6. After confirming isolation and accounting for discrepancies, run
   `resume <new-epoch>`. This binds one reconciled target to the independent
   activation receipt. Repeating resume on that target is safe. Start fresh
   application processes on that database. Never start a second copy of
   the activated cluster. Verify Admin shows the restore time. Require a
   new login and administrator verification. Check Projects, recent runs,
   hardware, Account and security history after another restart.

## What stays held

- Prior session and step-up seals, service client credentials, task trigger
  keys, artifact grants, pending GitHub connections, deployment leases and
  numeric deployment jobs lose authority. Reissue credentials through normal
  owner checks. Inspect retained deployment artifacts independently before
  any cleanup. Never replay a legacy build from its Redis ID.
- Redis is disposable. Old task notifications lose their matching outbox
  identity. The dispatch worker rebuilds notifications from pinned queued
  runs, rechecking absolute deadlines, retry or checkpoint times and normal
  eligibility. It can refresh a surviving BullMQ job or populate an empty
  queue. Never replay a running attempt on the assumption that it stopped.
- Interrupted mail uses a matching signed inbox receipt or stays in review.
  Payment reads use the configured merchant and existing validation for
  receipts, captures, disputes and refunds. There is no create, refund,
  cancellation or send step. Unverified orders, renewal mandates and
  unsettled charges stay in review. Preserve confirmed grants, usage and
  payment identities. Match provider settlement records and delayed webhooks
  before resolving discrepancies. Never manually grant a duplicate credit.
- Issued operations retain ownership, generation, storage, metering and
  capacity. The controller supersedes their command sequences, invalidates
  stale replies and requests a verified stop. Check the original node,
  execution, generation and volume against signed evidence in Admin. A
  missing guest, old heartbeat, unavailable broker or ambiguous receipt
  cannot justify replacement. Preserve leases and reservation accounting
  until [execution recovery](execution-recovery.md) confirms a safe outcome.
- Placement remains closed on quarantined nodes. Provisioning policies are
  disabled and machine slots remain held. Existing retirements retain their
  irreversible evidence requirements. Recovery does not change public
  activation, permit customer code on management or release the failed P18 disk.

## Independent node clearance

Keep a suspect node isolated. Record its trusted host ID, public key, bundle
digest, node ID, current revision and incident epoch. Verify the independent
inventory of guests, processes, mounts, storage identities, retained volumes,
outstanding commands and fenced writers. Account for anything outside the
restored inventory. Require signed stop evidence for recorded assignments.
Missing or inconsistent proof keeps the node quarantined.

Only after verification may the inventory reviewer insert an immutable
review into the independent `NodeRecoveryReviews` table using those six
fields and a unique `evidence` UUID referencing the protected incident record.
Let the database supply reviewer and time. The custodian then runs
`clear-node <new-epoch> <node-id>`. The command checks identity, revision,
activation and remaining reservations including the original issuer. It
removes only the hold. The owning verified operator must still use Resume
and Check again in Admin, or complete enrollment for a new node. A failed
preflight stays ineligible. Review machine policy and retirement separately.

## Isolated drill

Build the workspace dependencies first. Run from `apps/web` with disposable
PostgreSQL tools, Redis and Chromium available on the local machine. The
database browser journey also requires the pinned PostgreSQL 18.6 tools.

```sh
node --import ./tests/server-only.mjs --import tsx --test --test-force-exit tests/control-plane.test.ts
npx --no-install playwright test test/console/control-recovery.spec.ts test/postgres/control-recovery.spec.ts --workers=1
```

The drill initializes private loopback clusters with synthetic credentials.
It takes an online physical base, restores into empty directories, compares
old and complete WAL and runs the real recovery command against synthetic
peers. It does not exercise production backups, host fencing, external
settlement or custody infrastructure.
