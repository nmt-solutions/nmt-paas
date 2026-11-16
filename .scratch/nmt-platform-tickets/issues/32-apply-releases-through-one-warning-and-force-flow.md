## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 25.

**Published:** [#58](https://github.com/nmt-solutions/nmt-paas/issues/58). Label: ready-for-agent.

## What to build

The same publish/apply operation shows warnings and explicit force acknowledgment in the console and its supported CLI contract.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] There is no separate publish approval stage; preserve the selected source and operation identity.
- [ ] Force cannot clear compatibility holds or bypass quota, authorization or isolation.
- [ ] Browser E2E covers ordinary apply, warning acknowledgment, force and denied bypass attempts.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T31 — Publish images without retaining platform build credentials
