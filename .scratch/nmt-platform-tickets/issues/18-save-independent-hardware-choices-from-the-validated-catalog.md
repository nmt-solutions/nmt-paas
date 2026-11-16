## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Stories 10, 11.

**Published:** [#44](https://github.com/nmt-solutions/nmt-paas/issues/44). Label: ready-for-agent.

## What to build

Each resource saves its own entitled CPU/RAM/data choice while the console rejects unsupported profiles and aggregate-limit violations.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use catalog 2026-11-07.3, exact units and runtime-validated profile evidence; null count caps mean unlimited.
- [ ] Changing one resource's selection leaves siblings unchanged and creates no independent CU grant.
- [ ] Show finite active-CU/storage/transfer and creation-rate limits; invalid catalog entries and untested sizes fail closed.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T17 — Choose a production service's deployed branch
