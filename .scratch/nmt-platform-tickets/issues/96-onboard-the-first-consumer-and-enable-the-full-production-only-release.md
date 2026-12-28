## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 75.

**Published:** [#122](https://github.com/nmt-solutions/nmt-paas/issues/122). Label: ready-for-agent.

## What to build

A newly authenticated customer completes representative FE/BE/DB/Jobs/billing/provisioning journeys with ordinary JS/TS after every release gate passes.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Validation decision · 2026-12-22

Launch requires both #121 and #27. The pre-implementation POC gate is deprecated. Every required capability must have real acceptance evidence before enabling the approved release.

## Acceptance criteria

- [ ] Deliver the full approved first-release vision, one production environment, unlimited account project/app counts and independent hardware.
- [ ] All preceding tickets and every activated provider/offered-profile/security gate have accepted evidence.
- [ ] Open public self-service only after successful consumer UI acceptance; do not substitute a partial private-mode launch.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T95 — Complete independent security and operational acceptance (#121)
- T09 — Accept the agent POC evidence and supported-capability matrix (#27)
