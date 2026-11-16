# NMT PaaS: Security-First Services, Jobs, and Provisioning Plan

## 1. Objective and release standard

Extend nmt-paas into a platform for independently requested application,
database, and background-job services.

Security, resource isolation, durable execution, and recoverability
are foundational requirements.

A feature is complete only when:

- Its functional behavior works.
- Its authorization and isolation controls are implemented.
- Relevant negative and failure scenarios have been verified.
- Its credentials, data, and resource lifecycle are understood.
- Its operational recovery procedure is documented.

Security work is part of each delivery phase.

The first release includes the full vision in this document, including
optional services, NMT Jobs, provisioning, and the complete active
TypeScript server Effect migration. Delivery phases sequence the work
and its verification; they are not independently releasable product
milestones.

The first release exposes production only. Each project has one
production environment, and each code-backed service uses its
repository's default branch or a branch selected by the user.
Pushes to that deployed branch automatically trigger a new release,
subject to the user's aggregate quota.
Preview/staging creation and execution are deferred; their isolation
model below is retained for future support. The other first-release
requirements remain in scope.

This plan defines requirements. It does not claim that the current
implementation satisfies them or that future vulnerabilities are
impossible.

## 2. Project and service model

The user account owns one plan and one CU-hour pool. Every tier permits
unlimited projects, apps, and registered job services across that account;
creating metadata has no per-project charge or additional compute grant.
Running workloads reserve their independently selected hardware and share
account-wide compute, concurrency, storage, transfer, and creation-rate limits.

Each project supports these logical service definitions:

| Service type       | Quantity |
| ------------------ | -------: |
| Frontend app       |      0–1 |
| Backend/server app |      0–1 |
| Database instance  |      0–1 |
| Job services       |      0–N |

Each project has exactly one production environment. Future preview
support may add zero or more preview environments, subject to resource
and quota limits.
Staging is another name for a preview environment, not a separate
environment type.

Services are project-level definitions. Environments have independent
service instances, configuration, secrets, and data.

Environment-specific instances do not consume additional project
service slots. For example, one frontend service may have a production
instance and three independent preview instances while occupying one
frontend slot.

Creating a preview does not automatically provision every service.
Future previews start without copied production environment variables,
secrets, database contents, or running services. Sharing for cases such
as beta testing requires an explicit authorized exception; it is never
the default.

Every service is optional and created only on request.

Support:

- Empty projects.
- Frontend-only projects.
- Backend-only projects.
- Database-only projects.
- Jobs-only projects.
- Any supported combination.

Creating a project persists metadata without provisioning workloads.

Creating one service does not implicitly create another.

A project is an ownership, configuration, networking, and quota
container. It is not a deployed application or a physical machine.

A job service is an independently released task application containing
one or more tasks and schedules.

Registered job-service definitions consume metadata. Active executions
consume execution resources.

NMT's internal PostgreSQL and Redis are platform infrastructure.
A user-requested database is a separately managed project resource.

## 3. Supported trust model

### Management admission

Any user who successfully authenticates through WorkOS may create
free-tier projects and apps. Those actions do not require an operator
allowlist.

Authenticated users may immediately execute builds, apps, and jobs
within their free-tier limits, without separate operator approval.

Self-service execution of untrusted users' code is a first-release
requirement. Authentication establishes identity and resource ownership;
it does not make submitted code trusted. The untrusted-user isolation
and admission gates below must pass before opening that execution path.

### Private mode

Private mode supports operator-controlled projects and approved
workloads.

It can publicly host the operator's applications while keeping platform
administration private or tightly authenticated.

Treat dependencies, build scripts, incoming data, and application
output as potentially unsafe even in private mode.

### Untrusted-user mode

Arbitrary third-party code execution requires the untrusted-user
admission and isolation controls below.

Before enabling it:

- Separate management infrastructure from workload hosts.
- Require Linux workload hosts with verified hardware virtualization
  and usable KVM access.
- Validate the selected Kata/containerd/QEMU sandbox stack and its
  per-workload VM isolation before admission.
- Give each public build, deployed service runtime, and task attempt
  its own VM/microVM isolation boundary, with separate execution
  credentials and secret access.
- Verify isolation under adversarial workloads.
- Complete an independent security assessment.
- Establish abuse handling, patching, and incident-response procedures.

Shared-kernel containers must not be described as equivalent to
isolated virtual machines.

Until this gate passes, reject unsupported untrusted-workload admission.
Private single-machine mode alone does not satisfy the first-release
self-service execution requirement.

### Fundamental limitation

Code explicitly given a secret can disclose it.

Secret mounts, encryption, and log filtering reduce exposure.
They cannot make an untrusted recipient safe to receive a secret.

Builds and tasks receive only credentials their operation actually
requires.

## 4. Threat model and protected assets

Maintain a threat model covering:

- An unauthenticated external attacker.
- An authenticated user accessing another project.
- A compromised project credential.
- A malicious or compromised dependency/build.
- A compromised application container.
- A stolen worker credential.
- A compromised worker machine.
- A compromised administrator account.
- Network partitions, stale messages, and replayed commands.
- Lost hardware, stolen backups, and accidental deletion.

Protected assets include:

- Project data and database contents.
- Source repositories and private artifacts.
- Runtime, build, GitHub, and registry credentials.
- Encryption keys and worker identities.
- NMT's internal database and Redis.
- Docker/node-manager privileges.
- MAAS and machine power-management credentials.
- Backup contents and recovery keys.
- Audit records.
- Hardware capacity and infrastructure budgets.

For each trust boundary, record:

- Allowed callers.
- Allowed operations.
- Authentication and authorization.
- Data exchanged.
- Credential scope and lifetime.
- Failure behavior.
- Verification evidence.

## 5. Mandatory security invariants

The following must hold throughout the implementation:

1. Every operation is authorized against its actual resource.
2. Project IDs supplied by callers do not establish ownership.
3. Sharing a project does not automatically share every secret.
4. Workloads cannot access platform administrative credentials.
5. Workloads cannot access the Docker socket or MAAS management API.
6. Project isolation is enforced outside application cooperation.
7. Build credentials and runtime credentials have separate lifecycles.
8. Secret values do not enter ordinary API responses or diagnostic logs.
9. Resource capacity is reserved before execution.
10. An unreachable worker is not assumed to have stopped.
11. Destructive operations target verified immutable resource identities.
12. Database storage survives ordinary container replacement.
13. Restores and retries do not silently resurrect revoked authority.
14. New nodes are authenticated before advertising usable capacity.
15. Unsupported isolation or enforcement capabilities cause admission
    to fail safely.

Mandatory isolation controls cannot be bypassed through user-provided
Docker options or arbitrary configuration flags.

## 6. Strict Effect policy

Every NMT-owned TypeScript server-side implementation must use `effect`.
This policy governs the platform and first-party SDK implementation.
Customer app and task implementations may use ordinary TypeScript or
JavaScript; customers are not required to use Effect or follow NMT's
internal coding standards.

This includes:

- Project and service workflows.
- Next.js server handlers.
- Authorization and policy enforcement.
- Secrets and credential management.
- Database-instance management.
- Capacity allocation and scheduling.
- Worker agents and task runners.
- MAAS and future provisioning adapters.
- Database, Redis, HTTP, filesystem, and process integrations.
- Notifications, logs, finalization, and recovery.
- Server-side SDK and CLI implementation.

Implementation rules:

- Workflows and side effects expose typed Effect programs.
- Dependencies use Effect services and layers.
- External contracts and persisted checkpoints use Effect Schema.
- Expected failures use typed errors.
- Connections, processes, streams, and subscriptions have scoped cleanup.
- Cancellation, deadlines, retries, and supervision are explicit.
- Third-party Promise/callback APIs live inside narrow Effect adapters.
- Runtime execution occurs at process or framework entry points.
- Detached promises are not a background execution mechanism.

Pure types and deterministic calculations can remain ordinary
TypeScript. Browser components remain ordinary React/TypeScript.

Preserve the Go node manager through versioned contracts.

Before implementation:

- Load the effect-ts skill and read its complete guidance.
- Read the installed `node_modules/effect/AGENTS.md` completely.
- Pin compatible Effect/platform packages.
- Follow the pinned major version consistently.

Effect does not replace authorization, encryption, sandboxing,
parameterized SQL, or network enforcement.

Complete migration of active NMT-owned TypeScript server workflows before
claiming project-wide compliance.

## 7. Identity, authorization, and administrative access

Reuse WorkOS authentication and existing NMT ownership foundations.

Define separate identities for:

- Human users.
- Platform administrators.
- Application/service clients.
- Worker agents.
- Runtime executions.
- Provisioning adapters.

### Human access

Require:

- Authenticated sessions for management operations.
- MFA for platform administration.
- Step-up authentication for sensitive administrative actions.
- Secure, HttpOnly, host-scoped cookies.
- Explicit session expiration and revocation.
- CSRF/origin protection for cookie-authenticated mutations.
- Restrictive CORS configuration.

Keep management interfaces on a separate site from untrusted hosted
content where possible.

Never share parent-domain administrative cookies with hosted apps.

### Resource authorization

Authorize every:

- Project/service read and mutation.
- Deployment and release operation.
- Job submission, inspection, and cancellation.
- Log, checkpoint, payload, and result read.
- Secret access.
- Database credential operation.
- Backup download and restore.
- Retirement and recovery operation.

Recheck authorization in durable background operations.

Enforce project-scoped data access and database relationships.
Use database-level isolation controls where appropriate as additional
protection.

Prevent pooled database connections or caches from retaining another
request's authorization context.

### Service credentials

Use scoped, revocable credentials with:

- Project/environment/service restrictions.
- Explicit operation permissions.
- Expiration where appropriate.
- Rotation and last-use metadata.

Store API-token verification material using an appropriate one-way
verification mechanism.

Keep recoverable external credentials encrypted.

## 8. Privileged management interfaces

The public provider interface must not expose arbitrary Docker,
shell, filesystem, or MAAS operations.

Introduce a restricted node-manager contract for approved operations:

- Start an authorized execution.
- Inspect an owned execution.
- Stop an owned execution.
- Retrieve bounded owned logs.
- Inspect approved host capabilities.
- Perform an authorized maintenance operation.

Commands must carry verified operation and ownership identities.

Node-manager access must use private connectivity and authenticated,
scoped machine identities.

Prefer mutually authenticated transport between platform processes
and worker nodes.

Runtime tasks receive only a restricted execution credential for
operations such as checkpointing, result submission, and bounded
log delivery.

They do not receive worker-agent or administrator authority.

Replace broad shared host credentials where necessary during migration.

## 9. Secret and encryption design

Implement a dedicated Effect secrets module.

Separate:

- Public frontend configuration.
- Frontend server-side secrets.
- Backend runtime secrets.
- Job-service runtime secrets.
- Build-time credentials.
- Platform administrative credentials.

### Storage and scope

Secrets have:

- Project/service/environment ownership.
- Version.
- Authorized consumers.
- Encryption-key version.
- Creation, rotation, and revocation metadata.

Use authenticated encryption through vetted libraries.

Bind encrypted values to their intended context to prevent moving
ciphertext between unrelated secret records.

Keep root encryption keys outside the database and its ordinary backups.

Support versioned key rotation and a tested recovery procedure.

### Delivery

Deliver secrets only to an authorized operation.

Prefer restricted files or scoped secret-delivery mechanisms where
supported.

Do not place secret values in:

- URLs or query strings.
- Command-line arguments.
- Task payloads.
- Image labels.
- Deployment metadata.
- Source archives.
- Crash dumps or ordinary traces.

Keep secret-read responses minimal and audited.

### Frontend protection

Public values must be explicitly classified.

A frontend build must not receive all project secrets.

Variable names or framework conventions alone must not authorize
publishing a secret into browser artifacts.

### Rotation and compromise

Provide procedures to:

- Revoke a credential.
- Issue a replacement.
- Identify affected consumers.
- Restart/release consumers where required.
- Remove exposed artifacts or logs under controlled retention rules.

Log filtering is defense in depth. It cannot guarantee detection of
encoded or deliberately transformed secrets.

## 10. Build and image security

Treat repository code and build scripts as executable workloads.

### Build isolation

Builds must:

- Run without the host Docker socket.
- Receive no arbitrary host mounts.
- Have bounded CPU, memory, processes, storage, and duration.
- Have controlled network access.
- Use separate credentials from production runtimes.

Only the privileged platform controller can request permitted build
operations from the isolated build infrastructure.

### Build credentials

Use temporary build-secret or SSH-secret mechanisms.

Do not persist credentials through ordinary Dockerfile ARG/ENV values,
committed builder filesystems, or copied `.env` files.

Removing a secret in a later layer does not establish that earlier
layers or caches are clean.

Repository-fetch credentials should be scoped to the authorized
repository and separated from subsequent build execution.

Registry publishing credentials remain outside repository-controlled
build steps.

### Artifacts and caches

- Use immutable image identities for releases.
- Restrict registry access by project/service.
- Partition caches and workspaces by trust scope.
- Validate archive extraction, paths, and symlinks.
- Scan dependencies and images.
- Record source commit and build provenance.
- Verify authorized image publication before deployment.

Inspect real image layers and caches during validation.

Existing NMT builder behavior must not be assumed safe solely because
temporary files are removed before image commit.

## 11. Runtime isolation and resource enforcement

Use a hardened runtime configuration appropriate to the supported mode.

Require:

- Non-root execution where supported.
- Minimal Linux capabilities.
- No privileged workload containers.
- No host PID/network namespaces.
- No workload access to management sockets.
- Seccomp and applicable mandatory-access-control policies.
- Restricted writable paths.
- Quota-backed temporary storage.
- CPU, memory, process, file-descriptor, and duration limits.
- Bounded logs and output.
- Verified cleanup before resource reuse.

Workloads cannot override these controls through custom labels,
mounts, device requests, or runtime options.

A worker advertises a capability only after preflight verifies that
the runtime can enforce it.

Persistent volumes and reused worker storage require verified
ownership and sanitization procedures before reassignment.

Do not claim that resource quotas alone provide confidentiality
or prevent container escape.

## 12. Network, ingress, and outbound-request security

Separate:

- Public application ingress.
- Public authenticated provider endpoints.
- Management-plane traffic.
- Project workload traffic.
- MAAS/BMC provisioning traffic.

### Project networking

Provide project/environment isolation.

Allow service connections through explicit bindings.

Block workloads from directly reaching:

- NMT's internal database and Redis.
- Docker/node-manager administration.
- MAAS and power-management interfaces.
- Other projects.
- Host administration.
- Cloud metadata endpoints.

Permit only the narrowly scoped task-runtime gateway operations
needed by an execution.

Enforce workload egress through infrastructure controls.
Application-level HTTP validation alone does not control arbitrary
code opening network connections.

Implement and verify IPv4 and IPv6 policy.

### Outbound platform requests

Protect repository fetching, webhook delivery, health checks, and
other URL-based operations against SSRF.

Validate destinations, protocols, resolved addresses, and redirects.
Address DNS rebinding and alternate address representations.

Authorized project-private connections are explicit policy entries,
not a blanket exemption for private networks.

### Ingress

- Require HTTPS for management and provider traffic.
- Verify domain ownership and uniqueness.
- Protect reserved management domains.
- Generate routing configuration from validated service records.
- Reject arbitrary user-supplied routing labels.
- Trust forwarded headers only from configured proxies.
- Use configured canonical management origins.
- Apply browser security headers and safe output rendering.

Render workload logs as untrusted text, never executable HTML.

## 13. Service creation and independent lifecycle

### Create project

Collect project metadata and access settings.

Do not require GitHub access or provision workloads.

### Add service

Collect only fields relevant to its type.

For frontend/backend:

- Source/build settings.
- Runtime settings.
- Resources.
- Domains/endpoints.
- Authorized secrets and connections.

For database:

- Engine/version.
- CPU/RAM/storage.
- Backup policy.
- Access configuration.

For job service:

- Source or approved image.
- Task definitions.
- Resource and retry defaults.
- Schedules.
- Queue limits.
- Secrets and connections.

Persist durable intent before external operations.

Enforce frontend, backend, and database singleton slots transactionally.

Each service deploys, updates, suspends, and retires independently.

A failed service operation preserves independent successful services.

Dependencies and readiness requirements are explicit.

Project retirement coordinates children without silently deleting
retained database data.

### Production release flow

Pushes to a service's deployed branch automatically request a new
production release within the owner's allowance. UI and CLI release
requests use the same release workflow.

Use one publish/apply flow, with compatibility warnings and notifications
rather than a separate user-facing publish-then-activate procedure.
Interactive UI and CLI requests must support warning presentation and
explicit force-apply behavior. Force apply permits the new release
despite compatibility warnings while older affected job versions remain
held until explicitly resumed.

Automatic branch releases follow the same policy without waiting for an
interactive acknowledgment. Show their warnings in the dashboard and
send the required email notifications.

Force apply remains subject to authorization, quota, isolation, and
other mandatory platform controls.

Consolidate pending release requests to the newest commit while
preserving trigger history. Avoid automatically killing an active build,
and prevent an older build result from replacing a newer production
release.

A release that fails before changing production leaves the previous
serving version and compatibility state intact. Once a deployment may
have changed production state, retain its fresh compatibility hold
through rollback until the user reviews it.

## 14. Database service security and durability

Initially support a separately provisioned PostgreSQL instance.
Use [Neon's pricing](https://neon.com/pricing) and compute-size ladder as the PG
hardware reference. The [PostgreSQL and Linux requirements](./platform-postgresql-and-linux.md)
define the exact NMT mapping and acceptance gates. Each resource selects its
own hardware; PG shares the owner's CU-hour allowance with FE/BE/builds/tasks.

Require:

- Pinned supported engine versions.
- Dedicated credentials.
- Least-privilege consumer roles.
- Protected administrative credentials.
- Private access by default.
- Explicit TLS/restricted access for external connections.
- Persistent-volume identity.
- Resource and storage accounting.
- Database-aware backups.
- Verified restore procedures.

A database-only project must have an explicitly configured secure
connection method.

Support private project connections and an explicitly enabled public
TLS endpoint with an IP allowlist for outside clients. Public database
access stays disabled until configured. Keep platform administration
credentials protected from ordinary database consumers.

Do not expose SQL through generic unauthenticated routing.

Keep database volumes separate from ephemeral task scratch space.

Ordinary container replacement must preserve the intended data.

Backups, exports, and connection information require authorization
against their owning project/database.

Keep backup storage private and encrypted with separately protected
recovery material.

Restores and engine upgrades are controlled durable operations.

Do not automatically start a replacement database writer on another
host without a safe storage/failover procedure.

Database deletion requires explicit owner action or a separately
published retention/inactivity policy with advance warning. Compute
allowance exhaustion alone does not start a deletion countdown.
Logs, backups, and artifacts follow their own published retention
windows, with database-data deletion clearly distinguished from routine
retention of those records.

## 15. Shared capacity and abuse prevention

Each WorkOS user has an aggregate compute allowance across all owned
projects and their production and future preview environments. Account
for application, database, build, and task compute across that owner.
Measure compute usage in CU-hours: allocated compute size in NMT
compute units multiplied by running time in hours. A versioned profile
catalog publishes CPU/RAM allocations together with their CU weights.
Use one common weight: the larger of allocated vCPU and workload RAM divided
by 4 GB. Attribute usage to each resource/project within the same owner ledger;
creating a project or resource never issues another included allowance.

Running but idle instances consume compute allowance. Stopped instances
and durable waits that have released their runtime resources do not
consume compute-runtime allowance.

Projects and services share the owner's allowance; creating
more projects or previews does not multiply it. Retained storage and
network usage have separate quotas rather than being converted into
compute allowance.

### Instance profiles and allowance periods

Each frontend, backend, database, and task instance independently selects its
CPU, workload RAM, and writable storage allocation. Give each runtime its own
isolated sandbox and data/scratch identity. Sharing the CU-hour budget does not
share a runtime or resize other resources when one profile changes.

Free FE/BE/task instances retain **0.5 vCPU, 256 MB RAM, and 256 MB data/scratch**,
weighted at 0.5 CU. PostgreSQL follows Neon's size/RAM ladder instead: **0.25 CU,
0.25 vCPU of NMT workload quota, 1 GB RAM, and 1 GB usable data** by default.
Free PG supports fixed/autoscaling sizes up to 2 CU / 8 GB RAM; Starter supports
up to 16 CU / 64 GB RAM; Pro supports fixed sizes up to 56 CU / 224 GB RAM and
autoscaling up to 16 CU. Paid data-volume choices are independently selected
within the owner's aggregate storage cap.

A job-service definition alone reserves no execution hardware; its selected
profile applies to each running task attempt. Free/paid monthly CU-hours and
concurrency are separate limits from per-instance hardware. All workload types,
including PG and build execution, consume the one shared owner allowance.

RAM and storage describe workload RAM and writable customer data. Reserve
VM/platform overhead and PostgreSQL system/WAL storage separately in physical
capacity. The former 256-MB PG target is replaced by the Neon-based PG profile.
Validate the 1-GB minimum and every larger offered profile on the actual runtime
before advertising support.

Builds use separate, short-lived profiles configured per tier instead
of inheriting the deployed instance's 256 MB RAM limit. Their allocated
compute consumes the owner's shared CU-hour allowance and requires
normal capacity reservation.

Versioned plan configuration defines monthly CU-hours, aggregate
storage/network limits, and concurrency limits. Require explicit,
validated limits before public admission, with the specified free
per-instance profile as the starting profile.

The initial catalog is now selected in
[`config/platform-defaults.v1.json`](./config/platform-defaults.v1.json),
with the human-readable tables in
[`platform-runtime-and-limits.md`](./platform-runtime-and-limits.md).
It assigns 200 shared monthly CU-hours to Free, 2,000 to Starter, and 8,000 to
Pro. The catalog also fixes paid/build profiles, aggregate storage and
transfer limits, concurrency, queues, deadlines, grace periods, and
retention defaults.

Included free CU-hours reset at the start of each calendar month in UTC.
Unused included allowance does not carry forward. Expose the exact next
reset time in the dashboard and API.

Consume included allowance before purchased CU-hours. By default,
unused purchased CU-hours also do not carry into the next allowance
period. Support enabling purchased-allowance carry-forward through
configuration. The purchase must expose its applicable expiration and
carry-forward policy.

Record each purchase's expiration and carry-forward terms. Subsequent
configuration changes apply to future purchases and do not rewrite
existing purchased entitlements.

Paid tiers are monthly subscriptions unlocking larger resource profiles
and included allowances. One-time CU-hour extensions are available
separately; plan entitlements and purchased compute extensions remain
distinct.

Paid subscriptions follow the calendar-month UTC cycle. Starts and
upgrades take effect immediately, with charges and additional included
CU-hours prorated for the remaining period. Preserve consumed usage
through plan changes. Downgrades and cancellations take effect in the
next period.

When paid eligibility ends or a plan change makes an instance profile
unsupported, pause that instance while preserving its data. The owner
may select a compatible profile or renew. Do not automatically shrink
workloads or truncate storage to fit the new plan.

The selected India/INR collection provider is Razorpay. Restricted plan
changes use separate prorated Orders and newly authorized replacement
renewal subscriptions; NMT remains authoritative for UTC periods and
allowances. Previously verified paid auto-renewals have a 48-hour
renewal-only grace window with provisional included allowance and the
same consumed-usage ledger. Initial purchases, upgrades, and compute
extensions still require verified capture; the complete flow is in the
[selected baseline](./platform-runtime-and-limits.md#6-concrete-indiainr-payment-flow).

### Usage quota exhaustion

When the owner's usage quota is exhausted, return a clear
`usage quota exhausted` error with an upgrade option. Quota exhaustion
affects the owner's existing workloads as well as new work: deployments,
frontend/backend services, databases, and tasks must be paused or queued
until the next quota reset or a purchased quota extension restores the
required allowance.

Login, usage inspection, billing/upgrades, and authorized stop/delete
actions remain available after compute quota exhaustion. Workload
traffic and compute-consuming operations return the quota-exhausted
error.

Gracefully stop frontend/backend and database compute while preserving
database volumes, backups, release history, and already accepted queued
work. Database connections close during suspension. Data-retention
limits are a separate policy and must be defined before release.

Reject new task submissions at zero compute allowance without accepting
a run. Already accepted runs remain durably queued, and callers may
retry rejected submissions after allowance is restored using their
idempotency key.

Give active tasks a bounded graceful-cancellation window. Subsequent
attempts follow checkpoint and declared retry-safety rules; work that
cannot safely restart requires review before another attempt.

Quota restoration permits eligible work to resume while preserving
independent compatibility holds, authorization, and resource-admission
requirements. Buying quota or reaching a reset does not acknowledge
backend/API compatibility on the user's behalf.

Automatically reconcile resources that were intended to run when quota
becomes available. Follow declared dependency readiness, leaving
manually stopped or retired services untouched. Expired runs and
compatibility-held versions remain blocked.

During quota suspension, record missed schedule occurrences as skipped
and resume at the next future occurrence without a catch-up burst.
Previously accepted runs remain tracked under their existing holds and
deadline rules.

Absolute run deadlines continue during quota suspension and
compatibility holds. Mark expired runs accordingly and prevent them
from launching after a reset, purchase, or compatibility acknowledgment.

Storage quota exhaustion affects the corresponding storage activity or
database, including suspending that database when necessary to enforce
its limit safely. Network quota exhaustion blocks metered customer
traffic. Preserve data and keep unrelated resources available;
account-wide compute suspension applies to exhausted CU-hours.

Plan configuration must publish the applicable retention/inactivity
windows, numerical allowances, and suspension grace periods before
public admission. Retention that deletes database data requires the
advance-warning policy described above.

### Capacity and enforcement

Maintain one authoritative resource ledger for:

- Platform infrastructure.
- Frontend/backend runtimes.
- Database runtimes and retained storage.
- Builds.
- Active job executions.
- Maintenance.
- Retained artifacts and backups.

Represent:

- CPU in integer millicores.
- Memory/storage in explicit byte units.
- Execution and queue deadlines.

Default to no CPU or memory overcommit.

Reserve declared resources before execution.
Account for quarantined reservations and deployment overlap.

Enforce:

- Owner/project/service quotas.
- API request limits.
- Queue length and queued-byte limits.
- Job submission and schedule limits.
- Child-job fan-out limits.
- Log/artifact limits.
- Provisioning concurrency and maximum nodes.
- Configured infrastructure spending limits.

When capacity is unavailable:

- Queue within limits.
- Provision within approved policy.
- Return a clear rejection.

Distinguish temporary capacity exhaustion, rate limits, unsupported
resource profiles, and uncertain acceptance.

Hardware specifications do not establish requests-per-second capacity.

## 16. Durable job execution

Implement the NMT Jobs features specified in this document.
Trigger.dev is a product reference, not a feature-parity requirement;
features absent from this document are outside the agreed scope.

The required Jobs features are:

- Versioned task definitions and immutable releases.
- SDK implemented using Effect internally, with customer-facing APIs
  usable from ordinary TypeScript/JavaScript.
- Authenticated submission/status/cancellation.
- Resource profiles.
- At least 30 days of accepted-submission idempotency.
- Explicit retry-safety policies.
- Configurable retries.
- Minute-resolution schedules.
- Durable checkpoint-based waits.
- Cancellation and deadlines.
- Recoverable failure/cancellation finalization.
- Logs, metrics, notifications, and recovery.
- Multiple workers and provider replicas.
- Isolated local development.

Jobs are authored as TypeScript/JavaScript task modules registered
through the NMT SDK and packaged into immutable job releases.
A job service contains named task definitions, and callers submit runs
against a released definition.

The approved [developer setup and discovery contract](./jobs-task-setup.md)
requires only an exported task module, a configured Jobs service, and a trigger
call. Discover exported SDK task definitions recursively under the selected
service root's `tasks/` directory during the isolated release build. Developers
do not maintain task lists, manifests, registration files, or additional task
configuration files. Exclude other monorepo services, dependencies, generated
output, and ordinary helper exports; duplicate task IDs fail the release build.

Customer task code does not have to use Effect or NMT's internal code
style. The SDK registration and execution contract must accommodate
ordinary TypeScript/JavaScript implementations.

Users may update their task implementations and publish new releases
at any time. Publishing creates a new immutable release; previously
published code is not edited in place.

Each accepted run remains pinned to its job release across queueing,
retries, and durable waits. A newer release does not silently move that
run to new code.

For each new job release, place subsequent executions using the older
job version on compatibility hold and email the user that a review is
required. A linked NMT-managed backend/API release also places affected
job versions on hold, even when no new job code is released. Identify
affected job services through explicit service dependencies.

A compatibility hold prevents queued starts, retry attempts, and
checkpoint resumptions. Already-running attempts continue; the user
may cancel them separately. The hold cannot protect an in-flight API
call from a backend change. This behavior describes compatibility holds;
quota suspension and cancellation have independent enforcement rules.

The user checks compatibility with the backend/API that those tasks
call and explicitly resumes the older version's work. Pinning code
alone does not preserve compatibility with a changed backend/API.

A compatibility acknowledgment applies to one job release in one
environment against its current dependency versions. Its eligible held
runs may resume, subject to other admission requirements. A subsequent
backend release creates a fresh hold; an earlier email or acknowledgment
cannot clear that new hold.

Job releases use the single publish/apply flow above. After a new
release successfully deploys, new submissions without an explicit
version and future schedule occurrences use that release. Already
accepted runs keep their original release and its applicable holds.

For APIs outside NMT, owners explicitly flag compatibility changes and
place affected job versions on hold through a manual hold/resume action.
Automatic detection of external API deployments is outside the
first-release scope.

Use PostgreSQL as authoritative state.
Use BullMQ behind a private delivery adapter.

Persist state and outbox intent together.
Reconcile accepted work independently of transport notifications.

Transport messages carry identifiers, not execution authority.

Scope idempotency by project/environment and validate the accepted
request fingerprint.

Waiting for capacity does not consume a failed attempt.

Disable automatic retries unless the task explicitly declares retry
safety and configures a bounded retry policy. Failed or interrupted work
follows that declared policy and keeps its original job release.

A durable wait saves a checkpoint and releases resources after
confirmed termination. An in-memory Effect sleep is not durable.

Durable waits require an explicit serializable checkpoint. On resume,
restart the handler with that checkpoint available so checkpoint-aware
logic can continue. The SDK does not preserve an arbitrary JavaScript
call stack or make external side effects exactly-once.

Failure/cancellation finalization includes NMT's mandatory cleanup and
optional customer-defined failure and cancellation hooks registered
through the SDK. Platform cleanup is independent of whether customer
hooks succeed.

Customer hooks use the owner's compute allowance, stay pinned to the
original job release, and wait when quota or compatibility holds prevent
execution. Track their bounded executions separately from NMT's
mandatory cleanup, which runs independently of customer-hook eligibility.

Use execution generations to reject stale commands and writes.

Heartbeat loss does not prove execution termination.

When an old runtime cannot be conclusively stopped or fenced:

- Mark recovery required.
- Quarantine its reservation.
- Prevent unsafe automatic replacement.
- Notify the operator.

Do not promise exactly-once external side effects.

Payloads, results, checkpoints, and finalizer inputs receive the same
authorization and data-protection treatment as other sensitive data.

## 17. Provisioner and MAAS security

Separate:

1. Service reconciliation.
2. Capacity allocation.
3. Machine provisioning.

Implement Effect-based existing-host and MAAS adapters.

Provisioning operations are durable, idempotent, and ownership-scoped.

Automatic machine provisioning is disabled until an operator enables
it for an approved pool with explicit node and spending limits.
Ordinary workload requests can cause provisioning only through that
policy. Without an enabled policy, use existing capacity, bounded
waiting, or a clear capacity error.

### Node enrollment

- Require approved infrastructure ownership.
- Use short-lived, single-use bootstrap credentials.
- Issue scoped node identities.
- Verify runtime, networking, storage, and health.
- Verify hardware virtualization and usable KVM access before admitting
  a host to the public untrusted-workload pool.
- Support credential rotation and revocation.
- Reject unauthenticated capacity advertisements.

### MAAS integration

- Keep MAAS and BMC interfaces on management networks.
- Keep MAAS/power credentials out of workloads and build environments.
- Restrict allocation to approved resource pools.
- Pin and verify compatible component versions.
- Generate bootstrap configuration from validated templates.
- Avoid long-lived credentials in cloud-init or provisioning logs.
- Reconcile ambiguous allocation/deployment responses before retrying.

A MAAS-deployed machine becomes eligible only after authenticated
worker enrollment and preflight.

### Drain and release

Before releasing or reimaging infrastructure:

- Verify immutable machine identity and ownership.
- Drain workloads.
- Establish execution termination.
- Protect or migrate persistent data.
- Revoke node credentials.
- Apply verified storage sanitization where required.
- Record cleanup/release evidence.

Keep controllers and internal databases outside automatically
reclaimable worker pools.

Initially use dedicated ephemeral workers for automatic MAAS retirement.

## 18. Persistence and implementation modules

Reuse NMT's existing foundations through restricted interfaces:

- WorkOS identity.
- PostgreSQL/Drizzle persistence.
- Redis/BullMQ delivery.
- Go node manager.
- GitHub and image publication.
- Traefik and optional tunnel.

Introduce clear modules for:

- Project/service authorization.
- Secrets and credential delivery.
- Service lifecycle.
- Capacity and reservations.
- Job execution and scheduling.
- Node/runtime interaction.
- Provisioning.
- Audit and notifications.

Persist:

- Services and typed configurations.
- Source/build configuration.
- Releases and image identities.
- Connections and secret bindings.
- Service operations.
- Database/volume/backup identities.
- Nodes and resource reservations.
- Jobs, attempts, checkpoints, and schedules.
- Finalization work.
- Provisioning operations.
- Security audit events.

Initialize project/service data fresh. Existing projects are disposable
test data; legacy project IDs and history do not need compatibility
mappings or backfills.

## 19. Audit, updates, and incident response

Audit:

- Authentication and authorization failures.
- Credential creation, use, rotation, and revocation.
- Secret access.
- Deployment and release changes.
- Runtime and provisioning commands.
- Database backup/restore and destructive operations.
- Changes to security, quota, and network policy.

Record identities and outcomes without recording secret values.

Restrict audit access and export important records off-host.
Do not describe same-host logs as immune to host compromise.

Maintain:

- Dependency/image vulnerability review.
- Host/runtime/MAAS patching procedures.
- Credential-compromise procedures.
- Node quarantine procedures.
- Artifact and log exposure handling.
- Encrypted backup and recovery procedures.

Following a control-plane restore:

- Pause new execution.
- Reconcile existing runtimes and infrastructure.
- Invalidate stale launch authority as necessary.
- Reconcile revoked credentials.
- Resume only after ownership and state are consistent.

## 20. Infrastructure modes

### Private single-machine mode

Can host:

- NMT management.
- Internal PostgreSQL and Redis.
- Jobs/service control processes.
- Node manager and worker agent.
- Ingress.
- Requested services and job executions.

Requirements:

- Supported Linux host.
- Enforced management/workload network separation.
- Restricted privileged interfaces.
- Explicit platform/safety resource reservations.
- Protected encryption keys.
- Off-machine encrypted backups.
- Private or strongly authenticated administration.

For the illustrative i5/16 GB/1 TB machine, determine the advertised
workload pool after accounting for every resident service.

Adding a database or MAAS controller reduces available job capacity.

Single-machine mode accepts a shared physical failure domain and
does not establish strong isolation from host compromise.

This mode supports private, operator-controlled use. The public
self-service free tier must satisfy the untrusted-user requirements
through a supported split installation.

### Split installation

Support independent:

- Control-plane hosts.
- Build workers.
- Runtime/job workers.
- Persistent database hosts.
- Internal database/Redis infrastructure.
- Registry and private object storage.
- Management and project networking.
- Ingress and monitoring.
- MAAS infrastructure.

Use this separation before accepting workloads requiring a stronger
trust boundary.

Adding eligible nodes increases available capacity through the same
interfaces.

Moving persistent data remains a controlled operation.

## 21. Fresh initialization from current NMT

The current architecture includes privileged Docker access and shared
networking. Review and narrow these capabilities before expanding
workload admission.

Reuse the existing codebase foundations while starting the extended
project/service model with fresh data. The current projects are test
projects and need not be retained. Deleting those test projects and
their dependent state is authorized when needed for initialization;
no legacy project classification, preservation, or backfill is required.

Initialization requirements:

1. Inventory privileged interfaces, credentials, networks, and workloads.
2. Establish restricted node-manager operations.
3. Separate management and project networking.
4. Correct build/runtime secret handling.
5. Introduce service-scoped authorization and secret bindings.
6. Add shared resource accounting.
7. Introduce Services and standalone project creation.
8. Remove disposable test-project data from the verified NMT target
   when initializing the new schema; no legacy ID/history bridge.
9. Add independent frontend/backend/database/job services.
10. Complete active TypeScript server Effect migration.

Inventory the test projects and their dependent queue, runtime, secret,
artifact, log, and recovery state before removing records. Stop or
fence old producers/workers and remove stale test-work references so
they cannot act on newly initialized resources. Restrict cleanup to
identified NMT test resources; a blanket host-wide Docker reset is
outside this cleanup scope.

New services receive fresh authorized secret bindings rather than
inheriting old test-project secrets. Confirm the database/environment
target before any destructive reset. No deletion is required merely
to finalize this plan.

## 22. Delivery phases and security gates

### Phase 0: Threat model and security foundations

Deliver:

- Supported trust modes.
- Protected-asset and trust-boundary inventory.
- Authorization model.
- Secrets/key-management design.
- Restricted privileged-operation contracts.
- Effect implementation conventions.
- Fresh-initialization and test-cleanup inventory.

Gate:

- Every privileged action has an identified authorized caller.
- Every secret has defined consumers and lifecycle.
- Untrusted-workload admission remains disabled until supported.

### Phase 1: Identity, secrets, and persistence

Deliver:

- Scoped credentials and sessions.
- Project/service authorization.
- Secrets module.
- Durable operations and resource-ledger foundation.
- Audit records.

Gate:

- Cross-project access attempts fail.
- Revoked credentials stop authorizing new operations.
- Secrets do not appear in ordinary responses/errors/logs.
- Connection/cache reuse does not leak authorization context.

### Phase 2: Restricted runtime and build execution

Deliver:

- Restricted node-manager interface.
- Hardened workload execution.
- Isolated builds.
- Temporary build-secret handling.
- Enforced resource limits.
- Management-network separation.

Gate:

- Workloads cannot access Docker, MAAS, host administration,
  internal databases, or unauthorized projects.
- Images/caches do not retain test credentials.
- Resource-limit violations remain contained.
- User configuration cannot enable privileged execution.

### Phase 3: Optional project services

Deliver:

- Empty projects.
- Independent frontend/backend services.
- Production-only deployments using the default or user-selected branch.
- Automatic re-release on pushes to the deployed branch, within quota.
- Service-scoped source/configuration/secrets.
- Verified ingress/domain lifecycle.

Gate:

- Every supported service combination remains optional.
- Singleton creation is safe under concurrent requests.
- Hosted content cannot obtain administrative sessions.
- Changes to one service preserve sibling isolation.

### Phase 4: Database services

Deliver:

- PostgreSQL provisioning.
- Persistent volumes and credentials.
- Authorized connections.
- Backup/restore and maintenance.

Gate:

- Database-only projects have secure usable access.
- Other projects cannot connect or retrieve backups.
- Container replacement preserves data.
- Restore and retirement preserve ownership and retention policy.

### Phase 5: NMT Jobs

Deliver:

- Task releases, SDK, runs, retries, schedules, waits, and cancellation.
- Durable acceptance, finalization, and recovery.
- Execution-scoped credentials.
- Queue and fan-out limits.

Gate:

- Duplicate messages do not grant duplicate authority.
- Stale workers cannot commit current results.
- Lost heartbeats cannot authorize unsafe replacement.
- Payload/checkpoint/log access remains project-scoped.
- Failed and cancelled tasks release resources safely.

### Phase 6: Multiple workers and MAAS

Deliver:

- Authenticated enrollment.
- Cross-node private networking.
- Existing-host and MAAS provisioning.
- Drain/release and provisioning recovery.

Gate:

- Duplicate provisioning requests converge.
- Rogue or revoked nodes cannot enroll or claim work.
- Failed bootstrap leaves no unrestricted credentials.
- Persistent/control nodes cannot be reclaimed as ephemeral workers.
- Reassigned storage does not disclose a prior project's data.

### Phase 7: Release and operational readiness

Deliver:

- Completed active TypeScript server Effect migration.
- Security and compatibility evidence.
- Backup, recovery, patching, and incident procedures.
- Capacity monitoring and notifications.
- First representative consumer onboarding.

Gate:

- Mandatory controls have passing evidence.
- Security findings have documented disposition.
- No unresolved issue defeats the supported isolation model.
- First-release self-service admission passes its untrusted-user
  sandbox and independent-assessment requirements.

## 23. Required adversarial and failure scenarios

Verify at minimum:

- Project A requests Project B's service, logs, secrets, jobs, or backup.
- A user changes resource IDs or ownership fields in a request.
- A revoked key attempts submission, inspection, or cancellation.
- A malicious log line attempts script execution in the console.
- A repository/build attempts to read host files or Docker credentials.
- A build attempts to persist injected test secrets into image layers.
- A workload attempts to reach management or metadata endpoints.
- URL validation is challenged through redirects and DNS changes.
- A task exhausts memory, processes, scratch storage, or log capacity.
- A stale assignment arrives after cancellation or ownership change.
- A worker continues running during a network partition.
- A forged runtime result targets another execution.
- A restore references another project's backup or volume.
- MAAS acknowledges allocation but the response is lost.
- A worker is drained while jobs or persistent services remain.
- A control-plane restore contains stale jobs or credential state.
- Fresh initialization leaves stale test messages, runtimes, or secret
  references capable of acting on newly created services.

Use isolated environments and designated test infrastructure.

Run applicable formatting, lint, TypeScript, build, queue-compatibility,
Go, runtime, and security checks.

Security evidence must distinguish simulated adapters from real Docker,
network, database, registry, and MAAS behavior.

## 24. Definition of done

The first release is ready when:

- Any successfully authenticated WorkOS user can execute supported
  workloads within their aggregate free-tier allowance, with the
  required untrusted-user isolation and admission gates satisfied.
- Optional project services work independently.
- First-release project environments and deployments are production-only.
- Pushes to deployed branches request automatic releases through the
  same quota-enforced release workflow as UI and CLI requests.
- Every NMT-owned TypeScript server implementation follows the Effect
  policy without imposing it on customer code.
- Required authorization and isolation controls are enforced.
- Secrets have controlled storage, delivery, rotation, and recovery.
- Builds and workloads cannot obtain platform authority.
- Capacity is reserved and enforced across all workloads.
- Owner-wide CU-hour metering and quota suspension preserve data and
  accepted work, reject new unaccepted task submissions at exhaustion,
  and keep account recovery and upgrades available.
- Quota resets and purchased-allowance expiration follow the configured
  policy; missed schedules do not create a catch-up burst, and expired
  accepted runs are not revived by allowance restoration.
- Execution and provisioning recovery preserve ownership.
- Database data and backups have verified lifecycle protection.
- Adding eligible hardware requires no consumer task-code changes.
- Security and operational gates have recorded evidence.
- Supported trust modes and residual risks are documented.

Security remains an ongoing engineering and operational responsibility
after release.

## 25. Selected runtime, providers, and plan limits

Selections and numerical defaults are recorded in the
[runtime/provider/limits baseline](./platform-runtime-and-limits.md).
The canonical numeric catalog is
[`platform-defaults.v1.json`](./config/platform-defaults.v1.json), version
`2026-11-07.3`. The [primary-source research](./research/platform-runtime-providers.md)
records provider capabilities and compatibility constraints.

| Responsibility                           | Selected baseline                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| Public runtime                           | Kata Containers 4.3.1 runtime-rs + bundled QEMU 11.0.1 + containerd 2.4.2 |
| Build execution                          | BuildKit 0.34.2 in a disposable Kata VM                                   |
| Task runner / managed database           | Node.js 26.13.0 / PostgreSQL 18.6                                         |
| India/INR payments                       | Razorpay Orders + fixed monthly Subscriptions with NMT-owned entitlements |
| Transactional email                      | Resend                                                                    |
| Private images                           | GHCR through trusted publisher and image-broker interfaces                |
| Artifacts and encrypted off-host backups | Private Cloudflare R2 buckets through the NMT gateway                     |
| Capacity providers                       | Existing Linux/KVM hosts and MAAS API 2.0                                 |

| Owner limit            |              Free |           Starter |               Pro |
| ---------------------- | ----------------: | ----------------: | ----------------: |
| Monthly CU-hours       |               200 |             2,000 |             8,000 |
| Projects               |         Unlimited |         Unlimited |         Unlimited |
| App/DB instance count  | No plan count cap | No plan count cap | No plan count cap |
| Concurrent tasks/hooks |                 1 |                 4 |                16 |
| Concurrent builds      |                 1 |                 2 |                 4 |
| Public egress          |              5 GB |            100 GB |            500 GB |

All other resource, queue, retry, retention, backup, host-reservation,
and shutdown bounds are specified in the linked catalog. Each FE/BE/task free
instance retains 0.5 vCPU, 256 MB workload RAM, 256 MB data/scratch, and 0.5 CU.
Free PG starts at 0.25 CU / 0.25 vCPU / 1 GB RAM / 1 GB data, using the same owner
allowance. All hardware allocations are independent, with overhead separately
reserved. MB/GB use explicit decimal byte values.

The [PG and Linux requirements](./platform-postgresql-and-linux.md) define
the independent resource choices, common CU formula, Neon hardware ceilings,
shared quota behavior, host requirements, and acceptance cases. These limits
are design defaults and are not yet enforced by the current application.

Remaining work is configuration binding and real validation:

- Install the pinned runtime bundle and record verified asset/image
  digests; prove containment, CPU/RAM limits, networking, images,
  cancellation, and recovery on supported Linux/KVM hardware.
- Validate PostgreSQL 18.6 at the 0.25-CU / 1-GB minimum and every offered
  larger profile with protected system/WAL
  space, real SQL, quota enforcement, backup/restore, and node-loss
  fencing before advertising that tier as supported.
- Activate the merchant account, bind INR prices/provider identifiers,
  verify domain/bucket/registry permissions, and test payment capture,
  replacement mandates, proration, renewal grace, fulfillment, email,
  image publication/import, and encrypted backup recovery.
- Configure actual hosts, approved provisioning pools/budgets, key
  custody, and operational procedures. Provisioning defaults off;
  spend defaults to zero until explicitly approved in operator policy.
- Apply scoped fresh initialization from Section 21 only to the
  verified NMT test target when implementation requires it.

Real runtime, network, database, registry, storage, and provisioning
evidence and the independent security assessment remain release gates.
Documented capability and numeric validation alone do not establish
production readiness.
