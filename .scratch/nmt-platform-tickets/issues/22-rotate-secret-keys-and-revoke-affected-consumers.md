## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 15.

**Published:** [#48](https://github.com/nmt-solutions/nmt-paas/issues/48). Label: ready-for-agent.

## What to build

An owner rotates or revokes a secret/key version, sees affected consumers and recovers encrypted state without restoring revoked authority.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist key/secret versions and rotation/revocation metadata; update or restart authorized consumers where required.
- [ ] Demonstrate recovery using separately held keys and controlled removal of identified exposed artifacts.
- [ ] Browser E2E shows old authority denied and current consumers/recovery status correctly.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T21 — Classify public configuration and private secret consumers
