Agent POC assessment — 2026-11-16, Codex agent. **This gate remains OPEN; Story 2 is not unblocked.**

| Result                           | POCs                              |
| -------------------------------- | --------------------------------- |
| PASS, bounded prerequisite scope | P00, P06, P08, P11, P12, P13      |
| FAIL                             | P02, P03, P04, P05, P07, P09, P18 |
| BLOCKED acceptance / input       | P01, P10, P14, P15, P16, P17, P19 |

The i5-10400F/16 GB/SATA-SSD host ran the digest-pinned Kata/containerd/QEMU/BuildKit/Node/PG bundle with real guest boots, CPU/memory/OOM/FD/I/O/log/deadline components, rootless FE/BE/TS build and runnable OCI output, real PG SQL/connection pressure, encrypted base/WAL PITR before/after a marker, endpoint wake/resize, forced loss and independent-watchdog partition fencing. No public runc fallback or physical-host reboot/reimage was used.

**Core failures:** native guest PID limits did not enforce; allowed private IPv6 timed out; PG counted-data quota was short of advertised bytes and bypassed through pg_default; exact app/build usable-storage boundaries and full protected-reserve accounting remain unaccepted. A non-root RLIMIT_NPROC candidate worked only in its scoped app/task test. Actual workload host Ubuntu 26 differs from the selected Ubuntu 24 baseline; separately deployed Ubuntu 24 did not receive the complete workload bundle acceptance. These require agent-owned investigation/retest, not a BIOS change.

**MAAS failure:** a real isolated controller PXE-commissioned/allocated/deployed/released one actual disposable VM, but its synthetic canary survived reported erasure and configured-mode retries. The agent proved this by reading the entire 24 GiB logical disk. The disk is offline under local quarantine; power-on returns 409. MAAS mark_broken returned 403 and needs investigation. API token revocation returned 204 and subsequent machine read 401; target SSH key removed. No physical BMC/sanitization PASS is claimed.

**Providers:** real WorkOS API/negative-password/email-challenge checks ran; no OTP arrived and the expired owned user was deleted (subsequent GET 404). GHCR/R2/GitHub App/Resend/Razorpay real activation remains blocked by the precise secure inputs in #34/#35. Local registry, Moto SDK-interception S3, retention and billing arithmetic fixtures are explicitly not real-provider verification. No live payment or invented production INR price.

**P19 report produced:** all 20 POCs, all 47 compute/build/fixed-PG entries and 14 storage options are classified against catalog 2026-11-07.3. The 1 GiB sandbox floor remains; small-sample overhead is not production p99. 8 GB PG fits an operator/paid pool only and had a SQL smoke test, while 64/224 GB maxima cannot fit. No profile is activated. The accepted catalog/ADRs remain unchanged.

Active owned VMs/helpers, mounts/loops and POC firewall tables were drained; dedicated runtime disabled. Private offline encrypted PG/WAL/backup fixtures, runtime/cache state and the quarantined MAAS disk/controller remain for follow-up. Unknown stale peer-netns references were not deleted speculatively; ownership investigation remains before final cleanup acceptance. Physical host management remains responsive.

Shared-workspace artifacts (not committed/pushed):

- `docs/poc/actual-host-poc-results-2026-11-16.md`
- `docs/poc/evidence/2026-11-16-actual-host/{poc-status,capacity-matrix,provider-access-matrix,cleanup,owned-resource-audit,sha256-manifest}.json`
- `scripts/poc/actual-host/README.md` and run-specific diagnostics.

Detailed updates: #29, #30, #31, #32, #33, #34, #35. Keep their linear dependencies and this issue open. The agent owns software fixes/retests; the user supplies only secure credentials/verification/domain scope and physical capabilities genuinely absent for specific acceptance. Existing Story 0 access handoff #26 stays closed. Subsequent product stories retain UI end-to-end acceptance.
