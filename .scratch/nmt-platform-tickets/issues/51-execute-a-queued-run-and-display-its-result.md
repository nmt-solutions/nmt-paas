## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 39.

**Published:** [#77](https://github.com/nmt-solutions/nmt-paas/issues/77). Label: ready-for-agent.

## What to build

An accepted task is claimed once with current execution authority, runs in its own VM and exposes the result in the console.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Reconcile durable PostgreSQL/outbox/BullMQ delivery through duplicate/lost notifications and restart.
- [ ] Enforce current generation/lease and isolated task credentials; stale claims/results cannot commit.
- [ ] Browser E2E observes queue-to-running-to-terminal state and a correct result without duplicate unsafe execution.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T50 — Submit one durable idempotent task run from the console
