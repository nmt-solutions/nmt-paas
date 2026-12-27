# Resource starts and capacity

## Approved acceptance boundaries

- The primary [console journey](console-status-and-logs.md) requests starts
  for competing production services, reloads status and the deadline, checks
  release across tabs and observes another request take capacity. A deadline case
  checks expiry. The disposable browser setup cannot establish concurrent
  PostgreSQL locking or physical isolation.
- The authenticated project API and disposable PostgreSQL exercise ownership,
  concurrent starts across projects and users, replay, rollback, locked
  expirations and stale evidence. Observe the resulting reservations, allowance,
  retained data and ability to admit more work. This cannot verify presentation.
- The catalog and signed node evidence contracts check physical and account
  limits, withdrawn measurements, exact boundaries and invalid approvals. Synthetic
  evidence establishes no real capacity, execution or provider readiness.

## Requesting a start

Deploy the `20261223072839_resource_starts` migration with the console and
database package. Public admission stays closed in the shipped application
configuration. Neither a credential nor a preflight receipt opens it.

With admission enabled in an isolated test console, open **Projects** and
choose **Hardware** for the service. Save a verified size, reopen Hardware
and choose **Request start**. The request uses the saved production size.
Job services have separate task and customer hook choices. There is no
execution, deployment, task submission, lease or usage charge in this step.

- **Hardware reserved** holds capacity for this start. **Release reservation**
  returns the unissued hold. Refreshing, retrying an earlier request or losing
  contact with the node cannot create a second reservation.
- A wait shows the account or host constraint and an absolute deadline in
  local time. **Cancel request** withdraws it. The server retries waiting
  requests every five seconds while admission is open, including after a
  restart. The open dialog refreshes every 2.5 seconds. After 900 seconds a
  waiting request expires. A locked, expired request is skipped until the
  next pass so other owners can proceed. Request a fresh start to try again.
- **Additional capacity requested** means an eligible host wait has a
  [machine plan](provisioning-policy.md). The original deadline still
  applies. No new hardware is available until it independently passes
  enrollment, preflight and placement checks.
- Exhausted owners can inspect **View allowance**. A lost size entitlement
  requires a new eligible selection. If measurements are withdrawn while a
  start waits, the request is rejected. Restoring evidence requires a new
  start request. Existing data stays intact.

## Admission contract

`ResourceStarts` is the durable work list and reservation ledger. An owner
and request UUID identify one project, production environment, service,
workload and size. The current service definition has at most one outstanding
request per workload. No assignment message grants authority. Each attempt
locks the project lifecycle and current project, owner account, service,
request, [candidate nodes](private-node-placement.md#placement-and-accounting)
in stable order and monthly grant in PostgreSQL. The server checks
the current catalog and saved choice again on every retry. It verifies the
[signed preflight](node-enrollment.md) against the operator identity and
current challenge under the node lock, reads competing holds in a fresh
statement and checks database time again in the reservation write.

The shared account caps include steady and active CU, build and task/hook
concurrency, simultaneous scratch and persistent data. Build coordinators
use the current plan's build profile with P02, P03 and P05. Database backup
maintenance uses one independently approved `maintenance` profile with P02
and P03, positive CPU, memory and temporary storage and no customer CU.
At most one such operation can hold capacity per owner. Only server code
can request or release these additional holds.

Each approved [hardware report](service-hardware.md) used for a start needs
a `measurements` object. Pin `hostId` and `bundleDigest` to the independently
reviewed node, record a positive integer `samples` count and supply measured
nonnegative integers in `p99`. Use the following units and scope.

| Fields                                                              | Scope                                                             |
| ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `platformCpuMillicores`, `platformMemoryBytes`, `platformDiskBytes` | Shared node requirements across tested mixes                      |
| `cpuMillicores`, `memoryBytes`                                      | Sandbox costs above usable workload limits                        |
| `filesystemBytes`, `protectedBytes`                                 | Metadata and protected system, WAL and recovery space             |
| `imageBytes`                                                        | Additional staging overhead beyond the archive and unpacked image |

Apply 25% headroom rounded up and the greater applicable catalog floor.
Platform space is reserved once using the largest requirements for that
host and bundle. Free gets at most half of schedulable CPU and memory and
a quarter of persistent space including physical overhead. Without a pinned
image size, reserve both plan maxima for the OCI archive and expanded image.
The expanded copy also counts toward the 20 GB node cache ceiling.

Register existing commitments in `NodeOccupancy` independently of service
requests. Give the console read access only. An inventory entry covers
additional infrastructure CPU, memory and system space, cached image bytes,
or a separate retained volume with its owner and Free pool attribution.
Exclude active choices already represented by a reservation. Reconcile while
admission is closed or serialize changes with the owner and node locks and
verify the resulting totals fit. Preflight available bytes remain a separate
conservative bound. Retained data counts until confirmed reclamation.

Only `waiting` expires. A `reserved` row has never issued execution authority.
Retirement can release these unissued holds. A [bounded VM check](bounded-executions.md)
revalidates the reservation before handing it to the node. Its `recovery`
row holds capacity even while running, blocks disposable initialization
and keeps the owner's stop and inspect controls available until cleanup.
Neither lost heartbeats nor revocation establish termination.

Run `npm run test:console` at the root. With a disposable loopback
`AUTH_TEST_DATABASE_URL`, run `npm run test:capacity --workspace web` and
`npm run test:auth --workspace web` after building the database and SDK.
