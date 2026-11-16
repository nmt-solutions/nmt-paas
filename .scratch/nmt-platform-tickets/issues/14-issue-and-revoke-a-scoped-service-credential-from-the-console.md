## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 6.

**Published:** [#40](https://github.com/nmt-solutions/nmt-paas/issues/40). Label: ready-for-agent.

## What to build

An owner issues a bounded service client credential, inspects its scope/last use, and revokes further access.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist project/environment/service/operation scope, expiry and revocation using appropriate verification storage.
- [ ] Demonstrate one permitted operation and denied foreign/out-of-scope/expired/revoked requests through the UI-visible flow.
- [ ] Keep execution/worker/admin authority distinct and exclude credential values from ordinary diagnostics.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T13 — Protect management sessions and sensitive administrator actions
