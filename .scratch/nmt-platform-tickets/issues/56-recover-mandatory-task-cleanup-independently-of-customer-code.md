## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 44.

**Published:** [#82](https://github.com/nmt-solutions/nmt-paas/issues/82). Label: ready-for-agent.

## What to build

The task UI shows cleanup progress surviving crashes even when customer hooks cannot run.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist cleanup/revocation intent and retry idempotently after worker/process failure.
- [ ] Release capacity only after termination/fencing and retain uncertain reservations.
- [ ] Browser E2E demonstrates cleanup failure/recovery with customer finalization disabled or failing.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T55 — Cancel tasks and enforce absolute run deadlines
