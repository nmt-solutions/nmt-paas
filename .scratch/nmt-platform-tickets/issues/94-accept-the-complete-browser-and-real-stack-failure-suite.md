## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 73.

**Published:** [#120](https://github.com/nmt-solutions/nmt-paas/issues/120). Label: ready-for-agent.

## What to build

A release engineer demonstrates every approved service combination and critical failure journey through the console and actual supported infrastructure.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Exercise cross-account denial, release/hold races, quota/payment/reset races, workers, PG recovery and retirement.
- [ ] Require real evidence for activated providers/profiles; mocks and catalog checks do not count as hardware/security verification.
- [ ] Publish reproducible results and keep public admission disabled on unresolved contract failures.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T93 — Remove obsolete server paths after caller migration is verified
