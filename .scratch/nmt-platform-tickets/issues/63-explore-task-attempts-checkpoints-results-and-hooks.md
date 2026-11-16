## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 50.

**Published:** [#89](https://github.com/nmt-solutions/nmt-paas/issues/89). Label: ready-for-agent.

## What to build

The run console exposes bounded authorized diagnostics and actionable hold/retry/deadline state.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Show pinned release/dependency versions, attempt history, hooks, checkpoint/result availability and safe bounded logs.
- [ ] Deny foreign payload/checkpoint/log access and show expired results without recreating old idempotent runs.
- [ ] Browser E2E covers refresh/stream/reconnect and supported cancellation/review actions.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T62 — Coordinate task execution through provider replicas
