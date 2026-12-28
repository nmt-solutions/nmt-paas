P00/P01 resolved — 2026-11-16, Codex agent.

The user explicitly accepts the supplied tested LTS host and asks to pin this
passing version. Host-baseline revision **2026-11-16.1** now records:

- **Ubuntu 26.04.1 LTS, x86_64**
- **Host kernel 7.0.0-43-generic**
- containerd 2.4.2, Kata 4.3.1 runtime-rs, bundled QEMU 11.0.1,
  BuildKit 0.34.2, Node 26.13.0 and PostgreSQL 18.6, with the existing
  checksum/image evidence.

The previous Ubuntu 24.04 comparison is no longer an acceptance blocker.
Existing real KVM-backed Kata guest boots pass P01 on this accepted baseline;
no additional Ubuntu-version test, host reinstallation or BIOS change is needed.

P00 inventory includes pinned SSH identity/private access record, sudo, existing
services, CPU/RAM/SSD/mounts and American Megatrends firmware 1601 (reported date
05/07/2022). Authorized setup and isolated scope/cleanup records are attached in
the shared workspace. Active POC VMs/helpers/mounts/loops were drained; unknown
stale namespace references remain explicitly recorded for separate cleanup
investigation, not hidden as a boot failure.

Evidence: `docs/poc/actual-host-preflight-2026-11-16.md` and
`docs/poc/evidence/2026-11-16-actual-host/{preparation,installation,runtime-start,test-images,guest-inspection,cleanup,owned-resource-audit}.json`.
The accepted pin is in `docs/config/platform-defaults.v1.json` and ADR0006;
the report/generator/specs are reconciled. Raw host evidence has not been changed
or rerun. Files remain shared-workspace changes, not committed/pushed.

This closes the inventory/boot ticket only. Separate PID, usable-storage,
IPv6, MAAS and provider gates remain open in #30–#35/#27. Numeric profile catalog
2026-11-07.3 and all other runtime versions are unchanged; no workload profile or
production deployment is activated by P01 PASS.
