## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 55.

**Published:** [#94](https://github.com/nmt-solutions/nmt-paas/issues/94). Label: ready-for-agent.

## What to build

The account view reports included/purchased allowance, exact reset/expiry and the carry-forward terms recorded at purchase.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Reset included allowance monthly in UTC without carry-forward and consume it before purchased CU-hours.
- [ ] Purchased carry-forward defaults off; configuration changes affect future purchases only and upgrades never reset consumed usage.
- [ ] Browser E2E covers month boundaries, expired extensions, mixed grants and preservation of earlier purchase terms.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T67 — Resume eligible desired-running work after allowance returns
