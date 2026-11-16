## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 58.

**Published:** [#97](https://github.com/nmt-solutions/nmt-paas/issues/97). Label: ready-for-agent.

## What to build

A Free owner pays for the remaining period and separately authorizes a fixed monthly renewal beginning at the next UTC boundary.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Grant current rights only after verified captured Order and preserve consumed usage.
- [ ] Keep one intended future collector and show incomplete renewal authorization separately if setup fails after current-period payment.
- [ ] Browser E2E verifies amount/period/allowance and cancellation/failure of either consent step.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T70 — Capture one Razorpay payment and grant allowance once
