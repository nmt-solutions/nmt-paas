Actual-host assessment — 2026-11-16, Codex agent. **P00 PASS; P01 baseline acceptance remains BLOCKED. Keep open.**

Pinned SSH identity, credential-authenticated sudo and real KVM worked on the supplied i5-10400F host with 16,069,545,984 RAM bytes and 240 GB SATA SSD. No BIOS change is required. The unrelated NTFS HDD and existing services were not assigned to these tests.

Digest-verified containerd 2.4.2, Kata 4.3.1 runtime-rs, bundled QEMU 11.0.1, BuildKit 0.34.2, Node 26.13.0 and PostgreSQL 18.6 ran in the dedicated POC area. Many actual Kata guest boots succeeded; no public runc fallback was used.

The physical workload host is Ubuntu 26.04.1/kernel 7.0.0-43, while the accepted baseline is Ubuntu 24.04. A separately provisioned MAAS VM did run Ubuntu 24.04, but it did not receive the complete pinned workload runtime acceptance. This does not revise the baseline or authorize physical-host reinstallation.

The agent has drained active POC VMs/helpers, mount/loop resources and owned lab networks/firewalls, disabled the dedicated runtime, and retained private offline fixtures for failure investigation/provider continuation. The failed MAAS disk is quarantined. Stale peer-netns reference errors in the audit still need ownership investigation; unidentified namespace references were not deleted speculatively.

Final staged report: `docs/poc/actual-host-poc-results-2026-11-16.md`; all 20 POCs and 47 profile/14 storage-option classifications are in `docs/poc/evidence/2026-11-16-actual-host/`. Files are local shared-workspace changes, not committed/pushed. Core PID, usable-storage and IPv6 failures prevent #27 acceptance; larger untested hardware profiles stay unavailable.
