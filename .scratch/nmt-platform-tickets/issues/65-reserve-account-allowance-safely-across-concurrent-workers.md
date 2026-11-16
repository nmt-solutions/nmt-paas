## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 52.

**Published:** [#91](https://github.com/nmt-solutions/nmt-paas/issues/91). Label: ready-for-agent.

## What to build

Concurrent workload starts cannot overspend or duplicate consumption of the shared account pool.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Coordinate compute budget with hardware reservations and bounded shutdown headroom.
- [ ] Reconcile unknown start/stop responses, worker crashes and repeated settlement idempotently.
- [ ] Browser E2E observes admitted versus queued requests and correct remaining allowance through races.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T64 — Reconcile one CU-hour ledger across all workload types
