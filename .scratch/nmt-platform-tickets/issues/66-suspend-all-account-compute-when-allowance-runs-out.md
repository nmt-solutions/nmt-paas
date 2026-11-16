## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 53.

**Published:** [#92](https://github.com/nmt-solutions/nmt-paas/issues/92). Label: ready-for-agent.

## What to build

At zero allowance, FE/BE/DB/build compute stops and tasks/hooks pause or cancel according to policy while account management remains usable.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Return usage quota exhausted with reset/upgrade information; reject new task submissions without accepting a run.
- [ ] Preserve volumes, backups, release history and accepted queues; bound active task cancellation using declared retry safety.
- [ ] Browser E2E verifies cross-project suspension, closed DB connections and continued login/usage/billing/authorized stop/delete.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T65 — Reserve account allowance safely across concurrent workers
