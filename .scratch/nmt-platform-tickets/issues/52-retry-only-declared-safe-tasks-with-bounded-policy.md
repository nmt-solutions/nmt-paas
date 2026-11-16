## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 40.

**Published:** [#78](https://github.com/nmt-solutions/nmt-paas/issues/78). Label: ready-for-agent.

## What to build

The task UI shows an allowed retry timeline and refuses automatic replay of unsafe interrupted work.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Default retries off; apply catalog bounds, backoff/full jitter, original release, deadlines and holds.
- [ ] Capacity wait is not a failed attempt, and unsafe interruption requires review.
- [ ] Browser E2E covers fail-then-success, exhausted retries, restart and denied unsafe replay.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T51 — Execute a queued run and display its result
