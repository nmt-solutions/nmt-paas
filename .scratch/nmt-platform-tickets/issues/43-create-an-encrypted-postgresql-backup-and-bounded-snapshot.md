## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 33.

**Published:** [#69](https://github.com/nmt-solutions/nmt-paas/issues/69). Label: ready-for-agent.

## What to build

An owner sees a verified consistent backup/snapshot with owned encrypted storage, retention and degraded-space status.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use private R2-backed base backups with separately held recovery keys; require real R2 verification before activation.
- [ ] Respect snapshot counts and shared backup-object byte caps, preserving the only usable restore point according to policy.
- [ ] Browser E2E creates/inspects an owned snapshot, rejects foreign access and reports archive/storage failures truthfully.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T42 — Resize and autoscale PostgreSQL within validated profile limits
