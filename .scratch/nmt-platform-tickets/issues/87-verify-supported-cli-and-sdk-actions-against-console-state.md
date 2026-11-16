## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 69.

**Published:** [#113](https://github.com/nmt-solutions/nmt-paas/issues/113). Label: ready-for-agent.

## What to build

An owner's supported CLI/SDK publication and task actions produce the same domain outcomes, warnings and status visible in the console.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Cover the agreed publish/apply/force and task submit/status/cancel contracts without introducing customer Effect/style requirements.
- [ ] Reuse authenticated typed operations and preserve account quota, ownership, generation and compatibility semantics.
- [ ] Browser E2E observes the externally initiated operations; supporting CLI/SDK protocol tests confirm parity.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T86 — Drain and retire an ephemeral node without losing data
