## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 58.

**Published:** [#98](https://github.com/nmt-solutions/nmt-paas/issues/98). Label: ready-for-agent.

## What to build

A paid owner upgrades immediately without two intended renewal collectors or duplicated current-period allowance.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Collect the incremental prorated Order and obtain fresh replacement consent for restricted card/UPI changes.
- [ ] Reconcile unknown create/cancel outcomes, duplicate captured renewal/refund and old/new mandate state before retry.
- [ ] Browser E2E verifies preserved usage, upgraded profiles and visible future authorization failure.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T71 — Start a prorated paid period with explicit future renewal consent
