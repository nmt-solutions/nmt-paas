# Story 73 release verification

**Local results on 25 December 2026** — 62 Chromium journeys and 230
supporting cases passed across bounded runs. Public admission remains
closed. Intermittent failures in checkpoint resumption and point-in-time
restore remain unexplained. Hardware, provider and independent review
gates [remain open](#outstanding-release-evidence).

The [Story 74 drills](operational-readiness.md) and the
[Story 75 rehearsal](first-customer-rehearsal.md) add separate projects
to the same runner. The nine batches below select the original 62 cases.
An unfiltered listing includes the later projects as well.

## Approved boundaries

These are the [Testing Decisions in #28](https://github.com/nmt-solutions/nmt-paas/issues/28)
for [#120](https://github.com/nmt-solutions/nmt-paas/issues/120).

- Drive the rendered console in Chromium through sign-in, independent service
  selection, releases, holds, usage, payment and retirement. Reopen the view
  with the same or a different owner. Visible outcomes cannot prove transaction
  ordering or real provider activation.
- Use authenticated HTTP, SDK and signed event contracts to race competing
  requests, deny foreign identifiers and replay lost responses. A successful
  response alone cannot establish that work ran or data survived.
- Use disposable PostgreSQL, Redis, workers, controlled time and isolated peers
  to check durable grants, delivery, surviving SQL rows, fencing and cleanup.
  These checks cannot establish usable guest quotas, containment, independent
  security review or live provider permissions.

## Run the local journeys

Start from a clean checkout. Use an unprivileged account, cached npm packages,
Chromium or local Chrome, Redis, OpenSSL, tar with gzip and the
[PostgreSQL 18.6 server and backup tools](postgresql-backups.md#disposable-verification).
Put these tools on the test process PATH. On Windows keep System32 ahead of
Git's usr/bin. Use the pinned, verified archives and keep them outside Git.
No provider account, environment file or existing database is needed for
Chromium. The [console fixture](console-status-and-logs.md) copies the application
without local secrets and prepares its own management database and peers.

Run the following from the repository root with a populated npm cache.

```powershell
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run build --workspace @nmt/jobs --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues --workspace api --workspace worker
node --test apps/web/tests/release-runner.test.mjs
npm run test:release --workspace web -- --list --reporter=list
$batches = 'workers','billing','owners','releases','usage','holds','services','recovery','retirement'
foreach ($batch in $batches) {
  npm run test:release --workspace web -- --project=$batch
  if ($LASTEXITCODE) { throw "Incomplete release batch $batch" }
}
```

For a single batch use `npm run test:release --workspace web -- --project=services`,
substituting a name below. Run one command at a time. Each project has its own
output directory under `apps/web/.next/release`. Save the terminal transcript
with the revision, UTC time, versions and any failed attempts. The listing
command is for discovery only. Keep the configured reporters for execution.
The [configuration](../apps/web/test/release.config.ts) restricts discovery to
the selected local files, uses one worker, forbids focused tests and disables
retries. The [reporter](../apps/web/test/release-reporter.ts) fails a batch
if a required project disappears, a file has too few distinct cases or any
case lacks exactly one passing execution. A partial run covers only the
projects selected. Run a batch again in a separate invocation when checking
an intermittent failure. Keep both results.

| Project    | Cases | Observe in the console and at the resource boundary                                                                                                                                                                                                |
| ---------- | ----: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| services   |    16 | Every subset of frontend, backend, database and job, including empty. Reopen saved sizes and slots. Serve and stop each app, reopen the pinned task result, read committed SQL after sibling stops and confirm the stopped endpoint denies access. |
| owners     |    20 | Closed sign-in, a stale owner's forms and logs, revoked and rotated credentials, retirement and sibling access.                                                                                                                                    |
| releases   |     4 | Signed branch pushes, stale completion, replacement readiness and no automatic release through exhaustion.                                                                                                                                         |
| holds      |     2 | A foreign replay while approval is pending, force apply before delivery, stale review conflict, linked API rollback, retry holds and the original deadline after restart.                                                                          |
| usage      |     3 | Competing reservations, lost start and stop, cross-project exhaustion, preserved data and management access.                                                                                                                                       |
| billing    |    11 | Replayed signed deliveries, unknown creation, upgrade and renewal consent, a captured extension across a leap-month reset, two concurrent Account reads and one new grant.                                                                         |
| workers    |     2 | A second process dies during assignment. Verify one run with its original checkpoint and result. Lose a stop receipt and crash during retry. Hold capacity until cleanup and reconcile usage once.                                                 |
| recovery   |     2 | Interrupt a snapshot restore and recover the original writer. Restore through WAL to a chosen UTC time, withhold access during key withdrawal and charge both writer lifetimes.                                                                    |
| retirement |     2 | Lose app and database stop replies. Reconcile cleanup, keep a serving sibling, reject foreign deletion, then remove only the confirmed volume and its objects.                                                                                     |

The 62 cases are a focused selection from the console and PostgreSQL suites.
The matrix runs public workflows against separate synthetic owners. SQL uses
real local PostgreSQL and task delivery uses Redis. Peer receipts, app
responses, hardware measurements, source repositories, task code, object
storage and provider replies are synthetic. The tests do not build an
untrusted customer's image or run customer code on management.

## Supporting contracts

Use an empty, freshly initialized PostgreSQL 18.6 cluster bound to
`127.0.0.1` with a random port and generated password. Point only the test
process's `AUTH_TEST_DATABASE_URL` and `IMPORT_TEST_DATABASE_URL` at its
disposable database, without query overrides. The existing runners apply the
migrations inside fresh schemas and remove them afterwards. Use a private
temporary Node compile cache. Keep dispatch, auth, retirement and process
restarts isolated from every other test and build. Stop the cluster and
remove its temporary files afterwards.

```powershell
npm run test:node --workspace @repo/api-sdk
npm run test:runtime-logs --workspace @repo/api-sdk
npm run test:dispatch --workspace web
npm run test:auth --workspace web
npm run test:retirement --workspace web
Push-Location apps/web
node tests/run-auth-workflows.mjs tests/job-compatibility.test.ts
node tests/run-auth-workflows.mjs tests/linked-api.test.ts
node tests/run-auth-workflows.mjs tests/payments.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs "--test-name-pattern=^(verified compute extensions|concurrent projects|one owner racing tasks|a replay cannot|a verified extension|another owner.*exhausted|a lost stop holds|late cleanup stays|an incomplete restored lease|a denied restart preserves)" tests/resource-starts.test.ts
Pop-Location

# Use the queue suite's existing producer selector in this terminal only.
$env:QUEUE_TEST_PRODUCERS = "Express"
node --test tests/queue-compatibility.test.mjs
Remove-Item Env:QUEUE_TEST_PRODUCERS
```

The concurrent publication and delivery cases use separate transactions
and workers. They cover races that an ordered browser replay cannot prove.
The resource-start filter selects 11 cases including contenders for the
last purchased minute, cross-owner isolation and late cleanup after reset.
Use a fresh terminal for the Express-only run.
Keep the [other supporting checks and Go gaps](server-workflows.md#missing-execution)
in scope for final acceptance.

## Evidence and limits

The prepared checkout and `integrate/issue-28-platform` both started at
`af1b58526ef4b94d5f0185d2fb0bd6ad3b5f4aa5`. This run used the Story 73
tests at `29774c9ba7b2e8cc05f7aa2c2ceaee4169cc0580`. The
[previous inventory](server-workflows.md#local-verification-for-119) records
166 console, 16 PostgreSQL and 672 supporting cases across runs for #119.
It includes Express-only queue results and the initial history timeout,
registry fixture setup failure and writer-accounting failures. Those are
prior results. Do not add their totals to this run.

The 25 December 2026 run used Windows x64, Node 26.12.0, npm 11.20.0,
Playwright 1.66.1, installed Chrome 159.0.8154.113, PostgreSQL 18.6,
Redis 8.10.3 and OpenSSL 3.5.7. The pinned Linux task runtime remains a
separate check. The disposable PostgreSQL server and backup clients used
the pinned packages and hashes linked above.

### Executed locally

All nine browser batches above passed with one worker and zero automatic
retries. The final passing batch transcripts span 15:29–16:20 UTC.
No selected browser or supporting test was skipped or cancelled.
The 16 combinations kept eight database volumes and 16 app disks.
Each selected database returned the committed order `73` before shutdown.
Each stopped app returned HTTP 503. The queued report result survived
reload in all eight combinations with Jobs.

For the pending approval, a different owner received HTTP 404. After
force apply, the stale approval received 409 and the console required
fresh review. For the leap-month purchase, two Account reads and a
signed event raced the held payment response. A replay and reload showed
**Payment under review**. The ledger kept February's 200 used CU-hours
and exactly one March grant with zero used and no extension.

| Supporting suite                                        |       Passed |
| ------------------------------------------------------- | -----------: |
| Node SDK and runtime logs                               |        9 + 6 |
| Job compatibility and linked API                        |        5 + 2 |
| Payments, task execution and selected resource starts   | 49 + 37 + 11 |
| Dispatch, authentication and retirement, run separately | 11 + 59 + 21 |
| Queue compatibility with Express only                   |           20 |
| Total                                                   |          230 |

This run did not repeat the rest of the #119 inventory. Only the named
resource-start cases ran. In particular, the queue results exclude Go
and transitions between producers.

The listing reported 62 cases in 18 files. Compare completed cases with
that inventory before counting a pass. A repeated run never adds a new
case. Scoped Prettier, root `npm run lint` and `npm run check-types`
passed after narrowing the reporter's CLI project names to strings.

### Initial failures and corrections

- A hardware-only console copy could save selections but provided no
  **Request start** action for PostgreSQL. The matrix now runs the private
  PostgreSQL and release peers together with task delivery in the same
  temporary console.
- The first combined batch reached **Waiting for capacity** on frontend
  with backend and Jobs. Four earlier databases and ten apps retained their
  storage. The next app would exceed the simulated 16.25 GB Free share.
  Keep all volumes and the 25% rule. The revised simulated node has 200 GB
  total and 180 GB available, so 37.5 GB remains in that share after the
  30 GB platform reserve. The complete matrix needs about 31 GB including
  database reserves and filesystem overhead. The original batch had 15
  passes and one failure. The full rerun passed all 16 cases with the
  revised fixture inputs.
- The payment race initially failed to observe an outstanding capture read.
  The loopback provider now holds that response while Account opens March.
- Killing a second worker at assignment left the original notification
  queued. The fixture now awaits the surviving worker's completion event
  before killing the replica, then replays the same notification. The first
  run with concurrent delivery preserved a single assignment but timed out
  after 45 seconds waiting for **Resumed** following review. Both worker
  cases passed together twice at the original deadline. The
  resumed task produced 42 rows using the first release and the saved
  page. The reason for the first timeout remains unknown.
- Both PostgreSQL recovery journeys passed before the implementation
  commit. When repeated on that revision, the point-in-time case saw
  **Restore failed. Check backup access and try again.** with the source
  still shown as running. It waited 30 seconds for **Waiting for the
  database to stop** at `restore-time.spec.ts:99`. Two isolated repeats
  and the original pair passed with temporary stage and timing probes
  in the disposable copy. Grants matched and the storage readings at the
  second handoff were 329–581 ms old in those successful repeats. That
  cannot establish the failed attempt's cause. After removing the probes,
  the original two-case command passed at the original deadlines. Both
  this failure and the earlier checkpoint timeout need investigation if
  they recur. Do not treat reruns as proof of reliability.
- Ordinary Playwright discovery accepted a name filter selecting a single
  visitor test. The release reporter rejected
  `npm run test:release --workspace web -- --project=owners --list --grep visitors`
  with exit 1 and reported the missing cases. Dropping `--project=owners`
  also exposed the eight entire batches excluded by the filter.
- The integration check reproduced a false pass when a filter kept just
  the visitor case and `--repeat-each=2` counted it twice. The reporter
  now counts each journey once and rejects repeats. The standalone runner
  test uses Playwright in a temporary directory with two synthetic cases.
  It checks the full pair, an omitted case and repeated selections. This
  additional check is separate from the 230 supporting cases above.

## Outstanding release evidence

Public workloads remain closed. Hosted identity needs end-to-end verification
on the staged build. This procedure has no
activation step. Keep the existing POC history and follow the current
[Story 1 classifications](https://github.com/nmt-solutions/nmt-paas/issues/27).

- On the separate approved Linux/KVM target, verify the installed Kata,
  containerd, QEMU and BuildKit stack, every offered profile, measured
  overhead, resource pressure, containment, build cancellation, storage
  ownership, usable bytes and safe WAL exhaustion. P02, P03, P05, P07 and
  P09 remain open. A successful boot or SQL on Windows cannot close them.
- Run the Go manager and builder tests where permitted, both producers and
  cross-producer queue recovery, and authorized Docker smoke checks.
  Rehearse worker loss, restore, endpoint fencing and retirement with actual
  guest, storage and network boundaries. Preserve Windows Application Control.
- Verify private GHCR publication and transport, hosted identity, GitHub App,
  DNS and ingress, and authorized provisioning and sanitization on the final paths.
  P14, P15 and P18 remain open. Keep the failed P18 target quarantined. Verify residual
  cleanup before reuse. Prior bounded R2 and mail evidence does not verify
  the final integrations or permissions.
- [#121](https://github.com/nmt-solutions/nmt-paas/issues/121) requires
  independent findings and disposition, operational recovery, permissions
  and key custody. Defer P16 and any live payment checks to a future
  paid release. This release only compares plans.
  [#122](https://github.com/nmt-solutions/nmt-paas/issues/122) also requires
  #27 and the first consumer's acceptance. No local pass substitutes for those
  decisions.
