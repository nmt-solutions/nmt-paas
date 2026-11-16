## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 32.

**Published:** [#68](https://github.com/nmt-solutions/nmt-paas/issues/68). Label: ready-for-agent.

## What to build

An owner chooses fixed or bounded autoscaling PG sizes and observes a fenced replacement with accurate hardware/status.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Enforce the exact size ladder, Free/Starter/Pro ceilings, 16-CU autoscaling maximum and 8-CU spread.
- [ ] Reserve replacement capacity, fence the old writer and retain one writer for the same volume; larger fixed sizes stay always on.
- [ ] Browser E2E verifies reconnects, failed resizing, unavailable/untested profiles and correct usage transitions.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T41 — Suspend idle PostgreSQL and wake its stable endpoint
