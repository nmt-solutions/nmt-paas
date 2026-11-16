## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 2.

**Published:** [#36](https://github.com/nmt-solutions/nmt-paas/issues/36). Label: ready-for-agent.

## What to build

A signed-in owner can inspect an existing deployment and bounded logs through a browser-tested workflow while new Effect services preserve current public contracts.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Introduce compatible Effect services/adapters beside current entry points; migrate only the status/log journey and keep existing clients green.
- [ ] Browser E2E covers login/owned status/log output, foreign IDs, revoked access and a provider failure without production auth bypasses.
- [ ] Record the threat boundary and test fixtures for later slices; public self-service admission stays disabled.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T09 — Accept the agent POC evidence and supported-capability matrix (existing #27)
