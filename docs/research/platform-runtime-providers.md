# Platform runtime and provider research

Researched: **2026-11-07**. Merchant country: **India**. Settlement currency:
**INR**. No approved payment-provider account, enabled payment methods, sending
domain, registry permission, or object-storage account is assumed.

This is a research note, not an ADR, implementation plan, or production-readiness
claim. **Verified** below means supported by the cited official documentation,
source, or release metadata on this date. **Recommendation** means an NMT design
proposal. **Gate** means evidence still required from the real integration.
The later [PG and Linux decision](../platform-postgresql-and-linux.md) replaces
the original tiny PostgreSQL target with Neon-based PG hardware while retaining
one shared owner CU-hour pool and independently selected resource allocations.
The current [numeric catalog](../config/platform-defaults.v1.json) takes precedence
over earlier sizing recommendations in this research.

Only public, unauthenticated sources were consulted; no services were installed
or started and no accounts, deployments, or customer data were accessed.

## Requirements held fixed

The repository's [glossary](../../GLOSSARY.md),
[platform plan](../platform-extension.md), and
[ADRs 0001–0005](../adr/) were read. The relevant settled requirements are:

- The first release exposes production only, while retaining the complete
  frontend/backend/PostgreSQL/Jobs/MAAS vision and active TypeScript server Effect
  migration. This research does not reduce that scope.
- Every authenticated WorkOS user may execute arbitrary JavaScript/TypeScript.
  Each public build, service runtime, and task attempt requires its own VM or
  microVM boundary, separate credentials, and enforced resource/network limits.
  See [ADR 0002](../adr/0002-first-release-untrusted-workload-admission.md).
- Preserve OCI images and the source/build workflow. Preserve the Go node manager
  behind a restricted, versioned interface. Workloads receive neither the host
  Docker/containerd socket nor management/MAAS authority.
- The free FE/BE/task profile is **0.5 vCPU, 256 MB workload RAM, 256 MB usable
  writable customer data, 0.5 CU**. VM/kernel/runtime overhead, image storage,
  filesystem metadata, and PostgreSQL system/WAL headroom need separate physical
  reservations. Builds use distinct configured profiles. **This profile has not
  been tested by this research.** PostgreSQL now starts at **0.25 CU, 0.25
  vCPU of NMT workload quota, 1 GB RAM, and 1 GB usable data**, following the
  [current PG hardware mapping](../platform-postgresql-and-linux.md).
- Meter allocated CU size multiplied by running hours, including idle running
  compute, into the owner's pooled allowance. Monthly UTC subscriptions start
  and upgrade immediately with proration; downgrades/cancellations apply next
  period. CU-hour extensions are separate prepaid purchases, expire at reset by
  default, and retain their recorded configurable carry-forward terms. See
  [ADR 0004](../adr/0004-meter-cu-hours-and-suspend-exhausted-accounts.md).

## 1. Runtime: Kata/containerd/QEMU versus direct Firecracker

### Verified release and packaging baseline

These are the latest non-prerelease tags returned by the official release
endpoints when checked, not invented compatibility combinations:

| Component          | Stable family / observed tag           | Official evidence                                                                           |
| ------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------- |
| Kata Containers    | 4.3 / `4.3.1`, published 2026-10-21    | [Release and assets](https://github.com/kata-containers/kata-containers/releases/tag/4.3.1) |
| containerd         | 2.4 / `v2.4.2`, published 2026-10-13   | [Release and security fixes](https://github.com/containerd/containerd/releases/tag/v2.4.2)  |
| Direct Firecracker | 1.17 / `v1.17.0`, published 2026-09-10 | [Release](https://github.com/firecracker-microvm/firecracker/releases/tag/v1.17.0)          |
| BuildKit           | 0.34 / `v0.34.2`, published 2026-11-03 | [Release](https://github.com/moby/buildkit/releases/tag/v0.34.2)                            |

**Verified:** Kata `4.3.1`'s release manifest pins ordinary QEMU to `v11.0.1`
and Firecracker to `v1.17.0`; its containerd compatibility entries say minimum
`v2.2`, latest `v2.4`. These entries are more specific than the how-to's older
`containerd >= 1.7.0` statement. They justify evaluating containerd `v2.4.2` with
this Kata release, but do not certify an NMT host or workload.
[Kata 4.3.1 manifest](https://github.com/kata-containers/kata-containers/blob/4.3.1/versions.yaml),
[containerd how-to](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/how-to/containerd-kata.md).

**Verified:** Since Kata 4.0, `runtime-rs` is the default/recommended runtime.
The Go Kata runtime is deprecated and distributed separately. The ordinary
`kata-static-4.3.1-amd64.tar.zst` release includes runtime-rs, configurations,
composable guest images, and shared host components; the separate
`kata-go-static` archive is needed for the old Go shim/monolithic guest images.
The Rust shim is `/opt/kata/runtime-rs/bin/containerd-shim-kata-v2`; select the
packaged QEMU runtime-rs configuration explicitly. Preserving **NMT's Go node
manager** does not require selecting Kata's deprecated Go runtime.
[Pinned installation guide](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/installation.md),
[runtime-rs QEMU support](https://github.com/kata-containers/kata-containers/blob/4.3.1/src/runtime-rs/README.md).

**Recommendation:** Evaluate and pin the complete Kata `4.3.1` release bundle,
its bundled QEMU/guest components, containerd `v2.4.2`, and BuildKit `v0.34.2`.
Record asset digests, resolved configuration paths, kernel, agent, virtiofsd,
snapshotter, and host distribution/kernel in the tested bill of materials.
Do not independently substitute a newer system QEMU or infer that matching
major versions makes a supported bundle. Recheck security releases before the
eventual implementation pin.

### OCI compatibility, VM ownership, and Kubernetes independence

**Verified:** Kata implements the OCI runtime and containerd shim-v2 interfaces.
Its upstream how-to includes `ctr image pull` and `ctr run --runtime
io.containerd.kata.v2` examples; Kubernetes is not required for that path.
Release tarballs are also explicitly supported for non-Kubernetes installations.
CRI configuration settings do not automatically configure direct `ctr` calls:
the how-to documents explicit runtime configuration selection for that path.
[Architecture](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/design/architecture/README.md),
[direct containerd usage](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/how-to/containerd-kata.md),
[installation](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/installation.md).

**Verified:** Kata can place multiple containers inside one sandbox VM. The VM
boundary is therefore the **sandbox**, not automatically every container in
every integration. QEMU supports shared filesystems through virtio-fs and block
storage through virtio-blk/virtio-scsi; Firecracker's Kata integration lacks
virtio-fs, device hotplug, and CPU/memory hotplug.
[Sandbox architecture](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/design/architecture/README.md),
[virtualization and VMM capabilities](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/design/virtualization.md).

**Recommendation:** Give each build, service instance execution, and task attempt
a new sandbox identity and one independently owned VM. Never reuse a sandbox
across those boundaries or accept customer-supplied sandbox/grouping annotations.
Reject runtime fallback to runc. A retry creates a fresh VM even when it uses the
same immutable job release. The Go adapter must assert the effective shim, VM
identity, allowed mounts, image digest, and resource limits before admitting work.
These restrictions implement [ADR 0002](../adr/0002-first-release-untrusted-workload-admission.md).

**Verified:** Direct Firecracker consumes a guest kernel and a root filesystem
image and exposes a VM-management API over a Unix socket. Its getting-started
example creates an ext4 rootfs; its machine API takes integer vCPU counts, with
a minimum of one. It is not itself the OCI image unpacker, container lifecycle
adapter, or persistent-volume manager. Production requires its jailer or
equivalent restrictions and patched host/guest kernels and microcode.
[Getting started](https://github.com/firecracker-microvm/firecracker/blob/v1.17.0/docs/getting-started.md),
[machine API](https://github.com/firecracker-microvm/firecracker/blob/v1.17.0/src/firecracker/swagger/firecracker.yaml),
[production setup](https://github.com/firecracker-microvm/firecracker/blob/v1.17.0/docs/prod-host-setup.md).

**Inference/recommendation:** Direct Firecracker is feasible, but NMT would own
OCI-to-rootfs conversion, guest init/agent, image configuration translation,
network setup, block attachments, supervision, and recovery. Kata/QEMU already
provides more of that integration and is the better initial fit for ordinary OCI
apps, PostgreSQL, and persistent data. Do not adopt direct Firecracker solely on
an advertised small VMM footprint; that excludes guest and workload costs.

### Fractional CPU and memory accounting

**Verified:** Kata runtime-rs uses workload limits plus configured guest overhead
for static VM sizing. Fractional vCPU totals round upward to an integer at boot,
with at least one vCPU. `overhead_memory` covers guest overhead, while host shim,
VMM, and helper costs need additional accounting. Upstream explicitly says there
is no universally correct overhead value and calls for deployment-specific
measurement. The QEMU runtime-rs template exposes these settings.
[Overhead sizing](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/how-to/how-to-size-sandbox-overhead-runtime-rs.md),
[QEMU runtime-rs configuration](https://github.com/kata-containers/kata-containers/blob/4.3.1/src/runtime-rs/config/configuration-qemu-runtime-rs.toml.in).

**Verified:** A Linux cgroup-v2 `cpu.max` quota is a bandwidth limit expressed as
maximum CPU time per period; `cpu.weight` is a relative weight. VM vCPU count and
a workload's fractional CPU-time limit are different controls. Kata's CPU design
also derives sizing from quota/period, rounding for VM topology.
[Linux CPU controller](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html#cpu-interface-files),
[Kata CPU handling](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/design/vcpu-handling-runtime-rs.md).

**Recommendation:** Represent the free CPU limit as 500 millicores and enforce a
quota equivalent to `50000 / 100000` microseconds for customer processes. The VM
will expose an integer CPU topology; “0.5 vCPU” describes the enforced allocation,
not half a virtual processor. Reserve guest/host CPU overhead separately and
bound the complete host sandbox as well. A whole-VM cap of 0.5 CPU would also
throttle guest housekeeping and must not silently replace a 0.5-CPU workload
allocation. Inspect both guest and host cgroups under saturation; neither a CPU
weight nor an integer VM count establishes the requested limit by itself.

**Recommendation:** For free FE/BE/tasks, enforce the 256 MB workload memory cgroup independently of
the VM's larger guest memory. Reserve workload RAM + measured guest overhead +
measured host overhead and page-cache/headroom costs in the physical ledger.
Keep static sandbox sizing initially; use replacement VMs for profile changes.
Do not set the whole VM or its host memory limit to 256 MB and describe the
remainder as 256 MB available to the workload. Publish exact byte values for
“MB” before implementation; Kata's configuration uses MiB, so conversion and
rounding must be explicit. No numerical overhead reservation is validated here.

### Images and durable volumes

**Verified:** QEMU can expose container root filesystems and mounts using
virtio-fs, or eligible dedicated block-backed storage using a block driver.
Kata warns against passing a snapshotter device into a guest when that device
also contains host/other-guest files. Kata also has documented OCI/runtime
differences; host networking is unsupported and must not be enabled.
[QEMU runtime-rs storage configuration](https://github.com/kata-containers/kata-containers/blob/4.3.1/src/runtime-rs/config/configuration-qemu-runtime-rs.toml.in),
[upstream QEMU snapshotter safety warning](https://github.com/kata-containers/kata-containers/blob/4.3.1/src/runtime/config/configuration-qemu.toml.in),
[limitations](https://github.com/kata-containers/kata-containers/blob/4.3.1/docs/Limitations.md).

**Recommendation:** Begin with containerd's ordinary OCI image workflow and a
tested overlayfs/virtio-fs path for immutable image content. Allocate persistent
data independently of the container snapshot: initially use one dedicated
quota-controlled filesystem per database/service instance, exposed through an
approved virtio-fs mount and volume ID. A block-volume path is supported in principle, but the
specific containerd snapshotter/device handoff and PostgreSQL fsync behavior
remain gates. No arbitrary host path or shared storage pool device reaches a VM.

The per-profile customer-data allowance (256 MB for free apps, now 1 GB for
minimum PG) must remain usable after image layers,
filesystem metadata, guest OS, PostgreSQL catalogs/system files, WAL, temporary
files, and emergency recovery reservations are accounted for. Define which bytes
are customer data and enforce the boundary without letting SQL place user data
in a protected reserve. Merely making a disk equal to the usable data quota or moving `pg_wal` does not
prove this contract. R2 below is for objects and backups, not a mounted live
PostgreSQL data directory. These are NMT design requirements derived from the
[plan's database and capacity sections](../platform-extension.md).

### Isolated BuildKit: feasible candidate, explicit limitations

**Verified:** Standalone BuildKit has its own daemon/client, supports an OCI
worker, Dockerfile frontend, OCI archive output, and registry image output; a host
Docker socket is not required. Rootless mode is documented. Its rootless
snapshotter depends on guest kernel capabilities; the native snapshotter is an
available fallback. Rootless build networking uses `network.host` relative to
the builder's namespace. Containerized examples relax seccomp/AppArmor/system
path restrictions, and upstream discourages `--oci-worker-no-process-sandbox`
because build steps can attack daemon processes and leave surviving processes.
[BuildKit 0.34.2](https://github.com/moby/buildkit/blob/v0.34.2/README.md),
[rootless requirements and warnings](https://github.com/moby/buildkit/blob/v0.34.2/docs/rootless.md).

**Recommendation:** One disposable Kata/QEMU VM per build, running a pinned
BuildKit OCI worker inside the guest; first test rootless mode with process
sandboxing retained and a native snapshotter on dedicated scratch storage.
Export an OCI archive to an execution-scoped artifact endpoint; a separate trusted
publisher pushes the approved image. Do not mount host Docker/containerd sockets
or share a multi-owner BuildKit daemon/cache. Use larger configured build
profiles rather than the 256 MB service profile.

**Compatibility limit/gate:** Nesting rootless BuildKit inside a Kata container
is not established merely by combining two supported products. Verify guest
user namespaces, subuid/subgid mapping, mount/proc permissions, seccomp, guest
cgroups, snapshotter operations, DNS, and teardown. Rootless `network.host`
must resolve only to the isolated builder namespace; enforce egress at the VM's
host-side network interface. It does not authorize Kata host networking.
Do not copy `docker run --privileged` examples onto the workload host, disable
host-wide security controls, or silently use `--oci-worker-no-process-sandbox`.
If this candidate fails, evaluate a purpose-built builder guest with guest-only
mount authority as an explicit adapter change and repeat the security tests;
public builds remain blocked meanwhile.

### Concrete initial runtime recommendation

Use dedicated Linux/KVM workload hosts, containerd 2.4.2, Kata 4.3.1 runtime-rs,
and its bundled QEMU stack; no Kubernetes requirement. Keep the Go node manager
as the only node-local authority for a versioned allowlist of start/inspect/stop,
bounded logs, approved volume attachment, and capability-report operations.
Use authenticated private transport and immutable execution/ownership IDs.
TypeScript orchestration and provider adapters remain Effect services; the
runtime change does not replace the required server migration or MAAS work.
This follows the [restricted-interface requirements](../platform-extension.md)
and the cited Kata/containerd capabilities; it is a candidate awaiting the gates
below, not permission to open public admission.

## 2. Razorpay: India/INR billing with NMT-owned entitlements

### Verified capabilities and incompatibilities

**Verified:** Razorpay Subscriptions is available in India and supports plans,
recurring collection, and payment webhooks. INR settlement is documented;
settlement requires KYC approval, account activation, and captured payments.
Availability is not evidence that this merchant has been approved or that any
particular method is enabled.
[Subscriptions](https://razorpay.com/docs/payments/subscriptions/),
[settlement prerequisites](https://razorpay.com/docs/payments/settlements/).

**Verified:** A subscription accepts `start_at` as a Unix timestamp; omitting it
starts after authorization. Creation also documents an `addons` array for an
upfront authorization-transaction charge in the plan currency. Future starts
can separate authorization from recurring billing. Neither field proves that
every renewal settles at exactly 00:00 UTC or implements NMT's partial-month
allowance policy.
[Creation API](https://razorpay.com/docs/api/payments/subscriptions/create-subscription),
[future starts/upfront charges](https://razorpay.com/docs/payments/subscriptions/create).

| Method      | Verified constraint                                                                                                                                                                                                         | Consequence for NMT                                                                                                                                                                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cards       | Update guide says domestic-card subscriptions can change only their linked offer, at cycle end. Eligible other card flows support immediate/cycle-end updates; failed extra collection leaves the subscription unchanged.   | A “cards only” launch does **not** solve Indian plan upgrades through in-place updates. [Update rules](https://razorpay.com/docs/payments/subscriptions/update)                                                                                                                                     |
| UPI AutoPay | No subscription updates or additional subscription charges. Current supported-method page distinguishes mandate creation up to ₹1,00,000 from frictionless debit limits: ₹15,000 generally and higher BFSI-specific limits. | Use separately authorized changes/payments; do not apply financial-services limits to a PaaS merchant. Check actual checkout eligibility. [FAQ](https://razorpay.com/docs/payments/subscriptions/faqs), [method limits](https://razorpay.com/docs/payments/subscriptions/supported-payment-methods) |
| eMandate    | Subscription updates are unsupported. Official FAQ source describes registration/payment delays and bank-calendar adjustments.                                                                                              | Cannot promise an immediate successful debit; treat mandate registration and payment capture as different facts. [FAQ](https://razorpay.com/docs/payments/subscriptions/faqs), [official FAQ source](https://github.com/razorpay/markdown-docs/blob/master/payments/subscriptions/faqs.md)          |

**Verified:** The update API exposes `schedule_change_at=now|cycle_end`. The
update guide's immediate-proration examples use day-based arithmetic, and it
documents a minimum difference of 50 currency subunits. Changing billing
frequency can also change the billing anchor. These behaviors are not proof of
NMT's exact UTC-calendar proration contract.
[Update API](https://razorpay.com/docs/api/payments/subscriptions/update-subscription),
[proration guide](https://razorpay.com/docs/payments/subscriptions/update).

**Documentation conflict:** The current FAQ calls Add-Ons deprecated, while the
current create API and creation guide still describe upfront `addons`. Do not
base compute extensions or essential immediate-start charges on an assumed live
add-on feature. Verify initial upfront support with the enabled merchant/method
if ever used; ordinary one-time Orders avoid this ambiguity.
[FAQ deprecation](https://razorpay.com/docs/payments/subscriptions/faqs),
[creation API](https://razorpay.com/docs/api/payments/subscriptions/create-subscription).

**Verified:** Subscription upfront/subsequent payments are documented as
auto-captured, while the token authorization payment is refunded. Mandate
authentication therefore is not the paid-tier payment. UPI scheduled debits can
complete later on the scheduled IST date, with retries extending to T+1. The
FAQ also contains older/simpler UPI limits than the dedicated method page;
use the detailed current method matrix and real checkout tests, not a universal
limit inferred from one FAQ sentence.
[Capture and timing FAQ](https://razorpay.com/docs/payments/subscriptions/faqs),
[method matrix](https://razorpay.com/docs/payments/subscriptions/supported-payment-methods).

### Recommended concrete collection workflow

**Recommendation:** Use Razorpay as payment/mandate infrastructure and keep
calendar periods, proration, CU grants, and subscription entitlement authoritative
in NMT. Begin with enabled cards and UPI; leave eMandate unavailable until its
delayed collection path passes the same tests. This is a payment-method choice,
not a reduction in the platform's first-release feature scope.

1. **Quote and persist first.** Create an immutable local purchase/change ID
   binding owner, plan version, INR paise amount, UTC effective time, period end,
   CU grant, expiry, and extension carry-forward terms. Calculate partial-month
   charges and incremental included CU-hours using remaining seconds divided by
   actual seconds in that UTC calendar month; version the rounding policy.
   Preserve already-consumed usage. Expire quotes at the reset boundary and
   explicitly reconcile late captures instead of granting expired allowance.
2. **Immediate start:** collect the partial current month through a server-created
   Razorpay Order and Standard Checkout. Grant the immediate entitlement only
   after verified capture. Separately authorize a monthly fixed-price provider
   subscription whose first `start_at` targets the next UTC month boundary.
   Show these as distinct current-period payment and future renewal consent;
   define recovery if the first succeeds and mandate setup fails. The documented
   primitives are [Orders/Checkout](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps)
   and [future-start subscriptions](https://razorpay.com/docs/api/payments/subscriptions/create-subscription).
3. **Immediate upgrade:** collect the locally calculated remaining-period delta
   with a separate Order. After capture, change current profile eligibility and
   grant only the incremental prorated included allowance. For domestic cards,
   UPI, and eMandate, obtain fresh authorization for a replacement subscription
   at the next renewal amount. Retire the old future collection in a durable,
   reconciled handoff. Never leave two intended renewal mandates charging the
   same owner/period. If replacement setup fails, keep the paid current-period
   upgrade and expose that renewal needs authorization; do not silently promise
   a higher automatic renewal. Replacement is an NMT workflow assembled from
   [create](https://razorpay.com/docs/api/payments/subscriptions/create-subscription)
   and [cancel](https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription),
   required because of the [update restrictions](https://razorpay.com/docs/payments/subscriptions/update).
4. **Downgrade/cancel:** record next-period entitlement changes immediately but
   retain current paid rights until the UTC boundary. Cancel old future
   collections using the tested provider state-appropriate operation; authorize
   a replacement lower-price mandate for a downgrade where in-place updates are
   unavailable. Provider cancellation and local entitlement expiry are distinct.
   In particular, do not assume cycle-end cancellation is valid for a mandate
   that has not started. Test authenticated/future-start/active states separately.
   [Cancellation API](https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription).
5. **Compute extension:** use a separate one-time Order, with no subscription-plan
   mutation and no add-on dependency. Fulfill into an extension ledger retaining
   purchased CU-hours and their original expiration/carry-forward terms. Consume
   included allowance first. A reset must not recreate or double-grant an
   extension. [One-time payment primitive](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps),
   [NMT allowance policy](../adr/0004-meter-cu-hours-and-suspend-exhausted-accounts.md).
6. **Renewal and collection timing:** NMT resets periods at 00:00 UTC independently
   of asynchronous collection. A captured renewal is allocated once to its
   intended period, even if its webhook arrives late. Without approved grace or
   advance-payment policy, suspend paid eligibility when the prior paid period
   ends until renewal capture is verified. Do not move quota reset to IST or
   grant paid CU-hours on `subscription.authenticated` merely to hide a collection
   delay. Exact anchor behavior and a non-disruptive collection policy remain
   launch gates.

**Important limitation:** This is workable with customer checkout/re-authorization
on changes. It does not provide transparent automatic in-place upgrades across
Indian methods. Provider creation/cancellation and local entitlement commits
are not one atomic operation; retain transition state, reconcile lost responses,
and handle duplicate/late charges and refunds. Do not claim generic idempotency
headers on every Razorpay API or blindly retry a timed-out create/cancel call.

### Signed, idempotent fulfillment

**Verified:** Subscription Checkout verification uses HMAC-SHA256 over
`payment_id + "|" + server_saved_subscription_id` with the API secret.
One-time Checkout uses the server-created order ID and payment ID in its own
documented verification flow. A subscription ID must not be substituted into
the Order verification recipe or trusted just because a browser returns it.
[Subscription verification](https://razorpay.com/docs/payments/subscriptions/integration-guide),
[one-time verification](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps).

**Verified:** Webhooks carry `X-Razorpay-Signature`, calculated over the raw body
with the webhook secret. Duplicate events are expected; use
`x-razorpay-event-id`. Events can arrive out of order. Failed webhook delivery is
retried with exponential backoff for 24 hours; critical flows may also reconcile
through the payment API.
[Webhook verification/order/idempotency](https://razorpay.com/docs/webhooks/validate-test),
[delivery/reconciliation guidance](https://razorpay.com/docs/webhooks/best-practices).

**Recommendation:** Verify signatures before accepting an event into a durable
inbox; return success only after persisting it. Resolve owner and purchase from
server records, then verify provider object, live/test mode, captured state,
currency, exact amount, and intended order/subscription/invoice. Apply the inbox
event and allowance transaction with unique constraints on both provider event
ID and the underlying payment/entitlement grant, so callback plus webhook plus
reconciliation cannot triple-fulfill. Treat authorization/token charges,
failed/pending invoices, refunds, and disputes as explicit states. Use outbox
work for email and resumption. A checkout redirect alone never grants quota.

### Stripe India: limited fallback assessment

**Verified:** Stripe says new Indian businesses cannot self-sign-up normally;
they must request an invitation. No invitation/account is stated here.
[Official India availability notice](https://support.stripe.com/questions/stripe-accounts-are-invite-only-in-india).

**Recommendation:** Do not substitute Stripe in the initial provider set or assume
it removes Indian recurring-payment constraints. Reopen only if Razorpay rejects
this merchant/workflow or the required user experience cannot accommodate fresh
authorization, and only after eligibility is established. No account was accessed
and no onboarding action was taken.

## 3. Resend transactional notifications

### Verified interface and availability limits

**Verified:** Resend provides a send-email API and requires a domain the sender
owns and verifies. The setup guide requires its generated DKIM/SPF DNS records
and then recommends DMARC. Verification is separate for each sending subdomain.
API keys can be restricted to sending access and a domain. Resend explicitly
documents immediate production access without a separate approval process;
account setup, domain verification, and applicable limits still need validation.
[Send API](https://resend.com/docs/api-reference/emails/send-email),
[domain setup](https://resend.com/docs/add-a-domain),
[API-key scopes](https://resend.com/docs/api-reference/api-keys/create-api-key),
[domain restrictions](https://resend.com/docs/dashboard/api-keys/introduction),
[production access](https://resend.com/docs/knowledge-base/does-resend-require-production-approval).

**Verified:** The documented sending regions are US, Ireland, São Paulo, and
Tokyo; India is not a listed sending region. Region choice controls sending,
not account-data residency: Resend documents account data/metadata/log storage
in the United States. These docs establish a usable transactional-email product,
not an already configured NMT account/domain or India-only data residency.
[Regions and residency](https://resend.com/docs/dashboard/domains/regions).

**Verified:** `POST /emails` supports `Idempotency-Key`, retained for **24 hours**.
`email.sent` means successful API acceptance/attempted delivery, while
`email.delivered` means delivery to the recipient's mail server, not proof that
the owner read the message. Bounce, delayed, failed, and complaint events exist.
[Idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys),
[event meanings](https://resend.com/docs/webhooks/event-types).

**Verified:** Resend webhook verification uses the raw request body, signing
secret, and Svix ID/timestamp/signature headers. Webhook delivery retries use
backoff and can be manually replayed; persistently failing endpoints can be
disabled. This is recovery for notification events, not automatic re-sending of
an arbitrary email API request.
[Signature verification](https://resend.com/docs/webhooks/verify-webhooks-requests),
[retries/replays](https://resend.com/docs/webhooks/retries-and-replays).

### Recommended durable interface

Use one verified transactional subdomain and a domain-restricted sending key,
kept in the notification service rather than customer VMs. Implement an Effect
notification service whose operation records a durable outbox intent and returns
its ID. Bind a unique notification ID to recipient, template version, and
immutable rendered content/hash; do not rely on a detached Promise.

The dispatcher leases the intent, sends the same ID as Resend's idempotency key,
and records the provider email ID, attempts, and accepted/delivered/failed states.
Retry transient failures with bounded backoff; deduplicate verified webhook
events by their Svix ID. Keep app-side deduplication records beyond 24 hours.
If a send outcome is unknown after the provider's 24-hour window, reconcile via
known email IDs/events or operator recovery instead of blindly issuing another
send. **Inference:** the retention window cannot provide end-to-end exactly-once
delivery across an arbitrarily long crash/lost-response interval. Document that
limit rather than calling a database outbox an infinite provider guarantee.

Keep compatibility holds visible and actionable in the dashboard even if email
bounces; receiving/opening email never acknowledges compatibility. Gate real
sends to representative recipient domains, DNS verification, signature rejection,
timeouts, unknown outcomes, duplicate events, and dispatcher crash recovery.
These recommendations implement [ADR 0003](../adr/0003-pinned-task-runs-with-compatibility-holds.md)
and the [plan's durable-notification requirement](../platform-extension.md).

## 4. Private OCI registry and off-host object storage

### Harbor versus retaining GHCR

**Repository observation:** Current publication explicitly authenticates to
`ghcr.io` in [publish-image.ts](../../apps/worker/src/deployment/publish-image.ts),
and [execute-deployment.ts](../../apps/worker/src/deployment/execute-deployment.ts)
constructs GHCR image references. This proves an existing integration path,
not current account permission or safe public-build credential handling.

| Choice | Verified capabilities/limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Initial recommendation                                                                                                                                                              |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GHCR   | Stores OCI/Docker images with package visibility and granular access control. External authentication uses classic PATs with package scopes; Actions has `GITHUB_TOKEN`. Private reads need authority. [Registry docs](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)                                                                                                                                                                                                        | Retain private GHCR, with registry credentials exclusively in trusted publisher/puller processes. No broad PAT inside an untrusted build.                                           |
| Harbor | Project robot accounts have project-bounded permissions, expiry, and secret rotation; push requires pull permission too. Stable release observed: `v2.14.6`. Compose deployment is supported without Kubernetes, but upstream lists a 2-CPU/4-GB/40-GB minimum. [Robot accounts](https://goharbor.io/docs/2.14.0/working-with-projects/project-configuration/create-robot-accounts/), [release](https://github.com/goharbor/harbor/releases/tag/v2.14.6), [requirements](https://goharbor.io/docs/2.14.0/install-config/installation-prereqs/) | Adopt only if direct project-scoped robot credentials or self-hosted registry policy becomes necessary; reserve it as management infrastructure, never inside a customer's profile. |

**Recommendation:** GHCR is the smaller initial change because NMT already has
that path. Separate read-only node pull authority from trusted push authority;
omit deletion scope from both. Use an explicitly private package policy and
digest-pinned releases. A classic PAT's scope is not an execution-scoped token:
its effective reach also depends on the identity's package access. Minimize that
access and keep it out of customer-controlled code. These controls are based on
the [GHCR authentication/permission model](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).

Build VMs export OCI artifacts; a trusted publisher receives only an approved
execution artifact and target repository, validates bounded content/digests, and
pushes. Node managers pull approved digests before launching customer code.
Protect the publisher's image parser, filesystem extraction, network targets,
and credential forwarding against hostile artifacts. This broker is required
implementation work, not a capability GHCR supplies automatically. If credentials
must be handed directly to every builder instead, reconsider Harbor project
robots rather than exposing a shared GHCR PAT.

### Cloudflare R2 through its S3-compatible API

**Verified:** R2 supports S3-compatible object operations, but not all S3
features. Its matrix includes object get/put/list/delete and multipart upload;
it marks bucket versioning, bucket policies, ACLs, AWS KMS-specific server-side
encryption fields, and S3 Object Lock APIs/headers unsupported. Do not assume an
AWS backup/registry client's complete S3 feature set works unchanged.
[Exact API compatibility matrix](https://developers.cloudflare.com/r2/api/s3/api/).

**Verified:** R2 buckets are private by default. Public custom-domain and `r2.dev`
access are opt-in. S3 credentials can have object-read-only or object-read/write
permissions scoped to selected buckets. Temporary credentials can restrict
operations and paths with expiration and cannot exceed parent permissions.
[Public-access defaults](https://developers.cloudflare.com/r2/buckets/public-buckets/),
[API-token permissions](https://developers.cloudflare.com/r2/api/tokens/),
[temporary-credential scopes](https://developers.cloudflare.com/r2/api/s3/temporary-credentials/).

**Verified:** Presigned URLs grant a specific operation on an object and behave
as bearer tokens reusable until expiry. They work on the R2 S3 endpoint, not
custom domains; presigned HTML form `POST` uploads are unsupported. Cloudflare's
SDK examples use an account endpoint and region `auto`.
[Presigned URL constraints](https://developers.cloudflare.com/r2/api/s3/presigned-urls/),
[JavaScript S3 SDK configuration](https://developers.cloudflare.com/r2/examples/aws/aws-sdk-js-v3/).

**Verified:** R2 offers its own bucket-lock rules preventing overwrites/deletion
for a retention interval, separately from the unsupported AWS S3 Object Lock
interface. R2 also encrypts stored objects and transport; provider-managed
encryption does not put backup key custody under NMT's sole control.
[R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/),
[data security](https://developers.cloudflare.com/r2/reference/data-security/).

**Recommendation:** Use private R2 buckets for artifacts, task payloads/results,
and encrypted backup objects. Keep backups in a separate bucket and credential
domain from transient artifacts. Leave public domain/`r2.dev` access disabled.
Authorize tenant ownership in NMT before generating a short-lived one-object
URL or narrow temporary credential. A prefix name alone is not authorization.
Never deliver a parent/account API token to a workload. Avoid delete authority
for workload uploads; where a credential preset is broader, use a presigned PUT
or a tested action-scoped temporary credential instead.

Use immutable object names, bounded sizes, content hashes, and a database manifest
that becomes committed only after successful upload verification. A signed URL
does not itself impose NMT's total upload quota or make a write single-use;
enforce bounds in an upload broker/finalization path. Handle multipart aborts and
retention cleanup as owned operations. Encrypt backups before upload with keys
kept outside R2 and ordinary database backups, and test restoration with rotated
keys. R2 bucket locks can protect a separately approved retention interval, but
do not claim AWS versioning or immutable retention against an account
administrator able to change lock configuration.

Keep R2 separate from the initial GHCR image registry. No finding here establishes
Harbor's distribution S3 driver compatibility with R2; that would need separate
multipart, checksum, range, deletion/GC, and recovery tests before adoption.

## 5. Remaining real-test and decision gates

**No runtime, PostgreSQL, payment, email, registry, or storage integration tests
were performed in this research.** Documentation establishes candidate
capabilities only. Public admission remains closed until the repository's full
security/release gates pass, including independent security assessment.

| Gate                            | Required evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host/package admission          | On chosen Linux/KVM hardware, verify acceleration, architecture, packaged shim/QEMU/kernel/agent/helper versions and checksums, actual resolved config, supported cgroup controllers, network policy, and fail-closed behavior. Windows repository access is not Linux workload-host validation.                                                                                                                                                                       |
| Boundary and escape resistance  | Prove distinct VM identity for simultaneous builds/services/task attempts and retries; reject grouping/runtime/mount overrides; deny host sockets/devices, management/MAAS/metadata networks, and other owners' credentials/data. Test compromised workload and worker scenarios.                                                                                                                                                                                      |
| Free CPU/RAM profile            | Verify guest workload quota/memory limit and whole-host sandbox bounds under fork/allocation/CPU/I/O stress; measure guest and host overhead, page cache, boot peaks, and steady-state cost without stealing the advertised workload RAM. Confirm free FE/BE/tasks remain 0.5 CU and minimum PG is separately allocated at 0.25 CU within the same owner pool.                                                                                                         |
| PostgreSQL and usable storage   | Pin the PostgreSQL image/version in the tested bill of materials. On the actual Kata runtime, demonstrate real read/write SQL, tuned connections/shared memory, 1 GB usable PG customer data beyond protected overhead, followed by every larger offered profile, safe quota exhaustion, fsync/crash recovery, WAL growth/checkpoint/recovery headroom, backup/restore, suspension/resumption, replacement, and node-loss fencing. No claim of support before passing. |
| BuildKit                        | Real JS/TS/framework Dockerfiles and native dependencies; guest userns/mount/proc/cgroup behavior; no privileged host builder/socket; network isolation; bounded scratch/cache/logs; cancellation, leftover-process cleanup, malicious frontends, secret leakage and cross-owner cache tests.                                                                                                                                                                          |
| Metering and reconciliation     | Owner-wide CU-size × running-hours ledger across services/databases/builds/task attempts, idle time, VM boot/stop transitions, lost worker acknowledgments, UTC reset, preserved consumed usage, extension expiry/carry-forward snapshots, and no charge/grant duplication.                                                                                                                                                                                            |
| Razorpay eligibility and timing | Merchant approval/enabled methods, INR capture/settlement, future-start monthly anchor across UTC/IST boundaries and month lengths, partial-month collection, change handoff, minimum-charge rounding near reset, cancellation state restrictions, mandate revocation, duplicate debits/refunds, and delayed/failed renewals. Test mode plus later explicitly authorized live end-to-end verification are required; neither was performed here.                        |
| Fulfillment resilience          | Invalid signature, wrong amount/currency/owner/mode, replay/out-of-order events, callback/webhook race, lost API response, expired quote, late capture after reset, refund/dispute, durable inbox/outbox crash, and reconciliation after webhook retries stop.                                                                                                                                                                                                         |
| Resend                          | Verified sending domain, actual allowed sending, representative delivery/bounce cases, signed events, API timeout with unknown outcome, 24-hour dedupe expiry, durable outbox recovery, and visible holds when email fails.                                                                                                                                                                                                                                            |
| Registry and R2                 | Real private publish/pull by digest, negative permission/tenant tests, revoked/expired credentials, artifact validation, multipart failure/abort, SDK compatibility/checksums/range reads, object privacy, quota/retention, encrypted backup restore on another host with recovery keys.                                                                                                                                                                               |

The research identified the following decision points. Their selected defaults
are now recorded in [the concrete baseline](../platform-runtime-and-limits.md)
and [numeric catalog](../config/platform-defaults.v1.json):

1. **Payment experience selected:** separate immediate payments and fresh mandate
   authorization for restricted Indian plan changes. Native Razorpay proration
   is not assumed. Real merchant/product approval remains an external activation
   requirement; no account was accessed or verified.
2. **Renewal gap policy selected:** 48-hour renewal-only grace for an eligible
   previously paid subscription, with provisional included allowance and a
   single consumed-usage ledger. A UTC reset is not treated as a captured debit.
3. **Defaults selected, evidence still required:** the catalog fixes decimal
   product byte units, numerical plan/build limits, overhead floors, retention,
   and shutdown bounds. Actual Linux/KVM hosts, measured overhead, sender DNS,
   account/bucket permissions, recovery keys, and real integration tests remain
   operational inputs rather than facts established by this research.

## Recommended decisions and official source URLs

- **Runtime:** Kata **4.3.1 runtime-rs + bundled QEMU** with containerd **2.4.2**,
  one sandbox VM per execution boundary. Keep the restricted Go node manager.
  Defer direct Firecracker pending a demonstrated need for custom VM plumbing.
  [Kata release](https://github.com/kata-containers/kata-containers/releases/tag/4.3.1),
  [packaged versions](https://github.com/kata-containers/kata-containers/blob/4.3.1/versions.yaml),
  [containerd release](https://github.com/containerd/containerd/releases/tag/v2.4.2).
- **Builds:** BuildKit **0.34.2** in a disposable VM, with OCI export and trusted
  publication; nested rootless operation remains a real-test gate.
  [Release](https://github.com/moby/buildkit/releases/tag/v0.34.2),
  [rootless constraints](https://github.com/moby/buildkit/blob/v0.34.2/docs/rootless.md).
- **Payments:** Razorpay **Orders + fixed monthly Subscriptions**, with NMT-owned
  UTC entitlement/proration ledgers and replacement authorization on restricted
  plan changes. The selected grace policy is in the concrete baseline; merchant
  approval and actual integration validation remain activation gates.
  [Create](https://razorpay.com/docs/api/payments/subscriptions/create-subscription),
  [update restrictions](https://razorpay.com/docs/payments/subscriptions/update),
  [webhook validation](https://razorpay.com/docs/webhooks/validate-test).
- **Email:** Resend, a verified transactional subdomain, scoped key, durable
  outbox/inbox, and explicit unknown-outcome recovery after its 24-hour window.
  [Domain setup](https://resend.com/docs/add-a-domain),
  [idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys).
- **Images and objects:** retain **private GHCR** behind trusted publisher/puller
  interfaces; use **private Cloudflare R2** for artifacts/payloads and separately
  encrypted off-host backups. Harbor is a scoped-credential alternative, not an
  additional initial service.
  [GHCR permissions](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry),
  [Harbor robots](https://goharbor.io/docs/2.14.0/working-with-projects/project-configuration/create-robot-accounts/),
  [R2 compatibility](https://developers.cloudflare.com/r2/api/s3/api/),
  [R2 scoped temporary access](https://developers.cloudflare.com/r2/api/s3/temporary-credentials/).
