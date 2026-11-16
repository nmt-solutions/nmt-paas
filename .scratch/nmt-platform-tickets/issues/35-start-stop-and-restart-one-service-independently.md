## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 28.

**Published:** [#61](https://github.com/nmt-solutions/nmt-paas/issues/61). Label: ready-for-agent.

## What to build

An owner controls one service's desired state while sibling services and retained data remain unchanged.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist desired/observed state, owned operation identities and bounded stop evidence.
- [ ] Browser E2E covers idempotent start/stop/restart and a lost acknowledgment with recovery state.
- [ ] Retain volume identity and leave manually stopped siblings untouched.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T34 — Promote only ready releases and preserve truthful rollback state
