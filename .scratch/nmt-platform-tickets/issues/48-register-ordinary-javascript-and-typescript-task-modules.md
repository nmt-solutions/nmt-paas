## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 36.

**Published:** [#74](https://github.com/nmt-solutions/nmt-paas/issues/74). Label: ready-for-agent.

## What to build

An owner registers a job service from ordinary JS/TS and sees validated task names, resources and serialization contracts.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use Effect within the first-party SDK while customer modules need no Effect dependency or internal style compliance.
- [ ] Persist definition identity, authorized source/consumer bindings and clear registration errors.
- [ ] Browser E2E covers registration and invalid definitions; supporting SDK contracts exercise ordinary customer modules.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T47 — Preserve PostgreSQL data during stop and quota exhaustion
