# Support self-service untrusted workloads in the first release

Any successfully authenticated WorkOS user may create free-tier projects
and execute builds, apps, and jobs within their allowance without
operator approval. This makes the plan's untrusted-user isolation and
admission gates first-release requirements, rather than a later
capability. Private single-machine mode remains available for
operator-controlled use but does not satisfy public self-service
admission.

Public workload hosts must be Linux machines with verified hardware
virtualization and usable KVM access. Admission preflight must verify
these capabilities before advertising capacity. [ADR 0006](./0006-use-kata-containerd-qemu-for-public-workloads.md)
selects Kata/containerd with packaged QEMU as the concrete sandbox stack.

Each public build, deployed service runtime, and task attempt receives
its own VM/microVM isolation boundary with separate execution credentials
and secret access. Validate image compatibility, resource enforcement,
and the supported free profile on the selected stack before admission.
