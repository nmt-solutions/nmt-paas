## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 14.

**Published:** [#47](https://github.com/nmt-solutions/nmt-paas/issues/47). Label: ready-for-agent.

## What to build

The console distinguishes public frontend values, build credentials and server/job/runtime secrets and saves explicit consumer bindings.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] A frontend build cannot inherit all project secrets or publish private values based only on variable names.
- [ ] Deliver only authorized operation-scoped material, avoiding URLs, argv, payloads, labels and ordinary traces.
- [ ] Browser E2E verifies allowed bindings, denied cross-service use and visible configuration changes.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T20 — Create and update an encrypted scoped secret
