## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 49.

**Published:** [#88](https://github.com/nmt-solutions/nmt-paas/issues/88). Label: ready-for-agent.

## What to build

Two provider/worker replicas accept and claim durable task work without duplicating authority or unsafe attempts.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist one acceptance/claim outcome across replica races, duplicate transport and restart.
- [ ] Reject stale generation writes and preserve original release/checkpoint/idempotency contracts.
- [ ] Browser E2E observes one coherent run/attempt timeline despite replica failure.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T61 — Run a task in isolated local development
