## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 42.

**Published:** [#80](https://github.com/nmt-solutions/nmt-paas/issues/80). Label: ready-for-agent.

## What to build

A task durably waits with serializable progress, releases billed runtime resources and later restarts the pinned handler from its checkpoint.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist bounded validated progress and wait identity, confirming old termination before resource release.
- [ ] Honor the original release, deadlines, quota and compatibility holds; never claim arbitrary JS stack snapshots or exactly-once effects.
- [ ] Browser E2E follows running/waiting/resumed states and verifies restart, checkpoint access and zero runtime CU while stopped.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T53 — Schedule minute-resolution tasks without catch-up bursts
