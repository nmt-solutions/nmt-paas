## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 72.

**Published:** [#116](https://github.com/nmt-solutions/nmt-paas/issues/116). Label: ready-for-agent.

## What to build

Existing sign-in, project and repository-import journeys preserve their behavior while remaining active server workflows use scoped Effect services.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Inventory and migrate only this flow batch using compatible expanded services/adapters; old forms remain for not-yet-migrated callers.
- [ ] Browser E2E and existing auth/import workflow tests stay green, including ownership and failure paths.
- [ ] Keep browser React and deterministic pure calculations ordinary TypeScript; pin/read the approved Effect guidance before changes.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T89 — Restore control-plane state without resurrecting stale authority
