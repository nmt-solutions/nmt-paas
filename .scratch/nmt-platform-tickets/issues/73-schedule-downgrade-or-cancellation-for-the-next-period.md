## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 58.

**Published:** [#99](https://github.com/nmt-solutions/nmt-paas/issues/99). Label: ready-for-agent.

## What to build

An owner sees next-period downgrade/cancellation while current rights remain accurate and retained data is never shrunk automatically.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist the effective UTC boundary and correct future collector cancellation/change intent.
- [ ] At eligibility loss pause incompatible profiles while retaining data and consumed usage.
- [ ] Browser E2E verifies effective dates, repeated requests, boundary races and explicit compatible-profile recovery.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T72 — Upgrade a plan using safe replacement-mandate handoff
