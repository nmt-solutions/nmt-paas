## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 34.

**Published:** [#72](https://github.com/nmt-solutions/nmt-paas/issues/72). Label: ready-for-agent.

## What to build

An owner applies a supported engine upgrade and sees verified data, connection and rollback/recovery outcomes.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Validate version/image compatibility and backup/recovery prerequisites before changing the writer.
- [ ] Preserve volume ownership and single-writer rules; failed upgrades cannot silently destroy or shrink data.
- [ ] Browser E2E verifies explicit operation status, reconnects, integrity and failure recovery.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T45 — Restore PostgreSQL to an admitted owned target
