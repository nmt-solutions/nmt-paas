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
