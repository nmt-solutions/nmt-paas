## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 43.

**Published:** [#81](https://github.com/nmt-solutions/nmt-paas/issues/81). Label: ready-for-agent.

## What to build

An owner cancels queued/running/waiting work and sees bounded termination or recovery-required state.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Apply cancellation grace, stop/fencing evidence and deadline checks across capacity/compatibility/quota pauses.
- [ ] Expired runs cannot launch after reset, purchase or acknowledgment.
- [ ] Browser E2E covers each cancellation state, delayed/stale completion and owned/foreign operations.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T54 — Checkpoint a task, release hardware and resume the handler
