# Selected runtime, providers, and plan limits

Decision date: **2026-11-07**. Catalog: **2026-11-07.3**.
Merchant country: **India**. Settlement and customer billing currency: **INR**.

Host-baseline revision **2026-12-27.1** accepts the real P01 boot evidence on
**Ubuntu 26.04.1 LTS x86_64**, host kernel **7.0.0-48-generic**. See the
[boot results](poc/kata-boot-2026-12-27.md). Numeric catalog
**2026-11-07.3** and runtime/provider selections remain unchanged. See the
[actual-host results](./poc/actual-host-poc-results-2026-11-16.md) for the separate
resource/profile failures and remaining activation gates.

These are NMT's selected initial design defaults. The canonical numeric values
are [platform-defaults.v1.json](./config/platform-defaults.v1.json); the tables
below summarize that file. They are not enforced by the current application yet.
Provider facts and alternatives are recorded in the
[primary-source research](./research/platform-runtime-providers.md).
The [PostgreSQL and Linux requirements](./platform-postgresql-and-linux.md)
resolve the PG hardware catalog, shared billing boundary, host capacity, and
acceptance evidence. All resource allocations are selected independently;
FE/BE/DB/build/task compute consumes one owner-wide CU-hour allowance.

## 1. Selected stack

| Responsibility               | Selection                                                                     | Contract                                                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Workload runtime             | Kata Containers 4.3.1 runtime-rs, bundled QEMU 11.0.1, containerd 2.4.2       | One fresh sandbox VM per build, service runtime, task attempt, or customer-hook attempt; no runc fallback       |
| Host target                  | Ubuntu 26.04.1 LTS / kernel 7.0.0-48-generic, x86_64, KVM, cgroup v2          | Management stays separate from public workload hosts; host preflight must pass                                  |
| Builds                       | BuildKit 0.34.2 inside a disposable Kata VM                                   | OCI output; process sandbox retained; trusted publication outside customer code                                 |
| App and job runtime          | [Service-selected Node.js](build-bridge.md#choosing-nodejs-for-an-app-or-job) | Each published image retains its resolved version                                                               |
| Managed database             | PostgreSQL 18.6                                                               | Dedicated instance, data volume, credentials, and tested resource profile                                       |
| India payments               | Razorpay Orders + fixed monthly Subscriptions                                 | NMT owns periods/proration/entitlements; separate payment and fresh mandate consent for restricted plan changes |
| Transactional email          | Resend                                                                        | Verified sending subdomain, scoped key, durable outbox and verified webhook inbox                               |
| OCI images                   | Private GHCR                                                                  | Trusted publisher and image broker; no shared registry PAT on workers or in guests                              |
| Objects and off-host backups | Private Cloudflare R2                                                         | Separate artifact and backup buckets; authenticated NMT gateway; encrypted backups with separate key custody    |
| Existing foundations         | WorkOS, GitHub App, Traefik, PostgreSQL/Drizzle, BullMQ/Redis                 | Preserve their roles through the plan's restricted interfaces                                                   |
| Capacity providers           | Existing Linux hosts and MAAS API 2.0                                         | No new public-cloud provisioner in this baseline                                                                |

The [Kata release](https://github.com/kata-containers/kata-containers/releases/tag/4.3.1)
and its [packaged manifest](https://github.com/kata-containers/kata-containers/blob/4.3.1/versions.yaml)
supply the selected QEMU and containerd compatibility family. Use the packaged
Rust runtime, not Kata's deprecated Go shim; NMT's own Go node manager remains.
[containerd 2.4.2](https://github.com/containerd/containerd/releases/tag/v2.4.2)
and [BuildKit 0.34.2](https://github.com/moby/buildkit/releases/tag/v0.34.2)
are the selected release pins. Record binary/image digests in the installation
bill of materials and retest security updates before deployment.

The v1 catalog field `taskRunnerNode` still identifies the Node 26.13.0
management tools in the host fingerprint. Apps and jobs select Node
independently. The [PostgreSQL version table](https://www.postgresql.org/support/versioning/)
lists 18.6 as the current supported minor in the selected major.
These are design pins, not evidence of NMT integration tests.

Direct Firecracker and Harbor are not initial dependencies. Kata preserves the
OCI workflow without NMT implementing its own rootfs/guest orchestration, and
GHCR preserves the existing publisher integration. Registry authority stays in
trusted management services; nodes receive only execution-authorized image
content. Customer code cannot choose a sandbox group, runtime, host path, or
privileged launch option.

## 2. Compute profiles and usable storage

Product MB and GB are decimal: **1 MB = 1,000,000 bytes** and
**1 GB = 1,000,000,000 bytes**. Kernel/VM settings expressed in MiB are explicitly
converted and rounded upward for provisioning; the customer cgroup keeps its
exact advertised byte limit.

The common CU weight is **max(allocated vCPU, workload RAM / 4 GB)**.
Resource selection is independent for each FE, BE, DB, and task/hook instance.
Shared allowance is accounting; each runtime reserves its own hardware.

| FE/BE/task compute profile | vCPU allocation | Workload RAM | CU weight |
| -------------------------- | --------------- | ------------ | --------- |
| `free-256`                 | 0.5             | 256 MB       | 0.5       |
| `small-512`                | 0.5             | 512 MB       | 0.5       |
| `standard-1g`              | 1               | 1 GB         | 1         |
| `memory-4g`                | 1               | 4 GB         | 1         |
| `balanced-4g`              | 2               | 4 GB         | 2         |
| `large-8g`                 | 4               | 8 GB         | 4         |

Free can use only `free-256`; Starter can use all profiles except
`large-8g`; Pro can use the entire application catalog. Data-volume selection
is independent of CPU/RAM selection and does not change the CU weight.
Free FE/BE instances and task scratch retain **256 MB** each. Starter app data
options are 256 MB, 1 GB, and 2 GB; Pro adds 5 GB, 10 GB, and 20 GB.
Persistent FE/BE data uses instance-owned mounts; task scratch is temporary.
Durable checkpoints and results use the object quota. Never automatically shrink
a volume on downgrade.

PostgreSQL instead uses Neon's compute size/RAM ladder: **0.25 CU / 1 GB**
minimum, with **4 GB RAM per PG CU**. NMT binds 1 vCPU of workload quota per PG
CU; this is NMT's allocation policy rather than a processor/performance guarantee
from Neon. PG sizes are independent of the app/task profiles.

| PostgreSQL limit       | Free        | Starter        | Pro                              |
| ---------------------- | ----------- | -------------- | -------------------------------- |
| Default CU / RAM       | 0.25 / 1 GB | 0.25 / 1 GB    | 0.25 / 1 GB                      |
| Maximum fixed CU / RAM | 2 / 8 GB    | 16 / 64 GB     | 56 / 224 GB                      |
| Maximum autoscaling CU | 2           | 16             | 16                               |
| Data capacity options  | 1 GB        | 1, 2, 5, 10 GB | 1, 2, 5, 10, 20, 50, 100, 200 GB |

All PG storage counts in the shared owner persistent-data cap, and PG CU-hours
consume the same owner allowance as apps/builds/tasks. Neon's separate grants and
usage-based PG invoices do not apply. PG compute sizing and hardware ceilings
use [Neon's official compute table](https://neon.com/docs/manage/computes);
the full NMT mapping is in the [PG requirements](./platform-postgresql-and-linux.md).

RAM, image content, filesystem metadata, guest OS, PostgreSQL system catalogs,
WAL and recovery space require separate physical reservations. Customer
relation/index/TOAST data counts toward usable DB storage; SQL must not allocate
customer data into the protected system reserve. The minimum PG tuning candidate
and its connection reservations replace the old 256-MB PG candidate.

Enforce CPU quota independently of the integer VM CPU topology: 0.5 vCPU uses
`50000 100000`, while minimum PG at 0.25 vCPU uses `25000 100000`.
Inspect guest workload and whole-host sandbox cgroups independently; CPU weight
or VM CPU count alone does not establish the quota.
See the [Linux CPU controller](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html#cpu-interface-files).

| Build profile   | vCPU | Workload RAM | Scratch | CU  | Maximum duration |
| --------------- | ---- | ------------ | ------- | --- | ---------------- |
| `build-free`    | 1    | 2 GB         | 2 GB    | 1   | 10 minutes       |
| `build-starter` | 2    | 4 GB         | 10 GB   | 2   | 20 minutes       |
| `build-pro`     | 4    | 8 GB         | 20 GB   | 4   | 45 minutes       |

Use rootless BuildKit with process sandboxing retained and a tested guest
snapshotter. Export bounded OCI output to the trusted publisher; keep registry
secrets outside the build. The nested-rootless compatibility constraints in the
[BuildKit guidance](https://github.com/moby/buildkit/blob/v0.34.2/docs/rootless.md)
remain a real-test gate. A failed validation blocks public builds; it does not
authorize a host Docker socket, privileged host builder, or runc fallback.

## 3. Owner-wide tier limits

| Limit                                              | Free              | Starter           | Pro               |
| -------------------------------------------------- | ----------------- | ----------------- | ----------------- |
| CU-hours / UTC month                               | 200               | 2,000             | 8,000             |
| Projects                                           | Unlimited         | Unlimited         | Unlimited         |
| FE/BE/DB instance count                            | No plan count cap | No plan count cap | No plan count cap |
| Registered job services                            | Unlimited         | Unlimited         | Unlimited         |
| Tasks per job service                              | 20                | 100               | 500               |
| Concurrent tasks and customer hooks                | 1                 | 4                 | 16                |
| Concurrent builds                                  | 1                 | 2                 | 4                 |
| Active CU, all customer work combined              | 4                 | 24                | 80                |
| Steady long-lived CU ceiling                       | 3                 | 20                | 72                |
| Maximum FE/BE data per instance                    | 256 MB            | 2 GB              | 20 GB             |
| Aggregate persistent data, including PG            | 2 GB              | 12 GB             | 200 GB            |
| Artifacts, payloads, results, checkpoints and logs | 2 GB              | 20 GB             | 100 GB            |
| Encrypted backup objects                           | 8 GB              | 64 GB             | 512 GB            |
| Public outbound transfer / month                   | 5 GB              | 100 GB            | 500 GB            |
| Active build/task scratch, aggregate               | 3 GB              | 32 GB             | 128 GB            |
| Active schedules; minimum interval 1 minute        | 5                 | 50                | 250               |

Every tier allows unlimited projects and apps under one user account and plan.
There is no per-project/app fee or independent included CU grant. In JSON,
`null` for the project, instance, and job-service count fields explicitly means
**no plan count cap**, not zero or an unresolved value. Running capacity is bounded
by the shared CU/concurrency limits and individual physical reservations; data,
artifacts, transfer, and creation rates retain their account-wide limits.

This follows the account/team usage pattern documented by
[Vercel](https://vercel.com/docs/pricing/manage-and-optimize-usage).
Vercel's own [project limits](https://vercel.com/docs/limits) currently list
200 for Hobby and unlimited for Pro/Enterprise; NMT explicitly permits unlimited
project/app counts on all tiers while retaining its CU-hour meter and hard stop.

These are account-wide limits across all owned projects. Each project still has
at most one frontend, backend, and database definition; registered job services
do not reserve execution resources until work runs. Customer hooks share task
concurrency. Builds, tasks, hooks and long-lived services all share active-CU and
monthly-CU limits. An operation must fit every relevant limit and physical
reservation before it starts.

Steady long-lived CU ceilings leave room for builds, task attempts and service
replacement. Permit one temporary replacement overlap per owner within the
overall active-CU and physical limits; it does not create another logical service
slot. Readiness has a 120-second timeout and overlap a 180-second maximum.

Persistent data, artifact/task objects, backup objects, and public egress have
separate meters. Artifacts include retained registry-image bytes; cached image
copies and runtime overhead also require physical reservations. Persistent data
counts allocated usable volume capacity, not only bytes currently written.
Scratch counts all simultaneously reserved build/task scratch. Backup limits
count stored encrypted bytes.

Network quota counts public outbound customer data, including artifact/result
and backup downloads. Project-private traffic, routine NMT management responses,
and health/control traffic are excluded from this customer transfer meter but
remain rate-limited and physically accounted. Inbound traffic is rate-limited;
it does not replenish or consume public-egress allowance.

Free's **200 shared CU-hours** cover 400 instance-hours at 0.5 CU. A minimum
frontend + backend + PostgreSQL uses **1.25 CU** (0.5 + 0.5 + 0.25), so Free covers
160 stack-hours before other work. A 31-day always-running stack at those sizes
uses **930 CU-hours**, leaving 1,070 of Starter's 2,000 for builds/tasks and other
work. Larger profiles consume allowance faster. Quota is an entitlement, not
reserved hardware or an availability/SLA promise.

Monthly subscription INR amounts and provider plan/price IDs are bound in merchant
configuration. This catalog fixes technical allowances; it does not invent
selling prices from unmeasured hosting costs. Paid checkout stays disabled until
the matching price bindings and merchant approval are verified.

## 4. Task, queue, and artifact limits

| Limit                                                 | Free                  | Starter              | Pro                 |
| ----------------------------------------------------- | --------------------- | -------------------- | ------------------- |
| Maximum active task attempt                           | 15 minutes            | 2 hours              | 24 hours            |
| Maximum absolute run lifetime                         | 7 days                | 30 days              | 90 days             |
| Queued runs                                           | 100                   | 1,000                | 10,000              |
| Queued payload bytes                                  | 32 MB                 | 1 GB                 | 10 GB               |
| Payload / result / checkpoint                         | 256 KB / 1 MB / 64 KB | 1 MB / 4 MB / 256 KB | 4 MB / 16 MB / 1 MB |
| Maximum durable waits per run                         | 100                   | 1,000                | 10,000              |
| Maximum additional retry attempts, only when opted in | 3                     | 5                    | 10                  |
| Maximum direct child submissions per parent           | 10                    | 100                  | 1000                |
| Customer hook duration / total attempts               | 30 seconds / 1        | 60 seconds / 3       | 300 seconds / 3     |
| Logs per execution                                    | 10 MB                 | 50 MB                | 250 MB              |
| Logs per second per execution                         | 100 KB                | 250 KB               | 1 MB                |
| Maximum exported OCI archive / unpacked image         | 1 GB / 2 GB           | 4 GB / 8 GB          | 8 GB / 20 GB        |
| Processes / open files per execution                  | 128 / 1,024           | 256 / 4,096          | 512 / 8,192         |
| Descendants per root run; maximum depth 5             | 100                   | 1,000                | 10,000              |
| Management requests per minute per owner              | 120                   | 600                  | 3,000               |
| Service creations per hour per owner                  | 10                    | 30                   | 120                 |
| Public outbound rate ceiling per instance             | 10 Mbps               | 100 Mbps             | 500 Mbps            |

The default absolute run lifetime is seven days, adjustable up to the tier cap.
It includes queueing, quota suspension, compatibility holds, and durable waits.
The active-attempt timeout counts actual execution between starts and durable
termination/waits. A durable wait consumes no running CU after termination is
confirmed. A wait cannot exceed the run's absolute deadline.

Automatic additional retries default to **zero**. Opted-in retry-safe tasks may
use the tier's additional-retry cap, a 5-second exponential base, full jitter,
and a 15-minute maximum backoff. Customer hooks use their separate total-attempt
cap and require retry safety for any retry. A failed hook does not recursively
create another customer failure hook.

Child runs require explicit authorized submission and remain subject to the
owner's queue, fan-out and compute limits. A full queue rejects new work with a
clear reason. At exhausted compute allowance, new task submissions are rejected
without acceptance; previously accepted work retains its identity and deadline.
Idempotency records last at least 30 days after acceptance and 30 days after
terminal completion, and never expire while the run remains active.

Runtime/build cancellation gets 30 seconds of graceful shutdown; database
shutdown gets 60 seconds. After forced stop, allow 30 seconds to establish
termination. If termination is uncertain, quarantine the reservation and require
recovery; a timeout is not proof of termination. Capacity-only waiting has a
15-minute default deadline; owner-accepted run deadlines remain explicit.

Execution leases last five minutes, renew every 30 seconds, and heartbeat every
10 seconds. Reserve the lease's allowed compute before issuing authority;
shutdown grace must fit inside the lease budget. A partitioned healthy node
enforces expiry locally. The coordinator still requires stop/fencing evidence
before reusing physical resources. These mechanisms need failure-injection
tests; a database ledger alone is not enforcement.

## 5. Retention and backup defaults

| Policy                                              | Free     | Starter | Pro     |
| --------------------------------------------------- | -------- | ------- | ------- |
| Raw logs after execution                            | 7 days   | 14 days | 30 days |
| Payload/result/checkpoint after terminal completion | 7 days   | 14 days | 30 days |
| Backup interval while DB is running                 | 24 hours | 6 hours | 1 hour  |
| Backup retention target, subject to byte cap        | 3 days   | 8 days  | 31 days |

Data needed by an active accepted run is retained through its terminal state;
record metadata/idempotency outlives expired payloads. Expose expired results
rather than creating another run for an old idempotency key. Keep security audit
records for 365 days.

Use consistent PostgreSQL base backups plus continuous WAL archiving for
point-in-time restore. The PG history ceilings are six hours/1 GB of changes for
Free, seven days for Starter, and thirty days for Pro; paid history defaults to
one day. Retain a base backup and prerequisite WAL for the entire offered window.
The 3/8/31-day backup retention ceilings include margin before the configured
history window. History, base backups and manual snapshots all consume the
owner's backup-object quota. Byte exhaustion must shorten the displayed available
restore window or block new snapshots visibly, never claim unavailable recovery.

Use logical dumps for exports, and a verified clean shutdown copy/snapshot when
paused; never copy a live data directory as if it were a consistent backup.
Do not start customer compute merely to perform a scheduled backup after quota
suspension. Backup maintenance has its own bounded platform reservation;
owner-requested restores require authorization, owner CU allowance, and normal
target-resource admission.

Encrypted off-host backups use R2's private backup bucket with keys held outside
the object store and normal database backups. Preserve a verified restore point
until its published expiry; on backup-space exhaustion, surface degraded backup
status and an upgrade action. A retention target is not permission to exceed the
byte cap or silently discard the only usable backup.

Database and service data have **no automatic inactivity deletion in v1**.
They remain charged to storage capacity until explicit retirement/deletion.
This is compatible with the agreed rule that compute exhaustion alone never
starts a deletion countdown. Operators can publish a later retention-policy
version with notice; that is not an implicit cleanup default.

## 6. Concrete India/INR payment flow

Razorpay is selected. Domestic-card updates are restricted, and UPI subscriptions
cannot be updated in place, so implement the following NMT workflow rather than
claiming provider-native proration.
[Domestic-card restrictions](https://razorpay.com/docs/payments/subscriptions/update),
[UPI and collection timing](https://razorpay.com/docs/payments/subscriptions/faqs).

- Immediate start or upgrade: persist a versioned quote and collect the prorated
  current-period amount through a Razorpay Order. Grant only after verified
  capture, preserving usage already consumed in the period.
- Future renewal: obtain consent for a fixed-price subscription starting at the
  next UTC month boundary. A restricted plan change uses a newly authorized
  replacement mandate. Show current payment and future renewal consent as two
  distinct requirements. If renewal setup fails after payment, keep the purchased
  current-period rights and show that future authorization is incomplete.
- Replacement: maintain one intended renewal collector per owner/period and
  reconcile the provider create/cancel handoff. Do not blindly retry unknown
  outcomes. A duplicate captured renewal is reconciled/refunded, not another
  allowance grant.
- CU extensions: use separate one-time Orders for 100, 500, or 2,000 CU-hours,
  with versioned expiry/carry-forward terms and no subscription mutation.
- Fulfillment: use a durable signed-event inbox plus provider reconciliation,
  deduplicating both event ID and the underlying captured payment/grant. A
  callback, mandate authorization, or checkout redirect alone grants no paid
  purchase. Expired quotes and late payments require reconciliation/refund.
- INR recurring quotes must stay within the configured ₹14,999 automatic-renewal
  ceiling and the actually enabled method's provider limits. Larger recurring
  amounts require a separately reviewed collection policy.

Quotes last 15 minutes or until the UTC period boundary, whichever comes first.
Use exact remaining UTC seconds for proration and integer paise. The receipt
records the price/plan version, period, CU quantity and expiry. Purchased
carry-forward is off by default; configuration changes affect future purchases.

### Renewal grace selected for v1

Use a **48-hour renewal-only grace period** from the UTC boundary for a previously
verified paid period with an authorized, uncancelled renewal intent. It is not
available for initial purchases, upgrades, revoked mandates, cancelled
subscriptions, disputes, or plan expansion.

During grace, retain the previous tier's profile/concurrency limits and make the
renewing period's included CU allowance provisional. Meter usage normally;
confirmation settles that same grant once rather than adding another allowance.
Do not create purchased extensions or treat the renewal as a captured payment.

A failed debit still eligible for provider retry does not restart the clock.
A definitive halt/revocation or the 48-hour deadline ends grace. Fall back to
eligible free/current entitlements using the **same consumed-usage ledger**,
clamp availability at zero, and pause ineligible/over-quota work while retaining
data. A later verified renewal restores the correct period entitlement after
subtracting consumption already recorded. Never fabricate a debt or automatic
extra charge for operator-funded grace.

This bounded policy covers asynchronous collection without promising midnight
settlement. Razorpay documents UPI completion later on the scheduled IST date
and possible T+1 retries; merchant/method tests still determine live availability.
[Collection timing](https://razorpay.com/docs/payments/subscriptions/faqs).

## 7. Provider and host enforcement defaults

Resend uses a verified transactional subdomain and a sending-only scoped key.
The outbox preserves notification identity beyond Resend's documented 24-hour
idempotency window. Unknown outcomes after that window require reconciliation
instead of blind resend; dashboard compatibility holds stay usable if email
bounces.
[Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys).

Keep GHCR credentials in trusted management publisher/image-broker services.
Workers import only authorized digest-bound image content; guests receive no
registry PAT. Delete authority belongs to separate owned-image GC, which cannot
remove images still pinned by active runs or required rollback records.
[GHCR authentication and scope](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).

Use private R2 artifacts and backup buckets. An authenticated NMT gateway checks
owner/execution scope, byte limits and object manifests; customer API authority
travels in headers, not presigned query-string credentials. R2 root keys stay out
of workloads and logs. Verify actual supported S3 operations instead of assuming
AWS Object Lock, bucket policies, versioning, or KMS APIs exist.
[R2 compatibility](https://developers.cloudflare.com/r2/api/s3/api/).

Initial physical reservation floors per sandbox are **250 millicores plus
1 GiB RAM beyond the workload profile**. Database system/WAL/recovery storage
has a separate **2 GiB floor**, and instance filesystem metadata has a
64 MiB floor. These are conservative NMT admission defaults, not measured Kata
overheads. Reserve the greater of each floor and measured p99 overhead plus 25%.
Never lower measured requirements to fit a plan.

Reserve the greater of 20% or 1 CPU for node platform work, the greater of 20%
or 2 GiB for platform RAM, and the greater of 15% or 10 GB for disk safety.
The rest is eligible for fully reserved workloads. Default free-pool admission
is capped at 50% of schedulable CPU/RAM and 25% of persistent storage, including
physical overhead; other capacity is retained for paid/operator use.
Image cache has a 20 GB node cap with owned, reference-aware GC.

Machine provisioning remains off until the operator enables an identified pool.
An enabled pool defaults to at most four nodes; infrastructure spend defaults to
₹0 until the operator supplies an approved budget/cost policy. No resources are
purchased or machines enrolled by this document.

## 8. Validation remaining after selection

Selections and numerical defaults are resolved. Real evidence is still required:
Kata/BuildKit containment and image compatibility; PostgreSQL 18.6 under the
new 0.25-CU / 1-GB minimum and every larger offered profile; protected storage and restore; distributed leases, quota and
reset races; actual Razorpay merchant approval/mandates/capture/proration;
Resend DNS/delivery; private GHCR publication/import; R2 privacy/multipart/restore;
and the independent security assessment.

Concrete Linux/KVM host requirements, reference test hardware, and acceptance
cases are in [PostgreSQL and Linux requirements](./platform-postgresql-and-linux.md).
No additional infrastructure is needed to finish planning; real execution needs
a disposable Linux target with working KVM for the selected isolation path.

The values above are starting defaults, not benchmark results or a claim of
production readiness. No database, Docker resource, machine, merchant account, or
live payment was changed while preparing this baseline.
