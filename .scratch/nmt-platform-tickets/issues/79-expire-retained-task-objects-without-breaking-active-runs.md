## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 64.

**Published:** [#105](https://github.com/nmt-solutions/nmt-paas/issues/105). Label: ready-for-agent.

## What to build

Owners see bounded retention and expired results while active accepted work retains required payloads/checkpoints.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Apply catalog object/log/queue/result/checkpoint/fanout bounds at their corresponding workflows.
- [ ] Start terminal-data retention only after terminal state; retain idempotency metadata without recreating expired results.
- [ ] Browser E2E verifies expiration, safe logs, storage-cap degradation and preserved active-run progress.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T78 — Preview and run reference-aware image cleanup
