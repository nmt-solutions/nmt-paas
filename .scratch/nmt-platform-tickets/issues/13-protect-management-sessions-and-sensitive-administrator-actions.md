## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 5.

**Published:** [#39](https://github.com/nmt-solutions/nmt-paas/issues/39). Label: ready-for-agent.

## What to build

Management login and sensitive actions enforce session expiry, origin checks, administrative MFA and step-up.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use secure host-scoped sessions and keep management authority separate from hosted-content origins.
- [ ] Browser tests cover expiry/revocation, CSRF/origin/CORS rejection and required administrator step-up.
- [ ] Show actionable authentication errors without leaking session/token material.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T12 — Create one account plan and Free allowance through sign-in
