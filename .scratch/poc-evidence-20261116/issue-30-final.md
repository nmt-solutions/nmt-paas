Actual-host assessment — 2026-11-16, Codex agent. **P02/P03/P04 FAIL; P06 passed in the recorded bounded scope. Keep open.**

Real independent Kata guests enforced app/task CPU `50000 100000` and workload RAM `256000000`. Controlled OOM killed the excessive child while the parent survived; neighbor responsiveness and FD exhaustion passed. Whole-sandbox I/O throttling, retained-log ceiling and deadline fencing also worked.

Native guest `pids.max` remained `max` despite OCI limits, allowing 150 children. Changing Kata cgroup mode and guest cgroup launcher attempts did not fix it. A separate UID1000/no-new-privileges candidate with hard RLIMIT_NPROC=128 spawned 121 children and denied 29 with EAGAIN; root escalation was denied. This is not a uniform build/PG PID fix.

Allowed private IPv4 HTTP and tested host/cross-project/metadata denials passed. Allowed IPv6 timed out with a tentative guest address, so dual-stack acceptance failed. Do not infer a negative isolation pass merely from an unusable allowed path.

Five idle and five loaded samples were measured. The loaded empirical p99 of sampled host/guest peak differences was 173,363,200 bytes. The 1GiB sandbox floor still dominates; this small sample is not production p99 or complete unique memory/kernel/cache overhead. All 47 profiles are classified; none is activated.

Explicit synthetic BuildKit secret consumption and scans of actual layers/metadata and 39,308 cache files found no canary; a foreign guest lacked build/cache/management paths. Real source/registry credential integration remains separately gated.

Evidence is staged locally in `docs/poc/evidence/2026-11-16-actual-host/`: `resource-tests.json`, `limits-retest.json`, `nonroot-pid-limit.json`, `network-tests.json`, `io-and-logs.json`, `workload-overhead.json`, `secrets-and-archives.json`, `capacity-matrix.json`. Run-specific reproduction: `scripts/poc/actual-host/README.md`. These workspace files are not committed/pushed yet. Agent owns containment/IPv6/quota follow-up; no BIOS change is required. #27 remains blocked.
