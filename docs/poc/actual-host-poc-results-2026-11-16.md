# Actual-host POC results

> **December 22 review.** [Implementation #36](https://github.com/nmt-solutions/nmt-paas/issues/36)
> can proceed. [#27](https://github.com/nmt-solutions/nmt-paas/issues/27) gates
> release through [#122](https://github.com/nmt-solutions/nmt-paas/issues/122).
> The matrix below preserves the November observations. For current decisions,
> see the [activation checklist](../specs/story-1-agent-validation.md#activation-and-release).
> P19 reporting is complete. The old requirement that every core test pass
> before implementation is deprecated. No profile or integration was activated.

Executed by the Codex agent on **2026-11-16**, starting approximately **13:34 UTC**.
The supplied actual host runs Ubuntu **26.04.1**, kernel **7.0.0-43-generic**,
with an i5-10400F, **16,069,545,984 RAM bytes** and a 240 GB SATA SSD.
The [initial inventory](actual-host-preflight-2026-11-16.md) records the earlier
read-only preflight; installations and tests described here happened afterward.
Private SSH endpoint, host-key record and credentials remain outside the repo.

**The aggregate POC gate [#27](https://github.com/nmt-solutions/nmt-paas/issues/27)
must remain open.** Real runtime/build/SQL/recovery primitives worked, but native
PID enforcement in the selected unpatched runtime and usable storage quotas still
fail; an isolated patched PID candidate now passes its bounded regression.
The earlier allowed-IPv6
failure was resolved on 2026-11-17 through startup readiness synchronization. The
user accepted the already-tested Ubuntu 26.04.1 LTS x86_64 / kernel
7.0.0-43-generic baseline on 2026-11-16 (host-baseline revision 2026-11-16.1).
P01 now passes; no Ubuntu 24.04 retest is required. The separate resource/profile
failures still prevent aggregate acceptance. No physical-host reboot or reimage was performed.

## November acceptance matrix

The [machine-readable assessment](evidence/2026-11-16-actual-host/poc-status.json)
contains each POC's UTC assessment, evidence paths, owner and next action.
PASS describes the bounded prerequisite POC, not completed platform UI behavior.
Subsequent product stories retain the approved UI end-to-end acceptance boundary.

| POC | Status  | Observed result / acceptance gap                                                                                          |
| --- | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| P00 | PASS    | SSH identity, sudo, inventory and owned test area verified.                                                               |
| P01 | PASS    | User accepted Ubuntu 26.04.1 / 7.0.0-43-generic; existing real KVM/Kata boot evidence passes.                             |
| P02 | FAIL    | Independent CPU/RAM worked; minimum profiles fail remaining PID/usable-storage checks. Every catalog entry is classified. |
| P03 | FAIL    | CPU/OOM/FD/I/O/log/deadline components passed; native guest PID limit failed.                                             |
| P04 | PASS    | Bounded IPv6 readiness guard fixed startup timing; two full dual-stack allow/deny runs passed and fixtures drained.       |
| P05 | FAIL    | Real rootless FE/BE/TS builds and cancellation passed; exact 2 GB scratch/full profile acceptance incomplete.             |
| P06 | PASS    | Explicit synthetic secret consumed; absent from real image/cache; foreign guest had no build/management paths.            |
| P07 | FAIL    | Encryption, flush and crash recovery worked; exact usable bytes and wrong-volume authorization not accepted.              |
| P08 | PASS    | Real minimum-PG SQL, connection and bounded pressure mix passed.                                                          |
| P09 | FAIL    | Customer bypassed tablespace quota through `pg_default`; protected-reserve guard proved only for WAL.                     |
| P10 | PASS    | Real private R2 object/multipart/encrypted restore and scoped denials passed; disposable separate buckets cleaned.        |
| P11 | PASS    | Real base/WAL PITR before/after marker B, authenticated encryption and rotation passed using local transport.             |
| P12 | PASS    | Same-volume stop/replace/resize, wire endpoint wake and manual hold primitives passed.                                    |
| P13 | PASS    | Actual management partition/watchdog fencing, forced loss and separate disposable KVM reboot proved.                      |
| P14 | BLOCKED | Existing PAT/package metadata verified; add delete:packages to the same token before publishing owned fixtures.           |
| P15 | BLOCKED | PAT source/signed push and WorkOS session protocol passed; inbox/UI, App-specific auth and owned-domain ingress remain.   |
| P16 | BLOCKED | Billing fixtures only; actual Razorpay test account/method/price flows pending.                                           |
| P17 | PASS    | Real verified sender, delivered/bounced signed events, scoped key and lost-response idempotency passed; fixtures removed. |
| P18 | FAIL    | Real PXE/deployment/SSH worked, but reported erasure left the canary; disk is quarantined.                                |
| P19 | BLOCKED | Report and full planning matrix produced; failed core prerequisites prevent aggregate acceptance.                         |

## December 22 reassessment

The [read-only verifier](../../scripts/poc/actual-host/verify_review.py) checked
117 recorded digests, the POC evidence references and the separation between
implementation and release. The P19 report covers 47 compute/build/PG profiles,
14 storage options and eight integrations. Its earlier BLOCKED status combined
report delivery with launch approval. The former is complete. The latter remains
blocked. P11–P13 met their bounded criteria and [#33](https://github.com/nmt-solutions/nmt-paas/issues/33)
closed after rechecking restore markers, wake, resize, reservation and fencing.

**P05.** The 2.3 GB test image left 189,979,648 extra writable bytes. The
[revised fixture](../../scripts/poc/actual-host/scratch_quota.py) assigns a
project quota to a dedicated builder directory. With 4,096-byte blocks,
2,000,000,000 bytes occupy 2,000,003,072 physical bytes. It separately accounts
for the directory baseline. The offline tests reject both unlimited growth
and a full underlying disk masquerading as a quota denial. A block limit alone
cannot prove an exact logical byte cap or every multi-file allocation. Keep
P05 open until the actual builder, guest and cleanup checks pass.

**P07/P09.** In the [offline PostgreSQL 18.6 regression](../../scripts/poc/actual-host/postgres_placement.py),
both temporary databases had the same grants. Without a session preference,
the control placed the heap, primary index and TOAST table under `base/`.
Creating the candidate database with `TABLESPACE poc_customer_space` placed
all three under `pg_tblspc/`. This fixes default placement in the fixture.
It does not prove the 1 GB guarantee. Measure database bootstrap and catalog
space separately, include every customer write path, and test the full
protected reserve, retained WAL, crash recovery and volume identity on Linux.

## Runtime and build evidence

The agent installed digest-verified **containerd 2.4.2**, **Kata 4.3.1 runtime-rs**,
bundled **QEMU 11.0.1**, **BuildKit 0.34.2**, **Node 26.13.0** and **PostgreSQL 18.6**.
Archive and OCI digests are in [installation.json](evidence/2026-11-16-actual-host/installation.json)
and [test-images.json](evidence/2026-11-16-actual-host/test-images.json).
The dedicated runtime uses `/run/nmt-poc-20261116/containerd.sock`, namespace
`nmt-poc-20261116` and `io.containerd.kata.v2`. It has no public runc fallback.

The shipped 32 MiB Kata memory overhead left less than the promised workload
RAM. The POC-owned configuration uses **256 MiB VMM memory overhead**, a separate
host reservation, disabled customer annotations and static guest memory. The
original configuration is retained in the evidence. Kata places VMM/helpers
outside the containerd service's cgroup, so the tests set real limits on their
`/sys/fs/cgroup/nmt-poc-20261116` ancestor; limiting only containerd is insufficient.

At the Free app/task allocation, actual workload `cpu.max` was `50000 100000`
and `memory.max` was **256,000,000**. A touched 230 MB buffer worked; controlled
excess allocation killed the child while the parent survived. FD exhaustion
returned `EMFILE`. A neighboring VM remained responsive. Whole-sandbox I/O
throttling, retained-log ceiling and deadline termination were exercised.

Native OCI PID limits did **not** take effect: guest `pids.max` remained `max`
and a bounded test created 150 children. Changing Kata cgroup mode and attempts
to install a guest cgroup launcher did not fix it. A separate non-root candidate
using hard `RLIMIT_NPROC=128`, no effective capabilities and no-new-privileges
spawned 121 children and rejected 29 with `EAGAIN`; UID escalation was denied.
This candidate does not establish uniform app/build/PG execution containment.

The **2026-11-17** minimized one-VM reproduction confirmed the failure again:
requested `pids.max=128`, observed `max`, 150 children, peak 157 tasks and no
`EAGAIN`. The guest reports its PID controller enabled. A direct trusted write
to the existing leaf was rejected with `EPERM`; the namespace boundary was
retained. Both fresh guests terminated, their image mounts were removed and the
owned runtime stopped. See `native-pid-baseline.json` and
`native-pid-guest-guard-attempt.json` in the evidence directory.

Inspection of the exact Kata 4.3.1 tag, commit
`03cf2ec06a5d302f23af811744f6bcea49988bfb`, found two independent PID propagation
defects: [runtime-rs clears the field](https://github.com/kata-containers/kata-containers/blob/03cf2ec06a5d302f23af811744f6bcea49988bfb/src/runtime-rs/crates/runtimes/virt_container/src/container_manager/container.rs#L231),
and the [protocol conversion inverts its presence test](https://github.com/kata-containers/kata-containers/blob/03cf2ec06a5d302f23af811744f6bcea49988bfb/src/libs/protocols/src/trans.rs#L754).
The [upstream proposed correction](https://github.com/kata-containers/kata-containers/pull/13826)
describes the same two drops. This is an agent/runtime integration problem;
another BIOS setting or additional customer task configuration cannot correct
the dropped field. A corrected candidate requires actual regression evidence
and a separately pinned runtime/agent build before acceptance.

An isolated candidate now **passes the bounded PID primitive**. The agent built
the corrected runtime and guest agent using Rust 1.97.0, recorded source/patch/
binary hashes, and injected the agent into a copy of the installed guest image.
The installed Kata image/configuration stayed unchanged. A fresh original-runtime
control failed the same regression before two independent candidate VMs passed:
`pids.max=128`, peak **128** tasks, **121** child launches and **29 `EAGAIN`**
rejections from 150 attempts. The second run confirmed actual root and UID 1000
children sharing the execution bound. Raising the limit and remounting cgroups
writable were denied; CPU/RAM limits remained `50000 100000` / `256000000`.
See the [PID assessment](evidence/2026-11-16-actual-host/native-pid-assessment.json),
`native-pid-control.json`, both `native-pid-candidate-pass-*.json` reports, the
source patch, build receipt and final candidate audit.

**P03 stays FAIL for release acceptance**: this candidate uses a separately built
agent with the `seccomp` feature; full feature/build parity and all app/task/build/
PostgreSQL paths have not been accepted. The next step is agent-driven validation
and pinning of a supported corrected runtime revision, followed by the required
resource/isolation/recovery regressions. No catalog entry is activated. Compiler
prerequisites and matching apt dependency updates were installed; the Rust toolchain
and roughly 7 GB of source/build/candidate assets remain in the owned POC area.
The compiler and runtime units are inactive, guest/image mounts and candidate loop
devices are absent, and the final host check found zero VMM/helper processes.

Rootless BuildKit required a trusted **guest-only** bootstrap: usable UID/GID
mapping helpers, an owned runtime directory and build-guest mount configuration.
The tests kept BuildKit's process sandbox, used its native snapshotter and
never used a host Docker socket or shared registry credential. The offline
dependency-free FE/BE/TS fixture produced a real runnable OCI manifest:

```text
sha256:68d2018477354e023acb23414e204eac01636e70c3bf7483cafd2ef64bdf00f7
```

Cancellation fenced an actual solve. Archive traversal/symlink rejection was a
standalone extraction contract fixture. The scratch filesystem exposed
**2,189,979,648 bytes**, so this does not prove the catalog's exact **2 GB** limit.
Workload memory requests that are not page-aligned must round upward physically;
the nominal customer allocation and CU weight must not change.

The explicit canary secret was absent from actual OCI layers/metadata and a
scan of **39,308 cache files**. This proves the recorded transport paths; customer
code explicitly entrusted with a secret can deliberately disclose it.

## IPv6 startup readiness

**P04 now passes** the bounded infrastructure POC; see the
[network assessment](evidence/2026-11-16-actual-host/network-ipv6-assessment.json).
The original failure was reproduced with fresh VMs and reduced to two guests:
IPv4 worked while the client's assigned IPv6 address was still `tentative`.
A wait-only probe let duplicate-address detection complete and IPv6 succeeded
with the same firewall. The final fix uses an address-state barrier rather than
a fixed sleep, before either test service or client payload starts.

The trusted startup guard reads the assigned address's kernel flags, waits for
`IFA_F_TENTATIVE` to clear, rejects `IFA_F_DADFAILED`, and has a 10-second
guest-monotonic deadline. Guest DAD and the allow/deny rules were retained.
Two fresh three-VM runs passed both IP versions, eight denied network targets,
four absent host/management paths and arbitrary-mount denial. The allowed and
foreign servers each proved their own IPv4/IPv6 listener ready; all three guest
boot IDs differed. A deliberately missing address hit the deadline and blocked
the payload in both runs. The baseline and minimized failures remain preserved.

All new VMs, links, namespaces and firewall tables were removed and the owned
runtime stopped. The [post-cleanup check](evidence/2026-11-16-actual-host/network-ipv6-post-cleanup.json)
found zero VMM/helper processes and no runtime socket. The earlier interrupted
SSH attempt never reached the network script; a private IPv4 route restored
management access while preserving the original SSH hostname/key pin and saved
credentials. No host DNS, firmware or OS change was needed.

This is a startup requirement for NMT's trusted node/guest implementation;
customers do not add waits to their repositories or task setup. Production API
option/identity checks remain later acceptance, and no profile is activated.
The remaining core failures are P02/P03/P05/P07/P09. Kernel flag meanings come
from [Linux's address ABI](https://github.com/torvalds/linux/blob/master/include/uapi/linux/if_addr.h).

## Storage, PostgreSQL and recovery

Real PostgreSQL ran in Kata on owned LUKS2/ext4 storage through virtio-fs.
At 0.25 CU, the agent exercised the selected tuning, auth failures, migrations,
commit/rollback, indexes/TOAST, vacuum, concurrent queries, reconnect and the
24-customer-connection ceiling with reserved administration still usable.
The bounded pgbench mix completed **4,066 transactions with zero failures**.
This is sizing evidence for that load, not a production throughput/SLA claim.

A 1 GB memory request rounded down to **999,997,440** in cgroup accounting.
The corrected minimum requests **1,000,001,536** physical bytes; 2 GB requests
**2,000,003,072**. These are page-alignment costs, not new customer prices.

Two storage failures prevent acceptance:

1. The selected-tablespace quota stopped counted growth at **999,972,864 bytes**,
   short of 1,000,000,000 advertised usable bytes.
2. A normal customer role successfully created and wrote a table in
   **`pg_default`**, bypassing that quota. `REVOKE CREATE` on the tablespace did
   not establish the required all-path boundary.

The 64 MiB temp limit rejected excessive growth. Existing committed data,
administration and checkpoint/recovery remained usable after quota exhaustion.
During a real archive outage, WAL exceeded 256 MiB, confirming `max_wal_size`
is a checkpoint target. A standalone 100 ms WAL-only guard warned near 70%
and fenced compute near 85% of the 2 GiB reserve. This does **not** yet account
for all system/recovery bytes, retained slots or arbitrary write-rate bounds.

Real `pg_basebackup` plus SHA-256 manifest verification and continuous local WAL
archive restored a second encrypted target to:

| Requested UTC target          | Actual markers |
| ----------------------------- | -------------- |
| 2026-11-16 14:07:01.207894+00 | A              |
| 2026-11-16 14:07:01.499959+00 | A, B           |

AES-256-GCM wrong-key rejection and key rotation succeeded, with keys outside
the encrypted object store. Retention fixtures explicitly test controlled
time/metadata for Free 6-hour/1-GB-changes and representative paid windows;
they are not elapsed six-hour or month-long real restore runs. P10 now proves
encrypted synthetic transport through actual R2. The production PG base/WAL
archive pipeline still needs integration and release acceptance.

The PostgreSQL wire endpoint woke a stopped database, reused an active one,
reconnected after replacement and rejected manual-stop wake. Resize and
acknowledged writes survived guest loss. The 8 GB/2 CU case was an operator/paid
pool limit plus SQL smoke; it is not full pressure acceptance or Free admission.
Fresh execution IDs are required: reused IDs encountered stale Kata state, and
killing QEMU alone sometimes left a shim. The test retained the reservation
until verified owned processes were fenced before starting a replacement.

An actual UDP firewall partition left the controller running while a separate
watchdog expired the lease and proved VM termination. The successful disposable
reboot evidence is `vmm-reset.json`; the native Kata SysRq attempt recorded in
`termination-tests.json` failed and is not counted as a reboot pass. The supplied
physical host was not rebooted.

## Capacity and activation

The [capacity matrix](evidence/2026-11-16-actual-host/capacity-matrix.json)
classifies **all 47 compute/build/fixed-PG profiles and 14 distinct storage
options** from catalog **2026-11-07.3**. A planning fit does not validate a profile.
No catalog entry is activated by these results.

After the catalog's node reserve, the planning budget is **9,600 millicores**
and **12,855,636,787 RAM bytes**. The default Free CPU/RAM pool is half that.
Each workload also reserves at least **250 millicores and 1 GiB** of sandbox
overhead. CPU counts describe logical scheduling units, not physical-core
throughput guarantees. Swap is excluded.

Five boot/sleep and five loaded samples are recorded. The loaded empirical p99
of sampled host/guest peak differences was **173,363,200 bytes**; the **1 GiB floor
still dominates**. This small sample is not production p99 or complete unique
memory/kernel/cache accounting. Do not lower admission floors from it.

The 8 GB PG profile fits only an operator/paid pool on this otherwise drained
host; it exceeds the default Free pool. PG profiles from 3 CU upward do not fit
the RAM budget with the floor. The 64 GB and 224 GB tier maxima need larger
hardware. A 200 GB customer PG volume also does not fit the SSD budget after
OS/platform/cache/protected reserves. No additional hardware is needed merely
to report these entries as unsupported and keep them unavailable.

The matrix assumes the MAAS lab and other test workloads are drained. While
active, the MAAS controller/target reserve up to **7 GiB + 3 GiB** of whole-VM RAM
and **48 GiB** of virtual disks, so those resources cannot also be sold to users.
No host cost invoice, verified merchant price bindings or production INR prices
were inferred from the hardware or synthetic billing fixture.

## Providers and MAAS

The [provider matrix](evidence/2026-11-16-actual-host/provider-access-matrix.json)
records actual access and the smallest remaining input. Account readiness
reported by the user is distinct from credentials received and tested.
The earlier WorkOS email challenge expired; its owned test identity was deleted and
a subsequent GET returned 404; no existing real user was altered. Resend now
passes the bounded provider checks below. Razorpay remains gated on its actual
test-mode flow and merchant/price acceptance. The supplied
GHCR token is verified but needs one package-cleanup scope, as recorded below.
No secret belongs in chat or these evidence files.

**P17 now passes against real Resend.** One parent key was received securely and
reused to verify `nmtsolutions.in`, create one domain-scoped sending key and one
temporary webhook, send the authorized synthetic compatibility email, and observe
real signed `email.sent`, `email.delivered` and `email.bounced` events. The bounce
used Resend's documented test address, not an invented recipient. A local proxy
deliberately lost the response to an actual accepted provider request; retrying
with the same idempotency key returned the original email ID. Changing its payload
returned 409. Raw-body alteration, wrong/missing signatures and stale timestamps
returned 401; a valid duplicate was acknowledged without reprocessing.

The [real run](evidence/2026-11-16-actual-host/resend-provider.json) records 22 cases
and four signed events. A scoped-key management request was denied 401. The owned
webhook was deleted and returned 404; the owned sending key was deleted and its
subsequent send denied 401. The supplied parent key still returned 200. The
temporary HTTPS tunnel and local receiver stopped. A pinned official Cloudflare
client provided the disposable callback without an account key, Workers API or
DNS change. It exposes only the POC receiver; unrelated account events are
acknowledged without retaining their content. Keys, raw signatures/payloads and
the authorized recipient stay in private management state.

The sender's verified root domain is the user-approved From domain. This proves
the bounded notification contract; a production sending-subdomain decision,
stable callback, durable outbox and compatibility-hold UI remain later acceptance.
`email.delivered` establishes receiving-server acceptance, not inbox placement or
human reading. The initial invalid-key fixture was rejected at format validation;
the preserved successful run used a same-format changed credential and recorded
the provider's actual 400 denial. No shared management key was revoked.

**P10 now passes against real Cloudflare R2.** The replacement API Token Value,
Access Key ID and Secret Access Key were collected through separate secure forms
and verified without placing their values in the repo or process arguments.
The supplied `nmt-paas` bucket has `r2.dev` disabled and no custom domains.
[Replacement verification](evidence/2026-11-16-actual-host/r2-replacement-verification.json)
records the settings reads and cleaned synthetic probe.

[Real object checks](evidence/2026-11-16-actual-host/r2-provider.json) cover
put/get/head/list/delete, a bounded 64-byte range returning 206, SHA-256 equality,
bad Content-MD5 rejection, multipart completion, invalid completion and abort.
Two AES-256-GCM encrypted synthetic backup versions restored with separately held
recovery keys; wrong keys failed. Locally signed, short-lived read credentials
could read the permitted artifact prefix but received 403 for backup/foreign
prefixes and writes. Unsigned S3 requests returned 400 `InvalidArgument` with an
Authorization-required message; public-domain privacy was checked separately,
not inferred from that S3 response.

[Separate-bucket checks](evidence/2026-11-16-actual-host/r2-private-buckets.json)
created two uniquely named disposable artifact/backup buckets, verified both
private through read-only configuration API calls, restored an encrypted backup,
and proved cross-bucket credential denials in both directions (403). All owned
objects, multipart uploads and both disposable buckets were removed; absence
was verified. Recovery material remains private outside R2 and the repo. Parent
credentials stayed in the management client; no guest was given them.

Cloudflare calls the R2 configuration permissions **Workers R2 Storage Read**
and **Workers R2 Storage Write**. Read suffices to inspect public-access settings;
the supplied Write authority also allowed creation/deletion of the disposable
buckets through S3. No Workers script deployment or execution permission and no
Basin access was used. See [Cloudflare R2 authentication](https://developers.cloudflare.com/r2/api/tokens/)
and [locally signed temporary credentials](https://developers.cloudflare.com/r2/examples/authenticate-r2-temp-credentials/).

This is bounded provider feasibility proof. It does not provision the final
production bucket layout or accept the platform's eventual credential broker,
PG archive pipeline or UI. Earlier local-only and pre-replacement reports remain
historical evidence. The two initial object-harness attempts expected the wrong
range/anonymous status; their cleaned attempts are retained separately and are
superseded by the corrected passing real runs.

The [local S3 contract fixture](evidence/2026-11-16-actual-host/local-s3-contract-fixture.json)
used Moto 5.1.16 SDK interception for object/range/multipart/encryption behavior.
It does not prove R2 transport, TLS, permissions or privacy. This is explicitly
the [mocked SDK mode documented by Moto](https://docs.getmoto.org/en/latest/docs/getting_started.html).

The supplied GitHub `Iv...` value is an App **client ID**. Repo-level `gh`
access does not prove App installation-token/webhook/source-revocation behavior.
The local registry used unauthenticated HTTP on an isolated bridge and proves
OCI transport only, not GHCR TLS/private authorization or authority separation.

For **P14**, the user explicitly selected the one already-supplied management
PAT; extra role-token requests were stopped. Real identity and organization
package-metadata GETs returned 200. The reported package scope is
`write:packages`, without `delete:packages`, which GitHub requires for package
cleanup. The [access probe](evidence/2026-11-16-actual-host/ghcr-access-probe.json)
and [preflight](evidence/2026-11-16-actual-host/ghcr-provider.json) distinguish this
token from the earlier `gh` login that lacked package access.

The agent verified the existing synthetic OCI manifest and blob hashes locally.
A DELETE scope probe targeted a random name first verified absent; both GET and
DELETE returned 404, which does not establish deletion authority on a real
package. No GHCR fixture was created. The smallest missing input is enabling
`delete:packages` on this same classic PAT; no new token value is needed.
See [GitHub package API requirements](https://docs.github.com/en/rest/packages/packages).

On **2026-11-17**, the user explicitly chose to **leave GHCR blocked for now**.
The agent has stopped GHCR retries and scope requests until the user resumes it.
The cleanup-scope finding above remains historical evidence, not an active
request to change the token. Integration work proceeds to P15.

The prepared `ghcr_provider_test.py` publication/pull/negative/cleanup path is
unexecuted. Real guest import, test-access revocation and independent
publisher/cleanup authority remain unaccepted. A shared management PAT must not
be revoked as if it were a disposable test credential, and a single broad parent
does not by itself prove separate principals. These residual tests remain owned
by the implementation agent after the current cleanup-scope blocker is resolved.

For the next P15 step, the supplied management PAT read organization
App-installation metadata (200); see
[App discovery](evidence/2026-11-16-actual-host/github-app-discovery.json).
This does not establish App authentication or absence of an installation for
the supplied client. The agent previously opened a secure form for the App's
PEM signing key and prepared `github_app_provider_test.py` to test scoped
repository reads, a pinned source archive, permission denial and revocation of
only its newly issued installation tokens. That App protocol path has not run.
The [offline input fixture](evidence/2026-11-16-actual-host/github-app-key-input-fixture.json)
verified six PEM format/input combinations and rejected three malformed inputs
using an ephemeral generated key; it is not App authentication proof.
The existing client ID is sufficient for JWT issuance; a numeric App ID and a
second PAT are not required. See [GitHub App JWT requirements](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app).

The user subsequently instructed agents to **reuse each provider's existing key
for compatible tasks**, including the supplied admin credentials. This is now a
standing rule in root `AGENTS.md`. Additional App-key requests were stopped;
role-specific POC tests alone do not justify asking for separate keys.

The agent immediately reused the saved PAT for the
[real source transport check](evidence/2026-11-16-actual-host/github-pat-source.json).
Repository, `main` branch and pinned-commit reads returned 200; an invalid
credential returned 401. Commit `e9a996db722158e1eabb81987f0821aaa46f871a`
downloaded through GitHub's short-lived archive redirect: **799,294 bytes**,
SHA-256 `c742e121d82810828b71bbcc5cf7be1b4a503a4fff17a930e0533c43efe52d65`,
with **891 archive members** inspected without extraction. The archive remains
in private management storage for follow-up; its credential-bearing URL was
not recorded. No provider/repository configuration was changed, no additional
token was created and the shared PAT was retained.

PAT-compatible source transport passes. This does not establish App JWT or
installation-token behavior; those checks remain separately untested alongside
hosted WorkOS inbox/UI and owned-domain ingress acceptance. Existing keys are reused
first; any future credential request must name an actual incompatible provider
operation rather than a desire to split POC roles.

**Signed repository push feasibility now passes with that same PAT.** A read-only
probe confirmed repository-admin and hook access. The agent created one unique
temporary hook and used GitHub's push-test API, which delivers the existing latest
push without creating a commit or branch. The real SHA-256-HMAC-verified payload
identified `refs/heads/main` at `e9a996db722158e1eabb81987f0821aaa46f871a`, matching
the pinned source archive. GitHub recorded HTTP 200 and accepted redelivery202;
the receiver deduplicated that actual redelivery. Body tampering, wrong and missing
signatures were rejected403. Replaying the valid body with a changed delivery UUID
did not reprocess it because the payload digest is also deduplicated.
See the [real webhook run](evidence/2026-11-16-actual-host/github-webhook-provider.json)
and `github-webhook-access.json` for the 14 cases and two signed ping/push events.
The owned hook was deleted204/GET404; its tunnel and receiver stopped; the shared
PAT still read the repository200. Raw payloads and generated secret stay private.
This proves a PAT-managed repository webhook, not the App's own authentication
or installation-token revocation behavior.

The existing Cloudflare key was also reused for the owned-domain ingress
prerequisite. It can list the matching `nmtsolutions.in` zone and account tunnels,
but DNS-record access returns **403**. The
[bounded attempt](evidence/2026-11-16-actual-host/ingress-domain-provider.json)
stopped before creating any DNS record, tunnel or local origin. Domain DNS/HTTPS
acceptance remains BLOCKED. On **2026-11-17**, the user explicitly chose to
**leave DNS/HTTPS blocked for now**, superseding the permission-update request.
No further DNS probes, permission/key requests or DNS/tunnel mutations should run
until the user explicitly resumes this integration. Both ingress diagnostics
enforce the deferral before reading credentials or making requests; general
continuation does not resume it. The [deferral record](evidence/2026-11-16-actual-host/dns-https-deferral.json)
preserves this decision. Temporary signed callbacks on `trycloudflare.com` do not establish
owned-domain control. No Workers API permission is required for this POC.

On **2026-11-17**, the agent recovered the original WorkOS API-key and SSH-file
references from their earlier secure handoffs in this same session, retained
them in private management state and reused them. No key value or SSH endpoint
was added to the repository. The
[SSH reuse check](evidence/2026-11-16-actual-host/reused-host-access.json)
authenticated against the previously pinned host key, confirmed kernel
7.0.0-43-generic, `/dev/kvm` and the owned POC marker. It did not start a VM,
change a service or repeat hardware acceptance.

**WorkOS authentication/session primitives now pass** in the
[real provider run](evidence/2026-11-16-actual-host/workos-password-session.json):
password and verification-code rejection (400), successful code exchange (200),
RS256 signature/subject/issuer validation using the selected client's JWKS,
refresh (200), session revocation (200), then denied refresh (400). Modified JWT
signatures were rejected. The disposable identity was deleted and a subsequent
read returned 404. The shared API key was retained.

The code was retrieved through WorkOS's documented authorized custom-delivery
API for an agent-owned `.test` identity. The agent did not set
`email_verified=true`; WorkOS updated that state through the real code exchange.
This verifies the provider protocol, **not real mailbox delivery/ownership or a
hosted browser flow**. Those acceptance gates remain open. Reserved test domains
are deliberately not sent email by WorkOS. See
[WorkOS verification API](https://workos.com/docs/reference/authkit/email-verification)
and [test-domain behavior](https://workos.com/docs/email#testing-with-example-domains).

Earlier cleaned attempts remain in the evidence bundle: the initial Magic Auth
request was not allowed; `example.com` password authentication required SSO;
the first JWT check incorrectly expected the generic API issuer. The corrected
run uses a unique `.test` domain and pins the exact selected-client issuer from
OIDC discovery (`https://api.workos.com/user_management/<client-id>`), matching
the [official AuthKit SDK configuration](https://github.com/workos/authkit-nextjs#optional-configuration).
The older password helper's email-verification grant was also corrected to
include the documented `:code` suffix. No authentication setting was changed.

The agent created a real **MAAS 3.7.5** controller on an isolated Ubuntu 24.04 VM,
with private API **`http://172.31.244.2:5240/MAAS/api/2.0/`**. Controller system ID
**`rebrww` must never be released**. The sole authorized disposable target is
**`dxhy4x`**, an agent-created VM with a dedicated blank disk and private PXE
network. Commissioning and built-in tests passed. Lab QEMU is Ubuntu-packaged
10.2.1; this does not change the public Kata/bundled-QEMU selection.

The controller initially hit guest OOM at 4 GB and recovered after increasing
to 6 GB. The virtual target's virtio PXE ROM did not appear as a BIOS boot option;
an e1000 NIC/ROM booted successfully. Management/BMC paths are confined to the
private lab, with an allowlisted adapter controlling that one actual VM.
This proves available software behavior, not physical BMC compatibility or
physical-media sanitization. No API credentials or BMC tokens enter evidence.

The target was allocated, deployed Ubuntu 24.04.5/kernel 6.8.0-149 and accepted
SSH. Fault injection discarded the actual allocation response at the adapter
boundary; inventory recovered the sole allowed ID/owner without a second
allocation. The first collector incorrectly expected `agent_name` in the
serialized machine response and had not persisted its original UUID; this
qualification is preserved in the lifecycle evidence.

The custom cloud-init fixture failed because YAML parsed inline JSON content
as an object. The corrected block-scalar payload reproduced red/green behavior
in the real `write_files` module. Full automated deployment/bootstrap/enrollment
still needs acceptance; an agent-driven marker write is recorded separately.

**MAAS sanitization failed.** After reported erase/release/Ready, an independent
read of **25,769,803,776 logical disk bytes** found **3,315,744,663 nonzero bytes**
and the synthetic canary. Omitting optional request flags and explicitly setting
both controller erase-mode flags false did not change the observed disk hash.
This establishes a failed check, not a proven underlying cause. Investigate
actual release-script parameters/output before permitting reuse.

`mark_broken` returned 403. The MAAS record remains Ready, but a local quarantine
marker and tested virtual-BMC guard deny power-on with **409**. That disk remains
private and offline; quarantine must not be cleared without a successful retest.
The test SSH key was removed and the API token revoked; a subsequent authenticated
machine read returned **401**. The controller and target are stopped, so the
private POC URL is not currently listening. Physical BMC/media acceptance remains
untested.

For an existing external controller, Canonical documents the API URL as
`http://<controller>:5240/MAAS/api/2.0/` (or its configured HTTPS equivalent).
The URL is a running controller's address, not an account setting to obtain.
See [Canonical API login](https://canonical.com/maas/docs/latest/reference/api-reference/api-login/)
and [API v2 reference](https://canonical.com/maas/docs/latest/reference/api-reference/api-v2-generated/).

## Follow-up ownership and reproducibility

The agent owns runtime PID investigation, implementation of the validated IPv6
startup barrier, an all-path PG quota strategy,
exact app/build storage enforcement, OS/kernel/runtime update retests, available provider tests,
the evidence report and cleanup. The user only supplies credentials, verification
codes, authorized test-domain scope, or genuinely absent physical capabilities.
No BIOS action is required on the inspected host.

The [POC scripts](../../scripts/poc/actual-host/README.md) explain staging and
ordering. They are run-specific diagnostics, not an unattended installer.
An exit code of zero from a collector does not imply all nested checks passed;
the assessment resolves failed initial attempts and corrected evidence explicitly.

Authoritative corrections include `limits-retest.json` for controlled OOM,
`pitr-owned-wal.json` for the successful after-B restore,
`post-pressure-recovery.json` for fresh-ID recovery, `node-lease-partition.json`
for the live-controller partition test, and `local-registry.json` after correcting
the manifest Accept header. Earlier failures remain as diagnostic history.

Issue #29 is closed for the accepted P00/P01 inventory/boot evidence. Issues
#30–#35 and #27 remain open; component successes do not waive core failures.
The numeric catalog is unchanged; ADR0006 records the user-approved host-baseline
amendment 2026-11-16.1.
Final cleanup and verification are recorded alongside this report as evidence.

## Drain and retained evidence

[cleanup.json](evidence/2026-11-16-actual-host/cleanup.json) records stopping the
owned services, disabling the dedicated runtime, unmounting the test filesystems,
closing owned encrypted mappings, detaching test loops and removing the lab
network/firewall. The [final audit](evidence/2026-11-16-actual-host/owned-resource-audit.json)
found no owned QEMU/Kata/helper process, owned mount/loop or POC firewall table.
The missing containerd socket after shutdown is expected, not a new test failure.

Offline encrypted PG/WAL/restore files, separately held recovery keys, backup
objects, runtime/cache files and the stopped MAAS controller/quarantined disk
are retained privately for follow-up. They are not customer resources or
sanitized reusable capacity. Available RAM after draining was **14,826,741,760
bytes**; root free space was **175,658,229,760 bytes**. Capacity planning now uses
that measured free-space reading with the catalog reserves.

The network-namespace audit still emitted stale peer-reference errors.
Unidentified namespace references were not deleted speculatively; ownership
investigation remains agent work before final cleanup acceptance. This report
does not claim that every residual runtime artifact has been removed.

The initial disk-inspection helper contained an unsafe whole-file read. The
agent stopped it and corrected it to fixed 8 MiB reads; host responsiveness and
available memory were checked afterward. The failed sanitization result is
from bounded complete reads, not that aborted helper attempt.
