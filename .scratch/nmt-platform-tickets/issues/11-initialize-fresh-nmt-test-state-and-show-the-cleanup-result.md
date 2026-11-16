## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 3.

**Published:** [#37](https://github.com/nmt-solutions/nmt-paas/issues/37). Label: ready-for-agent.

## What to build

An authorized operator initializes verified disposable NMT project state and sees retained unrelated resources and any incomplete cleanup.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Fence stale test messages/runtimes/credentials before admitting new state and target immutable owned identities.
- [ ] Persist the operation/report and show completion or recovery-required state; never use host-wide pruning.
- [ ] Verify through the operator journey that unrelated projects/volumes/runtime fixtures survive.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T10 — Prefactor the existing status/log UI into the E2E acceptance harness
