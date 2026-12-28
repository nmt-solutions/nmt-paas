P03 follow-up, **2026-11-17**: a corrected **candidate PID primitive passes**, while **P03 and aggregate #27 remain unaccepted**.

The selected unpatched Kata 4.3.1 failed a fresh one-VM reproduction and a later same-probe control: requested `pids.max=128`, observed `max`, 150 children, peak 157 tasks and zero denials. The PID controller is present. A trusted direct leaf-write workaround failed with `EPERM`; the namespace boundary was retained.

Exact tag commit `03cf2ec06a5d302f23af811744f6bcea49988bfb` contains two drops: [runtime-rs clears the PID field](https://github.com/kata-containers/kata-containers/blob/03cf2ec06a5d302f23af811744f6bcea49988bfb/src/runtime-rs/crates/runtimes/virt_container/src/container_manager/container.rs#L231), and the [protocol conversion inverts its presence check](https://github.com/kata-containers/kata-containers/blob/03cf2ec06a5d302f23af811744f6bcea49988bfb/src/libs/protocols/src/trans.rs#L754). The [upstream proposed fix](https://github.com/kata-containers/kata-containers/pull/13826) describes the same defects.

The agent built an isolated runtime/agent candidate with both corrections and verified source, patch, binary, image and config hashes. Two fresh real Kata VMs passed:

- `pids.max=128`, peak 128 tasks; 121 child launches and 29 `EAGAIN` denials from 150 attempts per run.
- Second run observed actual root and UID 1000 children sharing the same bound.
- Limit-override and cgroup-remount attempts denied; CPU/RAM remained `50000 100000` / `256000000`.
- Distinct guest boot IDs; exact-ID termination proved; image mounts removed and owned runtime stopped.
- Final audit: compiler/runtime units inactive, zero VMM/helper processes, no runtime socket, candidate loop devices or PID-test image mounts. Installed Kata image/configuration unchanged. Offline source/toolchain/candidate artifacts retained in the owned POC area.

Evidence is staged under `docs/poc/evidence/2026-11-16-actual-host/`: `native-pid-assessment.json`, baseline/control/guard attempts, `native-pid-build.json`, `native-pid-candidate.patch`, candidate receipt, two passing reports and final audit/cleanup. Reproducible driver: `scripts/poc/actual-host/native_pid_retest.py --candidate-runtime`, adding `--mixed-users` for the second case, through the existing private pinned-SSH transport. Artifacts are not yet committed.

**Remaining agent work:** validate candidate feature/build parity and app/task/build/PostgreSQL paths, repeat required resource/isolation/recovery acceptance, then pin a supported corrected runtime revision. This candidate was built with the agent `seccomp` feature; full feature parity is not claimed. P02/P03/P05/P07/P09 remain core gates; no runtime/catalog activation or checkbox change for P03. Compiler prerequisites and matching apt dependency updates were installed; no physical host reboot or BIOS change was required. No user hardware action or credential re-entry is needed for this correction.

#30 and #27 stay open. P04's separately published network PASS is unchanged; GHCR remains user-deferred.
