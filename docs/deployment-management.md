# Deployment, logs and retirement

## Approved acceptance boundaries

- Chromium drives the console through login, deployment, reload, live output,
  reconnect, recovery and retirement. Check saved status, access changes and
  closure of real HTTP subscriptions. This cannot establish lock ordering.
- Authenticated tRPC, signed HTTP, SDK and Go protocol tests exercise validation,
  cancellation, redaction and partial results. They cannot establish usability.
- Disposable PostgreSQL, Redis and loopback HTTP peers exercise concurrent
  ownership changes, retry identity, restart, lease recovery and cleanup.
  They cannot establish hosted identity, real runtime isolation or activation.

## Story 72, second batch

| Boundary                                      | Request and recovery behavior                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app` and `deployment` tRPC routers           | `AppChanges`, `DeploymentReads`, `ProjectImports` and `DeploymentHost` load the current owner, project, deployment and installation. Matching submissions replay the saved generation without a provider lookup. A contradictory queue reply leaves the result unconfirmed. Only an owner or a recently verified administrator can retry publication for the saved owner.                         |
| Next instrumentation                          | A single process fiber claims durable dispatch leases and collects expired log history. It waits for each pass, including bounded parallel delivery, before sleeping. On interruption, pending leases remain recoverable. A current owner, generation and lease are checked under the app lock before sending.                                                                                    |
| Runtime log GET and signed host stream        | The console checks the session and pinned deployment throughout the subscription. Reader cancellation joins the SDK when the browser leaves, access changes or the provider fails. A conclusive error closes even a stalled subscription. Express checks runtime identity before reading Docker, counts frame headers against the byte bound, and closes the stream and heartbeat on termination. |
| Admin runtime commands and private management | Existing step-up, origin and recovery checks stay at ingress. Commands commit intent before I/O, then record only verified results. The private release broker accepts a signed context request. Its manager owns staged directories until expiry or handoff, joins scanner shutdown and clears private inputs before returning.                                                                  |
| App, project and service retirement           | Visibility commits before any host call. A fenced dedicated PostgreSQL session serializes app work, or takes the project lock and ascending child locks for the visibility commit. Each child then runs independently. Pending outcomes survive cancellation. Service retirement keeps the original execution and cleanup identities through lost replies.                                        |
| Compatible Express API                        | Signed POST and stream handlers stop on response close. Runtime inspection and removal use immutable IDs. The process owns the BullMQ producer, drains in-flight requests on shutdown and closes its Redis connection. The Go protocol, activation and hardware gates are unchanged.                                                                                                              |

## Cancelling a lock wait

PostgreSQL can keep waiting on a busy app after the browser disconnects. A
project retirement can also hold locks on earlier apps during that wait.
The lifecycle session uses a second verified connection on interruption to
cancel its own advisory wait before closing. It matches the database, role,
process ID and exact session start time. Normal operations still wait in
PostgreSQL's lock queue. No extra administrator credentials are required.

The dispatch suite holds one app busy through cancellation. It checks that
the cancelled request leaves no queued deployment and that a sibling app
can redeploy before the busy app becomes available.

## Surviving adapters

The app metadata query also returns `logsExpired` using the database statement
clock. The console drops the selected window when that value changes or the
deployment leaves the owner's list. Only a following window polls for new
records. A historical window no longer downloads the same page every 2.5 seconds.

The signed SDK keeps its Promise forms and accepts optional cancellation signals.
The worker, deployment cleanup command and older database callers retain
`withAppLifecycleLock`, `admitDeployment` and `deactivateOwnedProject`. The
standalone queue helpers remain available to existing producers. The console
uses Effect directly for redeploy and retirement, with Promise entry points for
existing callers of `redeployApp`, `existingSubmission`, `dispatchSubmission`,
`retireProject` and `retiredProjects`. The worker still executes jobs, publishes
images and reconciles recorded artifacts. Provider internals, worker migration
and removal of compatibility adapters belong to subsequent batches.

## Local verification

Use a fresh loopback PostgreSQL cluster, isolated Redis, synthetic keys and
the fixture servers. Build the workspace libraries before starting the API or
console. Run the following Chromium specs from `apps/web` with one worker
and isolated output under `.next/console-results`.

- `deployment-operation`, `ownership`, `status-logs`, `publication-access`
- `service-retirement`, `service-lifecycle`, `execution-recovery`
- `session`, `control-recovery`, `initialization`, `source-releases`

Run the web `test:dispatch`, `test:retirement` and `test:auth` suites alone.
Use the import, eligibility, history, deployment result, publication, image
publication and cleanup suites alongside the signed API, SDK, runtime log,
initialization, queue and worker recovery contracts. Check Go using the pinned
toolchain and fake peers only. No local result establishes live infrastructure
readiness or permission to activate workloads.

The Windows run used PostgreSQL 18.6 and Redis 8.10.3. The browser exercises
the lost publication acknowledgement, a stalled stream after an error frame,
and incomplete removal followed by reload and retry with a surviving sibling.
The supporting tests also cancel signed requests during host inspection,
context staging, committed deployment handoff and retirement. Go 1.27.1 vet
passed for Windows and Linux amd64 and the Linux tests compiled. Windows
Application Control blocked execution of the Go test binary. The Express
queue contract ran separately with the Go producer excluded.
