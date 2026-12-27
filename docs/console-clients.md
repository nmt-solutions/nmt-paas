# Release and task clients

## Approved acceptance boundaries for Story 69

- Chromium is primary. Use the real owner CLI and Jobs SDK alongside Projects
  and Account. Compare warnings, release and run identities, holds, quota,
  cancellation and the state after reload. Observe disposable guest and
  queue effects. This cannot establish hosted identity or real isolation.
- Independent loopback HTTP servers exercise the public CLI and SDK contracts,
  including origin, authority, lost responses, malformed replies and safe
  output. These checks cannot establish server authorization or persistence.
- The authenticated console API and disposable PostgreSQL workflows check
  current ownership, submission races, version pins, expiry and cancellation
  against concurrent execution. These cannot verify a deployed provider.

## Owner commands

Use Node 24 or later and build the workspace package with
`npm run build -w @nmt/jobs`. In **Projects**, open the service's **Release**
dialog and expand **CLI and SDK** for the project and service IDs. A published
job with an active source also shows its production environment ID.

The trusted launcher passes one JSON object to standard input with the exact
HTTPS console `origin` (no path, query or trailing slash) and the sealed
`session` for that origin. Only local fixtures may use HTTP on localhost.
Use a private pipe. Keep the session, retry key, input and task output out
of arguments, logs and traces. The launcher handles sign-in and must obtain
a new session when access expires. Neither client follows redirects.

Run these commands from the repository root.

```text
node apps/web/scripts/apply.ts <project-id> <service-id> <request-id> <full-commit>
node apps/web/scripts/tasks.ts submit
node apps/web/scripts/tasks.ts status <run-id>
node apps/web/scripts/tasks.ts cancel <run-id>
```

The [apply command](apply-releases.md) publishes a job image or requests
an app build and replacement. Exit 2 shows the current warnings. After
review, repeat the same command with the returned `--acknowledge <review>`
or `--force <review>` pair. Keep the same request UUID and review on retry.
Check the decision, build state and publication outcome alongside **Provenance**.
An accepted reservation does not confirm readiness. Force cannot clear a
[compatibility hold](job-compatibility-review.md) or override admission.

For `submit`, include a `submission` object in the launcher's JSON alongside
`origin` and `session`. It takes the same fields as the SDK example below.
Generate a stable key before calling either interface. Exit 0 prints a
receipt with the run ID, version, state and data expiry flag. Exit 1 reports
a refusal or missing confirmation. If a reply is lost, retry the identical
submission with that key, including across clients. A changed payload or
caller conflicts. A quota refusal consumes no key.

## Owner SDK

Use the owner client only in trusted owner tooling. Keep session material
out of workloads. This example takes the launcher connection and the three
IDs from **CLI and SDK** as parameters.

```js
import { ownerTasks } from "@nmt/jobs/owner";

async function submitReport(connection, target, idempotencyKey) {
  const client = ownerTasks(connection);
  const receipt = await client.submit({
    ...target, // projectId (number), serviceId and environmentId
    taskId: "sync",
    payload: { page: 2 },
    idempotencyKey,
  });
  return client.status(receipt.id);
}
```

`status(id)` returns one snapshot of the owner's [run view](task-inspection.md).
Both clients send `Accept: application/json` to `GET /api/jobs/runs/{id}`.
The browser uses the event stream. The same session and current ownership
checks apply to both. The snapshot includes the pinned version, commit and
release ID, deadline, status, holds, hook state and cancellation availability.
A queued run with `retryHold` is paused. A terminal run can still have a
pending hook. `expired` refers to retained data, separate from the deadline
status. Read available results and checkpoints in **View run**.

`cancel(id)` sends the console's [cancellation](task-cancellation.md) request,
then reads status again. A successful command can report `cancelling`,
`recovery` or an earlier success. Check status again after an uncertain
reply. Repeating cancellation cannot undo a result that already won.

The SDK returns ordinary promises. A refusal raises `OwnerTaskError` with
an HTTP `status` when available. Compute exhaustion includes `resetsAt`
and `account`. Backend services keep using
[`tasks.trigger`](task-submission.md) with their scoped key and exact console
origin. That key can submit and replay its own request. It grants no owner
status, cancellation, publication or review rights.

## Local verification

After the [console setup](console-status-and-logs.md), use a disposable
loopback PostgreSQL database and Redis 7 on PATH as described in
[task execution](task-execution.md#disposable-verification).

```sh
npm test -w @nmt/jobs
node --test apps/web/tests/owner-cli.test.mjs
npm run build -w @repo/api-sdk -w @repo/database -w @repo/redis -w @repo/queues
cd apps/web
npx playwright test test/console/app-clients.spec.ts test/console/clients.spec.ts test/console/apply-releases.spec.ts test/console/task-submission.spec.ts test/console/task-inspection.spec.ts test/console/task-cancellation.spec.ts --workers=1 --output=.next/clients
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/job-compatibility.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
```

These synthetic fixtures grant no hosted identity, source, publication,
host or public workload approval. No migration or activation change is needed.
