## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 56.

**Published:** [#95](https://github.com/nmt-solutions/nmt-paas/issues/95). Label: ready-for-agent.

## What to build

An owner previews the current-period amount, future renewal consent and added allowance before checkout.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use integer paise and exact remaining UTC seconds; expire quotes after 900 seconds or at the month boundary.
- [ ] Offer versioned 100/500/2000-CU-hour extension terms and entitled plan/profile choices.
- [ ] Browser E2E covers quote expiry/rounding and disabled checkout without verified merchant approval and real INR price bindings.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T68 — Apply UTC resets and preserve purchased-extension terms
