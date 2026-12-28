P04 — **PASS**, actual supplied Ubuntu 26.04.1 / kernel 7.0.0-43-generic host, retested **2026-11-17** on the same pinned Kata/containerd/QEMU bundle.

The old failure reproduced in fresh VMs and in a two-VM minimized test: IPv4 worked, but IPv6 was requested while the assigned guest address was still `tentative`. A wait-only probe allowed IPv6 to succeed with unchanged firewall rules. The corrected POC uses a **bounded address-readiness guard before payload startup**, with zero added fixed client delay. It waits for the assigned address to leave `IFA_F_TENTATIVE`, rejects `IFA_F_DADFAILED`, and uses a 10-second guest-monotonic deadline. Guest DAD and allow/deny policy were retained.

Two independent fresh three-VM full runs passed:

- Allowed project-private HTTP over IPv4 and IPv6.
- Eight cross-project/host/metadata network denials, four absent management/device paths and arbitrary-mount denial.
- Allowed and foreign servers each independently confirmed their own assigned IPv4/IPv6 listener ready; three distinct guest boot IDs.
- A deliberately missing address hit the readiness deadline and blocked the payload before execution.
- All guest termination proved; owned links, namespaces and firewall tables removed; owned runtime stopped. Post-cleanup: zero VMM/helper processes and no runtime socket.

Reproducible diagnostic: `scripts/poc/actual-host/network_ipv6_retest.py --wait-for-ipv6-ready`, run through the private pinned-SSH transport. Source without that flag preserves the failing baseline; `--probe-only` minimizes it. The unchanged fixture setup wait precedes client boot, so it is not the client's readiness fix. Evidence is staged in `docs/poc/evidence/2026-11-16-actual-host/`: `network-ipv6-assessment.json`, preserved baseline/minimal/wait/ready probes, `network-ipv6-full-pass-1.json`, `network-ipv6-full-pass-2.json`, and `network-ipv6-post-cleanup.json`. Artifacts are not yet committed.

Implementation consequence: NMT's trusted node/guest startup must enforce the readiness barrier; customer repositories/task setup need no extra steps. This proves the bounded infrastructure primitive. Production API option/identity authorization remains later acceptance. No catalog profile or production capability is activated.

#30 stays open for resource/PID gates; aggregate #27 stays open for P02/P03/P05/P07/P09. GHCR remains user-deferred; WorkOS API session primitives passed separately. The Resend key has not been submitted and its latest secure form expired. No existing API key, PAT or SSH credential needs re-entry.
