POC execution is now using the newly supplied actual x86_64 host, rather than
the earlier Raspberry Pi. SSH and sudo are verified; credentials and the endpoint
remain private.

Observed target: Ubuntu 26.04.1 LTS, kernel 7.0.0-43-generic, Intel i5-10400F
(6 cores / 12 logical CPUs), 16,069,545,984 bytes physical RAM, 240 GB SATA SSD.
CPU/memory/PIDs/I/O cgroup-v2 controllers and KVM/vhost devices are available.

The agent installed the pinned release artifacts in an isolated POC workspace,
verified their SHA-256 digests, and booted a **real Kata VM**:

- containerd 2.4.2
- Kata runtime-rs 4.3.1
- bundled QEMU 11.0.1
- BuildKit 0.34.2
- Node 26.13.0
- Guest kernel 6.18.56

This is an actual guest boot, not only a KVM device/API probe. Subsequent tests
have also booted independent guests with distinct kernel boot IDs.

The issue remains open: the approved host contract says Ubuntu 24.04, while this
target is Ubuntu 26.04. Results will identify the tested OS/kernel rather than
silently changing the baseline. The final evidence/cleanup report is pending.
The sample host has not been reimaged or rebooted.
