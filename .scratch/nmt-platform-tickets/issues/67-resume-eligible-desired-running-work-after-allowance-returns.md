## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 54.

**Published:** [#93](https://github.com/nmt-solutions/nmt-paas/issues/93). Label: ready-for-agent.

## What to build

A reset or purchase restores desired-running resources in dependency order without reviving manually stopped, expired or compatibility-held work.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist independent stop/hold/retry reasons and reevaluate capacity and declared dependencies.
- [ ] Skip quota-missed schedules and retain absolute deadlines and unsafe-retry review.
- [ ] Browser E2E observes correct partial restoration after account funding/reset and no automatic compatibility acknowledgment.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T66 — Suspend all account compute when allowance runs out
