Actual-host POC results so far:

- Free workload CPU cgroup: `50000 100000`; four seconds of saturation consumed
  approximately two CPU seconds, with recorded throttling.
- Free workload memory cgroup: exactly `256000000` bytes. A 230 MB touched buffer
  succeeded within the process's total limit. A controlled child allocation
  triggered cgroup OOM/SIGKILL; its parent survived and the OOM counter increased.
- Separate sandbox boot IDs were observed. A neighboring guest continued emitting
  its responsiveness markers throughout saturation.
- Five boot/sleep samples recorded whole-sandbox RSS peaks from 276,234,240 to
  276,979,712 bytes. This is a small empirical sample, not a production p99 or a
  measurement of all kernel/cache/metadata overhead. The configured overhead
  floors are not being lowered.
- The shipped 32 MiB guest overhead left less usable guest memory than the
  advertised workload. A POC-only configuration now reserves 256 MiB guest
  overhead, plus the independent physical admission floor. Customer annotation
  overrides are disabled.

**FAIL: PID enforcement.** An OCI `pids.limit=128`, including a separate
`unified["pids.max"]="128"` attempt, still produced guest `pids.max=max`.
A bounded test created 150 child processes / 152 total. Changing
`sandbox_cgroup_only` did not fix it. No public workload capability is accepted
on this result. Upstream has a related runtime-rs report:
https://github.com/kata-containers/kata-containers/issues/13824.

Network/build/other stress checks and final evidence are still running.
This issue remains open; hardware virtualization does not need a BIOS change.
