# Queued task execution

## Approved acceptance boundaries for Story 39

- Chromium uses the authenticated Release dialog to submit a task, see
  Queued and Running and reopen the persisted outcome and result. This
  exercises the customer workflow without establishing hosted isolation.
- The PostgreSQL and BullMQ contracts exercise concurrent claims, lost
  notifications, restart, capacity, allowance, holds, deadlines, stale
  results and cleanup. These checks cannot establish a real machine stop.
- The private signed node adapter and guest SDK exercise a pinned export,
  scoped authority, serialization, replay and fencing. Synthetic guests
  cannot verify Kata, real hardware limits or public activation.

## Delivery and recovery

[Task submission](task-submission.md) commits the run before acknowledging
it. PostgreSQL owns the run, pin, outbox and deadlines. The web server's
Node.js instrumentation owns the scoped BullMQ worker. A sweep rebuilds
missing intents, expires queued runs and replaces overdue notifications in
batches of 100. Each notification is a random lookup ID valid for 30 seconds.
BullMQ uses the run ID to limit duplicates during a backlog. A sweep
refreshes the notification on an existing waiting job in place so it keeps
its queue position. Neither ID authorizes an attempt. The queue contains
no input, code or credentials.

Under the project and account locks, dispatch checks the pinned publication,
caller, hold, size, allowance, capacity and current notification. It commits
the generation, bounded lease, reservation and run transition together.
A capacity wait rolls back the reservation and leaves the run queued. The
start happens after commit. A later worker can recover from the database
without the original process, Redis contents or queue event history.

After a start, reconciliation follows the existing execution and checks
the caller before renewing. It never sends the assignment again. A missing
reply or a lost lease can mean a handler already ran. In that case the
console records an interruption once cleanup is confirmed. Only tasks with
an explicit [safe retry policy](task-retries.md) can receive another
attempt. Check any effects before using **New run**.
Unconfirmed cleanup keeps hardware reserved. Only
the signed stop or absence receipt for this execution settles usage, releases
the reservation and settles the attempt.

## Private guest contract

Choose [the Node.js version](build-bridge.md#choosing-nodejs-for-an-app-or-job)
in Source or in the repository. Discovery and task execution use the same
binary in the published image. Changing the version affects new builds.

The reviewed release broker must prepare the pinned image offline, with
the selected service root at `/app`, Node at `/usr/local/bin/node`, the
built `@nmt/jobs` package and writable per-VM scratch for UID 1000. The
node starts the SDK guest entry point in its own Kata VM with no service
port, inherited credentials or retained volume. The node verifies the
current journal, guest boot, credential identity and machine scope on the
private authenticated task channel.

The guest receives the selected module, export, task ID, input, result limit
and a single-use random credential in a read-only assignment. Only its digest
is stored with the execution. The guest writes the credential, a newline,
an optional [output summary](task-data-retention.md) and compact JSON or
a [durable wait](task-checkpoints.md) to the scratch output. The summary
uses `log:<bytes>:<truncated>:` with up to nine decimal digits and a
zero or one flag. It takes at most 16 bytes outside the result allowance.
An empty body means the handler failed. Customer exceptions stay in the VM.
The control plane checks scope, generation, command, lease, heartbeat,
allowance, caller and credential again before accepting one bounded result.
A separate owner query serves the result on demand after cleanup. Terminal
data expires on the accepted plan's clock. Collection leaves the idempotency
receipt and version pin intact.

## Disposable verification

Use the development migrations through `20261224235244_retained_logs` in a fresh
loopback PostgreSQL database. The test runner applies the migration chain in
a private schema. Set `AUTH_TEST_DATABASE_URL` to the disposable server.
Provide `redis-server` (Redis 7) on PATH for the tests. They create
password-protected loopback instances on random ports with persistence
disabled. Each password goes through standard input. The console suite
uses Chromium and PGlite.
From the repository root with dependencies installed, run

```sh
npm test --workspace @nmt/jobs
npm run build --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
npm run test:node
cd apps/web
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
npx playwright test test/console/task-execution.spec.ts --workers=1
```

The browser fixture uses synthetic source in a separate child process. On
an approved Linux amd64 test system the manager tests run with
`go test -mod=readonly ./...` from `apps/node-manager`. Compilation and local
fixtures cannot verify the installed broker, host profiles, guest isolation,
effective quotas, or real cleanup. Public workloads, releases and task
execution remain disabled in checked-in application configuration. Redis
host, port and password are connection settings only.
