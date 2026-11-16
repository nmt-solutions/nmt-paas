## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 29.

**Published:** [#64](https://github.com/nmt-solutions/nmt-paas/issues/64). Label: ready-for-agent.

## What to build

Frontend-only, backend-only and combined projects retain separate source, commands, ports, secrets, domains and hardware.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Create, deploy and edit each supported combination without implicitly creating another service.
- [ ] Stop or replace one sibling while verifying the other's serving result and independent configuration.
- [ ] Browser E2E exercises both paths and accurate status/logs/ownership.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T37 — Retire an owned service and recover partial cleanup
