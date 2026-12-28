# Actual-host preflight

Checked: **2026-11-16**, approximately **13:24 UTC**.
Scope: read-only inspection of the new actual host supplied for NMT host/runtime
POCs. This is separate from the earlier
[Raspberry Pi inspection](raspberry-pi-4-preflight.md).

## Access and inspection scope

SSH password authentication and credential-authenticated sudo both succeeded.
The SSH host key was pinned on first connection and verified on the follow-up
connection. Credentials were collected through secure forms. The endpoint,
username, password, credential-file locations, and private SSH client records
are excluded from this document.

No packages were installed on the host. No boot settings, group memberships,
storage, runtime configuration, or other system configuration were changed.
No reboot was performed. The privileged KVM probe created an empty VM object
and closed its descriptors; it did not boot a guest or attach disks or networking.

## Observed system

| Item                       | Observed result                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| OS                         | Ubuntu 26.04.1 LTS, as reported by `/etc/os-release`                                                                      |
| Architecture               | `x86_64`, 64-bit userspace                                                                                                |
| Kernel                     | `7.0.0-43-generic`                                                                                                        |
| CPU                        | Intel Core i5-10400F at 2.90 GHz; 6 cores, 12 logical CPUs, Intel VT-x                                                    |
| Virtualization detection   | `systemd-detect-virt` reported `none`                                                                                     |
| Physical memory            | 16,069,545,984 bytes, approximately 14.97 GiB                                                                             |
| Available memory           | 15,029,571,584 bytes at inspection; not a guaranteed workload reservation                                                 |
| Swap                       | Approximately 4 GiB; excluded from allocatable workload RAM                                                               |
| Root storage               | SATA SSD, GIGABYTE GP-GSTFS31240GNTD, 240,057,409,536 device bytes                                                        |
| Root filesystem            | ext4 on `sdb2`; 234,039,422,976 filesystem bytes, 209,095,868,416 bytes available                                         |
| Other disk                 | Approximately 1 TB SATA rotational disk with existing unmounted NTFS partitions; not changed or assigned to NMT           |
| Sudo                       | Supplied credential succeeds; passwordless sudo is not configured                                                         |
| KVM                        | `/dev/kvm` present; the SSH login lacks direct read/write access                                                          |
| Privileged KVM probe       | API version 12; empty VM creation succeeded; no guest boot tested                                                         |
| Virtual networking devices | `/dev/net/tun`, `/dev/vhost-net`, and `/dev/vhost-vsock` present                                                          |
| Cgroup hierarchy           | Unified cgroup v2                                                                                                         |
| Available controllers      | `cpuset cpu io memory hugetlb pids rdma misc dmem`                                                                        |
| SSH-session limits         | No finite ancestor CPU or memory limit found for the inspected session                                                    |
| Kernel configuration       | `CONFIG_CGROUPS=y`, `CONFIG_MEMCG=y`; KVM, Intel/AMD KVM, vhost-net, and vhost-vsock module support enabled               |
| Python                     | Python 3.14.4                                                                                                             |
| Network checks             | GitHub DNS resolves; certificate-verified HTTPS returned 200 from GitHub and the Ubuntu archive                           |
| Registry reachability      | Certificate-verified HTTPS reached GHCR; the HEAD request returned 405, so this does not establish image pull/push access |

Command lookup did not find containerd, the Kata shim/runtime, QEMU x86_64,
BuildKit's `buildctl`, Node, the PostgreSQL client, Docker, or curl on `PATH`.
This was not a complete installed-package inventory. Python's HTTPS client was
used for the successful outbound TLS checks.

Root-level `cpu.max` and `memory.max` files were absent. The required controllers
are listed, and the follow-up inspected limits on the SSH session's cgroup
ancestors. Neither observation proves that workload limits are enforced.

## Fit against the selected design

The host provides the architecture, virtualization device access through sudo,
memory controller, SSD storage, and administrative access needed to begin
agent-driven setup and sequential small-profile runtime/PostgreSQL POCs.
Measured guest overhead and successful acceptance runs remain necessary before
admitting workloads. Twelve logical CPUs do not establish twelve physical cores
or a particular throughput guarantee.

At this preflight, the [Linux contract](../platform-postgresql-and-linux.md)
specified **Ubuntu 24.04 LTS x86_64**. This host reports **Ubuntu 26.04.1 LTS**. Acceptance
results must identify this actual OS/kernel combination. A successful inventory
does not validate the pinned containerd/Kata/QEMU stack on it or revise the
then-selected baseline. No OS replacement or baseline change was performed
during this read-only preflight. Later on 2026-11-16, the user accepted the
tested Ubuntu 26.04.1/kernel 7.0.0-43-generic baseline and P01 boot evidence;
see the [current POC results](actual-host-poc-results-2026-11-16.md).

The [admission policy](../platform-runtime-and-limits.md) reserves node and
per-sandbox overhead and caps Free workloads at 50% of eligible CPU/RAM.
Therefore, the approximately 16 GB physical RAM cannot establish acceptance of
the full profile catalog. In particular:

- The 8 GB Free PostgreSQL maximum plus sandbox overhead exceeds this host's
  default Free RAM pool after the node reserve.
- The 64 GB and 224 GB paid PostgreSQL maxima exceed its physical RAM.
- These profiles must remain unavailable on this host. Smaller profiles still
  require measured admission and real runtime validation.

## Remaining acceptance work

Continue with the actual-host evidence for
[runtime POC ticket #29](https://github.com/nmt-solutions/nmt-paas/issues/29)
and the subsequent POC gates:

- Resolve and record the OS compatibility result for the selected pinned stack;
  install the POC software and configure scoped runtime/KVM authority.
- Boot a real KVM guest, then boot workloads through the selected containerd and
  Kata runtime path. Verify that failures never fall back to an unisolated runtime.
- Measure host/guest overhead and enforce CPU, memory, PIDs, I/O, storage, and
  network boundaries under pressure at the supported small profiles.
- Run actual builds, frontend/backend processes, task attempts, cancellation,
  termination, cleanup, and recovery checks.
- Validate PostgreSQL initialization, bounded storage/WAL behavior, durable
  writes, restart/recovery, suspend/wake, resizing within safe capacity, backups,
  and restores on the SSD.
- Run the separate provider integration and release acceptance gates with their
  required credentials and failure cases. SSH or host inventory cannot pass them.
- Use additional hosts for profiles that do not fit, and for tests requiring
  independent hosts or host failure. Do not simulate a successful larger-profile
  acceptance result by overcommitting this machine.

This preflight verifies access and initial host prerequisites. It does not close
the aggregate POC gate or establish production readiness.
