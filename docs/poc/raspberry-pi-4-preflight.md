# Raspberry Pi 4 sample-host preflight

Checked: **2026-11-10**, approximately **13:45 UTC**.
Later host-baseline decision: the user accepted the tested Ubuntu 26.04.1 LTS
x86_64/kernel 7.0.0-43-generic host on 2026-11-16; see the
[actual-host results](actual-host-poc-results-2026-11-16.md). This Pi inventory
remains a historical ARM-host inspection.
Scope: [Story 0 host-access handoff](https://github.com/nmt-solutions/nmt-paas/issues/26)
and initial read-only inventory for
[host/runtime POC ticket #29](https://github.com/nmt-solutions/nmt-paas/issues/29).

## Access verified

The supplied SSH endpoint authenticated successfully and the target identified
as **Raspberry Pi 4 Model B Rev 1.5**. Sudo authentication using the supplied
credential also succeeded. The host key was pinned on first connection and
checked on the follow-up connection.

Credentials were collected through secure forms. The endpoint, login, password,
credential-file references, and private SSH client records are intentionally
excluded from this repository and public tracker evidence.

The checks read system information and performed a KVM API probe with sudo.
No packages, boot settings, group memberships, runtime configuration, or other
system configuration were changed on the Pi. No reboot was performed.

## Observed system

| Item                         | Observed result                                                             |
| ---------------------------- | --------------------------------------------------------------------------- |
| OS                           | Debian GNU/Linux 13 (trixie), reported Debian version 13.7                  |
| Architecture                 | `aarch64`, 64-bit userspace                                                 |
| Kernel                       | `6.18.50+rpt-rpi-v8`                                                        |
| Online CPUs                  | 4                                                                           |
| Physical memory              | 3,980,120,064 bytes reported by the kernel                                  |
| Swap                         | Approximately 2 GiB; not additional allocatable workload RAM                |
| Root filesystem              | ext4, 30,818,050,048 bytes; 25,404,977,152 bytes available at inspection    |
| Root device                  | `mmcblk0p2` on an approximately 32 GB MMC/SD device                         |
| Attached SSD                 | None shown by the inspected block-device inventory                          |
| Sudo                         | Credential-authenticated sudo succeeds; passwordless sudo is not configured |
| KVM device                   | `/dev/kvm` exists; the supplied login lacks direct read/write access        |
| KVM kernel API               | Root probe successfully returned API version **12**                         |
| VSOCK device                 | `/dev/vhost-vsock` exists                                                   |
| Cgroup hierarchy             | cgroup v2                                                                   |
| Available controllers        | `cpuset cpu io pids`; **memory is absent**                                  |
| Memory cgroup kernel support | `CONFIG_MEMCG=y`                                                            |
| Memory cgroup boot setting   | **`cgroup_disable=memory`**                                                 |
| Python                       | Python 3.13.5 is present                                                    |

The initial command lookup did not find containerd, the Kata shim, QEMU AArch64,
BuildKit, Node, PostgreSQL client tools, or Docker. No runtime package installation
was attempted during this handoff check.

## What this establishes

Story 0's secure access and privilege prerequisites are satisfied. The machine
is an available **ARM64 sample POC target**. The KVM device and kernel API respond
when accessed with sufficient privileges.

This is not a successful VM boot, Kata integration test, resource-enforcement
test, PostgreSQL acceptance result, or approval of a production hardware profile.
At this preflight, the approved baseline was Ubuntu 24.04 LTS x86_64; results on this
Pi must be recorded separately and retested on the actual target architecture.

## Follow-up for agent-run POCs

- Establish an ARM64-compatible test bill of materials for the selected runtime.
  Preserve the approved production pins and classify incompatible or unavailable
  artifacts explicitly.
- Configure and verify the memory controller before claiming memory-limit
  enforcement. The running kernel supports it, but the boot command line disables
  it. Any required boot-setting change and reboot are later POC setup work.
- Use scoped sudo/runtime authority or an appropriate KVM access arrangement for
  the POC runner. Do not describe the current login as having direct KVM access.
- Boot a real KVM guest and then validate the selected Kata path; a device/API
  probe alone does not pass those checks.
- Measure resource reservations against actual physical RAM and disk headroom.
  Do not count swap as RAM, overcommit, or infer that larger catalog profiles fit.
- Treat the observed root storage as MMC/SD. Do not report SSD performance or
  durability evidence unless a real SSD is attached and tested.
- Keep unsupported sizes, architecture-specific results, and outstanding real
  provider tests visible in the POC matrix. The remaining POC gates stay open.

Full host/database acceptance requirements remain in
[PostgreSQL and Linux requirements](../platform-postgresql-and-linux.md).
