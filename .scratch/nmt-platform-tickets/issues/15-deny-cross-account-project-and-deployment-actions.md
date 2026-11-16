## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 7.

**Published:** [#41](https://github.com/nmt-solutions/nmt-paas/issues/41). Label: ready-for-agent.

## What to build

Owners can inspect or mutate their own projects/deployments while forged foreign IDs fail in both immediate and delayed operations.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Exercise current management, log and retirement entry points with foreign ownership and stale credential changes.
- [ ] Recheck durable operation ownership and prevent pooled connection/cache authorization leakage.
- [ ] Browser E2E observes denied access and unchanged foreign data; carry this ownership contract into every later feature.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T14 — Issue and revoke a scoped service credential from the console
