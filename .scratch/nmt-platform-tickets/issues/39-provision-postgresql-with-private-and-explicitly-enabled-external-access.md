## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 30.

**Published:** [#65](https://github.com/nmt-solutions/nmt-paas/issues/65). Label: ready-for-agent.

## What to build

A database-only project provisions an owned PostgreSQL instance, private binding and protected credentials, with optional public TLS/IP-allowlisted access.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Pin the supported engine/image and owned volume; separate administrative and least-privilege consumer credentials.
- [ ] Public access defaults off; explicit opt-in applies TLS and the configured allowlist without generic unauthenticated SQL routing.
- [ ] Browser E2E provisions without an app, verifies usable authorized SQL and denies foreign connections/credential access.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T38 — Operate frontend and backend as independent services
