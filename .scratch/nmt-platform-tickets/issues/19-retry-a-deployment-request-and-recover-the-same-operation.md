## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 12.

**Published:** [#45](https://github.com/nmt-solutions/nmt-paas/issues/45). Label: ready-for-agent.

## What to build

A repeated management request returns one durable operation whose visible status survives worker or process restarts.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist ownership, desired/observed state, generation and outbox intent atomically.
- [ ] Inject duplicate delivery, a lost response and restart between commit and dispatch; do not duplicate runtime authority.
- [ ] Browser reload shows the same operation and a truthful pending/failed/recovery outcome.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T18 — Save independent hardware choices from the validated catalog
