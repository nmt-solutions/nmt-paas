## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 8.

**Published:** [#42](https://github.com/nmt-solutions/nmt-paas/issues/42). Label: ready-for-agent.

## What to build

An owner creates empty or optional-service projects beyond former count caps without extra fees or CU grants.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Support FE-only, BE-only, DB-only, Jobs-only and mixed definitions; creation alone starts no workload.
- [ ] Persist transactional per-project FE/BE/DB singleton slots and unlimited account project/app/job-service counts.
- [ ] Show shared storage/rate/compute limits separately and reject concurrent duplicate singleton creation.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T15 — Deny cross-account project and deployment actions
