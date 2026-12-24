# Task coordination across replicas

## Approved acceptance boundaries for Story 49

- Chromium drives the owner's Release dialog against the disposable console.
  Submit work, lose a replica, reload and check one run, its attempt history,
  deadline and result. Synthetic guests show assignment and cleanup effects.
  The browser database cannot prove PostgreSQL lock behavior.
- Independent Node processes share loopback PostgreSQL and BullMQ. Race
  submissions and delivery, stop a process and redeliver after restart.
  Check the receipt, pinned version, attempt decisions, reservations and
  usage. These tests cannot establish real hardware capacity.
- The private submission, guest and signed node contracts check that a
  previous generation cannot write results, progress or child work after a
  successor takes over. Fixtures cannot verify real VM termination or
  exactly-once effects in another system.

## What a replica can do

Run the same console build against the same PostgreSQL database and Redis
queue. Each process can publish, consume and reconcile. Local worker startup
guards only prevent duplicate timers in that process.

1. [Submission](task-submission.md) locks the project before looking up the
   key. A matching request returns the original ID and version. A different
   request conflicts. Rechecking current caller access still applies.
2. The PostgreSQL outbox issues a short-lived lookup ID. The winning
   [dispatch](task-execution.md) consumes it and commits the active attempt,
   capacity reservation and execution generation in one transaction.
   Duplicate delivery cannot authorize another start.
3. The broker commits a single credential verifier before sending the
   assignment. A replica that fails to open the same assignment can mark it
   interrupted only while it is still unassigned. A lost reply **after**
   sending is uncertain. The sending worker withdraws access and requests
   cleanup. If that process dies, another replica can poll the existing
   guest for output without issuing a second credential.
4. Results, waits and private child submissions require the current guest,
   grant, lease and live attempt. The broker derives ancestry from the
   locked parent. A [checkpoint resume](task-checkpoints.md) changes the
   writer, but keeps the parent run in the child's request fingerprint.
   The successor can recover an accepted child with the same key.
5. Only [confirmed cleanup](task-cleanup.md) settles usage, releases capacity
   and permits a successor. Missing confirmation keeps hardware reserved.
   An interruption alone never authorizes an unsafe retry. Compatibility
   holds, cancellation, allowance and the original deadline still apply.

## Reproduce on loopback

Use a disposable PostgreSQL database with `AUTH_TEST_DATABASE_URL` configured
for the database test commands only. The runner applies development
migrations in a fresh schema and drops it afterward. Put `redis-server` on
PATH. The harness starts private instances with random passwords sent on
standard input. Use local Chromium or Chrome for the console.

```sh
npm run build --workspace @nmt/jobs --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
cd apps/web
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
npx playwright test test/console/task-checkpoints.spec.ts --workers=1 --output=.next/replica-results
```

The PostgreSQL test starts two workers and sends each the same real BullMQ
notification while automatic consumption is paused. This forces the race
even when BullMQ would select one consumer. It restarts a worker, replays
the assignment and races reconciliation. The signed duration is compared
with the owner's charge.

In the browser journey a separate process claims the queued run. The
fixture kills that process after the guest produces its first output and
before it receives the reply. The console worker receives the duplicate,
collects the checkpoint and settles the original attempt. After publication,
restart and owner review, the original handler resumes with that progress.
Reload shows one run and both attempts. PGlite serializes database sessions
in this journey. Real concurrency is covered separately by PostgreSQL.
No fixture enables public admission or verifies the separate Linux host.
