## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 67.

**Published:** [#110](https://github.com/nmt-solutions/nmt-paas/issues/110). Label: ready-for-agent.

## What to build

An operator adds an approved existing machine and sees one reconciled bootstrap/enrollment result after retries or lost responses.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Verify immutable host ownership and permitted private access; use short-lived bootstrap material and validated templates.
- [ ] Reconcile uncertain operation outcomes before retry and advertise capacity only after authenticated preflight.
- [ ] Browser E2E shows progress, failure/cleanup and denied foreign/unapproved host requests.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T83 — Enable provisioning only for an approved pool and budget
