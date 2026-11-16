## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 17.

**Published:** [#50](https://github.com/nmt-solutions/nmt-paas/issues/50). Label: ready-for-agent.

## What to build

An operator enrolls an owned host through single-use bootstrap and sees only verified capacity advertised.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist immutable ownership, scoped node identity and real KVM/runtime/storage/network capability evidence.
- [ ] Reject rogue/replayed bootstrap, unauthenticated capability advertisements and revoked nodes.
- [ ] Console reports enrollment/preflight failure accurately and removes invalid capacity.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T23 — Inspect and stop an owned runtime through scoped node authority
