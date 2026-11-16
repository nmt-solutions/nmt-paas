## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 72.

**Published:** [#117](https://github.com/nmt-solutions/nmt-paas/issues/117). Label: ready-for-agent.

## What to build

Existing deployment, log and retirement console journeys preserve public contracts while remaining active server handlers use Effect.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use the established services/layers and typed schemas/errors; retain old forms for untouched caller batches.
- [ ] Browser E2E and current API/Go/TypeScript/log/retirement contract tests stay green through adapter failures and cancellation.
- [ ] Scope stream/process/connection cleanup and avoid detached background promises.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T90 — Migrate remaining identity and project flows to Effect
