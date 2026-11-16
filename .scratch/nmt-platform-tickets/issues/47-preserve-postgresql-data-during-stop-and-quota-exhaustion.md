## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 35.

**Published:** [#73](https://github.com/nmt-solutions/nmt-paas/issues/73). Label: ready-for-agent.

## What to build

A stopped or quota-suspended database closes compute safely while its volume, backups and explicit deletion controls remain available.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Ordinary replacement and quota exhaustion retain data; v1 has no automatic inactivity/data deletion.
- [ ] Show the exact stop reason and prohibit automatic resize/shrink to regain eligibility.
- [ ] Browser E2E verifies retained SQL markers after allowed resume and only explicit owned retirement deletes identified data.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T46 — Upgrade a PostgreSQL engine through a controlled operation
