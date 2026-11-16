## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 61.

**Published:** [#102](https://github.com/nmt-solutions/nmt-paas/issues/102). Label: ready-for-agent.

## What to build

Release/compatibility/quota/operational notices survive restarts and remain actionable in the UI even if email bounces.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use verified Resend sending scope, a durable outbox and signed delivery/bounce inbox.
- [ ] Retain notification identity beyond the 24-hour provider idempotency window and reconcile unknown outcomes rather than blind resend.
- [ ] Browser E2E verifies one logical notification, pending/failed delivery and unaffected compatibility controls; gate real email on P17.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T75 — Explain account usage, limits and billing state in one view
