## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 37.

**Published:** [#75](https://github.com/nmt-solutions/nmt-paas/issues/75). Label: ready-for-agent.

## What to build

The console publishes a new immutable task implementation and shows distinct release/source/digest identities.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Never edit published code in place; owner can release updates at any time.
- [ ] New unversioned submissions and future schedules select the newest successful release; accepted runs keep their original version.
- [ ] Browser E2E verifies release history and failed publication preserving the prior successful version.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T48 — Register ordinary JavaScript and TypeScript task modules
