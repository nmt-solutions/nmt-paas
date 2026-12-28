## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#31](https://github.com/nmt-solutions/nmt-paas/issues/31). Label: ready-for-agent.

## What to build

A representative FE, BE and task package builds in rootless BuildKit and exports a runnable immutable OCI image.

**POC scope:** P05 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Validation decision · 2026-12-22

P05 belongs to the isolated build path (#56). The separate pre-build P14 rehearsal here is deprecated. Reuse the recorded local OCI round trip. Actual GHCR verification belongs to #34 before #57. The old filesystem exposed 2,189,979,648 bytes against a 2,000,000,000-byte limit. Check usable scratch and enforcement independently of raw disk size.

The revised P05 fixture uses an ext4 project quota on the builder directory. At a 4,096-byte block size the 2 GB allocation requires 2,000,003,072 physical bytes plus the measured directory baseline. The required next-block failure must be EDQUOT. A full disk does not prove quota enforcement. Offline sizing and error classification tests passed. Keep real BuildKit acceptance open.

## Acceptance criteria

- [ ] Retain the build process sandbox and enforce build time, scratch and output bounds without host Docker sockets or privileged fallback.
- [ ] Test cancellation, malformed archives/symlinks and trusted image transport using an identified local registry where necessary.
- [ ] Inspect real image layers/caches for platform-injected synthetic secrets; no broad registry credential reaches the guest.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T02 — POC: inventory the host and boot the pinned Kata stack (#29)
