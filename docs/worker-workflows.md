# Worker, task and provider workflows

## Approved test boundaries for Story 72, third batch

- Chromium is primary. Sign in to the isolated console, submit through the UI
  and supported clients and reload. Check deployment, release, task and
  cancellation status, account usage, payment and notice outcomes, operator
  decisions, held resources and recovery. Fixtures cannot verify live providers.
- The public Jobs, owner CLI, signed host, webhook and queue contracts check
  interrupted requests, malformed input, retry keys, acknowledgement and
  connection closure. They cannot establish console usability.
- Disposable PostgreSQL, Redis and synthetic Docker, source, payments, mail
  and provisioning peers exercise failed replies, competing claims, worker
  restart, ownership and compensation. These cannot establish hardware safety,
  provider activation or production durability.

## Entry points and callers

### Deployment and background recovery

- Next calls `apps/web/src/instrumentation.ts` in the Node server. Registration
  shares the startup promise across reloads. `services/recovery.ts` checks the
  database fence before starting one interruptible group. The group owns
  dispatch outbox and log expiry, security audit pruning, capacity waits,
  suspended starts, releases, Postgres sizing, execution reconciliation,
  payment and renewal checks, notices and task delivery. Each pass completes
  before its delay. Cleanup still runs with public admission closed.
  Application policy selects the workers. Shutdown joins the group, including
  the task consumer, scheduler, queue producer and result collector.
- Project imports, app redeploys and deployment retries use
  `deployment-dispatch`. Publication recovery and retirement use the same
  `DeploymentHost` layer. The runtime log GET uses `RuntimeLogProvider`.
  These consume the Effect commands in `@repo/api-sdk/client`. The signed
  challenge, command and response share cancellation. A failed read or
  contradictory acknowledgement cannot prove a handoff or retirement.
- Express already owns the `DeploymentQueue` layer. It calls
  `openDeploymentQueue` in `@repo/queues`, awaits bounded writes and checks
  the first retained payload. The versioned Go manager remains the other
  producer. Keep numeric job identity, owner, separate publication jobs,
  three deployment attempts and the existing backoff and retention policy.
- `apps/worker/src/index.ts` runs the deployment consumer layer.
  `deployment.worker.ts` checks the database fence before reserving BullMQ
  jobs. It accepts deployment and publication only. The consumer owns its
  Redis connections, interrupts active processors before draining, and
  closes background logs and publication before the process pool closes.
  `startDeploymentWorker` exposes the same layer to explicit embedders.
- The task and deployment consumers and the task producer own their Redis
  sockets. During shutdown, `@repo/redis/shutdown` gives BullMQ one second
  per connection to drain normally before disconnecting a stalled transport.
  The process still waits for active processors to finish cleanup. A missing
  acknowledgement leaves recovery to the existing durable job identity.
- `production-executor` binds the Drizzle accessors, GitHub installation,
  local Docker command and image adapters. `execute-deployment` serializes
  by app, takes the cancellable database lifecycle lock and rechecks current
  owner, eligibility and generation. The builder receives the one-use
  credential over stdin. Pre-start cleanup records exact acquired objects.
  If a start reply is lost, the delivery retains the replacement and image.
  Redelivery inspects them before taking further action. After a confirmed
  start, log and publication failure cannot roll it back. Publication checks
  the saved image and manifest independently.
- `cleanup-deployment.ts` is the operator status and retry entry point.
  It uses the recorded owner, app lock and saved cleanup targets, including
  retirement history. A queue payload cannot select this authority.

### Releases, jobs and task execution

- Project tRPC and `scripts/apply.ts` read release status and request the
  reviewed selection with the same request ID. `api/github/push` verifies
  raw signed bytes before `automatic-releases` checks the installation,
  repository, branch and exact commit. Manual source selection, automatic
  delivery and `source-releases.stageSource` share `readSource` and the
  scoped GitHub service. Rechecks and admission commit separately from
  GitHub, context staging and publication I/O.
- Console, owner SDK and `scripts/tasks.ts` use the Jobs run endpoints for
  submission, status and cancellation. Backend credentials and
  `tasks.trigger` use the credentials and trigger endpoints. Schedule changes
  use the schedules endpoint. The private broker authenticates child calls.
  `task-submission`, `task-credentials`, `task-cancellation` and
  `task-schedules` join their database writes. Read, attempt, checkpoint
  and result views continue to authorize the pinned owner and release.
- `task-dispatch` advances schedule cursors separately from Redis. Its
  expiring notification IDs fence stale jobs and refresh retained jobs.
  `bounded-executions.dispatchTask` claims the current notification before
  host I/O. `task-attempt` and `task-broker` preserve the grant, attempt,
  hook, verifier and execution generation. An interrupted assignment
  withdraws only the current grant. An uncertain stop holds hardware. A
  waiting run preserves its deadline and checkpoint. Artifact uploads,
  result reads and expiry use per-operation cancellation. An unverified
  deletion retains the charged manifest.
- `@nmt/jobs` and its owner subpath share the bounded `JobsTransport`.
  The owner CLI uses the Effect programs directly. Both console commands
  read bounded private stdin and handle termination. `nmt-jobs-dev` owns
  loopback requests and temporary snapshots. The development runner joins
  child exit before removing files. The discover and execute guest programs
  remain isolated entry points. Management never imports customer modules.

### Provisioning, notices and billing

- Admin tRPC drives policy, enrollment, existing host checks, recovery and
  retirement. `existing-host`, `maas` and `worker-retirement` use the
  dedicated provisioner pool, reviewed peers and pinned evidence. They
  commit an attempt or stage before external I/O. Interruption clears only
  that attempt's busy indicator. It does not prove release or authorize
  reuse. `scripts/control-plane.ts` remains a separate offline custodian
  entry point for the recovery fence.
- The signed API SDK covers initialization inspection and removal,
  bootstrap, preflight, node capability and operation checks, build context,
  execution proof and task exchange. The private session, source broker,
  publication manager, gateway, backup, restore, network and ingress
  contracts remain behind their existing scoped adapters. This batch
  changes neither node wire formats nor hardware or workload placement.
- Owner notices originate in transactional event writers. Account tRPC
  reads them. `notice-delivery` resolves the exact verified recipient through
  `ConsoleIdentity`, leases the saved message and calls the scoped Resend
  adapter with its stable key. The signed email webhook reconciles receipts
  even if delivery lost its reply. A changed recipient or credential cannot
  silently replay an ambiguous send.
- Account tRPC, the checkout callback, the signed payment webhook and
  recurring recovery feed `payments`, `renewals` and `renewal-charges`.
  Razorpay calls use scoped HTTP responses. Quote, merchant, receipt,
  charge and period checks precede entitlement changes. Lost order or
  cancellation replies are reconciled against the saved intent. Unknown
  charges do not grant compute. Webhook inbox transactions join before
  acknowledgement. No transaction waits for a provider.

## Interfaces retained for the next batch

The public Promise forms of `ControlPanelAPIClient`, `tasks.trigger` and
`ownerTasks` remain supported. The standalone queue helpers, default
control panel client, `resolveSource`, direct executor, legacy active-owner
cleanup action and injected Promise lock are compatible entry points.
The production worker and operator command use the cancellable app lock.
See [deployment management](deployment-management.md) and
[identity and import](identity-project-import.md) for older database,
import, redeploy and retirement adapters. Transaction callbacks, BullMQ
processors, Node streams, provider SDK calls and local child process APIs
still meet Promise or callback drivers at their boundaries. The two
historical `deployment.worker.old*` files are not registered consumers.
Setup scripts, smoke tests and hardware rehearsals are not production
entry points. Removal decisions belong to #119.

## Local verification

Use the in-repo Chromium specs under `apps/web/test/console` with one
worker. The fixtures isolate each server and intercept provider traffic.
Run restart suites individually after building the workspace packages.
Use only fixture keys and loopback PostgreSQL and Redis.

- Deployment and management coverage uses `deployment-operation`,
  `publication-access`, `status-logs`, `execution-recovery`,
  `control-recovery`, `admin-audit` and `app-clients`.
- Release and task coverage uses `clients`, `jobs-local`, `apply-releases`,
  `automatic-releases`, `job-releases`, `job-compatibility`, `task-submission`,
  `task-execution`, `task-inspection`, `task-cancellation`, `task-checkpoints`,
  `task-cleanup`, `task-hooks`, `task-retries` and `task-schedules`.
- Provider and policy coverage uses `account`, `billing`, `payments`,
  `renewals`, `renewal-grace`, `provisioning-policy`, `existing-host`,
  `existing-host-failure` and `maas`. The billing outage fixture fails only
  the billing result when tRPC batches the account queries.
- The worker suite checks interrupted repository acquisition, a lost start
  reply, restart adoption, log shutdown before and after response headers,
  recorded cleanup and redacted failures. The real BullMQ consumer rejects
  an injected cleanup operation. Shutdown cancels a waiting advisory lock
  while the competing session still holds it. A fresh consumer completes
  the original generation.
- The console recovery test registers twice and verifies one active Redis
  consumer, then stops and repeats. Both worker suites pause a private Redis
  for eight seconds and require shutdown to finish within five seconds.
  The Jobs tests interrupt a stalled
  receipt and a cancelled owner request. Payment tests disconnect the
  webhook body before its final byte. Existing contracts cover replay,
  account limits, failed and ambiguous provider actions, lease expiry,
  retained resources and competing writers.

On Windows, 68 distinct Chromium journeys passed across the two runs.
The first run passed 58 of 60. The follow-up passed all 22, including
the corrected billing and offline recovery fixtures and eight additional
journeys. The 30 supporting suites passed 436 tests with no skips.

The Windows verification used PostgreSQL 18.6 and Redis 8.10.3. The queue
compatibility harness exercised its Express producer independently. Go
1.27.1 vet passed for Windows and Linux amd64. Windows Application Control
precludes executing newly built Go test binaries here. This evidence does
not cover a live provider, a real Docker engine, hardware, the separate
Linux workload host or public activation. P18 remains quarantined.
