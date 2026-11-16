## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 45.

**Published:** [#83](https://github.com/nmt-solutions/nmt-paas/issues/83). Label: ready-for-agent.

## What to build

A task author registers failure/cancel hooks and sees their separately tracked outcomes without controlling NMT cleanup.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Pin hooks to the original release, meter the same owner pool and enforce duration/retry bounds.
- [ ] Respect quota/compatibility holds while mandatory platform cleanup proceeds independently.
- [ ] Browser E2E covers both hook triggers, denied execution while held and later eligible recovery.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T56 — Recover mandatory task cleanup independently of customer code
