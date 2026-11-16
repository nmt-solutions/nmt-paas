## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 34.

**Published:** [#71](https://github.com/nmt-solutions/nmt-paas/issues/71). Label: ready-for-agent.

## What to build

An owner selects a restore point and receives a verified restored database without touching another project's data or reviving an old writer.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Authorize source/target/keys and reserve normal hardware/CU allowance for the restore.
- [ ] Validate marker data, requested timestamp, key rotation and writer fencing; persist recoverable restore status.
- [ ] Browser E2E covers success, invalid/foreign backup, missing keys and interrupted restore.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T44 — Retain WAL and display the available point-in-time restore window
