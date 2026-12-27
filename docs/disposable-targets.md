# Initializing a disposable NMT target

## Acceptance boundaries

- The [console browser harness](console-status-and-logs.md) signs in through
  AuthKit, opens Admin, confirms a disposable target and reloads the result.
  It observes project access and retained host resources through the console
  and isolated provider. It cannot verify live WorkOS or a real host.
- Direct console API requests exercise authorization, target selection and
  retry after an uncertain response. Database contracts check whether old
  deliveries, credentials and identifiers still authorize work. These tests
  cannot establish browser usability.
- A loopback Docker adapter exercises host identity checks, exact removal,
  conflict and partial failure. This does not prove VM isolation, credential
  rotation at third parties or readiness for public workload admission.

## Register a target

A target covers one disposable project in one PostgreSQL database on one
private deployment host. The migration creates an empty registry. There is
no default target, environment override or registration API. The console
requires the WorkOS `admin` permission and MFA for inspection and mutation.
Initialization and recovery also require [fresh verification](console-sessions.md).

1. Inventory the disposable test project and its owner independently. Confirm
   the database name and PostgreSQL system identifier with
   `SELECT current_database(), system_identifier::text FROM pg_control_system()`.
   The console database role needs permission to read that function. Confirm
   the Docker daemon ID and the complete set of project app and deployment IDs,
   including inactive rows. Stop older producers or workers that do not use
   NMT's lifecycle locks. Only use this workflow for isolated NMT test data.
2. A trusted database administrator registers a new UUID in `DisposableTargets`
   with `databaseName`, `clusterId`, `hostId`, `projectId`, `ownerId` and the
   `inventory` below. Use ascending numeric IDs for apps and deployments.
   Supply full container IDs for runtimes and builders, and full local
   `sha256:` image IDs. An empty inventory needs both arrays. Keep write
   access to this registry separate from the console runtime. An unused
   incorrect approval can be withdrawn and replaced with a new UUID.
3. In **Admin → Disposable targets → Target details**, compare the displayed
   inventory with the actual isolated host. The host administrator provisions
   the displayed daemon label only for that verified inventory. The label
   pins the UUID and a digest of the daemon ID, app/deployment pairs and
   ordered artifact triples. A matching project name, container name,
   domain, prefix or API key cannot establish this approval.
4. Select **Initialize**, review the project and host, then choose
   **Remove test data**. Enter an authenticator code when prompted.
   The action is irreversible. Reload Admin to inspect
   the saved operator, timestamps, affected identities and retained counts.

This synthetic project has one runtime and one deployment.

```json
{
  "apps": [{ "id": 3, "deployments": [31] }],
  "artifacts": [
    {
      "kind": "runtime",
      "id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "deploymentId": 31
    }
  ]
}
```

## Failure and recovery

An identity or ownership mismatch, unverified host or busy worker prevents
initialization. The console rechecks database identity and membership under
the project and app lifecycle locks. A single transaction removes scoped
dispatches, publications, logs, deployments, domains, framework settings,
service credentials, apps, encrypted bindings and the project, and records
the cleanup intent. The credential count includes both service credentials
and encrypted bindings. Any service credential that disagrees with the
approved owner, project or app membership stops cleanup.
The console also checks [independent custody](scoped-secrets.md#independent-custody-and-recovery)
before committing, even if a restored project lists no private values.
An unavailable custody database or an active backup outside the approved
inventory stops initialization before host cleanup. Reconcile the records
and retry the same approval. If the application commit failed after backup
revocation, the approved retry accepts the existing revocations.
It never resets a sequence. The saved report permanently fences retired
project, app, deployment and owner/submission IDs. Old BullMQ deliveries
cannot resolve eligible records. Former domains stay reserved until cleanup
is confirmed. No unrelated queue, WorkOS account, GitHub installation,
Docker volume, network, build cache or remote registry is cleared.

After commit the server sends only the approved host scope. The host verifies
its own ID and label, checks the NMT deployment, role and runtime app labels,
and re-inspects each full ID before removal. Unexpected replacement resources
stop cleanup. Container removal preserves volumes. Image removal avoids force
and parent pruning. The final inventory supplies the remaining IDs and retained
container and volume counts. Counts describe observations at reconciliation
time and can change with independent activity.

**Recovery required** means host absence is still unconfirmed. Check the
listed identities and host connection, resolve conflicts independently and
select **Retry cleanup**. This reconciles the same approval after a crash,
partial removal or lost reply. An already absent artifact needs no further
action. Completed requests are idempotent. Keep the report and approval for
the lifetime of the database. Revoke any external application credentials at
their issuer separately. Local removal cannot invalidate an external copy.

Run `npm run test:console` and `npm run test:initialization` from the root.
The tests exercise local fixtures only. They do not activate providers,
change plan allowances or verify real host security.
