# Story 72 caller inventory

## Approved test boundaries

- Chromium is primary. Drive both the console and PostgreSQL journeys using
  isolated fixtures. Check visible state after reload, owner access, delivery,
  recovery and retained resources. These journeys cannot prove lock ordering.
- Authenticated tRPC, signed HTTP, SDK, CLI and Go contracts exercise request
  identity, rejection, cancellation and wire compatibility. They cannot show
  whether the console presents the result correctly.
- Disposable PostgreSQL and Redis, the worker and simulated peers exercise
  admission with a missing installation, replay, competing owners, interrupted
  lock waits and recovery after lost replies. Observe saved submissions,
  deliveries and resource effects. These tests cannot establish provider
  activation, hardware safety or production durability.

## How to check the inventory

Start with the workspace manifests, package exports and binaries, the Next
file conventions, the API and worker Dockerfiles and Compose commands.
Follow static imports, literal dynamic imports, re-exports, worker registration
and test entry points. Check symbol names as well as paths with `git grep`.
The database access layer has a wildcard export. A file reachable by that
wildcard can have zero callers. Generated build information records an earlier
compiler input list and does not register a worker.

The inventory covers the supported paths in this repository. It cannot
identify private imports in an external checkout. Keep the signed SDK,
Jobs package and console commands as supported interfaces.

## Registered callers

### Identity, projects and release

- Next serves 20 route files. The four auth handlers use the session and
  verification programs. The tRPC handler builds authenticated context and
  mounts eight routers. The console page and layout still need the cached
  `consoleSession` adapter. Runtime output and Jobs recheck the session on
  long reads. Origin checks, admin step-up and control-plane fencing remain
  separate checks.
- The GitHub, Git and framework routers share the installation and repository
  programs. Project creation, service definitions and production source use
  `ProjectDefinitions`, `saveProductionSource` and the project lock.
  Manual release, signed GitHub push and build staging use `readSource`.
  The project router also owns service controls, hardware, domains, private
  bindings, retained volumes, job history and compatibility review.
- The five project service routes cover the client operation, credential,
  secrets, PostgreSQL and artifact boundaries. Credentials and secret
  versions remain bound to their original owner and service. The account
  router, checkout handler, signed payment and mail webhooks and recovery
  passes retain their own inbox, lease and receipt identities.
- Admin tRPC covers audit, approved initialization, node operations,
  provisioning, recovery and retirement. The offline control-plane command
  verifies the independent authority. No provider, hardware or admission
  setting changes here.

### Deployment and recovery

- The deployment and app routers use `ProjectImports` for first import and
  redeploy. Existing submissions match owner, ID and fingerprint before
  contacting GitHub. New work locks the current installation before writing
  a generation. First import creates the project, app, domain, framework,
  deployment and dispatch in one transaction. Host I/O follows commit.
- Next instrumentation starts one recovery group. Dispatch checks lease,
  current ownership and generation under the same app lock as execution.
  The other passes handle expired logs, audit, reservations, service starts,
  releases, execution recovery, PostgreSQL, tasks, notices and billing under
  existing application policy. See [worker workflows](worker-workflows.md).
- The runtime logs GET, deployment inspection, publication and retirement
  use the signed host programs. The SDK retains its public Promise methods.
  Express registers health and signed deployment, node, log, app and
  initialization routes. Its scoped `DeploymentQueue` is the sole TypeScript
  caller of `openDeploymentQueue`. The other producer is the versioned Go
  manager. Job identity, validation responses, attempts, backoff and
  retention stay on the existing protocol.
- Worker startup and the embedded `startDeploymentWorker` use the same
  consumer layer. The layer owns a production executor, interrupts deliveries
  and joins cleanup before the database pool closes. The operator command
  acquires its own executor with the historical cleanup reader. It can retry
  only recorded owned artifacts. Ordinary execution and recovery keep the
  active reader. BullMQ can request deployment or publication only.
- App and project retirement use `runRetirement` at tRPC ingress. Project
  visibility takes the project lock and ascending app locks before the
  transaction. An interrupted advisory wait cancels only the verified
  backend and releases earlier locks. Unconfirmed cleanup remains pending.

### Jobs, clients and adapters

- The five Jobs routes serve credentials, runs, single-run inspection,
  schedules and trigger. Console actions, the apply and tasks commands,
  `ownerTasks` and `tasks.trigger` use these or the same project procedures.
  The development CLI, discovery and execution guests stay separate from
  management. Task definitions and customer handlers require no Effect API.
- The task producer, scheduler and consumer retain the saved run, release,
  checkpoint, delivery and attempt identities. Deployment and task workers
  and the task producer use `@repo/redis/shutdown`. Only the deployment
  consumer imports `@repo/redis/connection`.
- Keep the private release router, image broker, manager, scanner, ingress,
  private network, PostgreSQL gateway, wake and deletion adapters. They
  serve separately wired host or fixture contracts. Their absence from the
  public router does not make them old implementations. Drizzle transactions,
  provider clients, Node streams, child processes and BullMQ callbacks still
  use their driver interfaces. Setup scripts and hardware rehearsals are
  outside product execution.

## Removed paths and evidence

- Neither historical `deployment.worker.old*` module had an importer.
  Both were compiled by the worker source glob and were the only imports
  of the root Redis singleton. Removed those modules, the root export,
  unused repository directory helper and standalone shared queue. The
  passed-in queue methods remain in use.
- Removed the default control-panel client and the uncalled
  `existingSubmission`, `dispatchSubmission`, `redeployApp` and
  `resolveSource` wrappers. The callers use `matchSubmission`,
  `handOffSubmission`, `redeploy` and `readSource`. The duplicate worker
  installation query could select an older connection. Clone acquisition
  now uses the console's ordered owner lookup inside the delivery Effect.
- The server component tRPC caller, hydration and prefetch module had no
  importers. Removed it and the unused caller factory and context argument.
  The HTTP handler still checks public workload admission. The browser uses
  its own query client. Test callers still construct the application router
  with explicit synthetic contexts.
- Removed standalone project reads and writes without an owner scope,
  unscoped domain reads and the separate framework insert. Domain creation
  requires the import transaction. Only fixture setup used the bare
  deployment insert. Those fixtures now seed their own data. Recovery,
  eligibility and the crash-after-commit fixture use `admitDeploymentEffect`
  with an installation. A missing ID cannot reserve a new submission.
- Retirement, resource and secret tests now call the same Effect programs
  as production. Removed `deactivateOwnedProject`, `retireProject`,
  `retiredProjects`, the Promise app lock and the raw error unwrapping
  adapter. The executor requires lifecycle coordination. In-memory
  fixtures supply a local scope and PostgreSQL callers use the real lock.
- Removed the module-level executor and the second cleanup spelling.
  Publication and retirement tests acquire and close their own production
  executor. An ambiguous action and operation fail validation before either
  can run. Unreferenced error helpers and the empty framework module have
  no remaining imports.

## Local verification for #119

The initial failure cases reproduced admission without installation proof,
selection of an older installation while the current one was pending, and
an ambiguous cleanup and publication request reaching cleanup. The same
checks now reject each request before new work. The Chromium deployment
journey drops a reply after commit, removes installation access, reloads
and recovers the same queued generation before requesting a later one.

Build Jobs, the SDK, database, Redis, queues, API and worker first. Use
disposable loopback PostgreSQL 18.6 and Redis 8.10.3, synthetic owners and
local peers. The upgrade fixtures also need PostgreSQL 18.4. Prepare the
[in-memory Distribution fixture](image-cleanup.md#disposable-verification)
before the image cleanup journey. Keep a separate Playwright output
directory per batch and use `--workers=1`. Run dispatch, auth and retirement
sequentially with no other test or build running.

| Suite                                                                         |     Passed |
| ----------------------------------------------------------------------------- | ---------: |
| Worker executor and adapter tests                                             |         53 |
| API routes                                                                    |         24 |
| Signed SDK                                                                    |         15 |
| Jobs package                                                                  |         28 |
| Owner CLI                                                                     |          5 |
| Queue compatibility with the Express producer                                 |         20 |
| Setup diagnostics with simulated Docker                                       |          4 |
| Database selection                                                            |          5 |
| Worker repository, environment, diagnostics, failures and recovery            |         28 |
| Web workflow, route and adapter tests excluding dispatch, auth and retirement |        398 |
| Web dispatch, auth and retirement                                             | 11, 59, 21 |
| Chromium console across 64 files                                              |        166 |
| Chromium PostgreSQL across 16 files                                           |         14 |

All 671 Node tests passed without skips. Chromium ran the console in 11
batches of at most six files. The image cleanup test first stopped in
setup because `.next/oci-server.mjs` was missing. It passed after
`test/prepare-registry.mjs` verified and bundled the pinned fixture.
The deployment operation case passed again after removing the unused
server component caller. No console cases were skipped or left unrun.

Four batches of four PostgreSQL files ran with no skips or omissions.
The history case initially timed out waiting for the key withdrawal
message at `history.spec.ts:251`. It passed alone with the same deadline.
Two cases failed both in the batch and in separate one-file runs. Both
failures reproduced with the original files and rebuilt packages from
`cc6093cc2423a1c8ff8d065fec4f3249640078bd`.

- `test/postgres/restore-time.spec.ts:140` expected 0.0015284027777777778
  CU-hours and observed 0.0016408333333333333 on the isolated run.
  The first base comparison stopped earlier waiting for “Restore paused”
  at line 82. The second reached the same usage mismatch at line 140.
- `test/postgres/upgrade.spec.ts:113` expected 0.0012808333333333333
  CU-hours and observed 0.001469861111111111 on the isolated run.

Both assertions use the stopped writer's duration as the entire monthly
usage. The synthetic peer in `test/console/postgres-fixture.ts` also signs
elapsed time during inspection of the replacement. `bounded-executions.ts`
records both observations by execution ID. In separate diagnostic runs,
the account totals exactly matched the two signed durations at 250 milli-CU.
Restore reported 25,854 ms plus 2,246 ms and upgrade reported 18,745 ms
plus 2,854 ms. The original tests stop before their final SQL and retention
checks. Separate disposable copies ran those remaining checks in a
`finally` block and reached the end, including the upgrade restart and
credential revocation. Both still failed on the original usage assertion.
The checked-in assertions, billing logic and activation settings are unchanged.

The table counts each case once. The nine affected repository, execution,
publication, cleanup and eligibility suites passed again after moving clone
acquisition into the worker Effect. Scoped Prettier, root lint and type
checks and the API and worker test type checks passed. The API test
configuration includes the ES2024 Promise types used by its existing tests.
Go execution remains a prerequisite for claiming server-wide compliance.

### Missing execution

Go 1.27.1 passed `go vet -p=2 ./...` and test compilation for the manager
and `./cmd/nmt-build` on Windows and Linux amd64. Windows Application
Control blocked both executables during `go test -p=2 -count=1 ./...`.
No Go test body ran. The following list covers every top-level test in
`apps/node-manager` and the builder.

| Unrun Go files                                                                  |   Tests |
| ------------------------------------------------------------------------------- | ------: |
| `app_retirement_test.go`, `execution_test.go`, `initialization_test.go`         | 3, 3, 1 |
| `node_auth_test.go`, `node_operations_test.go`, `preflight_test.go`             | 4, 1, 1 |
| `runtime_logs_test.go`, `cmd/nmt-build/build_test.go`                           |    7, 2 |
| `bootstrap_linux_test.go`, `execution_linux_test.go`, `preflight_linux_test.go` | 1, 7, 5 |
| `release_contract_linux_test.go`, `release_linux_test.go`, `task_linux_test.go` | 1, 6, 3 |

All 20 cases in `tests/queue-compatibility.test.mjs` still need the Go
producer and cross-producer checks. The three real Docker worker smoke
cases for preparation and command failure, builder startup failure and
redelivery were outside this run. The Go retirement suite also includes
an opt-in Docker case. No hardware, live provider, production workload,
payment, public activation or Linux host acceptance was attempted.
The P18 disk remains quarantined.
