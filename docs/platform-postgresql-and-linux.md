# PostgreSQL plans and Linux requirements

Decision date: **2026-11-07**. Numeric source:
[platform-defaults.v1.json](./config/platform-defaults.v1.json), catalog
**2026-11-07.3**. These requirements are selected design defaults; they are not
implemented or fully accepted yet. Host-baseline revision **2026-12-27.1**
accepts the already-tested Ubuntu 26.04.1 LTS/kernel 7.0.0-48-generic boot
prerequisite; PostgreSQL storage/profile acceptance remains separately gated.

## PostgreSQL hardware within the unified NMT plans

Use [Neon's pricing](https://neon.com/pricing) as the PostgreSQL reference,
checked on 2026-11-07; the page identifies its last update as 2026-11-04.
The final model uses **one shared owner allowance across all projects and FE,
BE, DB, builds, tasks, and customer hooks**. PostgreSQL has its own selectable
hardware and consumes the same allowance. This replaces the earlier
256-MB-RAM / 256-MB-data PG profile. Neon remains a reference product;
NMT manages its own PostgreSQL instances.

| Limit                                   | NMT Free                   | NMT Starter                  | NMT Pro                                     |
| --------------------------------------- | -------------------------- | ---------------------------- | ------------------------------------------- |
| Shared CU-hours per owner / UTC month   | 200                        | 2,000                        | 8,000                                       |
| Projects and apps per owner             | Unlimited                  | Unlimited                    | Unlimited                                   |
| PG hardware reference                   | Neon Free                  | Neon Launch                  | Neon Scale                                  |
| Minimum / default PG compute            | 0.25 CU / 1 GB RAM         | 0.25 CU / 1 GB RAM           | 0.25 CU / 1 GB RAM                          |
| Maximum fixed PG compute                | 2 CU / 8 GB RAM            | 16 CU / 64 GB RAM            | 56 CU / 224 GB RAM                          |
| Maximum autoscaling PG compute          | 2 CU / 8 GB RAM            | 16 CU / 64 GB RAM            | 16 CU / 64 GB RAM                           |
| Selectable PG data capacity             | 1 GB                       | 1–10 GB, catalog options     | 1–200 GB, catalog options                   |
| Aggregate persistent data, all services | 2 GB                       | 12 GB                        | 200 GB                                      |
| Shared public egress per owner/month    | 5 GB                       | 100 GB                       | 500 GB                                      |
| PG idle scale to zero                   | After 5 minutes; required  | After 5 minutes; may disable | From 1 minute to always on, subject to size |
| PG restore history limit                | 6 hours or 1 GB of changes | Up to 7 days                 | Up to 30 days                               |
| PG manual snapshot count ceiling        | 1                          | 100                          | 100                                         |

The PG compute ceilings and restore limits use the
[Neon plan table](https://neon.com/docs/introduction/plans) as their reference.
Shared allowances, unlimited project/app counts, data/transfer caps, and plan names above are
NMT's unified catalog. Creating a project never grants additional CU-hours.
A selected volume must fit the owner's aggregate capacity; its largest listed
option is not extra capacity. Paid data grows only through reserved catalog
volume sizes, rather than promising Neon's unlimited paid storage on finite disks.

First release still has **one production environment and one primary database
writer per project**. Previews, read replicas, and copy-on-write branching remain
outside this release. Restore history requires tested base backups plus
continuous WAL archiving; a periodic SQL dump alone does not meet that
requirement. Default paid history is one day, configurable to the plan cap; Free
retains up to six hours, bounded by 1 GB of archived changes. A shorter available
history must be visible when its byte cap is reached. Retain the base backup and
prerequisite WAL needed for the earliest offered restore point. Expiring history
or snapshots never deletes the current database.

Neon's other products, certifications, SLA, and multi-AZ architecture are not
NMT capabilities merely because its hardware is the reference. Existing NMT
security requirements, including private access by default and an explicit
public TLS endpoint with an IP allowlist, apply on every PG profile.

## Compute sizes and physical allocation

The supported fixed CU sizes are **0.25, 0.5, 1–16 in whole-CU steps, and 18–56
in two-CU steps**, filtered by the selected plan. Workload RAM is **4 GB per PG
CU**. Autoscaling endpoints are limited to 16 CU and a maximum spread of 8 CU
between their minimum and maximum. Larger fixed sizes remain always on.
These size and autoscaling constraints come from
[Neon's compute documentation](https://neon.com/docs/manage/computes).

Each FE, BE, PG instance, and running task/hook independently selects and
reserves its own CPU, RAM, and storage profile. A large database does not resize
an app or task. Separate Kata runtimes and volume identities remain mandatory;
a shared CU allowance does not share guest memory, writable disks, credentials,
or execution identity. Physical hosts may serve multiple isolated guests under
the existing reservation policy; this does not require a dedicated physical
server per resource.

NMT binds **one vCPU of workload quota per PG CU**, so the smallest profile is
250 millicores / 1,000,000,000 bytes of PG workload RAM. Neon currently describes
CPU as associated capacity and its 0.25/0.5-CU sizes as shared compute; this is
an explicit NMT CPU allocation policy, not a claim of identical processors or
performance. The common CU weight is the larger of allocated vCPU and workload
RAM divided by 4 GB. Product MB and GB are decimal bytes. Guest and host overhead
is reserved in addition to these workload allocations.

| PG CU | NMT workload vCPU quota | Workload RAM |
| ----- | ----------------------- | ------------ |
| 0.25  | 0.25                    | 1 GB         |
| 0.5   | 0.5                     | 2 GB         |
| 1     | 1                       | 4 GB         |
| 2     | 2                       | 8 GB         |
| 8     | 8                       | 32 GB        |
| 16    | 16                      | 64 GB        |
| 56    | 56                      | 224 GB       |

Initially use static-size Kata guests. A PG size change is a controlled durable
operation: reserve the replacement, fence the old writer, cleanly stop it, then
attach the same volume to the replacement. Never run two writers on that volume.
Load-driven resizing may use this same operation; it can disconnect clients.
Connection-transparent memory/CPU hotplug is not assumed from Neon's different
architecture. Require clients to reconnect, and reject ranges the host pool
cannot reserve. An unsupported top size must remain unavailable in the UI/API
until that size has passed acceptance testing on suitable hardware.

## Shared compute accounting and billing

Maintain one authoritative owner CU-hour ledger with project, resource, release,
and execution attribution. FE, BE, DB, builds, tasks, and customer hooks all
consume **allocated CU × actual running time** from the same included/purchased
allowance. Project views report their contribution; they do not issue extra
grants. Creating a project or resource never multiplies the owner's allowance.
Idle but running compute is charged until it has actually stopped. Durable waits
and stopped instances consume no runtime CU-hours. Projects and app definitions
have no plan count cap or creation fee; retaining their volumes/artifacts still
uses the account's storage quota, and every running instance needs capacity.

The revised initial allowances are **200 / 2,000 / 8,000 CU-hours** for
Free/Starter/Pro. Free increases from the earlier 100 to cover the unified model;
paid defaults remain configurable. A minimum FE + BE + PG stack consumes
**0.5 + 0.5 + 0.25 = 1.25 CU**: 200 CU-hours covers 160 running stack-hours,
before build/task usage. At that size, a 31-day always-running stack consumes
930 CU-hours, leaving 1,070 of Starter's allowance for other work. These are
allocation calculations, not availability or performance promises.

Each resource has independent hardware admission, storage, and lifecycle.
Shared active-CU ceilings are 4/24/80; steady long-lived CU ceilings are 3/20/72.
These permit each plan's largest PG compute alongside ordinary service
allocations, subject to all other quotas and real host capacity. Every resource
counts in the same aggregate instance, persistent-data, backup-object, and
public-egress limits. Free aggregate persistent data rises to 2 GB so its 1-GB
PG volume and two 256-MB app volumes can coexist.

The PG connection gateway must wake an idle-suspended database on demand without
changing its endpoint; quota suspension, manual stops, and administrative holds
must prevent that wake. See
[Neon's scale-to-zero model](https://neon.com/docs/introduction/scale-to-zero).
Compute exhaustion suspends all owner FE/BE/DB compute and pauses or queues
builds/tasks/hooks under the existing cancellation and retry-safety rules.
Quota reset or a purchased extension restores the one shared allowance;
independent manual stops, deadlines, and compatibility holds remain effective.
Storage and transfer exhaustion retain their targeted enforcement and
data-preservation rules.

Keep the selected NMT India/INR monthly subscription and one-time CU-extension
flow. Catalog versions bind purchased profile weights, allowances, prices,
and expiry terms; changes must not silently reprice historical usage. INR prices
and Razorpay identifiers must be configured and verified before paid checkout.
Unused included CU-hours reset monthly without carry-forward; purchased
extensions retain their disclosed carry-forward/expiry terms.

Neon's Launch/Scale reference rates are respectively **$0.106/$0.222 per
PG CU-hour**, with **$0.35/GB-month** data, **$0.20/GB-month** history, and
**$0.09/GB-month** snapshot storage. These
[reference prices](https://neon.com/pricing) inform cost research only.
The numeric catalog marks them as non-billable reference values; NMT does not
add a separate PG bill or convert these USD values into INR automatically.

## Linux workload host contract

Use **Ubuntu 26.04 LTS, x86_64**, with the tested point/kernel pin **26.04.1 /
7.0.0-48-generic**, KVM, and a unified
cgroup v2 hierarchy. On every host require usable `/dev/kvm`, Intel VT-x or
AMD-V exposed to Linux, `vhost_vsock`, `vhost_net`, and working CPU, memory, PIDs,
and I/O controllers. A VM host must expose nested virtualization. Merely having
Docker, WSL, Hyper-V, or a `/dev/kvm` pathname is not proof that a Kata VM boots.
The selected QEMU/KVM path must actually launch successfully; a different
hypervisor backend is a separate runtime decision.
The user accepts the provided tested LTS baseline; another Ubuntu-version test
is not required for P01. OS/kernel/runtime updates require their own recorded
compatibility evidence. Passing boot does not pass resource enforcement.
[Kata 4.3.1 prerequisites](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/installation.md),
[cgroup v2 controllers](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html).

Keep containerd 2.4.2, Kata 4.3.1 runtime-rs, bundled QEMU 11.0.1, and BuildKit
0.34.2 pinned as already selected. Record checksums, guest kernel/image digests,
resolved configuration, mount transport, host kernel, and firmware in each test
report. Use dedicated instance filesystems, tested durable flush/fsync support,
encrypted persistent storage, private workload networks, and restricted egress.
Management services and their databases stay on separate trusted infrastructure.
Kubernetes is not required by this design.

Before a customer entrypoint starts, trusted node/guest setup must wait for its
assigned IPv6 address to become usable. The 2026-11-17 P04 POC proved a bounded
address-state barrier on the selected Kata stack: wait for `IFA_F_TENTATIVE` to
clear, reject `IFA_F_DADFAILED`, and fail startup on a readiness deadline. The
POC used a 10-second guest-monotonic deadline and verified that a missing address
blocked the payload. Preserve guest DAD and tenant firewall rules; customers
need no repository or task changes. See the
[measured network evidence](./poc/evidence/2026-11-16-actual-host/network-ipv6-assessment.json).

An **8-vCPU / 32-GiB / 100-GB SSD disposable Linux/KVM host** is the NMT reference
acceptance target for sequential Free-profile tests through 2 CU / 8 GB RAM,
two small isolated guests, and the free build profile. It is a test target, not
a production sizing guarantee. Disk needs grow with actual restore/history tests.
A basic PostgreSQL SQL/config test can run on Linux with Docker, but only the
selected Kata/KVM path proves the promised isolation and durable mount behavior.
GitHub Actions is suitable for basic SQL checks; its runner must separately prove
KVM availability before being used for Kata acceptance.

On a candidate Linux host, these read-only commands gather the initial evidence:

```bash
uname -srmo
lscpu
stat -fc %T /sys/fs/cgroup
cat /sys/fs/cgroup/cgroup.controllers
ls -l /dev/kvm /dev/vhost-vsock
lsmod
free -b
df -B1
containerd --version
```

Expect `x86_64`, `cgroup2fs`, the required controllers/devices, and sufficient
capacity. Inspect access as the actual runtime service identity. These checks
are preflight evidence; the two-VM boot and enforcement tests below are still
required. Capture no credentials or customer data in the report.

Reserve the existing node and per-sandbox overhead floors from the numeric
catalog. For each individual PG instance, schedulable capacity must fit its
workload allocation plus overhead; capacity spread over multiple hosts cannot
serve one larger instance. As planning examples, **24 vCPU / 128 GiB** can fit
one paid 16-CU instance, and **80 vCPU / 384 GiB** can fit one paid 56-CU instance
under the current CPU/RAM reserve policy. These examples exclude other
workloads and do not establish disk/I/O performance or availability.

## PostgreSQL configuration and acceptance

Keep PostgreSQL **18.6**, pin its image digest when installing, and initialize a
new synthetic test cluster. The 0.25-CU / 1-GB tuning candidate in the catalog uses
128 MiB shared buffers, 1 MiB work memory, bounded maintenance/temp memory, and
reserved administration connections. This is ordinary PostgreSQL tuning, not
Neon's cache configuration. Connection count is not a promise that all sessions
can execute memory-heavy queries concurrently.
[PostgreSQL memory guidance](https://www.postgresql.org/docs/18/runtime-config-resource.html),
[connection reservations](https://www.postgresql.org/docs/18/runtime-config-connection.html).

After starting a disposable acceptance cluster, collect its actual settings:

```sql
SELECT version();

SELECT name, setting, unit
FROM pg_settings
WHERE name IN (
  'shared_buffers',
  'work_mem',
  'maintenance_work_mem',
  'max_connections',
  'reserved_connections',
  'superuser_reserved_connections',
  'min_wal_size',
  'max_wal_size',
  'wal_level',
  'fsync',
  'full_page_writes',
  'synchronous_commit'
)
ORDER BY name;
```

Keep `fsync`, `full_page_writes`, and `synchronous_commit` enabled. Retain at least
2 GiB protected system/WAL/recovery space in addition to customer storage; size
it upward from measured peaks. `max_wal_size` is a soft checkpoint target, not
a WAL disk cap. Continuous archiving failures, retained slots, long transactions,
temporary files, catalogs, and checkpoints must be covered by reserve alarms and
safe suspension. Bound archived history separately from the live WAL reserve.
[PostgreSQL WAL settings](https://www.postgresql.org/docs/18/runtime-config-wal.html).

Before advertising a profile, record evidence for:

1. **Host and isolation:** boot two distinct Kata VMs; inspect resolved runtime,
   guest and host cgroups; reject host sockets, devices, arbitrary mounts,
   sandbox grouping, management routes, and cross-project access.
2. **Resource limits:** verify the smallest PG workload has `cpu.max` equivalent
   to `25000 100000` and `memory.max=1000000000`; saturate CPU, memory, processes,
   and I/O, measure boot/steady peaks, and prove the host remains responsive.
3. **SQL and usable storage:** initialize, authenticate, migrate, transact, index,
   vacuum, and reconnect at the minimum profile. Store 1 GB of counted customer
   data beyond protected overhead, reject further growth safely, then verify
   existing data and administration/recovery access. Repeat memory/query mixes
   and connection exhaustion; an idle boot or `SELECT 1` is insufficient.
4. **Durability:** verify committed marker rows after clean restart and forced
   guest termination. Restore encrypted base backups plus archived WAL to named
   timestamps on another disposable instance, including key rotation and an
   archive outage. Prove a former writer cannot resume after fencing.
5. **Lifecycle and meters:** test idle suspension/wake, manual stop, owner
   quota suspension/reset, extension purchase, retries and lost
   acknowledgments. Reconcile size changes over time without double billing.
   Creating a resource or upgrading cannot reset consumed owner usage.
6. **Plan boundaries:** enforce per-resource and owner storage caps, plan-specific
   fixed/autoscaling sizes, the 8-CU range spread, history limits, snapshot caps,
   and shared owner entitlements. Test the largest size actually offered;
   keep all larger untested entries unavailable.

## What is needed now

Requirements and catalog work needs **no purchased server, production database,
payment credentials, or local WSL/Docker installation**. Actual acceptance needs
a disposable Linux target; complete runtime acceptance additionally needs usable
KVM. Selecting or provisioning that target is an execution step after this plan.

This workspace is currently Windows with Node/npm available and no installed
Linux, Docker, or PostgreSQL command environment found. No Linux boot, SQL,
quota, crash-recovery, or restore test has been run here. No workflow was pushed,
machine provisioned, or database deleted. Keep cleanup restricted to the
disposable PostgreSQL resources approved for these checks.
