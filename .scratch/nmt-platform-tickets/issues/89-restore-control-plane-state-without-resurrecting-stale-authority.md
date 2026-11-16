## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 71.

**Published:** [#115](https://github.com/nmt-solutions/nmt-paas/issues/115). Label: ready-for-agent.

## What to build

An operator restores platform state and sees live resources, accepted work and payment/outbox state reconciled safely.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Fence pre-restore generations/credentials and preserve separately held root/recovery keys.
- [ ] Reconcile PostgreSQL/Redis/outbox/leases, running resources and payment outcomes before resuming eligible work.
- [ ] Verify the restored console and representative task/database/billing journeys against real bounded recovery fixtures.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T88 — Inspect a bounded audit trail and degraded operations
