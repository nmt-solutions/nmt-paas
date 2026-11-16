## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 74.

**Published:** [#121](https://github.com/nmt-solutions/nmt-paas/issues/121). Label: ready-for-agent.

## What to build

Operators have reviewed findings, approved hardware/provider evidence and tested patching, incident, backup and recovery procedures.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Record independent assessment findings/disposition and ensure no unresolved issue defeats the supported isolation model.
- [ ] Verify sender/merchant/bucket/registry/pool permissions, key custody, abuse handling and human-authorized live payment checks.
- [ ] Demonstrate relevant administrator recovery/incident journeys; agents drive executable checks and report external-only approvals precisely.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T94 — Accept the complete browser and real-stack failure suite
