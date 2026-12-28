# Use Kata/containerd/QEMU for public workloads

Select Kata Containers 4.3.1 runtime-rs with its bundled QEMU 11.0.1 and
containerd 2.4.2, creating a distinct sandbox VM per build, service
runtime, task attempt, and customer-hook attempt. This preserves OCI
images and the restricted Go node manager without requiring Kubernetes
or NMT-owned OCI-to-Firecracker rootfs/guest orchestration. BuildKit
0.34.2 runs inside disposable build VMs, exporting bounded OCI output
for trusted publication; public workloads have no runc fallback.

The [selected baseline](../platform-runtime-and-limits.md) and
[research](../research/platform-runtime-providers.md) record the upstream
release/compatibility sources. Selection does not establish tested
containment or the 256 MB workload profile: admission remains gated on
real guest/host limits, storage, build, networking, and recovery evidence.

Host-baseline amendment, **2026-11-16**: use the supplied and tested **Ubuntu
26.04.1 LTS x86_64**, host kernel **7.0.0-43-generic**. The user accepts this LTS
version instead of requiring another Ubuntu version to be tested. Host-baseline
revision **2026-11-16.1** records the passing P01 KVM/Kata boot evidence; numeric
profile catalog **2026-11-07.3** and runtime versions are unchanged. This passes
the boot prerequisite, not the separate containment/storage/profile gates.
Record and revalidate future OS/kernel/runtime changes before admitting them.

Host baseline **2026-12-27.1** pins **7.0.0-48-generic** on the same Ubuntu
release after a [fresh KVM boot](../poc/kata-boot-2026-12-27.md). The stock
Kata guest still drops process limits. Keep public execution closed until
the replacement runtime and workload measurements have passed review.
