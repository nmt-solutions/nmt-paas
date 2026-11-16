## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 28.

**Published:** [#63](https://github.com/nmt-solutions/nmt-paas/issues/63). Label: ready-for-agent.

## What to build

An owner retires one service and sees idempotent cleanup or a recoverable partial failure without deleting sibling resources.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Target verified immutable owned runtime/image/route/data identities and preserve policy-governed retained data.
- [ ] Revoke authority and confirm termination before reusing capacity.
- [ ] Browser E2E retries cleanup safely and demonstrates unrelated resources survive.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T36 — Resize an app without changing its siblings
