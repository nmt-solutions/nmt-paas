## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 66.

**Published:** [#109](https://github.com/nmt-solutions/nmt-paas/issues/109). Label: ready-for-agent.

## What to build

An operator explicitly enables a bounded resource pool; otherwise workload demand waits or reports capacity failure without provisioning.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Default provisioning off, four nodes maximum per enabled pool and zero spend until approved operator policy.
- [ ] Keep service reconciliation, capacity allocation and machine provisioning separate in durable operation state.
- [ ] Browser E2E verifies policy edits, denied unapproved pools/spend and concurrent maximum-node enforcement.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T82 — Recover from node loss or revocation without duplicate authority
