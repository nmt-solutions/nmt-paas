## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 64.

**Published:** [#106](https://github.com/nmt-solutions/nmt-paas/issues/106). Label: ready-for-agent.

## What to build

An affected resource or traffic path reports its limit while unrelated account resources remain available.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Count exact allocated persistent capacity, stored object/backup bytes and customer public outbound transfer with plan/rate limits.
- [ ] Block growth or suspend safely before corruption, preserve data and exclude private/management health traffic from the customer transfer meter.
- [ ] Browser E2E verifies targeted errors/recovery, byte/rate accounting and distinction from account-wide CU suspension.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T79 — Expire retained task objects without breaking active runs
