Actual-host assessment — 2026-11-16, Codex agent. **P11/P12/P13 bounded prerequisite primitives passed. This issue remains open behind its unresolved linear blockers.**

Real pg_basebackup and SHA-256 manifest verification plus continuous local WAL archive restored a separate encrypted target to marker A before B (2026-11-16 14:07:01.207894+00) and A,B after B (14:07:01.499959+00). AES-256-GCM wrong-key rejection and rotation passed, with keys outside encrypted objects. Actual R2 transport is separately blocked. Free 6-hour/1-GB-changes and paid-window retention were controlled metadata/time fixtures, not elapsed six-hour/month-long restore tests.

Same-volume restart and resize preserved committed data. A real PostgreSQL wire proxy woke and reused compute, reconnected after replacement, and rejected manual-stop wake. The 8 GB/2 CU operator/paid-pool case was limits plus SQL smoke only; it does not establish full pressure acceptance or fit the default Free pool.

Forced QEMU loss left an orphan shim in one attempt. The test retained the reservation, fenced verified owned helpers and proved termination before replacement. Reused IDs also hit stale Kata state; fresh execution IDs are necessary.

An actual UDP firewall partition dropped management traffic while the controller remained alive. An independent watchdog expired the lease and proved real Kata termination before capacity reuse. The successful reboot proof is a separate disposable rawKVM VM with QMP RESET and two Linux boots. The native Kata SysRq reboot attempt failed and is not counted as a pass. The physical host was never rebooted.

Authoritative staged evidence: `pitr-owned-wal.json`, `postgres-lifecycle.json`, `postgres-gateway.json`, `post-pressure-recovery.json`, `node-lease-partition.json`, `vmm-reset.json`; earlier failed attempts remain diagnostic history. Files are under `docs/poc/evidence/2026-11-16-actual-host/` in the workspace and are not committed/pushed. #27 stays open because isolation/storage core checks failed; production UI/multi-host acceptance comes later.
