# Durable task submission

## Acceptance boundaries for Stories 38 and 64

- Chromium signs into the disposable console, publishes a Jobs service,
  submits JSON and reopens the service. The owner can recover a lost reply
  across publication, see a conflict and distinguish quota and access failures.
  This checks persisted customer-visible status without proving hosted identity
  or real workload isolation.
- The authenticated Jobs HTTP and SDK contracts check scoped authority,
  serialization, duplicate and conflicting requests, revocation and error
  reporting. These checks cannot prove secret delivery to a hosted guest.
- The PostgreSQL acceptance and outbox contracts cover simultaneous retries,
  atomic rollback, owner-wide queue limits, verified ancestry and retention
  after terminal payload expiry. These checks do not exercise transport,
  scheduling, worker claims or execution.

## Queue a run

The [owner CLI and SDK](console-clients.md) also support submission, status
and cancellation with the owner's console session.

In **Projects**, open **Release** for a published Jobs service. Choose **Run**
on a task, enter JSON and choose **Submit run**. If confirmation is lost,
submit again without changing the input. The console reuses the same key
to find the original run. Expand **Retry key** to copy the key or enter a
saved one. The form keeps its input and key in memory only.

After acceptance, **New run** keeps the input and generates a fresh key.
Review the input and choose **Submit run** to queue it. Reopen the dialog
to see the five latest runs, their IDs, pinned versions and deadlines.
Queueing starts no compute.

**Allow calls from** controls service access. The console uses the current
owner's WorkOS session and a distinct console origin. It never impersonates
a backend, a job attempt or a schedule. A backend needs an active grant
and a separate **Issue 30-day key** action. Copy that credential once,
choose **Done**, then save it for the calling backend's server runtime.
Set `NMT_JOBS_URL` to the console HTTPS origin and `NMT_JOBS_TOKEN` to
the credential. Remove access to revoke a key, including after a lost
issuance reply. Granting access again requires a new key.

The [ordinary SDK call](jobs-task-setup.md#trigger-the-task) supplies a fresh
key. For a retryable application operation, choose a stable key in advance.

```ts
import { tasks } from "@nmt/jobs";

const run = await tasks.trigger(
  "greet",
  { name: "Asha" },
  { idempotencyKey: "welcome-order-31" },
);
```

Use 1–128 printable ASCII characters without spaces. On a transport failure,
`TriggerError.idempotencyKey` carries the original key. Pass it back with
the same request. An HTTP response also supplies the status on the error.
A conflict returns 409. Oversized input returns 413. A full queue or
exhausted allowance returns 429 without acceptance. For compute exhaustion,
`TriggerError.resetsAt` gives the UTC reset time and `TriggerError.account`
points to `/account`. The same key can be used after the reset.
Changing the caller,
service, task, parent or JSON value with an accepted key conflicts. Object
member order does not matter. Array order does. Keys are shared across
services in one project and environment.

## Storage and authority

Apply `20261224042300_task_submission` with the matching database package.
Both POST routes validate strict JSON. The console accepts no bearer token.
The backend route accepts no browser cookie or origin. Its credential
verifier identifies the backend, target service, source scope and production
environment. The server locks current ownership and rechecks consumer access,
including on replay. Job services cannot obtain backend keys. A future
authenticated worker may use the private child submission boundary for its
own running parent only. Ancestry comes from stored runs.

The project lock serializes key lookup with release selection. The account
lock serializes queue reservations across projects. Each queued row reserves
one slot and the exact UTF-8 bytes of its compact JSON payload. PostgreSQL
commits the hashed key, request fingerprint, payload, release and hardware
pin, acceptance time, seven-day deadline and identifier-only outbox intent
together. The stored receipt wins on replay, even during quota exhaustion or
after publication. New work requires a positive current compute allowance.
The [catalog](platform-runtime-and-limits.md#4-task-queue-and-artifact-limits)
sets payload, queue, direct child, descendant and depth limits. Finished
children still count toward fanout.

Active payloads and keys have no expiry. Terminal input expires after the
plan's 7, 14 or 30 days, independent of physical collection. The database
protects accepted metadata through at least 30 days after both acceptance
and terminal state. Expired input still resolves to the original receipt.
[Queued task execution](task-execution.md) handles delivery, isolated
attempts and data collection. Submission grants no execution authority
or public activation.

## Disposable verification

Use an isolated checkout with Node 24 or later, local Chromium or Chrome
and a fresh loopback PostgreSQL database. The first command installs from
the populated npm cache. Run from the repository root.

```sh
npm ci --offline --no-audit --no-fund
npm test --workspace @nmt/jobs
npm run build --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
npm run test:image-publication --workspace web
npm run lint
npm run check-types
cd apps/web
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
npx playwright test test/console/task-submission.spec.ts test/console/job-releases.spec.ts test/console/jobs.spec.ts test/console/apply-releases.spec.ts test/console/automatic-releases.spec.ts --workers=1 --output=.next/task-results
```

Set `AUTH_TEST_DATABASE_URL` only for the PostgreSQL command, pointing to
the disposable database without URL query overrides. The runner creates
and drops private schemas. It uses synthetic release evidence in the test
process. The [console fixture](console-status-and-logs.md) separately runs a
temporary Next.js copy and PGlite on loopback. Neither exercise verifies
hosted credentials, registry access, guest isolation or provider readiness.
