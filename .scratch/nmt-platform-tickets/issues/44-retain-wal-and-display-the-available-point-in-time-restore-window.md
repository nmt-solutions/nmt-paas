## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 33.

**Published:** [#70](https://github.com/nmt-solutions/nmt-paas/issues/70). Label: ready-for-agent.

## What to build

The database UI shows an actually recoverable history window backed by a base backup and continuous WAL archive.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Enforce Free six-hour/1-GB-changes and paid seven/thirty-day ceilings with one-day paid default.
- [ ] Retain the prerequisite base/WAL chain and reduce the displayed window accurately when bytes or archive continuity are insufficient.
- [ ] Browser E2E verifies named timestamp choices, archive failure/degradation and no false history guarantee.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T43 — Create an encrypted PostgreSQL backup and bounded snapshot
