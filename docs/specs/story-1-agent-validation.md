## Story 1 — Agent-driven hardware and software POCs

As an implementation agent, I want to inspect the supplied sample host and run
the hardware/software POCs, so that the subsequent platform stories rely on
measured capabilities rather than assumptions.

**Owner:** AI implementation agent. **Label:** ready-for-agent.
**Release dependency:** #122 requires #27. The sample host handoff (#26)
and actual KVM boot (#29) are complete. #36 can proceed. The prior requirement
that all POCs pass before implementation is **deprecated** as of 2026-12-22.

### Execution ownership and scope

The human provides only SSH or equivalent sample-host access. The agent performs
the work: inventory, installation of authorized prerequisites, isolated POC
helpers, tests, diagnostics, evidence and owned-fixture cleanup. Do not hand the
commands back to the human. Use secure access references and verify the host
identity, permissions and existing services before mutation. Do not reimage the
sample host, acquire paid capacity or delete unrelated resources.

Inspect the provided machine before assuming Linux/KVM, sudo, disk headroom,
provider credentials or larger hardware exists. The reference 8-vCPU/32-GiB/
100-GB Linux/KVM target is planning guidance; a smaller host may suffice for
core POCs if measured reservations fit without overcommit. If the actual target
cannot safely run the core tests, report the exact observed blocker and keep
this story open; do not silently replace the chosen isolation boundary.

Use Node 26.13.0, PostgreSQL 18.6, containerd 2.4.2, Kata 4.3.1 runtime-rs,
bundled QEMU 11.0.1 and BuildKit 0.34.2, recording verified digests/configuration.
POC-only scripts/fixtures are allowed here before production feature stories.

### Activation and release

The November host assessment remains the historical record. Checkmarks below
refer to bounded results. Keep real integrations, profiles and customer
workloads disabled until their own acceptance. No fixture grants activation.

- #30 owns P02/P03 before admitting profiles or executing untrusted workloads
  (#50–#52). The PID candidate passed twice. The installed stack and full
  resource matrix remain unaccepted. P04 and P06 passed.
- #31 owns P05 before isolated builds (#56). Prove scratch, memory and
  cancellation on the final build path. The duplicate P14 registry POC here
  is deprecated. #34 owns publication.
- #32 owns P07/P09 before enabling volumes or PostgreSQL (#65–#66).
  Retest usable bytes, volume ownership, relation/index/TOAST placement
  and total protected space. P08 passed. P11–P13 passed separately in #33.
- #34 owns P14 for GHCR (#57) and P15 for hosted identity (#38–#39),
  GitHub App source (#43/#56/#59) and domain ingress (#54). GHCR and
  DNS/HTTPS stay user-deferred. P10 and P17 passed their bounded checks.
- #35 owns P16 before paid collection (#96–#100) and P18 before MAAS use
  (#111–#112). The standalone pre-build provider rehearsals are deprecated.
  Test the real adapters at integration. Keep the failed erase target
  quarantined. Existing-host bootstrap (#110) never requires MAAS.
- P19 is a report. Its old requirement to wait for green results is deprecated.
  The evidence and classification are complete. Remaining failures, missing
  provider proofs and cleanup still block release via #27.

### Exact POCs and acceptance

- [x] **P00 — Sample-host inventory and authorized test scope**

  **Do:** Use the host supplied in Story 0. Verify SSH/remote-execution identity, host fingerprint, OS, privileges, installed services, disk mounts/free space and connectivity. Identify an isolated NMT test area and immutable fixture IDs. Record the permitted installation/test/cleanup scope and preserve existing unrelated workloads; management authority remains outside guest workloads.

  **Pass/evidence:** The agent records a reproducible inventory, exact target identity, effective permissions and bounded cleanup plan. Ordinary approved test prerequisites may be installed in that scope; lack of sudo/KVM/disk or unsafe coexistence is an explicit blocker, not a request for the human to run the POCs.

- [x] **P01 — Real Linux/KVM and pinned bundle**

  **Do:** Use the accepted Ubuntu 26.04.1 LTS x86_64 / host kernel 7.0.0-43-generic baseline, host-baseline revision 2026-11-16.1; verify working /dev/kvm and /dev/vhost-vsock, VT-x/AMD-V exposure (nested virtualization when applicable), vhost_vsock/vhost_net, and cgroup v2 cpu/memory/pids/io. Install containerd 2.4.2, Kata 4.3.1 runtime-rs, bundled QEMU 11.0.1, BuildKit 0.34.2; pin Node 26.13.0 and PostgreSQL 18.6/image digests. The user accepts the existing real boot evidence on this LTS version; no Ubuntu 24.04 retest is required. Separate resource/profile acceptance remains mandatory.

  **Pass/evidence:** Record OS/kernel/CPU/RAM/disk/firmware, versions/checksums/resolved configuration and a successful real Kata VM boot. Missing/inaccessible KVM, an mshv-only host on the selected QEMU path, or a Docker-only boot fails this check.

- [ ] **P02 — Per-resource hardware and complete offered-profile matrix**

  **Do:** Start two distinct sandbox VMs, independently assign app/task profiles and PG profiles, and inspect workload and whole-sandbox limits. Free app/task: 500 millicores, 256,000,000 RAM bytes, 256,000,000 usable data/scratch bytes. Minimum PG: 250 millicores, 1,000,000,000 RAM bytes, 1,000,000,000 usable data bytes. CPU period is 100,000 microseconds, quotas 50,000 and 25,000 respectively.

  **Pass/evidence:** The agent reports every catalog entry as VALIDATED, FAILED or UNTESTED/UNSUPPORTED ON THIS HOST, with actual limits and behavior. Core admission requires the app/task minimum, minimum PG and free build profile. Validate Free PG 2 CU/8 GB, Starter 16 CU/64 GB and Pro fixed 56 CU/224 GB when host capacity permits; never fake those limits or advertise untested entries. Larger-host absence blocks those profiles' activation, not unrelated foundational implementation.

- [ ] **P03 — Resource stress and measured overhead**

  **Do:** Run CPU saturation, memory pressure/OOM, PID/FD exhaustion, disk/temp growth, log flooding and bounded execution time tests; include a boot/steady workload mix and simultaneous guests. Measure guest/host/image/cache/metadata/system/WAL overhead, peak usage and the p99 statistic used in admission.

  **Pass/evidence:** Customer quota remains intact; another guest and host management remain responsive, unauthorized resource use stays contained, and no overcommit occurs. Reserve at least the catalog floors or measured p99 overhead plus 25%, whichever is greater; publish sample counts and measurements rather than treating floors as measurements.

- [x] **P04 — Network and administrative separation**

  **Do:** Using agent-created standalone fixtures, from arbitrary guest code attempt host sockets, devices, arbitrary mounts, runtime grouping/override, management APIs, internal PostgreSQL/Redis, other-project addresses, MAAS/BMC and metadata endpoints over IPv4 and IPv6. Exercise one explicitly allowed project-private service binding.

  **Pass/evidence:** All unauthorized paths fail at infrastructure boundaries; the allowed connection succeeds. Guest-visible labels/options cannot enable privileged, host-network/PID or shared-sandbox operation. Attach allow/deny logs and the tested routing/firewall matrix.

- [ ] **P05 — Isolated BuildKit compatibility**

  **Do:** Build representative ordinary frontend, backend and JS/TS task packages using rootless BuildKit inside disposable Kata VMs, retaining its process sandbox. Use the approved guest snapshotter, bounded scratch/time and OCI export. Test cancellation, malformed archives/symlinks and malicious build commands.

  **Pass/evidence:** Builds produce runnable digest-identified images without a host Docker socket, privileged host builder, host registry credential, or no-process-sandbox fallback. Export, extraction, cancellation and cleanup remain bounded. Record the tested immutable-image and volume transport.

- [x] **P06 — Build/runtime secret separation**

  **Do:** Use synthetic canary credentials, repository-fetch scope and temporary build-secret delivery. Inspect all real image layers, final filesystems, build caches, diagnostics, process arguments and environment metadata. Attempt cross-project cache reuse and guest credential access.

  **Pass/evidence:** The platform does not inject private canaries into browser bundles, labels, argv, URLs, ordinary logs or retained image/cache layers; trusted registry credentials stay outside guest code. Record exactly which explicit secret consumers were allowed; code deliberately entrusted with a secret can still disclose it.

- [ ] **P07 — Persistent storage, usable quota and flush behavior**

  **Do:** Use dedicated owned quota-controlled instance filesystems through the selected virtio-fs path, encrypted persistent storage and tested durable fsync/flush. Write customer data, replace guests, stop/restart and force-terminate a guest, then validate acknowledged committed markers.

  **Pass/evidence:** Usable advertised data survives ordinary replacement and crash recovery; image/guest/filesystem/system/WAL reserves do not reduce it. Wrong volume identity, shared backing-pool device exposure and cross-project mount attempts fail. Attach mount/filesystem options and recovery output.

- [x] **P08 — Minimum PG SQL and tuning**

  **Do:** Run PostgreSQL 18.6 at 0.25 CU/1 GB workload RAM with 128 MiB shared_buffers, 1 MiB work_mem, 32 MiB maintenance/autovacuum memory, one autovacuum worker, max_connections 32, 3 superuser plus 5 reserved connections and a 24-connection customer-role ceiling. Exercise authentication, schema migration, transactions, indexes/TOAST, concurrent queries, connection exhaustion, vacuum and reconnect.

  **Pass/evidence:** Record actual pg_settings, cgroups, query/load mix, memory/CPU peaks and SQL results. Core operations and reserved administration remain usable; enforce workload RAM rather than shrinking it for VM overhead. Do not count SELECT 1 or idle boot alone as a pass; tune/version/retest if the candidate fails.

- [ ] **P09 — PG usable storage, WAL and safe exhaustion**

  **Do:** Fill 1 GB of counted relation/index/TOAST data beyond at least 2 GiB protected system/WAL/recovery reserve. Test long transactions, temp growth, checkpoint pressure, archive outage and retained WAL/slots. Use min_wal_size 80 MiB, max_wal_size checkpoint target 256 MiB, temp_file_limit 64 MiB; keep fsync/full_page_writes/synchronous_commit enabled.

  **Pass/evidence:** Growth is rejected or compute safely suspended before protected exhaustion/corruption; existing data and recovery access remain. Show warning at 70% and safe suspension at 85% of protected reserve usage, measured peaks and recovery. max_wal_size is demonstrated to be a soft target, not misrepresented as a hard WAL cap.

- [x] **P10 — Private R2 protocol and key custody**

  **Do:** Using already authorized scoped test credentials when available, prove private artifact and backup buckets, negative permission tests, object put/get/list/head/delete as required, multipart success/failure/abort, hashes/checksums and bounded reads. Encrypt a synthetic backup before upload with keys kept outside object storage and ordinary backups.

  **Pass/evidence:** Unauthenticated/foreign access fails; no parent R2 credentials reach guests. Restore the encrypted object using separately held/rotated recovery material. Record actual supported S3 behavior without assuming AWS bucket policies, versioning, Object Lock or KMS APIs. Without actual R2 access, exercise a clearly labelled local S3-compatible contract fixture only, record real R2 as BLOCKED and gate actual R2-backed backup/artifact activation. A local fixture is not a real-provider PASS.

- [x] **P11 — PG backup, PITR and restore**

  **Do:** Create a real consistent base backup and continuous WAL archive (a clearly identified local archive is sufficient for the core software POC; actual R2 transport remains separately gated), then restore to a second disposable target to named timestamps before/after marker transactions. Exercise key rotation, archive failure and reduced history-byte capacity. Demonstrate the Free 6-hour/1-GB-changes contract and representative paid-window retention calculations.

  **Pass/evidence:** Restored values match the requested time; record manifest/hash, base backup, WAL continuity, recovery keys' references and actual available window. Prerequisite base/WAL survives the displayed window. Do not count a live data-directory copy or a SQL dump as PITR. The agent tests retention with controlled fixture time/metadata where appropriate and records what the real restore proves. Paid-window policy and actual provider transport are rechecked before activation; no month-long human-operated test is required.

- [x] **P12 — PG lifecycle, endpoint wake and single writer**

  **Do:** Prototype minimum/larger supported PG sizes, clean stop/replacement with the same volume, idle suspension and an endpoint wake path. Test reconnects, failure during resize, restart after stop and inability to wake a deliberately disabled endpoint.

  **Pass/evidence:** Size/RAM/quota changes are effective independently of sibling resources; one writer owns a volume; old processes cannot continue after fencing. Demonstrate the primitive needed to distinguish idle suspension from manual/quota holds. Fixed sizes above 16 CU stay always on; no claim of disconnect-free hotplug.

- [x] **P13 — Termination, node loss and fencing primitives**

  **Do:** Start an execution, partition its management connectivity, exercise local lease expiry or a proven fencing mechanism on disposable test VMs, and verify process/VM termination before reusing its volume or capacity. Repeat after a lost stop acknowledgment and a disposable test guest/node reboot.

  **Pass/evidence:** Provide host/process/storage evidence for termination or fencing. If proof is unavailable, the prototype retains a recovery-required reservation and does not start a second writer/unsafe attempt. Merely missing a heartbeat is not accepted as termination.

- [ ] **P14 — Private GHCR publication and image transport**

  **Do:** When authorized GHCR access is available, publish a synthetic image from trusted management, pull by digest, transport/import authorized content into a guest without a shared registry PAT, revoke test credentials and test foreign-image denial/GC. Without access, use an agent-created isolated local registry for the core OCI transport proof and mark real GHCR verification BLOCKED.

  **Pass/evidence:** Real publication/import succeeds and negative access checks fail; record digest/provenance and publisher/broker/GC authority separation. No broad pull/push/delete credential is present in the workload or general worker. Real GHCR publication cannot be activated on the basis of the local registry fixture.

- [ ] **P15 — WorkOS, GitHub and ingress foundations**

  **Do:** Use already authorized test identities and repositories when available to validate successful WorkOS login, GitHub App repository/branch/commit access, signed push delivery, source revocation, DNS/HTTPS and domain ownership. Keep management cookies/origins separate from hosted content.

  **Pass/evidence:** Record actual account/install permissions and real successful/denied requests with synthetic data; no auth bypass or spoofed browser session counts as provider verification. Confirm the selected production branch can deliver the source material needed by the build POC. Without provider access, record the exact missing capability and block the relevant real identity/source/domain integration, rather than treating a synthetic provider as verified or asking the human to perform the test.

- [ ] **P16 — India/INR Razorpay eligibility and billing feasibility**

  **Do:** The agent verifies merchant/product approval through authorized provider access when available and actually enabled card/UPI methods, configures approved INR prices/provider identifiers, and uses test mode for an Order capture, fixed future-start subscription, replacement authorization/cancellation, signed callback/webhook verification and duplicate/out-of-order event replay. Exercise failed/unknown creates and reconcile before retry.

  **Pass/evidence:** Record provider IDs/statuses, raw-body signature verification results, intended UTC/IST period mapping, exact quote/rounding examples and one-grant reconciliation. Show the separate current-period payment and future renewal consent; a mandate-authenticated callback grants nothing. Document enabled-method limits and 48-hour grace reconciliation. Any live debit/refund needs separate human authorization and is a final-release requirement, not a silent POC action. If access/merchant approval or actual INR bindings are absent, keep real checkout activation blocked with the precise missing input. The agent drives all available test-mode work; mandatory provider identity/consent steps are reported only when encountered.

- [x] **P17 — Resend sender and delivery feasibility**

  **Do:** The agent verifies a sending subdomain/scoped key using authorized access when available; deliver a synthetic compatibility-review email, observe signed delivery/bounce events and test provider idempotency/timeout handling in a small standalone harness.

  **Pass/evidence:** Record verification/delivery evidence and negative-signature handling. Prove the selected provider supports the notification contract; the production durable outbox/UI hold behavior is accepted later. No secret or actual customer message content is placed in evidence. Missing DNS/provider access blocks real email activation, not host POC execution.

- [ ] **P18 — Existing-host/MAAS provisioning feasibility**

  **Do:** Inspect the sample host for existing authorized MAAS/API 2.0 access and suitable disposable targets. When available, the agent allocates/deploys/bootstraps/enrolls a test ephemeral machine, injects a lost response, reconciles inventory before retry, drains/releases it, revokes test identities and verifies sanitization. Do not reimage or release the supplied sample host to test MAAS. If no controller/target/authority exists, test only clearly labelled adapter fixtures and record real MAAS verification BLOCKED.

  **Pass/evidence:** One intended machine is allocated; ambiguous responses do not create a second allocation. Show private management/BMC isolation, approved ownership, max-node/spend policies and successful sanitization; never reclaim controllers or persistent-database hosts. A mocked MAAS response is insufficient for this feasibility gate. No extra machine/controller access is assumed from the SSH handoff; actual MAAS activation remains blocked until this real test is possible.

- [x] **P19 — Measured catalog capacity and agent evidence report**

  **Do:** Reconcile the supplied host's measured workload/platform/sandbox/image/data/WAL capacity with catalog 2026-11-07.3. Produce supported/unsupported profile and provider-access matrices, measured cost inputs if available, exact failure reasons and any required follow-up. Do not request speculative extra access or invent production INR prices.

  **Pass/evidence:** Report each outcome, evidence, affected feature, owner and next step. Include unsupported hardware and unavailable providers. The November report covers 47 profiles, 14 storage options and eight integrations. Completing the report confers no permission to activate them.

### Evidence format

For every POC attach:

1. ID, PASS/FAIL/BLOCKED/UNTESTED, UTC timestamp, executing agent and exact target/
   resource identities; for a blocker, the observed cause and smallest missing input.
2. Reproducible commands or execution artifacts, OS/kernel/firmware/runtime/image
   digests, resolved storage/network/cgroup configuration and selected profile.
3. Positive and negative cases, expected versus observed output, bounded load/query
   mix and redacted raw logs/metrics; never credentials or real customer data.
4. Guest workload versus whole-sandbox limits, usable data versus protected space,
   boot/steady peaks, p99 basis/sample counts and admission calculations.
5. Termination/fencing, data verification/restore and owned-resource cleanup.
6. Supported/failed/untested profile and provider matrices, linked activation
   blockers, and residual final-release checks. No fabricated operator signature.

### Release exit criteria

- [x] P19 records capacity, evidence and unresolved activation checks.
- [ ] Verify minimum runtime, isolation, build and storage requirements on
      the actual target. Keep unsupported larger profiles unavailable.
- [ ] Verify the real integrations in the approved release on their final paths.
- [ ] Account for owned fixtures and confirm cleanup, including residual
      namespace references and independent erase verification before reuse.
- [ ] Record final evidence and close #27 before #122.

UI end-to-end flows remain the primary acceptance boundary for subsequent
product stories. This POC gate proves prerequisites, not a completed platform.
