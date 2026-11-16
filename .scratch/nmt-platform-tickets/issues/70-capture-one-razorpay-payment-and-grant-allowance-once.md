## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 57.

**Published:** [#96](https://github.com/nmt-solutions/nmt-paas/issues/96). Label: ready-for-agent.

## What to build

A verified captured Order adds the correct entitlement to the account while duplicate or forged events cannot create another grant.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Verify raw signed callbacks/events, expected owner/amount/currency/mode, durable inbox and payment/grant deduplication.
- [ ] Reconcile late/unknown/refunded/disputed outcomes rather than blindly retrying a create or trusting checkout redirects/mandate authentication.
- [ ] Browser E2E covers successful payment, replay/races/failure and restored account state; real checkout activation requires P16 evidence.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T69 — Review an exact INR plan or CU-extension quote
