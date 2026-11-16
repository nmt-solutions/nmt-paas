## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 13.

**Published:** [#46](https://github.com/nmt-solutions/nmt-paas/issues/46). Label: ready-for-agent.

## What to build

An owner manages a versioned secret whose stored ciphertext is bound to its project/service/environment and authorized consumers.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist authenticated context-bound ciphertext and key-version metadata, keeping root keys outside ordinary databases/backups.
- [ ] Reject copied ciphertext or foreign secret IDs; audit authorized secret operations without returning values in ordinary views.
- [ ] Browser E2E covers create/update/read-policy errors and persistence across reload.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T19 — Retry a deployment request and recover the same operation
