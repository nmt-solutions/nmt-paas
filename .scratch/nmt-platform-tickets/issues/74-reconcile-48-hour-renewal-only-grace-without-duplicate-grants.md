## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 59.

**Published:** [#100](https://github.com/nmt-solutions/nmt-paas/issues/100). Label: ready-for-agent.

## What to build

An eligible renewal can temporarily continue at prior-tier limits while the UI truthfully reports pending collection and later settlement or fallback.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] One provisional included grant shares the existing consumption ledger; verified capture confirms it once.
- [ ] Enforce the UTC-boundary deadline and exclude initial purchases/upgrades/extensions/revoked or cancelled mandates/disputes/plan expansion.
- [ ] Browser E2E covers delayed/retried/failed/revoked renewal, expiry and fallback minus consumed usage without invented debt.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T73 — Schedule downgrade or cancellation for the next period
